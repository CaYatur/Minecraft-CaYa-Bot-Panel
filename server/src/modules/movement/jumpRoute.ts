import type { Bot } from "mineflayer";
import type { goals, Movements } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { HALF, jumpHeight, JumpSolver, Terrain, type JumpPlan, type Point, type Rungs, type Surface } from "./jumpSolver";

/**
 * A route made of walks and exactly planned jumps, for a goal pathfinder finds no way to.
 *
 * Pathfinder only knows jumps straight ahead. Here the same search also gets an edge for
 * every platform a jump might reach (around a wall, diagonally, onto a post). Those edges
 * are only guesses, so each jump on the route it finds is then planned tick by tick
 * (jumpSolver.ts). One that cannot be done is struck out and the search runs again.
 *
 * Nothing here moves the bot.
 */

/** A top to stand on, with the height pathfinder gives a bot standing there; or a cell of a ladder to hang in. */
export interface Floor extends Surface {
  y: number;
  /** the ladder or vines this cell belongs to */
  rungs?: Rungs;
}

export type RouteLeg = { kind: "walk"; to: Point } | { kind: "leap"; from: Floor; to: Floor };

export interface JumpRoute {
  legs: RouteLeg[];
  /** cells passed on the way, for the log */
  cells: string;
}

type Goal = goals.Goal;
interface Node {
  x: number;
  y: number;
  z: number;
  cost: number;
  hash: string;
  remainingBlocks: number;
  toBreak: unknown[];
  toPlace: unknown[];
  parkour?: boolean;
  leap?: { from: Floor; to: Floor };
}
type NodeCtor = new (x: number, y: number, z: number, remainingBlocks: number, cost: number) => Node;

/** How far out a landing is looked for. */
const REACH = 7;
const SPAN = 2 * REACH + 1;
/** Farthest a sprint jump carries, by how much higher (+) or lower (-) the landing is. */
const TRAVEL: ReadonlyArray<readonly [number, number]> = [
  [1.25, 2.75],
  [1, 2.95],
  [0.5, 3.28],
  [0, 3.92],
  [-1, 4.54],
  [-2, 4.84],
  [-3, 5.45],
  [-4, 5.75],
  [-5, 6.0],
  [-6, 6.2],
  [-8, 6.6]
];
/** A run on ice is faster: this much farther. */
const ICE_EXTRA = 1.2;
/** The same for a push off a ladder, counted from the border of its cell and from the height the bot hangs at. */
const FROM_LADDER: ReadonlyArray<readonly [number, number]> = [
  [0.75, 0.3],
  [0.1, 0.85],
  [-0.4, 1.25],
  [-1.4, 1.7],
  [-2.4, 1.95],
  [-3.4, 2.4],
  [-4.4, 2.65],
  [-5.4, 2.9],
  [-8, 3.3]
];
/** Deepest jump down that is looked at. */
const DEEPEST = 8;
/** Points of health the falls of a route leave the bot at least. */
const KEEP_HEALTH = 6;
/** Three blocks of a fall are free, then each block costs a point. */
export const FREE_FALL = 3;

/** Longest fall, from its highest point, that leaves a bot with this health enough of it. */
export function safeFall(health = 20): number {
  return FREE_FALL + Math.max(0, Math.floor(health - KEEP_HEALTH));
}

/** How far a jump lifts the bot first; a push off a ladder hardly does. */
const rise = (from: Floor) => (from.rungs ? 0.2 : jumpHeight());

/** How far a jump falls: from its highest point, not from where it began. */
export function fallOf(from: Floor, to: Floor): number {
  return Math.max(0, from.h + rise(from) - to.h);
}

function farthest(dy: number, hanging = false): number {
  const table = hanging ? FROM_LADDER : TRAVEL;
  if (dy > (hanging ? table[0]![0] : jumpHeight() - 1e-6)) return -1;
  for (let i = 1; i < table.length; i++) {
    const [h, t] = table[i]!;
    if (dy >= h) {
      const [h0, t0] = table[i - 1]!;
      return t + ((dy - h) / (h0 - h)) * (t0 - t);
    }
  }
  return -1;
}

const inWorld = (p: Point) => new Vec3(p.x, p.y, p.z);

