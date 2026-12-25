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

/** How far a thrown item comes to rest, when it lands `below` blocks under the feet of the one who throws it. */
export function throwDistance(pitch: number, below = 0): number {
  let [x, y] = [0, 1.32 + below];
  let [vx, vy] = [0.3 * Math.cos(pitch), 0.3 * Math.sin(pitch) + 0.1];
  for (let t = 0; t < 100 && vx > 0.003; t++) {
    vy -= 0.04;
    x += vx;
    y = Math.max(0, y + vy);
    vx *= y > 0 ? 0.98 : 0.588;
    vy = y > 0 ? vy * 0.98 : 0;
  }
  return x;
}

/** Looks so that what is thrown now lies at the feet of the other one; at eye height it flew past them. */
export async function aimThrow(bot: Bot, to: { x: number; y: number; z: number }): Promise<void> {
  const me = bot.entity.position;
  const [dx, dz] = [to.x - me.x, to.z - me.z];
  const far = Math.hypot(dx, dz);
  let best = 0;
  for (let pitch = 0.5; pitch > -1.5; pitch -= 0.05) {
    if (Math.abs(throwDistance(pitch, me.y - to.y) - far) < Math.abs(throwDistance(best, me.y - to.y) - far)) best = pitch;
  }
  await bot.look(far > 0.1 ? Math.atan2(-dx, -dz) : bot.entity.yaw, best, true);
  await bot.waitForTicks(2); // the server throws where it last saw the bot look
}
