/**
 * Regression unit tests for issues #46, #47, #48, and #49:
 * - #46: collect_blocks palette matching with null block.position
 * - #47: mine_ore drop matching for raw_iron, raw_copper, raw_gold (normal + deepslate) and other ores
 * - #48: craft_item recipe selection ignores raw registry recipes without delta & parses fallback shapes
 * - #49: deposit_items / withdrawFromChest reads active container window player slots before close
 */
import type { Bot } from "mineflayer";
import {
  DROP_SOURCE_BLOCKS,
  directBlockMatcher,
  dropLanded,
  isNaturalGround,
  stepIsSafe,
  isOpenBlock,
  isWithinWalk,
  dropMatchesRequested,
  makeDirectGatherMatcher
} from "../server/src/modules/gather/smartGather";
import { recipeIngredients, runSmartCraftInline, selectRecipe, smartPreviewPlan } from "../server/src/modules/craft/smartCraft";
import { countPlayerItemsInWindow } from "../server/src/modules/inventory/chestOps";
import { pickChestSpot } from "../server/src/modules/inventory/autoStorage";
import { planStage } from "../server/src/modules/build/stage";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const mcData = require("minecraft-data")("1.21.11");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Recipe = require("prismarine-recipe")(mcData).Recipe;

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

craftChains().then(() => {
  if (failures > 0) {
    console.error(`\ngather-craft-deposit-unit failed (${failures})`);
    process.exit(1);
  }
  console.log("\ngather-craft-deposit-unit passed");
});
