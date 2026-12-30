import type { Block } from "prismarine-block";
import type { BotInstance } from "../../core/BotInstance";
import { PRIORITY, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import type { TaskSummary } from "../../types";
import { runSmartCollectDrops } from "../gather/smartGather";
import { nameOnServer, shouldSkipBlock } from "./blocks";
import { creativeEnsureItem, isCreativeMode } from "./creative";
import { nameOf, namesToday, nameThere, viewOf } from "./oldNames";
import { JobBoard, nextInLayer, nextMove, orderBlocksPrinter, owe, settle, type BuildJob } from "./jobs";
import { loadParsedSchematic, materialCounts } from "./library";
import { holds, isFullCube, isLiquid, isReplaceableBlock, namesMatch, sleep } from "./maneuver";
import { cellsTakenBack, forgetTakenBack, standStill } from "./click";
import { canPlaceFromHere, closeOpened, distToBlock, finishAll, guardRoutePlacing, guardStructure, itemNameForBlock, lookAgain, pathNear, placeBlockAt, placeDist, PLACE_REACH, putSlabsBack, standsThere } from "./place";
import { cleanupScaffolds, ScaffoldTracker } from "./scaffold";
import { comesBack } from "./tools";
import { pickUpAround, type PickUpOptions } from "./drops";
import { ChestStockIndex, containersAround, fetchFromStorage, fetchManyFromStorage, inventorySpaceFor, makeInventoryRoom, remembered, scanNearbyStorage } from "./stock";
import { withdrawBuildMaterials } from "./storage";
import { planStage } from "./stage";
import { materialsOf } from "./finish";
import { attachOffset, doorSides, goesAfterDoor, hingeNeighbors, hingeSpoiledBy, isTurned, needsNeighbor, preferredOffsets, type BlockProps, type Offset } from "./attach";
import { normalizeRotateY, type BuildTransform, type RotateY } from "./transform";
import {
  emptyBuildRuntime,
  normalizePlaceOrder,
  type BuildOrigin,
  type BuildPlaceOrder,
  type BuildPlacedBlock,
  type BuildRuntime,
  type MaterialNeed,
  type SchematicBlock
} from "./types";
import { createTeam, endTeam, findTeam, type BuildTeam } from "./team";
import { cellKey, forgetNoWay, isBoxedIn, isShutIn, towerWorld } from "./tower";
import { v3 } from "./vec3util";

/**
 * Faz 14–17 — schematic construction engine.
 * Issue #3 rewrite: chest stock ledger, 3D-printer layer mode, stall watchdog,
 * mid-build repair, creative support, reconnect resume, honest scaffold cleanup.
 */

interface BuildOpts {
  schematicId: string;
  origin: BuildOrigin;
  allowPartial?: boolean;
  /** acquire missing materials before/while building */
  collectMissing?: boolean;
  /** placement strategy (default printer) */
  placeOrder?: BuildPlaceOrder | string;
  versionHint?: string;
  rotateY?: RotateY | number;
  mirrorX?: boolean;
  mirrorZ?: boolean;
  /** auto-resume this build after a disconnect (default true) */
  resumeOnReconnect?: boolean;
  /** other bots that build along (bot ids) */
  helpers?: string[];
  /** set for each bot of a team */
  teamId?: string;
}

/** The five materials most is needed of: "stone×8, oak_planks×3" */
const amounts = (need: Map<string, number>) => [...need].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, c]) => `${n}×${c}`).join(", ");

/** Every bot's build service, so the bots of a team find each other. */
const services = new Map<string, BuildService>();

export function forgetBuilder(botId: string) {
  services.get(botId)?.stopBuild("bot removed");
  services.delete(botId);
}

/** The bot has none of what the open blocks need; in a team another one may. */
class OutOfMaterial extends Error {}

interface BuildSession {
  schematicId: string;
  dimension: string;
  origin: { x: number; y: number; z: number };
  opts: BuildOpts;
  resumeOnReconnect: boolean;
  startedAt: number;
  /** it got past the material check: after an interruption it goes on with what there is */
  begun: boolean;
  /** cells that are done, and whether this build placed the block */
  done: Map<string, "placed" | "skipped">;
  /** temporary blocks taken down before the end because their material was needed, and how many blocks stood then */
  reclaimed: number;
  reclaimedAt: number;
  saidNoTemp: boolean;
  /** it knows what is in the containers around; before that `containers` = those it saw from where it began */
  looked: boolean;
  containers: ReturnType<typeof containersAround>;
}

const jobKey = (job: BuildJob) => `${job.wx},${job.wy},${job.wz}`;
/** The cell holds the planned block, or what becomes it with one more click (dirt for a field, a pot without its flower). */
const stands = (now: Block, name: string) => holds(now, name) || itemNameForBlock(name).some((n) => namesMatch(now.name, n));

/** Everything the placement loop needs (also reused by the verify pass). */
interface LoopCtx {
  token: TaskToken;
  report: ProgressFn;
  board: JobBoard;
  needLedger: Map<string, number>;
  creative: boolean;
  allowPartial: boolean;
  collectMissing: boolean;
  placeOrder: BuildPlaceOrder;
  schematicName: string;
  /** only when several bots build together */
  team?: { team: BuildTeam; forced: boolean };
}

const ACTIVE_PHASES = new Set(["preparing", "acquiring", "building", "verifying", "cleanup"]);
const BUILD_TASKS = new Set(["build", "build-acquire", "build-acquire-plan", "build-scan", "collect-build-materials"]);
/** A block that is gone again so often does not stay: ice beside a torch, or somebody takes it. */
const MAX_REPAIRS = 5;
/**
 * Issue #6 — watchdog latency: the old fixed 25s window meant 75s+ before a
 * poison block was dropped. First stall waits STALL_MS; once in recovery mode
 * every next step only waits STALL_RECOVERY_MS, so a stuck cell is recovered
 * or failed in ≤ ~40s wall time (18 + 10 + 10).
 */
const NEIGHBORS = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as const;
const BESIDE = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
/** printer order: how many layers from the lowest open one are worked on */
const LAYERS_AHEAD = 4;
const STALL_MS = 18_000;
const STALL_RECOVERY_MS = 10_000;
/** Recovery-step sub-op budgets (issue #6: 6–8s awaits made cancel feel dead). */
const RECOVERY_PATH_MS = 4_000;
const RECOVERY_COLLECT_MS = 5_000;
const REPAIR_TICK_MS = 12_000;
/** How far from the bot containers count as storage of the build. */
const STORAGE_RADIUS = 32;
/** What it takes from a chest to climb and bridge with. */
const TEMPORARY_STACK = 64;
/** World-search budget per material — an unfindable block must not eat the whole build (issue #3 "loop" feel). */
const MATERIAL_GATHER_BUDGET_MS = 120_000;
/** In a team the others may be waiting for this bot: no search for one material goes on longer. */
const TEAM_SEARCH_MS = 240_000;

/** Token that also cancels when a time budget runs out (structural TaskToken). */
function budgetToken(parent: TaskToken, budgetMs: number, reason: string): TaskToken {
  const deadline = Date.now() + budgetMs;
  return {
    get cancelled() {
      return parent.cancelled || Date.now() > deadline;
    },
    get reason() {
      return parent.cancelled ? parent.reason : Date.now() > deadline ? reason : undefined;
    }
  };
}

export class BuildService {
  private runtime: BuildRuntime = emptyBuildRuntime();
  private scaffolds = new ScaffoldTracker();
  /** live chest/shulker stock ledger (survival material planning) */
  readonly stock = new ChestStockIndex(() => ({ dimension: this.instance.runtime.dimension, position: this.instance.bot?.entity?.position ?? null }));
  private session: BuildSession | null = null;
  private lastScanAt: number | null = null;
  private resumeTimer: NodeJS.Timeout | null = null;
  /**
   * Service-level cancel gate. stop/hardReset trip this so fire-and-forget
   * pathfinding (scaffold cleanup, mid-await place) cannot keep the bot stuck
   * after the user aborts — even if the TaskQueue token is already cancelled.
   */
  private cancelGate: { cancelled: boolean; reason?: string } = { cancelled: false };
  /** Bumped on stop/reset and when a new run claims the engine — stale catch blocks must not clobber UI. */
  private runId = 0;
  /** Bumped to cancel pending re-freeze timers (must not kill a new goto/build after reset). */
  private freezeEpoch = 0;
  /** True while runBuild is on the call stack (including hung dig/pathNear). */
  private runnerActive = false;

  /** The team this bot is building with right now. */
  private team: BuildTeam | null = null;
  /** the user paused the tasks of this bot */
  private paused = false;

  /** the bot the build works with; names of blocks and items are those of today on every server (oldNames.ts) */
  private get instance(): BotInstance {
    return viewOf(this.raw);
  }

  constructor(private readonly raw: BotInstance) {
    services.set(raw.config.id, this);
    raw.tasks.on("held", (held: boolean) => this.onHeld(held));
    raw.tasks.on("update", () => this.onTasks());
  }

  // ---------------------------------------------------------------- runtime & UI

  getRuntime(): BuildRuntime {
    return {
      ...this.runtime,
      materials: this.runtime.materials.map((m) => ({ ...m })),
      origin: this.runtime.origin ? { ...this.runtime.origin } : null,
      lastBlock: this.runtime.lastBlock ? { ...this.runtime.lastBlock } : null,
      recentBlocks: this.runtime.recentBlocks.map((b) => ({ ...b })),
      transform: { ...this.runtime.transform },
      storage: this.stock.toInfo(this.lastScanAt),
      team: this.team?.info() ?? this.runtime.team ?? null
    };
  }

  private lastEmitAt = 0;
  private pendingEmit = false;

  private emit(force = false) {
    const now = Date.now();
    // a socket event per block froze the UI — throttle
    if (!force && now - this.lastEmitAt < 120) {
      this.pendingEmit = true;
      return;
    }
    this.lastEmitAt = now;
    this.pendingEmit = false;
    this.instance.emit("build", { botId: this.instance.config.id, build: this.getRuntime() });
  }

  private flushEmit() {
    if (this.pendingEmit) this.emit(true);
  }

  private log() {
    return this.instance.getLogger();
  }

  private setPhase(phase: BuildRuntime["phase"], label?: string, error?: string) {
    this.runtime.phase = phase;
    if (label != null) this.runtime.label = label;
    if (error != null) this.runtime.error = error;
    if (phase === "verifying" || phase === "cleanup") this.runtime.activity = this.runtime.activityMaterial = null;
    // terminal phases must not keep a stall badge / activity strip
    if (phase === "failed" || phase === "cancelled" || phase === "done" || phase === "idle") {
      this.runtime.stuck = null;
      if (phase !== "done") {
        this.runtime.activity = null;
        this.runtime.activityMaterial = null;
      }
    }
    this.emit(true);
  }

  private setActivity(text: string | null, material?: string | null) {
    this.runtime.activity = text;
    this.runtime.activityMaterial = material ?? null;
    if (text) this.runtime.label = text;
    this.emit(true);
  }

  /** Immediately release pathfinder / dig / movement keys so the bot is free. */
  private freezeBot() {
    const bot = this.instance.bot;
    if (!bot) return;
    try {
      const pf = bot.pathfinder as unknown as { setGoal?(g: null): void; stop?(): void };
      pf.stop?.();
      pf.setGoal?.(null);
    } catch {
      /* */
    }
    try {
      (bot as unknown as { stopDigging?(): void }).stopDigging?.();
    } catch {
      /* */
    }
    try {
      bot.clearControlStates();
    } catch {
      /* */
    }
    try {
      const win = (bot as { currentWindow?: { id?: number } | null }).currentWindow;
      if (win) bot.closeWindow(win as never);
    } catch {
      /* */
    }
  }

  /** Arm a fresh gate for a new build run (after a previous abort). */
  private armCancelGate() {
    this.cancelGate = { cancelled: false };
    this.freezeEpoch++; // drop any leftover re-freeze pulses from a prior stop
  }

  /** Trip the gate so every linked token and cleanup loop exits ASAP. */
  private tripCancelGate(reason: string) {
    this.cancelGate.cancelled = true;
    this.cancelGate.reason = reason;
    this.runId++; // invalidate any in-flight runBuild catch/finally that would rewrite phase
  }

  /**
   * Keep freezing while the build runner is still stuck inside dig/pathNear.
   * Stops as soon as runnerActive clears or a new run arms the gate (freezeEpoch).
   * issue #4 leftover: a few residual pulses while the runner is still inside
   * dig/pathNear. Capped at 2s so it cannot fight a new task (issue #14).
   */
  private scheduleReFreeze() {
    const epoch = ++this.freezeEpoch;
    const bot = this.instance.bot;
    const startedAt = Date.now();
    const pulse = (delayMs: number) => {
      setTimeout(() => {
        if (epoch !== this.freezeEpoch) return;
        if (!this.instance.bot || this.instance.bot !== bot) return;
        if (!this.cancelGate.cancelled) return;
        // Runner already exited — only the early pulses still fire for residual pathfinder.
        if (!this.runnerActive && delayMs > 250) return;
        this.freezeBot();
        const next = delayMs < 800 ? Math.min(800, delayMs * 2) : 800;
        // Residual pulses only — a 60s freeze fight with the next task is issue #14.
        if (Date.now() - startedAt < 2_000) pulse(next);
      }, delayMs);
    };
    pulse(50); // 50 → 100 → 200 → 400 → 800 → 800… (tek zincir)
  }

  /** Free body: cancel pathfinder-driving tasks that would re-grab the bot after build abort. */
  private freeBodyAfterAbort(reason: string) {
    this.freezeBot();
    try {
      this.instance.combat.pauseCompanionPathing(10_000, reason);
    } catch {
      /* combat optional during early boot */
    }
    // Cancel any pathing tasks still in the queue so Stop means the bot stands still.
    const pathTypes = new Set(["follow", "goto", "goto-player", "parkour-goto", "goto-waypoint"]);
    const cur = this.instance.tasks.currentSummary;
    if (cur && pathTypes.has(cur.type)) this.instance.tasks.cancel(cur.id, reason);
    for (const t of this.instance.tasks.queueSummaries) {
      if (pathTypes.has(t.type)) this.instance.tasks.cancel(t.id, reason);
    }
  }

  /**
   * Task token that also dies when stop/hardReset trips the service gate.
   * Used for pathNear / place / cleanup so panel abort is never ignored.
   */
  private linkToken(token: TaskToken): TaskToken {
    const gate = this.cancelGate;
    return {
      get cancelled() {
        return token.cancelled || gate.cancelled;
      },
      set cancelled(v: boolean) {
        token.cancelled = v;
      },
      get reason() {
        if (gate.cancelled) return gate.reason ?? token.reason;
        return token.reason;
      },
      set reason(v: string | undefined) {
        token.reason = v;
      }
    };
  }

