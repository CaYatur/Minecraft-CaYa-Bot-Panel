import type { BotInstance } from "../../core/BotInstance";
import { digsSettled } from "../../core/digAnswer";
import { dist3, isAirLike, sleep } from "./maneuver";
import { isCreativeMode } from "./creative";
import { withHand } from "./hands";
import { digCancelable, NO_TRACES, pathNear, PLACE_REACH, reachForCleanup, stepAside } from "./place";
import { bears, towerWorld } from "./tower";
import { equipBestToolForBlock, isScaffoldFamily, pickScaffoldItem } from "./tools";
import { v3 } from "./vec3util";

export interface ScaffoldRecord {
  x: number;
  y: number;
  z: number;
  name: string;
}

/**
 * Scaffold ledger: temporary blocks placed during a build.
 * Cells that received a real structure block are protected — the cleanup
 * pass will never dig them.
 */
export class ScaffoldTracker {
  private stack: ScaffoldRecord[] = [];
  /** every temporary block of this build, also the removed ones and those that were only clicked */
  private history = new Map<string, ScaffoldRecord>();
  /** structure landed here → never dig */
  private protectedCells = new Set<string>();
  /** cells the finished build fills; towers stay out of them */
  private plannedCells = new Map<string, string>();

  /** How much of an item the build itself still takes. */
  needs: (item: string) => number = () => 0;
  /** How often there was nothing to climb or bridge with. */
  lacked = 0;
  /** Not even from a closed room may the bot break its way out through the building. */
  keepWhole = false;

  /** slabs of the ground that made room for a tower */
  readonly putBack: Array<{ x: number; y: number; z: number; name: string; props: Record<string, string | number | boolean> }> = [];

  get count(): number {
    return this.stack.length;
  }

  get records(): readonly ScaffoldRecord[] {
    return this.stack;
  }

  private key(x: number, y: number, z: number) {
    return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  }

  record(x: number, y: number, z: number, name: string) {
    const k = this.key(x, y, z);
    if (this.protectedCells.has(k)) return; // structure cell is not scaffold
    if (this.stack.some((r) => this.key(r.x, r.y, r.z) === k)) return;
    const rec = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), name };
    this.stack.push(rec);
    this.history.set(k, rec);
  }

  /** A click is about to put one there. When a fight or a lost connection comes between, nobody hears of the block: recheck() looks. */
  expect(x: number, y: number, z: number, name: string) {
    this.history.set(this.key(x, y, z), { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), name });
  }

  /** Blocks nobody has on the list that stand there all the same: the server took a dig back, or see expect(). Returns how many. */
  recheck(nameAt: (x: number, y: number, z: number) => string | undefined): number {
    const before = this.stack.length;
    for (const r of [...this.history.values()]) {
      if (nameAt(r.x, r.y, r.z) === r.name && this.plannedName(r.x, r.y, r.z) !== r.name) this.record(r.x, r.y, r.z, r.name);
    }
    return this.stack.length - before;
  }

  setPlanned(cells: Iterable<{ x: number; y: number; z: number; name?: string }>) {
    this.plannedCells = new Map([...cells].map((c) => [this.key(c.x, c.y, c.z), c.name ?? ""]));
  }

  /** What the finished build has in this cell. */
  plannedName(x: number, y: number, z: number): string | undefined {
    return this.plannedCells.get(this.key(x, y, z));
  }

  isPlanned(x: number, y: number, z: number): boolean {
    return this.plannedCells.has(this.key(x, y, z));
  }

  isProtected(x: number, y: number, z: number): boolean {
    return this.protectedCells.has(this.key(x, y, z));
  }

  /** A permanent structure block landed here — drop the scaffold record and protect. */
  protectStructure(x: number, y: number, z: number) {
    const k = this.key(x, y, z);
    this.protectedCells.add(k);
    this.stack = this.stack.filter((r) => this.key(r.x, r.y, r.z) !== k);
  }

  remove(rec: ScaffoldRecord) {
    this.stack = this.stack.filter((r) => r !== rec);
  }

  /** Take the current records out. */
  drain(): ScaffoldRecord[] {
    const out = this.stack;
    this.stack = [];
    return out;
  }

  clear() {
    this.stack = [];
    this.history.clear();
    this.putBack.length = 0;
    this.protectedCells.clear();
  }
}

export interface ScaffoldCleanupResult {
  /** actually removed (or already gone) */
  cleared: number;
  /** could not be removed — reported honestly, not silently counted */
  left: number;
  stuck: ScaffoldRecord[];
}

