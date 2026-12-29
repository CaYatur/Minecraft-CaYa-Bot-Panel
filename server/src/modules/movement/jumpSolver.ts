import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";

/**
 * Finds the key presses for a jump the simple "run straight, jump at the lip" cannot do:
 * around a wall (neo), under a low ceiling, onto a fence or a pane, from a single block.
 *
 * The search flies thousands of variants through a fast copy of the physics step; the one
 * it returns is replayed tick by tick through the bot's own physics engine first, so a
 * plan is either known to land or it is not offered at all. Only inputs a player has are
 * used: sprint needs forward, no sprinting along a wall, and a small gap to every corner.
 *
 * Nothing here moves the bot. jumpRunner.ts plays a plan back.
 */

export interface Point {
  x: number;
  y: number;
  z: number;
}

/** The keys for one tick. */
export interface JumpInput {
  yaw: number;
  forward: boolean;
  back: boolean;
  sprint: boolean;
  jump: boolean;
  sneak: boolean;
}

export interface JumpPlan {
  /** Stand still here first. */
  start: Point;
  inputs: JumpInput[];
  /** Expected position after each tick. */
  path: Point[];
  /** Index of the tick that leaves the ground for the last time. */
  jumpTick: number;
  /** Index of the tick that touches the landing. */
  landTick: number;
  end: Point;
  /** Blocks left over in the tightest spot (edge, corner, landing). Small means exact. */
  margin: number;
}

/** The game's body width is 0.6 as a float, a hair more than 0.6 (protocolCompat.ts sets the physics to it). */
export const HALF = Math.fround(0.6) / 2;
const BODY = 1.8;
const GRAVITY = 0.08;
const DRAG = Math.fround(1 - 0.02);
const AIR = 0.91;
const JUMP_SPEED = Math.fround(0.42);
const SPRINT_AIR = 0.026 * 0.98;
const WALK_AIR = 0.02 * 0.98;
const TINY = 0.003;
/** Fall speed of a bot standing on plain ground, and on slime, which throws it back every other tick. */
const REST = -GRAVITY * DRAG;
const SLIME_REST = (-REST - GRAVITY) * DRAG;
/** bot.look turns in steps of 0.15 degrees, like a mouse at full sensitivity. */
const YAW_STEP = (0.15 * Math.PI) / 180;

const enum Kind {
  Plain = 0,
  Climb = 1,
  Water = 2,
  Lava = 4,
  Web = 8,
  Honey = 16,
  Soul = 32,
  Slime = 64,
  Ice = 128,
  Hurt = 256,
  Unknown = 512,
  /** what the engine lets a body hang in */
  Rung = 1024
}
/** Ground that holds the feet back. */
const SOFT = Kind.Soul | Kind.Honey;
/** Cells the fast step does not know about: hand that tick to the real engine. */
const SPECIAL = Kind.Climb | Kind.Water | Kind.Lava | Kind.Web | Kind.Honey | Kind.Unknown;

interface Block {
  name: string;
  type: number;
  shapes: number[][];
  position: Vec3;
  boundingBox?: string;
  isWaterlogged?: boolean;
}

interface Cell {
  block: Block | null;
  kind: number;
  /** x0 y0 z0 x1 y1 z1 per box, world coordinates */
  boxes: Float64Array | null;
}

/** Which block's surface counts for the feet: see Terrain.under. */
type Ground = "middle" | "edge" | "body";

const NO_BOXES: Float64Array | null = null;
const HURT = /^(fire|soul_fire|campfire|soul_campfire|magma_block|cactus|sweet_berry_bush|wither_rose|powder_snow)$/;

function kindOf(b: Block | null): number {
  if (!b) return Kind.Unknown;
  const n = b.name;
  let k = 0;
  if (n === "ladder" || n === "scaffolding" || n === "vine" || n.endsWith("_vines") || n.endsWith("_vines_plant")) k |= Kind.Climb;
  if (n === "ladder" || n === "vine") k |= Kind.Rung;
  if (n === "water" || n === "bubble_column" || n === "kelp" || n === "kelp_plant" || n === "seagrass" || n === "tall_seagrass" || b.isWaterlogged) k |= Kind.Water;
  if (n === "lava") k |= Kind.Lava;
  if (n === "cobweb") k |= Kind.Web;
  if (n === "honey_block") k |= Kind.Honey;
  if (n === "soul_sand") k |= Kind.Soul;
  if (n === "slime_block") k |= Kind.Slime;
  if (n === "ice" || n === "packed_ice" || n === "frosted_ice" || n === "blue_ice") k |= Kind.Ice;
  if (HURT.test(n)) k |= Kind.Hurt;
  return k;
}

/** The blocks around a jump, read once, in sections of 16 (up to 256 blocks out to the sides). */
export class Terrain {
  private readonly sections: Array<Array<Cell | undefined> | undefined> = [];
  private readonly x0: number;
  private readonly y0: number;
  private readonly z0: number;
  private readonly probe = new Vec3(0, 0, 0);

  constructor(
    private readonly read: (p: Vec3) => unknown,
    centre: Point
  ) {
    this.x0 = Math.floor(centre.x) - 256;
    this.y0 = Math.floor(centre.y) - 128;
    this.z0 = Math.floor(centre.z) - 256;
  }

  cell(x: number, y: number, z: number): Cell {
    const ix = x - this.x0;
    const iy = y - this.y0;
    const iz = z - this.z0;
    let section: Array<Cell | undefined> | undefined;
    let i = 0;
    if ((ix | iz) >>> 9 === 0 && iy >>> 8 === 0) {
      const n = ((iy >> 4) << 10) | ((iz >> 4) << 5) | (ix >> 4);
      section = this.sections[n] ??= new Array<Cell | undefined>(4096);
      i = ((iy & 15) << 8) | ((iz & 15) << 4) | (ix & 15);
      const known = section[i];
      if (known) return known;
    }
    this.probe.set(x, y, z);
    const block = (this.read(this.probe) as Block | null) ?? null;
    let boxes = NO_BOXES;
    if (block?.shapes?.length) {
      boxes = new Float64Array(block.shapes.length * 6);
      block.shapes.forEach((s, k) => {
        boxes![k * 6] = x + s[0]!;
        boxes![k * 6 + 1] = y + s[1]!;
        boxes![k * 6 + 2] = z + s[2]!;
        boxes![k * 6 + 3] = x + s[3]!;
        boxes![k * 6 + 4] = y + s[4]!;
        boxes![k * 6 + 5] = z + s[5]!;
      });
    }
    const c: Cell = { block, kind: kindOf(block), boxes };
    if (section) section[i] = c;
    return c;
  }

