import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import { Vec3 } from "vec3";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const EYE = 1.62;
const REACH = 4.4;

/** Bit 1 of the first entity flag: the flames everybody sees. The library reads it from nowhere. */
export function isBurning(entity: { metadata?: unknown } | null | undefined): boolean {
  const flags = (entity?.metadata as unknown[] | Record<number, unknown> | undefined)?.[0 as never] as unknown;
  return typeof flags === "number" && (flags & 1) === 1;
}

/** A still block of water or lava; a bucket takes nothing from flowing ones. */
export function isSource(block: Pick<Block, "name" | "getProperties" | "metadata"> | null | undefined, kind: "water" | "lava"): boolean {
  if (!block || (block.name !== kind && block.name !== `flowing_${kind}`)) return false;
  const level = block.getProperties?.().level ?? block.metadata;
  return Number(level) === 0;
}

/** A point of that fluid the bot sees from where it stands, not over the edge of the ground before it. */
export function pointOnFluid(eye: Vec3, cell: Vec3, solid: (p: Vec3) => boolean): Vec3 | null {
  for (const [dx, dz] of [[0.5, 0.5], [0.8, 0.5], [0.2, 0.5], [0.5, 0.8], [0.5, 0.2], [0.85, 0.85], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85]] as const)
    for (const dy of [0.8, 0.5]) {
      const to = cell.offset(dx, dy, dz);
      const way = to.minus(eye);
      const length = way.norm();
      if (length > REACH) continue;
      let free = true;
      for (let d = 0.1; d < length && free; d += 0.05) {
        const at = eye.plus(way.scaled(d / length)).floored();
        if (at.equals(cell)) break;
        free = !solid(at);
      }
      if (free) return to;
    }
  return null;
}

const count = (bot: Bot, name: string) => bot.inventory.items().reduce((n, i) => n + (i.name === name ? i.count : 0), 0);

async function useHeld(bot: Bot, done: () => boolean, ms: number): Promise<boolean> {
  bot.activateItem();
  for (const until = Date.now() + ms; Date.now() < until && !done(); ) await sleep(30);
  try {
    bot.deactivateItem();
  } catch {
    /* */
  }
  return done();
}

/** Fill an empty bucket from this block. */
export async function fillBucket(bot: Bot, cell: Vec3, kind: "water" | "lava"): Promise<boolean> {
  const eye = bot.entity.position.offset(0, EYE, 0);
  const aim = pointOnFluid(eye, cell, (p) => bot.blockAt(p, false)?.boundingBox === "block");
  const bucket = bot.inventory.items().find((i) => i.name === "bucket");
  if (!aim || !bucket || !isSource(bot.blockAt(cell), kind)) return false;
  await bot.equip(bucket, "hand");
  await bot.lookAt(aim, true);
  await sleep(60); // the server has to know where the bot looks
  const before = count(bot, `${kind}_bucket`);
  return useHeld(bot, () => count(bot, `${kind}_bucket`) > before, 600);
}

/** Pour water on the ground the bot stands on. */
export async function pourWaterHere(bot: Bot): Promise<Vec3 | null> {
  const bucket = bot.inventory.items().find((i) => i.name === "water_bucket");
  if (!bucket) return null;
  await bot.equip(bucket, "hand");
  await bot.look(bot.entity.yaw, -Math.PI / 2, true);
  await sleep(60);
  const cell = bot.entity.position.floored();
  const wet = () => /water/.test(bot.blockAt(cell, false)?.name ?? "");
  return (await useHeld(bot, wet, 600)) ? cell : null;
}
