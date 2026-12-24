import type { TaskDef, TaskRunner } from "./TaskQueue";

export interface SavedJob {
  def: TaskDef;
  makeRunner: () => TaskRunner;
}

export interface Place {
  x: number;
  y: number;
  z: number;
  dimension: string;
}

/**
 * Fights and following have their own memory, and so has a build. Withdraw, fetch and drop would
 * hand out the full number once more.
 */
const RESUMABLE = new Set([
  "goto", "parkour-goto", "collect-wood", "collect-block", "collect-drops", "mine", "craft", "deposit",
  "hunt", "cook", "acquire-food", "till", "plant", "harvest", "farm-cycle", "fishing", "dig-area"
]);
const NEAR = 48;
const WAIT_MS = 90_000;
const SETTLE_MS = 2_500;
const MAX_TRIES = 3;
const TRIES_WINDOW_MS = 10 * 60_000;

/**
 * Jobs that a lost connection interrupted. They start again only where the bot was: a server that
 * puts it in a lobby first must not have its lobby dug up.
 */
export class ResumeJobs {
  private saved: { jobs: SavedJob[]; at: Place; until: number } | null = null;
  private nearSince = 0;
  /** a server that kicks the bot because of the job gets it three times at most */
  private readonly tries = new WeakMap<TaskDef, { n: number; first: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  save(jobs: SavedJob[], at: Place | null): number {
    const t = this.now();
    const good = jobs.filter(({ def }) => {
      if (!RESUMABLE.has(def.type)) return false;
      const seen = this.tries.get(def);
      return !seen || seen.n < MAX_TRIES || t - seen.first > TRIES_WINDOW_MS;
    });
    // a second loss before the first was made good keeps what is still waiting
    if (!good.length) {
      if (this.saved) this.saved.until = 0;
      this.nearSince = 0;
      return this.waiting;
    }
    this.saved = at ? { jobs: good, at, until: 0 } : null;
    this.nearSince = 0;
    return this.saved ? good.length : 0;
  }

  get waiting(): number {
    return this.saved?.jobs.length ?? 0;
  }

  drop(): void {
    this.saved = null;
  }

  /** Ask twice a second while online: the jobs to start now, "gone" when the bot did not come back there. */
  poll(at: Place): SavedJob[] | "gone" | null {
    const saved = this.saved;
    if (!saved) return null;
    const t = this.now();
    if (!saved.until) saved.until = t + WAIT_MS;
    const near = at.dimension === saved.at.dimension && Math.hypot(at.x - saved.at.x, at.y - saved.at.y, at.z - saved.at.z) <= NEAR;
    if (!near) {
      this.nearSince = 0;
      if (t < saved.until) return null;
      this.saved = null;
      return "gone";
    }
    this.nearSince ||= t;
    if (t - this.nearSince < SETTLE_MS) return null;
    this.saved = null;
    for (const { def } of saved.jobs) {
      const seen = this.tries.get(def);
      this.tries.set(def, seen && t - seen.first <= TRIES_WINDOW_MS ? { n: seen.n + 1, first: seen.first } : { n: 1, first: t });
    }
    return saved.jobs;
  }
}
