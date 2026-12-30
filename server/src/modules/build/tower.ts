import type { BotInstance } from "../../core/BotInstance";
import type { TaskToken } from "../../core/TaskQueue";
import { creativeEnsureItem, isCreativeMode } from "./creative";
import { isLiquid, isReplaceableBlock } from "./maneuver";
import type { ScaffoldTracker } from "./scaffold";
import { allowedBag, countScaffoldItems } from "./tools";
import { v3 } from "./vec3util";

/**
 * Reaching blocks high in the air (issue #16): a one-wide tower of temporary blocks next to the
 * target. The pathfinder does not build towers by default, so it walks to and fro below instead.
 */
export type Cell = { x: number; y: number; z: number };

export interface TowerSpot {
  x: number;
  z: number;
  /** cell the feet start in, on the ground */
  groundY: number;
  /** cell the feet end up in */
  footY: number;
}

export interface TowerWorld {
  /** something to stand on */
  solid(x: number, y: number, z: number): boolean;
  /** empty, a temporary block can go in */
  free(x: number, y: number, z: number): boolean;
  /** the bot's body passes: air, flowers, grass, torches */
  passable(x: number, y: number, z: number): boolean;
  /** a way only the pathfinder knows: ladder, vine, water, trapdoor */
  special(x: number, y: number, z: number): boolean;
  /** a door or gate the pathfinder opens on the way, shallow water; `passable` too, but no place to stand */
  door?(x: number, y: number, z: number): boolean;
  /** the finished build has a block here */
  planned(x: number, y: number, z: number): boolean;
  /** ground a tower harms: a path or farmland turns to dirt, a slab has to be taken out for it */
  delicate?(x: number, y: number, z: number): boolean;
  /** how far the bot may fall on its way, 3 when not given */
  maxDrop?: number;
}

const EYE = 1.62;
const REACH = 4.2;
/** to the middle of a target of which the bot may see a nearer corner */
const SIGHT = 5.1;
const SIDE = 4;
const MAX_TOWER = 24;

/** Distance from the eyes of a bot standing in `foot` to the middle of `target`. */
const eyeDistance = (target: Cell, x: number, footY: number, z: number) =>
  Math.hypot(target.x - x, target.y + 0.5 - footY - EYE, target.z - z);

/** Cells a plain walk reaches from `c`; null for a way it does not know (a ladder, water). */
function* walkSteps(world: TowerWorld, c: Cell): Generator<Cell | null> {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const x = c.x + dx;
    const z = c.z + dz;
    if (world.special(x, c.y, z)) {
      yield null;
    } else if (world.passable(x, c.y, z)) {
      if (!world.passable(x, c.y + 1, z)) continue;
      for (let drop = 0; drop <= (world.maxDrop ?? 3); drop++) {
        if (world.solid(x, c.y - drop - 1, z)) {
          yield { x, y: c.y - drop, z };
          break;
        }
        if (!world.passable(x, c.y - drop - 1, z)) break;
      }
    } else if (world.passable(x, c.y + 1, z) && world.passable(x, c.y + 2, z) && world.passable(c.x, c.y + 2, c.z)) {
      yield { x, y: c.y + 1, z };
    }
  }
}

/** Places one step up from the top of a tower. */
export function stepsOnto(world: TowerWorld, top: Cell): Cell[] {
  if (!world.passable(top.x, top.y + 2, top.z)) return [];
  return [[1, 0], [-1, 0], [0, 1], [0, -1]]
    .map(([dx, dz]) => ({ x: top.x + dx!, y: top.y + 1, z: top.z + dz! }))
    .filter((c) => world.solid(c.x, top.y, c.z) && world.passable(c.x, c.y, c.z) && world.passable(c.x, c.y + 1, c.z));
}

export const cellKey = (c: Cell) => `${c.x},${c.y},${c.z}`;

/** The cells a shut in bot can walk to, the nearest first; null when a walk gets `range` blocks away. */
function room(world: TowerWorld, from: Cell, range = 12): Cell[] | null {
  const queue: Cell[] = [from];
  const seen = new Set([cellKey(from)]);
  for (let i = 0; i < queue.length && i < 3000; i++) {
    for (const next of walkSteps(world, queue[i]!)) {
      if (!next || Math.abs(next.x - from.x) >= range || Math.abs(next.z - from.z) >= range) return null;
      if (seen.has(cellKey(next))) continue;
      seen.add(cellKey(next));
      queue.push(next);
    }
  }
  return queue.length < 3000 ? queue : null;
}

