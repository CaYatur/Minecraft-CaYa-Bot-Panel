import type { Bot } from "mineflayer";
import type { Item } from "prismarine-item";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { isTokenAborted, PRIORITY, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import { depositToChest } from "../inventory/chestOps";
import { easeLookAt, runGoto } from "../movement";

/** What a rod can pull out of the water. Only these go into the chest, never more than was caught. */
export const FISHING_LOOT = [
  "cod", "salmon", "tropical_fish", "pufferfish", "fish", "leather", "leather_boots", "rotten_flesh", "stick", "string", "potion", "bone",
  "ink_sac", "tripwire_hook", "bowl", "lily_pad", "waterlily", "name_tag", "saddle", "nautilus_shell", "enchanted_book", "bow", "bamboo", "fishing_rod"
];

export interface FishingOpts {
  /** Stop after this many catches; 0 = until stopped. */
  count: number;
  /** Put the catch into the nearest chest when the inventory is full. */
  deposit: boolean;
}

const MIN_CAST = 2.2;
const MAX_CAST = 6;
const BITE_TIMEOUT_MS = 70_000;
const EYE = 1.62;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function stopIfCancelled(token: TaskToken): void {
  if (isTokenAborted(token)) throw new Error(token.reason ?? "Task cancelled.");
}

/** Uses left before the rod breaks. Items without durability data count as new. */
export function rodUsesLeft(item: { maxDurability?: number; durabilityUsed?: number }): number {
  return (item.maxDurability || 64) - (item.durabilityUsed || 0);
}

/** The most worn rod that is still safe to use: worn ones are used up first, none is broken. */
export function pickRod<T extends { name: string; maxDurability?: number; durabilityUsed?: number }>(items: T[], banned: string[] = []): T | null {
  if (banned.includes("fishing_rod")) return null;
  return items.filter((i) => i.name === "fishing_rod" && rodUsesLeft(i) > 1).sort((a, b) => rodUsesLeft(a) - rodUsesLeft(b))[0] ?? null;
}

/** True for the metadata change that means "a fish is on the hook" (Minecraft 1.16 and newer). */
export function isBiteMetadata(metadata: unknown): boolean {
  // 0-7 belong to every entity; the hook adds "hooked entity" and then "biting"
  return Array.isArray(metadata) && metadata.some((m: { key?: number; value?: unknown }) => (m?.key ?? 0) >= 8 && m.value === true);
}

type Cell = { name: string; boundingBox?: string } | null;
const isWater = (b: Cell) => b?.name === "water";
const isOpen = (b: Cell) => Boolean(b) && b!.boundingBox === "empty" && !/water|lava|fire|web|berry|portal|powder_snow/.test(b!.name);

/** Water cells in the 5x5 around a surface cell: more is better, and 25 also allows treasure. */
export function openness(at: (dx: number, dz: number) => boolean): number {
  let n = 0;
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (at(dx, dz)) n++;
  return n;
}

/** Straight throw from the eye to the water without a block in between. */
function clearThrow(bot: Bot, eye: Vec3, water: Vec3): boolean {
  const to = water.offset(0.5, 0.95, 0.5);
  const delta = to.minus(eye);
  const len = delta.norm();
  for (let d = 0.3; d < len - 0.3; d += 0.25) {
    const b = bot.blockAt(eye.plus(delta.scaled(d / len)), false);
    if (!b) return false;
    if (!isOpen(b) && !isWater(b)) return false;
  }
  return true;
}

function reaches(bot: Bot, eye: Vec3, water: Vec3): boolean {
  const flat = Math.hypot(water.x + 0.5 - eye.x, water.z + 0.5 - eye.z);
  return flat >= MIN_CAST && flat <= MAX_CAST && eye.y > water.y + 1 && clearThrow(bot, eye, water);
}

export interface FishingSpot {
  stand: Vec3;
  water: Vec3;
}

/** Blocks between a place and the nearest water at that height, 0 = right at the edge; 3 = farther. */
function fromShore(bot: Bot, stand: Vec3, waterY: number): number {
  for (let r = 1; r <= 3; r++)
    for (let dx = -r; dx <= r; dx++)
      for (let dz = -r; dz <= r; dz++)
        if (Math.max(Math.abs(dx), Math.abs(dz)) === r && isWater(bot.blockAt(new Vec3(stand.x + dx, waterY, stand.z + dz), false))) return r - 1;
  return 3;
}

const spotKey = (s: FishingSpot) => `${s.stand}|${s.water}`;

/**
 * Water to cast into and a dry place to stand, or null. The bot's own place wins when it works.
 * Looks at a lot of blocks: call it when the place changes, not before every throw.
 */
export function findSpot(bot: Bot, bad: ReadonlySet<string>, radius = 32): FishingSpot | null {
  const waterId = bot.registry.blocksByName.water?.id;
  if (waterId === undefined) return null;
  const feet = bot.entity.position.floored();
  const surface = bot
    .findBlocks({ matching: waterId, maxDistance: radius, count: 1500 })
    .filter((p) => isOpen(bot.blockAt(p.offset(0, 1, 0), false)))
    .map((p) => ({ p, open: openness((dx, dz) => isWater(bot.blockAt(p.offset(dx, 0, dz), false))) }))
    .filter((w) => w.open >= 9);
  if (!surface.length) return null;
  const here = bot.entity.position.offset(0, EYE, 0);
  const dry = !(bot.entity as { isInWater?: boolean }).isInWater;
  if (dry) {
    const near = surface.filter((w) => Math.hypot(w.p.x + 0.5 - here.x, w.p.z + 0.5 - here.z) <= MAX_CAST).sort((a, b) => b.open - a.open);
    for (const w of near) {
      const spot = { stand: feet, water: w.p };
      // farther back the catch falls short and lies on the edge
      if (!bad.has(spotKey(spot)) && reaches(bot, here, w.p) && fromShore(bot, feet, w.p.y) <= 1) return spot;
    }
  }

  const spots: Array<FishingSpot & { score: number }> = [];
  const seen = new Set<string>();
  surface.sort((a, b) => a.p.distanceTo(feet) - a.open - (b.p.distanceTo(feet) - b.open));
  for (const w of surface.slice(0, 120)) {
    for (let dx = -5; dx <= 5; dx++) {
      for (let dz = -5; dz <= 5; dz++) {
        const flat = Math.hypot(dx, dz);
        if (flat < 2.6 || flat > 5.2) continue;
        for (let dy = 1; dy <= 3; dy++) {
          const stand = w.p.offset(dx, dy, dz);
          const key = `${stand.x},${stand.y},${stand.z}`;
          if (seen.has(key)) continue;
          const ground = bot.blockAt(stand.offset(0, -1, 0), false);
          if (!ground || ground.boundingBox !== "block" || /magma|cactus|campfire|farmland|_leaves$/.test(ground.name)) continue;
          if (!isOpen(bot.blockAt(stand, false)) || !isOpen(bot.blockAt(stand.offset(0, 1, 0), false))) continue;
          if (!clearThrow(bot, stand.offset(0.5, EYE, 0.5), w.p)) continue;
          if (bad.has(spotKey({ stand, water: w.p }))) continue;
          seen.add(key);
          spots.push({ stand, water: w.p, score: stand.distanceTo(feet) - w.open * 0.5 + fromShore(bot, stand, w.p.y) * 6 });
        }
      }
    }
    if (spots.length > 60) break;
  }
  return spots.sort((a, b) => a.score - b.score)[0] ?? null;
}

type Raw = { on(e: string, f: (p: any) => void): void; removeListener(e: string, f: (p: any) => void): void };

type CastResult = "caught" | "nothing" | "missed";

/** One throw: out, wait for the bite, in. */
async function cast(bot: Bot, water: Vec3, token: TaskToken): Promise<CastResult> {
  const client = bot._client as unknown as Raw;
  const bobberType = bot.registry.entitiesByName.fishing_bobber?.id;
  let hook: number | null = null;
  let bite = false;
  let gone = false;
  const onSpawn = (p: { entityId: number; type: number; objectData?: unknown; x: number; y: number; z: number }) => {
    if (hook !== null || p.type !== bobberType) return;
    // objectData is the thrower; several bots may fish next to each other
    if (typeof p.objectData === "number" && p.objectData > 0 ? p.objectData !== bot.entity.id : bot.entity.position.distanceTo(new Vec3(p.x, p.y, p.z)) > 3) return;
    hook = p.entityId;
  };
  const onMeta = (p: { entityId: number; metadata?: unknown }) => {
    if (p.entityId === hook && isBiteMetadata(p.metadata)) bite = true;
  };
  const onGone = (p: { entityIds?: number[]; entityId?: number }) => {
    if (hook !== null && (p.entityIds?.includes(hook) || p.entityId === hook)) gone = true;
  };
  client.on("spawn_entity", onSpawn);
  client.on("entity_metadata", onMeta);
  client.on("entity_destroy", onGone);
  const until = async (done: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end) {
      if (isTokenAborted(token)) return;
      await sleep(50);
    }
  };
  try {
    await easeLookAt(bot, water.offset(0.5, 0.95, 0.5), 25, 12);
    await bot.lookAt(water.offset(0.5, 0.95, 0.5), true);
    await sleep(120);
    if (isTokenAborted(token)) return "nothing";
    bot.activateItem();
    await until(() => hook !== null, 3000);
    if (hook === null) return "missed";
    await sleep(1500);
    const pos = bot.entities[hook]?.position;
    const floats = pos && [0, -1].some((dy) => isWater(bot.blockAt(pos.offset(0, dy * 0.5, 0), false)));
    if (!gone && !floats && !bite) {
      bot.activateItem(); // on land or stuck on an edge
      await until(() => gone, 1500);
      return "missed";
    }
    await until(() => bite || gone, BITE_TIMEOUT_MS);
    if (gone) return "nothing";
    if (bite) await sleep(120 + Math.random() * 250); // nobody reacts at once
    // also when cancelled: do not leave the line in the water
    bot.activateItem();
    await until(() => gone, 1500);
    if (bite) await sleep(900); // the catch flies to the bot
    return bite ? "caught" : "nothing";
  } finally {
    client.removeListener("spawn_entity", onSpawn);
    client.removeListener("entity_metadata", onMeta);
    client.removeListener("entity_destroy", onGone);
  }
}