export interface RouteOptions {
  /** walking moves between the jumps (no digging, no placing, no jumps of its own) */
  walk: Movements;
  goal: Goal;
  /** thinking time in all, ms, of a quick computer: a slow or busy one gets longer for the same work. The waits between the slices do not count. */
  budgetMs: number;
  /** most blocks between two platforms at one height (the bot's parkour setting) */
  maxGap: number;
  /** deepest step down the walking moves take: a jump goes no deeper */
  maxDrop: number;
  /** longest fall the bot can afford (safeFall); all falls of the route together cost no more than this one */
  maxFall: number;
  /** jumps that failed before, by leapKey: leave them out */
  avoid?: ReadonlySet<string>;
  /** where the way begins, when that is not where the bot is */
  from?: Point;
  /** how much longer than the straight line the way may be, blocks */
  detour?: number;
  cancelled: () => boolean;
}

/** What planning one jump takes a quick computer that does nothing else: so many ms, and one more for so many ticks tried. */
const PLAN_MS = 25;
const TICKS_PER_MS = 500;
/** The longest search, ms, the waits included: the bot stands still meanwhile. */
const LONGEST = 15_000;
/** How much longer than the straight line a way may be, blocks. */
const DETOUR = 160;
/** How hard the planner tries when a quick look has found no way. */
const THOROUGH = 4;

/** Name of a jump between two floors. */
export function leapKey(from: Floor, to: Floor): string {
  return `${from.cx},${from.y},${from.cz}>${to.cx},${to.y},${to.cz}`;
}

/** A refusal holds this long at most, ms. */
const REFUSED_MS = 60_000;
/** One of a search that gave up holds this long, and twice as long each time it gives up again. */
const GAVE_UP_MS = 10_000;
const MOST_REFUSALS = 200;
interface Refusal {
  from: Floor;
  to: Floor;
  effort: number;
  /** what the answer hung on */
  given: string;
  /** the search gave up this many times in a row without an answer */
  gaveUp: number;
  until: number;
}
/** the newest one last */
const refusals = new WeakMap<Bot, Refusal[]>();
/** The same place, or one that the planner has looked at as well: it takes in the ground round both ends of a jump. */
const alike = (a: Floor, b: Floor) => {
  const d = Math.max(Math.abs(a.cx - b.cx), Math.abs(a.cz - b.cz));
  return a.h === b.h && Boolean(a.rungs) === Boolean(b.rungs) && d <= (a.rungs ? 0 : 1);
};

/** Everything the planner's answer hangs on: the blocks round run-up, flight and landing, and how fast and high the bot is. */
function givenFor(bot: Bot, terrain: Terrain, from: Floor, to: Floor): string {
  let blocks = 17;
  for (let y = Math.floor(Math.min(from.h, to.h)) - 2; y <= Math.floor(Math.max(from.h, to.h)) + 3; y++)
    for (let z = Math.min(from.cz, to.cz) - 3; z <= Math.max(from.cz, to.cz) + 3; z++)
      for (let x = Math.min(from.cx, to.cx) - 3; x <= Math.max(from.cx, to.cx) + 3; x++) {
        const block = terrain.cell(x, y, z).block as { stateId?: number; type?: number } | null;
        blocks = (Math.imul(blocks, 31) + (block?.stateId ?? block?.type ?? -1)) | 0;
      }
  const e = bot.entity as unknown as {
    effects?: Record<string, { id: number; amplifier: number }>;
    attributes?: Record<string, { value: number; modifiers?: Array<{ uuid?: unknown; id?: unknown; amount: number }> }>;
  };
  const means = Object.values(e.effects ?? {}).map((x) => `${x.id}:${x.amplifier}`);
  // sprinting comes and goes with a key: the planner's own steps leave it switched on
  const { sprintingUUID } = bot.physics as unknown as { sprintingUUID?: string };
  const sprints = (id: unknown) => id === sprintingUUID || /sprint/i.test(`${id}`);
  for (const [name, a] of Object.entries(e.attributes ?? {}))
    if (/movement|jump|gravity|step|scale/i.test(name)) means.push(name, `${a.value}`, ...(a.modifiers ?? []).filter((m) => !sprints(m.uuid ?? m.id)).map((m) => `${m.amount}`));
  return `${blocks} ${means.join(" ")}`;
}

