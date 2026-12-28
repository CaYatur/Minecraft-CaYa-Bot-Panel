import { EventEmitter } from "events";
import type { TaskSummary } from "../types";
import { newId } from "../types";

/**
 * Öncelikli görev kuyruğu (İ6): hayatta kalma > savunma > kullanıcı > otomasyon > boşta.
 * v1 kesme modeli: daha yüksek öncelikli görev gelirse çalışan görev cancelled edilir ve
 * paramlarıyla kuyruğun önüne yeniden eklenir (yeniden başlatılabilir görevler for
 * "kaldığı yerden devam" etkisi — target mevcut konumdan yeniden hesaplanır).
 * Bağlam koruyan gerçek pause/resume: Faz 10.
 */

export const PRIORITY = {
  SURVIVAL: 100,
  DEFENSE: 80,
  USER: 50,
  AUTO: 30,
  IDLE: 10
} as const;

export interface TaskToken {
  cancelled: boolean;
  reason?: string;
  /** Aborted on cancel/detach so in-flight runners can stop even if they miss `cancelled`. */
  abort?: AbortController;
}

export function isTokenAborted(token: TaskToken | null | undefined): boolean {
  if (!token) return false;
  return token.cancelled || Boolean(token.abort?.signal.aborted);
}

export function abortToken(token: TaskToken, reason: string): void {
  token.cancelled = true;
  token.reason = reason;
  try {
    if (token.abort && !token.abort.signal.aborted) token.abort.abort(reason);
  } catch {
    /* already aborted */
  }
}

function freshToken(): TaskToken {
  return { cancelled: false, abort: new AbortController() };
}

export type ProgressFn = (p: { done: number; total: number; label?: string }) => void;
export type TaskRunner = (token: TaskToken, report: ProgressFn) => Promise<void>;

export interface TaskDef {
  type: string;
  label: string;
  priority: number;
  params: Record<string, unknown>;
  /** kesildiğinde yeniden kuyruğa eklensin mi (varsayılan true) */
  requeueOnPreempt?: boolean;
}

interface InternalTask {
  id: string;
  seq: number;
  def: TaskDef;
  state: TaskSummary["state"];
  token: TaskToken;
  progress?: { done: number; total: number; label?: string };
  error?: string;
  makeRunner: () => TaskRunner;
  /** pump() sets this while running — resolving it abandons a hung runner */
  detach?: () => void;
  /** armed by cancel/pause/preempt: force-detach if the runner ignores the token */
  forceTimer?: NodeJS.Timeout;
}

/**
 * İyi huylu runner iptalden sonra bu süre içinde kendi kendine biter; bitmezse
 * pump onu TERK EDER (issue #4: asılı await — ör. yanıtsız placeBlock/equip —
 * kuyruğu sonsuza dek kilitliyor, tüm sonraki görevler çalışmıyordu).
 */
const DETACH_GRACE_MS = 2_000;

export class TaskQueue extends EventEmitter {
  private queue: InternalTask[] = [];
  private current: InternalTask | null = null;
  private pumping = false;
  private seq = 0;
  private history: TaskSummary[] = [];
  /** pause(): kuyruk tutulur — resume()'a dek yeni görev ÇALIŞTIRILMAZ (kuyruğa eklenebilir) */
  private held = false;
  /** When set, a non-null string refuses every new task. */
  private blocked: (() => string | null) | null = null;

  /** What a job waits for before it starts; defence and survival never wait. */
  ready: ((token: TaskToken) => Promise<void>) | null = null;

  setBlocked(check: (() => string | null) | null) {
    this.blocked = check;
  }

