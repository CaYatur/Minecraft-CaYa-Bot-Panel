import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { BotInstance } from "../../core/BotInstance";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import { runGoto } from "../movement";
import { withdrawBuildMaterials } from "../build/storage";
import { equipBestToolForBlock } from "../build/tools";
import { digCancelable, partOfBuild } from "../build/place";
import { directBlockMatcher, isFromOre, isNaturalGround } from "../gather/smartGather";
import { bake, burns, fuelsOf, openOven } from "./furnace";
import { portableSpots } from "./portable";
import type { CraftPlanStep } from "./index";

interface RecipeDelta {
  id: number;
  count: number;
}

interface RecipeLike {
  delta?: RecipeDelta[];
  result?: { id?: number; count?: number; name?: string };
  requiresTable?: boolean;
  inShape?: unknown[][];
  ingredients?: unknown[];
}

interface SmartCraftContext {
  instance: BotInstance;
  bot: Bot;
  token: TaskToken;
  report: ProgressFn;
  stack: Set<string>;
  stepsDone: number;
  /** ingredients already set aside for a parent recipe — a child recipe should use something else if it can */
  reserved: Map<string, number>;
  portableTable?: { x: number; y: number; z: number };
  portableFurnace?: { x: number; y: number; z: number };
}

const MAX_DEPTH = 12;
/** pause between two crafts so the server's slot updates arrive */
const CRAFT_SETTLE_MS = 120;

const SMELT_INPUTS: Record<string, string[]> = {
  stone: ["cobblestone"],
  smooth_stone: ["stone"],
  glass: ["sand", "red_sand"],
  iron_ingot: ["raw_iron", "iron_ore", "deepslate_iron_ore"],
  gold_ingot: ["raw_gold", "gold_ore", "deepslate_gold_ore", "nether_gold_ore"],
  copper_ingot: ["raw_copper", "copper_ore", "deepslate_copper_ore"],
  brick: ["clay_ball"],
  nether_brick: ["netherrack"],
  charcoal: ["oak_log", "spruce_log", "birch_log", "jungle_log", "acacia_log", "dark_oak_log"]
};

const KNOWN_CRAFTED_SUFFIXES = [
  "_planks",
  "_stairs",
  "_slab",
  "_wall",
  "_fence",
  "_fence_gate",
  "_door",
  "_trapdoor",
  "_button",
  "_pressure_plate",
  "_sign",
  "_hanging_sign",
  "_carpet",
  "_bricks",
  "_tiles"
];

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function normalize(name: string) {
  return name.replace(/^minecraft:/, "");
}

function requireBot(instance: BotInstance): Bot {
  const bot = instance.bot;
  if (!bot || instance.status !== "online") throw new Error("Bot offline");
  return bot;
}

function countItem(bot: Bot, name: string): number {
  return bot.inventory.items().reduce((sum, item) => sum + (item.name === name ? item.count : 0), 0);
}

function extractRawIngredientId(entry: unknown): { id: number; count: number } | null {
  if (entry == null) return null;
  if (typeof entry === "number" && Number.isFinite(entry) && entry >= 0) {
    return { id: entry, count: 1 };
  }
  if (Array.isArray(entry)) {
    for (const alt of entry) {
      const parsed = extractRawIngredientId(alt);
      if (parsed) return parsed;
    }
    return null;
  }
  if (typeof entry === "object" && "id" in entry) {
    const rec = entry as { id?: unknown; count?: unknown };
    if (typeof rec.id === "number" && Number.isFinite(rec.id) && rec.id >= 0) {
      const count = typeof rec.count === "number" && Number.isFinite(rec.count) && rec.count > 0 ? rec.count : 1;
      return { id: rec.id, count };
    }
  }
  return null;
}

export function recipeIngredients(recipe: RecipeLike): Map<number, number> {
  const result = new Map<number, number>();
  if (Array.isArray(recipe.delta) && recipe.delta.length > 0) {
    for (const delta of recipe.delta) {
      if (delta.count >= 0) continue;
      result.set(delta.id, (result.get(delta.id) ?? 0) + Math.abs(delta.count));
    }
    if (result.size > 0) return result;
  }
  if (Array.isArray(recipe.inShape)) {
    for (const row of recipe.inShape) {
      if (!Array.isArray(row)) continue;
      for (const cell of row) {
        const parsed = extractRawIngredientId(cell);
        if (parsed) result.set(parsed.id, (result.get(parsed.id) ?? 0) + parsed.count);
      }
    }
    if (result.size > 0) return result;
  }
  if (Array.isArray(recipe.ingredients)) {
    for (const item of recipe.ingredients) {
      const parsed = extractRawIngredientId(item);
      if (parsed) result.set(parsed.id, (result.get(parsed.id) ?? 0) + parsed.count);
    }
  }
  return result;
}