/**
 * There is no such jump, the planner tried this hard. A bot that follows asks for the same few jumps
 * again every second while the player stands somewhere out of its reach, and each answer takes long.
 */
export function refuse(bot: Bot, terrain: Terrain, from: Floor, to: Floor, effort: number, gaveUp = false): void {
  const known = refusals.get(bot) ?? [];
  refusals.set(bot, known);
  const given = givenFor(bot, terrain, from, to);
  const at = known.findIndex((r) => leapKey(r.from, r.to) === leapKey(from, to));
  const before = at < 0 ? null : known.splice(at, 1)[0]!;
  const times = gaveUp ? (before?.given === given ? before.gaveUp : 0) + 1 : 0;
  known.push({ from, to, effort, given, gaveUp: times, until: Date.now() + (gaveUp ? Math.min(REFUSED_MS, GAVE_UP_MS * 2 ** (times - 1)) : REFUSED_MS) });
  if (known.length > MOST_REFUSALS) known.shift();
}

/** Terrain reads each block once: what holds for a refusal holds as long as it is used. */
const looked = new WeakMap<Terrain, Map<Refusal, boolean>>();

/** Did the planner find no such jump a moment ago, with everything as it is now? */
export function isRefused(bot: Bot, terrain: Terrain, from: Floor, to: Floor, effort: number): boolean {
  const now = Date.now();
  return (refusals.get(bot) ?? []).some((r) => {
    if (r.effort < effort || now >= r.until || !alike(r.from, from) || !alike(r.to, to)) return false;
    let seen = looked.get(terrain);
    if (!seen) looked.set(terrain, (seen = new Map()));
    let holds = seen.get(r);
    if (holds === undefined) seen.set(r, (holds = r.given === givenFor(bot, terrain, r.from, r.to)));
    return holds;
  });
}

/** Ground to stand on around the bot. */
export class Floors {
  readonly terrain: Terrain;
  private readonly floorCache = new Map<number, Floor[]>();
  private readonly rungCache = new Map<number, Floor[]>();
  protected readonly ox: number;
  protected readonly oy: number;
  protected readonly oz: number;

  constructor(protected readonly bot: Bot) {
    const p = bot.entity.position;
    this.terrain = new Terrain((q) => bot.blockAt(q as never, false), p);
    this.ox = Math.floor(p.x) - 512;
    this.oy = Math.floor(p.y) - 256;
    this.oz = Math.floor(p.z) - 512;
  }

  /** Tops of the blocks in one stack of 16 cells, by the height pathfinder uses. */
  private stack(x: number, z: number, sy: number): Floor[] {
    const key = ((x - this.ox) * 1024 + (z - this.oz)) * 32 + sy;
    const known = this.floorCache.get(key);
    if (known) return known;
    const out: Floor[] = [];
    const y0 = this.oy + sy * 16;
    for (let by = y0; by < y0 + 16; by++) {
      const boxes = this.terrain.cell(x, by, z).boxes;
      // the top of a ladder is no place to stand, only one to climb past
      if (!boxes || this.terrain.hangs(x, by, z)) continue;
      const tops: number[] = [];
      for (let k = 0; k < boxes.length; k += 6) {
        const h = boxes[k + 4]!;
        if (!tops.some((t) => Math.abs(t - h) < 1e-6)) tops.push(h);
      }
      tops.sort((a, b) => b - a);
      for (const h of tops) {
        const s = this.terrain.tops(x, Math.floor(h + 1e-6), z).find((q) => Math.abs(q.h - h) < 1e-6);
        // a carpet is walked through, everything else is stood on
        if (s) out.push({ ...s, y: h - by < 0.1 ? by : by + 1 });
      }
    }
    this.floorCache.set(key, out);
    return out;
  }

  /** Floors of a column between two feet heights. */
  protected *floors(x: number, z: number, low: number, high: number): Generator<Floor> {
    const a = Math.floor(low - 1.6) - this.oy;
    const b = Math.floor(high) - this.oy;
    if (a < 0 || b >= 512 || x - this.ox < 0 || z - this.oz < 0 || x - this.ox >= 1024 || z - this.oz >= 1024) return;
    for (let sy = a >> 4; sy <= b >> 4; sy++) for (const f of this.stack(x, z, sy)) if (f.h >= low - 1e-6 && f.h <= high + 1e-6) yield f;
  }

