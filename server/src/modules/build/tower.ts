import type { BotInstance } from "../../core/BotInstance";
import type { TaskToken } from "../../core/TaskQueue";
import { creativeEnsureItem, isCreativeMode } from "./creative";
import { isLiquid, isReplaceableBlock } from "./maneuver";
import type { ScaffoldTracker } from "./scaffold";
import { pickScaffoldItem } from "./tools";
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
  /** a way only the pathfinder knows: ladder, vine, water, door */
  special(x: number, y: number, z: number): boolean;
  /** the finished build has a block here */
  planned(x: number, y: number, z: number): boolean;
  /** ground a tower harms: a path or farmland turns to dirt, a slab has to be taken out for it */
  delicate?(x: number, y: number, z: number): boolean;
}

const EYE = 1.62;
const REACH = 4.2;
const SIDE = 4;
const MAX_TOWER = 24;

/** Distance from the eyes of a bot standing in `foot` to the middle of `target`. */
const eyeDistance = (target: Cell, x: number, footY: number, z: number) =>
  Math.hypot(target.x - x, target.y + 0.5 - footY - EYE, target.z - z);

/** Cells a plain walk reaches from `c`; null for a way it does not know (a ladder, water, a door). */
function* walkSteps(world: TowerWorld, c: Cell): Generator<Cell | null> {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const x = c.x + dx;
    const z = c.z + dz;
    if (world.special(x, c.y, z)) {
      yield null;
    } else if (world.passable(x, c.y, z)) {
      if (!world.passable(x, c.y + 1, z)) continue;
      for (let drop = 0; drop <= 3; drop++) {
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

/** The bot is shut in: a walk from `from` ends before it gets `range` blocks away. */
export function isShutIn(world: TowerWorld, from: Cell, range = 12): boolean {
  const key = (c: Cell) => `${c.x},${c.y},${c.z}`;
  const queue: Cell[] = [from];
  const seen = new Set([key(from)]);
  for (let i = 0; i < queue.length && i < 3000; i++) {
    for (const next of walkSteps(world, queue[i]!)) {
      if (!next || Math.abs(next.x - from.x) >= range || Math.abs(next.z - from.z) >= range) return false;
      if (seen.has(key(next))) continue;
      seen.add(key(next));
      queue.push(next);
    }
  }
  return queue.length < 3000;
}

export const cellKey = (c: Cell) => `${c.x},${c.y},${c.z}`;

/**
 * Where to walk so the target comes within reach: the nearest cell on foot, "none" when no place
 * around can be walked to, "unknown" when the target is far off or there may be a way up this simple
 * walk does not know (a ladder, water, a door).
 */
export function findStand(world: TowerWorld, target: Cell, from: Cell, avoid?: ReadonlySet<string>): Cell | "none" | "unknown" {
  const RANGE = 16;
  if (Math.abs(target.x - from.x) > RANGE - SIDE || Math.abs(target.z - from.z) > RANGE - SIDE) return "unknown";
  const key = (c: Cell) => `${c.x},${c.y},${c.z}`;
  const queue: Cell[] = [from];
  const seen = new Set([key(from)]);
  let open = false;
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i]!;
    const inside = c.x === target.x && c.z === target.z && (c.y === target.y || c.y === target.y - 1);
    if (!inside && eyeDistance(target, c.x, c.y, c.z) <= REACH && !avoid?.has(cellKey(c))) return c;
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
    }
  }
  return open ? "unknown" : "none";
}