  /** Cancel every build-related task currently queued or running. */
  private cancelBuildTasks(reason: string) {
    const cur = this.instance.tasks.currentSummary;
    if (cur && BUILD_TASKS.has(cur.type)) this.instance.tasks.cancel(cur.id, reason);
    for (const t of this.instance.tasks.queueSummaries) {
      if (BUILD_TASKS.has(t.type)) this.instance.tasks.cancel(t.id, reason);
    }
  }

  /** Cancelled in the Tasks tab, also before it began: nobody works on it any more, so the panel must not wait for it. */
  private onTasks() {
    if (this.runnerActive || this.paused || this.runtime.resumePending || !ACTIVE_PHASES.has(this.runtime.phase)) return;
    if ([this.instance.tasks.currentSummary, ...this.instance.tasks.queueSummaries].some((t) => t && BUILD_TASKS.has(t.type))) return;
    this.leaveTeam();
    this.session = null;
    this.setPhase("cancelled", "cancelled");
  }

  /** Pause and Resume in the Tasks tab. */
  private onHeld(held: boolean) {
    const mine = [this.instance.tasks.currentSummary, ...this.instance.tasks.queueSummaries].some((t) => t?.type === "build");
    if (!mine || held === this.paused) return;
    if (held) this.showPaused();
    else {
      this.paused = false;
      this.setPhase("preparing", "goes on when it is its turn");
    }
  }

  /** The user paused the bot's tasks: the build keeps its place and goes on after Resume. */
  private showPaused() {
    this.paused = true;
    Object.assign(this.runtime, { stuck: null, activity: null, activityMaterial: null });
    this.setPhase("paused", "paused — goes on after Resume");
  }

  private pushBlockEvent(ev: BuildPlacedBlock) {
    this.runtime.lastBlock = ev;
    this.runtime.recentBlocks = [...this.runtime.recentBlocks.slice(-15), ev];
  }

  // ---------------------------------------------------------------- materials

  private countHaveItem(itemNames: string[]): number {
    const bot = this.instance.bot;
    if (!bot) return 0;
    let n = 0;
    for (const it of bot.inventory.items()) {
      if (itemNames.includes(it.name)) n += it.count;
    }
    return n;
  }

  private hasItemForBlock(blockName: string): boolean {
    return this.countHaveItem(itemNameForBlock(blockName)) > 0;
  }

  /** The blocks to place, under the names this server uses. */
  private placeable(blocks: SchematicBlock[]): SchematicBlock[] {
    const known = this.instance.bot?.registry.blocksByName;
    return blocks
      .filter((b) => !shouldSkipBlock(b.name, b.properties))
      .map((b) => {
        const name = known ? nameOnServer(b.name, (n) => n in known) : b.name;
        return name === b.name ? b : { ...b, name };
      });
  }

  /** Materials from a block list (preview / pre-build). */
  materialsFor(blocks: SchematicBlock[]): MaterialNeed[] {
    const needMap = materialCounts(blocks);
    return this.materialsFromNeedMap(needMap);
  }

  private materialsFromNeedMap(needMap: Record<string, number> | Map<string, number>): MaterialNeed[] {
    const bot = this.instance.bot;
    const creative = isCreativeMode(bot);
    const haveMap: Record<string, number> = {};
    if (bot) {
      for (const it of bot.inventory.items()) {
        haveMap[it.name] = (haveMap[it.name] ?? 0) + it.count;
      }
    }
    const entries = needMap instanceof Map ? [...needMap.entries()] : Object.entries(needMap);
    const out: MaterialNeed[] = [];
    for (const [name, need] of entries) {
      if (need <= 0) continue;
      const aliases = new Set([...itemNameForBlock(name), name]);
      let have = 0;
      for (const a of aliases) have += haveMap[a] ?? 0;
      const stored = creative ? 0 : this.stock.stockOf(aliases);
      const missing = creative ? 0 : Math.max(0, need - have - stored);
      const item = itemNameForBlock(name)[0];
      out.push({ name, ...(item && item !== name ? { item } : {}), need, have, stored, missing });
    }
    return out.sort((a, b) => b.missing - a.missing || b.need - a.need || a.name.localeCompare(b.name));
  }

  /**
   * Takes the temporary blocks down before the end, to build with them or to climb somewhere else. Not twice
   * without a block placed in between: what is needed again at once would come and go forever.
   */
  private async reclaim(token: TaskToken): Promise<boolean> {
    const { session, instance } = this;
    const { placed } = this.runtime;
    if (!session || session.reclaimedAt === placed || !this.scaffolds.records.some((r) => instance.bot && comesBack(instance.bot, r.name))) return false;
    session.reclaimedAt = placed;
    this.setActivity("Taking temporary blocks down, they are needed elsewhere…", null);
    const { cleared, stuck } = await cleanupScaffolds(instance, this.scaffolds, token, { onDigged: () => this.sweepUp(token) });
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    for (const r of stuck) this.scaffolds.record(r.x, r.y, r.z, r.name);
    session.reclaimed += cleared;
    return cleared > 0;
  }

  /**
   * Looks into the containers around, once in a build. That takes a while: a bot that has everything with it
   * does it only when something runs out, and then goes to those it saw at the beginning too.
   */
  private async lookAround(token: TaskToken): Promise<void> {
    const { session, runtime } = this;
    if (!session || session.looked || isCreativeMode(this.instance.bot)) return;
    const { phase, label } = runtime;
    this.setPhase("acquiring", "marking nearby storage…");
    this.stock.tryAllAgain();
    try {
      await scanNearbyStorage(
        this.instance,
        this.stock,
        { radius: STORAGE_RADIUS, maxContainers: 24, budgetMs: 60_000, also: session.containers },
        token,
        (l) => this.setActivity(l)
      );
      this.lastScanAt = Date.now();
    } catch (e) {
      if (token.cancelled) throw e;
    }
    session.looked = true;
    if (session.begun) this.setPhase(phase, label);
  }

  /** Something to climb and bridge with from the containers around. */
  private async fetchTemporary(token: TaskToken): Promise<boolean> {
    const { bot, config } = this.instance;
    if (!bot || isCreativeMode(bot)) return false;
    const names = config.movement.scaffoldBlocks.filter((n) => !config.inventory.bannedItems?.includes(n));
    await this.lookAround(token);
    if (this.stock.stockOf(names) <= 0) return false;
    if (bot.inventory.emptySlotCount() < 1) await makeInventoryRoom(this.instance, this.stock, new Set(names), 1, token, (l) => this.setActivity(l));
    return (await fetchFromStorage(this.instance, this.stock, names, TEMPORARY_STACK, token, (l) => this.setActivity(l))) > 0;
  }

  /** The build needs nothing that is not in the bag; bots that build together share theirs. */
  private allInTheBag(need: Map<string, number>, team: BuildTeam | null): boolean {
    const crew = team ? team.memberIds.map((id) => services.get(id)) : [this];
    return [...need].every(([name, n]) => crew.reduce((left, s) => left - (s?.countHaveItem([...new Set([...itemNameForBlock(name), name])]) ?? 0), n) <= 0);
  }

  /** Picks up what was just dug. */
  private async sweepUp(token: TaskToken, opts: Partial<PickUpOptions> = {}): Promise<void> {
    try {
      await pickUpAround(this.instance, token, this.scaffolds, { steps: 8, maxMs: 6_000, ...opts });
    } catch {
      /* what is out of reach stays */
    }
  }

  private temporaryNames(): string {
    return this.instance.config.movement.scaffoldBlocks.join(", ") || "dirt";
  }

  /** What keeps the bot from building where the server takes everything back. */
  private whyDenied(): string {
    const mode = String(this.instance.bot?.game?.gameMode ?? "");
    return /^(adventure|spectator)$/.test(mode) ? `the bot is in ${mode} mode` : "a protected area, or the bot lacks the permission";
  }

  private lastMaterialsAt = 0;

  /** Throttled ledger → materials refresh (per-block full recount was O(n²)). */
  private refreshMaterialsFromLedger(needLedger: Map<string, number>, force = false) {
    const now = Date.now();
    if (!force && now - this.lastMaterialsAt < 600) return;
    this.lastMaterialsAt = now;
    this.runtime.materials = this.materialsFromNeedMap(needLedger);
    this.emit(force);
  }

  private seedStockFromWorldMemory() {
    try {
      this.stock.refresh(remembered(this.instance), this.instance.bot);
    } catch {
      /* seed is best-effort */
    }
  }

  // ---------------------------------------------------------------- public API

  async previewMaterials(schematicId: string, versionHint?: string, transform?: BuildTransform) {
    const parsed = await loadParsedSchematic(schematicId, this.gameVersion(versionHint), transform);
    this.seedStockFromWorldMemory();
    const blocks = this.placeable(parsed.blocks);
    return {
      meta: parsed.meta,
      materials: this.materialsFor(blocks),
      /** left out: the server's version has no such block */
      unknown: Object.entries(parsed.unknown ?? {}).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      blockCount: blocks.length,
      size: { w: parsed.width, h: parsed.height, l: parsed.length },
      creative: isCreativeMode(this.instance.bot),
      storage: this.stock.toInfo(this.lastScanAt),
      transform: {
        rotateY: normalizeRotateY(transform?.rotateY),
        mirrorX: Boolean(transform?.mirrorX),
        mirrorZ: Boolean(transform?.mirrorZ)
      }
    };
  }

  /** What the bot plays with, not what the server entry says ("auto"). */
  private gameVersion(hint?: string): string {
    return this.instance.bot?.version || hint || "1.20.4";
  }

  /** Scan & mark nearby containers into the stock ledger (no withdrawing). */
  enqueueScanStorage(radius = 32) {
    return this.instance.tasks.enqueue(
      {
        type: "build-scan",
        label: `mark storage (r${radius})`,
        priority: PRIORITY.USER,
        params: { radius },
        requeueOnPreempt: true
      },
      () => async (token, report) => {
        this.seedStockFromWorldMemory();
        this.setActivity("Marking nearby storage…");
        report({ done: 0, total: 1, label: "storage scan" });
        const res = await scanNearbyStorage(
          this.instance,
          this.stock,
          { radius, maxContainers: 32, budgetMs: 120_000 },
          token,
          (label) => this.setActivity(label)
        );
        this.lastScanAt = Date.now();
        this.setActivity(null);
        this.runtime.label = `storage marked: ${res.scanned} containers`;
        this.emit(true);
        report({ done: 1, total: 1, label: `containers: ${res.scanned}` });
        this.log().success("Storage scan finished", `${res.scanned} containers indexed`);
      }
    );
  }

  /**
   * Queue the missing-material acquisition as its own task
   * (drops → storage ledger → craft chain → gather).
   */
  enqueueCollectMissing(opts: { schematicId: string; versionHint?: string; transform?: BuildTransform }) {
    const sid = opts.schematicId.trim();
    if (!sid) throw new Error("Schematic id required");

    return this.instance.tasks.enqueue(
      {
        type: "build-acquire",
        label: `missing materials: ${sid.slice(0, 8)}…`,
        priority: PRIORITY.USER,
        params: { schematicId: sid },
        requeueOnPreempt: true
      },
      () => async (token, report) => {
        if (isCreativeMode(this.instance.bot)) {
          this.setPhase("idle", "creative mode — materials not needed");
          report({ done: 1, total: 1, label: "creative" });
          return;
        }
        this.setActivity("Preparing material list…");
        this.setPhase("acquiring", "material list…");
        report({ done: 0, total: 1, label: "material list…" });
        const parsed = await loadParsedSchematic(sid, this.gameVersion(opts.versionHint), opts.transform).catch((e) => {
          const msg = e instanceof Error ? e.message : String(e);
          this.setPhase("failed", msg, msg);
          throw e;
        });
        const blocks = this.placeable(parsed.blocks);
        const refresh = () => {
          this.runtime.materials = this.materialsFor(blocks);
          this.emit(true);
        };
        this.seedStockFromWorldMemory();
        refresh();

        // mark nearby storage so chest stock counts as available
        try {
          await scanNearbyStorage(
            this.instance,
            this.stock,
            { radius: 32, maxContainers: 24, budgetMs: 60_000 },
            token,
            (label) => this.setActivity(label)
          );
          this.lastScanAt = Date.now();
        } catch (e) {
          if (token.cancelled) throw e;
        }
        refresh();

        try {
          this.setActivity("Picking up dropped items…", null);
          report({ done: 0, total: 1, label: "drops…" });
          await this.instance.gather.runCollectDrops(undefined, 28, token, (p) => {
            report(p);
            this.setActivity(p.label ?? "Drops…", null);
            refresh();
          });
        } catch (e) {
          if (token.cancelled) throw e;
        }
        refresh();

        const missing = this.materialsFor(blocks).filter((m) => m.missing > 0);
        if (!missing.length) {
          this.setActivity(null, null);
          this.setPhase("idle", "no missing materials");
          report({ done: 1, total: 1, label: "nothing missing" });
          return;
        }

        let i = 0;
        for (const m of missing) {
          if (token.cancelled) throw new Error(token.reason ?? "cancelled");
          i++;
          this.setActivity(`Collecting: ${m.name} ×${m.missing} (${i}/${missing.length})`, m.name);
          report({ done: i - 1, total: missing.length, label: `collect ${m.name} ×${m.missing}` });
          try {
            await this.acquireOneMaterial(m.name, m.missing, token, report, refresh);
          } catch (e) {
            if (token.cancelled) throw e;
            this.log().warn(`Could not collect material: ${m.name}`, e instanceof Error ? e.message : String(e));
            this.setActivity(`Failed: ${m.name} — ${e instanceof Error ? e.message : String(e)}`, m.name);
          }
          refresh();
        }

        const still = this.materialsFor(blocks).filter((m) => m.missing > 0);
        refresh();
        this.setActivity(null, null);
        const label =
          still.length === 0
            ? "materials complete"
            : `partial: still missing ${still
                .slice(0, 4)
                .map((m) => `${m.name}×${m.missing}`)
                .join(", ")}`;
        this.setPhase(still.length === 0 ? "idle" : "failed", label, still.length ? label : undefined);
        report({ done: missing.length, total: missing.length, label });
        this.log().info("Missing-material collection finished", label);
      }
    );
  }

  /**
   * Abort in-flight build immediately. Does NOT start scaffold cleanup —
   * background dig/path was leaving the bot stuck after Stop / Reset work.
   * Scaffolds are abandoned (cleared from the ledger); user can dig manually.
   */
  stopBuild(reason = "build stopped") {
    this.leaveTeam();
    this.tripCancelGate(reason);
    this.cancelBuildTasks(reason);
    this.session = null;
    this.paused = false;
    this.runtime.resumePending = false;
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
    // abandon temporary-block ledger without walking/digging (keeps bot free)
    if (this.scaffolds.count) {
      this.runtime.scaffoldsLeft += this.scaffolds.count;
      this.log().info("Build stop — scaffolds abandoned (no dig)", `${this.scaffolds.count} left in world`);
    }
    this.scaffolds.clear();
    this.freeBodyAfterAbort(reason);
    this.scheduleReFreeze();

    this.runtime.phase = this.runtime.phase === "idle" ? "idle" : "cancelled";
    this.runtime.label = reason;
    this.runtime.error = reason;
    this.runtime.activity = null;
    this.runtime.activityMaterial = null;
    this.runtime.stuck = null;
    this.emit(true);
    this.log().info("Build stopped", reason);
  }