/** The bot is shut in: a walk from `from` ends before it gets `range` blocks away. */
export const isShutIn = (world: TowerWorld, from: Cell, range?: number): boolean => room(world, from, range) !== null;

/** Hardly a step to go and a block over the head in each place: only breaking one gets the bot out. `more` = with that block too. */
export function isBoxedIn(world: TowerWorld, from: Cell, more?: Cell): boolean {
  const there = (x: number, y: number, z: number) => Boolean(more) && x === more!.x && y === more!.y && z === more!.z;
  const with1: TowerWorld = more
    ? { ...world, solid: (x, y, z) => there(x, y, z) || world.solid(x, y, z), passable: (x, y, z) => !there(x, y, z) && world.passable(x, y, z), special: (x, y, z) => !there(x, y, z) && world.special(x, y, z) }
    : world;
  const cells = room(with1, from, 5);
  return cells !== null && cells.length < 4 && cells.every((c) => !with1.passable(c.x, c.y + 2, c.z) && !with1.special(c.x, c.y + 2, c.z));
}

/** Those of the blocks that stand around a bot that is shut in, the nearest first. */
export function shutInBy<T extends Cell>(world: TowerWorld, from: Cell, blocks: readonly T[]): T[] {
  const at = new Map(blocks.map((b) => [cellKey(b), b]));
  const found = new Set<T>();
  for (const c of room(world, from) ?? []) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      for (const dy of [1, 0]) {
        const b = at.get(cellKey({ x: c.x + dx, y: c.y + dy, z: c.z + dz }));
        if (b) found.add(b);
      }
    }
  }
  return [...found];
}

/** Farthest a plain walk looks, from where it starts. */
const RANGE = 16;

/** A hatch in the floor, open or shut over a ladder, or a ladder that starts there (not water): a way down a plain walk does not know. */
const wayDownBeside = (world: TowerWorld, c: Cell): boolean =>
  ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).some(([dx, dz]) => world.passable(c.x + dx, c.y, c.z + dz) && world.special(c.x + dx, c.y - 1, c.z + dz) && !world.door?.(c.x + dx, c.y - 1, c.z + dz) && (!world.solid(c.x + dx, c.y - 1, c.z + dz) || world.special(c.x + dx, c.y - 2, c.z + dz)));

/** All cells a plain walk reaches from `from`; null when it is not the whole truth (a ladder, water, too far). */
function reachable(world: TowerWorld, from: Cell, target: Cell): ReadonlySet<string> | null {
  if (Math.abs(target.x - from.x) > RANGE - SIDE || Math.abs(target.z - from.z) > RANGE - SIDE) return null;
  const queue: Cell[] = [from];
  const seen = new Set([cellKey(from)]);
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i]!;
    if (Math.hypot(c.x - target.x, c.z - target.z) <= RANGE && wayDownBeside(world, c)) return null;
    for (const next of walkSteps(world, c)) {
      if (!next) {
        if (Math.hypot(c.x - target.x, c.z - target.z) <= SIDE + 3) return null;
        continue;
      }
      if (Math.abs(next.x - from.x) > RANGE || Math.abs(next.z - from.z) > RANGE || seen.has(cellKey(next))) continue;
      seen.add(cellKey(next));
      queue.push(next);
    }
  }
  return seen;
}

/** Whether the target can be clicked from a cell: null = no, else the extra effort in steps (0 = it just can). */
export type Sees = (feet: Cell) => number | null;
/** Extra effort of a cell that sees the target from its very middle only: the bot rarely stands that exactly. */
export const SHAKY = 10;
/** And of one in a pit: the bot jumps in there, and has to build a way out again. */
const PIT = 16;

/**
 * Where to walk so the target comes within reach (or can be clicked, with `sees`): the nearest cell on foot,
 * "none" when no place around can be walked to, "unknown" when the target is far off or there may be a way up
 * this simple walk does not know (a ladder, water).
 */
