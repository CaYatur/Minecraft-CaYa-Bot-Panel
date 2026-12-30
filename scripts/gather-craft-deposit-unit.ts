/**
 * Regression unit tests for issues #46, #47, #48, and #49:
 * - #46: collect_blocks palette matching with null block.position
 * - #47: mine_ore drop matching for raw_iron, raw_copper, raw_gold (normal + deepslate) and other ores
 * - #48: craft_item recipe selection ignores raw registry recipes without delta & parses fallback shapes
 * - #49: deposit_items / withdrawFromChest reads active container window player slots before close
 */
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import {
  DROP_SOURCE_BLOCKS,
  directBlockMatcher,
  dropLanded,
  isNaturalGround,
  stepIsSafe,
  dropWithinReach,
  isOpenBlock,
  isWithinWalk,
  dropMatchesRequested,
  makeDirectGatherMatcher,
  runSmartCollectBlock
} from "../server/src/modules/gather/smartGather";
import { recipeIngredients, runSmartCraftInline, selectRecipe, smartCanCraft, smartPreviewPlan } from "../server/src/modules/craft/smartCraft";
import { portableSpots } from "../server/src/modules/craft/portable";
import { installLibraryFixes, lostGround, modernEntityName, readDroppedItem } from "../server/src/core/libraryFixes";
import { hasRoomFor, spareItems } from "../server/src/modules/inventory/makeRoom";
import { GatherJob } from "../server/src/modules/gather/job";
import { ResumeJobs } from "../server/src/core/resumeJobs";
import { isBurning, isSource, pointOnFluid } from "../server/src/modules/survival/fluids";
import { wayOut } from "../server/src/modules/survival/hazardGuard";
import { WaterGuardService } from "../server/src/modules/survival/waterGuard";
import { aimThrow, dropFrom, stepBackFrom, throwDistance } from "../server/src/modules/inventory/drop";
import { avoidDeepCorners, avoidLavaCorners } from "../server/src/modules/movement/lavaCorners";
import { alreadyTried, countPlayerItemsInWindow } from "../server/src/modules/inventory/chestOps";
import { pickChestSpot } from "../server/src/modules/inventory/autoStorage";
import { isLogName, isPartOfHouse } from "../server/src/modules/gather/trees";
import { canGetDrop, ensureToolFor, hasOpenSide, normalizeOreName, lavaBeside, oreInventoryNames, oreVariants, safeUnder, toolToMake } from "../server/src/modules/gather/mine";
import { bake, burns, fuelsOf } from "../server/src/modules/craft/furnace";
import { planStage } from "../server/src/modules/build/stage";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const mcData = require("minecraft-data")("1.21.11");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Recipe = require("prismarine-recipe")(mcData).Recipe;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Block = require("prismarine-block")(require("prismarine-registry")("1.21.11"));

