import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { quickLook } from "../../core/nearestBlocks";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import type { CountMode } from "./index";
import { dive, findSunken } from "./dive";
import { GatherJob } from "./job";
import { boundedOp, digCancelable, partOfBuild } from "../build/place";
import { makeRoomFor } from "../inventory/makeRoom";
import { runGoto } from "../movement";
import { canGetDrop, ensureToolFor, lavaBeside, safeUnder } from "./mine";
import { ringSearch } from "./ringSearch";

interface DropEntityLike {
  id: number;
  name?: string;
  position: Bot["entity"]["position"];
  getDroppedItem?: () => { name?: string } | null;
}

const WOOD_TO_PLANKS: Record<string, string> = {
  oak_planks: "oak_log",
  spruce_planks: "spruce_log",
  birch_planks: "birch_log",
  jungle_planks: "jungle_log",
  acacia_planks: "acacia_log",
  dark_oak_planks: "dark_oak_log",
  mangrove_planks: "mangrove_log",
  cherry_planks: "cherry_log",
  crimson_planks: "crimson_stem",
  warped_planks: "warped_stem",
  bamboo_planks: "bamboo_block"
};

export const DROP_SOURCE_BLOCKS: Record<string, string[]> = {
  coal: ["coal_ore", "deepslate_coal_ore"],
  raw_iron: ["iron_ore", "deepslate_iron_ore"],
  raw_copper: ["copper_ore", "deepslate_copper_ore"],
  raw_gold: ["gold_ore", "deepslate_gold_ore"],
  gold_nugget: ["nether_gold_ore"],
  redstone: ["redstone_ore", "deepslate_redstone_ore"],
  diamond: ["diamond_ore", "deepslate_diamond_ore"],
  emerald: ["emerald_ore", "deepslate_emerald_ore"],
  lapis_lazuli: ["lapis_ore", "deepslate_lapis_ore"],
  quartz: ["nether_quartz_ore"],
  cobblestone: ["stone", "cobblestone"],
  cobbled_deepslate: ["deepslate", "cobbled_deepslate"],
  glowstone_dust: ["glowstone"],
  snowball: ["snow", "snow_block"],
  clay_ball: ["clay"],
  flint: ["gravel"],
  string: ["cobweb"],
  amethyst_shard: ["amethyst_cluster"]
};

/** Comes out of an ore in the rock: raw iron, coal, diamond, or the ore block itself. */
export function isFromOre(name: string): boolean {
  if (name === "gold_nugget") return false; // out of an ingot, unless one is in the nether
  return /_ore$/.test(name) || Boolean(DROP_SOURCE_BLOCKS[name]?.every((block) => /_ore$/.test(block))) || name === "ancient_debris";
}

const RAW_GATHERABLE = new Set([
  "dirt",
  "coarse_dirt",
  "rooted_dirt",
  "mud",
  "sand",
  "red_sand",
  "gravel",
  "clay",
  "netherrack",
  "soul_sand",
  "soul_soil",
  "blackstone",
  "basalt",
  "calcite",
  "tuff",
  "dripstone_block",
  "moss_block",
  "snow_block",
  "ice",
  "packed_ice",
  "blue_ice",
  "obsidian",
  "end_stone",
  "cobblestone",
  "cobbled_deepslate"
]);

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function requireBot(instance: BotInstance): Bot {
  const bot = instance.bot;
  if (!bot || instance.status !== "online") throw new Error("Bot offline");
  return bot;
}

function countNamed(bot: Bot, names: Iterable<string>): number {
  const set = new Set(names);
  return bot.inventory.items().reduce((sum, item) => sum + (set.has(item.name) ? item.count : 0), 0);
}

function totalInventoryCount(bot: Bot): number {
  return bot.inventory.items().reduce((sum, item) => sum + item.count, 0);
}

function isItemEntity(entity: { name?: string } | null | undefined): boolean {
  const n = (entity?.name ?? "").toLowerCase();
  return n === "item" || n === "items" || n === "item_stack";
}

function droppedItemName(entity: unknown, bot?: Bot): string | null {
  const e = entity as {
    getDroppedItem?: () => { name?: string } | null;
    metadata?: unknown[];
    metadataKeys?: Record<string, number>;
  };
  try {
    const n = e.getDroppedItem?.()?.name;
    if (n) return n;
  } catch {
    /* 1.20.5+ fromNotch can throw — fall through to metadata */
  }
  const meta = e.metadata;
  if (!Array.isArray(meta) || !bot) return null;
  const ix = e.metadataKeys?.item ?? 8;
  const slot = meta[ix];
  if (slot && typeof slot === "object" && "name" in slot && typeof (slot as { name?: unknown }).name === "string") {
    return (slot as { name: string }).name;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Item = require("prismarine-item")(bot.version) as {
      fromNotch: (n: unknown) => { name?: string } | null;
    };
    const parsed = Item.fromNotch(slot);
    return parsed?.name ?? null;
  } catch {
    return null;
  }
}

