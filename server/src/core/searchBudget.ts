/**
 * The route finder thinks up to 40 ms in every step of the game (50 ms) while it searches. All bots
 * share one processor core, so three bots searching at once already made every bot of the panel move
 * late, in bursts. Here the 40 ms are for all searches together; a bot that searches alone still gets
 * all of it.
 */

const TOTAL_MS = 40;
/** What all searches together may take of the running time: one alone 40 of 50 ms, several less. */
const ALONE = 0.8;
const SEVERAL = 0.5;
/** Less than this and a search never gets anywhere. */
const LEAST_MS = 2;
/** A search that has not continued for this long is over, or was given up. */
const GONE_MS = 250;

interface Cell {
  position?: unknown;
  height?: number;
}
interface Movements {
  getBlock(pos: { x: number; y: number; z: number } | null, dx: number, dy: number, dz: number): Cell;
  getNumEntitiesAt(pos: { x: number; y: number; z: number } | null, dx: number, dy: number, dz: number): number;
  entityIntersections?: Record<string, number>;
}
interface Search {
  movements: Movements;
  tickTimeout: number;
  compute(): unknown;
}

export class SearchBudget {
  private readonly last = new Map<object, number>();
  private saved = TOTAL_MS;
  private at = 0;

  /** Milliseconds this search may use now. */
  share(search: object, asked: number, now: number): number {
    this.last.set(search, now);
    for (const [other, at] of this.last) if (now - at > GONE_MS) this.last.delete(other);
    const several = this.last.size > 1;
    // after a hiccup the game's steps come in a burst: they do not each get their own 40 ms
    this.saved = Math.min(TOTAL_MS, this.saved + Math.max(0, now - this.at) * (several ? SEVERAL : ALONE));
    this.at = now;
    // a caller that names a longer time wants its answer in one go
    if (asked > TOTAL_MS) return asked;
    if (!several) return Math.min(asked, Math.max(LEAST_MS, this.saved));
    return Math.min(asked, Math.max(LEAST_MS, Math.min(this.saved, TOTAL_MS / this.last.size)));
  }

  used(search: object, ms: number, over: boolean): void {
    this.saved = Math.max(0, this.saved - ms);
    if (over) this.last.delete(search);
  }
}

/** What the search asked about a place, while it runs: the world does not change in between. */
let asking: Map<number, { cell: Cell; height?: number }> | null = null;
let nobodyInTheWay = false;
const prepared = new WeakSet<Movements>();

const cellKey = (x: number, y: number, z: number) => (x & 0xfffff) * 0x40000000 + (z & 0xfffff) * 0x400 + ((y + 512) & 0x3ff);

/** Every step of a search looks at the same places as the step before it. */
export function rememberCells(m: Movements): void {
  if (prepared.has(m)) return;
  prepared.add(m);
  const getBlock = m.getBlock;
  m.getBlock = function (this: Movements, pos, dx, dy, dz) {
    if (!asking || !pos || !Number.isInteger(pos.y + dy)) return getBlock.call(this, pos, dx, dy, dz);
    const key = cellKey(Math.floor(pos.x + dx), Math.floor(pos.y + dy), Math.floor(pos.z + dz));
    const known = asking.get(key);
    if (known) {
      // a step that would put a block there makes the cell one higher, but only for itself
      known.cell.height = known.height;
      return known.cell;
    }
    const block = getBlock.call(this, pos, dx, dy, dz);
    // outside the loaded world the answer depends on the question
    if (block?.position) asking.set(key, { cell: block, height: block.height });
    return block;
  };
  const entities = m.getNumEntitiesAt;
  m.getNumEntitiesAt = function (this: Movements, pos, dx, dy, dz) {
    return nobodyInTheWay ? 0 : entities.call(this, pos, dx, dy, dz);
  };
}

const isEmpty = (o: object | undefined) => {
  for (const _ in o) return false;
  return true;
};

interface Point {
  x: number;
  y: number;
  z: number;
}
interface SimState {
  pos: Point;
  vel: Point;
}
interface Simulation {
  simulateUntil(goal: (s: SimState) => boolean, controller: (s: SimState, tick: number) => void, ticks: number, state?: SimState | null): SimState;
  canStraightLine(path: unknown[], sprint?: boolean): boolean;
}

/**
 * "Can I walk straight to the next point" plays 200 steps ahead. A bot that leans against a wall
 * stands in the same place from the third one on, and the answer is known then. Same answers, far
 * fewer steps.
 */
export function stopWhenStill(p: Simulation): void {
  const simulate = p.simulateUntil;
  const straight = p.canStraightLine;
  let walking = false;
  p.canStraightLine = function (this: Simulation, path, sprint) {
    walking = true;
    try {
      return straight.call(this, path, sprint);
    } finally {
      walking = false;
    }
  };
  p.simulateUntil = function (this: Simulation, goal, controller, ticks, state) {
    // only the long walk without a jump: the short jumps after it depend on the step number
    if (!walking || ticks !== 200) return simulate.call(this, goal, controller, ticks, state);
    let still = 0;
    const last = [NaN, 0, 0, 0, 0, 0];
    const stop = (s: SimState) => {
      if (goal(s)) return true;
      const now = [s.pos.x, s.pos.y, s.pos.z, s.vel.x, s.vel.y, s.vel.z];
      still = now.every((v, i) => v === last[i]) ? still + 1 : 0;
      now.forEach((v, i) => (last[i] = v));
      return still >= 10;
    };
    return simulate.call(this, stop, controller, ticks, state);
  };
}

let installed = false;

export function installSearchBudget(): void {
  if (installed) return;
  installed = true;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const AStar = require("mineflayer-pathfinder/lib/astar") as { prototype: Search };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  stopWhenStill((require("mineflayer-pathfinder/lib/physics") as { prototype: Simulation }).prototype);
  const original = AStar.prototype.compute;
  const budget = new SearchBudget();
  const asked = new WeakMap<Search, number>();
  AStar.prototype.compute = function (this: Search) {
    if (!asked.has(this)) asked.set(this, this.tickTimeout);
    const start = performance.now();
    this.tickTimeout = budget.share(this, asked.get(this)!, start);
    rememberCells(this.movements);
    asking = new Map();
    nobodyInTheWay = isEmpty(this.movements.entityIntersections);
    let status: string | undefined;
    try {
      const result = original.call(this) as { status?: string };
      status = result?.status;
      return result;
    } finally {
      asking = null;
      nobodyInTheWay = false;
      budget.used(this, performance.now() - start, status !== "partial");
    }
  };
}