function recipeCandidates(bot: Bot, itemId: number): RecipeLike[] {
  const processed: RecipeLike[] = [];
  const anyBot = bot as unknown as {
    recipesAll?: (id: number, metadata: number | null, table: unknown) => RecipeLike[];
  };

  if (typeof anyBot.recipesAll === "function") {
    for (const table of [null, true]) {
      try {
        const recipes = anyBot.recipesAll(itemId, null, table);
        if (Array.isArray(recipes)) {
          for (const recipe of recipes) {
            if (recipe && recipeIngredients(recipe).size > 0) processed.push(recipe);
          }
        }
      } catch {
        // Mineflayer sürüm farkı
      }
    }
  }

  if (processed.length > 0) {
    return [...new Set(processed)];
  }

  const fallback: RecipeLike[] = [];
  const registry = bot.registry as unknown as {
    recipes?: Record<string | number, RecipeLike[] | RecipeLike>;
    recipesByResult?: Record<string | number, RecipeLike[] | RecipeLike>;
  };
  for (const source of [registry.recipes?.[itemId], registry.recipesByResult?.[itemId]]) {
    const list = Array.isArray(source) ? source : source && typeof source === "object" ? [source] : [];
    for (const recipe of list) {
      if (recipe && recipeIngredients(recipe).size > 0) fallback.push(recipe);
    }
  }

  return [...new Set(fallback)];
}

function recipeOutputCount(recipe: RecipeLike, itemId: number): number {
  const deltaCount = recipe.delta?.find((d) => d.id === itemId && d.count > 0)?.count;
  return Math.max(1, Number(deltaCount ?? recipe.result?.count ?? 1));
}

function woodFamily(name: string): string | null {
  for (const family of [
    "dark_oak",
    "pale_oak",
    "mangrove",
    "cherry",
    "spruce",
    "birch",
    "jungle",
    "acacia",
    "crimson",
    "warped",
    "bamboo",
    "oak"
  ]) {
    if (name.startsWith(`${family}_`)) return family;
  }
  return null;
}

function hasTableNearby(bot: Bot): boolean {
  try {
    return Boolean(bot.findBlock({ matching: (block) => block.name === "crafting_table", maxDistance: 20 }));
  } catch {
    return false;
  }
}

/** Wood family of the nearest log/stem, or null. */
function nearbyWoodFamily(bot: Bot): string | null {
  try {
    const block = bot.findBlock({ matching: (b) => /_(log|stem)$/.test(b.name), maxDistance: 32 });
    return block ? woodFamily(block.name) : null;
  } catch {
    return null;
  }
}

/**
 * Best recipe for an item. `available` says how many of an item may be used; it defaults to the
 * whole inventory, and the planner passes what is left after the parent recipes took their share.
 */
export function selectRecipe(
  bot: Bot,
  itemName: string,
  itemId: number,
  available: (name: string) => number = (name) => countItem(bot, name)
): RecipeLike | null {
  const recipes = recipeCandidates(bot, itemId).filter((r) => recipeIngredients(r).size > 0);
  if (!recipes.length) return null;
  const family = woodFamily(itemName);
  const nameOf = (id: number) => bot.registry.items[id]?.name ?? "";

  // One step further: planks we do not hold but can make from the logs we do hold beat planks
  // that would need a trip to another forest.
  const craftableCache = new Map<number, boolean>();
  const craftableNow = (id: number): boolean => {
    let known = craftableCache.get(id);
    if (known === undefined) {
      known = recipeCandidates(bot, id).some((r) =>
        [...recipeIngredients(r)].every(([ing, needed]) => available(nameOf(ing)) >= needed)
      );
      craftableCache.set(id, known);
    }
    return known;
  };

  let nearby: string | null | undefined;
  const isNearby = (name: string) => {
    const source = directBlockMatcher(name);
    return Boolean(bot.findBlock?.({ matching: (b) => source(b.name), maxDistance: 32 }));
  };
  const scored = recipes.map((recipe) => {
    let value = 0;
    const ingredients = recipeIngredients(recipe);
    if (Array.isArray(recipe.delta) && recipe.delta.length > 0) value += 5;
    if (!recipe.requiresTable) value += 2;
    for (const [id, needed] of ingredients) {
      const name = nameOf(id);
      const wood = woodFamily(name);
      if (family && name.startsWith(`${family}_`)) value += 30;
      if (family && wood && !name.startsWith(`${family}_`)) value -= 20;
      const have = available(name);
      if (have >= needed) value += 10;
      else if (craftableNow(id)) value += 6;
      else if (have > 0) value += 2;
      else {
        value -= 5;
        if (wood) {
          // nothing in hand: go for the trees that are here, and a plain log over stripped wood
          if (nearby === undefined) nearby = nearbyWoodFamily(bot);
          if (wood === nearby) value += 2;
          else if (!nearby && wood === "oak") value += 1;
        }
        if (/_(log|stem)$/.test(name) && !name.startsWith("stripped_")) value += 0.5;
        // a stone tool can be made of three kinds of stone: take the one that is here
        if (/^(cobblestone|cobbled_deepslate|blackstone)$/.test(name)) {
          if (name === "cobblestone") value += 1;
          if (isNearby(name)) value += 2;
        }
      }
    }
    value -= ingredients.size;
    return { recipe, value };
  });
  scored.sort((a, b) => b.value - a.value);
  return scored[0]?.recipe ?? null;
}