/** diamond from diamond_ore, oak_log from oak_log, unknown name → keep (don't skip). */
export function dropMatchesRequested(dropName: string | null, requested: string | undefined): boolean {
  if (!requested) return true;
  if (!dropName) return true;
  const f = requested.replace(/^minecraft:/, "").toLowerCase();
  const d = dropName.toLowerCase();
  if (d === f) return true;
  if (d.includes(f) || f.includes(d)) return true;
  for (const [item, blocks] of Object.entries(DROP_SOURCE_BLOCKS)) {
    if (d === item && blocks.includes(f)) return true;
    if (f === item && blocks.includes(d)) return true;
  }
  return false;
}

function entityExists(bot: Bot, id: number | undefined): boolean {
  if (id == null) return false;
  return Boolean(bot.entities[id]);
}

type Point = { x: number; y: number; z: number };
type StepWorld = { solid(x: number, y: number, z: number): boolean; hurts(x: number, y: number, z: number): boolean };

const HURTS = /^(lava|flowing_lava|fire|soul_fire|cactus|magma_block|campfire|soul_campfire|sweet_berry_bush|wither_rose|powder_snow|cobweb)$/;

/** The drop lies on something: a falling one would lead the bot over the edge after it. */
export function dropLanded(world: StepWorld, drop: Point): boolean {
  return world.solid(Math.floor(drop.x), Math.floor(drop.y - 0.3), Math.floor(drop.z));
}

/**
 * Walking straight from `me` to `drop` is safe: every column on the way, and half a block past the
 * drop, has a floor at most one block below the feet, and nothing that hurts touches the body.
 */
export function stepIsSafe(world: StepWorld, me: Point, drop: Point): boolean {
  const flat = Math.hypot(drop.x - me.x, drop.z - me.z);
  if (flat === 0) return true;
  const ux = (drop.x - me.x) / flat;
  const uz = (drop.z - me.z) / flat;
  const feet = Math.floor(me.y + 0.01);
  for (let d = 0; d <= flat + 0.5; d += 0.2) {
    const x = me.x + ux * d;
    const z = me.z + uz * d;
    const floor = [feet, feet - 1, feet - 2].some((y) => world.solid(Math.floor(x), y, Math.floor(z)));
    if (!floor && d > 0) return false;
    for (const ox of [-0.31, 0.31]) {
      for (const oz of [-0.31, 0.31]) {
        for (let y = feet - 2; y <= feet + 1; y++) {
          // below a solid block nothing can reach the bot
          if (y === feet - 2 && world.solid(Math.floor(x + ox), feet - 1, Math.floor(z + oz))) continue;
          if (world.hurts(Math.floor(x + ox), y, Math.floor(z + oz))) return false;
        }
      }
    }
  }
  return true;
}

/**
 * The last step: a path ends one block short, and a drop in the hole that was just dug is too low
 * to be picked up from there. Only on safe ground; everything else is left to the pathfinder.
 */
async function stepOnto(bot: Bot, drop: DropEntityLike, token: TaskToken): Promise<void> {
  const until = Date.now() + 900;
  const at = (x: number, y: number, z: number) => bot.blockAt(new Vec3(x, y, z));
  const world: StepWorld = {
    solid: (x, y, z) => at(x, y, z)?.boundingBox === "block",
    // a chunk that is not loaded counts as dangerous
    hurts: (x, y, z) => HURTS.test(at(x, y, z)?.name ?? "lava")
  };
  try {
    bot.setControlState("sprint", false);
    while (!token.cancelled && Date.now() < until && entityExists(bot, drop.id)) {
      const me = bot.entity.position;
      const p = drop.position;
      const flat = Math.hypot(p.x - me.x, p.z - me.z);
      if (flat < 0.35 || flat > 2.2 || p.y < me.y - 1.4 || p.y > me.y + 1.2) break;
      if (!dropLanded(world, p)) {
        bot.setControlState("forward", false);
        await sleep(60);
        continue;
      }
      if (!stepIsSafe(world, me, p)) break;
      await bot.lookAt(p.offset(0, 0.2, 0), true);
      bot.setControlState("forward", true);
      await sleep(60);
    }
  } finally {
    bot.setControlState("forward", false);
  }
}

