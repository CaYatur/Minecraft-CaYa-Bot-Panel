import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import { boundedOp, digCancelable, partOfBuild } from "../build/place";
import type { GatherJob } from "./job";
import { makeRoomFor } from "../inventory/makeRoom";
import { runGoto } from "../movement";
import { ringSearch } from "./ringSearch";
import { runSmartCollectDrops } from "./smartGather";

type Pos = { x: number; y: number; z: number };
type LookAt = (x: number, y: number, z: number) => { name: string; boundingBox?: string } | null | undefined;

const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
/** So many ores in a row without a way to them or without a drop: more of the same will not help. */
const MAX_MISSES = 10;

export function normalizeOreName(ore: string): string {
  return ore
    .replace(/^minecraft:/, "")
    .replace(/^deepslate_/, "")
    .replace(/_ore$/, "")
    .replace(/^raw_/, "")
    .replace(/_ingot$/, "");
}

export function oreVariants(ore: string): string[] {
  const o = normalizeOreName(ore);
  if (o === "nether_gold") return ["nether_gold_ore"];
  // called quartz_ore before 1.13, and a lit ore is another block there
  if (o === "quartz") return ["nether_quartz_ore", "quartz_ore"];
  if (o === "ancient_debris") return ["ancient_debris"];
  if (o === "lapis_lazuli") return ["lapis_ore", "deepslate_lapis_ore"];
  if (o === "redstone") return ["redstone_ore", "deepslate_redstone_ore", "lit_redstone_ore"];
  return [`${o}_ore`, `deepslate_${o}_ore`];
}

export function oreInventoryNames(ore: string): Set<string> {
  const o = normalizeOreName(ore);
  if (o === "ancient_debris") return new Set(["ancient_debris", "netherite_scrap", "netherite_ingot"]);
  if (o === "quartz") return new Set(["quartz", "nether_quartz_ore", "quartz_ore"]);
  if (o === "nether_gold") return new Set(["gold_nugget", "nether_gold_ore"]);
  if (o === "lapis" || o === "lapis_lazuli") {
    return new Set(["lapis_lazuli", "lapis_ore", "deepslate_lapis_ore", "lapis_block"]);
  }
  if (["iron", "gold", "copper"].includes(o)) {
    return new Set([`raw_${o}`, `${o}_ingot`, `${o}_ore`, `deepslate_${o}_ore`, `raw_${o}_block`]);
  }
  if (["diamond", "emerald", "coal", "redstone"].includes(o)) {
    return new Set([o, `${o}_ore`, `deepslate_${o}_ore`, `${o}_block`]);
  }
  return new Set([o, `${o}_ore`, `deepslate_${o}_ore`, `raw_${o}`, `${o}_ingot`]);
}

export function lavaBeside(at: LookAt, p: Pos): boolean {
  return SIDES.some(([x, y, z]) => /lava/.test(at(p.x + x, p.y + y, p.z + z)?.name ?? ""));
}

/** Would whoever stands on this block fall far, or into something that burns, once it is gone? */
export function safeUnder(at: LookAt, p: Pos): boolean {
  for (let d = 1; d <= 3; d++) {
    const b = at(p.x, p.y - d, p.z);
    if (/lava|magma|cactus|fire/.test(b?.name ?? "")) return false;
    if ((b as { boundingBox?: string } | null)?.boundingBox === "block" || /water/.test(b?.name ?? "")) return true;
  }
  return false;
}

/** A side of it is free, so it can be dug from where the bot stands; a buried one needs a tunnel up to it. */
export function hasOpenSide(at: LookAt, p: Pos): boolean {
  return SIDES.some(([x, y, z]) => at(p.x + x, p.y + y, p.z + z)?.boundingBox === "empty");
}

const keyOf = (p: Pos) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

/** Something in the inventory gets a drop out of this block. A diamond ore dug with stone is lost. */
export function canGetDrop(bot: Pick<Bot, "inventory">, block: Pick<Block, "canHarvest">): boolean {
  return block.canHarvest(null) || bot.inventory.items().some((i) => block.canHarvest(i.type));
}

/**
 * The cheapest tool that gets a drop out of this block and that the bot may make by itself: of wood
 * or stone, or of iron it already has. Null when there is none.
 */