  /** The floor pathfinder's cell stands for. */
  floorAt(x: number, y: number, z: number): Floor | null {
    for (const f of this.floors(x, z, y - 0.95, y + 0.55)) if (f.y === y) return f;
    return null;
  }

  /** The ladder or vines pathfinder's cell stands for. */
  rungAt(x: number, y: number, z: number): Floor | null {
    const rungs = this.terrain.rungs({ x, y, z });
    if (!rungs) return null;
    return { x0: x + 0.3, x1: x + 0.7, z0: z + 0.3, z1: z + 0.7, h: y, cx: x, cz: z, y, rungs };
  }

  /** Cells of ladders and vines to climb on in a column between two feet heights, highest first. */
  protected *rungCells(x: number, z: number, low: number, high: number): Generator<Floor> {
    const top = Math.floor(high);
    const bottom = Math.floor(low);
    if (bottom < this.oy || top >= this.oy + 512) return;
    for (let sy = (top - this.oy) >> 4; sy >= (bottom - this.oy) >> 4; sy--) {
      const key = ((x - this.ox) * 1024 + (z - this.oz)) * 32 + sy;
      let known = this.rungCache.get(key);
      if (!known) {
        known = [];
        for (let y = this.oy + sy * 16 + 15; y >= this.oy + sy * 16; y--) {
          if (!this.terrain.climbs(x, y, z)) continue;
          const f = this.rungAt(x, y, z);
          if (f) known.push(f);
        }
        this.rungCache.set(key, known);
      }
      for (const f of known) if (f.y <= top && f.y >= bottom) yield f;
    }
  }

  /** The floor that carries the bot now, or the first one within so far below it. */
  floorUnder(p: Point, below = 0): Floor | null {
    let best: Floor | null = null;
    let most = -1;
    for (let x = Math.floor(p.x - HALF); x <= Math.floor(p.x + HALF); x++)
      for (let z = Math.floor(p.z - HALF); z <= Math.floor(p.z + HALF); z++)
        for (const f of this.floors(x, z, p.y - 0.01 - below, p.y + 0.01)) {
          const w = Math.min(p.x + HALF, f.x1) - Math.max(p.x - HALF, f.x0);
          const d = Math.min(p.z + HALF, f.z1) - Math.max(p.z - HALF, f.z0);
          if (w <= 0 || d <= 0 || (best && f.h < best.h - 0.01)) continue;
          if (w * d > most || (best && f.h > best.h + 0.01)) {
            most = w * d;
            best = f;
          }
        }
    return best;
  }

  /** The floor that carries the bot where its feet are over the edge: not one in their own cell. */
  floorBehind(p: Point): Floor | null {
    for (const f of this.floors(Math.floor(p.x), Math.floor(p.z), p.y - 0.01, p.y + 0.01)) if (p.x + HALF > f.x0 && p.x - HALF < f.x1 && p.z + HALF > f.z0 && p.z - HALF < f.z1) return null;
    return this.floorUnder(p);
  }

  /** What the bot stands on or hangs on now. */
  placeUnder(p: Point): Floor | null {
    return this.floorUnder(p) ?? this.rungAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
  }
}

/** Looks for a way of walks and jumps. */
export class JumpRouter extends Floors {
  private readonly passCache = new Map<number, boolean>();
  /** jumps that turned out impossible, as "from>to" cells */
  private readonly struck = new Set<string>();
  private readonly plans = new Map<string, JumpPlan>();
  /** how hard the planner tries in this round of the search */
  private effort = 1;
  /** a jump was left out that only a quick look has refused so far */
  private unsure = false;
  /** the last plan was given up, not refused */
  private gaveUp = false;
  /** ms the plans took so far, and what they would have taken a quick computer */
  private planMs = 0;
  private fairMs = 0;

  constructor(
    bot: Bot,
    private readonly options: RouteOptions
  ) {
    super(bot);
  }