function online(inst: BotInstance): Bot {
  const bot = inst.bot;
  if (!bot || inst.status !== "online") throw new Error("Bot is offline.");
  return bot;
}

async function holdRod(inst: BotInstance, bot: Bot): Promise<void> {
  const rod = pickRod([...bot.inventory.items()] as Item[], inst.config.inventory.bannedItems);
  if (!rod) throw new Error("No usable fishing rod in the inventory.");
  if (bot.heldItem?.slot !== rod.slot) await bot.equip(rod, "hand");
}

/** Outlives an interruption: after eating or a fight the count goes on where it was. */
export interface FishingState {
  caught: number;
  /** What the bot carried before the first throw. That much stays with it when the catch is stored. */
  own: Record<string, number> | null;
}

export async function runFishing(inst: BotInstance, opts: FishingOpts, state: FishingState, token: TaskToken, report: ProgressFn): Promise<void> {
  let bot = online(inst);
  await holdRod(inst, bot);
  if (!state.own) {
    state.own = {};
    for (const item of bot.inventory.items()) state.own[item.name] = (state.own[item.name] ?? 0) + item.count;
  }
  // Older clients get no "biting" flag; mineflayer reads the splash there.
  const flagged = bot.registry.version[">="]?.("1.16") ?? true;
  const bad = new Set<string>();
  let misses = 0;
  let spot: FishingSpot | null = null;
  const say = (label: string) => report({ done: state.caught, total: opts.count, label });
  const fishing = () => say(opts.count ? `fishing ${state.caught}/${opts.count}` : `fishing, ${state.caught} caught`);
  const giveUpOn = (s: FishingSpot) => {
    bad.add(spotKey(s));
    spot = null;
    misses = 0;
    if (bad.size > 12) throw new Error("The hook does not reach the water from here.");
  };

  while (!opts.count || state.caught < opts.count) {
    stopIfCancelled(token);
    bot = online(inst);
    if (bot.inventory.emptySlotCount() === 0) {
      if (!opts.deposit) throw new Error(`The inventory is full after ${state.caught} catches.`);
      say("storing the catch");
      const stored = await depositToChest(inst, { items: FISHING_LOOT, keepCounts: state.own }, token, (p) => say(p.label ?? "storing the catch"));
      if (!stored.movedTotal) throw new Error(`The inventory is full and the chest took nothing (${state.caught} catches).`);
      spot = null;
      continue;
    }
    // pushed away or walked off: look again
    if (spot && !reaches(bot, bot.entity.position.offset(0, EYE, 0), spot.water)) spot = null;
    if (!spot) {
      say("looking for water");
      const next: FishingSpot | null = findSpot(bot, bad);
      if (!next) throw new Error(bad.size ? "The hook does not reach the water from here." : "No open water within 32 blocks.");
      if (!next.stand.equals(bot.entity.position.floored())) {
        try {
          await runGoto(inst, next.stand.x, next.stand.y, next.stand.z, 1, token, (p) => say(p.label ?? "walking to the water"));
        } catch {
          stopIfCancelled(token);
          giveUpOn(next);
          continue;
        }
        if (!reaches(bot, bot.entity.position.offset(0, EYE, 0), next.water)) {
          giveUpOn(next); // one block off; the next search starts from where it stands now
          continue;
        }
      }
      spot = next;
    }
    await holdRod(inst, bot);
    fishing();
    const result = flagged ? await cast(bot, spot.water, token) : await castOld(bot, spot.water, token);
    if (result === "caught") {
      state.caught++;
      misses = 0;
      fishing();
      stopIfCancelled(token);
      await sleep(300 + Math.random() * 700);
    } else if (result === "missed" && ++misses >= 2) giveUpOn(spot);
  }
}