function knownCraftable(name: string): boolean {
  return (
    KNOWN_CRAFTED_SUFFIXES.some((suffix) => name.endsWith(suffix)) ||
    [
      "stick",
      "ladder",
      "barrel",
      "lantern",
      "soul_lantern",
      "crafting_table",
      "furnace",
      "chest",
      "decorated_pot"
    ].includes(name)
  );
}

export function smartCanCraft(instance: BotInstance, item: string): boolean {
  const bot = instance.bot;
  if (!bot) return false;
  const name = normalize(item);
  if (SMELT_INPUTS[name] || (name.endsWith("_concrete") && !name.endsWith("_concrete_powder"))) return true;
  const id = bot.registry.itemsByName[name]?.id;
  if (id == null) return false;
  return recipeCandidates(bot, id).length > 0 || knownCraftable(name);
}

export function smartPreviewPlan(instance: BotInstance, item: string, count = 1): CraftPlanStep[] {
  const bot = instance.bot;
  const name = normalize(item);
  const target = Math.max(1, Math.floor(count));
  if (!bot) return heuristicPlan(name, target);
  const plan: CraftPlanStep[] = [];
  /** what is left of the inventory once the steps planned so far have run */
  const left = new Map<string, number>();
  for (const it of bot.inventory.items()) left.set(it.name, (left.get(it.name) ?? 0) + it.count);
  const leftOf = (n: string) => left.get(n) ?? 0;
  let tableReady = hasTableNearby(bot);

  /** Use up `wanted` of an item, planning whatever is missing first. */
  const take = (current: string, wanted: number, depth: number, stack: Set<string>) => {
    const missing = wanted - leftOf(current);
    if (missing > 0) make(current, missing, depth, stack);
    left.set(current, Math.max(0, leftOf(current) - wanted));
  };

  const make = (current: string, missing: number, depth: number, stack: Set<string>) => {
    if (depth > MAX_DEPTH || stack.has(current)) {
      plan.push({ kind: "gather", item: current, count: missing, note: "chain limit" });
      left.set(current, leftOf(current) + missing);
      return;
    }
    const below = new Set([...stack, current]);

    const smeltInputs = SMELT_INPUTS[current];
    if (smeltInputs) {
      take(pickSmeltInput(smeltInputs, missing, leftOf), missing, depth + 1, below);
      plan.push({ kind: "smelt", item: current, count: missing });
      left.set(current, leftOf(current) + missing);
      return;
    }

    const id = bot.registry.itemsByName[current]?.id;
    const recipe = id == null ? null : selectRecipe(bot, current, id, leftOf);
    if (!recipe || id == null) {
      plan.push({ kind: "gather", item: current, count: missing });
      left.set(current, leftOf(current) + missing);
      return;
    }

    if (recipe.requiresTable && !tableReady) {
      tableReady = true;
      if (leftOf("crafting_table") <= 0) make("crafting_table", 1, depth + 1, below);
    }
    const output = recipeOutputCount(recipe, id);
    const operations = Math.ceil(missing / output);
    for (const [ingredientId, perOperation] of recipeIngredients(recipe)) {
      const ingredient = bot.registry.items[ingredientId]?.name;
      if (!ingredient) continue;
      take(ingredient, perOperation * operations, depth + 1, below);
    }
    plan.push({ kind: "craft", item: current, count: missing });
    left.set(current, leftOf(current) + output * operations);
  };

  const missing = target - leftOf(name);
  if (missing > 0) make(name, missing, 0, new Set());
  return plan;
}