/** Which temporary block to dig next, seen from where the bot stands; null when none is in reach. */
export function nextToClear<T extends { x: number; y: number; z: number }>(
  records: readonly T[],
  feet: { x: number; y: number; z: number },
  reach: (r: T) => number,
  /** how far the bot falls once the block under it is gone */
  fallBelow: (r: T) => number,
  maxFall: number
): T | null {
  const fx = Math.floor(feet.x);
  const fz = Math.floor(feet.z);
  let best: T | null = null;
  let under: T | null = null;
  for (const r of records) {
    if (reach(r) > PLACE_REACH) continue;
    if (r.x === fx && r.z === fz && r.y < feet.y) {
      if (!under || r.y > under.y) under = r;
    } else if (!best || r.y > best.y || (r.y === best.y && reach(r) < reach(best))) {
      best = r;
    }
  }
  // the bot's own tower comes last: it carries the bot down
  if (best) return best;
  return under && fallBelow(under) <= maxFall ? under : null;
}

/** The nearest place to stand that is no temporary block, some steps from here. */
export function firmGround(
  world: { solid(x: number, y: number, z: number): boolean; passable(x: number, y: number, z: number): boolean },
  records: readonly { x: number; y: number; z: number }[],
  from: { x: number; y: number; z: number }
): { x: number; y: number; z: number } | null {
  let best: { x: number; y: number; z: number } | null = null;
  let least = Infinity;
  for (let x = from.x - 6; x <= from.x + 6; x++) {
    for (let z = from.z - 6; z <= from.z + 6; z++) {
      for (let y = from.y + 1; y >= from.y - 3; y--) {
        const far = Math.hypot(x - from.x, z - from.z) + Math.abs(y - from.y);
        if (far >= least || !world.solid(x, y - 1, z) || !world.passable(x, y, z) || !world.passable(x, y + 1, z)) continue;
        if (records.some((r) => r.x === x && r.y === y - 1 && r.z === z)) continue;
        best = { x, y, z };
        least = far;
      }
    }
  }
  return best;
}

/**
 * Remove the temporary blocks: everything within reach first, then the tower the bot stands on, block
 * by block down to the ground, then the ones elsewhere (on foot, or with a new tower next to them).
 * Blocks it could NOT remove are reported, not counted as cleared.
 * Drop pickup is the caller's job (onDigged hook) to avoid module cycles.
 */