let failures = 0;
const ok = (name: string) => console.log(`  ok ${name}`);
const fail = (name: string, detail?: string) => {
  failures++;
  console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`);
};
const assert = (name: string, cond: boolean, detail?: string) => (cond ? ok(name) : fail(name, detail));

console.log("#46 collect_blocks palette matcher (null position)");
{
  const skipped = new Set<string>(["10,64,-5"]);
  const dirtMatcher = makeDirectGatherMatcher((n) => n === "dirt" || n === "grass_block", skipped);

  // Palette entry from Mineflayer Block.fromStateId(stateId, 0) has position === null
  assert("palette dirt block with null position matches without throwing", dirtMatcher({ name: "dirt", position: null }) === true);
  assert("palette stone block with null position does not match dirt", dirtMatcher({ name: "stone", position: null }) === false);
  assert("null block returns false safely", dirtMatcher(null) === false);
  assert("positioned unskipped dirt block matches", dirtMatcher({ name: "dirt", position: { x: 11, y: 64, z: -5 } }) === true);
  assert("positioned skipped dirt block is excluded", dirtMatcher({ name: "dirt", position: { x: 10.2, y: 64.9, z: -5.0 } }) === false);

  const cobbleDirect = directBlockMatcher("cobblestone");
  assert("directBlockMatcher(cobblestone) matches both cobblestone and stone", cobbleDirect("cobblestone") && cobbleDirect("stone") && !cobbleDirect("dirt"));
  const cobbleMatcher = makeDirectGatherMatcher(cobbleDirect, skipped);
  assert("palette cobblestone with null position matches", cobbleMatcher({ name: "cobblestone", position: null }) === true);
  assert("palette stone with null position matches for cobblestone", cobbleMatcher({ name: "stone", position: null }) === true);

  // a wall of solid blocks with one air cell at 1,0,0
  const cell = (x: number, y: number, z: number) => ({ boundingBox: x === 1 && y === 0 && z === 0 ? "empty" : "block" });
  assert("a block with an open side is open", isOpenBlock({ position: { x: 0, y: 0, z: 0 } }, cell));
  assert("a block under the open cell is open", isOpenBlock({ position: { x: 1, y: -1, z: 0 } }, cell));
  assert("a buried block is not open", !isOpenBlock({ position: { x: 0, y: -1, z: 0 } }, cell));
  assert("a palette block is not open and does not throw", !isOpenBlock({ position: null }, cell));

  assert("a stuck bot may dig dirt and stone", isNaturalGround("dirt") && isNaturalGround("stone"));
  assert("but nothing somebody built", !["oak_planks", "stone_bricks", "cobblestone", "chest", "glass"].some(isNaturalGround));

  {
    // floor at y 9 (feet at 10); overrides per cell
    const step = (over: Record<string, string>) => {
      const at = (x: number, y: number, z: number) => over[`${x},${y},${z}`] ?? (y <= 9 ? "stone" : "air");
      return {
        solid: (x: number, y: number, z: number) => !["air", "lava"].includes(at(x, y, z)),
        hurts: (x: number, y: number, z: number) => ["lava", "cactus"].includes(at(x, y, z))
      };
    };
    const pit = (x: number, from: number, name = "air") =>
      Object.fromEntries(Array.from({ length: 9 - from + 1 }, (_, i) => [-1, 0, 1].map((z) => [`${x},${from + i},${z}`, name])).flat());
    const me = { x: 0.5, y: 10, z: 0.5 };
    const drop = { x: 2.3, y: 10, z: 0.5 };
    assert("flat ground to a drop is safe", stepIsSafe(step({}), me, drop));
    assert("a hole one deep is safe", stepIsSafe(step(pit(2, 9)), me, { ...drop, y: 9 }));
    assert("a gap before the drop is not", !stepIsSafe(step(pit(1, 0)), me, drop));
    assert("a cliff right behind the drop is not", !stepIsSafe(step(pit(3, 0)), me, { ...drop, x: 2.7 }));
    assert("lava on the way is not", !stepIsSafe(step(pit(1, 9, "lava")), me, drop));
    assert("lava under a hole is not", !stepIsSafe(step({ ...pit(2, 9), "2,8,0": "lava" }), me, { ...drop, y: 9 }));
    assert("lava buried under the floor does not matter", stepIsSafe(step({ "1,8,0": "lava" }), me, drop));
    assert("a cactus beside the way is not", !stepIsSafe(step({ "1,10,0": "cactus" }), me, drop));
    assert("a drop on the floor has landed", dropLanded(step({}), drop));
    assert("a drop falling down a cliff has not", !dropLanded(step(pit(2, 0)), { ...drop, y: 9.6 }));
  }

  // ground at y 60 and below, a cave at y 40, an oak log at y 70 above x 5
  const land = (x: number, y: number, _z: number) =>
    x === 5 && y === 70 ? { name: "oak_log", boundingBox: "block" } : { name: "stone", boundingBox: y > 60 || y === 40 ? "empty" : "block" };
  assert("a surface block far below the bot can be walked to", isWithinWalk({ position: { x: 0, y: 60, z: 0 } }, 75, land));
  assert("a tree above does not hide it", isWithinWalk({ position: { x: 5, y: 60, z: 0 } }, 75, land));
  assert("a cave block below the bot cannot", !isWithinWalk({ position: { x: 0, y: 39, z: 0 } }, 61, land));
  assert("the same cave block can when the bot is in the cave", isWithinWalk({ position: { x: 0, y: 39, z: 0 } }, 40, land));
}

console.log("#47 mine_ore drop matching (raw_iron / raw_copper / raw_gold & existing ores)");
{
  assert("DROP_SOURCE_BLOCKS includes raw_iron", DROP_SOURCE_BLOCKS.raw_iron?.includes("iron_ore") && DROP_SOURCE_BLOCKS.raw_iron?.includes("deepslate_iron_ore"));
  assert("DROP_SOURCE_BLOCKS includes raw_copper", DROP_SOURCE_BLOCKS.raw_copper?.includes("copper_ore") && DROP_SOURCE_BLOCKS.raw_copper?.includes("deepslate_copper_ore"));
  assert("DROP_SOURCE_BLOCKS includes raw_gold", DROP_SOURCE_BLOCKS.raw_gold?.includes("gold_ore") && DROP_SOURCE_BLOCKS.raw_gold?.includes("deepslate_gold_ore"));

  assert("raw_iron matches iron_ore", dropMatchesRequested("raw_iron", "iron_ore") === true);
  assert("raw_iron matches deepslate_iron_ore", dropMatchesRequested("raw_iron", "deepslate_iron_ore") === true);
  assert("raw_copper matches copper_ore", dropMatchesRequested("raw_copper", "copper_ore") === true);
  assert("raw_copper matches deepslate_copper_ore", dropMatchesRequested("raw_copper", "deepslate_copper_ore") === true);
  assert("raw_gold matches gold_ore", dropMatchesRequested("raw_gold", "gold_ore") === true);
  assert("raw_gold matches deepslate_gold_ore", dropMatchesRequested("raw_gold", "deepslate_gold_ore") === true);
  assert("gold_nugget matches nether_gold_ore", dropMatchesRequested("gold_nugget", "nether_gold_ore") === true);
  assert("cobblestone matches stone", dropMatchesRequested("cobblestone", "stone") === true);
  assert("cobbled_deepslate matches deepslate", dropMatchesRequested("cobbled_deepslate", "deepslate") === true);
  assert("diamond still matches diamond_ore", dropMatchesRequested("diamond", "diamond_ore") === true);
  assert("lapis_lazuli still matches deepslate_lapis_ore", dropMatchesRequested("lapis_lazuli", "deepslate_lapis_ore") === true);
  assert("unrelated drop dirt does NOT match iron_ore", dropMatchesRequested("dirt", "iron_ore") === false);
}

console.log("#48 craft_item recipe selection & ingredient parsing");
{
  const stickId = mcData.itemsByName.stick.id;
  const oakPlanksId = mcData.itemsByName.oak_planks.id;
  const ironIngotId = mcData.itemsByName.iron_ingot.id;
  const ironPickaxeId = mcData.itemsByName.iron_pickaxe.id;

  // Mock bot with 8 oak_planks, real 1.21.11 registry (which has raw recipes without delta), and real prismarine-recipe recipesAll
  const mockBot = {
    registry: mcData,
    inventory: {
      items: () => [{ name: "oak_planks", type: oakPlanksId, count: 8 }]
    },
    recipesAll: (id: number, _meta: number | null, _table: unknown) => Recipe.find(id, null)
  } as unknown as Bot;

  const stickRecipe = selectRecipe(mockBot, "stick", stickId);
  assert("selectRecipe(stick) returns a recipe", stickRecipe !== null);
  const stickIng = stickRecipe ? recipeIngredients(stickRecipe) : new Map();
  assert("selected stick recipe has readable ingredients (non-empty)", stickIng.size > 0);
  assert("selected stick recipe uses oak_planks (in inventory) and needs 2", stickIng.get(oakPlanksId) === 2, JSON.stringify([...stickIng]));
  assert("selected stick recipe has delta (processed recipe preferred)", Array.isArray(stickRecipe?.delta) && stickRecipe!.delta!.length > 0);

  // Table recipe: iron_pickaxe
  const pickRecipe = selectRecipe(mockBot, "iron_pickaxe", ironPickaxeId);
  const pickIng = pickRecipe ? recipeIngredients(pickRecipe) : new Map();
  assert("selected iron_pickaxe recipe needs 3 iron_ingot and 2 stick", pickIng.get(ironIngotId) === 3 && pickIng.get(stickId) === 2, JSON.stringify([...pickIng]));

  // Fallback: when recipesAll is unavailable and only raw registry recipes exist, recipeIngredients still parses inShape/ingredients
  const rawOnlyBot = {
    registry: mcData,
    inventory: {
      items: () => [{ name: "oak_planks", type: oakPlanksId, count: 8 }]
    }
  } as unknown as Bot;
  const rawStick = selectRecipe(rawOnlyBot, "stick", stickId);
  const rawStickIng = rawStick ? recipeIngredients(rawStick) : new Map();
  assert("fallback raw-only stick recipe parses inShape to 2 oak_planks", rawStickIng.get(oakPlanksId) === 2, JSON.stringify([...rawStickIng]));
}

console.log("#49 deposit_items / withdraw window player slot counting");
{
  // Simulate Mineflayer during an open chest window:
  // bot.inventory is STALE (still shows 3 cobblestone), while win.items() / win.slots shows 0 cobblestone in player slots and 3 in chest slots!
  const staleBot = {
    inventory: {
      items: () => [{ name: "cobblestone", count: 3 }]
    }
  } as unknown as Bot;

  const winWithItemsFn = {
    containerItems: () => [{ name: "cobblestone", count: 3 }],
    items: () => [],
    close: () => {}
  };
  assert("countPlayerItemsInWindow reads live win.items() (0) instead of stale bot.inventory (3)", countPlayerItemsInWindow(staleBot, winWithItemsFn, "cobblestone") === 0);

  // Also test slots + inventoryStart/inventoryEnd fallback (e.g., 27-slot chest: chest 0..26, player 27..62)
  const slots: Array<{ name: string; count: number } | null> = new Array(63).fill(null);
  slots[0] = { name: "iron_ingot", count: 3 }; // chest slot — MUST NOT be counted as player inventory
  slots[27] = { name: "iron_ingot", count: 1 }; // player slot
  const winWithSlots = {
    slots,
    inventoryStart: 27,
    inventoryEnd: 63,
    close: () => {}
  };
  assert("countPlayerItemsInWindow counts only player slot range [inventoryStart, inventoryEnd)", countPlayerItemsInWindow(staleBot, winWithSlots, "iron_ingot") === 1);

  // Fallback when window exposes neither items() nor slots
  const minimalWin = { close: () => {} };
  assert("countPlayerItemsInWindow falls back to bot.inventory when window lacks slot accessors", countPlayerItemsInWindow(staleBot, minimalWin, "cobblestone") === 3);
}

console.log("#19 where a storage chest goes");
{
  const cube = [[0, 0, 0, 1, 1, 1]];
  const ground = (floor: string, changes: Record<string, string> = {}, shapes = cube) => (x: number, y: number, z: number) => {
    const name = changes[`${x},${y},${z}`] ?? (y < 64 ? floor : "air");
    return { name, shapes: name === "air" ? [] : shapes };
  };
  const feet = { x: 0.5, y: 64, z: 0.5 };
  const spot = pickChestSpot(feet, ground("grass_block"));
  assert("flat ground: a free cell two blocks away", Boolean(spot) && spot!.y === 64 && Math.hypot(spot!.x, spot!.z) === 2, JSON.stringify(spot));
  assert("farmland is left alone", pickChestSpot(feet, ground("farmland")) === null);
  assert("no chest on slabs or other partial blocks", pickChestSpot(feet, ground("oak_slab", {}, [[0, 0, 0, 1, 0.5, 1]])) === null);
  const roof: Record<string, string> = {};
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) for (const y of [65, 66]) roof[`${x},${y},${z}`] = "stone";
  assert("a chest that could not open is not placed", pickChestSpot(feet, ground("stone", roof)) === null);
  assert("unloaded surroundings give no spot", pickChestSpot(feet, () => null) === null);
}

console.log("#19 staged material trips");
{
  const stage = (upcoming: string[], stock: Record<string, number>, freeSlots: number, have: Record<string, number> = {}, partial: Record<string, number> = {}) =>
    planStage({
      upcoming,
      have: (n) => have[n] ?? 0,
      stock: (n) => stock[n] ?? 0,
      stackSize: () => 64,
      partialRoom: (n) => partial[n] ?? 0,
      freeSlots
    });
  const many = (n: string, c: number) => new Array<string>(c).fill(n);
  const mixed = stage([...many("stone", 20), ...many("glass", 10), ...many("stone", 20)], { stone: 100, glass: 100 }, 20);
  assert("one trip covers every material of the next blocks", mixed.get("stone") === 40 && mixed.get("glass") === 10, JSON.stringify([...mixed]));
  const tight = stage([...many("stone", 100), ...many("glass", 10)], { stone: 500, glass: 500 }, 3);
  assert("stops when the free slots are used up", tight.get("stone") === 64 && !tight.has("glass"), JSON.stringify([...tight]));
  const held = stage(many("stone", 30), { stone: 100 }, 20, { stone: 25 }, { stone: 39 });
  assert("items already held are not fetched again", held.get("stone") === 5, JSON.stringify([...held]));
  const none = stage([...many("dirt", 5), ...many("glass", 5)], { glass: 3 }, 20);
  assert("takes no more than storage has", !none.has("dirt") && none.get("glass") === 3, JSON.stringify([...none]));
  assert("a nearly full inventory still gets one stack", stage(many("stone", 200), { stone: 500 }, 1).get("stone") === 64);
}

/** A bot whose crafting works on a plain item → count map, with mineflayer's recipe rules. */
function craftBot(start: Record<string, number>, opts: { table?: boolean; nearbyLog?: string } = {}) {
  const inv = new Map(Object.entries(start));
  const gathered: string[] = [];
  const table = opts.table ?? true;
  const nameOf = (id: number) => mcData.items[id].name as string;
  type R = { requiresTable: boolean; delta: Array<{ id: number; count: number }> };
  const can = (r: R, times: number, t: unknown) =>
    (!r.requiresTable || Boolean(t)) && r.delta.every((d) => (inv.get(nameOf(d.id)) ?? 0) + d.count * times >= 0);
  const world = [
    ...(table ? ["crafting_table"] : []),
    ...(opts.nearbyLog ? [opts.nearbyLog] : [])
  ].map((name) => ({ name, position: { x: 1, y: 0, z: 0 } }));
  const bot = {
    registry: mcData,
    entity: { position: { x: 0, y: 0, z: 0, distanceTo: () => 1 } },
    inventory: {
      items: () => [...inv].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count, type: mcData.itemsByName[name].id }))
    },
    findBlock: (q: { matching: (b: { name: string }) => boolean }) => world.find((b) => q.matching(b)) ?? null,
    findBlocks: () => [],
    blockAt: () => null,
    recipesAll: (id: number, _m: unknown, t: unknown) => Recipe.find(id, null).filter((r: R) => !r.requiresTable || t),
    recipesFor: (id: number, _m: unknown, _c: number, t: unknown) => Recipe.find(id, null).filter((r: R) => can(r, 1, t)),
    craft: async (r: R, times: number, t: unknown) => {
      if (!can(r, times, t)) throw new Error("missing ingredient");
      for (const d of r.delta) inv.set(nameOf(d.id), (inv.get(nameOf(d.id)) ?? 0) + d.count * times);
    }
  };
  const instance = {
    bot,
    status: "online",
    getLogger: () => ({ warn() {}, info() {}, error() {} }),
    build: { stock: { stockOf: () => 0 } },
    gather: {
      runCollectBlock: async (name: string, target: number) => {
        gathered.push(name);
        inv.set(name, Math.max(target, inv.get(name) ?? 0));
      }
    }
  } as never;
  const craft = async (item: string, count: number) => {
    try {
      await runSmartCraftInline(instance, item, count, { cancelled: false } as never, () => {});
      return "ok";
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };
  return { inv, gathered, craft, instance };
}

async function craftChains() {
  console.log("craft chains whose ingredients share a raw material");
  // [item, count, inventory, what may be gathered]
  const cases: Array<[string, number, Record<string, number>, RegExp | null]> = [
    ["wooden_pickaxe", 1, { oak_planks: 5 }, null],
    ["wooden_pickaxe", 1, { oak_planks: 3, oak_log: 4 }, null],
    ["wooden_pickaxe", 1, { oak_log: 2 }, null],
    ["wooden_pickaxe", 1, { birch_planks: 3, oak_planks: 2 }, null],
    ["wooden_pickaxe", 1, { oak_planks: 4 }, /^oak_log$/],
    ["wooden_sword", 1, { oak_planks: 3 }, /^oak_log$/],
    ["oak_fence", 3, { oak_planks: 5 }, /^oak_log$/],
    ["iron_pickaxe", 1, { iron_ingot: 3, oak_planks: 2 }, null],
    ["stick", 4, { oak_planks: 8 }, null],
    ["chest", 1, { cherry_log: 2 }, null]
  ];
  for (const [item, count, start, mayGather] of cases) {
    const b = craftBot(start);
    const res = await b.craft(item, count);
    const gatherOk = mayGather ? b.gathered.length > 0 && b.gathered.every((n) => mayGather.test(n)) : b.gathered.length === 0;
    assert(`${item} x${count} from ${JSON.stringify(start)}`, res === "ok" && gatherOk && (b.inv.get(item) ?? 0) >= count,
      `${res}, gathered ${b.gathered.join(",") || "-"}`);
  }
  const birch = craftBot({}, { nearbyLog: "birch_log" });
  const res = await birch.craft("stick", 4);
  assert("empty inventory: cuts the trees that are nearby", res === "ok" && birch.gathered.every((n) => n === "birch_log"), birch.gathered.join(","));

  const steps = (start: Record<string, number>, item: string, table = true) =>
    smartPreviewPlan(craftBot(start, { table }).instance, item, 1).map((s) => `${s.kind}:${s.item}`).join(" ");
  assert("preview: enough planks needs no gathering", steps({ oak_planks: 5 }, "wooden_pickaxe") === "craft:stick craft:wooden_pickaxe", steps({ oak_planks: 5 }, "wooden_pickaxe"));
  assert("preview: planks used by the sticks are missing for the head", /gather:oak_log/.test(steps({ oak_planks: 4 }, "wooden_pickaxe")), steps({ oak_planks: 4 }, "wooden_pickaxe"));
  assert("preview: 8 planks make a chest at a table", !/gather/.test(steps({ oak_planks: 8 }, "chest")));
  assert("preview: without a table 8 planks are not enough", /gather/.test(steps({ oak_planks: 8 }, "chest", false)), steps({ oak_planks: 8 }, "chest", false));
  assert("preview: 3 logs make table and chest", !/gather/.test(steps({ oak_log: 3 }, "chest", false)), steps({ oak_log: 3 }, "chest", false));
}

/**
 * Collecting crafts what it cannot find, and crafting collects what it has no recipe for. Both real
 * here, for every item of the game: whatever comes out of it, it has to come to an end.
 */
async function everyItemEnds() {
  console.log("crafting and collecting never go round in circles");
  const LIMIT = 250;
  const endless: string[] = [];
  let made = 0;
  const names = Object.keys(mcData.itemsByName as Record<string, unknown>).filter((n) => n !== "air");
  const one = async (item: string, collect: boolean, banned: string[]) => {
    const b = craftBot({});
    const token = { cancelled: false } as { cancelled: boolean };
    let calls = 0;
    const count = () => {
      if (++calls <= LIMIT) return;
      token.cancelled = true;
      throw new Error("endless");
    };
    const put = (name: string, n: number) => b.inv.set(name, Math.max(n, b.inv.get(name) ?? 0));
    const inst = b.instance as unknown as Record<string, Record<string, unknown>>;
    inst.config = { inventory: { bannedItems: banned }, movement: {} };
    inst.craft = {
      canCraft: (n: string) => smartCanCraft(b.instance, n),
      runCraftInline: async (n: string, k: number) => (count(), runSmartCraftInline(b.instance, n, k, token as never, () => {}))
    };
    inst.gather = {
      runCollectWood: async (n: number, log?: string) => (count(), put(log ?? "oak_log", n)),
      runMine: async (ore: string, n: number) => {
        count();
        const block = Block.fromStateId(mcData.blocksByName[`${normalizeOreName(ore)}_ore`]?.minStateId ?? mcData.blocksByName.iron_ore.minStateId, 0);
        await ensureToolFor(b.instance, inst.bot as never, block, token as never, () => {});
        put(ore, (b.inv.get(ore) ?? 0) + n);
      },
      runCollectBlock: async (n: string, k: number, _t: unknown, _r: unknown, mode?: "add" | "target") => {
        count();
        if (/^(cobblestone|cobbled_deepslate|blackstone)$/.test(n)) await ensureToolFor(b.instance, inst.bot as never, Block.fromStateId(mcData.blocksByName.stone.minStateId, 0), token as never, () => {});
        await runSmartCollectBlock(b.instance, n, k, token as never, () => {}, mode).catch(() => count());
        put(n, k); // found lying around
      }
    };
    const work = collect ? (inst.gather.runCollectBlock as (n: string, k: number) => Promise<void>)(item, 1) : runSmartCraftInline(b.instance, item, 1, token as never, () => {});
    await work.then(() => made++, () => undefined);
    if (calls > LIMIT) endless.push(`${collect ? "collect" : "craft"} ${item}`);
  };
  await Promise.all(names.flatMap((n) => [one(n, false, []), one(n, true, [])]));
  await Promise.all(["cobblestone", "raw_iron", "iron_pickaxe", "furnace"].map((n) => one(n, true, ["wooden_pickaxe"])));
  assert(`${names.length} items, made and collected`, endless.length === 0 && made > names.length / 2, `${made} made; endless: ${endless.slice(0, 12).join(", ")}`);
}

craftChains().then(everyItemEnds).then(async () => {
  console.log("a place for the crafting table");
{
  type B = { name: string; boundingBox: string };
  const air: B = { name: "air", boundingBox: "empty" };
  const stone: B = { name: "stone", boundingBox: "block" };
  const world = (open: (x: number, y: number, z: number) => boolean, extra: Record<string, B> = {}) => (x: number, y: number, z: number) =>
    extra[`${x},${y},${z}`] ?? (open(x, y, z) ? air : stone);
  const at = { x: 0.5, y: 10, z: 0.5 };
  const flat = portableSpots(at, world((_x, y) => y >= 10));
  assert("flat ground: beside the bot, on the ground", flat[0]?.cell.y === 10 && flat[0]?.side.y === 1 && Math.abs(flat[0].cell.x) + Math.abs(flat[0].cell.z) === 1);
  const pit = portableSpots(at, world((x, y, z) => y >= 11 || (x === 0 && z === 0 && y === 10)));
  assert("a pit one block deep: on its edge", pit[0]?.cell.y === 11 && pit[0]?.on.y === 10);
  assert("closed in on all sides: nothing", portableSpots(at, world((x, y, z) => x === 0 && z === 0 && y >= 10 && y < 12)).length === 0);
  assert("never in the bot's own body", flat.concat(pit).every((s) => !(s.cell.x === 0 && s.cell.z === 0 && s.cell.y < 12)));
  const grass = portableSpots(at, world((_x, y) => y >= 10, Object.fromEntries([-2, -1, 0, 1, 2].flatMap((x) => [-2, -1, 0, 1, 2].map((z) => [`${x},10,${z}`, { name: "short_grass", boundingBox: "empty" }])))));
  assert("grass does not count as taken", grass[0]?.cell.y === 10);
  const chests = portableSpots(at, world((_x, y) => y >= 10, Object.fromEntries([[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => [`${x},9,${z}`, { name: "chest", boundingBox: "block" }]))));
  assert("not clicked on a chest", chests.every((s) => !(s.on.y === 9 && Math.abs(s.on.x) + Math.abs(s.on.z) === 1)));
}

console.log("wood: trees, not houses");
{
  const world = new Map<string, { name: string; props?: Record<string, unknown> }>();
  const put = (x: number, y: number, z: number, name: string, props?: Record<string, unknown>) => world.set(`${x},${y},${z}`, { name, props });
  const at = (p: Vec3) => {
    const b = world.get(`${p.x},${p.y},${p.z}`);
    return { name: b?.name ?? "air", position: p, getProperties: () => b?.props ?? {} };
  };
  const trunk = (x: number, z: number, h: number) => {
    for (let y = 0; y < h; y++) put(x, y, z, "oak_log");
    return at(new Vec3(x, 0, z));
  };
  const tree = trunk(0, 0, 5);
  put(1, 4, 0, "oak_leaves", { persistent: false, distance: 1 });
  put(1, 0, 0, "oak_fence"); // a garden round the tree
  assert("a tree with leaves is a tree, also beside a fence", !isPartOfHouse(tree, at));
  assert("a bare trunk that stands alone is one too", !isPartOfHouse(trunk(20, 0, 4), at));
  const post = trunk(40, 0, 4);
  put(41, 2, 0, "oak_planks");
  assert("the corner post of a house stays", isPartOfHouse(post, at));
  put(40, 5, 1, "oak_leaves", { persistent: true });
  assert("also under leaves somebody put on the roof", isPartOfHouse(post, at));
  assert("the stem of a melon is no wood", !isLogName("melon_stem") && !isLogName("attached_pumpkin_stem") && !isLogName("mushroom_stem") && isLogName("crimson_stem") && isLogName("cherry_log"));
}

console.log("gather: dry ground before the lake");
{
  const cell = (name: string) => ({ name, boundingBox: name === "water" || name === "air" ? "empty" : "block" });
  const lake = (x: number, y: number) => cell(y > 60 ? "air" : y === 60 && x < 5 ? "water" : "dirt");
  const sunk = { name: "dirt", position: { x: 0, y: 59, z: 0 } };
  const shore = { name: "dirt", position: { x: 9, y: 60, z: 0 } };
  assert("under water is open, but not dry", isWithinWalk(sunk, 61, lake) && !isWithinWalk(sunk, 61, lake, "dry") && isWithinWalk(sunk, 61, lake, "shallow"));
  const deep = (x: number, y: number) => cell(y > 60 ? "air" : y >= 58 && x < 5 ? "water" : "dirt");
  assert("three deep is not shallow", isOpenBlock({ name: "dirt", position: { x: 0, y: 57, z: 0 } }, deep) && !isOpenBlock({ name: "dirt", position: { x: 0, y: 57, z: 0 } }, deep, "shallow"));
  assert("the shore is dry", isWithinWalk(shore, 61, lake, "dry") && isOpenBlock(shore, lake, "dry"));
}

console.log("gather: a drop the bot can get");
{
  const solid = { name: "stone", boundingBox: "block" };
  const air = { name: "air", boundingBox: "empty" };
  // ground up to 9, a wall from x = 5 on up to 14
  const wall = (x: number, y: number) => (y < 10 || (x >= 5 && y < 15) ? solid : air);
  const of = (x: number, y: number, z = 0) => ({ name: "stone", position: { x, y, z } });
  assert("ground, and the wall at foot and head height", dropWithinReach(of(0, 9), wall) && dropWithinReach(of(5, 10), wall) && dropWithinReach(of(5, 11), wall));
  assert("high up in the wall it falls down to the hole above the foot: no", !dropWithinReach(of(5, 13), wall));
  const undercut = (x: number, y: number, z: number) => (z === 0 && y === 10 && (x === 5 || x === 6) ? air : wall(x, y));
  assert("behind a hole one block high: no", !dropWithinReach(of(7, 10), undercut));
  const cliff = (x: number, y: number) => (x < 3 && y < 10 ? solid : air);
  assert("over a cliff: no", !dropWithinReach(of(8, 9), cliff));
  // the bot stands at 10; the block at 9 beside it is dug out below a lid at 11
  const lid = (x: number, y: number) => (y < 10 || (x >= 5 && y >= 11) ? solid : air);
  assert("one step down below a lid: not from above, but from the same height", !dropWithinReach(of(6, 9), lid, 10) && dropWithinReach(of(6, 9), lid, 9));
  assert("one step down in the open: yes", dropWithinReach(of(2, 9), lid, 10));
}

console.log("mining: safe ore, the right tool, fuel");
for (const version of ["1.8.8", "1.12.2", "1.21.11"]) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const registry = require("prismarine-registry")(version);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const BlockOf = require("prismarine-block")(registry);
  const block = (name: string) => BlockOf.fromStateId(registry.blocksByName[name].minStateId ?? registry.blocksByName[name].id << 4, 0);
  const carrying = (...items: Array<[string, number]>) => ({ registry, inventory: { items: () => items.map(([name, count]) => ({ name, count, type: registry.itemsByName[name].id })) } }) as unknown as Bot;
  assert(
    `${version}: a drop only with the right tool`,
    !canGetDrop(carrying(), block("stone")) && canGetDrop(carrying(), block("dirt")) && canGetDrop(carrying(["wooden_pickaxe", 1]), block("stone")) &&
      !canGetDrop(carrying(["stone_pickaxe", 1], ["golden_pickaxe", 1]), block("diamond_ore")) && canGetDrop(carrying(["dirt", 3], ["iron_pickaxe", 1]), block("diamond_ore"))
  );
  assert(
    `${version}: makes the cheapest tool that does it`,
    toolToMake(carrying(), block("stone"), []) === "wooden_pickaxe" && toolToMake(carrying(), block("iron_ore"), []) === "stone_pickaxe" && toolToMake(carrying(), block("diamond_ore"), []) === null &&
      toolToMake(carrying(["iron_ingot", 3]), block("diamond_ore"), []) === "iron_pickaxe" && toolToMake(carrying(), block("stone"), ["wooden_pickaxe"]) === "stone_pickaxe" && toolToMake(carrying(), block("obsidian"), []) === null
  );
}
{
  const world = (cells: Record<string, string>) => (x: number, y: number, z: number) => {
    const name = cells[`${x},${y},${z}`] ?? "stone";
    return { name, boundingBox: name === "stone" ? "block" : "empty" };
  };
  const p = { x: 0, y: 0, z: 0 };
  assert("ore next to lava is seen on all six sides", ["1,0,0", "-1,0,0", "0,1,0", "0,-1,0", "0,0,1", "0,0,-1"].every((c) => lavaBeside(world({ [c]: "lava" }), p)) && !lavaBeside(world({ "1,1,0": "lava", "1,0,0": "water" }), p));
  const under = (cells: Record<string, string>) => (x: number, y: number, z: number) => ({ name: cells[y] ?? "air", boundingBox: ["air", "lava", "water"].includes(cells[y] ?? "air") ? "empty" : "block" });
  assert("the block under the feet may go when there is ground right below", safeUnder(under({ "62": "stone" }), { x: 0, y: 64, z: 0 }));
  assert("and stays above lava or a deep hole", !safeUnder(under({ "62": "lava" }), { x: 0, y: 64, z: 0 }) && !safeUnder(under({ "59": "stone" }), { x: 0, y: 64, z: 0 }));
  const corner = (cells: Record<string, string>) => {
    const steps = [{ x: 1, y: 64, z: 1, cost: 1.4 }, { x: 1, y: 64, z: 0, cost: 1 }];
    avoidLavaCorners(
      { getBlock: (n, dx, dy, dz) => { const name = cells[`${n.x + dx},${n.y + dy},${n.z + dz}`] ?? (n.y + dy < 64 ? "stone" : "air"); return { name, physical: !["air", "lava"].includes(name) }; } },
      { x: 0, y: 64, z: 0 },
      steps
    );
    return steps;
  };
  const wallAndLava = corner({ "1,63,0": "lava", "0,64,1": "stone" });
  assert("no slanting step between a wall and lava", wallAndLava.length === 1 && wallAndLava[0]!.cost === 1);
  assert("past open lava it costs more, on firm ground nothing", corner({ "1,63,0": "lava" })[0]!.cost > 20 && corner({ "0,64,1": "stone" })[0]!.cost === 1.4);
  const deepCorner = (open: Record<string, string>, y = 64) => {
    const steps = [{ x: 1, y, z: 1, cost: 1.4 }, { x: 1, y: 64, z: 0, cost: 1 }];
    avoidDeepCorners({ getBlock: (n, dx, dy, dz) => { const name = open[`${n.x + dx},${n.z + dz}`] ?? "floor"; const at = n.y + dy; return { name, physical: name === "wall" ? at < 67 : name === "floor" ? at < 64 : name === "step" ? at < 62 : false, height: at + 1 }; } }, { x: 0, y: 64, z: 0 }, steps);
    return steps.length;
  };
  assert("no slanting step between a wall and the deep", deepCorner({ "1,0": "air", "0,1": "wall" }) === 1 && deepCorner({ "1,0": "wall", "0,1": "air" }) === 1);
  assert("but past two open sides, above a low floor, or up a block", deepCorner({ "1,0": "air", "0,1": "air" }) === 2 && deepCorner({ "1,0": "step", "0,1": "wall" }) === 2 && deepCorner({ "1,0": "air", "0,1": "wall" }, 65) === 2);
  const fromHatch = (wallTop: number) => {
    const steps = [{ x: 1, y: 63, z: 1, cost: 1.4 }];
    const top = (x: number, z: number) => (x === 0 && z === 0 ? 63.19 : x === 1 && z === 1 ? 63 : x === 0 ? wallTop : -9);
    avoidDeepCorners({ getBlock: (n, dx, dy, dz) => ({ name: "x", physical: n.y + dy < top(n.x + dx, n.z + dz), height: Math.min(n.y + dy + 1, top(n.x + dx, n.z + dz)) }) }, { x: 0, y: 64, z: 0 }, steps);
    return steps.length;
  };
  assert("from a shut hatch over the deep a block beside it is a wall, too", fromHatch(64) === 0 && fromHatch(63) === 1);
  assert("a buried ore has no open side", !hasOpenSide(world({}), p) && hasOpenSide(world({ "0,-1,0": "air" }), p));
  assert("ore names, old ones too", oreVariants("minecraft:deepslate_iron_ore").join() === "iron_ore,deepslate_iron_ore" && oreVariants("quartz").includes("quartz_ore") && oreVariants("redstone").includes("lit_redstone_ore") && oreInventoryNames("raw_iron").has("raw_iron"));
  assert("fuel lasts as long as in the game", burns("coal") === 8 && burns("charcoal") === 8 && burns("oak_planks") === 1.5 && burns("stick") === 0.5 && burns("beef") === 0);
}

console.log("furnace: ends with the last piece, adds fuel, says what is wrong");
{
  /** a furnace whose clock runs with the waiting of the code that uses it */
  const furnace = (msPerPiece: number) => {
    const s = { input: 0, fuel: 0, heat: 0, out: 0, used: 0, at: Date.now() };
    const run = () => {
      while (Date.now() - s.at >= msPerPiece) {
        s.at += msPerPiece;
        if (!s.input) continue;
        if (s.heat <= 0 && s.fuel > 0) {
          s.fuel--;
          s.used++;
          s.heat += 2;
        }
        if (s.heat <= 0) continue;
        s.heat--;
        s.input--;
        s.out++;
      }
    };
    const slot = (count: number, name: string) => (run(), count ? { name, count } : null);
    return {
      state: s,
      inputItem: () => (run(), slot(s.input, "raw_iron")),
      fuelItem: () => (run(), slot(s.fuel, "oak_planks")),
      outputItem: () => (run(), slot(s.out, "iron_ingot")),
      putInput: async (_t: number, _m: number | null, n: number) => void (run(), (s.input += n)),
      putFuel: async (_t: number, _m: number | null, n: number) => void (run(), (s.fuel += n)),
      takeOutput: async () => void (s.out = 0),
      close: () => undefined
    };
  };
  const pile = (name: string, count: number) => ({ name, count, type: 1, metadata: null });
  const token = { cancelled: false } as never;
  const good = furnace(300);
  let told = 0;
  const from = Date.now();
  const n = await bake(good, pile("raw_iron", 4), 300, [pile("oak_planks", 10)], token, (k) => (told += k));
  assert("four pieces, and no waiting after them", n === 4 && told === 4 && Date.now() - from < 2600, `${n} pieces, ${Date.now() - from} ms`);
  const dry = furnace(300);
  dry.state.fuel = 1; // left there by somebody
  assert("adds its own fuel when that of others is burnt", (await bake(dry, pile("raw_iron", 4), 300, [pile("oak_planks", 10)], token, () => undefined)) === 4);
  const why = async (o: ReturnType<typeof furnace>, fuels: ReturnType<typeof pile>[]) => bake(o, pile("raw_iron", 4), 300, fuels, token, () => undefined).then(() => "", (e: Error) => e.message);
  assert("no fuel at all is said at once", (await why(furnace(300), [])) === "No fuel for the furnace");
  assert("too little fuel ends with a reason", (await why(furnace(300), [pile("oak_planks", 1)])) === "The fuel ran out");
  const items = [pile("oak_planks", 5), pile("coal", 2), pile("oak_log", 3), pile("dirt", 9)];
  const list = fuelsOf({ inventory: { items: () => items } } as never, (name) => (name === "oak_planks" ? 2 : name === "oak_log" ? 0 : 99));
  assert("coal first, and not the wood a recipe needs", list.map((f) => `${f.name}${f.count}`).join() === "coal2,oak_planks2");
}

console.log("library fixes: recipes per bot, dropped items, old entity names");
{
  const botOf = (version: string) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const registry = require("prismarine-registry")(version);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const R = require("prismarine-recipe")(registry).Recipe;
    const bot = { registry, recipesFor: () => [], recipesAll: (id: number) => R.find(id, null), on: () => undefined, once: () => undefined };
    installLibraryFixes(bot as never);
    return bot;
  };
  const olds = botOf("1.15.2");
  const news = botOf("1.21.11");
  const names = (b: ReturnType<typeof botOf>) => {
    const list = b.recipesAll(b.registry.itemsByName.crafting_table.id) as Array<{ delta: Array<{ id: number; count: number }> }>;
    return list.length > 0 && list.every((r) => r.delta.some((d) => d.count < 0 && /_planks$/.test(b.registry.items[d.id]?.name ?? "")));
  };
  assert("two versions in one panel keep their own recipes", names(olds) && names(news) && names(olds));

  assert(
    "names of 1.8 become the ones used since",
    ["Villager", "PigZombie", "CaveSpider", "EntityHorse", "Item", "zombie", "Fishing Hook"].map(modernEntityName).join() ===
      "villager,zombie_pigman,cave_spider,horse,item,zombie,fishing_bobber"
  );

  const second = (world: ReturnType<typeof lostGround>, grounded: boolean, n: number) => Array.from({ length: n }, () => world.second(grounded)).filter(Boolean).length;
  const look = lostGround();
  assert("a bot that has not seen the world yet waits for it", second(look, false, 60) === 0);
  look.sent();
  assert("a teleport into a part the server still has to send is no loss", second(look, true, 3) + second(look, false, 9) + second(look, true, 1) + second(look, false, 9) === 0);
  assert("no ground for ten seconds is, and it is told once", second(look, false, 1) === 1 && second(look, false, 60) === 0);
  const parse = (raw: unknown) => raw;
  const raw = { blockId: 4, itemCount: 2 };
  assert("a dropped item is found wherever the version keeps it", readDroppedItem({ name: "Item", metadata: { 0: 0, 10: raw } }, parse) === raw && readDroppedItem({ name: "item", metadata: [0, null, { itemId: 7, itemCount: 1 }] }, parse) !== null);
  assert(
    "a dropped item without its data yet does not throw",
    readDroppedItem({ name: "item" }, parse) === null && readDroppedItem({ name: "item", metadata: [] }, parse) === null && readDroppedItem({ name: "zombie", metadata: [raw] }, parse) === null
  );
}

console.log("a full inventory");
{
  const cobble = (n: number) => ({ name: "cobblestone", count: n, stackSize: 64 });
  const dirt = (n: string) => n === "dirt";
  assert("a free slot is room, a full bag is none", hasRoomFor([cobble(64)], 1, dirt) && !hasRoomFor([cobble(64)], 0, dirt));
  assert("a stack that is not full is room only for its own kind", hasRoomFor([cobble(60)], 0, (n) => n === "cobblestone") && !hasRoomFor([cobble(60)], 0, dirt));
  const bag = ["cobblestone", "iron_pickaxe", "bread", "dirt", "chest", "white_bed", "diamond", "diamond", "lava_bucket"].map((name) => ({ name, count: 1, stackSize: 64 }));
  assert("tools, food and what is gathered stay", spareItems(bag, dirt, (n) => n === "bread").join() === "cobblestone,diamond");
}

console.log("how many are still to be gathered");
{
  const job = new GatherJob(10);
  assert("ten more than the 500 there are", job.target(500, 510) === 510 && job.target(504, 510) === 510);
  assert("an interrupted job goes on, it does not start again", job.target(504, 514) === 510);
  assert("a bot that died does not gather its old 500 again", job.target(0, 10) === 10 && job.target(4, 14) === 10);
  const total = new GatherJob();
  assert("a total stays the total", total.target(3, 64) === 64 && total.target(0, 64) === 64);
}

console.log("one chest after the other");
{
  const V = (x: number) => new Vec3(x, 64, 0);
  const box = (x: number, name: string, props: Record<string, unknown>) => ({ name, position: V(x), getProperties: () => props });
  const world = [box(0, "chest", { type: "left", facing: "north" }), box(1, "chest", { type: "right", facing: "north" }), box(2, "chest", { type: "single", facing: "north" }), box(3, "barrel", { facing: "up" }), box(4, "barrel", { facing: "up" })];
  const bot = { blockAt: (p: Vec3) => world[p.x] ?? null } as never;
  const seen = (x: number, tried: number[]) => alreadyTried(bot, world[x] as never, tried.map(V));
  assert("the other half of a double chest is the same chest", seen(1, [0]) && seen(0, [1]));
  assert("a chest or a barrel beside it is another one", !seen(2, [1]) && !seen(4, [3]) && seen(4, [4]));
}

console.log("a job cut short by a lost connection");
{
  let t = 0;
  const job = (type: string) => ({ def: { type, label: type, priority: 50, params: {} }, makeRunner: () => async () => {} });
  const home = { x: 0, y: 64, z: 0, dimension: "overworld" };
  const wait = (r: ResumeJobs, at: typeof home, ms: number) => {
    for (const end = t + ms; t < end; t += 500) {
      const got = r.poll(at);
      if (got) return got;
    }
    return null;
  };
  const r = new ResumeJobs(() => t);
  const dig = job("collect-block");
  assert("gathering is kept, a fight is not", r.save([dig, job("attack"), job("build"), job("withdraw")], home) === 1);
  const got = wait(r, { ...home, x: 5 }, 10_000);
  assert("it goes on where the bot was", Array.isArray(got) && got[0] === dig && r.waiting === 0);
  r.save([dig], home);
  assert("not in the lobby", wait(r, { ...home, x: 900 }, 60_000) === null && Array.isArray(wait(r, home, 5_000)));
  r.save([job("mine")], home);
  assert("not in another world, and not for ever", wait(r, { ...home, dimension: "the_nether" }, 120_000) === "gone" && r.waiting === 0);
  r.save([dig], home);
  wait(r, home, 5_000);
  assert("a job that gets the bot kicked again and again ends", r.save([dig], home) === 0);
  t += 11 * 60_000;
  assert("later it counts anew", r.save([dig], home) === 1);
  r.drop();
  assert("stop means stop", r.waiting === 0 && r.poll(home) === null);
}

console.log("fire, lava and buckets");
{
  assert("the flames are read from what the server sends", isBurning({ metadata: [1] }) && isBurning({ metadata: [9] }) && !isBurning({ metadata: [8] }) && !isBurning({}) && !isBurning(null));
  const fluid = (name: string, level: number) => ({ name, metadata: level, getProperties: () => ({ level }) }) as never;
  assert("a bucket takes only a source", isSource(fluid("water", 0), "water") && !isSource(fluid("water", 3), "water") && !isSource(fluid("lava", 0), "water"));
  const eye = new Vec3(0.5, 65.62, 0.5);
  const ground = (hole: Vec3) => (p: Vec3) => p.y < 64 && !p.equals(hole);
  const near = new Vec3(2, 63, 0);
  assert("water in the ground two blocks away is seen past its edge", pointOnFluid(eye, near, ground(near)) !== null);
  assert("under a block or out of reach it is not", pointOnFluid(eye, new Vec3(2, 62, 0), (p) => p.y < 64 && !(p.y === 62 && p.x === 2)) === null && pointOnFluid(eye, new Vec3(9, 63, 0), ground(new Vec3(9, 63, 0))) === null);

  const land = (special: Record<string, string>) => (x: number, y: number, z: number) => {
    const name = special[`${x},${y},${z}`] ?? (y < 64 ? "stone" : "air");
    return { name, boundingBox: /air|fire|lava|water/.test(name) ? "empty" : "block" };
  };
  const at = { x: 0.5, y: 64, z: 0.5 };
  const one = wayOut(land({ "0,64,0": "fire" }), at, 7);
  assert("one step off a single fire", one?.length === 1);
  const walled = { "0,64,0": "fire", ...Object.fromEntries([[1, 0], [-1, 0], [0, -1]].flatMap(([x, z]) => [[`${x},64,${z}`, "stone"], [`${x},65,${z}`, "stone"]])) };
  const only = wayOut(land(walled), at, 7);
  assert("round the walls", only?.[0]?.z === 1 && only[0].x === 0);
  const pool: Record<string, string> = {};
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) pool[`${x},63,${z}`] = "lava";
  const up = wayOut(land(pool), { x: 0.5, y: 63.2, z: 0.5 }, 7);
  const last = up?.[up.length - 1];
  assert("out of a lava pool onto its bank", Boolean(last && last.y === 64 && Math.max(Math.abs(last.x), Math.abs(last.z)) === 2));
  const box = (x: number, y: number, z: number) => (x === 0 && z === 0 && (y === 64 || y === 65) ? { name: y === 64 ? "fire" : "air", boundingBox: "empty" } : { name: "stone", boundingBox: "block" });
  assert("walled in there is none", wayOut(box, at, 7) === null);
}

console.log("under water at work");
{
  const bot = { pathfinder: { goal: null as unknown }, targetDigBlock: null as unknown };
  const instance = { tasks: { currentSummary: { type: "dig-area" } as unknown } };
  const guard = new WaterGuardService(instance as never) as unknown as { isWorking(b: unknown): boolean; workedAt: number };
  assert("a job that never moved or dug is not at work", !guard.isWorking(bot));
  bot.targetDigBlock = {};
  assert("digging is work", guard.isWorking(bot));
  bot.targetDigBlock = null;
  assert("the pause before the next block belongs to it", guard.isWorking(bot));
  guard.workedAt -= 2_000;
  assert("a long stop does not", !guard.isWorking(bot));
  bot.pathfinder.goal = {};
  instance.tasks.currentSummary = null;
  assert("without a task the guard takes over at once", !guard.isWorking(bot));
}

console.log("dropping");
{
  const clicks: string[] = [];
  const window = (start: number) => ({ slots: [] as unknown[], inventoryStart: start, updateSlot: (slot: number) => clicks.push(`told ${slot}`) });
  const bot = { inventory: window(9), currentWindow: null as unknown, clickWindow: async (...a: number[]) => void clicks.push(a.join("/")) };
  await dropFrom(bot as never, { slot: 36, count: 20 }, 3);
  assert("some of a stack: one press of the drop key for each", clicks.join() === "36/0/4,36/0/4,36/0/4,told 36", clicks.join());
  clicks.length = 0;
  await dropFrom(bot as never, { slot: 36, count: 20 }, 20);
  assert("a whole stack at once", clicks.join() === "36/1/4,told 36", clicks.join());
  clicks.length = 0;
  bot.currentWindow = window(27);
  await dropFrom(bot as never, { slot: 36, count: 20 }, 20);
  assert("looking straight ahead a thrown item lies about four blocks away", throwDistance(0) > 3 && throwDistance(0) < 4.6, String(throwDistance(0)));
  let look = [0, 0];
  let jerk = 0;
  const head = { position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 };
  const thrower = {
    entity: head,
    look: async (y: number, p: number) => {
      jerk = Math.max(jerk, Math.abs(p - head.pitch));
      [head.yaw, head.pitch] = look = [y, p];
    },
    waitForTicks: async () => {}
  };
  for (const [x, z, y] of [[2, 0, 64], [0, -1.3, 64], [-2.5, 1, 63]] as const) {
    await aimThrow(thrower as never, { x, y, z });
    const off = Math.abs(throwDistance(look[1]!, 64 - y) - Math.max(1.9, Math.hypot(x, z)));
    const way = Math.abs(-Math.sin(look[0]!) * Math.hypot(x, z) - x) + Math.abs(-Math.cos(look[0]!) * Math.hypot(x, z) - z);
    assert(`thrown to the feet at ${x} ${y} ${z}, but never into the bot's own reach`, off < 0.15 && way < 1e-6, `${off} ${way}`);
  }
  assert("the head tilts step by step: a single jerk went unheard, and the stacks flew past", jerk > 0 && jerk < 0.27, String(jerk));
  const wall = new Set(["3,64,0", "0,64,1"]);
  const land = { entity: { position: new Vec3(0.6, 64, 0.5) }, blockAt: (p: Vec3) => (p.y < 64 || wall.has(`${p.x},${p.y},${p.z}`) ? { name: "stone", boundingBox: "block" } : { name: "air", boundingBox: "empty" }) };
  const back = stepBackFrom(land as never, { x: 0.5, y: 64, z: 0.5 });
  assert("too near to throw: two blocks back, not through the wall", back !== null && Math.hypot(back.x, back.z) === 2 && back.z !== 2, String(back));
  assert("with a chest open the slot has another number", clicks.join() === "54/1/4,told 54", clicks.join());
}

if (failures > 0) {
    console.error(`\ngather-craft-deposit-unit failed (${failures})`);
    process.exit(1);
  }
  console.log("\ngather-craft-deposit-unit passed");
});