/**
 * Yerdeki item entity'lerini gerçekten kaybolmain veya inventory artmain kadar takip eder.
 * Eski kod yalnızca targete yürüdüğü for, pickup gerçekleşmese bile başarı sayıyordu.
 */
export async function runSmartCollectDrops(
  instance: BotInstance,
  filter: string | undefined,
  radius: number,
  token: TaskToken,
  report: ProgressFn,
  maxDurationMs = 45_000,
  /** right after a dig: one walk to the drop, no parkour, and no second try when there is no way to it */
  quick = false,
  /** drops this task could not get before: they lie where the bot does not fit, and stay there */
  hopeless?: Set<number>
): Promise<number> {
  const bot = requireBot(instance);
  const normalizedFilter = filter?.replace(/^minecraft:/, "").toLowerCase();
  const startedAt = Date.now();
  const failures = new Map<number, number>();
  let verified = 0;
  let quietPasses = 0;

  while (!token.cancelled && Date.now() - startedAt < maxDurationMs) {
    const drops = (Object.values(bot.entities) as DropEntityLike[]).filter((entity) => {
      if (!entity || !isItemEntity(entity)) return false;
      if (bot.entity.position.distanceTo(entity.position) > radius) return false;
      const name = droppedItemName(entity, bot);
      if (!dropMatchesRequested(name, normalizedFilter)) return false;
      if (hopeless?.has(entity.id)) return false;
      if ((failures.get(entity.id) ?? 0) >= (quick ? 2 : 3)) return false;
      return true;
    });

    if (!drops.length) {
      quietPasses++;
      if (quietPasses >= 2) break;
      await sleep(160);
      continue;
    }
    quietPasses = 0;
    drops.sort(
      (a, b) =>
        bot.entity.position.distanceTo(a.position) - bot.entity.position.distanceTo(b.position)
    );

    const target = drops[0]!;
    const beforeAll = totalInventoryCount(bot);
    const targetName = droppedItemName(target, bot);
    const beforeNamed = targetName ? countNamed(bot, [targetName]) : beforeAll;
    report({
      done: verified,
      total: verified + drops.length,
      label: `Ground items: ${targetName ?? "item"}`
    });

    const dist = bot.entity.position.distanceTo(target.position);
    const gotoTimeout = quick ? 3_500 : Math.max(4_000, Math.min(8_000, 2_500 + dist * 400));
    if (quick) {
      // most drops land a step away; no path search needed for those
      await stepOnto(bot, target, token);
      await sleep(120);
      if (!entityExists(bot, target.id) || totalInventoryCount(bot) > beforeAll) {
        verified++;
        continue;
      }
    }
    try {
      await runGoto(
        instance,
        target.position.x,
        target.position.y,
        target.position.z,
        1,
        token,
        () => {},
        { timeoutMs: gotoTimeout, canDig: false, allowPlace: false, ...(quick ? { parkour: false, nearOnly: true } : {}) }
      );
    } catch {
      failures.set(target.id, (failures.get(target.id) ?? 0) + (quick ? 3 : 1));
      if (!token.cancelled) hopeless?.add(target.id);
      await sleep(120);
      continue;
    }

    // the path ends a block short, too far away to pick anything up
    await stepOnto(bot, target, token);
    const waitUntil = Date.now() + (quick ? 900 : 2_400);
    let picked = false;
    while (!token.cancelled && Date.now() < waitUntil) {
      const afterAll = totalInventoryCount(bot);
      const afterNamed = targetName ? countNamed(bot, [targetName]) : afterAll;
      if (!entityExists(bot, target.id) || afterAll > beforeAll || afterNamed > beforeNamed) {
        picked = true;
        break;
      }
      await sleep(80);
    }

    if (picked) {
      verified++;
      failures.delete(target.id);
    } else {
      failures.set(target.id, (failures.get(target.id) ?? 0) + 1);
      if ((failures.get(target.id) ?? 0) >= (quick ? 2 : 3)) hopeless?.add(target.id);
      // Akıntıda veya blok forde remaining item for biraz farklı açıdan tekrar yaklaş.
      try {
        await runGoto(
          instance,
          target.position.x + 0.35,
          target.position.y,
          target.position.z + 0.35,
          2,
          token,
          () => {},
          { timeoutMs: quick ? 1_500 : 3_500, canDig: false, allowPlace: false, nearOnly: quick }
        );
      } catch {
        // best effort
      }
    }
  }

  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  report({ done: verified, total: verified, label: `Ground items withdrawn: ${verified}` });
  return verified;
}