export function findStand(world: TowerWorld, target: Cell, from: Cell, avoid?: ReadonlySet<string>, sees?: Sees): Cell | "none" | "unknown" {
  if (Math.abs(target.x - from.x) > RANGE - SIDE || Math.abs(target.z - from.z) > RANGE - SIDE) return "unknown";
  const key = (c: Cell) => `${c.x},${c.y},${c.z}`;
  const queue: Cell[] = [from];
  const seen = new Set([key(from)]);
  const steps = [0];
  /** a jump down lies on the way there, which the bot does not get up again */
  const down = [false];
  let open = false;
  let best: Cell | null = null;
  let bestCost = Infinity;
  for (let i = 0; i < queue.length && steps[i]! < bestCost; i++) {
    const c = queue[i]!;
    const far = eyeDistance(target, c.x, c.y, c.z);
    const inside = !sees && c.x === target.x && c.z === target.z && (c.y === target.y || c.y === target.y - 1);
    if (!inside && far <= (sees ? SIGHT : REACH) && !avoid?.has(cellKey(c)) && !world.door?.(c.x, c.y, c.z)) {
      const effort = sees ? sees(c) : 0;
      // from the edge of its reach the bot gets few of the blocks around
      let cost = effort === null ? Infinity : steps[i]! + effort + (sees ? Math.max(0, far - 3) * 2 : 0);
      if (down[i] && cost < bestCost && isShutIn(world, c, 6)) cost += PIT;
      if (cost < bestCost) {
        best = c;
        bestCost = cost;
      }
    }
    for (const next of walkSteps(world, c)) {
      if (!next) {
        // the pathfinder knows better; one far from the target does not lead up to it
        if (Math.hypot(c.x - target.x, c.z - target.z) <= SIDE + 3) open = true;
        continue;
      }
      if (Math.abs(next.x - from.x) > RANGE || Math.abs(next.z - from.z) > RANGE) continue;
      if (seen.has(key(next))) continue;
      seen.add(key(next));
      queue.push(next);
      steps.push(steps[i]! + 1);
      down.push(down[i]! || c.y - next.y > 1);
    }
  }
  return best ?? (open ? "unknown" : "none");
}

/**
 * The nearest place on foot, at most `far` steps away, that `fits`; null when there is none. A pit does not count:
 * the bot would have to build its way out again.
 */
export function nearestOnFoot(world: TowerWorld, from: Cell, far: number, fits: (feet: Cell) => boolean): Cell | null {
  const queue = [{ at: from, steps: 0, down: false }];
  const seen = new Set([cellKey(from)]);
  for (const { at, steps, down } of queue) {
    if (fits(at) && !(down && isShutIn(world, at, 6))) return at;
    if (steps >= far) continue;
    for (const next of walkSteps(world, at)) {
      if (!next || seen.has(cellKey(next))) continue;
      seen.add(cellKey(next));
      queue.push({ at: next, steps: steps + 1, down: down || at.y - next.y > 1 });
    }
  }
  return null;
}

/** Places around the target that can be stood on, whether or not the bot gets there; the nearest first. */
export function standsAround(world: TowerWorld, target: Cell, from: Cell, avoid: ReadonlySet<string>, sees: Sees): Cell[] {
  const found: Array<Cell & { far: number }> = [];
  for (let x = target.x - SIDE; x <= target.x + SIDE; x++) {
    for (let z = target.z - SIDE; z <= target.z + SIDE; z++) {
      for (let y = target.y + 2; y >= target.y - 5; y--) {
        const c = { x, y, z };
        if (eyeDistance(target, x, y, z) > SIGHT || avoid.has(cellKey(c)) || world.door?.(x, y, z)) continue;
        if (world.solid(x, y - 1, z) && world.passable(x, y, z) && world.passable(x, y + 1, z)) found.push({ ...c, far: Math.hypot(x - from.x, (y - from.y) * 2, z - from.z) });
      }
    }
  }
  found.sort((a, b) => a.far - b.far);
  const sure: Cell[] = [];
  const shaky: Cell[] = [];
  for (const { far: _far, ...c } of found) {
    const effort = sees(c);
    if (effort !== null) (effort < SHAKY ? sure : shaky).push(c);
  }
  return [...sure, ...shaky];
}