  /** Can a body fly through this column with its feet at some height between h-3 and the top of the jump? */
  private passable(x: number, z: number, h: number): boolean {
    const key = ((x - this.ox) * 1024 + (z - this.oz)) * 4096 + Math.round((h - this.oy) * 4);
    const known = this.passCache.get(key);
    if (known !== undefined) return known;
    const lowest = h - 3;
    const highest = h + jumpHeight();
    let free = lowest;
    let ok = false;
    for (let cy = Math.floor(lowest) - 1; cy <= Math.floor(highest + 1.8) && !ok; cy++) {
      const boxes = this.terrain.cell(x, cy, z).boxes;
      if (!boxes) continue;
      const spans: Array<[number, number]> = [];
      for (let k = 0; k < boxes.length; k += 6)
        if (boxes[k]! < x + 0.6 && boxes[k + 3]! > x + 0.4 && boxes[k + 2]! < z + 0.6 && boxes[k + 5]! > z + 0.4) spans.push([boxes[k + 1]!, boxes[k + 4]!]);
      spans.sort((a, b) => a[0] - b[0]);
      for (const [a, b] of spans) {
        if (a - free >= 1.8 - 1e-6 && free <= highest) ok = true;
        free = Math.max(free, b);
      }
    }
    if (free <= highest) ok = true;
    this.passCache.set(key, ok);
    return ok;
  }

  private readonly dist = new Float32Array(SPAN * SPAN);

  /** Way lengths from a cell to the cells around it, round whatever a jump cannot cross. */
  private spread(cx: number, cz: number, h: number): Float32Array {
    const d = this.dist.fill(Infinity);
    const mid = REACH * SPAN + REACH;
    d[mid] = 0;
    const queue = [mid];
    const open = (i: number, j: number) => i >= 0 && j >= 0 && i < SPAN && j < SPAN && this.passable(cx + i - REACH, cz + j - REACH, h);
    for (let q = 0; q < queue.length; q++) {
      const at = queue[q]!;
      const i = at % SPAN;
      const j = (at - i) / SPAN;
      for (let di = -1; di <= 1; di++)
        for (let dj = -1; dj <= 1; dj++) {
          if (!di && !dj) continue;
          if (!open(i + di, j + dj)) continue;
          if (di && dj && !open(i + di, j) && !open(i, j + dj)) continue;
          const n = (j + dj) * SPAN + i + di;
          const nd = d[at]! + (di && dj ? Math.SQRT2 : 1);
          if (nd < d[n]! - 1e-4) {
            d[n] = nd;
            queue.push(n);
          }
        }
    }
    return d;
  }