export async function cleanupScaffolds(
  instance: BotInstance,
  tracker: ScaffoldTracker,
  token: { cancelled: boolean; reason?: string },
  opts?: {
    onProgress?: (cleared: number, left: number, total: number) => void;
    /** called after every few digs so the caller can vacuum drops */
    onDigged?: (count: number) => Promise<void> | void;
  }
): Promise<ScaffoldCleanupResult> {
  const bot = instance.bot;
  let cleared = 0;
  if (!bot || instance.status !== "online") {
    return { cleared: 0, left: tracker.drain().length, stuck: [] };
  }
  // walking to it and digging it are counted apart: one out of reach from up here may be easy from below
  const walks = new Map<ScaffoldRecord, number>();
  const digs = new Map<ScaffoldRecord, number>();
  const backs = new Map<ScaffoldRecord, number>();
  const began = tracker.count;
  let secondLook = false;
  const failed: ScaffoldRecord[] = [];
  let digsSinceSweep = 0;
  const done = (rec: ScaffoldRecord) => {
    tracker.remove(rec);
    cleared++;
  };
  const giveUp = (rec: ScaffoldRecord) => {
    tracker.remove(rec);
    failed.push(rec);
  };
  // digging reaches from the eyes
  const reach = (r: ScaffoldRecord) => {
    const p = bot.entity.position;
    return Math.hypot(r.x + 0.5 - p.x, r.y + 0.5 - p.y - 1.62, r.z + 0.5 - p.z);
  };
  /** The bot stands on it, high up: first go down some other way. */
  const underFeet = (r: ScaffoldRecord) => {
    const p = bot.entity.position;
    return r.x === Math.floor(p.x) && r.z === Math.floor(p.z) && r.y < p.y ? 1 : 0;
  };
  const fallBelow = (r: ScaffoldRecord) => {
    for (let n = 1; n <= 24; n++) {
      if (bears(bot.blockAt(v3(r.x, r.y - n, r.z)))) return n;
    }
    return 99;
  };
  const progress = () => opts?.onProgress?.(cleared, failed.length, cleared + failed.length + tracker.count);

  let rechecks = 0;
  while (!token.cancelled && instance.status === "online") {
    if (!tracker.count) {
      if (failed.length) {
        if (secondLook) break;
        // the bot stands somewhere else by now: look once more at what it left
        secondLook = true;
        walks.clear();
        digs.clear();
        for (const r of failed.splice(0)) tracker.record(r.x, r.y, r.z, r.name);
        continue;
      }
      if (rechecks++ >= 3) break;
      await sleep(500);
      // a server that lags may still say that the last ones stand
      await digsSettled(bot, token);
      const back = tracker.recheck((x, y, z) => bot.blockAt(v3(x, y, z))?.name);
      if (!back) break;
      cleared -= back;
    }
    // gone, replaced or claimed by the structure: nothing to remove
    for (const rec of [...tracker.records]) {
      const b = bot.blockAt(v3(rec.x, rec.y, rec.z));
      if (!b) continue; // not loaded: walk there
      if (tracker.isProtected(rec.x, rec.y, rec.z) || isAirLike(b.name) || (b.name !== rec.name && !isScaffoldFamily(b.name))) done(rec);
    }
    progress();
    if (!tracker.count) continue;

    const creative = isCreativeMode(bot);
    // On a bridge of its own high up: back to the building first. It dug the way back away and sat on the last
    // block, and with every new bridge it laid from there it had more to take away.
    const own = creative ? undefined : tracker.records.find((r) => underFeet(r) && bot.entity.position.y - r.y < 1.3);
    if (own && fallBelow(own) > 4 && (backs.get(own) ?? 0) < 2) {
      backs.set(own, (backs.get(own) ?? 0) + 1);
      const firm = firmGround(towerWorld(instance, tracker), tracker.records, bot.entity.position.offset(0, 0.2, 0).floored());
      if (firm) {
        const go = (movement?: typeof NO_TRACES) => pathNear(instance, firm.x + 0.5, firm.y, firm.z + 0.5, 0.35, token, { clearGoal: true, timeoutMs: 7_000, guess: true, movement });
        await go(NO_TRACES);
        if (underFeet(own)) await go();
        continue;
      }
    }
    const next = nextToClear(tracker.records, bot.entity.position, reach, fallBelow, creative ? 99 : 4);
    const rec =
      next ?? [...tracker.records].sort((a, b) => underFeet(a) - underFeet(b) || dist3(bot, a.x + 0.5, a.y, a.z + 0.5) - dist3(bot, b.x + 0.5, b.y, b.z + 0.5))[0]!;
    const tries = next ? digs : walks;
    const n = (tries.get(rec) ?? 0) + 1;
    tries.set(rec, n);
    // (whoever lays more and more of them to get to the last one does not come to an end)
    if (n > 3 || (!next && cleared + failed.length + tracker.count > began + 40)) {
      giveUp(rec);
      continue;
    }
    try {
      const pos = v3(rec.x, rec.y, rec.z);
      if (!next && underFeet(rec)) {
        // nothing else left to go to: step off it
        await stepAside(instance, token, pos);
        if (underFeet(rec)) await pathNear(instance, rec.x + 3.5, rec.y - fallBelow(rec) + 1, rec.z + 0.5, 1.5, token, { clearGoal: true, timeoutMs: 9_000, movement: NO_TRACES });
        continue;
      }
      if (!next) {
        await reachForCleanup(instance, rec, token, tracker, n);
        continue; // look again at what is in reach from here
      }
      const b = bot.blockAt(pos);
      if (!b || !bot.canDigBlock(b)) continue;
      await withHand(bot, "build", async () => {
        await equipBestToolForBlock(bot, b);
        await digCancelable(bot, b, token);
      });
      await sleep(40);
      const after = bot.blockAt(pos);
      if (after && !isAirLike(after.name)) continue;
      done(rec);
      // land before looking for the next one
      for (let i = 0; i < 40 && !bot.entity.onGround; i++) await sleep(25);
      if (++digsSinceSweep >= 5 && bot.entity.onGround && opts?.onDigged && !tracker.records.some((r) => r.y < bot.entity.position.y && r.x === Math.floor(bot.entity.position.x) && r.z === Math.floor(bot.entity.position.z))) {
        digsSinceSweep = 0;
        await opts.onDigged(cleared);
      }
    } catch {
      /* tried again, given up after a few times */
    }
  }

  progress();
  if (opts?.onDigged && digsSinceSweep > 0 && !token.cancelled) {
    try {
      await opts.onDigged(cleared);
    } catch {
      /* */
    }
  }
  return { cleared, left: failed.length + tracker.count, stuck: failed };
}

// re-exports for compatibility (helpers moved to ./tools)
export { equipBestToolForBlock, isScaffoldFamily, pickScaffoldItem };
