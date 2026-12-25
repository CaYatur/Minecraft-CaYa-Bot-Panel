import type { Bot } from "mineflayer";

interface Inventory {
  slots: Array<{ count: number } | null>;
  inventoryStart: number;
  updateSlot(slot: number, item: unknown): void;
}

/**
 * Drops from one stack the way the drop key does: each packet stands for itself. The library takes the stack
 * on the cursor and clicks beside the window; news from the server in between put the rest back too early,
 * and 1 of 5 pieces was dropped, or 99 of 100.
 */
export async function dropFrom(bot: Bot, stack: { slot: number; count: number }, pieces: number): Promise<void> {
  const window = (bot.currentWindow ?? bot.inventory) as unknown as Inventory;
  // with a chest open the same items have other numbers
  const slot = bot.currentWindow ? stack.slot - 9 + window.inventoryStart : stack.slot;
  if (pieces >= stack.count) await bot.clickWindow(slot, 1, 4);
  else for (let i = 0; i < pieces; i++) await bot.clickWindow(slot, 0, 4);
  // the library counts down silently: tell the panel
  window.updateSlot(slot, window.slots[slot] ?? null);
}
