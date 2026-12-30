import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";
import { chestSneak, clickOffsets, lookFits, lookFor, sidePart, type BlockProps, type Look, type Offset, type SidePart } from "./attach";
import { read, takesIn } from "./finish";
import { isLiquid } from "./maneuver";
import { v3 } from "./vec3util";

/**
 * Where to click, within the limits of a player: on a side of a block the eyes are in front of, that nothing
 * hides, at a point within reach. A server that checks clicks refuses everything else.
 */
export type Spot = { x: number; y: number; z: number };
/** The boxes [x0, y0, z0, x1, y1, z1] of the block in a cell, seen from its corner. */
export type ShapesAt = (x: number, y: number, z: number) => ReadonlyArray<readonly number[]>;

/** Players reach 4.5 blocks from the eyes. */
const REACH = 4.45;
/** A look is rounded to the steps of a mouse; at most this far off, in radians. */
const AIM_ERROR = 0.0014;
/** Points to try on a side: the middle first, then around it. */
const SPREAD = [[0.5, 0.5], [0.5, 0.2], [0.5, 0.8], [0.2, 0.5], [0.8, 0.5], [0.2, 0.2], [0.8, 0.8], [0.2, 0.8], [0.8, 0.2]] as const;
const CUBE = [[0, 0, 0, 1, 1, 1]];

type Three = [number, number, number];
const three = (p: Spot): Three => [p.x, p.y, p.z];

/** Nobody looks through where two blocks touch at an edge, also not from the very spot that is exactly in line with it. */
const HAIR = 0.001;

/** The way from `from` along `d` enters the box, made larger by `more`, before its end. */
function hits(box: readonly number[], cell: Three, from: Three, d: Three, more: number): boolean {
  let first = 0;
  let last = 1 - 1e-6;
  for (let i = 0; i < 3; i++) {
    const lo = cell[i]! + box[i]! - more;
    const hi = cell[i]! + Math.min(1, box[i + 3]!) + more; // fences are higher for feet than for eyes
    if (d[i] === 0) {
      if (from[i]! <= lo || from[i]! >= hi) return false;
      continue;
    }
    const a = (lo - from[i]!) / d[i]!;
    const b = (hi - from[i]!) / d[i]!;
    first = Math.max(first, Math.min(a, b));
    last = Math.min(last, Math.max(a, b));
    if (first >= last) return false;
  }
  return first > 0; // with the eyes inside of it one looks out
}

/** Nothing stands between the eyes and the point on the block at `ref`. */
function isClear(shapes: ShapesAt, from: Three, to: Three, ref: Three): boolean {
  const d = from.map((v, i) => to[i]! - v) as Three;
  const cell = from.map(Math.floor) as Three;
  const next = d.map((v, i) => (v === 0 ? Infinity : (cell[i]! + (v > 0 ? 1 : 0) - from[i]!) / v));
  for (let n = 0; n < 24; n++) {
    const more = cell.every((v, i) => v === ref[i]) ? 0 : HAIR;
    for (const box of shapes(cell[0], cell[1], cell[2])) if (hits(box, cell, from, d, more)) return false;
    const i = next.indexOf(Math.min(...next));
    if (next[i]! >= 1) return true;
    cell[i]! += Math.sign(d[i]!);
    next[i]! += Math.abs(1 / d[i]!);
  }
  return true;
}

/** Where on that side of the block at `ref` a player with its eyes at `eye` can click, or null. */
export function pointOnSide(shapes: ShapesAt, eye: Spot, ref: Spot, face: Offset, part: SidePart | null = null): Spot | null {
  const e = three(eye);
  const r = three(ref);
  const a = face.findIndex((v) => v !== 0);
  const [u, v] = [0, 1, 2].filter((i) => i !== a) as [number, number];
  for (const box of shapes(ref.x, ref.y, ref.z)) {
    const side = r[a]! + Math.min(1, face[a]! > 0 ? box[a + 3]! : box[a]!);
    const front = (e[a]! - side) * face[a]!;
    if (front < 0.02) continue;
    const from = (i: number) => Math.max(box[i]!, part?.[i]?.[0] ?? 0);
    const size = (i: number) => Math.min(1, box[i + 3]!, part?.[i]?.[1] ?? 1) - from(i);
    if (Math.min(size(u), size(v)) < 0.05) continue;
    for (const [su, sv] of SPREAD) {
      const p: Three = [0, 0, 0];
      p[a] = side;
      p[u] = r[u]! + from(u) + size(u) * su;
      p[v] = r[v]! + from(v) + size(v) * sv;
      const far = Math.hypot(p[0] - e[0], p[1] - e[1], p[2] - e[2]);
      if (far > REACH) continue;
      // seen from a low angle a small error of the look lands far away
      if ((far * far * AIM_ERROR) / front > Math.min(size(u) * Math.min(su, 1 - su), size(v) * Math.min(sv, 1 - sv))) continue;
      if (isClear(shapes, e, p, r)) return { x: p[0], y: p[1], z: p[2] };
    }
  }
  return null;
}