  /** runner'ı üreten fabrika alınır — görev ÇALIŞMA anında taze bot referansı kurabilsin */
  enqueue(def: TaskDef, makeRunner: () => TaskRunner): TaskSummary {
    const reason = this.blocked?.();
    if (reason) throw new Error(reason);
    const task: InternalTask = {
      id: newId(),
      seq: this.seq++,
      def,
      state: "queued",
      token: freshToken(),
      makeRunner
    };
    this.queue.push(task);
    this.sortQueue();

    // kesme: çalışan görevden yüksek öncelik geldiyse çalışanı kes (+ yeniden kuyrukla)
    const cur = this.current;
    if (cur && def.priority > cur.def.priority) {
      this.preempt(cur, `higher-priority task arrived: ${def.label}`);
    }

    this.emitUpdate();
    void this.pump();
    return this.summarize(task);
  }

  cancel(id: string, reason = "cancelled"): boolean {
    const cur = this.current;
    if (cur && cur.id === id) {
      abortToken(cur.token, reason);
      this.armForceDetach(cur);
      this.emit("taskAbort", this.summarize(cur), reason);
      return true;
    }
    const idx = this.queue.findIndex((t) => t.id === id);
    if (idx >= 0) {
      const [t] = this.queue.splice(idx, 1);
      t!.state = "cancelled";
      this.pushHistory(t!);
      this.endEmptyHold();
      this.emitUpdate();
      return true;
    }
    return false;
  }

  /** What is not done yet, to go on with later. */
  unfinishedJobs(): Array<{ def: TaskDef; makeRunner: () => TaskRunner }> {
    return [this.current, ...this.queue]
      .filter((t): t is InternalTask => t !== null && !t.token.cancelled && t.def.requeueOnPreempt !== false)
      .map((t) => ({ def: t.def, makeRunner: t.makeRunner }));
  }

  cancelAll(reason = "all cancelled") {
    for (const t of this.queue) {
      t.state = "cancelled";
      this.pushHistory(t);
    }
    this.queue = [];
    const cur = this.current;
    if (cur) {
      abortToken(cur.token, reason);
      this.armForceDetach(cur);
      this.emit("taskAbort", this.summarize(cur), reason);
    }
    // pause ile kilitlenmiş kuyruk bug'ı: reset/stop sonrası held açık kalsın
    this.held = false;
    this.emit("queueCleared", reason);
    this.emitUpdate();
  }

  /**
   * İptal edilen runner DETACH_GRACE_MS içinde bitmezse terk et: kuyruk akmaya
   * devam eder, zombi promise arkada sessizce söner (issue #4).
   */
  private armForceDetach(task: InternalTask, graceMs = DETACH_GRACE_MS) {
    if (task.forceTimer) return;
    task.forceTimer = setTimeout(() => {
      task.forceTimer = undefined;
      if (this.current === task) task.detach?.();
    }, Math.max(300, graceMs));
  }

  /**
   * Faz 10: duraklat. Çalışan görev cancelled edilip paramlarıyla kuyruğun önüne
   * yeniden eklenir; kuyruk `held` ile TUTULUR — resume()'a dek hiçbir görev
   * başlamaz (önceki sürümde pompa hemen devam ettiği for pause fiilen
   * "yeniden başlat" davranıyordu). Savunma/hayatta-kalma görevleri yine de çalışır (İ6);
   * onlardan sonra kuyruk tutulmaya devam eder.
   */
  pause(reason = "paused"): boolean {
    const cur = this.current;
    if (!cur && this.queue.length === 0) return false;
    this.held = true;
    if (cur) {
      abortToken(cur.token, reason);
      this.armForceDetach(cur);
      this.emit("taskAbort", this.summarize(cur), reason);
      if (cur.def.requeueOnPreempt !== false) {
        const clone: InternalTask = {
          id: newId(),
          seq: -1, // front of same priority
          def: cur.def,
          state: "queued",
          token: freshToken(),
          makeRunner: cur.makeRunner
        };
        this.queue.unshift(clone);
        this.sortQueue();
      }
    }
    this.emit("held", true);
    this.emitUpdate();
    return true;
  }

  /** A paused queue with nothing left in it is not paused any more, else the next job would never start. */
  private endEmptyHold() {
    if (!this.held || this.current || this.queue.length) return;
    this.held = false;
    this.emit("held", false);
  }