/** What each bot is making right now, also across nested calls. */
const making = new WeakMap<object, Set<string>>();

export async function runSmartCraftInline(
  instance: BotInstance,
  item: string,
  count: number,
  token: TaskToken,
  report: ProgressFn
): Promise<void> {
  const bot = requireBot(instance);
  const name = normalize(item);
  const target = Math.max(1, Math.min(4096, Math.floor(count)));
  const ctx: SmartCraftContext = {
    instance,
    bot,
    token,
    report,
    stack: new Set(),
    stepsDone: 0,
    reserved: new Map()
  };

  // Collecting asks for crafting and crafting for collecting: the same item inside itself would never end.
  const open = making.get(instance) ?? new Set<string>();
  making.set(instance, open);
  if (open.has(name)) throw new Error(`${name}: needs itself to be made`);
  open.add(name);
  try {
    await ensureItem(ctx, name, target, 0);
    const finalCount = countItem(bot, name);
    if (finalCount < target) {
      throw new Error(`${name}: target ${target}, inventory ${finalCount}`);
    }
    report({ done: target, total: target, label: `Craft tamam: ${name} ×${finalCount}` });
  } finally {
    open.delete(name);
    await cleanupPortableBlock(ctx, "crafting_table", ctx.portableTable);
    await cleanupPortableBlock(ctx, "furnace", ctx.portableFurnace);
  }
}

/** A furnace of the bot's own, put down here: the one it carries, or one made of cobblestone it has. */
export async function borrowFurnace(instance: BotInstance, token: TaskToken, report: ProgressFn): Promise<{ block: Block; takeBack(): Promise<void> }> {
  const bot = requireBot(instance);
  if (!countItem(bot, "furnace")) {
    if (countItem(bot, "cobblestone") < 8 && countItem(bot, "cobbled_deepslate") < 8 && countItem(bot, "blackstone") < 8) throw new Error("No furnace nearby and not enough cobblestone");
    await runSmartCraftInline(instance, "furnace", 1, token, report);
  }
  const ctx: SmartCraftContext = { instance, bot, token, report, stack: new Set(), stepsDone: 0, reserved: new Map() };
  const placed = await placePortableBlock(ctx, "furnace");
  return { block: placed.block as Block, takeBack: () => cleanupPortableBlock(ctx, "furnace", placed.position) };
}

const ORE_BLOCKS = (name: string) => [`${name}_block`, `${name.replace(/_lazuli$/, "")}_block`];