/** Kazılan bloğun drop'unu, başka işe geçmeden önce toplar. */
export async function collectDropsAfterDig(
  instance: BotInstance,
  filter: string | undefined,
  token: TaskToken,
  quick = false,
  hopeless?: Set<number>
): Promise<void> {
  await sleep(120);
  try {
    await runSmartCollectDrops(instance, filter, 8, token, () => {}, quick ? 9_000 : 14_000, quick, hopeless);
  } catch {
    // Kazma işlemini yalnızca pickup best-effort hatası yüzünden failed sayma.
  }
}

export function directBlockMatcher(requested: string): (name: string) => boolean {
  const dropSources = DROP_SOURCE_BLOCKS[requested];
  if (dropSources) {
    const sourceSet = new Set(dropSources);
    return (name) => name === requested || sourceSet.has(name);
  }
  if (requested === "cobblestone") return (name) => name === "stone" || name === "cobblestone";
  if (requested === "cobbled_deepslate") return (name) => name === "deepslate" || name === "cobbled_deepslate";
  if (requested.endsWith("_wool")) return (name) => name === requested;
  if (requested.endsWith("_concrete")) return (name) => name === requested;
  return (name) => name === requested;
}

function isLikelyCraftedItem(name: string): boolean {
  return (
    name.endsWith("_planks") ||
    name.endsWith("_stairs") ||
    name.endsWith("_slab") ||
    name.endsWith("_wall") ||
    name.endsWith("_fence") ||
    name.endsWith("_fence_gate") ||
    name.endsWith("_door") ||
    name.endsWith("_trapdoor") ||
    name.endsWith("_button") ||
    name.endsWith("_pressure_plate") ||
    name.endsWith("_sign") ||
    name.endsWith("_hanging_sign") ||
    name.endsWith("_carpet") ||
    name.endsWith("_bricks") ||
    name.endsWith("_tiles") ||
    name === "stick" ||
    name === "ladder" ||
    name === "barrel" ||
    name === "lantern" ||
    name === "soul_lantern" ||
    name === "crafting_table" ||
    name === "furnace" ||
    name === "decorated_pot"
  );
}

/**
 * Build malzemesi for mantıklı kaynak çözümü.
 * - species planks yalnızca aynı species log/stem kullanır
 * - craftable sonuçlar doğrudan worldda aranmak yerine recipe zincirine gider
 * - doğrudan blok araması `includes` değil kesin isim eşleşmesidir
 */
export async function runSmartCollectBlock(
  instance: BotInstance,
  name: string,
  amount: number,
  token: TaskToken,
  report: ProgressFn,
  countMode: CountMode = "add",
  job?: GatherJob
): Promise<void> {
  const bot = requireBot(instance);
  const requested = name.replace(/^minecraft:/, "");
  const have = () => requested === "log"
    ? bot.inventory.items().reduce((sum, item) => sum + ((item.name.endsWith("_log") || item.name.endsWith("_stem")) ? item.count : 0), 0)
    : countNamed(bot, [requested]);
  const start = have();
  const asked = countMode === "add"
    ? start + Math.max(1, Math.floor(amount))
    : Math.max(1, Math.floor(amount));
  const target = job?.target(start, asked) ?? asked;

  if (requested.endsWith("_log") || requested.endsWith("_stem") || requested === "log") {
    await instance.gather.runCollectWood(
      target,
      requested === "log" ? undefined : requested,
      token,
      report,
      "target",
      job
    );
    return;
  }

  const rawWood = WOOD_TO_PLANKS[requested];
  if (rawWood) {
    const missingPlanks = Math.max(0, target - have());
    if (!missingPlanks) return;
    const rawHave = countNamed(bot, [rawWood]);
    const rawTarget = rawHave + Math.ceil(missingPlanks / 4);
    report({ done: have(), total: target, label: `${requested} for ${rawWood} searching` });
    if (rawWood === "bamboo_block") {
      await runDirectWorldGather(instance, rawWood, rawTarget, token, report);
    } else {
      await instance.gather.runCollectWood(rawTarget, rawWood, token, report, "target", job && new GatherJob());
    }
    await instance.craft.runCraftInline(requested, target, token, report);
    return;
  }

  if (isFromOre(requested)) {
    // veins lie in the rock: the miner digs its way to them and stays away from lava
    const missing = target - have();
    if (missing > 0) await instance.gather.runMine(requested, missing, "legit", token, report, "add", job && new GatherJob());
    return;
  }

  if (instance.craft.canCraft(requested) || isLikelyCraftedItem(requested)) {
    try {
      await instance.craft.runCraftInline(requested, target, token, report);
      if (have() >= target) return;
    } catch {
      // Tarif/ham madde zinciri çözülemezse aşağıda kesin blok aramasına düşer.
    }
  }

  await runDirectWorldGather(instance, requested, target, token, report, job);
}

