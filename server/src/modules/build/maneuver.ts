import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";
import { isSource } from "../survival/fluids";
import { v3 } from "./vec3util";

/**
 * Shared low-level helpers for the build pipeline (place / scaffold / stock).
 * Kept dependency-free (no BotInstance import) to avoid module cycles.
 */

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function dist3(bot: Bot, x: number, y: number, z: number): number {
  const p = bot.entity?.position;
  if (!p) return 999;
  const dx = p.x - x;
  const dy = p.y - y;
  const dz = p.z - z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** With and without "_block" these are two different blocks. */
const TWO_BLOCKS = /^(snow|grass|bamboo|nether_wart|(brown|red)_mushroom|(dead_)?(tube|brain|bubble|fire|horn)_coral)$/;

export function namesMatch(a: string, b: string): boolean {
  const x = a.replace(/^minecraft:/, "");
  const y = b.replace(/^minecraft:/, "");
  if (x === y) return true;
  const base = x.replace(/_block$/, "");
  return base === y.replace(/_block$/, "") && !TWO_BLOCKS.test(base);
}

/** The planned block stands there. Water that only runs through the cell is not the source the plan wants. */
export function holds(now: Block, name: string): boolean {
  const fluid = /^(?:flowing_)?(water|lava)$/.exec(name)?.[1] as "water" | "lava" | undefined;
  return fluid ? isSource(now, fluid) : namesMatch(now.name, name);
}

/** Blocks a placement may overwrite without digging. */
export function isReplaceableBlock(name: string): boolean {
  const n = name.replace(/^minecraft:/, "");
  return (
    n === "air" ||
    n === "cave_air" ||
    n === "void_air" ||
    n === "water" ||
    n === "lava" ||
    n === "flowing_water" ||
    n === "flowing_lava" ||
    n === "bubble_column" ||
    n === "short_grass" ||
    n === "tall_grass" ||
    n === "grass" ||
    n === "fern" ||
    n === "large_fern" ||
    n === "dead_bush" ||
    n === "seagrass" ||
    n === "tall_seagrass" ||
    n === "snow" ||
    n === "vine" ||
    n === "fire" ||
    n === "soul_fire"
  );
}

/** Snow of more than one layer has to go first: a block placed there would end up beside it. */
export function isDeepSnow(block: { name: string; getProperties?(): object }): boolean {
  return block.name === "snow" && Number((block.getProperties?.() as { layers?: number | string } | undefined)?.layers ?? 1) > 1;
}

export function isAirLike(name: string): boolean {
  const n = name.replace(/^minecraft:/, "");
  return n === "air" || n === "cave_air" || n === "void_air";
}

export function isLiquid(name: string): boolean {
  const n = name.replace(/^minecraft:/, "");
  return n === "water" || n === "lava" || n === "flowing_water" || n === "flowing_lava" || n === "bubble_column";
}

export function isUnbreakable(name: string): boolean {
  const n = name.replace(/^minecraft:/, "");
  return (
    n === "bedrock" ||
    n === "barrier" ||
    n === "command_block" ||
    n === "chain_command_block" ||
    n === "repeating_command_block" ||
    n === "structure_block" ||
    n === "jigsaw" ||
    n === "end_portal" ||
    n === "end_portal_frame" ||
    n === "nether_portal"
  );
}

/** A whole cube: only such blocks count as wall for the hinge of a door. */
export function isFullCube(bot: Bot | null | undefined, name: string, props?: Record<string, string | number | boolean>): boolean {
  const n = name.replace(/^minecraft:/, "");
  if (n.endsWith("_slab")) return props?.type === "double";
  const data = (bot?.registry as unknown as { blockCollisionShapes?: { blocks: Record<string, number | number[]>; shapes: Record<string, number[][]> } } | undefined)
    ?.blockCollisionShapes;
  const ids = data?.blocks[n];
  if (!data || ids === undefined) return false;
  return [ids].flat().every((id) => data.shapes[id]?.length === 1 && data.shapes[id]![0]!.join() === "0,0,0,1,1,1");
}

/** Blocks that fall without support below (need a solid block or scaffold under them). */
export function isGravityBlock(name: string): boolean {
  const n = name.replace(/^minecraft:/, "");
  return (
    n === "sand" ||
    n === "red_sand" ||
    n === "gravel" ||
    n === "suspicious_sand" ||
    n === "suspicious_gravel" ||
    n.endsWith("_concrete_powder") ||
    n === "anvil" ||
    n === "chipped_anvil" ||
    n === "damaged_anvil" ||
    n === "dragon_egg" ||
    n === "scaffolding" ||
    n === "powder_snow"
  );
}

/** True when the cell contains something a player/bot can stand on. */
export function isSolidStand(bot: Bot, x: number, y: number, z: number): boolean {
  const b = bot.blockAt(v3(x, y, z));
  if (!b) return false;
  if (isReplaceableBlock(b.name) || isAirLike(b.name)) return false;
  return b.boundingBox !== "empty";
}

/**
 * Poll until the block at pos matches one of the names (or predicate), within budget.
 * Placement confirm on laggy servers: single 35 ms check caused false "failed"
 * results and double placements — poll instead.
 */
export async function waitForBlockMatch(
  bot: Bot,
  pos: Vec3,
  matches: (name: string) => boolean,
  budgetMs = 500
): Promise<string | null> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const b = bot.blockAt(pos);
    if (b && matches(b.name)) return b.name;
    if (Date.now() >= deadline) return null;
    await sleep(25);
  }
}

/** Opposite cardinal (for blocks that face TOWARD the player, e.g. furnace/chest). */
export function oppositeFacing(facing: string): string {
  switch (facing) {
    case "north":
      return "south";
    case "south":
      return "north";
    case "east":
      return "west";
    case "west":
      return "east";
    default:
      return facing;
  }
}