/** Columns a tower can go up in, best first: low, close to the bot and out of the build's way. */
export function towerSpots(world: TowerWorld, target: Cell, from: Cell, limit = 3, sees?: Sees): TowerSpot[] {
  const found: Array<TowerSpot & { score: number }> = [];
  const reach = reachable(world, from, target);
  for (let dx = -SIDE; dx <= SIDE; dx++) {
    for (let dz = -SIDE; dz <= SIDE; dz++) {
      if (dx === 0 && dz === 0) continue;
      const x = target.x + dx;
      const z = target.z + dz;
      for (let footY = target.y; footY >= target.y - 5; footY--) {
        if (eyeDistance(target, x, footY, z) > (sees ? SIGHT : REACH)) continue;
        if (!world.free(x, footY, z) || !world.free(x, footY + 1, z)) continue;
        let groundY = footY;
        let clear = true;
        while (!world.solid(x, groundY - 1, z)) {
          groundY--;
          if (footY - groundY > MAX_TOWER || !world.free(x, groundY, z) || world.planned(x, groundY, z)) {
            clear = false;
            break;
          }
        }
        if (!clear || (reach && !reach.has(cellKey({ x, y: groundY, z })))) continue;
        const height = footY - groundY;
        const score =
          height +
          Math.hypot(x - from.x, z - from.z) * 0.5 +
          Math.abs(groundY - from.y) * 3 +
          // from the target's own height the bot can step onto what it builds
          (target.y - footY) * (sees ? 0.8 : 1.5) +
          (world.planned(x, footY, z) || world.planned(x, footY + 1, z) ? 15 : 0) +
          (height > 0 && world.delicate?.(x, groundY - 1, z) ? 8 : 0);
        found.push({ x, z, groundY, footY, score });
      }
    }
  }
  found.sort((a, b) => a.score - b.score);
  const spots: TowerSpot[] = [];
  const shaky: TowerSpot[] = [];
  const inColumn = (list: readonly TowerSpot[], spot: TowerSpot) => list.some((s) => s.x === spot.x && s.z === spot.z);
  for (const { score: _score, ...spot } of found) {
    if (spots.length >= limit) break;
    if (inColumn(spots, spot)) continue;
    const effort = sees ? sees({ x: spot.x, y: spot.footY, z: spot.z }) : 0;
    if (effort !== null && effort < SHAKY) spots.push(spot);
    else if (effort !== null && !inColumn(shaky, spot)) shaky.push(spot);
  }
  return [...spots, ...shaky.filter((s) => !inColumn(spots, s))].slice(0, limit);
}

/** How high the block fills its cell. */
export function topOf(b: { shapes?: number[][] }): number {
  return Math.max(0, ...(b.shapes ?? []).map((s) => s[4] ?? 0));
}

/** A floor to stand on. An open trapdoor is none: the bot falls past it. */
export function bears(b: { name: string; boundingBox: string; getProperties?: () => unknown } | null | undefined): boolean {
  if (b?.boundingBox !== "block") return false;
  return !b.name.endsWith("trapdoor") || String((b.getProperties?.() as { open?: unknown } | undefined)?.open) !== "true";
}

const SPECIAL = /^(ladder|vine|.*_vines|.*_vines_plant|scaffolding|water|bubble_column|seagrass|tall_seagrass|kelp|kelp_plant|.*_trapdoor)$/;
const DOOR = /^(?!iron_door$).*_(door|fence_gate)$/;

