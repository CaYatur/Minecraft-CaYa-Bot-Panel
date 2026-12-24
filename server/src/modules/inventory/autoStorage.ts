import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import { boundedOp } from "../build/place";
import { runGoto } from "../movement";

/**
 * Storage when no chest is in sight (issue #19): walk to a chest the bot remembers, or
 * craft one from the wood it carries and put it down next to where it works.
 */

const CONTAINERS = new Set(["chest", "trapped_chest", "barrel"]);
/** how far a remembered chest may be before a new one next to the work is the better choice */
const KNOWN_CHEST_RANGE = 96;
/** full blocks that open a menu when clicked, or that a chest would spoil */
const BAD_SUPPORT = /farmland|chest|barrel|shulker_box|crafting_table|furnace|smoker|loom|smithing_table|cartography_table|fletching_table|dispenser|dropper|crafter|beacon|command_block|note_block|jukebox|composter|respawn_anchor|spawner|tnt|magma_block|_ore$/;

interface BlockLike {
  name: string;
  shapes?: number[][];
}

const isAir = (b: BlockLike | null | undefined) => Boolean(b && /^(air|cave_air|void_air)$/.test(b.name));

function isFullCube(b: BlockLike): boolean {
  const s = b.shapes;
  return Array.isArray(s) && s.length === 1 && s[0]!.every((v, i) => v === (i < 3 ? 0 : 1));
}

/**
 * Nearest cell around the bot where a chest can stand and open: air, with air above, on a plain
 * full block. Exported for unit tests.
 */
export function pickChestSpot(
  feet: { x: number; y: number; z: number },
  blockAt: (x: number, y: number, z: number) => BlockLike | null | undefined
): { x: number; y: number; z: number } | null {
  const bx = Math.floor(feet.x);
  const by = Math.floor(feet.y);
  const bz = Math.floor(feet.z);
  let best: { x: number; y: number; z: number } | null = null;
  let bestScore = Infinity;
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      if (dx === 0 && dz === 0) continue; // the bot stands here
      for (const dy of [0, 1, -1]) {
        const dist = Math.hypot(dx, dy, dz);
        // one block of room between the bot and the chest keeps the bot from being boxed in
        const score = Math.abs(dist - 2) + Math.abs(dy) * 2;
        if (dist > 3.5 || score >= bestScore) continue;
        const x = bx + dx;
        const y = by + dy;
        const z = bz + dz;
        if (!isAir(blockAt(x, y, z)) || !isAir(blockAt(x, y + 1, z))) continue;
        const support = blockAt(x, y - 1, z);
        if (!support || !isFullCube(support) || BAD_SUPPORT.test(support.name)) continue;
        best = { x, y, z };
        bestScore = score;
      }
    }
  }
  return best;
}

function heldContainer(bot: Bot) {
  return bot.inventory.items().find((i) => i.name === "chest" || i.name === "barrel") ?? null;
}

/** Walk to the nearest chest from world memory that is still there. */
async function gotoKnownChest(instance: BotInstance, bot: Bot, token: TaskToken, report: ProgressFn, tried: (b: Block) => boolean): Promise<Block | null> {
  const me = bot.entity.position;
  const known = instance
    .getKnownChests()
    .filter((c) => c.dimension === instance.runtime.dimension)
    .map((c) => ({ pos: new Vec3(c.x, c.y, c.z), dist: me.distanceTo(new Vec3(c.x, c.y, c.z)) }))
    .filter((c) => c.dist <= KNOWN_CHEST_RANGE)
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 3);
  for (const { pos } of known) {
    const seen = bot.blockAt(pos);
    if (seen && !CONTAINERS.has(seen.name)) continue; // loaded and gone
    if (seen && tried(seen)) continue; // already full
    try {
      report({ done: 0, total: 1, label: `known chest ${pos.x},${pos.y},${pos.z}` });
      await runGoto(instance, pos.x, pos.y, pos.z, 2, token, report);
    } catch (e) {
      if (token.cancelled) throw e;
      continue;
    }
    const block = bot.blockAt(pos);
    if (block && CONTAINERS.has(block.name) && !tried(block)) return block;
  }
  return null;
}

/**
 * A container to store into when none is in range, or null with nothing changed when the bot has
 * no chest, no wood for one, or no room to place it. Never goes out to cut trees for it.
 */
export async function ensureStorageContainer(
  instance: BotInstance,
  bot: Bot,
  token: TaskToken,
  report: ProgressFn,
  tried: (block: Block) => boolean = () => false
): Promise<Block | null> {
  const known = await gotoKnownChest(instance, bot, token, report, tried);
  if (known) return known;
  if (instance.config.inventory.autoPlaceChest === false) return null;

  const spotNow = () => pickChestSpot(bot.entity.position, (x, y, z) => bot.blockAt(new Vec3(x, y, z)) as BlockLike | null);
  if (!spotNow()) return null;

  if (!heldContainer(bot)) {
    const plan = instance.craft.previewPlan("chest", 1);
    if (!plan.length || plan.some((step) => step.kind !== "craft")) return null;
    report({ done: 0, total: 1, label: "crafting a chest" });
    await instance.craft.runCraftInline("chest", 1, token, report);
  }
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");

  const item = heldContainer(bot);
  const spot = spotNow(); // the bot may have moved to a crafting table
  if (!item || !spot) return null;
  const target = new Vec3(spot.x, spot.y, spot.z);
  const support = bot.blockAt(target.offset(0, -1, 0));
  if (!support) return null;

  report({ done: 0, total: 1, label: `placing ${item.name} ${target.x},${target.y},${target.z}` });
  bot.pathfinder?.setGoal(null);
  bot.clearControlStates();
  await boundedOp(bot.equip(item, "hand"), token, 6_000, "equip");
  await bot.lookAt(target.offset(0.5, 0, 0.5), true);
  try {
    await boundedOp(bot.placeBlock(support, new Vec3(0, 1, 0)), token, 6_000, "placeBlock");
  } catch (e) {
    if (token.cancelled) throw e;
    // the block may be there although the confirmation got lost — checked below
  }
  const placed = bot.blockAt(target);
  if (!placed || !CONTAINERS.has(placed.name)) {
    instance.getLogger().warn("Could not place a storage chest", `${target.x},${target.y},${target.z}`);
    return null;
  }
  instance.build.stock.record(target.x, target.y, target.z, instance.runtime.dimension, placed.name, []);
  instance.getLogger().success(`Placed a ${placed.name} for storage at ${target.x},${target.y},${target.z}`);
  return placed;
}