  /** duraklatmayı kaldır — kuyruk kaldığı yerden akar */
  resume(): boolean {
    if (this.held) {
      this.held = false;
      this.emit("held", false);
    }
    void this.pump();
    this.emitUpdate();
    return this.queue.length > 0 || this.current != null;
  }

  get isHeld(): boolean {
    return this.held;
  }

  get currentSummary(): TaskSummary | null {
    return this.current ? this.summarize(this.current) : null;
  }

  get queueSummaries(): TaskSummary[] {
    return this.queue.map((t) => this.summarize(t));
  }

  get historySummaries(): TaskSummary[] {
    return [...this.history];
  }

  private preempt(cur: InternalTask, reason: string) {
    abortToken(cur.token, reason);
    this.armForceDetach(cur);
    this.emit("taskAbort", this.summarize(cur), reason);
    if (cur.def.requeueOnPreempt !== false) {
      // aynı def yeni görev olarak kuyruğa geri girer (öncelik sırasına göre yerleşir)
      const clone: InternalTask = {
        id: newId(),
        seq: this.seq++,
        def: cur.def,
        state: "queued",
        token: freshToken(),
        makeRunner: cur.makeRunner
      };
      this.queue.push(clone);
      this.sortQueue();
    }
  }

  private sortQueue() {
    this.queue.sort((a, b) => b.def.priority - a.def.priority || a.seq - b.seq);
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length > 0) {
        this.sortQueue();
        // İ6: a paused bot still defends itself and eats, and stays paused after that
        if (this.held && this.queue[0]!.def.priority < PRIORITY.DEFENSE) break;
        const task = this.queue.shift()!;
        this.current = task;
        task.state = "running";
        this.emitUpdate();

        // Runner, iptali yutan bir await'te ASILI kalabilir (issue #4) —
        // detach yarışıyla kuyruk asla rehin kalmaz; zombi arkada söner.
        const runPromise = (async () => {
          if (this.ready && task.def.priority < PRIORITY.DEFENSE) {
            await this.ready(task.token);
            if (task.token.cancelled) throw new Error(task.token.reason ?? "cancelled");
          }
          const runner = task.makeRunner();
          await runner(task.token, (p) => {
            task.progress = p;
            this.emitUpdate();
          });
        })();
        const outcome = await Promise.race([
          runPromise.then(
            () => "done" as const,
            (err) => {
              task.error = err instanceof Error ? err.message : String(err);
              return "error" as const;
            }
          ),
          new Promise<"detached">((res) => {
            task.detach = () => res("detached");
          })
        ]);
        task.detach = undefined;
        if (task.forceTimer) {
          clearTimeout(task.forceTimer);
          task.forceTimer = undefined;
        }

        if (outcome === "detached") {
          task.state = "cancelled";
          task.error = task.token.reason ?? "force-detached (runner hung)";
          abortToken(task.token, task.error);
          // geç de olsa biterse sonucu yok say — görev çoktan tarihe yazıldı
          void runPromise.catch(() => {});
          this.emit("taskDetached", this.summarize(task));
          this.emit("taskAbort", this.summarize(task), task.error);
        } else if (outcome === "error") {
          task.state = task.token.cancelled ? "cancelled" : "failed";
        } else {
          task.state = task.token.cancelled ? "cancelled" : "done";
        }
        this.pushHistory(task);
        if (this.current === task) this.current = null;
        this.endEmptyHold();
        this.emitUpdate();
      }
    } finally {
      this.pumping = false;
    }
  }

  private pushHistory(task: InternalTask) {
    this.history.push(this.summarize(task));
    if (this.history.length > 50) this.history.splice(0, this.history.length - 50);
    if (task.state === "failed") this.emit("taskFailed", this.summarize(task), task.error);
    if (task.state === "done") this.emit("taskDone", this.summarize(task));
  }

  private summarize(t: InternalTask): TaskSummary {
    return {
      id: t.id,
      type: t.def.type,
      label: t.def.label,
      state: t.state,
      progress: t.progress,
      error: t.error
    };
  }

  private emitUpdate() {
    this.emit("update");
  }
}