/** The look from `eye` to a point, in mineflayer radians. */
export function lookTo(eye: Spot, point: Spot): { yaw: number; pitch: number } {
  const [x, y, z] = [point.x - eye.x, point.y - eye.y, point.z - eye.z];
  return { yaw: Math.atan2(-x, -z), pitch: Math.atan2(y, Math.hypot(x, z)) };
}

type Boxes = ReadonlyArray<readonly number[]>;

/** What feet walk through and a click still hits: levers, open gates, flat things on the floor. */
function outline(b: Block): Boxes {
  const { facing, face } = b.getProperties() as { facing?: string; face?: string };
  const alongX = facing === "north" || facing === "south";
  if (b.name.endsWith("_fence_gate")) return alongX ? [[0, 0, 0.375, 1, 1, 0.625]] : [[0.375, 0, 0, 0.625, 1, 1]];
  if (b.name === "lever") {
    if (face === "wall") return [{ north: [0.3, 0.25, 0.63, 0.7, 0.75, 1], south: [0.3, 0.25, 0, 0.7, 0.75, 0.37], west: [0.63, 0.25, 0.3, 1, 0.75, 0.7], east: [0, 0.25, 0.3, 0.37, 0.75, 0.7] }[facing ?? "north"] ?? CUBE[0]!];
    const [x, z] = alongX ? [0.32, 0.25] : [0.25, 0.32];
    return [face === "ceiling" ? [x, 0.63, z, 1 - x, 1, 1 - z] : [x, 0, z, 1 - x, 0.37, 1 - z]];
  }
  return [[0, 0, 0, 1, 0.12, 1]];
}

/** The shapes of the world the bot knows; looked up once per cell, so use it for one moment only. `clicked` = the block there is what the click is for. */
export function shapesOf(bot: Bot, clicked?: Spot): ShapesAt {
  const known = new Map<string, Boxes>();
  if (clicked) {
    const b = bot.blockAt(v3(clicked.x, clicked.y, clicked.z)) as (Block & { shapes?: number[][] }) | null;
    if (b) known.set(`${clicked.x},${clicked.y},${clicked.z}`, b.shapes?.length ? b.shapes : outline(b));
  }
  return (x, y, z) => {
    const key = `${x},${y},${z}`;
    let shapes = known.get(key);
    if (!shapes) {
      const b = bot.blockAt(v3(x, y, z), false) as (Block & { shapes?: number[][] }) | null;
      known.set(key, (shapes = b?.boundingBox === "block" ? (b.shapes ?? CUBE) : []));
    }
    return shapes;
  };
}

/** Blocks that open, switch or take the thing in the hand when clicked, instead of letting the new block stand beside them. */
export const CLICKABLE =
  /(chest|barrel|shulker_box|crafting_table|furnace|smoker|_door|(?:^|_)trapdoor|(?:^|_)fence_gate|_button|lever|(?:^|_)bed|_table|loom|stonecutter|grindstone|anvil|hopper|dispenser|dropper|crafter|beacon|lectern|bell|repeater|comparator|note_?block|jukebox|composter|_sign|cake|flower_pot|^potted_\w+|decorated_pot|chiseled_bookshelf|_shelf|_statue|daylight_detector\w*|dragon_egg|enchanting_table|brewing_stand|respawn_anchor)$/;

/** A neighbour a new block can be clicked against. */
export interface Way {
  ref: Block;
  /** where it is, seen from the new block */
  at: Offset;
  /** the block comes out as wanted there */
  wanted: boolean;
  /** it opens or switches unless the player sneaks */
  sneak: boolean;
  part: SidePart | null;
  look: Look | null;
}

const FACES: Offset[] = [
  [0, -1, 0],
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1]
];

const isAir = (name: string) => /^(cave_|void_)?air$/.test(name);

/** The ways to click the block that stands in the cell, one for each of these sides. */
export function waysOn(bot: Bot, target: Spot, sides: readonly Offset[], look: Look | null = null): Way[] {
  const ref = bot.blockAt(v3(target.x, target.y, target.z));
  if (!ref || isAir(ref.name)) return [];
  return sides.map(([x, y, z]): Way => ({ ref, at: [0 - x, 0 - y, 0 - z], wanted: true, sneak: false, part: null, look }));
}