async function ensureItem(
  ctx: SmartCraftContext,
  itemName: string,
  targetCount: number,
  depth: number
): Promise<void> {
  const { bot, instance, token, report } = ctx;
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  if (depth > MAX_DEPTH) throw new Error(`${itemName}: craft chain too deep`);
  if (countItem(bot, itemName) >= targetCount) return;
  if (ctx.stack.has(itemName)) throw new Error(`${itemName}: cyclic craft chain`);

  ctx.stack.add(itemName);
  try {
    let missing = targetCount - countItem(bot, itemName);

    // Önce oyuncunun yakındaki chest/barrel/shulker depolarını kullan.
    if (missing > 0) {
      await withdrawBuildMaterials(instance, [itemName], missing, token, (label) => {
        report({ done: countItem(bot, itemName), total: targetCount, label });
      });
      missing = targetCount - countItem(bot, itemName);
      if (missing <= 0) return;
    }

    if (itemName.endsWith("_concrete") && !itemName.endsWith("_concrete_powder")) {
      await hardenConcreteToTarget(ctx, itemName, targetCount, depth);
      return;
    }

    const smeltInputs = SMELT_INPUTS[itemName];
    if (smeltInputs) {
      await smeltToTarget(ctx, itemName, targetCount, smeltInputs, depth);
      return;
    }

    // An ore is dug. The recipe that takes a whole block of it apart helps only with a block at hand.
    if (isFromOre(itemName) && !ORE_BLOCKS(itemName).some((name) => countItem(bot, name) > 0)) {
      report({ done: countItem(bot, itemName), total: targetCount, label: `Mining: ${itemName}` });
      await instance.gather.runCollectBlock(itemName, targetCount, token, report, "target");
      return;
    }

    const itemId = bot.registry.itemsByName[itemName]?.id;
    const recipe =
      itemId == null
        ? null
        : selectRecipe(bot, itemName, itemId, (n) => Math.max(0, countItem(bot, n) - (ctx.reserved.get(n) ?? 0)));
    if (!recipe || itemId == null) {
      report({ done: countItem(bot, itemName), total: targetCount, label: `Collecting: ${itemName}` });
      await instance.gather.runCollectBlock(itemName, targetCount, token, report, "target");
      return;
    }

    const outputCount = recipeOutputCount(recipe, itemId);
    const operations = Math.ceil((targetCount - countItem(bot, itemName)) / outputCount);
    const ingredients = recipeIngredients(recipe);
    if (!ingredients.size) {
      throw new Error(`${itemName}: could not read recipe inputs`);
    }

    // The table comes first: made after the ingredients it would eat their planks.
    if (recipe.requiresTable) await ensureTableItem(ctx, depth);

    const needs: Array<{ name: string; count: number }> = [];
    for (const [ingredientId, perOperation] of ingredients) {
      const ingredient = bot.registry.items[ingredientId]?.name;
      if (!ingredient) throw new Error(`${itemName}: tarif girdisi bilinmiyor (${ingredientId})`);
      needs.push({ name: ingredient, count: perOperation * operations });
    }
    for (const need of needs) ctx.reserved.set(need.name, (ctx.reserved.get(need.name) ?? 0) + need.count);
    try {
      // Making one ingredient can use up another (sticks take the pickaxe's planks), so go
      // over the list again until everything is there at the same time.
      for (let pass = 0; pass < 4; pass++) {
        const short = needs.filter((need) => countItem(bot, need.name) < need.count);
        if (!short.length) break;
        for (const need of short) {
          report({
            done: ctx.stepsDone,
            total: ctx.stepsDone + ingredients.size + 1,
            label: `${itemName} for ${need.name} preparing`
          });
          await ensureItem(ctx, need.name, need.count, depth + 1);
        }
      }
    } finally {
      for (const need of needs) ctx.reserved.set(need.name, (ctx.reserved.get(need.name) ?? 0) - need.count);
    }

    await executeRecipe(ctx, itemName, itemId, targetCount, recipe);
  } finally {
    ctx.stack.delete(itemName);
  }
}

function sameIngredients(a: RecipeLike, b: RecipeLike): boolean {
  const left = recipeIngredients(a);
  const right = recipeIngredients(b);
  return left.size === right.size && [...left].every(([id, count]) => right.get(id) === count);
}

/** A crafting table within reach, or one in the inventory. */
async function ensureTableItem(ctx: SmartCraftContext, depth: number): Promise<void> {
  const { bot } = ctx;
  if (countItem(bot, "crafting_table") > 0) return;
  if (hasTableNearby(bot)) return;
  await ensureItem(ctx, "crafting_table", 1, depth + 1);
}

async function executeRecipe(
  ctx: SmartCraftContext,
  itemName: string,
  itemId: number,
  targetCount: number,
  selected: RecipeLike
): Promise<void> {
  const { bot, token, report } = ctx;
  const output = recipeOutputCount(selected, itemId);
  const planned = Math.max(1, Math.ceil((targetCount - countItem(bot, itemName)) / output));
  let guard = planned * 2 + 8;
  let misses = 0;

  while (countItem(bot, itemName) < targetCount && guard-- > 0) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");

    let table: unknown = null;
    let executable = bot.recipesFor(itemId, null, 1, null) as unknown[];
    if (!executable.length) {
      if (selected.requiresTable !== false) table = await ensureCraftingTable(ctx);
      executable = bot.recipesFor(itemId, null, 1, table as never) as unknown[];
    }
    const before = countItem(bot, itemName);
    if (executable.length) {
      // same materials as planned; another wood type may belong to a parent recipe
      const chosen = executable.find((r) => sameIngredients(r as RecipeLike, selected)) ?? executable[0];
      report({ done: before, total: targetCount, label: `Craft: ${itemName} ${before}/${targetCount}` });
      // One at a time, with a pause: several in one go outrun the server's slot updates on
      // 1.21.x and some of them are dropped (5 logs → 12 planks instead of 16).
      await bot.craft(chosen as never, 1, (table ?? undefined) as never);
      await sleep(CRAFT_SETTLE_MS);
    }
    if (countItem(bot, itemName) > before) {
      misses = 0;
      ctx.stepsDone++;
      continue;
    }
    // the server's view of the inventory may still be on its way
    if (++misses >= 3) {
      throw new Error(
        executable.length ? `${itemName}: inventory did not increase after craft` : `Recipe not applicable: ${itemName}`
      );
    }
    await sleep(400);
  }

  if (countItem(bot, itemName) < targetCount) {
    throw new Error(`${itemName}: craft attempt limit`);
  }
}

