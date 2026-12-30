import type { Bot } from "mineflayer";
import type { BotInstance } from "../../core/BotInstance";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import { runGoto } from "../movement";
import { depositToChest } from "./chestOps";

/** What a bot out gathering needs itself. */
const OWN =
  /_(pickaxe|axe|shovel|hoe|sword|spear|helmet|chestplate|leggings|boots|bucket|boat|raft|bed)$|^(bow|crossbow|shield|trident|mace|arrow|spectral_arrow|tipped_arrow|elytra|totem_of_undying|fishing_rod|flint_and_steel|shears|bucket|ender_pearl|firework_rocket|chest|trapped_chest|barrel|crafting_table|furnace|torch|potion|written_book|filled_map|compass|recovery_compass|clock|spyglass|saddle|name_tag|lead)$|shulker_box$/;

/** Some of these stay too: to climb out of a pit, to make a new tool, to smelt. */
const KEEP_SOME: Record<string, number> = { cobblestone: 64, cobbled_deepslate: 64, dirt: 64, netherrack: 64, stick: 16, coal: 16, charcoal: 16 };

interface ItemLike {
  name: string;
  count: number;
  stackSize: number;
}

/** Does one more of these fit? */
export function hasRoomFor(items: readonly ItemLike[], emptySlots: number, wanted: (name: string) => boolean): boolean {
  return emptySlots > 0 || items.some((i) => wanted(i.name) && i.count < i.stackSize);
}

/** The names that may go in a chest while the bot gathers something else. */
export function spareItems(items: readonly ItemLike[], wanted: (name: string) => boolean, isFood: (name: string) => boolean): string[] {
  return [...new Set(items.map((i) => i.name))].filter((n) => !wanted(n) && !OWN.test(n) && !isFood(n));
}

/**
 * A bot with no free slot digs on without ever picking anything up. Before that, the things that
 * have nothing to do with the job go in a chest: the nearest one, or one the bot puts down.
 */
export async function makeRoomFor(
  instance: BotInstance,
  wanted: (name: string) => boolean,
  token: TaskToken,
  report: ProgressFn
): Promise<void> {
  const bot = instance.bot as Bot | null;
  if (!bot || bot.game?.gameMode === "creative") return;
  const fits = () => hasRoomFor(bot.inventory.items(), bot.inventory.emptySlotCount(), wanted);
  if (fits()) return;
  const names = spareItems(bot.inventory.items(), wanted, (n) => Boolean(bot.registry.foodsByName?.[n]));
  let why = "nothing the bot could put away";
  if (names.length) {
    const from = bot.entity.position.clone();
    instance.getLogger().info("Inventory full — putting things in a chest first");
    try {
      await depositToChest(instance, { items: names, keepCounts: KEEP_SOME }, token, report);
    } catch (e) {
      if (token.cancelled) throw e;
      why = e instanceof Error ? e.message : String(e);
    }
    if (fits()) {
      if (bot.entity.position.distanceTo(from) > 6) {
        await runGoto(instance, from.x, from.y, from.z, 3, token, report).catch((e) => {
          if (token.cancelled) throw e;
        });
      }
      return;
    }
  }
  throw new Error(`Inventory is full, nothing more can be picked up (${why})`);
}