  /** Out of the team; the others go on without this bot and remove what it left standing. */
  private leaveTeam() {
    const team = this.team;
    if (!team) return;
    this.team = null;
    team.leave(this.instance.config.id, this.scaffolds.records);
  }

  /** Stops the build for every bot of the team. */
  stopTeam(reason = "build stopped") {
    const team = this.team;
    if (team) {
      for (const id of team.memberIds) if (id !== this.instance.config.id) services.get(id)?.stopBuild(reason);
      endTeam(team.id);
    }
    this.stopBuild(reason);
  }

  /** Reset everything: build runtime + scaffolds (bot stays connected and free). */
  hardReset(reason = "build reset") {
    this.leaveTeam();
    this.tripCancelGate(reason);
    this.cancelBuildTasks(reason);
    this.session = null;
    this.paused = false;
    this.runtime.resumePending = false;
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
    this.scaffolds = new ScaffoldTracker();
    this.freeBodyAfterAbort(reason);
    this.scheduleReFreeze();
    this.runtime = emptyBuildRuntime();
    this.runtime.label = reason;
    this.emit(true);
    this.log().info("Build hard-reset", reason);
  }

  /** Bot lost connection: freeze state and (optionally) resume on spawn. */
  onDisconnect() {
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
    if (!this.session?.resumeOnReconnect || this.runtime.resumePending) return;
    if (!ACTIVE_PHASES.has(this.runtime.phase) && !this.paused) return;
    this.leaveTeam(); // the others take its part; it finds back through the team id
    this.runtime.resumePending = true;
    this.setPhase("paused", this.paused ? "connection lost — still paused after it" : "connection lost — will resume after respawn");
    this.log().warn("Build paused", "disconnected mid-build; auto-resume is armed");
  }

  /** The bot died in the Nether or went through a portal: the same coordinates are another place now. */
  private elsewhere(): string | null {
    const there = this.session?.dimension;
    const here = this.instance.runtime.dimension;
    const world = (d: string) => (d === "overworld" ? "the overworld" : d.replace(/_/g, " "));
    return there && there !== here ? `the build is in ${world(there)}, the bot in ${world(here)}` : null;
  }

