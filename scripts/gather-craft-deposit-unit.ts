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
  dropMatchesRequested,
  makeDirectGatherMatcher
} from "../server/src/modules/gather/smartGather";
import { recipeIngredients, selectRecipe } from "../server/src/modules/craft/smartCraft";
import { countPlayerItemsInWindow } from "../server/src/modules/inventory/chestOps";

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

if (failures > 0) {
  console.error(`\ngather-craft-deposit-unit failed (${failures})`);
  process.exit(1);
}
console.log("\ngather-craft-deposit-unit passed");
