import type { Bot } from "mineflayer";
import type { BotInstance } from "../../core/BotInstance";
import type { TaskToken } from "../../core/TaskQueue";
import { sleep } from "./maneuver";
import { NO_TRACES, pathNear } from "./place";
import type { ScaffoldTracker } from "./scaffold";
import { cellKey, nearestOnFoot, towerWorld, type Cell } from "./tower";

/** The items that lie around the bot. */
export const itemsAround = (bot: Bot, radius: number) =>
  Object.values(bot.entities).filter((e) => /^(items?|item_stack)$/i.test(e?.name ?? "") && e.position.distanceTo(bot.entity.position) <= radius);

/** An item comes to a player who is about a block beside it, also from up to its head; the game takes a little more than that. */
const comes = (feet: Cell, item: Cell) => Math.abs(item.x - feet.x) < 1.1 && Math.abs(item.z - feet.z) < 1.1 && item.y > feet.y - 0.6 && item.y < feet.y + 2.1;

export interface PickUpOptions {
  /** the longest way to one of them */
  steps: number;
  maxMs: number;
  /** called again and again on the way */
  onTick?: () => Promise<void>;
}

/**
 * Walks from one dropped item to the next, the nearest on foot first. What it cannot walk to in a few steps stays
 * where it is: searching a way to every single one took longer than building.
 */
export async function pickUpAround(instance: BotInstance, token: TaskToken, scaffolds: ScaffoldTracker, { steps, maxMs, onTick }: PickUpOptions): Promise<void> {
  const until = Date.now() + maxMs;
  /** these did not come, a full bag takes none */
  const stay = new Set<number>();
  while (!token.cancelled && Date.now() < until && stay.size < 3) {
    const bot = instance.bot;
    if (!bot?.entity) return;
    const items = itemsAround(bot, steps + 3).filter((e) => !stay.has(e.id));
    if (!items.length) return;
    const from = bot.entity.position.offset(0, 0.2, 0).floored();
    const at = (c: Cell) => items.filter((e) => comes({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 }, e.position));
    const cell = nearestOnFoot(towerWorld(instance, scaffolds), from, steps, (c) => at(c).length > 0);
    if (!cell) return;
    const wanted = at(cell);
    if (cellKey(cell) !== cellKey(from)) {
      await pathNear(instance, cell.x + 0.5, cell.y, cell.z + 0.5, 0, token, { clearGoal: true, timeoutMs: 1_000 + steps * 400, movement: NO_TRACES, onTick });
    }
    const left = () => wanted.filter((e) => bot.entities[e.id]);
    // one that was dug just now comes only after half a second
    for (const end = Date.now() + 600; Date.now() < end && !token.cancelled && left().some((e) => comes(bot.entity.position, e.position)); ) await sleep(50);
    for (const e of left()) stay.add(e.id);
  }
}
