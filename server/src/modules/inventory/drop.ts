import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";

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

/**
 * Two seconds after the throw whoever stands within about 1.4 blocks takes it, the bot too: beside the other one
 * it took its own things back. Nearer than this nothing may come to rest, and both reaches meet well behind them.
 */
const OUT_OF_REACH = 1.9;
/** Closer than this the bot has to step back before it can throw. */
export const TOO_NEAR = 0.8;

/** The nearest place two blocks from somebody where the bot can stand and throw from. */
export function stepBackFrom(bot: Bot, them: { x: number; y: number; z: number }): Vec3 | null {
  const at = new Vec3(Math.floor(them.x), Math.floor(them.y + 0.01), Math.floor(them.z));
  const open = (p: Vec3) => {
    const b = bot.blockAt(p, false);
    return b !== null && b.boundingBox === "empty" && !/water|lava|fire|cactus/.test(b.name);
  };
  const stand = (p: Vec3) => open(p) && open(p.offset(0, 1, 0)) && bot.blockAt(p.offset(0, -1, 0), false)?.boundingBox === "block";
  const free = [[2, 0], [-2, 0], [0, 2], [0, -2]]
    .filter(([x, z]) => stand(at.offset(x! / 2, 0, z! / 2)))
    .map(([x, z]) => at.offset(x!, 0, z!))
    .filter(stand);
  const me = bot.entity.position;
  return free.sort((a, b) => a.offset(0.5, 0, 0.5).distanceTo(me) - b.offset(0.5, 0, 0.5).distanceTo(me))[0] ?? null;
}

const AIM_STEPS = 4;

/** Looks so that what is thrown now lies at the feet of the other one; at eye height it flew past them. */
export async function aimThrow(bot: Bot, to: { x: number; y: number; z: number }): Promise<void> {
  const me = bot.entity.position;
  const [dx, dz] = [to.x - me.x, to.z - me.z];
  const away = Math.hypot(dx, dz);
  const far = Math.max(away, OUT_OF_REACH);
  let best = 0;
  for (let pitch = 0.5; pitch > -1.5; pitch -= 0.05) {
    if (Math.abs(throwDistance(pitch, me.y - to.y) - far) < Math.abs(throwDistance(best, me.y - to.y) - far)) best = pitch;
  }
  const yaw = away > 0.1 ? Math.atan2(-dx, -dz) : bot.entity.yaw;
  const from = bot.entity.pitch;
  // the way a head turns: a single jerk of it an anti-cheat has let pass unheard, and the stacks flew past the other one
  for (let i = 1; i <= AIM_STEPS; i++) {
    await bot.look(yaw, from + ((best - from) * i) / AIM_STEPS, true);
    await bot.waitForTicks(1);
  }
  await bot.waitForTicks(1); // the server throws where it last saw the bot look
}
