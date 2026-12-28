import type { Bot } from "mineflayer";
import type { TaskToken } from "./TaskQueue";

/** The columns round the bot every server sends, also at the smallest view distance. */
const AROUND = 2;
const WAIT_MS = 4_000;

/** Where the server sent less than that, waiting once is enough. */
const waited = new WeakMap<Bot, string>();

/**
 * After a join, a death or a teleport the world comes in piece by piece. A job that looked round at once saw
 * a field without its water, no ore, no chest, and ended with nothing done.
 */
export async function worldAround(bot: Bot | null, token: TaskToken): Promise<void> {
  const world = (bot as unknown as { world?: { getColumn?(x: number, z: number): unknown } } | null)?.world;
  if (!bot?.entity || !world?.getColumn) return;
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const [cx, cz] = [Math.floor(bot.entity.position.x) >> 4, Math.floor(bot.entity.position.z) >> 4];
    let missing = false;
    for (let x = -AROUND; x <= AROUND && !missing; x++) for (let z = -AROUND; z <= AROUND && !missing; z++) missing = !world.getColumn(cx + x, cz + z);
    if (!missing || token.cancelled || waited.get(bot) === `${cx},${cz}`) return;
    if (Date.now() >= until) {
      waited.set(bot, `${cx},${cz}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}