/** All neighbours the block can be clicked against, the ones that give the wanted result first. */
export function waysTo(bot: Bot, target: Spot, name: string, props?: BlockProps): Way[] {
  const right = clickOffsets(name, props);
  const isRight = (f: Offset) => !right || right.some((o) => o.every((v, i) => v === f[i]));
  const chest = /^(trapped_|(.*_)?copper_)?chest$/.test(name) && props?.type !== undefined;
  const single = ([x, y, z]: Offset) => {
    const b = read(bot.blockAt(v3(target.x + x, target.y + y, target.z + z)));
    return b?.name === name && b.props.type === "single" ? String(b.props.facing) : null;
  };
  const out: Way[] = [];
  for (const at of right ? [...right, ...FACES.filter((f) => !isRight(f))] : FACES) {
    const ref = bot.blockAt(v3(target.x + at[0], target.y + at[1], target.z + at[2]));
    if (!ref || ref.boundingBox === "empty" || isAir(ref.name) || isLiquid(ref.name)) continue;
    // a slab on a slab makes a double one, a candle beside a candle goes in with it
    if (takesIn(name, read(ref)!, [0 - at[0], 0 - at[1], 0 - at[2]])) continue;
    const opens = CLICKABLE.test(ref.name);
    const sneak = chest ? chestSneak(props!, at, opens, single) : opens;
    // joined to the chest it is clicked on, it faces the way that one does
    const look = sneak && chest && at[1] === 0 && single(at) ? null : lookFor(name, props, at);
    out.push({ ref, at, wanted: isRight(at) && sneak !== null, sneak: sneak ?? opens, part: sidePart(name, props, at), look });
  }
  return out;
}

/** A click that can be made from where the eyes are. */
export interface Click {
  way: Way;
  point: Spot;
  yaw: number;
  pitch: number;
  /** The bot has to look past the block so it comes out the right way round. Not every server takes that. */
  kept: boolean;
}

export interface Eyes {
  stand: Spot;
  /** a sneaking player looks from further below */
  sneak: Spot;
}

/** `lift` = how much higher than where the bot is now. */
export function eyesAt(bot: Bot, feet: Spot, lift = 0): Eyes {
  const old = (bot.registry as unknown as { version?: { "<"?(v: string): boolean } } | undefined)?.version?.["<"]?.("1.14");
  const at = (h: number) => ({ x: feet.x, y: feet.y + lift + h, z: feet.z });
  return { stand: at(1.62), sneak: at(old ? 1.54 : 1.27) };
}

/**
 * For a block that takes its direction from the look: "honest" = look at the block, and only where that gives
 * the right direction; "kept" = else look the right way, past the block; "any" = else let it come out turned.
 */
export type LookRule = "honest" | "kept" | "any";

export function clickBy(way: Way, shapes: ShapesAt, eyes: Eyes, look: LookRule = "honest"): Click | null {
  const face = way.at.map((v) => 0 - v) as Offset;
  const ref = way.ref.position as Vec3;
  const point = pointOnSide(shapes, way.sneak ? eyes.sneak : eyes.stand, ref, face, way.part);
  if (!point || (way.sneak && !pointOnSide(shapes, eyes.stand, ref, face, way.part))) return null;
  return aimAt(way, point, eyes, look);
}

function aimAt(way: Way, point: Spot, eyes: Eyes, look: LookRule): Click | null {
  const honest = lookTo(way.sneak ? eyes.sneak : eyes.stand, point);
  if (!way.look || look === "any" || lookFits(way.look, honest.yaw, honest.pitch)) return { way, point, ...honest, kept: false };
  if (look === "honest") return null;
  const yaw = lookFits({ ...way.look, pitch: null }, honest.yaw, 0) ? honest.yaw : way.look.yaw;
  return { way, point, yaw, pitch: way.look.pitch ?? honest.pitch, kept: true };
}

/** A click in the middle of a side the bot does not see. Most servers take it: the last resort. */
export function blindClick(ways: readonly Way[], eyes: Eyes, look: LookRule): Click | null {
  const way = [...ways].sort((a, b) => Number(b.wanted) - Number(a.wanted) || Number(a.sneak) - Number(b.sneak))[0];
  if (!way) return null;
  const ref = way.ref.position as Vec3;
  const middle = (axis: number) => (way.at[axis] ? (1 - way.at[axis]!) / 2 : ((way.part?.[axis]?.[0] ?? 0) + (way.part?.[axis]?.[1] ?? 1)) / 2);
  return aimAt(way, { x: ref.x + middle(0), y: ref.y + middle(1), z: ref.z + middle(2) }, eyes, look);
}

export interface ClickRules {
  look?: LookRule;
  /** also click a side that gives the wrong result, when nothing else is left */
  anySide?: boolean;
  /** leave these out */
  not?: (way: Way) => boolean;
}

/** The best click from there: at the block and without sneaking if possible. */
export function bestClick(ways: readonly Way[], shapes: ShapesAt, eyes: Eyes, rules: ClickRules = {}): Click | null {
  let best: Click | null = null;
  let bestScore = Infinity;
  for (const [i, way] of ways.entries()) {
    if ((!way.wanted && !rules.anySide) || rules.not?.(way)) continue;
    // what a way is worth at best
    const score = (way.wanted ? 0 : 100) + (way.sneak ? 10 : 0) + i;
    if (score >= bestScore) continue;
    const click = clickBy(way, shapes, eyes, rules.look);
    const cost = click ? score + (click.kept ? 30 : 0) : Infinity;
    if (cost < bestScore) {
      best = click;
      bestScore = cost;
    }
  }
  return best;
}