export function toolToMake(bot: Pick<Bot, "inventory" | "registry">, block: Pick<Block, "canHarvest">, banned: readonly string[]): string | null {
  const ingots = bot.inventory.items().reduce((n, i) => n + (i.name === "iron_ingot" ? i.count : 0), 0);
  for (const material of ingots >= 3 ? ["wooden", "stone", "iron"] : ["wooden", "stone"])
    for (const kind of ["pickaxe", "shovel"]) {
      const name = `${material}_${kind}`;
      const id = bot.registry.itemsByName[name]?.id;
      if (id !== undefined && !banned.includes(name) && block.canHarvest(id)) return name;
    }
  return null;
}

/** Makes the tool a block needs when the bot has none. By hand a stone breaks too, but gives nothing. */
export async function ensureToolFor(instance: BotInstance, bot: Bot, block: Block, token: TaskToken, report: ProgressFn): Promise<void> {
  if (canGetDrop(bot, block)) return;
  const tool = toolToMake(bot, block, instance.config.inventory.bannedItems);
  if (!tool) throw new Error(`${block.name} needs a better tool than the bot has`);
  instance.getLogger().info(`${block.name} needs a ${tool}: making one`);
  try {
    await instance.craft.runCraftInline(tool, 1, token, report);
  } catch (error) {
    if (token.cancelled) throw error;
    throw new Error(`${block.name} needs a ${tool}, and none could be made: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function runMine(
  instance: BotInstance,
  ore: string,
  amount: number,
  mode: "legit" | "utility",
  token: TaskToken,
  report: ProgressFn,
  countMode: "add" | "target",
  job?: GatherJob
): Promise<void> {
  const bot = instance.bot;
  if (!bot || instance.status !== "online") throw new Error("Bot offline");
  const log = instance.getLogger();
  const oreName = normalizeOreName(ore);
  const blockNames = new Set(oreVariants(oreName));
  const inventoryNames = oreInventoryNames(oreName);
  const dropFilter = oreName === "nether_gold" ? "gold" : oreName;
  const countNow = () => bot.inventory.items().reduce((n, i) => n + (inventoryNames.has(i.name) ? i.count : 0), 0);
  const at: LookAt = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
  const start = countNow();
  const asked = countMode === "add" ? start + Math.max(1, amount) : Math.max(1, amount);
  let target = job?.target(start, asked) ?? asked;
  const wanted = Math.max(0, target - start);
  let got = start;
  report({ done: 0, total: wanted, label: `${oreName}: inventory ${start}, target ${target}` });
  if (got >= target) return;

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const toolPlugin = require("mineflayer-tool").plugin;
    if (!(bot as unknown as { tool?: unknown }).tool) bot.loadPlugin(toolPlugin);
  } catch {
    /* optional */
  }

  const skipped = new Set<string>();
  const hopeless = new Set<number>();
  let byLava = 0;
  const find = (from: Bot, maxDistance: number) =>
    from.findBlock({
      matching: (b: Block) => blockNames.has(b.name) && (!b.position || !skipped.has(keyOf(b.position))) && !partOfBuild(from, b),
      maxDistance,
      useExtraInfo: (b: Block) => {
        if (!lavaBeside(at, b.position)) return true;
        byLava++;
        return false;
      }
    } as never);
  const mayDig = instance.config.movement.canDig !== false;
  const checkCancel = () => {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  };

  let misses = 0;
  let lastProblem = "";
  while (got < target) {
    checkCancel();
    if (job) {
      await makeRoomFor(instance, (n) => inventoryNames.has(n), token, report);
      got = countNow();
      target = job.target(got, target);
      if (got >= target) break;
    }
    byLava = 0;
    let block = find(bot, mode === "utility" ? 64 : 32);
    if (!block && mode === "legit") {
      const found = await ringSearch(instance, token, report, {
        step: 20,
        maxRadius: 96,
        movement: { canDig: true, allowPlace: true, parkour: true, timeoutMs: 60_000 },
        probe: (from) => Boolean(find(from, 18))
      });
      if (found) block = find(bot, 36);
    }
    if (!block) {
      throw new Error(byLava ? `${oreName}: the only ore left here is next to lava` : lastProblem || `${oreName} ore not found`);
    }
    if (!canGetDrop(bot, block)) {
      await ensureToolFor(instance, bot, block, token, report);
      continue; // it may stand somewhere else now
    }

    const pos = block.position.clone();
    try {
      const open = hasOpenSide(at, pos);
      if (!open || bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.6 || !bot.canDigBlock(block)) {
        // up to a buried one the way goes through the rock, then its drop falls in front of the bot
        await runGoto(instance, pos.x, pos.y, pos.z, open ? 3 : 1, token, () => {}, {
          canDig: true,
          allowPlace: true,
          parkour: true,
          timeoutMs: 90_000
        });
      }
      checkCancel();
      const live = bot.blockAt(pos);
      if (live && blockNames.has(live.name)) await digOre(instance, bot, live, token); // else dug on the way
      await pickUp(instance, bot, pos, dropFilter, mayDig, () => countNow() > got, token, hopeless);
    } catch (error) {
      checkCancel();
      if (instance.bot !== bot || instance.status !== "online") throw error;
      lastProblem = `${oreName}: ${error instanceof Error ? error.message : String(error)}`;
      log.debug("Mine", `${block.name} ${keyOf(pos)} left out — ${lastProblem}`);
    }
    checkCancel();

    const now = countNow();
    if (now > got) misses = 0;
    else {
      skipped.add(keyOf(pos));
      if (++misses >= MAX_MISSES) throw new Error(lastProblem || `${oreName}: dug but the drops could not be reached`);
    }
    got = now;
    report({
      done: Math.min(Math.max(0, got - start), wanted),
      total: wanted,
      label: `${oreName} +${Math.max(0, got - start)}/${wanted} · inventory ${got}/${target}`
    });
  }
  log.success(`Madencilik done: ${oreName} +${got - start} (inventory ${got})`);
}

async function digOre(instance: BotInstance, bot: Bot, block: Block, token: TaskToken): Promise<void> {
  const tools = bot as unknown as { tool?: { equipForBlock(block: unknown, o?: object): Promise<void> } };
  try {
    if (tools.tool) await boundedOp(tools.tool.equipForBlock(block, { requireHarvest: true }), null, 3_000, "equip tool");
  } catch {
    /* checked below */
  }
  const held = bot.heldItem;
  if (held && instance.config.inventory.bannedItems.includes(held.name)) throw new Error(`Held tool is banned: ${held.name}`);
  if (!block.canHarvest(held?.type ?? null)) throw new Error(`${block.name} needs a better pickaxe than the bot has`);
  if (!bot.canDigBlock(block)) throw new Error(`${block.name} cannot dig from this position`);
  const wait = bot.digTime(block);
  const ms = Math.max(3_000, Math.min(20_000, (Number.isFinite(wait) ? wait : 1_000) + 3_500));
  await boundedOp(digCancelable(bot, block, token), token, ms, `dig ${block.name}`, () => {
    try {
      bot.stopDigging();
    } catch {
      /* */
    }
  });
}

/** First what lies within reach; a drop in a hole too low to walk into is dug free. */
async function pickUp(
  instance: BotInstance,
  bot: Bot,
  pos: Vec3,
  filter: string,
  mayDig: boolean,
  done: () => boolean,
  token: TaskToken,
  hopeless: Set<number>
): Promise<void> {
  await new Promise((r) => setTimeout(r, 120));
  const out = new Set(hopeless);
  await runSmartCollectDrops(instance, filter, 8, token, () => {}, 9_000, true, out);
  const left = [...out].filter((id) => !hopeless.has(id) && bot.entities[id]);
  if (done() || !mayDig || !left.length) return;
  for (const id of left) {
    const drop = bot.entities[id];
    if (!drop || drop.position.distanceTo(pos) > 6) continue;
    try {
      await runGoto(instance, Math.floor(drop.position.x), Math.floor(drop.position.y), Math.floor(drop.position.z), 1, token, () => {}, {
        canDig: true,
        allowPlace: true,
        parkour: false,
        nearOnly: true,
        timeoutMs: 15_000
      });
      await runSmartCollectDrops(instance, filter, 3, token, () => {}, 5_000, true, new Set(hopeless));
    } catch {
      /* the next one */
    }
    if (bot.entities[id]) hopeless.add(id);
  }
}