/** Columns a tower can go up in, best first: low, close to the bot and out of the build's way. */
export function towerSpots(world: TowerWorld, target: Cell, from: Cell, limit = 3): TowerSpot[] {
  const found: Array<TowerSpot & { score: number }> = [];
  for (let dx = -SIDE; dx <= SIDE; dx++) {
    for (let dz = -SIDE; dz <= SIDE; dz++) {
      if (dx === 0 && dz === 0) continue;
      const x = target.x + dx;
      const z = target.z + dz;
      for (let footY = target.y; footY >= target.y - 5; footY--) {
        if (eyeDistance(target, x, footY, z) > REACH) continue;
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
        if (!clear) continue;
        const height = footY - groundY;
        const score =
          height +
          Math.hypot(x - from.x, z - from.z) * 0.5 +
          Math.abs(groundY - from.y) * 3 +
          // from the target's own height the bot can step onto what it builds
          (target.y - footY) * 1.5 +
          (world.planned(x, footY, z) || world.planned(x, footY + 1, z) ? 15 : 0) +
          (height > 0 && world.delicate?.(x, groundY - 1, z) ? 8 : 0);
        found.push({ x, z, groundY, footY, score });
      }
    }
  }
  found.sort((a, b) => a.score - b.score);
  const spots: TowerSpot[] = [];
  for (const { score: _score, ...spot } of found) {
    if (spots.length >= limit) break;
    if (!spots.some((s) => s.x === spot.x && s.z === spot.z)) spots.push(spot);
  }
  return spots;
}

/** How high the block fills its cell. */
export function topOf(b: { shapes?: number[][] }): number {
  return Math.max(0, ...(b.shapes ?? []).map((s) => s[4] ?? 0));
}

const SPECIAL = /^(ladder|vine|.*_vines|.*_vines_plant|scaffolding|water|bubble_column|seagrass|tall_seagrass|kelp|kelp_plant|.*_door|.*_trapdoor|.*_fence_gate)$/;

export function towerWorld(instance: BotInstance, scaffolds: ScaffoldTracker): TowerWorld {
  const bot = instance.bot!;
  const at = (x: number, y: number, z: number) => bot.blockAt(v3(x, y, z), false);
  return {
    solid: (x, y, z) => at(x, y, z)?.boundingBox === "block",
    free: (x, y, z) => {
      const b = at(x, y, z);
      return Boolean(b) && b!.boundingBox === "empty" && isReplaceableBlock(b!.name) && !isLiquid(b!.name);
    },
    passable: (x, y, z) => {
      const b = at(x, y, z);
      return Boolean(b) && b!.boundingBox === "empty" && !isLiquid(b!.name) && !SPECIAL.test(b!.name);
    },
    special: (x, y, z) => SPECIAL.test(at(x, y, z)?.name ?? ""),
    planned: (x, y, z) => scaffolds.isPlanned(x, y, z),
    delicate: (x, y, z) => {
      const b = at(x, y, z);
      return Boolean(b) && (/^(dirt_path|grass_path|farmland)$/.test(b!.name) || topOf(b!) < 0.8);
    }
  };
}

/** Get within reach of a block that no standing place reaches. False when it could not. */
export async function towerToward(
  instance: BotInstance,
  target: Cell,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  walkTo: (x: number, y: number, z: number) => Promise<void>,
  climb: (footY: number) => Promise<void>
): Promise<boolean> {
  const bot = instance.bot;
  const cfg = instance.config.movement;
  if (!bot?.entity || cfg.allowPlace === false) return false;
  const world = towerWorld(instance, scaffolds);
  for (const spot of towerSpots(world, target, bot.entity.position.floored())) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    const need = spot.footY - spot.groundY;
    if (isCreativeMode(bot)) await creativeEnsureItem(bot, cfg.scaffoldBlocks[0] ?? "dirt", 1);
    const name = pickScaffoldItem(bot, cfg.scaffoldBlocks);
    const have = bot.inventory.items().reduce((sum, i) => (i.name === name ? sum + i.count : sum), 0);
    if (need > 0 && !isCreativeMode(bot) && have < need) continue;
    await walkTo(spot.x + 0.5, spot.groundY, spot.z + 0.5);
    const p = bot.entity.position;
    if (Math.floor(p.x) !== spot.x || Math.floor(p.z) !== spot.z || Math.abs(p.y - spot.groundY) > 0.6) continue;
    await climb(spot.footY);
    if (bot.entity.position.y >= spot.footY - 0.5) return true;
  }
  return false;
}
