import type { Bot } from "mineflayer";
import type { TaskToken } from "../../core/TaskQueue";
import { nextTick } from "./click";
import { v3 } from "./vec3util";

type Cell = { x: number; y: number; z: number };
const WALL: Record<string, readonly [number, number]> = { north: [0, 1], south: [0, -1], west: [1, 0], east: [-1, 0] };

/** Is this the place on top of the uppermost rung? */
export function isLadderTop(bot: Bot, to: Cell): boolean {
  const [x, y, z] = [Math.floor(to.x), Math.floor(to.y + 0.01), Math.floor(to.z)];
  return bot.blockAt(v3(x, y - 1, z))?.name === "ladder" && bot.blockAt(v3(x, y, z))?.name !== "ladder";
}

/**
 * The bot hangs on the last rungs below the place it was going to, the top of that ladder: which way its wall
 * is. Null when it is there, or somewhere else.
 */
export function lastRungs(bot: Bot, to: Cell): readonly [number, number] | null {
  const e = bot.entity;
  if (!e || e.onGround) return null;
  const p = e.position;
  const [x, y, z] = [Math.floor(to.x), Math.floor(to.y + 0.01), Math.floor(to.z)];
  if (Math.floor(p.x) !== x || Math.floor(p.z) !== z || p.y > y + 0.6 || p.y < y - 1.4) return null;
  if (!isLadderTop(bot, to)) return null;
  return WALL[String((bot.blockAt(v3(x, y - 1, z))!.getProperties() as { facing?: unknown }).facing)] ?? null;
}

/**
 * Up the last rungs and onto the top of the ladder. The route finder counts a cell as reached from a block
 * below it: there the keys were let go, and the bot slid all the way down again.
 */
export async function climbOut(bot: Bot, to: Cell, token: TaskToken): Promise<void> {
  const wall = lastRungs(bot, to);
  if (!wall) return;
  const y = Math.floor(to.y + 0.01);
  try {
    void bot.look(Math.atan2(-wall[0], -wall[1]), 0, true);
    for (let i = 0; i < 24 && !token.cancelled && lastRungs(bot, to); i++) {
      bot.setControlState("forward", true);
      bot.setControlState("jump", bot.entity.position.y < y);
      await nextTick(bot);
    }
  } finally {
    bot.setControlState("jump", false);
    bot.setControlState("forward", false);
  }
}
