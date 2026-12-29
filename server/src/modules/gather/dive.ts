import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Entity } from "prismarine-entity";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { dugBefore } from "../../core/digAnswer";
import { quickLook } from "../../core/nearestBlocks";
import type { TaskToken } from "../../core/TaskQueue";
import { boundedOp, digCancelable } from "../build/place";
import { runGoto } from "../movement";
import { roofed, swimOut } from "../survival/air";

/**
 * Blocks on the bottom of a lake or a river: clay nearly always, often sand and gravel. The bot swims
 * over them, sinks to the ground, because a swimmer digs five times as slowly, digs what it reaches,
 * and comes up for air and for what floated up.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const KEYS = ["forward", "back", "left", "right", "sprint", "jump", "sneak"] as const;
const MAX_DEPTH = 12;
const REACH = 4.2;
/** of 20, which last fifteen seconds */
const FULL = 19;
/** Air for the way up, two blocks in a second, with two seconds to spare, and for what the bot does before. */
export const airNeeded = (depth: number, workMs = 0) => (Math.max(0, depth) / 2 + 2 + workMs / 1000) / 0.75;

interface CellLike {
  name: string;
  boundingBox?: string;
}
type At = (x: number, y: number, z: number) => CellLike | null | undefined;
const isWater = (b: CellLike | null | undefined) => Boolean(b) && /^(flowing_)?water$|seagrass|kelp|bubble_column/.test(b!.name);

/** Height of the first cell of air above a block under water; null when it is dry, too deep or roofed over. */
export function surfaceAbove(at: At, x: number, y: number, z: number): number | null {
  if (!isWater(at(x, y + 1, z)) || !isWater(at(x, y + 2, z))) return null; // one layer: the bot stands in it
  for (let up = 3; up <= MAX_DEPTH + 1; up++) {
    const b = at(x, y + up, z);
    if (isWater(b)) continue;
    return b?.boundingBox === "empty" && !/lava/.test(b.name) && at(x, y + up + 1, z)?.boundingBox === "empty" ? y + up : null;
  }
  return null;
}

const air = (bot: Bot) => (bot as unknown as { oxygenLevel?: number }).oxygenLevel ?? 20;

function face(bot: Bot, to: { x: number; y: number; z: number }): number {
  const p = bot.entity.position;
  const [dx, dz] = [to.x - p.x, to.z - p.z];
  const flat = Math.hypot(dx, dz);
  if (flat > 0.05) void bot.look(Math.atan2(-dx, -dz), 0, true);
  return flat;
}

function letGo(bot: Bot) {
  for (const key of KEYS) bot.setControlState(key, false);
}

/** Up until the head is out and the lungs are full. */
async function breathe(bot: Bot, token: TaskToken): Promise<void> {
  letGo(bot);
  if (roofed(bot)) await swimOut(bot, () => token.cancelled, true);
  bot.setControlState("jump", true);
  const started = Date.now();
  while (!token.cancelled && Date.now() - started < 14_000) {
    const eye = bot.blockAt(bot.entity.position.offset(0, 1.62, 0));
    if (!isWater(eye) && air(bot) >= FULL) break;
    await sleep(50);
  }
  bot.setControlState("jump", false);
}

/** Swims to whatever lies or floats there. */
async function swimTo(bot: Bot, to: () => Vec3 | null, near: number, token: TaskToken, ms: number, surface: number): Promise<boolean> {
  const started = Date.now();
  let last = bot.entity.position.clone();
  let movedAt = started;
  try {
    while (!token.cancelled && Date.now() - started < ms) {
      const goal = to();
      if (!goal) return true;
      const p = bot.entity.position;
      if (p.distanceTo(last) > 0.3) {
        last = p.clone();
        movedAt = Date.now();
      } else if (Date.now() - movedAt > 1_000) return false; // in a hole beside the feet, for example
      // things come in from three quarters of a block below the feet: into the hole, through its middle
      const hole = goal.y < p.y - 0.6 && Math.hypot(goal.x - p.x, goal.z - p.z) < 1.5;
      const flat = face(bot, hole ? goal.floored().offset(0.5, 0, 0.5) : goal);
      if (flat <= near && goal.y > p.y - 0.6 && goal.y < p.y + 1.8) return true;
      if (air(bot) < airNeeded(surface - p.y)) return false;
      bot.setControlState("forward", flat > (hole ? 0.12 : near * 0.6));
      bot.setControlState("jump", goal.y > p.y + 0.4);
      // who crouches on the ground does not go over an edge, so not into the hole either
      bot.setControlState("sneak", goal.y < p.y - 0.6 && !bot.entity.onGround);
      await sleep(50);
    }
  } finally {
    letGo(bot);
  }
  return false;
}