/**
 * Palette-safe matcher for Mineflayer findBlock/findBlocks.
 * Mineflayer's isBlockInSection evaluates matching() on palette blocks where
 * block.position is null before scanning positioned world blocks.
 */
export function makeDirectGatherMatcher(
  matcher: (name: string) => boolean,
  skipped: ReadonlySet<string>
): (block: { name?: string; position?: { x: number; y: number; z: number } | null } | null | undefined) => boolean {
  return (block) => {
    if (!block || !block.name || !matcher(block.name)) return false;
    if (!block.position) return true;
    return !skipped.has(
      `${Math.floor(block.position.x)},${Math.floor(block.position.y)},${Math.floor(block.position.z)}`
    );
  };
}

interface GatherBlockLike {
  name?: string;
  boundingBox?: string;
  position?: { x: number; y: number; z: number } | null;
}

/**
 * Open on top or on a side. A buried block can be dug too, but its drop stays in the hole under
 * the blocks the bot stands on.
 */
export function isOpenBlock(
  block: GatherBlockLike | null | undefined,
  blockAt: LookAt,
  wet: Wet = "any"
): boolean {
  const p = block?.position;
  if (!p) return false;
  return OPEN_CELLS.some(([dx, dy, dz]) => isOpenCell(blockAt, p.x + dx, p.y + dy, p.z + dz, wet));
}

type LookAt = (x: number, y: number, z: number) => GatherBlockLike | null | undefined;
/** How much water may be in front of a block: none, a layer the bot can stand in, or a whole lake. */
type Wet = "dry" | "shallow" | "any";
const isWet = (b: GatherBlockLike | null | undefined) => /water|lava|kelp|seagrass|bubble_column/.test(b?.name ?? "");

/** Water counts as open too, but digging in it takes five times as long, and a swimming bot does not get down to the drop. */
function isOpenCell(blockAt: LookAt, x: number, y: number, z: number, wet: Wet): boolean {
  const b = blockAt(x, y, z);
  if (b?.boundingBox !== "empty") return false;
  if (wet === "any" || !isWet(b)) return true;
  return wet === "shallow" && !/lava/.test(b.name ?? "") && !isWet(blockAt(x, y + 1, z));
}

const OPEN_CELLS = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as const;

/**
 * An open block the bot can walk up to without digging: near its own height, or under the open
 * sky. A block in a cave below is open too, but there is no way down to it.
 */
export function isWithinWalk(
  block: GatherBlockLike | null | undefined,
  feetY: number,
  blockAt: (x: number, y: number, z: number) => GatherBlockLike | null | undefined,
  wet: Wet = "any"
): boolean {
  const p = block?.position;
  if (!p || !isOpenBlock(block, blockAt, wet)) return false;
  if (Math.abs(p.y - feetY) <= 3) return true;
  const covers = (b: GatherBlockLike | null | undefined) =>
    b?.boundingBox === "block" && !/(_leaves|_log|_wood|_stem)$/.test(b.name ?? "");
  return OPEN_CELLS.some(([dx, dy, dz]) => {
    if (!isOpenCell(blockAt, p.x + dx, p.y + dy, p.z + dz, wet)) return false;
    for (let up = 1; up <= 24; up++) if (covers(blockAt(p.x + dx, p.y + dy + up, p.z + dz))) return false;
    return true;
  });
}

/**
 * What falls out of this block ends up where the bot can pick it up: beside or on a place it can
 * stand on. Dug out of the foot of a wall, the drop lies in a hole one block high, out of reach.
 * From `feetY` one step up, the way down into a hole needs a third free block for the head.
 */