  /** For the physics engine. */
  readonly getBlock = (p: Point): Block | null => this.cell(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)).block;

  /** Would a body with its feet here be clear of every block? */
  bodyFree(x: number, y: number, z: number, pad = 0): boolean {
    const w = HALF + pad;
    const top = y + BODY;
    for (let cy = Math.floor(y) - 1; cy <= Math.floor(top); cy++)
      for (let cz = Math.floor(z - w); cz <= Math.floor(z + w); cz++)
        for (let cx = Math.floor(x - w); cx <= Math.floor(x + w); cx++) {
          const c = this.cell(cx, cy, cz);
          if (c.kind & Kind.Unknown) return false;
          const b = c.boxes;
          if (!b) continue;
          for (let k = 0; k < b.length; k += 6)
            if (b[k]! < x + w && b[k + 3]! > x - w && b[k + 2]! < z + w && b[k + 5]! > z - w && b[k + 1]! < top - 1e-7 && b[k + 4]! > y + 1e-7) return false;
        }
    return true;
  }

  /** Does something carry the feet here? `inset` asks for that much overlap, `step` allows a step up or down. */
  carries(x: number, y: number, z: number, inset = 0, step = 1e-4): boolean {
    const w = HALF - inset;
    for (let cy = Math.floor(y - step - 0.001) - 1; cy <= Math.floor(y + step); cy++)
      for (let cz = Math.floor(z - w); cz <= Math.floor(z + w); cz++)
        for (let cx = Math.floor(x - w); cx <= Math.floor(x + w); cx++) {
          const b = this.cell(cx, cy, cz).boxes;
          if (!b) continue;
          for (let k = 0; k < b.length; k += 6)
            if (Math.abs(b[k + 4]! - y) < step && b[k]! < x + w && b[k + 3]! > x - w && b[k + 2]! < z + w && b[k + 5]! > z - w) return true;
        }
    return false;
  }

  /** Flat tops in a column that feet inside [y, y+1) can stand on. */
  tops(cx: number, y: number, cz: number): Surface[] {
    const out: Surface[] = [];
    for (let cy = y - 1; cy <= y; cy++) {
      const c = this.cell(cx, cy, cz);
      if (!c.boxes || c.kind & (Kind.Hurt | Kind.Unknown)) continue;
      const b = c.boxes;
      for (let k = 0; k < b.length; k += 6) {
        const h = b[k + 4]!;
        if (h < y - 1e-6 || h >= y + 1 - 1e-6) continue;
        const s: Surface = { x0: b[k]!, z0: b[k + 2]!, x1: b[k + 3]!, z1: b[k + 5]!, h, cx, cz };
        if (this.roomOn(s)) out.push(s);
      }
    }
    return out;
  }

  private roomOn(s: Surface): boolean {
    const xm = (s.x0 + s.x1) / 2;
    const zm = (s.z0 + s.z1) / 2;
    if (this.bodyFree(xm, s.h, zm)) return true;
    for (const x of [s.x0 - 0.27, xm, s.x1 + 0.27]) for (const z of [s.z0 - 0.27, zm, s.z1 + 0.27]) if (this.bodyFree(x, s.h, z)) return true;
    return false;
  }

  /** Is this a cell to hang in: a ladder or vines? */
  hangs(x: number, y: number, z: number): boolean {
    return (this.cell(Math.floor(x), Math.floor(y), Math.floor(z)).kind & Kind.Rung) !== 0;
  }

  /** Does the walker climb in this cell? It keeps out of vines without a block behind them, they sway the bot about. */
  climbs(x: number, y: number, z: number): boolean {
    const { block, kind } = this.cell(x, y, z);
    if (!(kind & Kind.Rung)) return false;
    return block!.name !== "vine" || [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => this.cell(x + dx!, y, z + dz!).block?.boundingBox === "block");
  }

  /**
   * The cell whose surface counts for feet here: that under the middle, with "edge" the one of the block the body stands
   * on where there is none, with "body" always that one. `bx,bz` is where the step here began: when no block carries the
   * body any more, the one it left counts.
   */
  under(x: number, y: number, z: number, down: number, by: Ground, bx = x, bz = z): Cell {
    const cy = Math.floor(y - 1e-5);
    /** does the block in this column reach up to the feet, for a body here? */
    const carries = (cx: number, cz: number, ax: number, az: number) => {
      const b = this.cell(cx, cy, cz).boxes;
      if (!b || by === "edge") return Boolean(b);
      const w = HALF - 1e-7;
      for (let k = 0; k < b.length; k += 6) if (Math.abs(b[k + 4]! - y) < 1e-5 && b[k]! < ax + w && b[k + 3]! > ax - w && b[k + 2]! < az + w && b[k + 5]! > az - w) return true;
      return false;
    };
    const mid = this.cell(Math.floor(x), Math.floor(y - down), Math.floor(z));
    if (by === "middle" || (by === "edge" ? mid.boxes : carries(Math.floor(x), Math.floor(z), x, z))) return mid;
    let best = mid;
    let near = Infinity;
    const look = (ax: number, az: number) => {
      for (let cz = Math.floor(az - HALF + 1e-7); cz <= Math.floor(az + HALF - 1e-7); cz++)
        for (let cx = Math.floor(ax - HALF + 1e-7); cx <= Math.floor(ax + HALF - 1e-7); cx++) {
          const d = (cx + 0.5 - x) ** 2 + (cz + 0.5 - z) ** 2;
          if (d >= near || !carries(cx, cz, ax, az)) continue;
          near = d;
          best = this.cell(cx, Math.floor(y - down), cz);
        }
    };
    look(x, z);
    if (near === Infinity && (bx !== x || bz !== z)) look(bx, bz);
    return best;
  }

  /** Is the ground under feet at this height ice? */
  icy(x: number, y: number, z: number): boolean {
    return (this.cell(Math.floor(x), Math.floor(y - 0.001), Math.floor(z)).kind & Kind.Ice) !== 0;
  }

  /** The ladder or the vines around a cell, as far up and down as one can climb on them (at most 24 each way). */
  rungs(cell: Point): Rungs | null {
    const cx = Math.floor(cell.x);
    const cz = Math.floor(cell.z);
    let low = Math.floor(cell.y);
    if (!this.hangs(cx, low, cz)) return null;
    let high = low;
    while (low > cell.y - 24 && this.climbs(cx, low - 1, cz)) low--;
    while (high < cell.y + 24 && this.climbs(cx, high + 1, cz)) high++;
    return { cx, cz, low, high };
  }

  /** Surfaces one can walk between without a jump, starting at a cell (feet position). */
  platform(cell: Point, radius: number, limit = 60): Surface[] {
    const cx0 = Math.floor(cell.x);
    const cz0 = Math.floor(cell.z);
    const out = this.tops(cx0, Math.floor(cell.y), cz0);
    const seen = new Set(out.map((s) => `${s.cx},${s.cz},${s.h.toFixed(3)}`));
    for (let i = 0; i < out.length && out.length < limit; i++) {
      const s = out[i]!;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]] as const) {
        const nx = s.cx + dx;
        const nz = s.cz + dz;
        if (Math.max(Math.abs(nx - cx0), Math.abs(nz - cz0)) > radius) continue;
        for (let y = Math.floor(s.h - 0.6); y <= Math.floor(s.h + 0.6); y++)
          for (const t of this.tops(nx, y, nz)) {
            if (Math.abs(t.h - s.h) > 0.6) continue;
            // a gap between two narrow tops (fence posts side by side) is not a walk
            if (t.x0 > s.x1 + 0.55 || s.x0 > t.x1 + 0.55 || t.z0 > s.z1 + 0.55 || s.z0 > t.z1 + 0.55) continue;
            const key = `${t.cx},${t.cz},${t.h.toFixed(3)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(t);
          }
      }
    }
    return out;
  }
}

/** A flat rectangle to stand on; h is the height of the feet. */
export interface Surface {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  h: number;
  cx: number;
  cz: number;
}

/** A ladder or vines, one block wide: the lowest and the highest cell to hang in. */
export interface Rungs {
  cx: number;
  cz: number;
  low: number;
  high: number;
}

interface EngineState {
  pos: Vec3;
  vel: Vec3;
  onGround: boolean;
  isInWeb: boolean;
  isInWater: boolean;
  isInLava: boolean;
  isCollidedHorizontally: boolean;
  isCollidedVertically: boolean;
  jumpTicks: number;
  jumpQueued: boolean;
  yaw: number;
  control: Record<"forward" | "back" | "left" | "right" | "jump" | "sprint" | "sneak", boolean>;
  jumpBoost: number;
  slowFalling: number;
  levitation: number;
  /** the crouch key in the tick before: the slow walk starts and ends one tick after the key (1.15+) */
  sneakedBefore?: boolean;
}

type StateCtor = new (bot: Bot, control: EngineState["control"]) => EngineState;
let stateCtor: StateCtor | null = null;
function newState(bot: Bot): EngineState {
  if (!stateCtor) {
    // the same prismarine-physics copy mineflayer runs
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    stateCtor = (require(require.resolve("prismarine-physics", { paths: [require.resolve("mineflayer")] })) as { PlayerState: StateCtor }).PlayerState;
  }
  return new stateCtor(bot, { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });
}

/**
 * Soul sand and slime slow a walking player down; the engine here only does that on some
 * versions. Without it the bot would take jumps from them no player can make.
 * Called after a tick, both while planning and while playing the plan back.
 */
export function slowOnSoftGround(
  getBlock: (p: Point) => { name: string } | null,
  s: { pos: Point; vel: Point; onGround: boolean; sneak: boolean },
  vyBefore: number
): void {
  const at = (dy: number) => getBlock({ x: s.pos.x, y: s.pos.y - dy, z: s.pos.z })?.name;
  if (at(0) === "soul_sand" || at(0.500001) === "soul_sand") {
    s.vel.x *= 0.4;
    s.vel.z *= 0.4;
  }
  if (s.onGround && !s.sneak && Math.abs(vyBefore) < 0.1 && at(0.2) === "slime_block") {
    const f = 0.4 + 0.2 * Math.abs(vyBefore);
    s.vel.x *= f;
    s.vel.z *= f;
  }
}

interface Engine {
  simulatePlayer(s: unknown, w: unknown): unknown;
}

/** One tick of the engine with the state as it is, over `wide` blocks in a row below y = 0, or over nothing. */
function tickAlone(bot: Bot, s: EngineState, floor: string | null, top = 1, wide = 1, jump = false, run = false): EngineState {
  const block = (name: string, type: number, shapes: number[][]) => ({ name, type, metadata: 0, shapes, boundingBox: shapes.length ? "block" : "empty", isWaterlogged: false, getProperties: () => ({}) });
  const ground = block(floor ?? "air", floor ? (bot.registry.blocksByName[floor]?.id ?? 0) : 0, [[0, 0, 0, 1, top, 1]]);
  const air = block("air", 0, []);
  s.onGround = floor !== null;
  s.isInWeb = false;
  s.jumpTicks = 0;
  s.jumpQueued = false;
  s.sneakedBefore = false;
  for (const k of Object.keys(s.control) as Array<keyof EngineState["control"]>) s.control[k] = false;
  s.control.jump = jump;
  s.control.forward = s.control.sprint = run;
  (bot as unknown as { physics: Engine }).physics.simulatePlayer(s, {
    getBlock: (p: Point) => {
      const at = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      return { ...(floor && at.x >= 0 && at.x < wide && at.y === -1 && at.z === 0 ? ground : air), position: at };
    }
  });
  return s;
}
export interface EngineRules {
  /** soul sand and slime hold a walking player back without slowOnSoftGround's help */
  slowsOnSoftGround: boolean;
  /** soul sand does so once for each block the feet are in (1.13, 1.14) */
  slowsPerBlock: boolean;
  /** a tiny sideways speed is dropped as a whole, not per axis (1.21.5+) */
  jointStop: boolean;
  /** at an edge the block that carries the body counts, not what is under its middle */
  gripsAtEdge: boolean;
  /** a step that ends past the edge keeps the surface of the block it left (1.20+) */
  keepsGround: boolean;
}
const engineRules = new WeakMap<Engine["simulatePlayer"], EngineRules>();

/**
 * Rules of the step the bot moves with that differ between the physics library and the
 * game's own (gamePhysics.ts). Tried out instead of guessed from the version.
 */
export function rulesOfEngine(bot: Bot): EngineRules {
  const physics = (bot as unknown as { physics: Engine }).physics;
  const known = engineRules.get(physics.simulatePlayer);
  if (known) return known;
  const s = newState(bot);
  /** one tick without a key, over a single block below y = 0 or over nothing */
  const slide = (floor: string | null, top: number, x: number, vx: number, vy: number, vz: number, wide = 1) => {
    s.pos.set(x, top - 1, 0.5);
    s.vel.set(vx, vy, vz);
    return tickAlone(bot, s, floor, top, wide);
  };
  const slowsOnSoftGround = slide("soul_sand", 0.875, 0.5, 0, -0.0784, 0.1).vel.z < 0.03;
  const rules: EngineRules = {
    slowsOnSoftGround,
    slowsPerBlock: slowsOnSoftGround && slide("soul_sand", 0.875, 1, 0, -0.0784, 0.1, 2).vel.z < 0.015,
    jointStop: slide(null, 1, 0.5, 0.0025, 0.1, 0.0025).pos.x > 0.501,
    gripsAtEdge: slide("packed_ice", 1, 1.1, 0, -0.0784, 0.1).vel.z > 0.07,
    keepsGround: slide("packed_ice", 1, 1.35, 0.17836, -0.0784, 0).vel.x > 0.13
  };
  engineRules.set(physics.simulatePlayer, rules);
  return rules;
}

/** Is the bot faster with the sprint key? Not when it is too hungry and the server checks that; the plans here all need it. */
export function canSprint(bot: Bot): boolean {
  const s = newState(bot);
  s.pos.set(0.5, 0, 0.5);
  s.vel.set(0, 0, 0);
  tickAlone(bot, s, null, 1, 1, false, true);
  return Math.hypot(s.pos.x - 0.5, s.pos.z - 0.5) > (SPRINT_AIR + WALK_AIR) / 2;
}

const S_SUM = new Float64Array(64); // distance a push of 1 has covered after n ticks
const W_SUM = new Float64Array(64); // distance n pushes of 1, one per tick, have covered
for (let n = 1; n < 64; n++) {
  S_SUM[n] = S_SUM[n - 1]! + AIR ** (n - 1);
  W_SUM[n] = W_SUM[n - 1]! + S_SUM[n]!;
}

/** Ticks left in which the body still moves sideways above height h; -1 when it is already too low. */
export function ticksAbove(y: number, vy: number, h: number, gravity = GRAVITY): number {
  let n = 0;
  for (; n < 62; n++) {
    if (Math.abs(vy) < TINY) vy = 0;
    const next = y + vy;
    if (next < h - 1e-9 && vy <= 0) return y >= h - 1e-9 ? n : -1;
    y = next;
    vy = (vy - gravity) * DRAG;
  }
  return n;
}

/** Shortest way to the landing round the walls, as a map over the area of the jump. */
class WayField {
  static readonly STEP = 0.125;
  readonly w: number;
  readonly d: number;
  readonly dist: Float32Array;
  private readonly next: Int32Array;
  constructor(
    terrain: Terrain,
    readonly x0: number,
    readonly z0: number,
    x1: number,
    z1: number,
    yLow: number,
    yHigh: number,
    landings: Surface[]
  ) {
    const G = WayField.STEP;
    this.w = Math.round((x1 - x0) / G) + 1;
    this.d = Math.round((z1 - z0) / G) + 1;
    const size = this.w * this.d;
    this.dist = new Float32Array(size).fill(Infinity);
    this.next = new Int32Array(size).fill(-1);
    // feet heights the arc can pass through, as bits: a set bit is blocked
    const levels = 30;
    const unit = Math.max(0.05, (yHigh - yLow) / (levels - 1));
    const all = 2 ** levels - 1;
    const mask = new Int32Array(size);
    const pad = HALF + 0.005;
    for (let cy = Math.floor(yLow) - 1; cy <= Math.floor(yHigh + BODY); cy++)
      for (let cz = Math.floor(z0) - 1; cz <= Math.floor(z1) + 1; cz++)
        for (let cx = Math.floor(x0) - 1; cx <= Math.floor(x1) + 1; cx++) {
          const c = terrain.cell(cx, cy, cz);
          const b = c.kind & (Kind.Lava | Kind.Unknown) ? Float64Array.of(cx, cy, cz, cx + 1, cy + 1, cz + 1) : c.boxes;
          if (!b) continue;
          for (let k = 0; k < b.length; k += 6) {
            let bits = 0;
            for (let l = 0; l < levels; l++) {
              const y = yLow + l * unit;
              if (b[k + 1]! < y + BODY - 1e-4 && b[k + 4]! > y + 1e-4) bits |= 1 << l;
            }
            if (!bits) continue;
            const ix0 = Math.max(0, Math.ceil((b[k]! - pad - x0) / G + 1e-6));
            const ix1 = Math.min(this.w - 1, Math.floor((b[k + 3]! + pad - x0) / G - 1e-6));
            const iz0 = Math.max(0, Math.ceil((b[k + 2]! - pad - z0) / G + 1e-6));
            const iz1 = Math.min(this.d - 1, Math.floor((b[k + 5]! + pad - z0) / G - 1e-6));
            for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) mask[iz * this.w + ix]! |= bits;
          }
        }
    // start from every spot one can stand on over there
    const heap: number[] = [];
    const push = (i: number) => {
      heap.push(i);
      let c = heap.length - 1;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (this.dist[heap[p]!]! <= this.dist[heap[c]!]!) break;
        [heap[p], heap[c]] = [heap[c]!, heap[p]!];
        c = p;
      }
    };
    const pop = (): number => {
      const top = heap[0]!;
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let p = 0;
        for (;;) {
          let c = 2 * p + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && this.dist[heap[c + 1]!]! < this.dist[heap[c]!]!) c++;
          if (this.dist[heap[p]!]! <= this.dist[heap[c]!]!) break;
          [heap[p], heap[c]] = [heap[c]!, heap[p]!];
          p = c;
        }
      }
      return top;
    };
    const reach = HALF - 0.04;
    for (const s of landings) {
      const lvl = 1 << Math.min(levels - 1, Math.max(0, Math.round((s.h - yLow) / unit)));
      for (let iz = Math.max(0, Math.ceil((s.z0 - reach - z0) / G)); iz <= Math.min(this.d - 1, Math.floor((s.z1 + reach - z0) / G)); iz++)
        for (let ix = Math.max(0, Math.ceil((s.x0 - reach - x0) / G)); ix <= Math.min(this.w - 1, Math.floor((s.x1 + reach - x0) / G)); ix++) {
          const i = iz * this.w + ix;
          if (mask[i]! & lvl || this.dist[i] === 0) continue;
          this.dist[i] = 0;
          push(i);
        }
    }
    const around: Array<[number, number, number]> = [];
    for (let dz = -2; dz <= 2; dz++)
      for (let dx = -2; dx <= 2; dx++) {
        const l = Math.hypot(dx, dz);
        if (l > 0 && l < 2.3 && l !== 2) around.push([dx, dz, l * G]);
      }
    const done = new Uint8Array(size);
    while (heap.length) {
      const i = pop();
      if (done[i]) continue;
      done[i] = 1;
      const ix = i % this.w;
      const iz = (i - ix) / this.w;
      for (const [dx, dz, l] of around) {
        const jx = ix + dx;
        const jz = iz + dz;
        if (jx < 0 || jz < 0 || jx >= this.w || jz >= this.d) continue;
        const j = jz * this.w + jx;
        if (done[j] || mask[j]! === all) continue;
        // a knight's step must not cut through a corner
        if (Math.abs(dx) + Math.abs(dz) === 3) {
          const mx = ix + Math.trunc(dx / 2);
          const mz = iz + Math.trunc(dz / 2);
          if (mask[mz * this.w + mx]! === all || mask[(jz - Math.trunc(dz / 2)) * this.w + (jx - Math.trunc(dx / 2))]! === all) continue;
        }
        const nd = this.dist[i]! + l;
        if (nd < this.dist[j]! - 1e-6) {
          this.dist[j] = nd;
          this.next[j] = i;
          push(j);
        }
      }
    }
  }

  private index(x: number, z: number): number {
    const ix = Math.round((x - this.x0) / WayField.STEP);
    const iz = Math.round((z - this.z0) / WayField.STEP);
    if (ix < 0 || iz < 0 || ix >= this.w || iz >= this.d) return -1;
    return iz * this.w + ix;
  }

  at(x: number, z: number): number {
    const i = this.index(x, z);
    if (i < 0) return Infinity;
    const d = this.dist[i]!;
    if (d < Infinity) return d;
    // a spot right at a wall falls on a blocked grid point: ask its neighbours
    let best = Infinity;
    for (const j of [i - 1, i + 1, i - this.w, i + this.w]) if (j >= 0 && j < this.dist.length && this.dist[j]! < best) best = this.dist[j]!;
    return best + WayField.STEP;
  }

  /** Which way to go from here: towards the point about `ahead` blocks further along the way. */
  heading(x: number, z: number, ahead: number): { x: number; z: number } | null {
    let i = this.index(x, z);
    if (i < 0) return null;
    if (this.dist[i] === Infinity) {
      let best = -1;
      for (const j of [i - 1, i + 1, i - this.w, i + this.w]) if (j >= 0 && j < this.dist.length && (best < 0 || this.dist[j]! < this.dist[best]!)) best = j;
      if (best < 0 || this.dist[best] === Infinity) return null;
      i = best;
    }
    const from = this.dist[i]!;
    let j = i;
    while (this.next[j]! >= 0 && from - this.dist[j]! < ahead) j = this.next[j]!;
    if (j === i) return null;
    const hx = this.x0 + (j % this.w) * WayField.STEP - x;
    const hz = this.z0 + Math.floor(j / this.w) * WayField.STEP - z;
    const l = Math.hypot(hx, hz);
    return l < 1e-6 ? null : { x: hx / l, z: hz / l };
  }
}

/** One way to reach the lip: where it starts, how it runs, where it arrives. */
interface RunUp {
  start: Point;
  yaw: number;
  stride: Stride;
  /** spot the run is aimed at, still carried by the ground */
  lip: { x: number; z: number };
  score: number;
  /** it starts hanging on a ladder: climb away from it instead of running */
  hanging?: boolean;
  /** it starts in the middle of a run or a jump, with this speed */
  moving?: Moving;
}

/** What a bot does right now. */
export interface Moving {
  pos: Point;
  vel: Point;
  yaw: number;
  onGround: boolean;
}

/** What a jump is aimed at. */
interface Aim {
  land: Surface[];
  /** height the feet have to reach the landing at; the lowest one still good for a ladder */
  h: number;
  box: Box;
  way: WayField;
  /** a ladder or vines to catch instead of ground to stand on */
  rungs: Rungs | null;
}

/** A straight approach on level ground: sprint, then maybe jump on the spot again and again to carry more speed. */
interface Stride {
  ticks: number;
  hops: number;
  /** distance from standing still to the end of the approach */
  dist: number;
  /** length of its last tick */
  last: number;
  /** speed carried into the next tick */
  speed: number;
  /** the first step goes this many degrees to the side, to fit a run-up between two whole ticks of running */
  lead?: number;
  /** how far that shifts the end to the side */
  side?: number;
}

/**
 * The widest gap between two edges, by how much higher (+) or lower (-) the landing is at least:
 * worked out in the game's physics with an endless run of hops, the best phase at both edges and
 * the strongest keys (W+A turned 45 degrees between the jumps), rounded up.
 */
const WIDEST: ReadonlyArray<readonly [number, number]> = [
  [1, 3.96],
  [0.5, 4.29],
  [0, 4.93],
  [-0.5, 5.25],
  [-1, 5.56],
  [-2, 5.88],
  [-3, 6.5],
  [-4, 6.8]
];
const STILL: Stride = { ticks: 0, hops: 0, dist: 0, last: 0, speed: 0 };
const NODE = 9; // x y z vx vy vz yaw flags parent
const FLAG_WALK = 1; // touched a wall: a player stops sprinting
const FLAG_IDLE = 2; // no key
const FLAG_BACK = 4; // back key
const FLAG_STEP = 8; // a step on the ground
const FLAG_JUMP = 16; // the tick that leaves the ground
/** Keep this much air to a wall in flight. */
const WALL_GAP = 0.012;

export interface SolveOptions {
  /** how far back to look for a run-up, in blocks */
  runUp?: number;
  /** search harder: more take-off spots and a wider search in the air */
  effort?: number;
  /** start exactly here instead of choosing a spot */
  from?: Point;
  /** the bot is here now: prefer a start close by */
  near?: Point;
  /** heading the bot has now (its mouse steps are counted from there) */
  yaw?: number;
  /** the bot hangs on a ladder or vines in the `from` cell */
  hanging?: boolean;
  /** catch the ladder or vines in the `to` cell */
  grab?: boolean;
}

/**
 * Steps of flight one search may look at. The hardest jump known to work took 330 thousand; where there is
 * none, a search in natural country went on for two minutes.
 */
const MOST_WORK = 3_000_000;

/** Runs work in slices to its end in one go. */
function atOnce<T>(work: Generator<void, T, void>): T {
  for (;;) {
    const r = work.next();
    if (r.done) return r.value;
  }
}

/**
 * Plans one jump from the platform around `from` to the platform around `to`
 * (feet cells). Yields now and then so the caller can let other work run.
 */
export class JumpSolver {
  readonly terrain: Terrain;
  private readonly st: EngineState;
  private readonly physics: Engine;
  private readonly softGround: boolean;
  private readonly gripsAtEdge: boolean;
  private readonly keepsGround: boolean;
  private readonly stands: Ground;
  private readonly jointStop: boolean;
  private readonly slowsPerBlock: boolean;
  private readonly strideCache = new Map<string, Stride[]>();
  private readonly gravity: number;
  private readonly jumpSpeed: number;
  /** counts physics ticks, for tests and tuning */
  work = 0;
  /** The search ended because it took too long: finding nothing does not say then that there is nothing. */
  get gaveUp(): boolean {
    return this.work > MOST_WORK;
  }

  constructor(
    private readonly bot: Bot,
    centre: Point,
    terrain?: Terrain
  ) {
    this.terrain = terrain ?? new Terrain((p) => bot.blockAt(p as never, false), centre);
    this.st = newState(bot);
    this.physics = (bot as unknown as { physics: Engine }).physics;
    const rules = rulesOfEngine(bot);
    this.softGround = !rules.slowsOnSoftGround;
    this.jointStop = rules.jointStop;
    this.gripsAtEdge = rules.gripsAtEdge;
    this.keepsGround = rules.keepsGround;
    this.stands = rules.keepsGround ? "body" : rules.gripsAtEdge ? "edge" : "middle";
    this.slowsPerBlock = rules.slowsPerBlock;
    // how high the bot jumps and how fast it falls again: effects and the server's own settings are in it
    this.st.pos.set(0.5, 0, 0.5);
    this.st.vel.set(0, REST, 0);
    const up = tickAlone(bot, this.st, "stone", 1, 1, true);
    this.jumpSpeed = up.pos.y;
    this.gravity = up.pos.y - up.vel.y / DRAG;
  }

  /** One tick of the real engine on the shared state. */
  private tick(): void {
    const s = this.st;
    const vy = s.vel.y;
    this.physics.simulatePlayer(s, this.terrain);
    if (this.softGround) slowOnSoftGround(this.terrain.getBlock, { pos: s.pos, vel: s.vel, onGround: s.onGround, sneak: s.control.sneak }, vy);
    this.work += 10;
  }

  /** Is this so slow that the next tick starts from standing still? */
  private halts(vx: number, vz: number): boolean {
    return this.jointStop ? vx * vx + vz * vz < TINY * TINY : Math.abs(vx) < TINY && Math.abs(vz) < TINY;
  }

  /** Standing still. On slime that is the tick in which the feet touch it: only then a jump works. */
  private rest(p: Point, hanging = false, slime = !hanging && (this.terrain.under(p.x, p.y, p.z, 0.2, this.stands).kind & Kind.Slime) !== 0): void {
    const s = this.st;
    s.pos.set(p.x, p.y, p.z);
    s.vel.set(0, slime ? SLIME_REST : REST, 0);
    s.onGround = !hanging;
    s.isInWeb = false;
    s.jumpTicks = 0;
    s.jumpQueued = false;
    s.sneakedBefore = hanging; // that is how it holds on to the ladder
    this.keys(null);
  }

  /** The state a run starts from. */
  private begin(run: RunUp, at: Point): void {
    this.rest(at, run.hanging);
    if (!run.moving) return;
    const s = this.st;
    s.vel.set(run.moving.vel.x, run.moving.vel.y, run.moving.vel.z);
    s.onGround = run.moving.onGround;
  }

  private keys(k: JumpInput | null): void {
    const c = this.st.control;
    c.forward = k?.forward ?? false;
    c.back = k?.back ?? false;
    c.sprint = k?.sprint ?? false;
    c.jump = k?.jump ?? false;
    c.sneak = k?.sneak ?? false;
    if (k) this.st.yaw = k.yaw;
  }

  /** Straight approaches on this kind of floor under this much headroom, flown in the engine on an endless flat one. */
  private strides(kind: number, block: Block, headroom: number): Stride[] {
    const soft = kind & (Kind.Soul | Kind.Slime | Kind.Ice);
    const low = headroom < BODY + jumpHeight(this.jumpSpeed, this.gravity);
    const key = `${soft ? block.type : -1}:${low ? headroom.toFixed(3) : "-"}`;
    const known = this.strideCache.get(key);
    if (known) return known;
    const top = soft ? Math.max(...block.shapes.map((s) => s[4]!)) : 1;
    const stand = top - 1;
    const over = Math.floor(stand + headroom + 1e-9);
    const make = (name: string, type: number, shapes: number[][]) => ({ ...block, name, type, shapes, isWaterlogged: false, position: new Vec3(0, 0, 0) });
    const floor = make(soft ? block.name : "stone", soft ? block.type : 1, [[0, 0, 0, 1, top, 1]]);
    const roof = make("stone", 1, [[0, stand + headroom - over, 0, 1, 1, 1]]);
    const air = make("air", 0, []);
    const flat = {
      getBlock: (p: Point) => {
        const y = Math.floor(p.y);
        const b = { ...(y < 0 ? floor : low && y === over ? roof : air) };
        b.position = new Vec3(Math.floor(p.x), y, Math.floor(p.z));
        return b;
      }
    };
    const s = this.st;
    let last = 0;
    const ahead: JumpInput = { yaw: Math.PI, forward: true, back: false, sprint: true, jump: false, sneak: false };
    const step = (jump: boolean) => {
      const vy = s.vel.y;
      last = s.pos.z;
      s.control.jump = jump;
      this.physics.simulatePlayer(s, flat);
      if (this.softGround) slowOnSoftGround(flat.getBlock as never, { pos: s.pos, vel: s.vel, onGround: s.onGround, sneak: false }, vy);
      last = s.pos.z - last;
    };
    const out: Stride[] = [];
    const begin = (n: number, lead = 0) => {
      this.rest({ x: 0.5, y: stand, z: 0 }, false, (soft & Kind.Slime) !== 0);
      last = 0;
      for (let i = 0; i < n; i++) {
        this.keys(i ? ahead : { ...ahead, yaw: Math.PI + (lead * Math.PI) / 180 });
        step(false);
      }
      this.keys(ahead);
    };
    for (const n of soft & Kind.Ice ? [0, 2, 5, 9, 14, 20, 28] : [0, 1, 2, 3, 4, 6, 9]) {
      begin(n);
      if (n === 0 || s.onGround) out.push({ ticks: n, hops: 0, dist: s.pos.z, last, speed: s.vel.z });
    }
    for (const n of [0, 2, 5]) {
      begin(n);
      for (let k = 1; k <= (low ? 6 : 2); k++) {
        if (!s.onGround) break;
        step(true);
        let t = 0;
        while (!s.onGround && t++ < 30) step(false);
        if (t < 1) break;
        out.push({ ticks: n, hops: k, dist: s.pos.z, last, speed: s.vel.z });
      }
    }
    for (const lead of [60, 75])
      for (const sign of [1, -1]) {
        begin(1, lead * sign);
        if (!s.onGround) continue;
        step(true);
        for (let t = 0; !s.onGround && t < 30; t++) step(false);
        out.push({ ticks: 1, hops: 1, dist: s.pos.z, last, speed: s.vel.z, lead: lead * sign, side: s.pos.x - 0.5 });
      }
    this.strideCache.set(key, out);
    return out;
  }

  // ---------------------------------------------------------------- jumps already under way

  /**
   * Where the bot comes down when it goes on towards a spot like this, null when it falls far
   * below. `letGo`: without a key as soon as it passes the spot (in the air: from now on), else on towards `next`.
   */
  comesDown(from: Moving, to: Point, keys: { jump: boolean; sprint: boolean }, letGo: boolean, next: Point = to): Point | null {
    const s = this.st;
    this.begin({ start: from.pos, yaw: from.yaw, stride: STILL, lip: from.pos, score: 0, moving: from }, from.pos);
    let yaw = from.yaw;
    let passed = letGo && !from.onGround;
    for (let t = 0; t < 60; t++) {
      const { x, y, z } = s.pos;
      passed ||= Math.abs(to.x - x) <= 0.35 && Math.abs(to.z - z) <= 0.35 && Math.abs(to.y - y) < 1;
      const at = passed ? next : to;
      yaw = snapYaw(yaw, Math.atan2(x - at.x, z - at.z));
      const go = !(passed && letGo);
      this.keys({ yaw, forward: go, back: false, sprint: go && keys.sprint, jump: keys.jump && t === 0, sneak: false });
      this.tick();
      if (s.onGround) return { x: s.pos.x, y: s.pos.y, z: s.pos.z };
      if (s.pos.y < to.y - 3) return null;
    }
    return null;
  }

  /**
   * True when no player makes this jump: the platforms are farther apart than the longest sprint
   * jump there is, whatever the run-up. Never claimed on ice or with a speed or jump effect.
   */
  outOfReach(from: Point, to: Point): boolean {
    const land = this.landing(to);
    const near = this.terrain.platform(from, 4).filter((s) => Math.abs(s.h - from.y) < 1.1);
    if (!land.length || !near.length) return false;
    if (this.jumpSpeed > JUMP_SPEED + 1e-6 || this.gravity < GRAVITY - 1e-6 || this.st.slowFalling > 0 || this.st.levitation > 0) return false;
    if (this.groundPush(0.6 * 0.91) > 0.128 || near.some((s) => this.floorKind(s) & Kind.Ice)) return false;
    for (const a of near)
      for (const b of land) {
        const gap = Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.z0 - b.z1, b.z0 - a.z1));
        if (gap <= (WIDEST.find(([dy]) => b.h - a.h >= dy - 1e-6)?.[1] ?? Infinity)) return false;
      }
    return true;
  }

  /** A jump out of the run the bot is in, or the rest of a flight, that lands on the platform around `to`. Not in slices. */
  solveMoving(from: Moving, to: Point, effort = 1): JumpPlan | null {
    const land = this.landing(to);
    if (!land.length) return null;
    const { x, y, z } = from.pos;
    const h = land[0]!.h;
    const peak = y + jumpHeight(from.onGround ? this.jumpSpeed : Math.max(0, from.vel.y), this.gravity);
    if (h > peak - 1e-6) return null;
    const way = new WayField(
      this.terrain,
      Math.min(x, ...land.map((s) => s.x0)) - 2.5,
      Math.min(z, ...land.map((s) => s.z0)) - 2.5,
      Math.max(x, ...land.map((s) => s.x1)) + 2.5,
      Math.max(z, ...land.map((s) => s.z1)) + 2.5,
      Math.min(h, y),
      peak,
      land
    );
    const aim: Aim = { land, h, box: landBounds(land), way, rungs: null };
    const run: RunUp = { start: { x, y, z }, yaw: from.yaw, stride: STILL, lip: { x, z }, score: 0, moving: from };
    for (const strict of [true, false]) {
      this.begin(run, run.start);
      this.st.yaw = from.yaw;
      const plan = this.bestOf(atOnce(this.flight(aim, strict, effort, !from.onGround)), run, from.yaw, [], from.yaw, aim, strict);
      if (plan) return plan;
    }
    return null;
  }

  // ---------------------------------------------------------------- used while a plan is played

  /** What the last plan was made for, so it can be fitted to the real start spot. */
  private target: { aim: Aim; strict: boolean; run: RunUp } | null = null;

  /**
   * The plan from where the bot really stands, a few hundredths off: the same run-up, and
   * the same keys in the air when they still land, else the flight is searched again.
   */
  refit(plan: JumpPlan, at: Point, yaw: number): JumpPlan | null {
    const t = this.target;
    if (!t) return null;
    const same = this.confirm(at, yaw, plan.inputs.slice(0, plan.landTick + 1), t);
    if (same && same.margin > plan.margin - 0.01) return same;
    let best = same;
    for (const effort of [1.5, 4]) {
      const again = this.tryRun({ ...t.run, start: { ...at } }, yaw, t.aim, t.strict, effort);
      if (again && (!best || again.margin > best.margin)) best = again;
      if (best) return best;
    }
    return null;
  }

  /** From how many of four spots 4 mm around the start does the jump still work? */
  private *holdsAround(plan: JumpPlan, yaw: number, t: NonNullable<JumpSolver["target"]>, effort: number): Generator<void, number, void> {
    let held = 0;
    for (const [dx, dz] of [[0.004, 0], [-0.004, 0], [0, 0.004], [0, -0.004]] as const) {
      const at = { x: plan.start.x + dx, y: plan.start.y, z: plan.start.z + dz };
      if (t.run.hanging ? !this.terrain.hangs(at.x, at.y, at.z) || !this.terrain.bodyFree(at.x, at.y, at.z) : !this.terrain.carries(at.x, at.y, at.z, 0.004)) {
        if (t.run.hanging) held++; // pressed against the ladder there is no such spot
        continue;
      }
      if (this.confirm(at, yaw, plan.inputs.slice(0, plan.landTick + 1), t) || (yield* this.tryRunInSlices({ ...t.run, start: at }, yaw, t.aim, t.strict, effort))) held++;
    }
    return held;
  }

  /** Where the bot would come to rest from this state: `first` for one tick, then no key but maybe crouching. `crouched`: it does already. */
  private coast(from: { pos: Point; vel: Point }, first: JumpInput | null, sneak: boolean, crouched = false): Point | null {
    const s = this.st;
    s.pos.set(from.pos.x, from.pos.y, from.pos.z);
    s.vel.set(from.vel.x, from.vel.y, from.vel.z);
    s.onGround = true;
    s.isInWeb = false;
    s.jumpTicks = 0;
    s.jumpQueued = false;
    s.sneakedBefore = crouched;
    const idle: JumpInput = { yaw: first?.yaw ?? s.yaw, forward: false, back: false, sprint: false, jump: false, sneak };
    for (let t = 0; t < 70; t++) {
      this.keys(t === 0 && first ? first : idle);
      this.tick();
      if (s.pos.y < from.pos.y - 0.7) return null;
      if (this.halts(s.vel.x, s.vel.z)) break;
    }
    if (!s.onGround && !this.bouncing()) return null;
    return { x: s.pos.x, y: s.pos.y, z: s.pos.z };
  }

  /** Would the bot slide off what it stands on if nobody touched the keys? */
  slidesOff(from: { pos: Point; vel: Point }): boolean {
    const p = this.coast(from, null, false);
    // (the last bit of its speed may be what takes it over the edge)
    return p === null || (this.st.onGround && !this.terrain.carries(p.x, p.y, p.z));
  }

  /**
   * Key press that brings the bot nearer to a spot on its platform, or null once nothing
   * gets it closer. Every option is tried out first, so it never walks off an edge.
   * `crouched`: it crouches already and stays so. `upright`: it must not crouch.
   */
  approach(from: { pos: Point; vel: Point; yaw: number }, to: Point, close = 0.004, crouched = false, upright = false): JumpInput | null {
    const off = (p: Point | null) => (p ? Math.hypot(p.x - to.x, p.z - to.z) : Infinity);
    const still = this.coast(from, null, !upright);
    const now = off(still);
    if (!still) return null;
    if (now < close) return null;
    const dir = Math.atan2(to.x - still.x, to.z - still.z);
    let best: { k: JumpInput; d: number } | null = null;
    const consider = (a: number, sneak: boolean) => {
      const k: JumpInput = { yaw: snapYaw(from.yaw, Math.atan2(-Math.sin(a), -Math.cos(a))), forward: true, back: false, sprint: false, jump: false, sneak };
      const r = this.coast(from, k, !upright, crouched);
      return { k, r, d: off(r) };
    };
    // far away: just walk, crouching near the end
    if (now > 0.3) {
      for (const a of [0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5]) {
        for (const sneak of upright ? [false] : now > 0.9 && !crouched ? [false, true] : [true]) {
          const c = consider(dir + a, sneak);
          if (c.r && c.d < (best?.d ?? now) - 0.005) best = c;
        }
        if (best && Math.abs(a) >= 0.5) break;
      }
      return best?.k ?? null;
    }
    // close: one tap straight at it, or two taps that add up to exactly the way left
    const one = consider(dir, !upright);
    best = one.r && one.d < now - 0.002 ? one : null;
    const tap = one.r ? Math.hypot(one.r.x - still.x, one.r.z - still.z) : 0.06;
    for (let i = 0; i < 24; i++) {
      const c = consider(dir + (i / 24) * 2 * Math.PI, !upright);
      if (!c.r) continue;
      const d = Math.abs(c.d - tap) + 0.003;
      if (d < Math.min(best?.d ?? Infinity, now - 0.002)) best = { k: c.k, d };
    }
    return best?.k ?? null;
  }

  // ---------------------------------------------------------------- flight

  private nodes = new Float64Array(NODE * 4096);
  private count = 0;
  private readonly hits: number[] = [];

  private node(): number {
    if ((this.count + 1) * NODE > this.nodes.length) {
      const more = new Float64Array(this.nodes.length * 2);
      more.set(this.nodes);
      this.nodes = more;
    }
    return this.count++ * NODE;
  }

  /**
   * One tick for node i into node o: `ax,az` is the push of the keys, `keep` the friction after it.
   * 0 flying, 1 standing on something, 2 ran into a side, 3 needs the engine (ladder, water, web).
   */
  private fly(i: number, o: number, ax: number, az: number, keep: number, jump = false): number {
    const N = this.nodes;
    this.work++;
    let vx = N[i + 3]!;
    let vy = N[i + 4]!;
    let vz = N[i + 5]!;
    if (Math.abs(vy) < TINY) vy = 0;
    if (this.jointStop) {
      if (vx * vx + vz * vz < TINY * TINY) vx = vz = 0;
    } else {
      if (Math.abs(vx) < TINY) vx = 0;
      if (Math.abs(vz) < TINY) vz = 0;
    }
    if (jump) vy = this.jumpSpeed;
    vx += ax;
    vz += az;
    const x = N[i]!;
    const y = N[i + 1]!;
    const z = N[i + 2]!;
    let dx = vx;
    let dy = vy;
    let dz = vz;
    const qx0 = x - HALF + Math.min(0, dx);
    const qx1 = x + HALF + Math.max(0, dx);
    const qy0 = y + Math.min(0, dy);
    const qy1 = y + BODY + Math.max(0, dy);
    const qz0 = z - HALF + Math.min(0, dz);
    const qz1 = z + HALF + Math.max(0, dz);
    const hits = this.hits;
    hits.length = 0;
    let special = 0;
    let near = 0;
    for (let cy = Math.floor(qy0) - 1; cy <= Math.floor(qy1); cy++)
      for (let cz = Math.floor(qz0 - WALL_GAP); cz <= Math.floor(qz1 + WALL_GAP); cz++)
        for (let cx = Math.floor(qx0 - WALL_GAP); cx <= Math.floor(qx1 + WALL_GAP); cx++) {
          const c = this.terrain.cell(cx, cy, cz);
          near |= c.kind;
          if (c.kind && cy >= Math.floor(qy0)) special |= c.kind;
          const b = c.boxes;
          if (!b) continue;
          for (let k = 0; k < b.length; k += 6)
            if (b[k]! < qx1 + WALL_GAP && b[k + 3]! > qx0 - WALL_GAP && b[k + 1]! < qy1 && b[k + 4]! > qy0 && b[k + 2]! < qz1 + WALL_GAP && b[k + 5]! > qz0 - WALL_GAP)
              hits.push(b[k]!, b[k + 1]!, b[k + 2]!, b[k + 3]!, b[k + 4]!, b[k + 5]!);
        }
    if (special & SPECIAL) return 3;
    let result = 0;
    let nvy = vy;
    if (hits.length) {
      const x0 = x - HALF;
      const x1 = x + HALF;
      const z0 = z - HALF;
      const z1 = z + HALF;
      for (let k = 0; k < hits.length; k += 6)
        if (hits[k]! < x1 && hits[k + 3]! > x0 && hits[k + 2]! < z1 && hits[k + 5]! > z0) {
          if (dy > 0 && y + BODY <= hits[k + 1]!) dy = Math.min(hits[k + 1]! - (y + BODY), dy);
          else if (dy < 0 && y >= hits[k + 4]!) dy = Math.max(hits[k + 4]! - y, dy);
        }
      const y0 = y + dy;
      const y1 = y0 + BODY;
      for (let k = 0; k < hits.length; k += 6)
        if (hits[k + 1]! < y1 && hits[k + 4]! > y0 && hits[k + 2]! < z1 && hits[k + 5]! > z0) {
          if (dx > 0 && x1 <= hits[k]!) dx = Math.min(hits[k]! - x1, dx);
          else if (dx < 0 && x0 >= hits[k + 3]!) dx = Math.max(hits[k + 3]! - x0, dx);
        }
      for (let k = 0; k < hits.length; k += 6)
        if (hits[k + 1]! < y1 && hits[k + 4]! > y0 && hits[k]! < x1 + dx && hits[k + 3]! > x0 + dx) {
          if (dz > 0 && z1 <= hits[k + 2]!) dz = Math.min(hits[k + 2]! - z1, dz);
          else if (dz < 0 && z0 >= hits[k + 5]!) dz = Math.max(hits[k + 5]! - z0, dz);
        }
      if (dy !== vy) {
        nvy = 0;
        if (vy < 0) result = 1;
      }
      if (dx !== vx || dz !== vz) {
        if (dx !== vx) vx = 0;
        if (dz !== vz) vz = 0;
        result = 2;
      } else {
        // the game may move the other axis first, and a corner shaved by a hair is no plan
        for (let k = 0; k < hits.length; k += 6) {
          if (hits[k + 1]! >= y1 - 1e-7 || hits[k + 4]! <= y0 + 1e-7) continue;
          const nx = x + dx;
          const nz = z + dz;
          if (hits[k]! < x1 && hits[k + 3]! > x0 && hits[k + 2]! < nz + HALF && hits[k + 5]! > nz - HALF) result = 2;
          else if (hits[k]! < nx + HALF + WALL_GAP && hits[k + 3]! > nx - HALF - WALL_GAP && hits[k + 2]! < nz + HALF + WALL_GAP && hits[k + 5]! > nz - HALF - WALL_GAP) result = 2;
        }
      }
    }
    if (near & SOFT) keep *= this.softAt(x + dx, y + dy, z + dz, dy !== vy && vy < 0, x, z);
    N[o] = x + dx;
    N[o + 1] = y + dy;
    N[o + 2] = z + dz;
    N[o + 3] = vx * keep;
    N[o + 4] = (nvy - this.gravity) * DRAG;
    N[o + 5] = vz * keep;
    return result;
  }

  /** The same tick through the engine, for cells the fast copy does not know. */
  private flyEngine(i: number, o: number, k: JumpInput, onGround = false): number {
    const N = this.nodes;
    const s = this.st;
    s.pos.set(N[i]!, N[i + 1]!, N[i + 2]!);
    s.vel.set(N[i + 3]!, N[i + 4]!, N[i + 5]!);
    s.onGround = onGround;
    s.isInWeb = false;
    s.jumpTicks = 0;
    s.jumpQueued = false;
    s.sneakedBefore = false;
    this.keys(k);
    this.tick();
    N[o] = s.pos.x;
    N[o + 1] = s.pos.y;
    N[o + 2] = s.pos.z;
    N[o + 3] = s.vel.x;
    N[o + 4] = s.vel.y;
    N[o + 5] = s.vel.z;
    if (s.isInWater || s.isInLava || s.isInWeb) return 2;
    return s.onGround ? 1 : s.isCollidedHorizontally ? 2 : 0;
  }

  /** Plan a jump; the generator returns the plan or null and yields in between. */
  *solve(from: Point, to: Point, options: SolveOptions = {}): Generator<void, JumpPlan | null, void> {
    const effort = options.effort ?? 1;
    // who catches vines that hang in the air holds on there for good, or lets go and falls
    const rungs = options.grab && this.terrain.climbs(Math.floor(to.x), Math.floor(to.y), Math.floor(to.z)) ? this.terrain.rungs(to) : null;
    if (options.grab && !rungs) return null;
    const land = rungs ? [catchArea(rungs)] : this.landing(to);
    if (!land.length) return null;
    const hang = options.hanging ? (options.from ?? this.hangingAt(from)) : null;
    if (options.hanging && !hang) return null;
    const near = hang ? [] : this.terrain.platform(from, 2).filter((s) => !(this.floorKind(s) & (Kind.Honey | Kind.Climb)));
    if (!near.length && !hang) return null;
    const hTake = hang ? hang.y + CLIMB_OUT : Math.max(...near.map((s) => s.h));
    // a ladder is caught at any height, though not so far down that the fall hurts
    const h = rungs ? Math.max(rungs.low + 0.15, hTake - 9) : land[0]!.h;
    const edges = hang ? [{ x0: hang.x - 1, x1: hang.x + 1, z0: hang.z - 1, z1: hang.z + 1 }] : near;
    const x0 = Math.min(...edges.map((s) => s.x0), ...land.map((s) => s.x0)) - 2.5;
    const x1 = Math.max(...edges.map((s) => s.x1), ...land.map((s) => s.x1)) + 2.5;
    const z0 = Math.min(...edges.map((s) => s.z0), ...land.map((s) => s.z0)) - 2.5;
    const z1 = Math.max(...edges.map((s) => s.z1), ...land.map((s) => s.z1)) + 2.5;
    const peak = hTake + (hang ? 0.2 : jumpHeight(this.jumpSpeed, this.gravity));
    if (h > peak - 1e-6) return null;
    const way = new WayField(this.terrain, x0, z0, x1, z1, Math.min(h, hTake), peak, land);
    yield;
    const aim: Aim = { land, h, box: landBounds(land), way, rungs };
    const runs = hang ? this.climbs(hang, aim) : this.runs(options.near ?? { x: from.x + 0.5, y: from.y, z: from.z + 0.5 }, near, way, h, options.runUp ?? 9, effort, options.yaw ?? 0, options.from);
    yield;
    let best: JumpPlan | null = null;
    let tried = 0;
    let solved = 0;
    const tries = Math.round(70 * effort);
    const yaw0 = options.yaw ?? 0;
    for (const strict of [true, false]) {
      for (const run of runs) {
        if (tried++ >= tries) break;
        if (this.work > MOST_WORK) return best;
        const plan = yield* this.tryRunInSlices(run, yaw0, aim, strict, effort);
        if (plan) {
          solved++;
          // the bot stands a few millimetres off in the end: a plan that only works from one exact spot is a last resort
          const held = yield* this.holdsAround(plan, yaw0, { aim, strict, run }, effort);
          if (held < 4) plan.margin = Math.min(plan.margin, 0.004 + held * 0.002);
          if (!best || plan.margin > best.margin + 0.02) {
            best = plan;
            this.target = { aim, strict, run };
          }
          if (best.margin > 0.12 || solved >= (best.margin > 0.05 ? 6 : 16)) return best;
        }
        yield;
      }
      if (best) return best;
      tried = 0;
    }
    return best;
  }

  /** Where a bot that climbed into this cell hangs: pressed against the ladder, or in the middle of the vines. */
  private hangingAt(cell: Point): Point | null {
    const cx = Math.floor(cell.x) + 0.5;
    const cz = Math.floor(cell.z) + 0.5;
    const y = Math.floor(cell.y) + 0.2;
    if (!this.terrain.hangs(cx, y, cz)) return null;
    const free = [[0, 0], [0.0125, 0], [-0.0125, 0], [0, 0.0125], [0, -0.0125]].map(([x, z]) => ({ x: cx + x!, y, z: cz + z! })).filter((p) => this.terrain.bodyFree(p.x, p.y, p.z));
    return free[0] ?? null;
  }

  /** Ways off a ladder: climb a little and push away from it, straight along the way or up to a right angle off. */
  private climbs(from: Point, aim: Aim): RunUp[] {
    const head = aim.way.heading(from.x, from.z, 0.9) ?? { x: aim.land[0]!.cx + 0.5 - from.x, z: aim.land[0]!.cz + 0.5 - from.z };
    const base = Math.atan2(head.x, head.z);
    return [0, 15, -15, 30, -30, 45, -45, 65, -65, 90, -90].map((off) => {
      const a = base + (off * Math.PI) / 180;
      return { start: { ...from }, yaw: Math.atan2(-Math.sin(a), -Math.cos(a)), stride: STILL, lip: { x: from.x, z: from.z }, score: Math.abs(off) * 0.01, hanging: true };
    });
  }

  /** The tops around the landing cell at its own height. */
  private landing(to: Point): Surface[] {
    const all = this.terrain.platform(to, 2, 25);
    if (!all.length) return [];
    // prefer the top nearest to the asked height
    const main = all.filter((s) => s.cx === Math.floor(to.x) && s.cz === Math.floor(to.z)).sort((a, b) => Math.abs(a.h - to.y) - Math.abs(b.h - to.y))[0];
    if (!main) return [];
    return [main, ...all.filter((s) => s !== main && Math.abs(s.h - main.h) < 1e-4)];
  }

  private floorKind(s: Surface): number {
    return this.floorCell(s).kind;
  }

  private floorCell(s: Surface): Cell {
    const y = Math.floor(s.h - 0.001);
    const c = this.terrain.cell(s.cx, y, s.cz);
    return c.boxes ? c : this.terrain.cell(s.cx, y - 1, s.cz);
  }

  /** Can the bot run in a straight line between two spots on this level? */
  private clearRun(ax: number, az: number, bx: number, bz: number, h: number): boolean {
    const l = Math.hypot(bx - ax, bz - az);
    const steps = Math.max(1, Math.ceil(l / 0.2));
    for (let i = 0; i <= steps; i++) {
      const x = ax + ((bx - ax) * i) / steps;
      const z = az + ((bz - az) * i) / steps;
      if (!this.terrain.carries(x, h, z, 0.005) || !this.terrain.bodyFree(x, h, z, 0.01)) return false;
    }
    return true;
  }

  /** Free height above a spot, up to what a jump can use. */
  private headroom(x: number, y: number, z: number): number {
    const most = BODY + jumpHeight(this.jumpSpeed, this.gravity) + 0.01;
    let room = most;
    for (let cy = Math.floor(y + 1); cy <= Math.floor(y + most); cy++)
      for (let cz = Math.floor(z - HALF); cz <= Math.floor(z + HALF); cz++)
        for (let cx = Math.floor(x - HALF); cx <= Math.floor(x + HALF); cx++) {
          const b = this.terrain.cell(cx, cy, cz).boxes;
          if (!b) continue;
          for (let k = 0; k < b.length; k += 6)
            if (b[k]! < x + HALF && b[k + 3]! > x - HALF && b[k + 2]! < z + HALF && b[k + 5]! > z - HALF && b[k + 1]! >= y + BODY - 1e-6) room = Math.min(room, b[k + 1]! - y);
        }
    return room;
  }

  /**
   * Every sensible way to arrive at the lip, best first. The slow ones come first within
   * each kind, and the kinds take turns, so one bad guess about a ceiling does not eat
   * all the tries. With `at` the run starts exactly there.
   */
  private runs(from: Point, near: Surface[], way: WayField, h: number, maxRun: number, effort: number, yaw0: number, at?: Point): RunUp[] {
    const kinds = new Map<string, RunUp[]>();
    const add = (kind: string, run: RunUp) => {
      const list = kinds.get(kind);
      if (list) list.push(run);
      else kinds.set(kind, [run]);
    };
    /** What is left over (or missing) at the far side after `n` ticks in the air, flying the way that leads round the walls. */
    const spareFrom = (head: { x: number; z: number }, n: number) => (x: number, z: number, vx: number, vz: number, step: boolean): number => {
      let hd = way.heading(x, z, 1.0) ?? head;
      if (step) {
        vx += hd.x * 0.1274;
        vz += hd.z * 0.1274;
        x += vx;
        z += vz;
        vx *= 0.546;
        vz *= 0.546;
        hd = way.heading(x, z, 1.0) ?? hd;
      }
      vx += hd.x * 0.3274;
      vz += hd.z * 0.3274;
      x += vx;
      z += vz;
      const left = way.at(x, z);
      if (left === Infinity) return -9;
      hd = way.heading(x, z, 1.0) ?? hd;
      return (vx * hd.x + vz * hd.z) * 0.546 * S_SUM[n - 1]! + SPRINT_AIR * W_SUM[n - 1]! - left;
    };
    const consider = (px: number, pz: number, s: Surface, dMin: number) => {
      const d = way.at(px, pz);
      if (d === Infinity || d > dMin + 1.7) return;
      const cell = this.floorCell(s);
      if (!cell.block) return;
      const room = this.headroom(px, s.h, pz);
      const n = flightTicks(this.jumpSpeed, this.gravity, h - s.h, room - BODY);
      if (n < 1) return;
      const head = way.heading(px, pz, 1.2) ?? { x: 0, z: 1 };
      const base = Math.atan2(head.x, head.z);
      const degs = new Set<number>();
      for (const off of [0, 12, -12, 25, -25, 45, -45]) degs.add(Math.round((base * 180) / Math.PI + off));
      for (let a = -180; a < 180; a += 45) if (Math.abs(wrap((a * Math.PI) / 180 - base)) < 1.0) degs.add(a);
      const spare = spareFrom(head, n);
      for (const st of this.strides(cell.kind, cell.block, room)) {
        if (st.dist > maxRun || st.lead) continue;
        for (const deg of st.ticks || st.hops ? degs : [Math.round((base * 180) / Math.PI)]) {
          const a = (deg * Math.PI) / 180;
          const ux = Math.sin(a);
          const uz = Math.cos(a);
          // a run is aimed at the last spot that carries; after a hop the feet may end one tick beyond it
          const over = st.hops ? st.last : 0;
          const ex = px + ux * over;
          const ez = pz + uz * over;
          const far = spare(ex, ez, ux * st.speed, uz * st.speed, !st.hops);
          if (far < -0.3) continue;
          const slow = st.hops ? far : spare(ex, ez, ux * st.speed, uz * st.speed, false);
          const start = { x: ex - ux * st.dist, y: s.h, z: ez - uz * st.dist };
          const score = Math.max(0, 0.3 - far) * 12 + Math.max(0, slow - 0.8) * 0.6 + (st.ticks + st.hops * 8) * 0.03 + 0.12 * Math.hypot(start.x - from.x, start.z - from.z);
          add(`${Math.min(3, Math.ceil(st.ticks / 3))}:${st.hops}`, { start, yaw: Math.atan2(-ux, -uz), stride: st, lip: { x: px, z: pz }, score });
        }
      }
    };
    // Round a wall the last step before the jump leads off the side of the platform, to a spot just
    // clear of the wall. Runs that end there exactly, along the edge and outwards.
    const alongEdge = (s: Surface, dMin: number) => {
      const cell = this.floorCell(s);
      if (!cell.block) return;
      const out = HALF + WALL_GAP + 0.006;
      for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const edge = nx ? (nx > 0 ? s.x1 : -s.x0) : nz > 0 ? s.z1 : -s.z0;
        const [q0, q1] = nx ? [s.z0, s.z1] : [s.x0, s.x1];
        for (let q = q0 - HALF - 0.2; q <= q1 + HALF + 0.2; q += 0.07) {
          const x = nx ? nx * (edge + out) : q;
          const z = nx ? q : nz * (edge + out);
          const d = way.at(x, z);
          if (d === Infinity || d > dMin + 0.7 || !this.terrain.bodyFree(x, s.h, z, WALL_GAP)) continue;
          const room = this.headroom(x, s.h, z);
          const n = flightTicks(this.jumpSpeed, this.gravity, h - s.h, room - BODY);
          const head = way.heading(x, z, 1.2);
          if (n < 1 || !head) continue;
          const sign = Math.sign(nx ? head.z : head.x) || 1; // which way along the edge
          const spare = spareFrom(head, n);
          for (const st of this.strides(cell.kind, cell.block, this.headroom(x - nx * 0.1, s.h, z - nz * 0.1))) {
            if (st.dist > maxRun || st.last < 0.03) continue;
            const least = Math.asin(Math.min(0.9, 0.032 / st.last));
            for (const more of [0, 0.09, 0.26]) {
              const a = least + more;
              const along = Math.cos(a) * sign;
              const aside = Math.sin(a);
              const yaw = snapYaw(snapYaw(yaw0, Math.atan2(-(nx * aside + (nx ? 0 : along)), -(nz * aside + (nx ? along : 0))) + ((st.lead ?? 0) * Math.PI) / 180), Math.atan2(-(nx * aside + (nx ? 0 : along)), -(nz * aside + (nx ? along : 0))));
              const ux = -Math.sin(yaw);
              const uz = -Math.cos(yaw);
              const lip = { x: x - ux * st.last, z: z - uz * st.last };
              if (!this.terrain.carries(lip.x, s.h, lip.z, 0.004) || !this.terrain.bodyFree(lip.x, s.h, lip.z, WALL_GAP)) continue;
              const far = spare(x, z, ux * st.speed, uz * st.speed, false);
              if (far < -0.3) continue;
              const side = st.side ?? 0;
              const start = { x: x - ux * st.dist - uz * side, y: s.h, z: z - uz * st.dist + ux * side };
              const score = Math.max(0, 0.3 - far) * 12 + Math.max(0, far - 0.8) * 0.6 + (st.ticks + st.hops * 8) * 0.03 + 0.12 * Math.hypot(start.x - from.x, start.z - from.z);
              add(`edge:${st.hops}`, { start, yaw, stride: st, lip, score });
            }
          }
        }
      }
    };
    if (at) {
      // aim the run at every spot it can reach from here
      const s = near.find((q) => Math.abs(q.h - at.y) < 0.01 && insideBy([q], at.x, at.z) > 0) ?? near[0]!;
      const cell = this.floorCell(s);
      if (!cell.block) return [];
      const head = way.heading(at.x, at.z, 1.2) ?? { x: 0, z: 1 };
      const base = Math.atan2(head.x, head.z);
      for (const st of this.strides(cell.kind, cell.block, this.headroom(at.x, at.y, at.z)))
        for (let off = -60; off <= 60 && !st.lead; off += 5) {
          const a = base + (off * Math.PI) / 180;
          const over = st.hops ? st.last : 0;
          const px = at.x + Math.sin(a) * (st.dist - over);
          const pz = at.z + Math.cos(a) * (st.dist - over);
          if (!this.terrain.carries(px, at.y, pz, 0.004)) continue;
          kinds.set(`${st.ticks}:${st.hops}:${off}`, [{ start: { ...at }, yaw: Math.atan2(-Math.sin(a), -Math.cos(a)), stride: st, lip: { x: px, z: pz }, score: Math.abs(off) * 0.01 }]);
          if (!st.ticks && !st.hops) break; // without a run the heading does not matter
        }
    } else {
      const spots: Array<{ x: number; z: number; s: Surface }> = [];
      const edge = HALF - 0.015;
      let dMin = Infinity;
      const seen = new Set<string>();
      for (const s of near) {
        const gap = effort > 1 ? 0.14 : 0.22;
        const nx = Math.max(1, Math.ceil((s.x1 - s.x0 + 2 * edge) / gap));
        const nz = Math.max(1, Math.ceil((s.z1 - s.z0 + 2 * edge) / gap));
        for (let i = 0; i <= nx; i++)
          for (let j = 0; j <= nz; j++) {
            const x = s.x0 - edge + ((s.x1 - s.x0 + 2 * edge) * i) / nx;
            const z = s.z0 - edge + ((s.z1 - s.z0 + 2 * edge) * j) / nz;
            const d = way.at(x, z);
            const key = `${Math.round(x * 50)},${Math.round(z * 50)}`;
            if (d === Infinity || seen.has(key) || !this.terrain.bodyFree(x, s.h, z, WALL_GAP)) continue;
            seen.add(key);
            dMin = Math.min(dMin, d);
            spots.push({ x, z, s });
          }
      }
      for (const p of spots) consider(p.x, p.z, p.s, dMin);
      if (effort > 1) for (const s of near) alongEdge(s, dMin);
    }
    for (const list of kinds.values()) list.sort((a, b) => a.score - b.score);
    // the floor under each run-up is only checked for the ones worth flying
    const queues = [...kinds.values()].sort((a, b) => (a[0]?.score ?? 0) - (b[0]?.score ?? 0));
    const keep: RunUp[] = [];
    const wanted = Math.round(220 * effort);
    for (let more = true; more && keep.length < wanted; ) {
      more = false;
      for (const q of queues) {
        for (let r = q.shift(); r; r = q.shift()) {
          if (!this.startable(r)) continue;
          keep.push(r);
          more = true;
          break;
        }
      }
    }
    return keep;
  }

  private startable(r: RunUp): boolean {
    const s = r.start;
    const stands = () => this.terrain.carries(s.x, s.y, s.z, 0.012) && this.terrain.bodyFree(s.x, s.y, s.z, WALL_GAP);
    if (!stands()) {
      // the runway may be a step lower or higher where the run starts
      const on = this.terrain.platform({ x: s.x, y: s.y, z: s.z }, 0)[0];
      if (!on || Math.abs(on.h - s.y) > 0.6 || Math.abs(on.h - s.y) < 1e-6) return false;
      s.y = on.h;
      // (and not beyond a hole, on a post nobody gets onto)
      return stands() && this.groundAlong(s.x, s.z, r.lip.x, r.lip.z, s.y);
    }
    if (r.stride.hops > 0) return this.groundAlong(s.x, s.z, r.lip.x, r.lip.z, s.y);
    return r.stride.ticks === 0 || this.clearRun(s.x, s.z, r.lip.x, r.lip.z, s.y);
  }

  /** Ground all the way between two spots, so the bot can walk to the far one: a hop starts on this platform, not on the next one. */
  private groundAlong(ax: number, az: number, bx: number, bz: number, h: number): boolean {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.3));
    for (let i = 0; i <= steps; i++) if (!this.terrain.carries(ax + ((bx - ax) * i) / steps, h, az + ((bz - az) * i) / steps, 0, 0.6)) return false;
    return true;
  }

  /** Run, fly and stop for one run-up. Returns a plan the real engine has confirmed. */
  private tryRun(run: RunUp, yaw0: number, aim: Aim, strict: boolean, effort: number): JumpPlan | null {
    return atOnce(this.tryRunInSlices(run, yaw0, aim, strict, effort));
  }

  /** One hard try takes a fifth of a second, and in that time no bot of the panel moves or strikes: it has to pause inside. */
  private *tryRunInSlices(run: RunUp, yaw0: number, aim: Aim, strict: boolean, effort: number): Generator<void, JumpPlan | null, void> {
    const s = this.st;
    const inputs: JumpInput[] = [];
    let yaw = snapYaw(yaw0, run.yaw + ((run.stride.lead ?? 0) * Math.PI) / 180);
    this.rest(run.start, run.hanging);
    const press = (jump: boolean): boolean => {
      const k: JumpInput = { yaw, forward: true, back: false, sprint: true, jump, sneak: false };
      inputs.push(k);
      this.keys(k);
      this.tick();
      return !s.isCollidedHorizontally && s.pos.y > run.start.y - 0.61;
    };
    if (run.hanging) {
      for (let t = 0; this.terrain.hangs(s.pos.x, s.pos.y, s.pos.z); t++) if (t > 24 || !press(true) || s.onGround) return null;
      return this.bestOf(yield* this.flight(aim, strict, effort, true), run, yaw0, inputs, yaw, aim, strict);
    }
    for (let i = 0; i < run.stride.ticks; i++) {
      if (!press(false) || (!s.onGround && !this.bouncing())) return null;
      yaw = snapYaw(yaw, run.yaw);
    }
    for (let k = 0; k < run.stride.hops; k++) {
      if (!s.onGround || !press(true)) return null;
      for (let t = 0; !s.onGround; t++) if (t > 30 || !press(false)) return null;
    }
    if (!s.onGround || (!this.gripsAtEdge && this.onIceEdge())) return null;
    return this.bestOf(yield* this.flight(aim, strict, effort), run, yaw0, inputs, yaw, aim, strict);
  }

  /** The first good one of these flights that the engine confirms. */
  private bestOf(landings: number[], run: RunUp, yaw0: number, inputs: JumpInput[], yaw: number, aim: Aim, strict: boolean): JumpPlan | null {
    let best: JumpPlan | null = null;
    for (const node of landings.slice(0, 6)) {
      const plan = this.confirm(run.start, yaw0, [...inputs, ...this.inputsTo(node, yaw)], { aim, strict, run });
      if (plan && (!best || plan.margin > best.margin)) best = plan;
      if (best && best.margin > 0.12) break;
    }
    return best;
  }

  /** On slime the feet leave the ground every other tick while walking. */
  private bouncing(): boolean {
    const s = this.st;
    return this.terrain.getBlock({ x: s.pos.x, y: s.pos.y - 0.2, z: s.pos.z })?.name === "slime_block" && Math.abs(s.vel.y) < 0.1;
  }

  /** On ice the last tick beyond the block grips like stone in the physics library but not in the game. */
  private onIceEdge(): boolean {
    const p = this.st.pos;
    if (this.terrain.cell(Math.floor(p.x), Math.floor(p.y - 0.5), Math.floor(p.z)).kind & Kind.Ice) return false;
    for (const dx of [-HALF, HALF]) for (const dz of [-HALF, HALF]) if (this.terrain.cell(Math.floor(p.x + dx), Math.floor(p.y - 0.5), Math.floor(p.z + dz)).kind & Kind.Ice) return true;
    return false;
  }

  private basePush: number | undefined;
  /** Speed one sprint tick adds on ground of this inertia. */
  private groundPush(inertia: number): number {
    // one sprint tick from rest on plain ground, from the engine (speed effects included)
    this.basePush ??= this.strides(0, { name: "stone", type: 1, shapes: [[0, 0, 0, 1, 1, 1]], position: new Vec3(0, 0, 0) }, 9).find((q) => q.ticks === 1 && !q.hops)!.dist;
    const base = this.basePush;
    const plain = 0.6 * 0.91;
    return base * ((plain * plain * plain) / (inertia * inertia * inertia));
  }

  /** How much speed soul sand or honey in or under the feet leaves for the next tick; `bx,bz` is where this one began. */
  private softAt(x: number, y: number, z: number, onGround: boolean, bx: number, bz: number): number {
    if (this.slowsPerBlock) {
      let k = 1;
      const w = HALF - 0.001;
      for (let cz = Math.floor(z - w); cz <= Math.floor(z + w); cz++)
        for (let cx = Math.floor(x - w); cx <= Math.floor(x + w); cx++) if (this.terrain.cell(cx, Math.floor(y + 0.001), cz).kind & Kind.Soul) k *= 0.4;
      return k;
    }
    const own = this.terrain.cell(Math.floor(x), Math.floor(y), Math.floor(z)).kind;
    const left = this.terrain.under(x, y, z, 0.500001, onGround ? this.stands : "middle", this.keepsGround ? bx : x, this.keepsGround ? bz : z);
    return (own | left.kind) & SOFT ? 0.4 : 1;
  }

  /** One tick on the ground from node i, with or without leaving it. -1 when that is no good. */
  private pushOff(i: number, dir: number, jump: boolean): number {
    const o = this.node();
    const N = this.nodes;
    const [x, y, z] = [N[i]!, N[i + 1]!, N[i + 2]!];
    const ux = Math.sin(dir);
    const uz = Math.cos(dir);
    const before = N[i + 8]!;
    let r: number;
    if (this.keepsGround && before < 0 && !this.terrain.carries(x, y, z)) {
      // already past the edge: which block it left only the engine can tell from its speed
      r = this.flyEngine(i, o, { yaw: Math.atan2(-ux, -uz), forward: true, back: false, sprint: true, jump, sneak: false }, true);
    } else {
      const at = this.keepsGround && before >= 0 ? before : i;
      const inertia = slipOf(this.terrain.under(x, y, z, this.gripsAtEdge ? 0.500001 : 1, this.stands, N[at]!, N[at + 2]!).block) * 0.91;
      const push = this.groundPush(inertia) + (jump ? 0.2 : 0);
      r = this.fly(i, o, ux * push, uz * push, inertia, jump);
    }
    if (r !== (jump ? 0 : 1)) {
      this.count--;
      return -1;
    }
    N[o + 6] = Math.atan2(-ux, -uz);
    N[o + 7] = jump ? FLAG_JUMP : FLAG_STEP;
    N[o + 8] = i;
    return o;
  }

  /** Best ways through the air from the shared state (on the ground at the lip). */
  private *flight(aim: Aim, strict: boolean, effort: number, airborne = false): Generator<void, number[], void> {
    const { way, box, h } = aim;
    const s = this.st;
    this.count = 0;
    const root = this.node();
    let N = this.nodes;
    N[root] = s.pos.x;
    N[root + 1] = s.pos.y;
    N[root + 2] = s.pos.z;
    N[root + 3] = s.vel.x;
    N[root + 4] = airborne ? s.vel.y : REST;
    N[root + 5] = s.vel.z;
    N[root + 6] = airborne ? s.yaw : 0;
    N[root + 7] = 0;
    N[root + 8] = -1;
    const width = Math.round(14 * effort);
    const landed: Array<{ n: number; score: number }> = [];
    let level: number[] = [];
    const heading = (i: number) => {
      N = this.nodes;
      const hd = way.heading(N[i]!, N[i + 2]!, 1.2);
      return hd ? Math.atan2(hd.x, hd.z) : Math.atan2(N[i + 3]!, N[i + 5]!);
    };
    const leave = (i: number, offs: number[]) => {
      const b = heading(i);
      for (const off of offs) {
        const o = this.pushOff(i, b + (off * Math.PI) / 180, true);
        if (o >= 0) level.push(o);
      }
    };
    const under = this.terrain.under(s.pos.x, s.pos.y, s.pos.z, 0.2, this.stands).kind;
    if (airborne) level.push(root);
    else leave(root, [0, 8, -8, 16, -16, 26, -26, 38, -38, 55, -55, 75, -75]);
    // One more step first: the feet still count as on the ground for one tick past the edge.
    // On slime they are off the ground every other tick.
    if (!airborne && !(under & Kind.Slime)) {
      const b = heading(root);
      const steps: number[] = [];
      for (const off of [0, 12, -12, 30, -30, 55, -55, 90, -90]) {
        const g = this.pushOff(root, b + (off * Math.PI) / 180, false);
        if (g < 0) continue;
        N = this.nodes;
        if (!this.gripsAtEdge && under & Kind.Ice && !(this.terrain.cell(Math.floor(N[g]!), Math.floor(N[g + 1]! - 0.5), Math.floor(N[g + 2]!)).kind & Kind.Ice)) continue;
        steps.push(g);
      }
      for (const g of steps) leave(g, [0, 12, -12, 28, -28, 50, -50, 75, -75]);
    }
    level = this.select(level, width * 2, way, box, h);
    const maxTicks = 60;
    for (let t = 1; t < maxTicks && level.length; t++) {
      const next: number[] = [];
      for (const i of level) {
        yield;
        N = this.nodes;
        const walk = N[i + 7]! & FLAG_WALK;
        const push = walk ? WALK_AIR : SPRINT_AIR;
        const n = Math.max(0, ticksAbove(N[i + 1]!, N[i + 4]!, h, this.gravity));
        // where it comes down without a key pressed, and the way it should be pushed instead
        const cx = N[i]! + N[i + 3]! * S_SUM[n]!;
        const cz = N[i + 2]! + N[i + 5]! * S_SUM[n]!;
        const d = way.at(N[i]!, N[i + 2]!);
        const hd = d > 0.3 ? way.heading(N[i]!, N[i + 2]!, Math.min(1.2, Math.max(0.5, d))) : null;
        const aimX = clamp(cx, box.ax0, box.ax1) - cx;
        const aimZ = clamp(cz, box.az0, box.az1) - cz;
        const bases: number[] = [];
        if (Math.hypot(aimX, aimZ) > 0.02) bases.push(Math.atan2(aimX, aimZ));
        if (hd) bases.push(Math.atan2(hd.x, hd.z));
        if (!bases.length) bases.push(Math.atan2(N[i + 3]!, N[i + 5]!));
        const tried: number[] = [];
        for (const b of bases)
          for (const off of [0, 25, -25, 60, -60, 100, -100]) {
            const a = b + (off * Math.PI) / 180;
            if (tried.some((q) => Math.abs(wrap(q - a)) < 0.12)) continue;
            tried.push(a);
            this.expand(i, next, landed, Math.sin(a), Math.cos(a), push, walk, strict, aim);
          }
        // hands off the keys, and pulling back
        this.expand(i, next, landed, 0, 0, 0, walk, strict, aim);
        N = this.nodes;
        const y = N[i + 6]!;
        this.expand(i, next, landed, Math.sin(y), Math.cos(y), -WALK_AIR, walk, strict, aim);
      }
      level = this.select(next, width, way, box, h);
    }
    landed.sort((a, b) => a.score - b.score);
    return landed.map((l) => l.n);
  }

  /** push < 0 pulls back along the current heading (ux,uz is then sin/cos of the yaw) */
  private expand(i: number, next: number[], landed: Array<{ n: number; score: number }>, ux: number, uz: number, push: number, walk: number, strict: boolean, aim: Aim): void {
    const { land, box, h } = aim;
    const o = this.node();
    let N = this.nodes;
    const ax = push < 0 ? ux * WALK_AIR : ux * push;
    const az = push < 0 ? uz * WALK_AIR : uz * push;
    let r = this.fly(i, o, ax, az, AIR);
    N = this.nodes;
    const yaw = push > 0 ? Math.atan2(-ux, -uz) : N[i + 6]!;
    if (r === 3) r = this.flyEngine(i, o, { yaw, forward: push > 0, back: push < 0, sprint: push > 0 && !walk, jump: false, sneak: false });
    if (r === 2 && strict) {
      this.count--;
      return;
    }
    N[o + 6] = yaw;
    N[o + 7] = (walk | (r === 2 ? FLAG_WALK : 0)) + (push === 0 ? FLAG_IDLE : push < 0 ? FLAG_BACK : 0);
    N[o + 8] = i;
    if (aim.rungs) {
      if (catches(aim.rungs, N[o]!, N[o + 1]!, N[o + 2]!)) {
        // the higher the better, that much less to climb
        landed.push({ n: o, score: Math.max(0, aim.rungs.high - N[o + 1]!) * 0.1 + this.effortOf(o) });
        return;
      }
      if (r === 1) return;
    }
    if (r === 1 || (r === 2 && N[o + 4]! > -0.0785 && N[o + 4]! < -0.0783 && this.terrain.carries(N[o]!, N[o + 1]!, N[o + 2]!))) {
      if (Math.abs(N[o + 1]! - h) > 0.01) return; // stands somewhere else
      const on = onSurface(land, N[o]!, N[o + 2]!, 0.02);
      if (!on) return;
      const speed = Math.hypot(N[o + 3]!, N[o + 5]!);
      // where the feet come to rest without a key
      const rx = N[o]! + N[o + 3]! / 0.454;
      const rz = N[o + 2]! + N[o + 5]! / 0.454;
      const out = Math.hypot(clamp(rx, box.ax0, box.ax1) - rx, clamp(rz, box.az0, box.az1) - rz);
      const inside = insideBy(land, N[o]!, N[o + 2]!);
      landed.push({ n: o, score: out * 2 + speed * 0.4 + Math.max(0, 0.2 - inside) * 3 + this.effortOf(o) });
      return;
    }
    if (N[o + 1]! < h - 0.05 && N[o + 4]! < 0) {
      this.count--;
      return;
    }
    next.push(o);
  }

  /** Sharp turns and released keys cost a little, so a calm flight wins among equals. */
  private effortOf(o: number): number {
    const N = this.nodes;
    let cost = 0;
    for (let i = o; N[i + 8]! >= 0; i = N[i + 8]!) {
      if (N[i + 7]! & (FLAG_IDLE | FLAG_BACK)) cost += 0.004;
      const p = N[i + 8]!;
      if (N[p + 8]! >= 0) cost += Math.max(0, Math.abs(wrap(N[i + 6]! - N[p + 6]!)) - 0.35) * 0.03;
    }
    return cost;
  }

  /** Keep the flights that can still make it, the best and most different ones. */
  private select(list: number[], width: number, way: WayField, box: Box, h: number): number[] {
    const N = this.nodes;
    const scored: Array<{ n: number; s: number }> = [];
    for (const i of list) {
      const n = ticksAbove(N[i + 1]!, N[i + 4]!, h, this.gravity);
      if (n < 0) continue;
      const cx = N[i]! + N[i + 3]! * S_SUM[n]!;
      const cz = N[i + 2]! + N[i + 5]! * S_SUM[n]!;
      const push = N[i + 7]! & FLAG_WALK ? WALK_AIR : SPRINT_AIR;
      const reach = push * W_SUM[n]!;
      const off = Math.hypot(clamp(cx, box.x0, box.x1) - cx, clamp(cz, box.z0, box.z1) - cz);
      if (off > reach + 0.001) continue; // out of reach even in a straight line
      const d = way.at(N[i]!, N[i + 2]!);
      if (d === Infinity) continue;
      const hd = d > 0.15 ? way.heading(N[i]!, N[i + 2]!, 0.8) : null;
      const along = hd ? N[i + 3]! * hd.x + N[i + 5]! * hd.z : Math.hypot(N[i + 3]!, N[i + 5]!);
      const slack = along * S_SUM[n]! + reach - d;
      const aim = Math.hypot(clamp(cx, box.ax0, box.ax1) - cx, clamp(cz, box.az0, box.az1) - cz);
      scored.push({ n: i, s: Math.max(0, 0.35 - slack) * 4 + Math.max(0, aim - reach * 0.5) + aim * 0.15 });
    }
    scored.sort((a, b) => a.s - b.s);
    const out: number[] = [];
    const cells = new Set<number>();
    for (const c of scored) {
      const i = c.n;
      const key =
        (Math.round(N[i]! * 16) & 1023) * 1048576 * 4 +
        (Math.round(N[i + 2]! * 16) & 1023) * 4096 +
        (Math.round(N[i + 3]! * 24) & 63) * 64 +
        (Math.round(N[i + 5]! * 24) & 63);
      if (cells.has(key)) continue;
      cells.add(key);
      out.push(i);
      if (out.length >= width) break;
    }
    return out;
  }

  /** Keys along the flight that ends in this node. */
  private inputsTo(node: number, yaw: number): JumpInput[] {
    const N = this.nodes;
    const chain: number[] = [];
    for (let i = node; N[i + 8]! >= 0; i = N[i + 8]!) chain.push(i);
    chain.reverse();
    let cur = yaw;
    let walk = false;
    return chain.map((i) => {
      cur = snapYaw(cur, N[i + 6]!);
      const f = N[i + 7]!;
      const push = !(f & (FLAG_IDLE | FLAG_BACK));
      const k: JumpInput = { yaw: cur, forward: push, back: Boolean(f & FLAG_BACK), sprint: push && !walk, jump: Boolean(f & FLAG_JUMP), sneak: false };
      if (f & FLAG_WALK) walk = true;
      return k;
    });
  }

  /** Replay the whole thing in the engine, stop on the landing, and measure how tight it was. */
  private confirm(start: Point, yaw0: number, inputs: JumpInput[], target: { aim: Aim; strict: boolean; run: RunUp }): JumpPlan | null {
    const { land, h, rungs } = target.aim;
    const { strict } = target;
    // on a ladder or already in the air there is no edge to miss
    const airborne = target.run.hanging || target.run.moving?.onGround === false;
    const s = this.st;
    let jumpTick = inputs.length - 1;
    while (jumpTick > 0 && !inputs[jumpTick]!.jump) jumpTick--;
    this.begin(target.run, start);
    const path: Point[] = [];
    let margin = 0.3;
    let yaw = yaw0;
    const all: JumpInput[] = [];
    let landTick = -1;
    for (let t = 0; t < inputs.length + 3; t++) {
      const src = inputs[Math.min(t, inputs.length - 1)]!;
      const k = t < inputs.length ? src : { ...src, jump: false };
      yaw = snapYaw(yaw, k.yaw);
      const key = { ...k, yaw };
      const px = s.pos.x;
      const py = s.pos.y;
      const pz = s.pos.z;
      // the last tick that still touches ground decides: how close to the edge was it?
      if (airborne) {
        // nothing to measure
      } else if (t === jumpTick && jumpTick > 0 && !this.terrain.carries(px, py, pz)) {
        const b = jumpTick > 1 ? path[jumpTick - 2]! : start;
        margin = Math.min(margin, edgeRoom(this.terrain, b.x, b.y, b.z));
      } else if (t === jumpTick) margin = Math.min(margin, edgeRoom(this.terrain, px, py, pz));
      this.keys(key);
      this.tick();
      all.push(key);
      path.push({ x: s.pos.x, y: s.pos.y, z: s.pos.z });
      if (t < jumpTick) continue;
      if (rungs && t > jumpTick && catches(rungs, s.pos.x, s.pos.y, s.pos.z)) {
        landTick = t;
        margin = Math.min(margin, 0.3, s.pos.y - rungs.low);
        break;
      }
      if (s.isCollidedHorizontally && strict) return null;
      if (strict && !s.onGround) {
        const room = this.sideRoom(px, py, pz, s.pos.x, s.pos.y, s.pos.z);
        if (room < 0) return null;
        margin = Math.min(margin, 0.1 + room);
      }
      if (t > jumpTick && s.onGround) {
        landTick = t;
        break;
      }
    }
    if (rungs) {
      if (landTick < 0 || margin < 0.004) return null;
      const hold = this.hold(rungs, yaw);
      if (!hold) return null;
      all.push(...hold.inputs);
      path.push(...hold.path);
      return { start: { ...start }, inputs: all, path, jumpTick, landTick, end: path[path.length - 1]!, margin };
    }
    if (landTick < 0 || Math.abs(s.pos.y - h) > 0.01) return null;
    if (!onSurface(land, s.pos.x, s.pos.z, 0.005)) return null;
    // over the landing before the feet came down to it: how far in?
    const before = path[landTick - 1]!;
    margin = Math.min(margin, insideBy(land, before.x, before.z));
    if (margin < 0.004) return null;
    const stop = this.stop(land, h, yaw);
    if (!stop) return null;
    all.push(...stop.inputs);
    path.push(...stop.path);
    return { start: { ...start }, inputs: all, path, jumpTick, landTick, end: path[path.length - 1]!, margin };
  }

  /** Free room to the sides while moving one tick, whichever axis goes first; negative when it touches. */
  private sideRoom(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
    let room = 0.2;
    // the two corners of the L-shaped ways between the spots
    for (const [x, z] of [[bx, az], [ax, bz], [bx, bz]] as const) {
      if (!this.terrain.bodyFree(x, by, z)) return -1;
      if (!this.terrain.bodyFree(x, by, z, 0.02)) room = Math.min(room, 0);
      else if (!this.terrain.bodyFree(x, by, z, 0.06)) room = Math.min(room, 0.04);
    }
    return room;
  }

  /**
   * Caught a ladder or vines: steer to the middle of the cell, climbing meanwhile so no
   * height is lost, then crouch, which holds the body still.
   */
  private hold(rungs: Rungs, yaw0: number): { inputs: JumpInput[]; path: Point[] } | null {
    const s = this.st;
    const inputs: JumpInput[] = [];
    const path: Point[] = [];
    let yaw = yaw0;
    let quiet = 0;
    for (let t = 0; t < 40; t++) {
      // where it would drift to without a key
      const dx = rungs.cx + 0.5 - (s.pos.x + s.vel.x / (1 - AIR));
      const dz = rungs.cz + 0.5 - (s.pos.z + s.vel.z / (1 - AIR));
      const steer = Math.hypot(dx, dz) > 0.12 && t < 25;
      if (steer) yaw = snapYaw(yaw, Math.atan2(-dx, -dz));
      const k: JumpInput = { yaw, forward: steer, back: false, sprint: false, jump: steer && s.pos.y < rungs.high + 0.4, sneak: !steer };
      inputs.push(k);
      this.keys(k);
      this.tick();
      path.push({ x: s.pos.x, y: s.pos.y, z: s.pos.z });
      if (!catches(rungs, s.pos.x, s.pos.y, s.pos.z)) return null;
      quiet = steer || !this.halts(s.vel.x, s.vel.z) ? 0 : quiet + 1;
      if (quiet >= 2) return { inputs, path };
    }
    return null;
  }

  /** Come to a stop on the landing: crouch, and push against the slide when that alone is not enough. */
  private stop(land: Surface[], h: number, yaw0: number): { inputs: JumpInput[]; path: Point[] } | null {
    const s = this.st;
    const from = { x: s.pos.x, y: s.pos.y, z: s.pos.z, vx: s.vel.x, vy: s.vel.y, vz: s.vel.z };
    const speed = Math.hypot(from.vx, from.vz);
    const back = speed > 0.01 ? Math.atan2(from.vx, from.vz) : yaw0; // facing against the slide
    const ways: Array<(t: number) => JumpInput> = [
      () => ({ yaw: yaw0, forward: false, back: false, sprint: false, jump: false, sneak: true }),
      (t) => ({ yaw: snapYaw(yaw0, back + Math.PI), forward: false, back: t < 2, sprint: false, jump: false, sneak: false }),
      (t) => ({ yaw: snapYaw(yaw0, back + Math.PI), forward: false, back: t < 2, sprint: false, jump: false, sneak: t >= 2 }),
      () => ({ yaw: yaw0, forward: false, back: false, sprint: false, jump: false, sneak: false })
    ];
    // on ice two steps against the slide are not enough, and a crouch lets it slide to the very edge
    if (this.terrain.under(from.x, from.y, from.z, 0.2, this.stands).kind & Kind.Ice)
      ways.push(() => {
        const slides = s.vel.x * from.vx + s.vel.z * from.vz > 0.012 * speed;
        return { yaw: snapYaw(yaw0, back + Math.PI), forward: false, back: slides, sprint: false, jump: false, sneak: !slides };
      });
    let best: { inputs: JumpInput[]; path: Point[]; score: number } | null = null;
    for (const w of ways) {
      s.pos.set(from.x, from.y, from.z);
      s.vel.set(from.vx, from.vy, from.vz);
      s.onGround = true;
      s.isInWeb = false;
      s.sneakedBefore = false;
      const inputs: JumpInput[] = [];
      const path: Point[] = [];
      let ok = false;
      for (let t = 0; t < 40; t++) {
        const k = w(t);
        inputs.push(k);
        this.keys(k);
        this.tick();
        path.push({ x: s.pos.x, y: s.pos.y, z: s.pos.z });
        if (s.pos.y < h - 0.6) break;
        if (this.halts(s.vel.x, s.vel.z) && s.onGround && t > 1) {
          ok = Math.abs(s.pos.y - h) < 0.6 && this.terrain.carries(s.pos.x, s.pos.y, s.pos.z, 0.004);
          break;
        }
      }
      if (!ok) continue;
      const inside = Math.min(0.3, insideBy(land, s.pos.x, s.pos.z));
      const score = inside - inputs.length * 0.002;
      if (!best || score > best.score) best = { inputs, path, score };
      if (inside >= 0.25) break;
    }
    return best;
  }
}

/** Rise while climbing out of a ladder's cell. */
const CLIMB_OUT = 0.65;

/** Is the body on this ladder with its feet here? */
function catches(r: Rungs, x: number, y: number, z: number): boolean {
  return Math.floor(x) === r.cx && Math.floor(z) === r.cz && y >= r.low && y < r.high + 1;
}

/** The middle of a ladder's cell, as a spot to come down on. */
function catchArea(r: Rungs): Surface {
  return { x0: r.cx + 0.31, x1: r.cx + 0.69, z0: r.cz + 0.31, z1: r.cz + 0.69, h: r.low, cx: r.cx, cz: r.cz };
}

interface Box {
  /** where the centre may come down */
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  /** where it should come down */
  ax0: number;
  ax1: number;
  az0: number;
  az1: number;
}

function landBounds(land: Surface[]): Box {
  const x0 = Math.min(...land.map((s) => s.x0));
  const x1 = Math.max(...land.map((s) => s.x1));
  const z0 = Math.min(...land.map((s) => s.z0));
  const z1 = Math.max(...land.map((s) => s.z1));
  const r = HALF - 0.01;
  const inset = (a: number, b: number) => Math.min(0.3, (b - a) / 2);
  const ix = inset(x0, x1);
  const iz = inset(z0, z1);
  return { x0: x0 - r, x1: x1 + r, z0: z0 - r, z1: z1 + r, ax0: x0 + ix, ax1: x1 - ix, az0: z0 + iz, az1: z1 - iz };
}

/** How far the centre is inside the area that carries it (0 at the point of falling). */
function insideBy(land: Surface[], x: number, z: number): number {
  let best = -1;
  for (const s of land) {
    const d = Math.min(x - (s.x0 - HALF), s.x1 + HALF - x, z - (s.z0 - HALF), s.z1 + HALF - z);
    if (d > best) best = d;
  }
  return best;
}

function onSurface(land: Surface[], x: number, z: number, inset: number): boolean {
  return insideBy(land, x, z) > inset;
}

/** Room left at the lip before the feet lose the ground. */
function edgeRoom(t: Terrain, x: number, y: number, z: number): number {
  for (const r of [0.16, 0.08, 0.04, 0.02, 0.01]) if (t.carries(x, y, z, r)) return r + 0.08;
  return 0.02;
}

function slipOf(b: Block | null): number {
  switch (b?.name) {
    case "slime_block":
      return 0.8;
    case "ice":
    case "packed_ice":
    case "frosted_ice":
      return 0.98;
    case "blue_ice":
      return 0.989;
    default:
      return 0.6;
  }
}

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

function wrap(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** The heading bot.look() really ends up with when asked for `want` while facing `cur`. */
export function snapYaw(cur: number, want: number): number {
  const target = cur + wrap(want - cur);
  return cur + Math.round((target - cur) / YAW_STEP) * YAW_STEP;
}

/** Ticks a jump keeps the feet above a level `dy` higher (or lower), bumping the head `clear` above. */
export function flightTicks(speed: number, gravity: number, dy: number, clear: number): number {
  let y = 0;
  let v = speed;
  for (let n = 0; n < 62; n++) {
    if (Math.abs(v) < TINY) v = 0;
    let next = y + v;
    if (next > clear) {
      next = Math.max(0, clear);
      v = 0;
    }
    if (next < dy - 1e-9 && v <= 0) return y >= dy - 1e-9 ? n : -1;
    y = next;
    v = (v - gravity) * DRAG;
  }
  return 62;
}

/** How high a jump lifts the feet. */
export function jumpHeight(speed = JUMP_SPEED, gravity = GRAVITY): number {
  let y = 0;
  let v = speed;
  while (v > TINY) {
    y += v;
    v = (v - gravity) * DRAG;
  }
  return y;
}