  /** Bot (re)spawned: resume a paused build (placement skips finished blocks), or stop one the bot has left behind. */
  onSpawn() {
    if (!this.session) return;
    const away = this.elsewhere();
    if (away && this.runnerActive) {
      this.cancelGate.cancelled = true;
      this.cancelGate.reason = away;
    }
    if (away || !this.runtime.resumePending) return;
    const session = this.session;
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      if (!this.runtime.resumePending || this.session !== session || this.elsewhere()) return;
      if (!this.instance.bot || this.instance.status !== "online") return;
      this.runtime.resumePending = false;
      const teamId = session.opts.teamId;
      if (teamId && (findTeam(teamId)?.over ?? true)) {
        this.session = null;
        this.setPhase("done", "the other bots finished it");
        return;
      }
      this.log().info("Resuming build after reconnect", session.schematicId.slice(0, 8));
      const paused = this.paused;
      try {
        this.enqueueBuild(
          {
            ...session.opts,
            schematicId: session.schematicId,
            origin: { mode: "coords", x: session.origin.x, y: session.origin.y, z: session.origin.z }
          },
          session
        );
        if (paused) this.instance.tasks.pause("paused before the connection was lost");
      } catch (e) {
        this.log().error("Build resume failed", e instanceof Error ? e.message : String(e));
      }
    }, 2_500);
  }

  /** `from` = the interrupted build this one goes on with. */
  enqueueBuild(opts: BuildOpts, from?: BuildSession): TaskSummary {
    const sid = opts.schematicId.trim();
    if (!sid) throw new Error("Schematic id required");
    if (opts.helpers?.length && !opts.teamId) return this.startTeam(opts);
    const team = findTeam(opts.teamId);
    if (opts.teamId && !team) throw new Error("This team build is over.");

    // its temporary blocks are still there; in a team the others have taken them over
    const temps = from && !team ? this.scaffolds : new ScaffoldTracker();
    const { repaired, fixedWrong } = this.runtime;
    this.scaffolds = new ScaffoldTracker();
    this.stopBuild("starting new build");
    this.scaffolds = temps;
    temps.keepWhole = false;
    this.runtime = emptyBuildRuntime();
    if (from) Object.assign(this.runtime, { repaired, fixedWrong });
    this.session = from ?? null; // a fresh one is created when the task starts running
    if (team) {
      team.join(this.instance.config.id, this.instance.config.username);
      this.team = team;
    }
    this.runtime.phase = "preparing";
    this.runtime.schematicId = sid;
    this.runtime.startedAt = from?.startedAt ?? Date.now();
    this.runtime.label = "preparing…";
    this.runtime.collectMissing = Boolean(opts.collectMissing);
    this.runtime.placeOrder = normalizePlaceOrder(opts.placeOrder);
    this.runtime.transform = {
      rotateY: normalizeRotateY(opts.rotateY),
      mirrorX: Boolean(opts.mirrorX),
      mirrorZ: Boolean(opts.mirrorZ)
    };
    this.emit();

    const task = this.instance.tasks.enqueue(
      {
        type: "build",
        label: `build: ${sid.slice(0, 8)}…`,
        priority: PRIORITY.USER,
        params: { ...opts },
        requeueOnPreempt: true
      },
      () => (token, report) => this.runBuild({ ...opts, schematicId: sid }, token, report)
    );
    if (this.instance.tasks.isHeld) this.showPaused(); // other jobs of this bot were paused before
    return task;
  }

  /** One build for several bots: the place is settled once, then each gets the same order. */
  private startTeam(opts: BuildOpts): TaskSummary {
    const me = this.instance;
    const { helpers, ...rest } = opts;
    const origin = this.resolveOrigin(opts.origin);
    const crew: BuildService[] = [this];
    for (const id of new Set(helpers)) {
      const s = services.get(id);
      if (!s) throw new Error("A chosen bot no longer exists.");
      if (s === this) continue;
      const other = s.instance;
      const name = other.config.username;
      if (!other.bot || other.status !== "online") throw new Error(`${name} is not online.`);
      if (other.config.serverId !== me.config.serverId) throw new Error(`${name} is on another server.`);
      if (other.runtime.dimension !== me.runtime.dimension) throw new Error(`${name} is in another dimension.`);
      crew.push(s);
    }
    const order: BuildOpts = { ...rest, origin: { mode: "coords", ...origin } };
    if (crew.length === 1) return this.enqueueBuild(order);
    const team = createTeam(crew.length);
    const tasks = crew.map((s) => s.enqueueBuild({ ...order, teamId: team.id }));
    this.log().info("Building together", crew.map((s) => s.instance.config.username).join(", "));
    crew.forEach((s, i) => {
      const now = s.instance.tasks.currentSummary;
      const busy = s.instance.tasks.isHeld ? "its tasks are paused" : now && now.id !== tasks[i]!.id && now.type !== "build" ? `busy with: ${now.label}` : null;
      if (busy) this.log().warn(`${s.instance.config.username} joins later`, busy);
    });
    return tasks[0]!;
  }

  detach() {
    // connection teardown — keep the session so a reconnect can resume
    this.onDisconnect();
    if (!this.runtime.resumePending) {
      this.stopBuild("bot disconnected");
      this.scaffolds.clear();
      this.runtime = emptyBuildRuntime();
    }
    this.emit();
  }

  // ---------------------------------------------------------------- origin & acquire

  private resolveOrigin(origin: BuildOrigin): { x: number; y: number; z: number } {
    const bot = this.instance.bot;
    if (!bot || this.instance.status !== "online") throw new Error("Bot offline");

    if (origin.mode === "here") {
      return {
        x: Math.floor(bot.entity.position.x),
        y: Math.floor(bot.entity.position.y),
        z: Math.floor(bot.entity.position.z)
      };
    }
    if (origin.mode === "player") {
      const name = String(origin.player ?? "").trim();
      if (!name) throw new Error("Player name required");
      const ent = bot.players[name]?.entity;
      if (!ent) {
        const inTab = Boolean(bot.players[name]);
        throw new Error(
          inTab ? `${name} out of range — position unknown (get closer)` : `${name} not visible on server`
        );
      }
      return {
        x: Math.floor(ent.position.x),
        y: Math.floor(ent.position.y),
        z: Math.floor(ent.position.z)
      };
    }
    if (origin.x == null || origin.y == null || origin.z == null) {
      throw new Error("x,y,z required for coordinate origin");
    }
    return {
      x: Math.floor(Number(origin.x)),
      y: Math.floor(Number(origin.y)),
      z: Math.floor(Number(origin.z))
    };
  }

  /**
   * Acquire one material: drops → stock ledger fetch → craft chain → gather → craft retry.
   * `count` is ADDED to what the inventory already holds.
   */
  private async acquireOneMaterial(
    blockName: string,
    count: number,
    token: TaskToken,
    report: ProgressFn,
    refreshUI: () => void
  ) {
    const names = itemNameForBlock(blockName);
    const item = names[0] ?? blockName;
    const additional = Math.max(1, Math.floor(count));
    const targetHave = this.countHaveItem(names) + additional;
    const refresh = (label: string) => {
      this.runtime.activity = label;
      this.runtime.activityMaterial = blockName;
      this.runtime.label = label;
      refreshUI();
      report({ done: Math.min(this.countHaveItem(names), targetHave), total: targetHave, label });
    };

    // Before 1.13 the other parts of the program use the old names. There "planks" are any planks: good for
    // picking up, but nothing to ask for when it has to be birch.
    const there = nameThere(this.raw.bot, item);
    const asked = namesToday(this.raw.bot, there).length === 1 ? there : item;

    // 1) dropped items nearby
    try {
      refresh(`Searching ground: ${item}`);
      await runSmartCollectDrops(this.raw, there, 16, token, (p) => refresh(p.label ?? `Ground: ${item}`), 20_000);
    } catch (e) {
      if (token.cancelled) throw e;
    }
    if (this.countHaveItem(names) >= targetHave) return;

    // 2) marked storage (ledger) — withdraw only what is needed
    const storageNeed = targetHave - this.countHaveItem(names);
    if (this.stock.stockOf(names) > 0) {
      if (this.instance.bot && this.instance.bot.inventory.emptySlotCount() < 2) {
        await makeInventoryRoom(this.instance, this.stock, new Set(names), 3, token, (label) => refresh(label));
      }
      await fetchFromStorage(this.instance, this.stock, names, storageNeed, token, (label) => refresh(label));
    } else {
      await withdrawBuildMaterials(this.instance, names, storageNeed, token, (label) => refresh(label));
    }
    if (this.countHaveItem(names) >= targetHave) return;

    // 3) craft chain (e.g. dark_oak_fence → planks → log)
    if (this.instance.craft.canCraft(asked)) {
      try {
        refresh(`Craft chain: ${item} · target ${targetHave}`);
        await this.instance.craft.runCraftInline(asked, targetHave, token, (p) => refresh(p.label ?? `Craft: ${item}`));
      } catch (error) {
        if (token.cancelled) throw error;
        this.log().warn(`Craft chain incomplete: ${item}`, error instanceof Error ? error.message : String(error));
      }
    }
    if (this.countHaveItem(names) >= targetHave) return;

    // 4) last resort: gather the named resource in the world — with a hard time
    // budget so one unfindable material cannot stall the whole build for ~6+ min
    refresh(`Searching resource: ${item} · target ${targetHave}`);
    const scoped = budgetToken(token, MATERIAL_GATHER_BUDGET_MS, `${item}: search budget exceeded`);
    try {
      await this.instance.gather.runCollectBlock(asked, targetHave, scoped, (p) => refresh(p.label ?? `Collecting: ${item}`));
    } catch (e) {
      if (token.cancelled) throw e;
      this.log().warn(`Gather step ended: ${item}`, e instanceof Error ? e.message : String(e));
    }

    // raw inputs may have arrived — craft once more
    if (this.countHaveItem(names) < targetHave && this.instance.craft.canCraft(asked)) {
      await this.instance.craft.runCraftInline(asked, targetHave, token, (p) => refresh(p.label ?? `Craft: ${item}`));
    }
    refreshUI();
    if (this.countHaveItem(names) < targetHave) {
      throw new Error(`${item}: target ${targetHave}, found ${this.countHaveItem(names)}`);
    }
  }

  // ---------------------------------------------------------------- build run

  private async runBuild(opts: BuildOpts, rawToken: TaskToken, report: ProgressFn) {
    // New run may follow a stop/reset — clear the abort gate so work can proceed.
    this.armCancelGate();
    const myRun = ++this.runId;
    // Linked token: TaskQueue cancel OR panel stop/hardReset (cancelGate) both abort.
    const token = this.linkToken(rawToken);
    this.runnerActive = true;
    this.paused = false;
    const team = this.team;
    team?.setActive(this.instance.config.id, true);
    let backSoon = false;
    let stopTracking = () => {};

    const version = this.gameVersion(opts.versionHint);
    const placeOrder = normalizePlaceOrder(opts.placeOrder);
    const transform: BuildTransform = {
      rotateY: normalizeRotateY(opts.rotateY),
      mirrorX: Boolean(opts.mirrorX),
      mirrorZ: Boolean(opts.mirrorZ)
    };
    this.runtime.transform = {
      rotateY: transform.rotateY ?? 0,
      mirrorX: Boolean(transform.mirrorX),
      mirrorZ: Boolean(transform.mirrorZ)
    };
    this.runtime.placeOrder = placeOrder;
    this.runtime.collectMissing = Boolean(opts.collectMissing);
    this.runtime.resumePending = false;

    try {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      this.setPhase("preparing", "loading schematic…");
      const parsed = await loadParsedSchematic(opts.schematicId, version, transform);
      this.runtime.schematicName = parsed.meta.name;
      const unknown = new Map(Object.entries(parsed.unknown ?? {}));
      const leftOut = [...unknown.values()].reduce((a, b) => a + b, 0);
      if (leftOut) this.log().warn(`${leftOut} block(s) left out`, `Minecraft ${version} does not have: ${amounts(unknown)}`);
      const blocks = orderBlocksPrinter(this.placeable(parsed.blocks));

      // Origin FIRST — the old code resolved it AFTER material gathering, so a
      // "here" build started wherever the gather walk ended, not where the user stood.
      // A preempt/resume rerun reuses the session origin instead of re-resolving.
      const sameSession =
        this.session &&
        this.session.schematicId === opts.schematicId &&
        this.session.opts.placeOrder === opts.placeOrder;
      const origin = sameSession ? this.session!.origin : this.resolveOrigin(opts.origin);
      this.runtime.origin = origin;
      const left = sameSession && this.elsewhere();
      if (left) throw new Error(left);
      // above and below the world nothing can stand
      const { minY = 0, height = 256 } = (this.instance.bot?.game ?? {}) as { minY?: number; height?: number };
      const inWorld = blocks.filter((b) => origin.y + b.dy >= minY && origin.y + b.dy < minY + height);
      const outside = blocks.length - inWorld.length;
      if (outside) {
        const world = `the world goes from y ${minY} to ${minY + height - 1}`;
        if (!inWorld.length) throw new Error(`Nothing to build: ${world}`);
        this.log().warn(`${outside} block(s) left out`, world);
      }

      const session: BuildSession = {
        startedAt: Date.now(),
        begun: false,
        done: new Map(),
        reclaimed: 0,
        reclaimedAt: -1,
        saidNoTemp: false,
        looked: false,
        containers: [],
        dimension: this.instance.runtime.dimension,
        ...(sameSession ? this.session : {}),
        schematicId: opts.schematicId,
        origin,
        opts: { ...opts },
        resumeOnReconnect: opts.resumeOnReconnect !== false
      };
      this.session = session;

      const creative = isCreativeMode(this.instance.bot);
      this.runtime.creative = creative;

      const jobs: BuildJob[] = inWorld.map((block, i) => ({
        block,
        name: block.name,
        wx: origin.x + block.dx,
        wy: origin.y + block.dy,
        wz: origin.z + block.dz,
        ord: i,
        done: false,
        attempts: 0,
        retryAt: 0,
        unreachable: 0,
        reopened: false
      }));
      const board = new JobBoard(jobs);
      this.runtime.total = jobs.length;
      team?.setPlan(jobs.map((j) => ({ x: j.wx, y: j.wy, z: j.wz, name: j.name, props: j.block.properties })));

      // incremental need ledger (per-block full recount was O(n²) on big schematics)
      const needLedger = new Map<string, number>();
      const comesBack = await this.countStanding(board, needLedger, token, team);

      this.seedStockFromWorldMemory();
      this.refreshMaterialsFromLedger(needLedger, true);

      const ctx: LoopCtx = {
        token,
        report,
        board,
        needLedger,
        creative,
        allowPartial: Boolean(opts.allowPartial),
        collectMissing: Boolean(opts.collectMissing),
        placeOrder,
        schematicName: parsed.meta.name
      };

      this.scaffolds.needs = (item) => [...needLedger].reduce((sum, [name, n]) => (n > 0 && itemNameForBlock(name).includes(item) ? sum + n : sum), 0);

      // blocks that only stand the wrong way round give their item back
      const toGet = new Map([...needLedger].map(([n, c]) => [n, c - (comesBack.get(n) ?? 0)]));
      if (!creative && !session.begun && (team?.materials === "ok" || this.allInTheBag(toGet, team))) {
        // it can begin at once, and looks into the chests when something runs out
        session.containers = containersAround(this.instance.bot!, STORAGE_RADIUS);
        if (team) team.materials = "ok";
      } else if (!creative && !session.begun) {
        // mark nearby storage so chest stock counts as available material
        await this.lookAround(token);
        this.refreshMaterialsFromLedger(toGet, true);

        // a team collects strip by strip, else every bot would fetch the material for all of it
        if (opts.collectMissing && !team) {
          await this.preBuildAcquire({ ...ctx, needLedger: toGet });
        }

        const missing = team
          ? await this.teamMissing(team, toGet, Boolean(opts.collectMissing), token)
          : this.materialsFromNeedMap(toGet).filter((m) => m.missing > 0);
        if (missing.length && !opts.allowPartial) {
          const msg = `Missing materials: ${missing
            .slice(0, 5)
            .map((m) => `${m.item ?? m.name}×${m.missing}`)
            .join(", ")}${missing.length > 5 ? "…" : ""}`;
          this.setPhase("failed", msg, msg);
          this.log().warn("Build did not start — missing materials", msg);
          if (team) team.error = msg;
          throw new Error(msg + " (enable partial build or collect materials)");
        }
      }
      session.begun = true;
      if (this.instance.bot) forgetTakenBack(this.instance.bot);

      const rotLabel =
        transform.rotateY || transform.mirrorX || transform.mirrorZ
          ? ` · R${transform.rotateY ?? 0}${transform.mirrorX ? " mX" : ""}${transform.mirrorZ ? " mZ" : ""}`
          : "";
      this.setActivity(`Building: ${parsed.meta.name}`, null);
      this.setPhase("building", `build: ${parsed.meta.name}${rotLabel}`);
      this.log().info(
        `Build started: ${parsed.meta.name}`,
        `origin ${origin.x},${origin.y},${origin.z} · ${jobs.length} blocks · mode=${placeOrder}${creative ? " · creative" : ""}${rotLabel}`
      );

      // The pathfinder bridges with blocks of its own; they are temporary too. Taken from the world, not
      // from the place call: that one reports a failure when the server confirms late.
      const trackedBot = this.instance.bot!;
      /** cells it has just clicked, and with what: whoever stands beside them, that block is the bot's own */
      const bridged = new Map<string, { name: string; at: number }>();
      const trackPlaced = (old: Block | null, now: Block | null) => {
        if (!now || !old || old.boundingBox !== "empty") return;
        const name = nameOf(trackedBot, now);
        if (!this.instance.config.movement.scaffoldBlocks.includes(name)) return;
        const { x, y, z } = now.position;
        const click = bridged.get(cellKey(now.position));
        const own = click?.name === name && Date.now() - click.at < 5_000;
        if (own) bridged.delete(cellKey(now.position));
        else if (trackedBot.heldItem?.name !== name) return;
        if (placeDist(trackedBot, x + 0.5, y + 0.5, z + 0.5) > 6) return;
        // a dirt or cobblestone block of the structure itself
        if (this.scaffolds.plannedName(x, y, z) === name) return;
        // somebody else may have put it there
        const others =
          !own &&
          Object.values(trackedBot.players).some(
            (p) =>
              p.entity &&
              p.entity !== trackedBot.entity &&
              p.entity.position.distanceTo(now.position) < 7 &&
              !this.isTeammate(p.username)
          );
        if (!others && (!team || team.claimTemp(this.instance.config.id, x, y, z))) this.scaffolds.record(x, y, z, name);
      };
      trackedBot.on("blockUpdate", trackPlaced);
      guardStructure(trackedBot, this.scaffolds);
      const freePlacing = guardRoutePlacing(
        trackedBot,
        (name) => this.instance.config.movement.scaffoldBlocks.includes(name),
        (cell, name) => {
          bridged.set(cellKey(cell), { name, at: Date.now() });
          this.scaffolds.expect(cell.x, cell.y, cell.z, name);
        }
      );
      stopTracking = () => {
        freePlacing();
        trackedBot.removeListener("blockUpdate", trackPlaced);
        guardStructure(trackedBot, null);
      };

      // ---- main placement loop ----
      if (team) await this.teamLoop(ctx, team, jobs);
      else await this.placementLoop(ctx);

      // ---- final verify & repair (the build may have been damaged meanwhile) ----
      this.setPhase("verifying", "verifying structure…");
      lookAgain(this.scaffolds);
      for (let pass = 0; pass < 2 && !team; pass++) {
        const reopened = this.verifyAll(ctx);
        if (!reopened) break;
        this.log().warn("Verify found damage", `${reopened} block(s) re-queued (pass ${pass + 1})`);
        this.setPhase("building", `repairing: ${reopened} blocks`);
        await this.placementLoop(ctx);
        this.setPhase("verifying", "re-verifying…");
      }

      try {
        this.instance.bot?.pathfinder?.setGoal(null);
      } catch {
        /* */
      }

      // trapdoors, levers and the like while the temporary blocks still lead up to them; doors come last
      const finishing = jobs.filter((j) => j.status !== "failed").map((j) => ({ wx: j.wx, wy: j.wy, wz: j.wz, name: j.name, props: j.block.properties }));
      if (!team) await finishAll(this.instance, finishing, token, this.scaffolds, { skip: /_(door|fence_gate)$/ });

      // ---- scaffold cleanup (honest accounting) ----
      const cleanupRes = { cleared: session.reclaimed, left: 0 };
      const cleanup = async () => {
        this.flushEmit();
        this.setPhase("cleanup", "removing temporary blocks…");
        this.log().info("Scaffold cleanup", `${this.scaffolds.count} entries`);
        const { cleared, left } = await cleanupScaffolds(this.instance, this.scaffolds, token, {
          onProgress: (cleared, left, total) => {
            this.runtime.scaffoldsCleared = cleanupRes.cleared + cleared;
            this.runtime.scaffoldsLeft = left;
            this.runtime.label = `cleanup ${cleared}/${total}${left ? ` · ${left} stuck` : ""}`;
            report({ done: jobs.length, total: jobs.length, label: `scaffold ${cleared}/${total}` });
            this.emit();
          },
          onDigged: () => this.sweepUp(token)
        });
        cleanupRes.cleared += cleared;
        cleanupRes.left += left + (await putSlabsBack(this.instance, token, this.scaffolds));
      };
      if (team) {
        // also those of a bot that is busy with something else for long
        const away = team.memberIds.filter((id) => team.isAway(id)).flatMap((id) => services.get(id)?.scaffolds.drain() ?? []);
        for (const t of [...team.takeOrphans(), ...away]) this.scaffolds.record(t.x, t.y, t.z, t.name);
        // what a teammate built is no temporary block
        for (const j of jobs) {
          const b = this.instance.bot?.blockAt(v3(j.wx, j.wy, j.wz));
          if (b && holds(b, j.name)) this.scaffolds.protectStructure(j.wx, j.wy, j.wz);
        }
      }
      await cleanup();
      if (this.runtime.fixedWrong) await this.sweepUp(token);
      // in a team the last one looks once more and shuts the doors
      const last = !token.cancelled && (!team || team.cleaned(this.instance.config.id));
      // out of a room it had closed the bot may have had to break a wall
      for (let pass = 0; last && pass < 3 && !token.cancelled; pass++) {
        const holes = this.missing(ctx, team, jobs);
        if (!holes) break;
        const n = holes.board.openCount;
        this.log().warn("Verify found damage", `${n} block(s) gone after the cleanup`);
        this.setPhase("building", `repairing: ${n} blocks`);
        await this.placementLoop(holes);
        // a temporary block that stays is better than one more hole in the wall
        this.scaffolds.keepWhole = pass === 2;
        await cleanup();
      }
      // nobody mends a wall any more from here on
      this.scaffolds.keepWhole = true;
      this.runtime.scaffoldsCleared = cleanupRes.cleared;
      this.runtime.scaffoldsLeft = cleanupRes.left;
      const shutDoors = async () => {
        if (last) await closeOpened(this.instance, jobs.map((j) => ({ ...j, props: j.block.properties })), token, this.scaffolds);
      };
      await shutDoors();
      if (last && !token.cancelled) {
        const unfinished = await finishAll(this.instance, finishing, token, this.scaffolds, { clean: true });
        if (unfinished) this.log().warn("Some blocks are not finished", `${unfinished} block(s) still need water, a flower or a click`);
        await shutDoors(); // the way to the last of them may have led through one
      }

      if (token.cancelled) {
        this.setPhase("cancelled", "cancelled");
        throw new Error(token.reason ?? "cancelled");
      }

      // put back twice and gone again: that is not built
      const lost = last ? this.missing(ctx, team, jobs)?.board.openJobs() : null;
      if (lost?.length) {
        for (const job of lost) {
          if (team) team.cells[job.ord]!.state = "failed";
          else board.complete(job, "failed");
        }
        this.runtime.failed += lost.length;
        this.log().warn("Blocks that do not stay", `${lost.length} block(s) are missing at the end`);
      }

      // some things nobody can place that way round there, like a piston that looks up from the ground before 1.13
      const turned = jobs.filter((j) => {
        const b = last ? this.instance.bot?.blockAt(v3(j.wx, j.wy, j.wz)) : null;
        return b && holds(b, j.name) && isTurned(j.name, j.block.properties, b.getProperties() as BlockProps);
      });
      if (turned.length) this.log().warn("Some blocks look another way than planned", turned.slice(0, 5).map((j) => `${j.name} @${j.wx},${j.wy},${j.wz}`).join(" · ") + (turned.length > 5 ? ` · +${turned.length - 5}` : ""));

      const placed = this.runtime.placed;
      const skipped = this.runtime.skipped;
      const failed = team ? (this.runtime.failed = team.failed) : this.runtime.failed;
      const label = `done: ${placed} placed, ${skipped} existing, ${failed} failed${
        this.runtime.repaired ? `, ${this.runtime.repaired} repaired` : ""
      }${this.runtime.fixedWrong ? `, ${this.runtime.fixedWrong} corrected` : ""}${turned.length ? `, ${turned.length} turned` : ""}, scaffold ${cleanupRes.cleared}${
        cleanupRes.left ? ` (+${cleanupRes.left} left)` : ""
      }${leftOut ? `, ${leftOut} not in this version` : ""}${outside ? `, ${outside} outside the world` : ""}`;
      this.runtime.materials = this.materialsFromNeedMap(ctx.needLedger);
      this.emit(true);
      this.setActivity(null, null);
      this.session = null;
      this.runtime.team = team?.info() ?? null; // the result stays on screen
      const lacking = team?.left ? this.leftInTeam(team) : "";
      this.leaveTeam();
      if (failed === 0) {
        this.setPhase("done", label);
        this.log().success(`Build complete: ${parsed.meta.name}`, label);
        report({ done: jobs.length, total: jobs.length, label });
      } else {
        const noTemp = jobs.filter((j) => j.status === "failed" && j.noTemp).length;
        const denied = jobs.filter((j) => j.status === "failed" && j.denied).length;
        const why =
          lacking +
          (denied ? ` — ${denied} of them taken back by the server (${this.whyDenied()})` : "") +
          (noTemp ? ` — ${noTemp} of them out of reach without temporary blocks (${this.temporaryNames()})` : "");
        this.setPhase("failed", label, `${failed} block(s) could not be placed${why}`);
        this.log().warn(`Build partial/failed: ${parsed.meta.name}`, label + why);
        report({ done: jobs.length, total: jobs.length, label });
        throw new Error(label);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Superseded by stop/reset or a newer build — do not rewrite UI / session.
      if (myRun !== this.runId) {
        this.log().info("Build run superseded", msg);
        throw e;
      }

      const offline = !this.instance.bot || this.instance.status !== "online";
      const away = this.elsewhere();
      if ((offline || away) && this.session?.resumeOnReconnect) {
        this.leaveTeam();
        // disconnected mid-build — keep session, onDisconnect/onSpawn handle resume
        this.runtime.resumePending = true;
        this.setPhase("paused", offline ? "connection lost — will resume after respawn" : `${away} — goes on when the bot is back there`);
        if (away) this.log().warn("Build paused", away);
        throw e;
      }
      // preempted by a higher-priority task (eat/defense) or paused: the queue
      // reruns this build — keep scaffolds & session so it continues in place
      const reasonStr = String(rawToken.reason ?? "");
      const byUser = /^paused/i.test(reasonStr);
      if (rawToken.cancelled && !this.cancelGate.cancelled && (byUser || /^higher-priority task/i.test(reasonStr))) {
        backSoon = !byUser;
        if (byUser) this.showPaused();
        else {
          this.runtime.label = "paused — a higher-priority task is running";
          this.emit(true);
        }
        this.log().info(byUser ? "Build paused" : "Build preempted", reasonStr);
        throw e;
      }

      // Abort / fail path: free the bot NOW. Never start uncancelable scaffold dig
      // (that was leaving pathfinder stuck after Stop / Reset work).
      this.leaveTeam();
      this.session = null;
      this.runtime.resumePending = false;
      if (this.scaffolds.count) {
        this.runtime.scaffoldsLeft += this.scaffolds.count;
        this.scaffolds.clear();
      }
      this.freezeBot();
      this.runtime.stuck = null;
      this.runtime.activity = null;
      this.runtime.activityMaterial = null;

      if (this.runtime.phase !== "failed" && this.runtime.phase !== "cancelled") {
        this.setPhase(token.cancelled || this.cancelGate.cancelled ? "cancelled" : "failed", msg, msg);
      } else {
        this.emit(true);
      }
      this.log().error("Build error/cancelled", msg);
      throw e;
    } finally {
      stopTracking();
      this.runnerActive = false;
      if (myRun === this.runId) team?.setActive(this.instance.config.id, false, backSoon);
      // If user aborted, one last freeze so residual dig/path cannot leave the bot walking.
      if (this.cancelGate.cancelled || rawToken.cancelled) {
        this.freezeBot();
      }
    }
  }

  /**
   * What stands already is done: nobody asks for its material again, neither on a second start nor after a fight or
   * a lost connection. Returns what comes out of the blocks that stand there turned.
   */
  private async countStanding(board: JobBoard, need: Map<string, number>, token: TaskToken, team: BuildTeam | null): Promise<Map<string, number>> {
    const session = this.session!;
    const back = new Map<string, number>();
    const count = { placed: 0, skipped: 0 };
    let n = 0;
    for (const job of board.all) {
      if (++n % 4_000 === 0) await sleep(1);
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      const bot = this.instance.bot;
      if (!bot) throw new Error("Bot offline");
      const before = session.done.get(jobKey(job));
      const now = this.expect(need, job);
      // what is out of sight stands as it was left
      if (now ? now.right && !now.items.length : before) {
        settle(need, job);
        board.complete(job, before ?? "skipped");
        this.scaffolds.protectStructure(job.wx, job.wy, job.wz);
        const found = team ? team.mark(this.instance.config.id, job.ord, true, false) : true;
        // the others of a team count their own
        if (!before && !found) continue;
        session.done.set(jobKey(job), before ?? "skipped");
        count[before ?? "skipped"]++;
        continue;
      }
      session.done.delete(jobKey(job));
      if (now?.back) for (const [item, c] of job.owed ?? []) back.set(item, (back.get(item) ?? 0) + c);
    }
    Object.assign(this.runtime, count, { failed: 0 });
    return back;
  }

  /** Counts what a block still takes, from what its cell holds now. null = out of sight. */
  private expect(need: Map<string, number>, job: BuildJob): ReturnType<typeof standsThere> {
    const now = standsThere(this.instance.bot!, { x: job.wx, y: job.wy, z: job.wz }, job.name, job.block.properties, this.scaffolds);
    owe(need, job, now?.items);
    job.begun = Boolean(now && (now.right || now.back || !now.items.some(([n]) => n === job.name)));
    return now;
  }

  // ---------------------------------------------------------------- several bots

  private isTeammate(username: string): boolean {
    return (this.team?.memberIds ?? []).some((id) => services.get(id)?.instance.bot?.username === username);
  }

  /** " — no stone×8; Bot2 was busy with something else" */
  private leftInTeam(team: BuildTeam): string {
    const { cells, bots } = team.left!;
    const need = new Map<string, number>();
    for (const c of cells) for (const [n, k] of materialsOf(team.cells[c]!.name, team.cells[c]!.props)) need.set(n, (need.get(n) ?? 0) + k);
    return ` — no ${amounts(need)}${bots.length ? `; ${bots.join(", ")} ${bots.length > 1 ? "were" : "was"} busy with something else` : ""}`;
  }

  /** Material nobody in the team has and no chest holds. One bot looks, the others wait for its answer. */
  private async teamMissing(team: BuildTeam, need: Map<string, number>, collect: boolean, token: TaskToken): Promise<MaterialNeed[]> {
    const id = this.instance.config.id;
    while (!team.materials) {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      if (team.error) throw new Error(team.error);
      if (!team.claimCheck(id)) {
        this.setActivity("Waiting for the other bots…");
        await sleep(400);
        continue;
      }
      const missing = collect
        ? []
        : this.materialsFromNeedMap(need)
            .map((m) => {
              const names = [...new Set([...itemNameForBlock(m.name), m.name])];
              const have = team.memberIds.reduce((n, b) => n + (services.get(b)?.countHaveItem(names) ?? 0), 0);
              return { ...m, have, missing: Math.max(0, m.need - have - m.stored) };
            })
            .filter((m) => m.missing > 0);
      if (!missing.length) team.materials = "ok";
      return missing;
    }
    return [];
  }

  /** Strip after strip until the whole structure stands and was checked. */
  private async teamLoop(ctx: LoopCtx, team: BuildTeam, jobs: BuildJob[]): Promise<void> {
    const { token } = ctx;
    const id = this.instance.config.id;
    team.materials ??= "ok"; // creative, or a partial build
    let waitingSince = 0;
    let toldOf = "";
    for (;;) {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      const bot = this.instance.bot;
      if (!bot?.entity) throw new Error("Bot offline");
      const step = team.next(id, bot.entity.position);
      if (step.kind === "finished") return;
      if (step.kind === "wait") {
        waitingSince ||= Date.now();
        const busy = step.for.map((b) => services.get(b)?.instance).filter((b) => b !== undefined);
        const names = busy.map((b) => b.config.username).join(", ");
        this.setActivity(names ? `Waiting for ${names}…` : "Waiting for the other bots…");
        if (names && names !== toldOf && Date.now() - waitingSince > 8_000) {
          toldOf = names;
          this.log().info(`Waiting for ${names}`, busy.map((b) => (b.tasks.isHeld ? "paused" : `busy with: ${b.tasks.currentSummary?.label ?? "nothing"}`)).join(", "));
        }
        if (Date.now() - waitingSince > 1_500) await this.stepOut(team.cells, this.runtime.origin?.y ?? bot.entity.position.y, token);
        await sleep(500);
        continue;
      }
      waitingSince = 0;
      if (step.kind === "verify") {
        this.setPhase("verifying", "verifying structure…");
        await sleep(800); // the last blocks of the others arrive
        const damaged: number[] = [];
        team.cells.forEach((c, i) => {
          const b = c.state === "done" ? bot.blockAt(v3(c.x, c.y, c.z)) : null;
          if (b && !stands(b, c.name)) damaged.push(i);
        });
        if (damaged.length) this.log().warn("Verify found damage", `${damaged.length} block(s) re-queued`);
        team.verified(id, damaged);
        continue;
      }

      const part = this.partOf(ctx, team, step.cells.map((i) => jobs[i]!), step.forced);
      const { board } = part;
      const mine = board.all;
      this.setPhase("building", `build: ${ctx.schematicName}`);
      const result = { failed: [] as number[], progress: false, stuck: false, noMaterial: [] as string[] };
      try {
        await this.placementLoop(part);
      } catch (e) {
        if (token.cancelled || !this.instance.bot || this.instance.status !== "online") throw e;
        if (e instanceof OutOfMaterial) result.noMaterial = [...new Set(board.openJobs().map((j) => j.name))].filter((n) => !this.hasItemForBlock(n));
        else result.stuck = true;
        this.log().info("Part handed back", e instanceof Error ? e.message : String(e));
      }
      result.failed = mine.filter((j) => j.status === "failed").map((j) => j.ord);
      result.progress = mine.some((j) => j.done && j.status !== "failed");
      // counted at the end, when no other bot could place them either
      this.runtime.failed = 0;
      team.handBack(id, result);
      if (!result.progress) await sleep(700);
    }
  }

  /** Some of the team's blocks as work for this bot alone. */
  private partOf(ctx: LoopCtx, team: BuildTeam, jobs: BuildJob[], forced: boolean): LoopCtx {
    const board = new JobBoard(jobs.map((j) => ({ ...j, done: false, status: undefined, attempts: 0, retryAt: 0, unreachable: 0, reopened: team.cells[j.ord]!.fails > 0, owed: [] })));
    const needLedger = new Map<string, number>();
    for (const j of board.all) this.expect(needLedger, j);
    return { ...ctx, board, needLedger, team: { team, forced } };
  }

  /** What was built and is gone, as open work; null when everything stands. */
  private missing(ctx: LoopCtx, team: BuildTeam | null, jobs: BuildJob[]): LoopCtx | null {
    if (!team) return this.verifyAll(ctx) ? ctx : null;
    const gone = jobs.filter((j) => {
      const b = team.cells[j.ord]!.state === "done" ? this.instance.bot?.blockAt(v3(j.wx, j.wy, j.wz)) : null;
      return b && (!stands(b, j.name) || this.standsTurned(j));
    });
    for (const j of gone) team.mark(this.instance.config.id, j.ord, false, false);
    return gone.length ? this.partOf(ctx, team, gone, true) : null;
  }

  /** Out of the way of the others: a bot in a cell keeps it from being filled. */
  private async stepOut(cells: ReadonlyArray<{ x: number; z: number }>, ground: number, token: TaskToken): Promise<void> {
    const bot = this.instance.bot;
    if (!bot?.entity) return;
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const c of cells) {
      x0 = Math.min(x0, c.x);
      x1 = Math.max(x1, c.x + 1);
      z0 = Math.min(z0, c.z);
      z1 = Math.max(z1, c.z + 1);
    }
    const p = bot.entity.position;
    if (p.x < x0 - 1 || p.x > x1 + 1 || p.z < z0 - 1 || p.z > z1 + 1) return;
    const ways = [
      { d: p.x - x0, x: x0 - 3, z: p.z },
      { d: x1 - p.x, x: x1 + 3, z: p.z },
      { d: p.z - z0, x: p.x, z: z0 - 3 },
      { d: z1 - p.z, x: p.x, z: z1 + 3 }
    ].sort((a, b) => a.d - b.d);
    try {
      await pathNear(this.instance, ways[0]!.x, ground, ways[0]!.z, 1.5, token, {
        clearGoal: true,
        timeoutMs: 6_000,
        movement: { allowPlace: false, canDig: false }
      });
    } catch {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    }
  }

  // ---------------------------------------------------------------- placement loop

  private async placementLoop(ctx: LoopCtx): Promise<void> {
    const { token, report, board, needLedger, creative, placeOrder } = ctx;
    const team = ctx.team?.team;
    const myId = this.instance.config.id;
    const instance = this.instance;

    /** cells confirmed solid by us (support scoring without world reads) */
    const solidKeys = new Set<string>();
    const keyOf = (x: number, y: number, z: number) => `${x},${y},${z}`;
    for (const j of board.all) {
      if (j.done && (j.status === "placed" || j.status === "skipped")) solidKeys.add(keyOf(j.wx, j.wy, j.wz));
    }

    const worldSolid = (x: number, y: number, z: number): boolean => {
      if (solidKeys.has(keyOf(x, y, z))) return true;
      const bot = instance.bot;
      if (!bot) return false;
      const b = bot.blockAt(v3(x, y, z));
      if (!b) return false;
      return !isReplaceableBlock(b.name);
    };
    const hasSupport = (job: BuildJob): boolean => {
      const at = attachOffset(job.name, job.block.properties);
      return worldSolid(job.wx + (at?.[0] ?? 0), job.wy + (at?.[1] ?? -1), job.wz + (at?.[2] ?? 0));
    };
    const hasNeighbor = (job: BuildJob): boolean =>
      NEIGHBORS.some(([x, y, z]) => worldSolid(job.wx + x, job.wy + y, job.wz + z));
    // with a team also the parts of the others: nobody digs through them
    this.scaffolds.setPlanned(team ? team.cells : board.all.map((j) => ({ x: j.wx, y: j.wy, z: j.wz, name: j.name })));
    const jobAt = new Map<string, BuildJob>(board.all.map((j) => [keyOf(j.wx, j.wy, j.wz), j]));
    /**
     * The block this one hangs on (issue #16) or has to be clicked against is part of the build and
     * still to come: a lantern placed before its ceiling would stand on the floor, a log placed before
     * the block under it would lie down. Two blocks never wait for each other.
     */
    const comes = (x: number, y: number, z: number, seen: Set<string>): boolean => {
      const key = keyOf(x, y, z);
      if (seen.has(key) || seen.size > 40) return false;
      seen.add(key);
      const other = jobAt.get(key);
      const theirs = !other && !ctx.team?.forced ? team?.isOpenAt(x, y, z) : null;
      if (theirs) return !needsNeighbor(theirs.name, theirs.props);
      if (!other || other.done) return false;
      const props = other.block.properties;
      if (!needsNeighbor(other.name, props)) return true;
      return (preferredOffsets(other.name, props) ?? []).some(([dx, dy, dz]) => worldSolid(x + dx, y + dy, z + dz) || comes(x + dx, y + dy, z + dz, seen));
    };
    const waitsForNeighbor = (job: BuildJob): boolean => {
      const props = job.block.properties;
      const seen = new Set([keyOf(job.wx, job.wy, job.wz)]);
      // Water runs out where its rim is still missing, and nobody can pour it in once there is a lid on it.
      const comesSoon = (other: BuildJob) => !other.done && other.attempts < 2 && hasItemFor(other);
      if (isLiquid(job.name))
        return [job.wy, job.wy - 1].some((y) =>
          board.openInLayer(y).some((o) => !isLiquid(o.name) && Math.abs(o.wx - job.wx) + Math.abs(o.wz - job.wz) <= 8 && comesSoon(o))
        );
      const under = jobAt.get(keyOf(job.wx, job.wy - 1, job.wz));
      if (under && isLiquid(under.name) && comesSoon(under)) return true;
      if (doorsBefore.get(keyOf(job.wx, job.wy, job.wz))?.some((d) => !d.done && d.attempts < 2 && hasItemFor(d) && hasSupport(d))) return true;
      if (needsNeighbor(job.name, props)) {
        const cells = preferredOffsets(job.name, props) ?? [];
        return !cells.some(([x, y, z]) => worldSolid(job.wx + x, job.wy + y, job.wz + z)) && cells.some(([x, y, z]) => comes(job.wx + x, job.wy + y, job.wz + z, seen));
      }
      const sides = doorSides(job.name, props);
      if (!sides) return false;
      for (const at of [sides.left, sides.right]) {
        const other = openAt(job.wx + at[0], job.wy, job.wz + at[2]);
        if (other && goesAfterDoor(job.name, props, at, other)) return true;
      }
      // The walls beside a door decide on which side it opens. A second door beside it does not come first:
      // both would wait for each other.
      if (oddDoors.has(job)) return false;
      return hingeNeighbors(job.name, props).some(([x, y, z]) => {
        const at = [job.wx + x, job.wy + y, job.wz + z] as const;
        return !this.scaffolds.plannedName(...at)?.endsWith("_door") && !worldSolid(...at) && comes(...at, seen);
      });
    };
    /** It would come out turned from every neighbour there is: only placed standing still, with a temporary block beside it. */
    const needsProp = (job: BuildJob): boolean =>
      needsNeighbor(job.name, job.block.properties) && !(preferredOffsets(job.name, job.block.properties) ?? []).some(([x, y, z]) => worldSolid(job.wx + x, job.wy + y, job.wz + z));
    /** Still to be placed in this cell, by this bot or another one of the team. */
    const openAt = (x: number, y: number, z: number): { name: string; props?: BuildJob["block"]["properties"] } | null => {
      const mine = jobAt.get(keyOf(x, y, z));
      if (mine) return mine.done ? null : { name: mine.name, props: mine.block.properties };
      return ctx.team?.forced ? null : (team?.isOpenAt(x, y, z) ?? null);
    };
    // Doors whose hinge the finished walls would push to the other side: they go in before those walls.
    const oddDoors = new Set<BuildJob>();
    const doorsBefore = new Map<string, BuildJob[]>();
    const wallAtEnd = (x: number, y: number, z: number): boolean => {
      const bot = instance.bot;
      const planned = this.scaffolds.plannedName(x, y, z);
      if (planned !== undefined) return isFullCube(bot, planned, jobAt.get(keyOf(x, y, z))?.block.properties);
      const now = bot?.blockAt(v3(x, y, z));
      return Boolean(now) && isFullCube(bot, now!.name, now!.getProperties() as BuildJob["block"]["properties"]);
    };
    for (const job of board.all) {
      const sides = doorSides(job.name, job.block.properties);
      if (!sides) continue;
      const walls = ([x, , z]: Offset) => [0, 1].filter((y) => wallAtEnd(job.wx + x, job.wy + y, job.wz + z)).length;
      const spoiled = hingeSpoiledBy(job.block.properties?.hinge, { left: walls(sides.left), right: walls(sides.right) });
      if (!spoiled) continue;
      oddDoors.add(job);
      const [x, , z] = sides[spoiled];
      for (const y of [0, 1]) {
        const k = keyOf(job.wx + x, job.wy + y, job.wz + z);
        doorsBefore.set(k, [...(doorsBefore.get(k) ?? []), job]);
      }
    }

    let stickyJob: BuildJob | null = null;
    const missingNames = new Set<string>();
    const conjureFails = new Map<string, number>();
    let acquirePasses = 0;
    let acquireStalls = 0;

    const watchdog = {
      lastProgressAt: Date.now(),
      stalls: 0,
      /** completions (placed/skipped/failed) since the first stall — monotonic,
       *  immune to repair-reopen flapping (issue #6 ladder-reset metric) */
      doneSinceStall: 0
    };
    let lastRepairAt = Date.now();
    let lastWalkTick = 0;

    const noteProgress = () => {
      watchdog.lastProgressAt = Date.now();
      watchdog.stalls = 0;
      watchdog.doneSinceStall = 0;
      if (this.runtime.stuck) {
        this.runtime.stuck = null;
        this.emit();
      }
    };

    const hasItemFor = (job: BuildJob): boolean => creative || job.begun || this.hasItemForBlock(job.name);

    const markDone = (job: BuildJob, res: "placed" | "skipped" | "failed") => {
      if (job.done) return;
      // looked at again because it is turned, and no better way was found: it still stands
      const there = res === "failed" && job.reopened ? instance.bot?.blockAt(v3(job.wx, job.wy, job.wz)) : null;
      if (there && stands(there, job.name)) res = "skipped";
      if (watchdog.stalls > 0) watchdog.doneSinceStall++;
      board.complete(job, res);
      if (res !== "failed") {
        team?.mark(myId, job.ord, true, res === "placed");
        this.session?.done.set(jobKey(job), res);
      }
      settle(needLedger, job);
      let evStatus: BuildPlacedBlock["status"] = res;
      if (res === "placed") {
        this.runtime.placed++;
        solidKeys.add(keyOf(job.wx, job.wy, job.wz));
        this.scaffolds.protectStructure(job.wx, job.wy, job.wz);
        if (job.reopened) {
          this.runtime.repaired++;
          evStatus = "repaired";
        }
        noteProgress();
      } else if (res === "skipped") {
        this.runtime.skipped++;
        solidKeys.add(keyOf(job.wx, job.wy, job.wz));
        this.scaffolds.protectStructure(job.wx, job.wy, job.wz);
        noteProgress();
      } else {
        this.runtime.failed++;
      }
      if (stickyJob === job) stickyJob = null;
      this.pushBlockEvent({ name: job.name, x: job.wx, y: job.wy, z: job.wz, status: evStatus, t: Date.now() });
      this.runtime.scaffoldsPlaced = this.scaffolds.count;
      const doneN = team ? team.done : this.runtime.placed + this.runtime.skipped + this.runtime.failed;
      const totalN = team ? team.cells.length : board.all.length;
      const act =
        res === "placed"
          ? job.reopened
            ? `Repaired: ${job.name}`
            : `Placed: ${job.name}`
          : res === "skipped"
            ? `Already correct: ${job.name}`
            : `Failed permanently: ${job.name}`;
      this.runtime.activity = `${act} · ${doneN}/${totalN}`;
      this.runtime.activityMaterial = job.name;
      this.runtime.label = `${job.name} @${job.wx},${job.wy},${job.wz} · ${doneN}/${totalN} · +${this.runtime.placed}`;
      this.refreshMaterialsFromLedger(needLedger);
      report({ done: doneN, total: totalN, label: this.runtime.label });
      this.emit();
    };

    const onFixedWrongBlock = () => {
      this.runtime.fixedWrong++;
      // vacuum the drops of the broken wrong block soon (throttled by caller loop)
      pendingFixSweep = true;
    };
    let pendingFixSweep = false;

    /** The server took back one block after the other, or all there is to begin with: trying each of them five times does not help. */
    const notAllowed = () => {
      const back = instance.bot && cellsTakenBack(instance.bot);
      if (!back?.size) return false;
      if (back.size >= 10) return true;
      // one or two may have somebody standing in the way
      const tries = back.size < 3 ? 4 : 1;
      return (
        !team &&
        !this.runtime.placed &&
        board.openJobs().every((j) => (j.attempts >= tries && back.has(keyOf(j.wx, j.wy, j.wz))) || !hasNeighbor(j) || !hasItemFor(j) || waitsForNeighbor(j))
      );
    };

    /** The block itself was taken back, or one beside it that should have held it. */
    const takenBackAt = ({ wx, wy, wz }: BuildJob) =>
      [[0, 0, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].some(([x, y, z]) => cellsTakenBack(instance.bot!).has(keyOf(wx + x!, wy + y!, wz + z!)));

    const processPlacement = (job: BuildJob, res: "placed" | "skipped" | "failed" | "outofreach" | "noitem") => {
      if (res === "placed" || res === "skipped") {
        markDone(job, res);
        return;
      }
      if (res === "noitem") {
        // what stood there is gone, or it was taken out to be put in the right way round
        if (job.begun) owe(needLedger, job);
        job.begun = false;
        missingNames.add(job.name);
        job.retryAt = Date.now() + 4_000;
        return;
      }
      if (res === "outofreach") return; // walking handles it
      if (team && this.botInTheWay(job, team)) {
        job.retryAt = Date.now() + 900; // they move on
        return;
      }
      if (notAllowed() && takenBackAt(job)) {
        if (!team && this.runtime.placed === 0) throw new Error(`The server does not let the bot build here: ${this.whyDenied()}`);
        job.denied = true;
        markDone(job, "failed");
        return;
      }
      job.attempts++;
      if (job.attempts >= 5) {
        markDone(job, "failed");
        return;
      }
      job.retryAt = Date.now() + 300 + job.attempts * 260;
      this.runtime.activity = `Will retry: ${job.name} (${job.attempts}/5)`;
      this.runtime.activityMaterial = job.name;
      this.emit();
    };

    /** no way out of here on foot, as it was a moment ago */
    let closed = { at: 0, room: false };
    const inClosedRoom = (now: number): boolean => {
      const p = instance.bot?.entity?.position;
      if (!p || now - closed.at < 1_000) return closed.room;
      const world = towerWorld(instance, this.scaffolds);
      const feet = p.offset(0, 0.2, 0).floored();
      // seen from the ground: from the top of its own tower a way leads over every wall
      const own = (y: number) => this.scaffolds.records.some((r) => r.x === feet.x && r.y === y && r.z === feet.z);
      for (let i = 0; i < 24 && (own(feet.y - 1) || !world.solid(feet.x, feet.y - 1, feet.z)); i++) feet.y--;
      closed = { at: now, room: isShutIn(world, feet) };
      return closed.room;
    };

    /**
     * From below a block over a wall is seen past the open cells beside it only, so the last of those waits for it,
     * also while it is tried again: once that was filled it took a tower to get to the block, or a hole in the wall.
     */
    const shutsIn = (job: BuildJob, now: number): boolean => {
      const p = instance.bot?.entity?.position;
      const seeThrough = (x: number, z: number) => !worldSolid(x, job.wy, z) && !worldSolid(x, job.wy - 1, z);
      if (!p || p.y + 1.62 >= job.wy + 1 || !seeThrough(job.wx, job.wz)) return false;
      return BESIDE.some(([x, z]) => {
        const over = jobAt.get(keyOf(job.wx + x, job.wy, job.wz + z));
        if (!over || over.done || over.attempts > 2 || over.retryAt > now + 1_000 || !worldSolid(over.wx, over.wy - 1, over.wz)) return false;
        const other = BESIDE.some(([u, v]) => (u !== -x || v !== -z) && seeThrough(over.wx + u, over.wz + v));
        return (!other || inClosedRoom(now)) && hasItemFor(over) && !waitsForNeighbor(over);
      });
    };

    /**
     * From inside, the corner of a wall is seen past the two blocks beside it only, so the second of those waits for
     * it. Once both stood the bot had to walk out and around the wall for each corner.
     */
    const hidesCorner = (job: BuildJob, now: number): boolean => {
      const p = instance.bot?.entity?.position;
      if (!p || job.wy < p.y - 0.5) return false;
      return BESIDE.some(([x, z]) => {
        const corner = jobAt.get(keyOf(job.wx + x, job.wy, job.wz + z));
        if (!corner || corner.done || corner.attempts > 2 || corner.retryAt > now + 1_000 || (job.wy > p.y + 2.5 && !inClosedRoom(now))) return false;
        const [toX, toZ] = [Math.sign(Math.floor(p.x) - corner.wx), Math.sign(Math.floor(p.z) - corner.wz)];
        if (!toX || !toZ || (x ? toX !== -x : toZ !== -z)) return false;
        const other = x ? worldSolid(corner.wx, corner.wy, corner.wz + toZ) : worldSolid(corner.wx + toX, corner.wy, corner.wz);
        return other && worldSolid(corner.wx, corner.wy - 1, corner.wz) && hasItemFor(corner) && !waitsForNeighbor(corner);
      });
    };

    /** The block that takes the bot its last way out, like the one over its head while it stands in a hole, goes in from elsewhere. */
    const boxesIn = (job: BuildJob): boolean => {
      const bot = instance.bot;
      const feet = bot?.entity?.position.offset(0, 0.2, 0).floored();
      if (!feet || Math.abs(job.wx - feet.x) > 3 || Math.abs(job.wz - feet.z) > 3 || job.wy < feet.y || job.wy > feet.y + 2) return false;
      if (bot!.registry.blocksByName[job.name]?.boundingBox !== "block" || /_(door|fence_gate|trapdoor)$/.test(job.name)) return false;
      return isBoxedIn(towerWorld(instance, this.scaffolds), feet, { x: job.wx, y: job.wy, z: job.wz });
    };

    /** Place all open jobs already within reach (spatial query, item-grouped). */
    const placeCluster = async (optsPlace?: { stopFirst?: boolean; maxCluster?: number }): Promise<number> => {
      const bot = instance.bot;
      if (!bot?.entity) return 0;
      const stopFirst = optsPlace?.stopFirst !== false;
      const maxCluster = optsPlace?.maxCluster ?? 14;
      const now = Date.now();
      const p = bot.entity.position;
      const cands = board
        .nearbyOpen(p.x, p.y + 0.9, p.z, PLACE_REACH + 0.9)
        .filter((job) => job.retryAt <= now && hasItemFor(job) && !waitsForNeighbor(job) && !needsProp(job));
      if (!cands.length) return 0;
      // From the bottom up, and in a layer the far ones first: a near one would hide the side the far one is
      // clicked on. Items change as little as that allows.
      const ring = (job: BuildJob) => Math.round(Math.hypot(job.wx + 0.5 - p.x, job.wz + 0.5 - p.z) / 1.5);
      cands.sort((a, b) => a.wy - b.wy || ring(b) - ring(a) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const canPlace = (job: BuildJob) => !shutsIn(job, now) && !hidesCorner(job, now) && canPlaceFromHere(instance, { x: job.wx, y: job.wy, z: job.wz }, job.name, job.block.properties, !stopFirst) && !boxesIn(job);
      let processed = 0;
      // every block that goes in gives the next ones something to click on
      for (let more = true; more; ) {
        more = false;
        for (const job of cands) {
          if (processed >= maxCluster) return processed;
          if (token.cancelled) throw new Error(token.reason ?? "cancelled");
          if (job.done || job.retryAt > now || !canPlace(job)) continue;
          if (stopFirst) await standStill(bot);
          if (creative && !this.hasItemForBlock(job.name)) {
            await this.conjureFor(job, conjureFails, markDone, board);
            if (!this.hasItemForBlock(job.name)) continue;
          }
          const res = await placeBlockAt(instance, job.wx, job.wy, job.wz, job.name, token, this.scaffolds, {
            retries: 1,
            skipPath: true,
            softSettle: !stopFirst,
            props: job.block.properties,
            onFixedWrongBlock
          });
          processPlacement(job, res);
          if (res === "placed" || res === "skipped") {
            processed++;
            more = stopFirst;
          }
        }
      }
      return processed;
    };

    /** Places softly whatever comes into reach on the way. */
    const onWalk = async () => {
      const t = Date.now();
      if (t - lastWalkTick < 200) return;
      lastWalkTick = t;
      await placeCluster({ stopFirst: false, maxCluster: 3 });
    };

    /** The best of these blocks: from the lowest layer up, or the nearest one. */
    const bestOf = (jobs: BuildJob[]): BuildJob | null => {
      const bot = instance.bot;
      if (!bot?.entity || !jobs.length) return null;
      const p = bot.entity.position;
      const printer = placeOrder === "printer";
      const rank = (job: BuildJob) => {
        const d = Math.hypot(job.wx + 0.5 - p.x, job.wy + 0.5 - p.y, job.wz + 0.5 - p.z);
        // a roof in the air grows from the block that holds it
        const supportPen = hasSupport(job) ? 0 : hasNeighbor(job) ? 30_000 : 60_000;
        return supportPen + (printer ? job.ord * 10 : 0) + d * 2;
      };
      if (!printer) return jobs.map((job) => ({ job, r: rank(job) })).reduce((a, b) => (b.r < a.r ? b : a)).job;
      const lowest = jobs.reduce((y, j) => Math.min(y, j.wy), Infinity);
      return nextInLayer(jobs.filter((j) => j.wy === lowest), p, rank);
    };

    /** Choose the next target according to the placement mode. */
    const pickNext = (): BuildJob | null => pick(true) ?? pick(false);
    /** `careful` = not the block that would take the bot its last way out, as long as there is another one. */
    const pick = (careful: boolean): BuildJob | null => {
      const bot = instance.bot;
      if (!bot?.entity) return null;
      const now = Date.now();
      const p = bot.entity.position;
      const ready = (job: BuildJob) => hasItemFor(job) && !waitsForNeighbor(job);
      // blocks in the air wait for the ones that touch something, even while those wait to be retried
      const touching = board.openJobs().some((j) => ready(j) && hasNeighbor(j));
      const accept = (job: BuildJob) => job.retryAt <= now && ready(job) && (!touching || hasNeighbor(job)) && !shutsIn(job, now) && !hidesCorner(job, now) && !(careful && boxesIn(job));

      if (stickyJob && board.isOpen(stickyJob) && accept(stickyJob)) return stickyJob;

      if (placeOrder === "printer") {
        // strict floor-first; look a few layers ahead when the floor is blocked
        for (const y of board.openLayersFrom(LAYERS_AHEAD)) {
          const best = bestOf(board.openInLayer(y).filter(accept));
          if (best) return (stickyJob = best);
        }
        return null;
      }

      // nearby-first: nearest placeable, support preferred
      const withSupport = board.nearestOpen(p.x, p.y, p.z, (j) => accept(j) && hasSupport(j));
      const chosen =
        withSupport ??
        board.nearestOpen(p.x, p.y, p.z, (j) => accept(j) && hasNeighbor(j)) ??
        board.nearestOpen(p.x, p.y, p.z, accept);
      if (chosen) stickyJob = chosen;
      return chosen;
    };

    /** Nothing can be placed the normal way: what to do instead. */
    const whatNow = () => {
      const now = Date.now();
      const layers = placeOrder === "printer" ? new Set(board.openLayersFrom(LAYERS_AHEAD)) : null;
      const has = new Map<string, boolean>();
      const open = board.openJobs().map((job) => {
        const hasItem = job.begun || (has.get(job.name) ?? hasItemFor(job));
        if (!job.begun) has.set(job.name, hasItem);
        return { job, hasItem, waits: hasItem && (waitsForNeighbor(job) || shutsIn(job, now) || hidesCorner(job, now)), touches: hasItem && hasNeighbor(job), inWork: !layers || layers.has(job.wy), retryAt: job.retryAt };
      });
      const first = !creative && acquireStalls === 0;
      return nextMove(open, now, { first, again: first || (!creative && ctx.collectMissing && acquireStalls < 2 && acquirePasses < 8) });
    };

    /** Rolling verify of completed cells near the bot — repairs mid-build damage. */
    let repairCursor = 0;
    const repairTick = (force = false) => {
      const bot = instance.bot;
      if (!bot?.entity) return 0;
      const now = Date.now();
      if (!force && now - lastRepairAt < REPAIR_TICK_MS) return 0;
      lastRepairAt = now;
      const p = bot.entity.position;
      let checked = 0;
      let reopened = 0;
      const total = board.all.length;
      for (let i = 0; i < total && checked < 40; i++) {
        repairCursor = (repairCursor + 1) % total;
        const job = board.all[repairCursor]!;
        if (!job.done || job.status === "failed") continue;
        const d = Math.hypot(job.wx + 0.5 - p.x, job.wy + 0.5 - p.y, job.wz + 0.5 - p.z);
        if (d > 28) continue;
        checked++;
        const b = bot.blockAt(v3(job.wx, job.wy, job.wz));
        if (!b) continue; // chunk not loaded
        if (!stands(b, job.name)) {
          team?.mark(myId, job.ord, false, job.status === "placed");
          this.takeBack(board, needLedger, job);
          solidKeys.delete(keyOf(job.wx, job.wy, job.wz));
          job.repairs = (job.repairs ?? 0) + 1;
          if (job.repairs > MAX_REPAIRS) markDone(job, "failed");
          reopened++;
        }
      }
      if (reopened > 0) {
        this.runtime.activity = `Damage detected — repairing ${reopened} block(s)`;
        this.refreshMaterialsFromLedger(needLedger, true);
        this.log().warn("Build damage detected", `${reopened} block(s) re-queued`);
      }
      return reopened;
    };

    /**
     * Stall watchdog: recovery ladder instead of a blind round cap.
     * Issue #6 rules: cancel-first (Stop/Reset abort mid-step), adaptive short
     * windows once recovering, and aggressive poison-target drop so a stuck
     * cell resolves in ≤ ~40s instead of 75s+.
     */
    const cancelCheck = () => {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    };
    const dropPoisonTarget = (onlyRepeatOffenders: boolean): boolean => {
      const bot2 = instance.bot;
      if (!bot2?.entity) return false;
      const p = bot2.entity.position;
      const stuckJob = onlyRepeatOffenders
        ? board.nearestOpen(p.x, p.y, p.z, (j) => j.attempts >= 2 || j.unreachable >= 2)
        : (board.nearestOpen(p.x, p.y, p.z, (j) => j.attempts >= 2 || j.unreachable >= 2) ??
          board.nearestOpen(p.x, p.y, p.z, () => true));
      if (!stuckJob) return false;
      this.log().warn("Watchdog dropped a stuck target", `${stuckJob.name} @${stuckJob.wx},${stuckJob.wy},${stuckJob.wz}`);
      markDone(stuckJob, "failed");
      return true;
    };
    const watchdogTick = async () => {
      cancelCheck();
      const now = Date.now();
      const window = watchdog.stalls > 0 ? STALL_RECOVERY_MS : STALL_MS;
      // a round past the chests is no standstill
      if (now - Math.max(watchdog.lastProgressAt, this.lastScanAt ?? 0) < window) return;
      watchdog.lastProgressAt = now; // new window per recovery step
      watchdog.stalls++;
      const stepLabel =
        watchdog.stalls === 1
          ? "retry + reposition"
          : watchdog.stalls === 2
            ? "repair + drop stuck target"
            : watchdog.stalls === 3
              ? "drop nearest open target"
              : "final check";
      this.runtime.stuck = `stall ${Math.min(watchdog.stalls, 4)}/4 · ${stepLabel}`;
      this.setActivity(`No progress — recovery ${watchdog.stalls}: ${stepLabel}`, null);
      this.log().warn("Build watchdog", `no progress for ${window / 1000}s (recovery ${watchdog.stalls}: ${stepLabel})`);

      const bot = instance.bot;
      try {
        bot?.pathfinder?.setGoal(null);
        bot?.clearControlStates();
      } catch {
        /* */
      }
      stickyJob = null;

      if (watchdog.stalls === 1) {
        // give every deferred job a fresh chance + small jiggle walk
        const open = board.openJobs();
        for (const j of open) j.retryAt = 0;
        if (bot?.entity && this.runtime.origin) {
          const o = this.runtime.origin;
          try {
            await pathNear(instance, o.x + 0.5, o.y, o.z + 0.5, 6, token, { clearGoal: true, timeoutMs: RECOVERY_PATH_MS });
          } catch {
            cancelCheck(); // Stop/Reset mid-walk must abort the whole run, not continue the ladder
          }
        }
      } else if (watchdog.stalls === 2) {
        // poison targets don't deserve the full ladder — drop repeat offenders NOW
        dropPoisonTarget(true);
        repairTick(true);
        if (!creative) {
          // survival only: stray drops may hold the missing material (pointless in creative)
          try {
            await runSmartCollectDrops(this.raw, undefined, 12, token, () => {}, RECOVERY_COLLECT_MS);
          } catch {
            cancelCheck();
          }
        }
      } else if (watchdog.stalls === 3) {
        dropPoisonTarget(false);
      } else {
        if (watchdog.doneSinceStall > 0) {
          // targets are still being resolved (even as failures) — keep the ladder rolling
          watchdog.stalls = 0;
          watchdog.doneSinceStall = 0;
        } else {
          throw new Error(
            `Build stuck: no progress after ${watchdog.stalls} recovery attempts (${board.openCount} blocks open)`
          );
        }
      }
      cancelCheck();
      this.emit(true);
    };

    // ---------------- loop ----------------
    // hard safety cap only as a last resort — the watchdog is the real guard
    let guard = 0;
    const guardMax = board.all.length * 40 + 4_000;

    /** What failed gets one more try once the rest stands: there may be something beside it now, or the way is free. */
    const secondTry = (): boolean => {
      const jobs = team ? [] : board.all.filter((j) => j.status === "failed" && !j.again && !j.denied && hasItemFor(j) && hasNeighbor(j) && (conjureFails.get(j.name) ?? 0) < 3);
      for (const job of jobs) {
        board.reopen(job);
        Object.assign(job, { again: true, reopened: false, attempts: 3, unreachable: 4 });
        owe(needLedger, job);
        this.runtime.failed = Math.max(0, this.runtime.failed - 1);
      }
      forgetNoWay(instance);
      return jobs.length > 0;
    };

    while ((board.openCount > 0 || secondTry()) && guard < guardMax) {
      guard++;
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");

      await placeCluster({ stopFirst: true, maxCluster: 12 });
      if (board.openCount === 0) continue;

      if (pendingFixSweep) {
        pendingFixSweep = false;
        await this.sweepUp(token, { steps: 5, maxMs: 4_000, onTick: onWalk });
      }

      if (ctx.team && !ctx.team.forced) {
        // only blocks left that need something of the others first: back with them, something else meanwhile
        const able = board.openJobs().filter(hasItemFor);
        if (able.length && !able.some((j) => hasNeighbor(j) && !waitsForNeighbor(j))) return;
      }

      let next = pickNext();

      if (!next) {
        const move = whatNow();
        if (move.kind === "acquire") {
          // survival: mid-build acquisition (ledger fetch → collect chain)
          acquirePasses++;
          const gained = await this.midBuildAcquire(ctx, missingNames, acquirePasses);
          if (gained > 0) {
            acquireStalls = 0;
            noteProgress();
          } else acquireStalls++;
          continue;
        }
        if (move.kind === "giveUp") {
          // nothing acquirable anymore: a turned block without a spare for it stays as it is, it is not missing
          const standing = board.openJobs().filter((j) => {
            const b = j.reopened ? instance.bot?.blockAt(v3(j.wx, j.wy, j.wz)) : null;
            return b && stands(b, j.name);
          });
          for (const j of standing) markDone(j, "failed");
          if (standing.length) continue;
          if (team) throw new OutOfMaterial("no material for what is left");
          const open = board.openJobs();
          if (ctx.allowPartial) {
            for (const j of open) markDone(j, "failed");
            this.log().warn("Partial build: material exhausted", `${open.length} block(s) skipped as failed`);
            break;
          }
          const lacking = new Map<string, number>();
          for (const j of open) for (const [n, c] of j.owed ?? []) lacking.set(n, (lacking.get(n) ?? 0) + c);
          const inUse = this.scaffolds.count ? `; ${this.scaffolds.count} blocks are in use as temporary blocks, some dirt would do for that` : "";
          throw new Error(`Materials exhausted: ${amounts(lacking)} (enable partial build or collect materials${inUse})`);
        }
        next = move.kind === "place" ? bestOf(move.from) : null;
        if (!next) {
          // some block was tried a moment ago and is not due again yet
          const until = move.kind === "wait" ? move.until : 0;
          await sleep(Math.max(60, Math.min(500, until - Date.now())));
          await watchdogTick();
          continue;
        }
      }

      // make sure we hold the item (fetch just-in-time from marked storage)
      if (!hasItemFor(next)) {
        const ok = await this.ensureItemFor(ctx, next);
        if (!ok) {
          missingNames.add(next.name);
          next.retryAt = Date.now() + 5_000;
          stickyJob = null;
        }
        await watchdogTick();
        continue;
      }
      if (creative && !this.hasItemForBlock(next.name)) {
        await this.conjureFor(next, conjureFails, markDone, board);
        if (!this.hasItemForBlock(next.name)) {
          await watchdogTick();
          continue;
        }
      }

      const dist = distToBlock(instance, next.wx, next.wy, next.wz);
      this.runtime.label = `walk → ${next.wx},${next.wy},${next.wz} · open ${board.openCount}`;
      this.runtime.activity =
        dist > PLACE_REACH
          ? `Walking: ${next.name} (${dist.toFixed(1)}m) @${next.wx},${next.wy},${next.wz}`
          : `Placing: ${next.name} @${next.wx},${next.wy},${next.wz}`;
      this.runtime.activityMaterial = next.name;
      report({
        done: team ? team.done : this.runtime.placed + this.runtime.skipped + this.runtime.failed,
        total: team ? team.cells.length : board.all.length,
        label: this.runtime.label
      });
      this.emit();

      const lacked = this.scaffolds.lacked;
      const res = await placeBlockAt(instance, next.wx, next.wy, next.wz, next.name, token, this.scaffolds, {
        retries: notAllowed() ? 1 : 3,
        skipPath: false,
        props: next.block.properties,
        onFixedWrongBlock,
        onWalk
      });
      next.noTemp = !next.done && this.scaffolds.lacked > lacked;
      if (next.noTemp) {
        if ((await this.reclaim(token)) || (await this.fetchTemporary(token))) continue;
        if (this.session && !this.session.saidNoTemp) {
          this.session.saidNoTemp = true;
          this.log().warn("No temporary blocks", `to climb and bridge with, the bot needs ${this.temporaryNames()}`);
        }
        // trying it again and again does not help, a second time is enough
        next.attempts = Math.max(next.attempts, 3);
        next.unreachable = Math.max(next.unreachable, 4);
      }
      if (!next.done && board.isOpen(next)) {
        if (res === "outofreach") {
          next.unreachable++;
          if (next.unreachable >= 6) {
            markDone(next, "failed");
          } else {
            next.retryAt = Date.now() + 500 + next.unreachable * 300;
            this.runtime.activity = `Unreachable, will re-path: ${next.name} (${next.unreachable}/6)`;
            this.emit();
            stickyJob = null;
          }
        } else {
          processPlacement(next, res);
        }
      }

      await placeCluster({ stopFirst: true, maxCluster: 16 });
      repairTick();
      await watchdogTick();
    }

    if (guard >= guardMax && board.openCount > 0) {
      throw new Error(`Build aborted by safety cap (${board.openCount} blocks open)`);
    }
  }

  /** One of our own bots stands where the block goes. One without work (it was stopped) steps out of the structure. */
  private botInTheWay(job: BuildJob, team: BuildTeam): boolean {
    for (const s of services.values()) {
      const e = s === this || s.instance.config.serverId !== this.instance.config.serverId ? null : s.instance.bot?.entity?.position;
      if (!e || s.instance.runtime.dimension !== this.instance.runtime.dimension) continue;
      if (Math.abs(e.x - job.wx - 0.5) >= 0.8 || Math.abs(e.z - job.wz - 0.5) >= 0.8 || e.y >= job.wy + 1 || e.y + 1.8 <= job.wy) continue;
      if (!s.instance.tasks.currentSummary && Date.now() - s.steppedAt > 15_000) {
        s.steppedAt = Date.now();
        const ground = this.runtime.origin?.y ?? e.y;
        s.instance.tasks.enqueue({ type: "goto", label: "step aside for the others", priority: PRIORITY.USER, params: {} }, () => (tk) => s.stepOut(team.cells, ground, tk));
      }
      return true;
    }
    return false;
  }

  private steppedAt = 0;

  /** A finished block is gone: it is to do again and no longer counts as done. */
  private takeBack(board: JobBoard, needLedger: Map<string, number>, job: BuildJob) {
    const counter = job.status === "placed" || job.status === "skipped" ? job.status : null;
    board.reopen(job);
    owe(needLedger, job);
    this.session?.done.delete(jobKey(job));
    if (counter) this.runtime[counter] = Math.max(0, this.runtime[counter] - 1);
  }

  private readonly askedAgain = new WeakSet<BuildJob>();

  /** It looks another way than planned, and placed anew it can come out right. True once for each. */
  private standsTurned(job: BuildJob): boolean {
    const bot = this.instance.bot;
    if (!bot || this.askedAgain.has(job) || !standsThere(bot, { x: job.wx, y: job.wy, z: job.wz }, job.name, job.block.properties, this.scaffolds)?.back) return false;
    this.askedAgain.add(job);
    return true;
  }

  /** Full-structure verification: re-queue every damaged, missing or turned completed cell. */
  private verifyAll(ctx: LoopCtx): number {
    const bot = this.instance.bot;
    if (!bot) return 0;
    let reopened = 0;
    for (const job of ctx.board.all) {
      if (!job.done || job.status === "failed") continue;
      const b = bot.blockAt(v3(job.wx, job.wy, job.wz));
      if (!b) continue; // chunk not loaded — was confirmed at placement time
      if (!stands(b, job.name) || this.standsTurned(job)) {
        this.takeBack(ctx.board, ctx.needLedger, job);
        reopened++;
      }
    }
    if (reopened) this.refreshMaterialsFromLedger(ctx.needLedger, true);
    return reopened;
  }

  /** Creative: conjure the item for a job; repeated failures fail ALL jobs of that block type. */
  private async conjureFor(
    job: BuildJob,
    conjureFails: Map<string, number>,
    markDone: (job: BuildJob, res: "placed" | "skipped" | "failed") => void,
    board?: JobBoard
  ): Promise<void> {
    const bot = this.instance.bot;
    if (!bot) return;
    const itemName = itemNameForBlock(job.name)[0] ?? job.name;
    const ok = await creativeEnsureItem(bot, itemName, 1);
    if (ok) {
      conjureFails.delete(job.name);
      return;
    }
    const fails = (conjureFails.get(job.name) ?? 0) + 1;
    conjureFails.set(job.name, fails);
    if (fails >= 3) {
      this.log().warn("Creative item unavailable", `${itemName} — blocks of this type are marked failed`);
      if (board) {
        for (const j of board.openJobs()) {
          if (j.name === job.name) markDone(j, "failed");
        }
      } else {
        markDone(job, "failed");
      }
    }
  }

  /** What to bring from storage for the next blocks (`first` ahead of all others), by block name. */
  private stageMaterials(ctx: LoopCtx, first?: BuildJob): Map<string, number> {
    const bot = this.instance.bot;
    if (!bot) return new Map();
    const itemOf = (name: string) => itemNameForBlock(name)[0] ?? name;
    // blocks placed from the same item (torch / wall_torch) count as one material
    const blockForItem = new Map<string, string>();
    const material = (name: string) => {
      const item = itemOf(name);
      if (!blockForItem.has(item)) blockForItem.set(item, name);
      return blockForItem.get(item)!;
    };
    const me = bot.entity.position;
    const dist = (j: BuildJob) => Math.hypot(j.wx - me.x, j.wz - me.z);
    const printer = ctx.placeOrder === "printer";
    const rest = ctx.board
      .openJobs()
      .filter((j) => j !== first)
      .map((job) => ({ job, d: printer ? job.ord : dist(job) }))
      .sort((a, b) => a.job.wy - b.job.wy || a.d - b.d)
      .flatMap((r) => (r.job.owed ?? []).flatMap(([n, c]) => Array<string>(c).fill(n)));
    return planStage({
      upcoming: (first ? [first.name, ...rest] : rest).map(material),
      have: (name) => this.countHaveItem(itemNameForBlock(name)),
      stock: (name) => this.stock.stockOf(itemNameForBlock(name)),
      stackSize: (name) => bot.registry.itemsByName[itemOf(name)]?.stackSize ?? 64,
      partialRoom: (name) => {
        const size = bot.registry.itemsByName[itemOf(name)]?.stackSize ?? 64;
        return bot.inventory.items().reduce((sum, it) => sum + (it.name === itemOf(name) ? Math.max(0, size - it.count) : 0), 0);
      },
      freeSlots: bot.inventory.emptySlotCount()
    });
  }

  /** Survival just-in-time item supply for one job (ledger fetch first). */
  private async ensureItemFor(ctx: LoopCtx, job: BuildJob): Promise<boolean> {
    const { token, needLedger } = ctx;
    const names = itemNameForBlock(job.name);
    const remainingNeed = Math.max(1, Math.min(needLedger.get(job.name) ?? 1, 256));

    await this.lookAround(token);
    if (this.stock.stockOf(names) > 0) {
      const bot = this.instance.bot;
      if (bot && bot.inventory.emptySlotCount() < 2) {
        this.setActivity(`Making inventory room for ${job.name}…`, job.name);
        await makeInventoryRoom(this.instance, this.stock, new Set(names), 3, token, (l) => this.setActivity(l, job.name));
      }
      const space = this.instance.bot ? inventorySpaceFor(this.instance.bot, names[0] ?? job.name) : 0;
      const stage = this.stageMaterials(ctx, job);
      const wanted = Math.max(1, Math.min(stage.get(job.name) ?? remainingNeed, space));
      this.setActivity(`Fetching from marked storage: ${job.name} ×${wanted}`, job.name);
      // same trip: whatever the next blocks need, as far as the inventory goes (issue #19)
      const wants = [{ names, count: wanted }];
      for (const [name, count] of stage) if (name !== job.name) wants.push({ names: itemNameForBlock(name), count });
      const got = await fetchManyFromStorage(this.instance, this.stock, wants, token, (l) => this.setActivity(l, job.name));
      this.refreshMaterialsFromLedger(needLedger, true);
      if (got > 0) return this.hasItemForBlock(job.name);
    }

    const team = ctx.team?.team;
    if (team && ctx.collectMissing) {
      if (team.notFound.has(job.name)) return false;
      // a search can take minutes: first place what there is material for
      job.putOff ??= Date.now();
      const other = ctx.board.openJobs().some((j) => j.name !== job.name && (this.hasItemForBlock(j.name) || this.stock.stockOf([...itemNameForBlock(j.name), j.name]) > 0));
      if (other && Date.now() - job.putOff < 60_000) return false;
    }
    if (ctx.collectMissing) {
      const had = this.countHaveItem(names);
      try {
        const addCount = Math.min(remainingNeed, 64);
        this.setActivity(`Acquiring: ${job.name} ×${addCount}`, job.name);
        await this.acquireOneMaterial(job.name, addCount, team ? budgetToken(token, TEAM_SEARCH_MS, `${job.name}: search budget exceeded`) : token, ctx.report, () =>
          this.refreshMaterialsFromLedger(needLedger, true)
        );
      } catch (e) {
        if (token.cancelled) throw e;
        this.log().warn(`Mid-build acquire failed: ${job.name}`, e instanceof Error ? e.message : String(e));
      }
      if (!token.cancelled && this.countHaveItem(names) <= had) team?.notFound.add(job.name);
      this.refreshMaterialsFromLedger(needLedger, true);
      return this.hasItemForBlock(job.name);
    }
    return this.hasItemForBlock(job.name);
  }

  /** Pre-build acquisition pass over every missing material. */
  private async preBuildAcquire(ctx: LoopCtx): Promise<void> {
    const { token, report, needLedger } = ctx;
    this.setPhase("acquiring", "collecting missing materials…");
    this.setActivity("Picking up dropped items…", null);
    try {
      await this.instance.gather.runCollectDrops(undefined, 24, token, (p) => {
        report(p);
        this.setActivity(p.label ?? "Drops…", null);
        this.refreshMaterialsFromLedger(needLedger);
      });
    } catch (e) {
      if (token.cancelled) throw e;
    }
    this.refreshMaterialsFromLedger(needLedger, true);

    const missingList = this.materialsFromNeedMap(needLedger).filter((m) => m.missing > 0);
    let i = 0;
    for (const m of missingList) {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      i++;
      this.setActivity(`Collecting: ${m.name} ×${m.missing} (${i}/${missingList.length})`, m.name);
      report({ done: i - 1, total: missingList.length, label: `collect ${m.name} ×${m.missing}` });
      try {
        await this.acquireOneMaterial(m.name, m.missing, token, report, () =>
          this.refreshMaterialsFromLedger(needLedger, true)
        );
      } catch (e) {
        if (token.cancelled) throw e;
        this.log().warn(`Could not collect: ${m.name}`, e instanceof Error ? e.message : String(e));
        this.setActivity(`Failed: ${m.name} — ${e instanceof Error ? e.message : String(e)}`, m.name);
      }
      this.refreshMaterialsFromLedger(needLedger, true);
    }
    this.setActivity(null, null);
    this.refreshMaterialsFromLedger(needLedger, true);
  }

  /**
   * Mid-build acquisition when the loop ran dry:
   * quick drop sweep → ledger fetch for top missing → (collectMissing) full chain.
   * Returns how many relevant items were gained.
   */
  private async midBuildAcquire(ctx: LoopCtx, missingNames: Set<string>, passNo: number): Promise<number> {
    const { token, needLedger } = ctx;
    const bot = this.instance.bot;
    if (!bot) return 0;

    const missing = this.materialsFromNeedMap(needLedger).filter((m) => m.need > 0 && m.have <= 0);
    if (!missing.length) return 0;
    const allNames = new Set<string>();
    for (const m of missing) for (const n of itemNameForBlock(m.name)) allNames.add(n);
    const countAll = () => this.countHaveItem([...allNames]);
    const before = countAll();

    this.setPhase("acquiring", `build waiting — material pass ${passNo}`);
    this.setActivity("Collecting dropped build materials…", null);
    try {
      await runSmartCollectDrops(this.raw, undefined, 20, token, () => {}, 15_000);
    } catch (e) {
      if (token.cancelled) throw e;
    }

    // one storage round for the blocks that come next, not a walk per material (issue #19)
    if (countAll() <= before) await this.lookAround(token);
    if (this.stock.stockOf(allNames) > 0) {
      if (bot.inventory.emptySlotCount() < 2) {
        await makeInventoryRoom(this.instance, this.stock, allNames, 3, token, (l) => this.setActivity(l));
      }
      const stage = this.stageMaterials(ctx);
      if (stage.size) {
        const label = [...stage].map(([name, count]) => `${name} ×${count}`).slice(0, 4).join(", ");
        this.setActivity(`Fetching from marked storage: ${label}${stage.size > 4 ? "…" : ""}`, [...stage.keys()][0] ?? null);
        await fetchManyFromStorage(
          this.instance,
          this.stock,
          [...stage].map(([name, count]) => ({ names: itemNameForBlock(name), count })),
          token,
          (l) => this.setActivity(l)
        );
        this.refreshMaterialsFromLedger(needLedger, true);
      }
    }

    // the temporary blocks are made of it
    if (countAll() <= before && this.scaffolds.records.some((r) => allNames.has(r.name))) await this.reclaim(token);

    if (countAll() > before) {
      this.setActivity(`Building: ${ctx.schematicName}`, null);
      this.setPhase("building", `build continuing: ${ctx.schematicName}`);
      missingNames.clear();
      return countAll() - before;
    }

    if (ctx.collectMissing) {
      const team = ctx.team?.team;
      for (const m of missing.filter((x) => !team?.notFound.has(x.name)).slice(0, 2)) {
        if (token.cancelled) throw new Error(token.reason ?? "cancelled");
        const had = this.countHaveItem(itemNameForBlock(m.name));
        try {
          await this.acquireOneMaterial(m.name, Math.min(m.missing || 1, 64), team ? budgetToken(token, TEAM_SEARCH_MS, `${m.name}: search budget exceeded`) : token, ctx.report, () =>
            this.refreshMaterialsFromLedger(needLedger, true)
          );
        } catch (e) {
          if (token.cancelled) throw e;
          this.log().warn(
            `Could not acquire material during build: ${m.name}`,
            e instanceof Error ? e.message : String(e)
          );
        }
        if (!token.cancelled && this.countHaveItem(itemNameForBlock(m.name)) <= had) team?.notFound.add(m.name);
      }
    }

    const gained = countAll() - before;
    this.setActivity(`Building: ${ctx.schematicName}`, null);
    this.setPhase("building", `build continuing: ${ctx.schematicName}`);
    if (gained > 0) missingNames.clear();
    return gained;
  }
}

export {
  listSchematics,
  getSchematicMeta,
  deleteSchematic,
  addSchematicFromBase64,
  addCayaJsonSchematic,
  loadParsedSchematic,
  materialCounts
} from "./library";
export type { BuildOrigin, BuildRuntime, MaterialNeed, SchematicMeta, SchematicBlock, BuildPlacedBlock } from "./types";
export { emptyBuildRuntime, normalizePlaceOrder } from "./types";
export type { BuildTransform, RotateY } from "./transform";