export function dropWithinReach(
  block: GatherBlockLike | null | undefined,
  blockAt: (x: number, y: number, z: number) => GatherBlockLike | null | undefined,
  feetY = -Infinity
): boolean {
  const p = block?.position;
  if (!p) return false;
  const open = (x: number, y: number, z: number) => (x === p.x && y === p.y && z === p.z) || blockAt(x, y, z)?.boundingBox === "empty";
  const stand = (x: number, y: number, z: number) => open(x, y, z) && !HURTS.test(blockAt(x, y, z)?.name ?? "");
  let y = p.y;
  while (y > p.y - 4 && open(p.x, y - 1, p.z)) y--;
  if (y === p.y - 4) return false;
  for (let dx = -1; dx <= 1; dx++)
    for (let dz = -1; dz <= 1; dz++)
      // from one block above, a drop in the hole beside the feet is out of reach
      for (const dy of [0, -1]) {
        const [x, fy, z] = [p.x + dx, y + dy, p.z + dz];
        if (stand(x, fy, z) && stand(x, fy + 1, z) && (fy >= feetY || open(x, fy + 2, z)) && blockAt(x, fy - 1, z)?.boundingBox === "block" && !(x === p.x && fy - 1 === p.y && z === p.z)) return true;
      }
  return false;
}

/** Ground as the world makes it: what a bot stuck in its own pit may dig through to get out. */
export function isNaturalGround(name: string): boolean {
  return /^(dirt|grass_block|coarse_dirt|rooted_dirt|podzol|mycelium|stone|granite|diorite|andesite|deepslate|tuff|sand|red_sand|gravel|clay|snow|snow_block|netherrack|end_stone)$/.test(name);
}

/** The next block is often right here: no way to plan, no turning round first. */
function atArm(bot: Bot, block: { position: { x: number; y: number; z: number } }): boolean {
  const e = bot.entity as typeof bot.entity & { isInWater?: boolean };
  if (!e.onGround || e.isInWater) return false;
  const c = new Vec3(block.position.x + 0.5, block.position.y + 0.5, block.position.z + 0.5);
  if (e.position.offset(0, 1.62, 0).distanceTo(c) > 4) return false;
  return bot.canSeeBlock(block as never);
}

/** So many blocks are dug from one place before the bot goes and picks up what fell. */
const AT_ONCE = 5;