/** The world as it is now: every cell is looked up once, so take a new one after a wait. */
export function towerWorld(instance: BotInstance, scaffolds: ScaffoldTracker): TowerWorld {
  const bot = instance.bot!;
  const known = new Map<string, ReturnType<typeof bot.blockAt>>();
  const at = (x: number, y: number, z: number) => {
    const key = `${x},${y},${z}`;
    let block = known.get(key);
    if (block === undefined) known.set(key, (block = bot.blockAt(v3(x, y, z), false)));
    return block;
  };
  // knee-deep: the bot wades through, but the current moves it while it clicks
  const shallow = (x: number, y: number, z: number) => {
    const above = at(x, y + 1, z);
    return at(x, y, z)?.name === "water" && at(x, y - 1, z)?.boundingBox === "block" && above?.boundingBox === "empty" && !isLiquid(above.name);
  };
  return {
    solid: (x, y, z) => bears(at(x, y, z)),
    free: (x, y, z) => {
      const b = at(x, y, z);
      return Boolean(b) && b!.boundingBox === "empty" && isReplaceableBlock(b!.name) && !isLiquid(b!.name);
    },
    passable: (x, y, z) => {
      const b = at(x, y, z);
      return Boolean(b) && ((b!.boundingBox === "empty" && !isLiquid(b!.name) && !SPECIAL.test(b!.name)) || DOOR.test(b!.name) || shallow(x, y, z));
    },
    special: (x, y, z) => SPECIAL.test(at(x, y, z)?.name ?? "") && !shallow(x, y, z),
    door: (x, y, z) => DOOR.test(at(x, y, z)?.name ?? "") || at(x, y, z)?.name === "water",
    planned: (x, y, z) => scaffolds.isPlanned(x, y, z),
    maxDrop: isCreativeMode(bot) ? 10 : 3,
    delicate: (x, y, z) => {
      const b = at(x, y, z);
      return Boolean(b) && (/^(dirt_path|grass_path|farmland)$/.test(b!.name) || topOf(b!) < 0.8);
    }
  };
}

/** Get within reach of a block that no standing place reaches. False when it could not. */
/** How far the bot falls when the block it stands on goes. */
export function fallBelow(world: Pick<TowerWorld, "solid">, block: Cell): number {
  let deep = 1;
  while (deep < 32 && !world.solid(block.x, block.y - deep, block.z)) deep++;
  return deep;
}

/** Places for a tower the bot did not get to: with every block nearby it searched for a way there again. */
const noWayTo = new WeakMap<BotInstance, Map<string, number>>();
const NO_WAY_MS = 45_000;

/** The rest of the build stands: what was out of reach may have a way now. */
export const forgetNoWay = (instance: BotInstance) => void noWayTo.delete(instance);

/** Up to three places to try now. */
export function placesToTry(spots: readonly TowerSpot[], missed: ReadonlyMap<string, number> | undefined, now: number): TowerSpot[] {
  return spots.filter((s) => (missed?.get(cellKey({ x: s.x, y: s.groundY, z: s.z })) ?? 0) <= now).slice(0, 3);
}

export async function towerToward(
  instance: BotInstance,
  target: Cell,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  walkTo: (x: number, y: number, z: number) => Promise<void>,
  climb: (footY: number) => Promise<void>,
  sees?: Sees,
  /** items for the target itself */
  keep?: readonly string[]
): Promise<boolean> {
  const bot = instance.bot;
  const cfg = instance.config.movement;
  if (!bot?.entity || cfg.allowPlace === false) return false;
  let short = false;
  const missed = noWayTo.get(instance) ?? new Map<string, number>();
  noWayTo.set(instance, missed);
  for (const spot of placesToTry(towerSpots(towerWorld(instance, scaffolds), target, bot.entity.position.floored(), 8, sees), missed, Date.now())) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    const need = spot.footY - spot.groundY;
    if (isCreativeMode(bot)) await creativeEnsureItem(bot, cfg.scaffoldBlocks[0] ?? "dirt", 1);
    if (need > 0 && !isCreativeMode(bot) && countScaffoldItems(allowedBag(bot, instance.config.inventory?.bannedItems), cfg.scaffoldBlocks, keep) < need) {
      short = true;
      continue;
    }
    await walkTo(spot.x + 0.5, spot.groundY, spot.z + 0.5);
    const p = bot.entity.position;
    if (Math.floor(p.x) !== spot.x || Math.floor(p.z) !== spot.z || Math.abs(p.y - spot.groundY) > 0.6) {
      if (missed.size > 200) missed.clear();
      missed.set(cellKey({ x: spot.x, y: spot.groundY, z: spot.z }), Date.now() + NO_WAY_MS);
      continue;
    }
    await climb(spot.footY);
    if (bot.entity.position.y >= spot.footY - 0.5) return true;
  }
  if (short) scaffolds.lacked++;
  return false;
}