async function ensureCraftingTable(ctx: SmartCraftContext): Promise<unknown> {
  const { bot, token } = ctx;
  let table = bot.findBlock({ matching: (block) => block.name === "crafting_table", maxDistance: 20 });
  if (table) {
    if (bot.entity.position.distanceTo(table.position) > 4.5) {
      await runGoto(ctx.instance, table.position.x, table.position.y, table.position.z, 3, token, () => {});
      table = bot.blockAt(table.position) ?? table;
    }
    return table;
  }

  await ensureItem(ctx, "crafting_table", 1, 1);
  const placed = await placePortableBlock(ctx, "crafting_table");
  ctx.portableTable = placed.position;
  return placed.block;
}

async function placePortableBlock(
  ctx: SmartCraftContext,
  itemName: string
): Promise<{ block: unknown; position: { x: number; y: number; z: number } }> {
  const { bot, token } = ctx;
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const vec3Module = require("vec3");
  const Vec3 = (vec3Module.Vec3 ?? vec3Module) as new (x: number, y: number, z: number) => {
    x: number;
    y: number;
    z: number;
  };
  const look = (x: number, y: number, z: number) => bot.blockAt(new Vec3(x, y, z) as never, false);
  const settle = async () => {
    bot.pathfinder?.setGoal(null);
    bot.clearControlStates();
    for (let i = 0; i < 20 && !bot.entity.onGround; i++) await sleep(50);
    await sleep(90);
  };

  const tryPlace = async () => {
    await settle();
    // a refused place shows within the first few; more would only cost time
    for (const spot of portableSpots(bot.entity.position, look).slice(0, 6)) {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      const item = bot.inventory.items().find((entry) => entry.name === itemName);
      if (!item) throw new Error(`${itemName} not in inventory`);
      const { cell, on, side } = spot;
      const support = look(on.x, on.y, on.z);
      if (!support) continue;
      try {
        await bot.equip(item, "hand");
        await bot.placeBlock(support, new Vec3(side.x, side.y, side.z) as never);
        await sleep(120);
      } catch {
        // the next place
      }
      const placed = look(cell.x, cell.y, cell.z);
      if (placed?.name === itemName) return { block: placed, position: cell };
    }
    return null;
  };

  const first = await tryPlace();
  if (first) return first;

  // Closed in, in a pit it dug for example: make room in the wall, at the height of its head.
  if (ctx.instance.config.movement.canDig !== false) {
    const feet = bot.entity.position.floored();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const wall = look(feet.x + dx, feet.y + 1, feet.z + dz);
      if (!wall || !isNaturalGround(wall.name) || partOfBuild(bot, wall) || !bot.canDigBlock(wall)) continue;
      // sand and gravel, or water, would come in after it
      if (/sand|gravel|water|lava/.test(look(feet.x + dx, feet.y + 2, feet.z + dz)?.name ?? "")) continue;
      try {
        await digCancelable(bot, wall, token);
        await sleep(150);
      } catch {
        continue;
      }
      const placed = await tryPlace();
      if (placed) return placed;
    }
  }
  throw new Error(`No room here to put down a ${itemName.replace(/_/g, " ")}.`);
}