async function runDirectWorldGather(
  instance: BotInstance,
  requested: string,
  target: number,
  token: TaskToken,
  report: ProgressFn,
  job?: GatherJob
): Promise<void> {
  const bot = requireBot(instance);
  const matcher = directBlockMatcher(requested);
  const countHave = () => {
    if (requested === "cobblestone") return countNamed(bot, ["cobblestone"]);
    if (requested === "cobbled_deepslate") return countNamed(bot, ["cobbled_deepslate"]);
    return countNamed(bot, [requested]);
  };

  let got = countHave();
  report({ done: Math.min(got, target), total: target, label: `${requested} ${got}/${target}` });
  let noProgress = 0;
  const skipped = new Set<string>();
  const direct = makeDirectGatherMatcher(matcher, skipped);
  const matchCandidate: typeof direct = (block) => direct(block) && !partOfBuild(bot, block);
  const at = (x: number, y: number, z: number) => bot.blockAt(new Vec3(x, y, z), false);
  /** Lava would run out over the bot, or the ground under its feet would be gone. */
  const harmless = (p: { x: number; y: number; z: number }, look: Parameters<typeof lavaBeside>[0] = at) => {
    if (lavaBeside(look, p)) return false;
    const e = bot.entity.position;
    return !(p.y < e.y && Math.abs(e.x - p.x - 0.5) < 0.8 && Math.abs(e.z - p.z - 0.5) < 0.8) || safeUnder(look, p);
  };
  /** drops that could not be reached, for the whole task */
  const hopeless = new Set<number>();
  /**
   * The bottom of a lake comes only after a look around, see lastResort. What stands in shallow
   * water is noted on the way, for when nothing dry is in reach.
   */
  const walkable = (maxDistance: number) => {
    const look = quickLook(bot);
    const feetY = Math.floor(bot.entity.position.y);
    const wet: { position: Vec3; d: number }[] = [];
    const near = search(maxDistance, 48, (x, y, z) => {
      const position = { x, y, z };
      if (!isWithinWalk({ position }, feetY, look, "shallow") || !harmless(position, look)) return false;
      if (isWithinWalk({ position }, feetY, look, "dry")) return true;
      const p = new Vec3(x, y, z);
      if (matchCandidate({ name: look(x, y, z)?.name, position: p })) wet.push({ position: p, d: p.distanceTo(bot.entity.position) });
      return false;
    });
    const all = near.length ? near : wet.sort((a, b) => a.d - b.d).slice(0, 48).map((w) => w.position);
    // nearest first; one whose drop the bot can get may lie a little farther away
    const best = all.find((p) => dropWithinReach({ position: p }, look, Math.floor(bot.entity.position.y + 0.01))) ?? all[0];
    return best ? bot.blockAt(best) : null;
  };
  const search = (maxDistance: number, count: number, cell: (x: number, y: number, z: number) => boolean) =>
    bot.findBlocks({ matching: matchCandidate, maxDistance, count, cell } as never);
  /** then any open block, and a buried one only when there is no other */
  const lastResort = () => {
    const look = quickLook(bot);
    const p =
      search(32, 1, (x, y, z) => isOpenBlock({ position: { x, y, z } }, look) && harmless({ x, y, z }, look))[0] ??
      search(32, 1, (x, y, z) => harmless({ x, y, z }, look))[0];
    return p ? bot.blockAt(p) : null;
  };
  let canDive = true;
  /** One on the bottom of a lake or a river that a dive reaches. */
  const sunken = () => {
    const spot = canDive ? findSunken(bot, matchCandidate as never) : null;
    return spot && canGetDrop(bot, spot.block) ? spot : null;
  };
  const equipFor = async (block: unknown) => {
    const toolBot = bot as unknown as { tool?: { equipForBlock(block: unknown): Promise<void> }; loadPlugin(plugin: unknown): void };
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      if (!toolBot.tool) toolBot.loadPlugin(require("mineflayer-tool").plugin);
      await toolBot.tool?.equipForBlock(block);
    } catch {
      // optional plugin
    }
  };
  const digNow = async (live: NonNullable<ReturnType<Bot["blockAt"]>>) => {
    await equipFor(live);
    const wait = typeof bot.digTime === "function" ? bot.digTime(live) : 1_000;
    const ms = Math.max(3_000, Math.min(12_000, (Number.isFinite(wait) ? wait : 1_000) + 3_500));
    await boundedOp(digCancelable(bot, live, token), token, ms, `dig ${live.name}`, () => {
      try {
        (bot as unknown as { stopDigging?(): void }).stopDigging?.();
      } catch {
        /* */
      }
    });
  };
  /**
   * The next block the bot can dig from where it stands. One step down at most: from a deeper hole it
   * would not get the drop.
   */
  const alsoInReach = () => {
    if (!bot.entity?.onGround) return null;
    const next = walkable(5);
    if (!next || next.position.y < Math.floor(bot.entity.position.y + 0.01) - 1) return null;
    return atArm(bot, next) && canGetDrop(bot, next) && bot.canDigBlock(next) && dropWithinReach(next, at, Math.floor(bot.entity.position.y + 0.01)) ? next : null;
  };
  let searched = false;
  let noWay = 0;
  /** Blocks next to one that could not be reached are out of reach too. */
  const skipAround = (p: { x: number; y: number; z: number }) => {
    for (let dx = -2; dx <= 2; dx++)
      for (let dy = -2; dy <= 2; dy++)
        for (let dz = -2; dz <= 2; dz++)
          skipped.add(`${Math.floor(p.x) + dx},${Math.floor(p.y) + dy},${Math.floor(p.z) + dz}`);
  };

  /** Eight tries here brought nothing: that is this spot, not the world. Three other places get a chance. */
  let moves = 0;
  const giveUp = async (why: string) => {
    if (noProgress < 8) return;
    if (moves++ >= 3) throw new Error(`${requested}: ${why}`);
    const from = bot.entity.position.clone();
    const found = await ringSearch(instance, token, report, {
      step: 24,
      maxRadius: 72,
      surfaceTravel: true,
      movement: { canDig: false, allowPlace: false, parkour: true, timeoutMs: 30_000 },
      probe: () => bot.entity.position.distanceTo(from) > 12 && Boolean(walkable(20) ?? sunken())
    });
    if (!found) throw new Error(`${requested}: ${why}`);
    noProgress = 0;
    noWay = 0;
  };

  while (got < target && !token.cancelled) {
    if (job) {
      await makeRoomFor(instance, (n) => n === requested, token, report);
      got = countHave();
      target = job.target(got, target);
      if (got >= target) break;
    }
    let block = walkable(32);
    if (!block) {
      const spot = sunken();
      if (spot) {
        const came = await dive(instance, spot, { item: requested, matching: matchCandidate as never, have: countHave, target, equip: equipFor }, token, (label) =>
          report({ done: Math.min(got, target), total: target, label })
        ).catch((e) => {
          if (token.cancelled) throw e;
          instance.getLogger().debug("Gather", `dive: ${e instanceof Error ? e.message : String(e)}`);
          return 0;
        });
        if (token.cancelled) throw new Error(token.reason ?? "cancelled");
        got = countHave();
        report({ done: Math.min(got, target), total: target, label: `${requested} ${got}/${target}` });
        if (came > 0) {
          noProgress = 0;
          continue;
        }
        // one dive that brought nothing says little about the rest of the lake
        const { x, y, z } = spot.block.position;
        if (noProgress % 2) skipAround(spot.block.position);
        else skipped.add(`${x},${y},${z}`);
        if (++noProgress >= 4) canDive = false;
        continue;
      }
    }
    block ??= searched ? lastResort() : null;
    if (!block) {
      const again = searched;
      searched = true;
      const found = await ringSearch(instance, token, report, {
        step: RAW_GATHERABLE.has(requested) ? 24 : 28,
        // with a harder block at hand, a short look around is enough
        maxRadius: !again && lastResort() ? 48 : RAW_GATHERABLE.has(requested) ? 96 : 112,
        surfaceTravel: true,
        movement: { canDig: false, allowPlace: false, parkour: true, timeoutMs: 45_000 },
        // clay lies under water nearly always: who looks for it on land only walks past rivers full of it
        probe: () => Boolean(walkable(20) ?? sunken())
      });
      block = walkable(32);
      if (!block && sunken()) continue;
      block ??= lastResort();
      if (!block && (!found || again)) {
        throw new Error(`${requested} not found nearby (use Mine for underground ores)`);
      }
    }
    if (!block) continue;
    if (!canGetDrop(bot, block)) {
      await ensureToolFor(instance, bot, block, token, report);
      got = countHave(); // stone dug for the tool counts too
      continue;
    }

    const key = `${Math.floor(block.position.x)},${Math.floor(block.position.y)},${Math.floor(block.position.z)}`;
    const before = got;
    const startedAt = Date.now();
    let walked = 0;
    let dug = 0;
    const feetY = Math.floor(bot.entity.position.y);
    const standY =
      Math.abs(block.position.y - feetY) <= 2 || isWithinWalk(block, feetY, at) ? block.position.y : feetY;
    try {
      if (!atArm(bot, block)) await runGoto(instance, block.position.x, standY, block.position.z, 3, token, () => {}, {
        canDig: false,
        allowPlace: false,
        parkour: true,
        timeoutMs: 30_000,
        // many blocks to choose from: the next one is cheaper than a long search for this one
        nearOnly: noWay < 3,
        // no way to three in a row: the bot sits in a pit it dug, let it dig itself out
        ...(noWay >= 3 && instance.config.movement.canDig !== false ? { breakOnly: isNaturalGround } : {})
      });
      noWay = 0;
      walked = Date.now() - startedAt;
    } catch {
      noWay++;
      skipAround(block.position);
      noProgress++;
      await giveUp("no reachable block nearby");
      continue;
    }
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");

    const live = bot.blockAt(block.position);
    if (!live || !matcher(live.name) || !bot.canDigBlock(live) || !harmless(live.position)) {
      skipped.add(key);
      noProgress++;
      await giveUp("no diggable target found");
      continue;
    }

    try {
      await digNow(live);
      for (let n = 1; n < AT_ONCE && got + n < target && !token.cancelled; n++) {
        const next = alsoInReach();
        if (!next) break;
        try {
          await digNow(next);
        } catch {
          if (!token.cancelled) skipped.add(`${next.position.x},${next.position.y},${next.position.z}`);
          break;
        }
      }
      dug = Date.now() - startedAt - walked;
      await collectDropsAfterDig(instance, requested, token, true, hopeless);
    } catch (error) {
      instance.getLogger().debug("Gather", `${live.name} ${key} not dug — walk ${walked} ms, ${error instanceof Error ? error.message : String(error)}`);
      skipped.add(key);
      noProgress++;
      await giveUp(`could not dig: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }

    got = countHave();
    instance
      .getLogger()
      .debug("Gather", `${live.name} ${key} ${got > before ? `+${got - before}` : "no drop"} — walk ${walked}, dig ${dug}, pick up ${Date.now() - startedAt - walked - dug} ms`);
    noProgress = got > before ? 0 : noProgress + 1;
    // the drop fell where the bot cannot get it, down a slope for example: dig somewhere else
    if (got <= before) skipAround(block.position);
    report({ done: Math.min(got, target), total: target, label: `${requested} ${got}/${target}` });
    if (got > before) moves = 0;
    await giveUp("dug but drop did not enter inventory");
  }

  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
}
