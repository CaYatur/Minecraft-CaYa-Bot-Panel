import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Item } from "prismarine-item";

/**
 * Which tool the bot takes for a block. The libraries take the fastest one, also one the user has banned, and
 * since 1.20.5 they overlook its enchantments.
 */

export interface ToolLike {
  type: number;
  name: string;
  enchants?: { name: string; lvl: number }[];
}

function ticks(block: Pick<Block, "digTime">, item: ToolLike | undefined, effects: unknown): number {
  let enchants: unknown[] = [];
  try {
    enchants = item?.enchants ?? [];
  } catch {
    // an item without readable data has none
  }
  return (block.digTime as (...a: unknown[]) => number)(item ? item.type : null, false, false, false, enchants, effects);
}

/** These break a decorated pot into its bricks; by hand, or with any other item, the pot itself drops. */
const BREAKS_POTS = /_(sword|axe|pickaxe|shovel|hoe|spear)$|^(trident|mace)$/;

/**
 * The fastest allowed item, `undefined` for the bare hand, or null when nothing will do. The one in the hand
 * stays when it is as good.
 */
export function pickTool<T extends ToolLike>(
  block: Pick<Block, "digTime" | "canHarvest"> & { name?: string },
  items: T[],
  opts: { banned: readonly string[]; held?: T | null; bareHand: boolean; mustHarvest?: boolean; effects?: unknown }
): T | undefined | null {
  const whole = block.name === "decorated_pot";
  const choice: (T | undefined)[] = items.filter((i) => !opts.banned.includes(i.name) && !(whole && BREAKS_POTS.test(i.name)));
  if (opts.bareHand) choice.unshift(undefined);
  const able = opts.mustHarvest ? choice.filter((i) => (block.canHarvest as (t: number | null) => boolean)(i ? i.type : null)) : choice;
  if (!able.length) return null;
  let best = able[0];
  let time = ticks(block, best, opts.effects);
  for (const i of able.slice(1)) {
    const t = ticks(block, i, opts.effects);
    if (t < time) [best, time] = [i, t];
  }
  const held = opts.held ?? undefined;
  return able.includes(held) && ticks(block, held, opts.effects) <= time ? held : best;
}

interface ToolBot {
  tool?: { equipForBlock(block: Block, options?: { requireHarvest?: boolean }): Promise<void> };
  pathfinder?: { bestHarvestTool(block: Block): Item | null };
}

export function installToolChoice(bot: Bot, banned: () => readonly string[]): void {
  const it = bot as unknown as ToolBot;
  const choose = (block: Block, mustHarvest: boolean) =>
    pickTool(block, bot.inventory.items() as (Item & ToolLike)[], {
      banned: banned(),
      held: bot.heldItem as (Item & ToolLike) | null,
      bareHand: bot.inventory.emptySlotCount() >= 1 || !bot.heldItem,
      mustHarvest,
      effects: bot.entity?.effects
    });
  // in the place of the mineflayer-tool plugin, for everyone who asks for bot.tool
  it.tool = {
    async equipForBlock(block, options = {}) {
      const best = choose(block, options.requireHarvest === true);
      if (best === null) {
        if (!options.requireHarvest) return;
        throw Object.assign(new Error("Bot does not have a harvestable tool!"), { name: "NoItem" });
      }
      if (best === (bot.heldItem ?? undefined)) return;
      if (best) await bot.equip(best, "hand");
      else await bot.unequip("hand");
    }
  };
  // armour and the off-hand are filled by themselves, also by a plugin that knows of no ban
  const equip = bot.equip.bind(bot) as (item: unknown, to: unknown) => Promise<void>;
  bot.equip = (async (item: Item | number, to: string | null) => {
    const name = typeof item === "number" ? bot.registry.items[item]?.name : item?.name;
    if (to && to !== "hand" && name && banned().includes(name)) return;
    return equip(item, to);
  }) as typeof bot.equip;
}

/** The same for the blocks the pathfinder digs on its way. */
export function installPathToolChoice(bot: Bot, banned: () => readonly string[]): void {
  const pathfinder = (bot as unknown as ToolBot).pathfinder;
  if (!pathfinder) return;
  pathfinder.bestHarvestTool = (block) =>
    pickTool(block, bot.inventory.items() as (Item & ToolLike)[], {
      banned: banned(),
      held: bot.heldItem as (Item & ToolLike) | null,
      bareHand: false,
      effects: bot.entity?.effects
    }) ?? null;
}