async function hardenConcreteToTarget(
  ctx: SmartCraftContext,
  concreteName: string,
  targetCount: number,
  depth: number
): Promise<void> {
  const { bot, token, report } = ctx;
  const powderName = concreteName.replace(/_concrete$/, "_concrete_powder");
  let missing = targetCount - countItem(bot, concreteName);
  if (missing <= 0) return;

  await ensureItem(ctx, powderName, missing, depth + 1);
  const workstation = findConcreteWaterEdge(bot);
  if (!workstation) {
    throw new Error(`${concreteName}: no safe water edge nearby`);
  }

  await runGoto(
    ctx.instance,
    workstation.target.x + 0.5,
    workstation.target.y,
    workstation.target.z + 0.5,
    3,
    token,
    () => {}
  );

  while (!token.cancelled && countItem(bot, concreteName) < targetCount) {
    const powder = bot.inventory.items().find((item) => item.name === powderName);
    if (!powder) throw new Error(`${concreteName}: ${powderName} exhausted`);
    const targetBlock = bot.blockAt(workstation.target);
    if (targetBlock && !targetBlock.name.includes("air")) {
      throw new Error(`${concreteName}: water-edge work cell full`);
    }

    bot.pathfinder?.setGoal(null);
    bot.clearControlStates();
    await sleep(90);
    await bot.equip(powder, "hand");
    await bot.lookAt(workstation.support.position.offset(0.5, 0.8, 0.5), false);
    await bot.placeBlock(workstation.support, workstation.face);
    await sleep(160);

    const hardened = bot.blockAt(workstation.target);
    if (!hardened || hardened.name !== concreteName) {
      if (hardened?.name === powderName && bot.canDigBlock(hardened)) {
        try { await bot.dig(hardened); } catch { /* */ }
      }
      throw new Error(`${concreteName}: powder did not harden on water contact`);
    }

    try {
      const toolBot = bot as unknown as { tool?: { equipForBlock(block: unknown): Promise<void> } };
      await toolBot.tool?.equipForBlock(hardened);
    } catch {
      // elle kazmayı dene
    }
    await bot.dig(hardened);
    await ctx.instance.gather.runCollectDrops(concreteName, 7, token, () => {});
    missing = targetCount - countItem(bot, concreteName);
    report({
      done: countItem(bot, concreteName),
      total: targetCount,
      label: `Hardening with water: ${concreteName} · remaining ${Math.max(0, missing)}`
    });
  }

  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
}

function findConcreteWaterEdge(bot: Bot): {
  target: import("vec3").Vec3;
  support: NonNullable<ReturnType<Bot["blockAt"]>>;
  face: import("vec3").Vec3;
} | null {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const vec3Module = require("vec3");
  const Vec3 = vec3Module.Vec3 ?? vec3Module;
  const waters = bot.findBlocks({
    matching: (block) => block.name === "water" || block.name === "flowing_water",
    maxDistance: 24,
    count: 64
  });
  waters.sort((a, b) => bot.entity.position.distanceTo(a) - bot.entity.position.distanceTo(b));
  for (const water of waters) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const target = new Vec3(water.x + dx!, water.y, water.z + dz!);
      const current = bot.blockAt(target);
      const support = bot.blockAt(target.offset(0, -1, 0));
      if (current && !current.name.includes("air")) continue;
      if (!support || support.name.includes("air") || support.name === "water" || support.name === "lava") continue;
      return { target, support, face: new Vec3(0, 1, 0) };
    }
  }
  return null;
}

/** The input we hold enough of, else one we hold some of, else the usual one. */
function pickSmeltInput(candidates: string[], missing: number, have: (name: string) => number): string {
  return (
    candidates.find((candidate) => have(candidate) >= missing) ??
    candidates.find((candidate) => have(candidate) > 0) ??
    candidates[0]!
  );
}

async function smeltToTarget(
  ctx: SmartCraftContext,
  outputName: string,
  targetCount: number,
  candidates: string[],
  depth: number
): Promise<void> {
  const { bot } = ctx;
  const missing = targetCount - countItem(bot, outputName);
  if (missing <= 0) return;

  const known = candidates.filter((name) => bot.registry.itemsByName[name]); // no raw iron before 1.17
  const inputName = pickSmeltInput(known.length ? known : candidates, missing, (n) => countItem(bot, n));
  await ensureItem(ctx, inputName, missing, depth + 1);
  ctx.reserved.set(inputName, (ctx.reserved.get(inputName) ?? 0) + missing);
  try {
    await smeltHeld(ctx, outputName, targetCount, candidates, inputName, depth);
  } finally {
    ctx.reserved.set(inputName, (ctx.reserved.get(inputName) ?? 0) - missing);
  }
}