function drops(bot: Bot, item: string, around: Vec3): Entity[] {
  const p = bot.entity.position;
  return Object.values(bot.entities)
    .filter((e) => {
      if (e?.name !== "item" || !e.position || e.position.distanceTo(around) > 10) return false;
      try {
        return (e as unknown as { getDroppedItem(): { name?: string } | null }).getDroppedItem()?.name === item;
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.position.distanceTo(p) - b.position.distanceTo(p));
}

/** Nearest block under water that a dive reaches. */
export function findSunken(bot: Bot, matching: (block: Block) => boolean): { block: Block; surface: number } | null {
  const at: At = quickLook(bot);
  const found = bot.findBlocks({
    matching: matching as never,
    maxDistance: 32,
    count: 24,
    cell: (x: number, y: number, z: number) => surfaceAbove(at, x, y, z) !== null
  } as never);
  for (const p of found) {
    const surface = surfaceAbove(at, p.x, p.y, p.z);
    const block = bot.blockAt(p);
    if (surface !== null && block) return { block, surface };
  }
  return null;
}

export interface DiveJob {
  item: string;
  matching: (block: Block) => boolean;
  have: () => number;
  target: number;
  equip: (block: Block) => Promise<void>;
}

/** One dive. Answers how many of the item came in. */
export async function dive(instance: BotInstance, spot: { block: Block; surface: number }, job: DiveJob, token: TaskToken, report: (label: string) => void): Promise<number> {
  const bot = instance.bot;
  if (!bot?.entity) throw new Error("Bot is not online.");
  const guard = instance.survival.waterGuard;
  const before = job.have();
  const over = spot.block.position.offset(0.5, 0, 0.5);
  const { surface } = spot;

  report(`${job.item}: to the water`);
  const flat = () => Math.hypot(bot.entity.position.x - over.x, bot.entity.position.z - over.z);
  if (flat() > 6) await runGoto(instance, over.x, surface, over.z, 4, token, () => {}, { canDig: false, allowPlace: false, parkour: true, timeoutMs: 30_000 });

  guard.diving = true;
  try {
    await job.equip(spot.block);
    // along the surface, then down
    await swimTo(bot, () => new Vec3(over.x, Math.min(surface - 1, bot.entity.position.y), over.z), 0.6, token, 12_000, surface);
    if (flat() > 2.5) return 0;
    if (air(bot) < FULL) await breathe(bot, token);
    report(`${job.item}: diving`);
    const down = Date.now();
    while (!token.cancelled && !bot.entity.onGround && Date.now() - down < 9_000 && air(bot) >= airNeeded(surface - bot.entity.position.y)) {
      bot.setControlState("forward", face(bot, over) > 0.4);
      bot.setControlState("sneak", true);
      await sleep(50);
    }
    letGo(bot);

    // what the bot digs comes in later, count the blocks
    const begun = Date.now();
    let dug = 0;
    const each = job.item === "clay_ball" ? 4 : 1;
    let missed = 0;
    while (!token.cancelled && missed < 3 && before + dug * each < job.target && air(bot) >= airNeeded(surface - bot.entity.position.y)) {
      const eye = bot.entity.position.offset(0, 1.62, 0);
      const [next] = bot
        .findBlocks({ matching: job.matching as never, maxDistance: 5, count: 24 })
        .filter((p) => eye.distanceTo(p.offset(0.5, 0.5, 0.5)) <= REACH)
        .map((p) => bot.blockAt(p))
        // the ground under the feet last: the bot sinks into the hole
        .sort((a, b) => Number(under(bot, a)) - Number(under(bot, b)) || eye.distanceTo(a!.position) - eye.distanceTo(b!.position))
        .filter((b) => b && bot.canSeeBlock(b));
      if (!next || air(bot) < airNeeded(surface - bot.entity.position.y, bot.digTime(next))) break;
      report(`${job.item}: digging under water`);
      try {
        const ms = Math.max(2_500, Math.min(9_000, bot.digTime(next) + 2_000));
        await boundedOp(digCancelable(bot, next, token), token, ms, `dig ${next.name}`, () => bot.stopDigging());
        if (!dugBefore(bot, next.position, begun)) dug++;
      } catch (e) {
        if (token.cancelled) throw e;
        missed++;
      }
    }

    // from 1.13 on things float up, before that they stay on the ground
    const since = Date.now();
    const left = new Set<number>();
    const tries = new Map<number, number>();
    while (!token.cancelled && dug > 0 && job.have() < job.target && Date.now() - since < 25_000) {
      const p = bot.entity.position;
      if (air(bot) < airNeeded(surface - p.y)) await breathe(bot, token);
      const drop = drops(bot, job.item, over).find((e) => !left.has(e.id));
      if (!drop) {
        if (Date.now() - since > 1_200) break;
        await sleep(100);
        continue;
      }
      report(`${job.item}: collecting`);
      const reached = await swimTo(bot, () => (bot.entities[drop.id] ? drop.position : null), 0.7, token, 5_000, surface);
      if (reached) await sleep(250);
      if (!bot.entities[drop.id]) continue;
      // one that lies in a hole beside the feet stays out of reach however long the bot stands there
      const n = (tries.get(drop.id) ?? 0) + 1;
      tries.set(drop.id, n);
      if (n >= 2) left.add(drop.id); // the first time it may just have been the air
      const [d, b] = [drop.position, bot.entity.position];
      instance.getLogger().debug("Gather", `drop out of reach under water (${reached ? "beside it" : "no way"}): ${d.toString()} from ${b.toString()}, air ${air(bot)}`);
    }
    if (!token.cancelled) await breathe(bot, token);
  } finally {
    letGo(bot);
    guard.diving = false;
  }
  return job.have() - before;
}

function under(bot: Bot, block: Block | null): boolean {
  const p = bot.entity.position;
  return Boolean(block) && block!.position.x === Math.floor(p.x) && block!.position.z === Math.floor(p.z);
}