  /** Jumps worth a thought from the floor (or the ladder) in this cell. */
  leaps(from: Floor): Array<{ to: Floor; cost: number }> {
    const cx = from.cx;
    const cz = from.cz;
    const hanging = from.rungs !== undefined;
    const out: Array<{ to: Floor; cost: number }> = [];
    const near = (f: Floor, h: number) => Math.abs(f.h - h) < 0.6;
    let ways: Float32Array | null = null;
    const deepest = Math.min(DEEPEST, this.options.maxDrop, this.options.maxFall - rise(from));
    const highest = from.h + (hanging ? FROM_LADDER[0]![0] : jumpHeight());
    // the centre may be this far out over an edge; on a ladder it is the border of the cell that counts
    const over = (f: Floor) => (f.rungs ? 0.3 : 0.29);
    const icy = !hanging && this.terrain.icy(from.cx, from.h, from.cz);
    // the setting ends at 4, which is all a run on stone can do; ice reaches one more
    const gap = this.options.maxGap + (icy && this.options.maxGap >= 4 ? 1 : 0);
    const add = (to: Floor, dx: number, dz: number): boolean => {
      const dy = to.h - from.h;
      if (Math.max(Math.abs(dx), Math.abs(dz)) - 1 > gap + Math.max(0, Math.floor(-dy + 0.01))) return false;
      const most = farthest(dy, hanging) + (icy ? ICE_EXTRA : 0);
      const slack = over(from) + over(to);
      const gx = Math.max(0, to.x0 - from.x1 - slack, from.x0 - to.x1 - slack);
      const gz = Math.max(0, to.z0 - from.z1 - slack, from.z0 - to.z1 - slack);
      const need = Math.hypot(gx, gz);
      if (need > most) return false;
      // the nearest cells of a platform are enough: the rest of it is walked
      const nearer = (ax: number, az: number) => {
        if (Math.max(Math.abs(dx - ax), Math.abs(dz - az)) < 1) return false;
        for (const f of this.floors(cx + dx - ax, cz + dz - az, to.h - 0.6, to.h + 0.6)) if (near(f, to.h)) return true;
        return false;
      };
      if (!to.rungs && ((dx && nearer(Math.sign(dx), 0)) || (dz && nearer(0, Math.sign(dz))))) return false;
      ways ??= this.spread(cx, cz, from.h);
      const way = ways[(dz + REACH) * SPAN + dx + REACH]!;
      if (way - 1.75 > most) return false;
      const key = leapKey(from, to);
      if (this.struck.has(key) || this.options.avoid?.has(key)) return false;
      if (isRefused(this.bot, this.terrain, from, to, this.effort)) {
        this.unsure ||= !isRefused(this.bot, this.terrain, from, to, THOROUGH);
        return false;
      }
      const straight = Math.hypot(dx, dz);
      const travel = Math.max(need, way > straight + 0.9 ? way - 1.3 : 0);
      const hard = travel / most;
      const cost = 4 + travel * 2 + Math.max(0, hard - 0.65) * 30 + Math.max(0, -dy - 3) * 1.5 + (way > straight + 0.9 ? 4 : 0) + (hanging ? 3 : 0);
      out.push({ to, cost });
      return true;
    };
    for (let dx = -REACH; dx <= REACH; dx++)
      for (let dz = -REACH; dz <= REACH; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) < 2) continue;
        for (const to of this.floors(cx + dx, cz + dz, from.h - deepest, highest)) add(to, dx, dz);
        // of a ladder the highest cell in reach: everything below it is only more to climb
        for (const to of this.rungCells(cx + dx, cz + dz, from.h - deepest, highest)) if (add(to, dx, dz)) break;
      }
    return out;
  }

  /** Strike out a jump and its twins: the planner already looks two cells round each end. */
  private strike(from: Floor, to: Floor): void {
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++)
          for (let d = -1; d <= 1; d++) if ((!from.rungs || (!a && !b)) && (!to.rungs || (!c && !d))) this.struck.add(`${from.cx + a},${from.y},${from.cz + b}>${to.cx + c},${to.y},${to.cz + d}`);
  }

  /** The jump of this path whose fall costs more health than the falls before it have left to spare. */
  private tooDear(path: Node[]): Node["leap"] {
    let spare = this.options.maxFall - FREE_FALL;
    for (const { leap } of path) {
      const cost = leap ? Math.ceil(fallOf(leap.from, leap.to) - FREE_FALL) : 0;
      if (cost > spare) return leap;
      spare -= Math.max(0, cost);
    }
    return undefined;
  }

  /** Pathfinder's walking moves plus the jumps. */
  private movements(): Movements {
    const walk = this.options.walk as unknown as { getNeighbors(n: Node): Node[] };
    const m = Object.create(walk) as { getNeighbors(n: Node): Node[] };
    m.getNeighbors = (node: Node) => {
      const list = walk.getNeighbors(node).filter((n) => !n.parkour && !n.toBreak.length && !n.toPlace.length && n.y >= node.y - DEEPEST);
      // in the middle of a floor there is nothing to jump to
      let sides = 0;
      for (const n of list) if (Math.abs(n.x - node.x) + Math.abs(n.z - node.z) === 1 && Math.abs(n.y - node.y) <= 1) sides++;
      if (sides >= 4) return list;
      const from = this.floorAt(node.x, node.y, node.z) ?? this.rungAt(node.x, node.y, node.z);
      if (!from) return list;
      const Ctor = node.constructor as NodeCtor;
      for (const l of this.leaps(from)) {
        const n = new Ctor(l.to.cx, l.to.y, l.to.cz, node.remainingBlocks, l.cost);
        n.leap = { from, to: l.to };
        list.push(n);
      }
      return list;
    };
    return m as unknown as Movements;
  }

  /** Plan the jump between two floors, a slice at a time. */
  *plan(from: Floor, to: Floor, effort: number): Generator<void, JumpPlan | null, void> {
    const mid = { x: from.cx, y: from.h, z: from.cz };
    const solver = new JumpSolver(this.bot, mid, this.terrain);
    const work = solver.solve({ x: from.cx, y: from.h, z: from.cz }, { x: to.cx, y: to.h, z: to.cz }, { effort, yaw: this.bot.entity?.yaw, hanging: Boolean(from.rungs), grab: Boolean(to.rungs) });
    this.fairMs += PLAN_MS;
    for (;;) {
      const [t, tried] = [performance.now(), solver.work];
      const r = work.next();
      this.planMs += performance.now() - t;
      this.fairMs += (solver.work - tried) / TICKS_PER_MS;
      this.gaveUp = solver.gaveUp;
      if (r.done) return r.value;
      yield;
    }
  }

  /** How many times longer than a quick computer this one takes right now. */
  private slowness(): number {
    return this.fairMs > 0 ? Math.max(1, this.planMs / this.fairMs) : 1;
  }

  /** The whole search. Yields between slices; ends with a route whose every jump is known to land, or null. */
  *search(): Generator<void, JumpRoute | null, void> {
    const here = this.options.from ?? this.bot.entity.position;
    const under = this.placeUnder(here);
    const began = performance.now();
    let waited = 0;
    /** Lets other work run; false when the bot has gone or the search is called off. */
    const pause = function* (this: JumpRouter): Generator<void, boolean, void> {
      if (this.options.cancelled() || !this.bot.entity) return false;
      const t = performance.now();
      yield;
      waited += performance.now() - t;
      return true;
    }.bind(this);
    // Several bots at work share the time, and a busy computer gets less done in it: neither may end
    // the search before it has tried as much as it would alone.
    const left = () => Math.min(this.options.budgetMs * this.slowness() + waited, LONGEST) - (performance.now() - began);
    const pf = this.bot.pathfinder as unknown as {
      getPathFromTo(m: Movements, start: Vec3, goal: Goal, o: object): Generator<{ result: { status: string; path: Node[] } }>;
    };
    const start = under ? new Vec3(under.cx + 0.5, under.y, under.cz + 0.5) : inWorld(here);
    const m = this.movements();
    for (const effort of [1, THOROUGH]) {
      this.effort = effort;
      if (effort > 1) this.struck.clear();
      for (;;) {
        let path: Node[] | null = null;
        if (left() <= 0) return null;
        // its own time limit runs on during the waits: only ours counts
        for (const { result } of pf.getPathFromTo(m, start, this.options.goal, { optimizePath: false, timeout: LONGEST, tickTimeout: 10, searchRadius: Math.min(DETOUR, this.options.detour ?? DETOUR) })) {
          if (result.status === "success") path = result.path;
          if (result.status !== "partial") break;
          if (left() <= 0 || !(yield* pause())) return null;
        }
        if (!path) break;
        if (!path.some((n) => n.leap)) return this.route(path, under);
        const dear = this.tooDear(path);
        if (dear) {
          this.strike(dear.from, dear.to);
          continue;
        }
        let good = true;
        for (const n of path) {
          if (!n.leap) continue;
          const { from, to } = n.leap;
          const key = leapKey(from, to);
          if (this.plans.has(key)) continue;
          const g = this.plan(from, to, effort);
          let plan: JumpPlan | null = null;
          for (;;) {
            const r = g.next();
            if (r.done) {
              plan = r.value;
              break;
            }
            if (!(yield* pause())) return null;
          }
          if (plan) this.plans.set(key, plan);
          else {
            refuse(this.bot, this.terrain, from, to, effort, this.gaveUp);
            this.strike(from, to);
            good = false;
            break;
          }
          if (left() <= 0) return null;
        }
        if (good) return this.route(path, under);
      }
      if (!this.struck.size && !this.unsure) return null; // no jump was even in question
    }
    return null;
  }

  private route(path: Node[], under: Floor | null): JumpRoute {
    const legs: RouteLeg[] = [];
    let at = under ? { x: under.cx, y: under.y, z: under.cz } : null;
    let walking: Point | null = null;
    for (const n of path) {
      if (!n.leap) {
        walking = { x: n.x, y: n.y, z: n.z };
        continue;
      }
      if (walking && !(at && at.x === walking.x && at.y === walking.y && at.z === walking.z)) legs.push({ kind: "walk", to: walking });
      walking = null;
      legs.push({ kind: "leap", from: n.leap.from, to: n.leap.to });
      at = { x: n.x, y: n.y, z: n.z };
    }
    if (walking) legs.push({ kind: "walk", to: walking });
    return { legs, cells: path.map((n) => `${n.leap ? "^" : ""}${n.x},${n.y},${n.z}`).join(" ") };
  }
}