async function smeltHeld(ctx: SmartCraftContext, outputName: string, targetCount: number, candidates: string[], input: string, depth: number): Promise<void> {
  const { bot, token, report } = ctx;
  let inputName = input;
  let missing = targetCount - countItem(bot, outputName);
  if (countItem(bot, inputName) < missing) {
    inputName = candidates.find((candidate) => countItem(bot, candidate) >= missing) ?? inputName;
  }

  await ensureFuel(ctx, inputName, missing, depth);

  const near = bot
    .findBlocks({ matching: (block) => block.name === "furnace", maxDistance: 20, count: 4 })
    .map((p) => bot.blockAt(p))
    .filter((b): b is Block => b !== null);
  let why = "";
  for (let i = 0; i <= near.length && missing > 0; i++) {
    let block = near[i];
    try {
      if (!block) {
        // none here, or all of them in use
        await ensureItem(ctx, "furnace", 1, depth + 1);
        const placed = await placePortableBlock(ctx, "furnace");
        ctx.portableFurnace = placed.position;
        block = placed.block as Block;
      } else if (bot.entity.position.distanceTo(block.position) > 4.5) {
        await runGoto(ctx.instance, block.position.x, block.position.y, block.position.z, 3, token, () => {});
      }
      const item = bot.inventory.items().find((entry) => entry.name === inputName);
      if (!item) throw new Error(`${outputName}: no furnace input (${inputName})`);
      const fuels = fuelsOf(bot, (name) => (name === inputName ? 0 : countItem(bot, name) - (ctx.reserved.get(name) ?? 0)));
      const oven = await openOven(bot, bot.blockAt(block.position) ?? block, token);
      try {
        const [inside, out] = [oven.inputItem(), oven.outputItem()];
        if ((inside && inside.name !== inputName) || (out && out.name !== outputName)) {
          why = "the furnace is in use";
          continue;
        }
        while (missing > 0) {
          const count = Math.min(64, missing);
          const done = await bake(oven, { name: inputName, type: item.type, metadata: item.metadata ?? null, count }, 10_000, fuels, token, (n) => {
            missing -= n;
            report({ done: targetCount - missing, total: targetCount, label: `Eritiliyor: ${outputName} ${targetCount - missing}/${targetCount}` });
          });
          if (!done) break;
        }
      } finally {
        oven.close();
        await sleep(300); // the inventory comes up to date
      }
    } catch (error) {
      if (token.cancelled || !near[i]) throw error;
      why = error instanceof Error ? error.message : String(error); // the next furnace
    }
    missing = targetCount - countItem(bot, outputName);
  }

  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  if (countItem(bot, outputName) < targetCount) {
    throw new Error(`${outputName}: furnace target not completed${why ? ` (${why})` : ""}`);
  }
}

/** Fuel for that many pieces, and not the wood the parent recipes need. Planks of the trees here when there is too little. */
async function ensureFuel(ctx: SmartCraftContext, inputName: string, pieces: number, depth: number): Promise<void> {
  const { bot } = ctx;
  const heat = () =>
    fuelsOf(bot, (name) => (name === inputName ? 0 : countItem(bot, name) - (ctx.reserved.get(name) ?? 0))).reduce((n, f) => n + f.count * burns(f.name), 0);
  const short = pieces - heat();
  if (short <= 0) return;
  const planks = [`${nearbyWoodFamily(bot) ?? "oak"}_planks`, "oak_planks", "planks"].find((name) => bot.registry.itemsByName[name]);
  if (!planks) return;
  await ensureItem(ctx, planks, countItem(bot, planks) + Math.ceil(short / 1.5), depth + 1);
}

async function cleanupPortableBlock(
  ctx: SmartCraftContext,
  expectedName: string,
  position: { x: number; y: number; z: number } | undefined
): Promise<void> {
  if (!position) return;
  const { bot } = ctx;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const vec3Module = require("vec3");
    const Vec3 = vec3Module.Vec3 ?? vec3Module;
    const block = bot.blockAt(new Vec3(position.x, position.y, position.z));
    if (!block || block.name !== expectedName || !bot.canDigBlock(block)) return;
    bot.pathfinder?.setGoal(null);
    bot.clearControlStates();
    await sleep(80);
    await equipBestToolForBlock(bot, block);
    if (!block.canHarvest(bot.heldItem?.type ?? null)) {
      // broken by hand a furnace is gone: standing here it is still of use
      ctx.instance.getLogger().info(`The ${expectedName} stays at ${position.x}, ${position.y}, ${position.z}`, "no pickaxe to take it along");
      return;
    }
    await bot.dig(block);
    await sleep(120);
    await ctx.instance.gather.runCollectDrops(expectedName, 7, { cancelled: false }, () => {});
  } catch {
    ctx.instance.getLogger().warn(`Temporary ${expectedName} could not reclaim`);
  }
}

function heuristicPlan(item: string, count: number): CraftPlanStep[] {
  const family = woodFamily(item) ?? "oak";
  if (item.endsWith("_planks")) {
    const raw = family === "crimson" || family === "warped" ? `${family}_stem` : `${family}_log`;
    return [
      { kind: "gather", item: raw, count: Math.ceil(count / 4) },
      { kind: "craft", item, count }
    ];
  }
  if (SMELT_INPUTS[item]) {
    return [
      { kind: "gather", item: SMELT_INPUTS[item]![0]!, count },
      { kind: "smelt", item, count }
    ];
  }
  return [{ kind: "craft", item, count }];
}