/** Before 1.16: mineflayer waits for the splash and pulls in by itself. */
async function castOld(bot: Bot, water: Vec3, token: TaskToken): Promise<CastResult> {
  await bot.lookAt(water.offset(0.5, 0.95, 0.5), true);
  const seen: { result?: CastResult } = {};
  void bot.fish().then(
    () => (seen.result ??= "caught"),
    () => (seen.result ??= "missed")
  );
  const end = Date.now() + BITE_TIMEOUT_MS;
  while (!seen.result && !isTokenAborted(token) && Date.now() < end) await sleep(100);
  if (!seen.result) {
    seen.result = "nothing";
    bot.activateItem(); // do not leave the line in the water
  }
  if (seen.result === "caught") await sleep(900);
  return seen.result;
}

export function enqueueFishing(inst: BotInstance, input: { count?: unknown; deposit?: unknown }, priority: number = PRIORITY.USER) {
  const n = Math.floor(Number(input.count ?? 0));
  const opts: FishingOpts = { count: Number.isFinite(n) ? Math.min(100_000, Math.max(0, n)) : 0, deposit: input.deposit !== false && input.deposit !== "false" };
  const state: FishingState = { caught: 0, own: null };
  return inst.tasks.enqueue(
    { type: "fishing", label: opts.count ? `fishing ×${opts.count}` : "fishing (until stopped)", priority, params: { ...opts }, requeueOnPreempt: true },
    () => (token, report) => runFishing(inst, opts, state, token, report)
  );
}
