import type { Bot } from "mineflayer";

/**
 * Creative-mode support (issue #3): when the bot is in creative, material
 * requirements are auto-cancelled and required items are conjured into the
 * inventory the way any creative player would pull them from the creative
 * inventory (bot.creative.setInventorySlot).
 */

export function isCreativeMode(bot: Bot | null | undefined): boolean {
  const gm = (bot as unknown as { game?: { gameMode?: string | number } } | null | undefined)?.game?.gameMode;
  if (gm === "creative" || gm === 1 || gm === "1") return true;
  return String(gm ?? "").toLowerCase().includes("creative");
}

function countItem(bot: Bot, name: string): number {
  return bot.inventory.items().reduce((s, i) => s + (i.name === name ? i.count : 0), 0);
}

/** First free slot in main inventory + hotbar (window slots 9..44). */
function findFreeSlot(bot: Bot): number {
  const inv = bot.inventory;
  // prefer hotbar so the item is immediately equipable
  for (let s = inv.hotbarStart; s < inv.hotbarStart + 9; s++) {
    if (!inv.slots[s]) return s;
  }
  for (let s = inv.inventoryStart; s < inv.inventoryEnd; s++) {
    if (!inv.slots[s]) return s;
  }
  return -1;
}

/** What the bot conjured itself, by name, with the last time it was asked for. */
const conjured = new WeakMap<Bot, Map<string, number>>();

/**
 * A build with more kinds of blocks than the inventory has slots: the conjured item nobody asked for
 * the longest makes room. Items the bot was given, tools and what it holds stay.
 */
function slotToReuse(bot: Bot, mine: Map<string, number>): number {
  const inv = bot.inventory;
  const held = inv.hotbarStart + bot.quickBarSlot;
  let best = -1;
  let oldest = Infinity;
  for (let s = inv.inventoryStart; s < inv.hotbarStart + 9; s++) {
    const item = inv.slots[s];
    const used = item && s !== held ? mine.get(item.name) : undefined;
    if (used !== undefined && used < oldest) {
      oldest = used;
      best = s;
    }
  }
  return best;
}

/**
 * Ensure at least `min` of the item exists in inventory by conjuring a stack
 * (creative only). Returns true when the item is available afterwards.
 */
export async function creativeEnsureItem(bot: Bot, itemName: string, min = 1): Promise<boolean> {
  const name = itemName.replace(/^minecraft:/, "");
  if (countItem(bot, name) >= min) {
    if (conjured.get(bot)?.has(name)) conjured.get(bot)!.set(name, Date.now());
    return true;
  }
  if (!isCreativeMode(bot)) return false;

  const def = bot.registry.itemsByName[name];
  if (!def) return false;

  let mine = conjured.get(bot);
  if (!mine) conjured.set(bot, (mine = new Map()));
  let slot = findFreeSlot(bot);
  if (slot < 0) slot = slotToReuse(bot, mine);
  if (slot < 0) return false;

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const makeItem = require("prismarine-item") as (registry: unknown) => new (
      id: number,
      count: number,
      metadata?: number
    ) => unknown;
    const Item = makeItem(bot.registry);
    const stack = Math.max(1, Math.min(def.stackSize ?? 64, 64));
    const creative = (bot as unknown as {
      creative?: { setInventorySlot(slot: number, item: unknown): Promise<void> };
    }).creative;
    if (!creative) return false;
    const had = countItem(bot, name) > 0;
    // before 1.13 the number alone is not enough: 5 with the data value 2 are birch planks
    await creative.setInventorySlot(slot, new Item(def.id, stack, (def as { metadata?: number }).metadata));
    if (!had) mine.set(name, Date.now());
    // server ack is async — give it a moment
    const deadline = Date.now() + 1_200;
    while (Date.now() < deadline) {
      if (countItem(bot, name) >= Math.min(min, stack)) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return countItem(bot, name) > 0;
  } catch {
    return false;
  }
}
