/**
 * Pure build decisions. No Minecraft server and no compiled dist.
 * These are the current skip, facing, scaffold, and schematic rules.
 */
import { nextToClear, ScaffoldTracker } from "../server/src/modules/build/scaffold";
import { findStand, isShutIn, towerSpots } from "../server/src/modules/build/tower";
import * as path from "path";
import { Vec3 } from "vec3";
import { isBedHead, isUpperHalf, nameOnServer, shouldSkipBlock } from "../server/src/modules/build/blocks";
import {
  isAirLike,
  isGravityBlock,
  isLiquid,
  isReplaceableBlock,
  isUnbreakable,
  namesMatch,
  oppositeFacing
} from "../server/src/modules/build/maneuver";
import { attachOffset, cardinalOfYaw, hingeCursor, hingeNeighbors, isTurned, lookFor, needsNeighbor, preferredOffsets, wantedHalf, yawOfCardinal } from "../server/src/modules/build/attach";
import { assertSchematicId, resolveSchematicFile } from "../server/src/modules/build/pathSafe";
import { isScaffoldFamily } from "../server/src/modules/build/tools";
import { applyTransform, normalizeRotateY } from "../server/src/modules/build/transform";
import { materialsOf, nextStep, takesMore } from "../server/src/modules/build/finish";
import { itemNameForBlock, leftOpen, placeBlockAt } from "../server/src/modules/build/place";
import { pickBestWeaponName, weaponScore } from "../server/src/modules/combat/weapons";

let failures = 0;
const ok = (name: string) => console.log(`  ok ${name}`);
const fail = (name: string, detail?: string) => {
  failures++;
  console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`);
};
const assert = (name: string, cond: boolean, detail?: string) => (cond ? ok(name) : fail(name, detail));

function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

/** A world of named blocks and a bot that can only place; `strict` refuses clicks made while looking elsewhere. */
function fakeBot(blocks: Record<string, string>, strict: boolean) {
  const world = new Map(Object.entries(blocks));
  const key = (p: { x: number; y: number; z: number }) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const log: Array<{ against: string; kept: boolean }> = [];
  let sneaking = false;
  const item = { name: "oak_stairs", count: 64 };
  const put = (ref: { position: Vec3; name: string }, face: Vec3, kept: boolean) => {
    log.push({ against: ref.name, kept });
    if (!(kept && strict) && (sneaking || ref.name !== "chest")) world.set(key(ref.position.plus(face)), item.name);
  };
  const bot = {
    entity: { position: new Vec3(0.5, 0, 0.5), eyeHeight: 1.62, yaw: 0 },
    heldItem: item,
    inventory: { items: () => [item] },
    blockAt: (p: Vec3) => {
      const name = world.get(key(p)) ?? "air";
      return { name, position: p.floored(), boundingBox: name === "air" ? "empty" : "block" };
    },
    look: async () => {},
    lookAt: async () => {},
    clearControlStates: () => {},
    setControlState: (control: string, on: boolean) => {
      if (control === "sneak") sneaking = on;
    },
    _genericPlace: async (ref: never, face: Vec3, o: { forceLook?: unknown }) => put(ref, face, o.forceLook === "ignore"),
    placeBlock: async (ref: never, face: Vec3) => put(ref, face, false)
  };
  return { bot, log, sneaks: () => sneaking, instance: { bot, status: "online", config: { movement: { scaffoldBlocks: [] } } } };
}

function doors() {
  const gate = { name: "oak_fence_gate", props: { facing: "south", open: false } };
  assert("a gate left open is closed again", leftOpen(gate, { name: "oak_fence_gate", open: true }));
  assert("a closed one is left alone", !leftOpen(gate, { name: "oak_fence_gate", open: false }));
  assert("a door the schematic wants open stays open", !leftOpen({ name: "oak_door", props: { open: true } }, { name: "oak_door", open: true }));
  assert("the upper half is not clicked a second time", !leftOpen({ name: "oak_door", props: { half: "upper" } }, { name: "oak_door", open: true }));
  assert("an iron door cannot be closed by hand", !leftOpen({ name: "iron_door", props: {} }, { name: "iron_door", open: true }));
}

/** Reaching blocks high in the air (issue #16). */
function towers() {
  const world = (
    solids: Array<[number, number, number]>,
    planned: Array<[number, number, number]> = [],
    ladders: Array<[number, number, number]> = []
  ) => {
    const k = (x: number, y: number, z: number) => `${x},${y},${z}`;
    const s = new Set(solids.map((c) => k(...c)));
    const p = new Set(planned.map((c) => k(...c)));
    const solid = (x: number, y: number, z: number) => y < 0 || s.has(k(x, y, z));
    const l = new Set(ladders.map((c) => k(...c)));
    const special = (x: number, y: number, z: number) => l.has(k(x, y, z));
    const free = (x: number, y: number, z: number) => !solid(x, y, z) && !special(x, y, z);
    return { solid, free, passable: free, special, planned: (x: number, y: number, z: number) => p.has(k(x, y, z)) };
  };
  const me = { x: 0, y: 0, z: 0 };
  const target = { x: 5, y: 9, z: 0 };
  assert("a block 9 up cannot be reached on foot", findStand(world([]), target, me) === "none");
  assert("a ladder nearby is left to the pathfinder", findStand(world([], [], [[2, 0, 0]]), target, me) === "unknown");
  assert("water far from the target is not", findStand(world([], [], [[-6, 0, 0]]), target, me) === "none");
  const low = findStand(world([]), { x: 5, y: 4, z: 0 }, me);
  assert("a block 4 up is reached from the ground beside it", typeof low === "object" && low.y === 0 && Math.hypot(low.x - 5, 4.5 - 1.62, low.z) <= 4.5, JSON.stringify(low));
  const other = findStand(world([]), { x: 5, y: 4, z: 0 }, me, new Set([`${(low as { x: number }).x},0,${(low as { z: number }).z}`]));
  assert("a place it could not get to is not chosen again", typeof other === "object" && JSON.stringify(other) !== JSON.stringify(low));
  const stairs = Array.from({ length: 7 }, (_, i) => [1, i, i + 1] as [number, number, number]).flatMap(([x, y, z]) => Array.from({ length: y + 1 }, (_v, h) => [x, h, z] as [number, number, number]));
  const up = findStand(world(stairs), { x: 3, y: 9, z: 7 }, me);
  assert("stairs up to it are used", typeof up === "object" && up.y > 0 && Math.hypot(up.x - 3, 9.5 - up.y - 1.62, up.z - 7) <= 4.5, JSON.stringify(up));
  assert("a far block is left to the pathfinder", findStand(world([]), { x: 60, y: 9, z: 0 }, me) === "unknown");

  const room: Array<[number, number, number]> = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (let y = 0; y < 3; y++) if (Math.abs(x) === 3 || Math.abs(z) === 3) room.push([x, y, z]);
  assert("a closed room shuts the bot in", isShutIn(world(room), me));
  assert("a room with a doorway does not", !isShutIn(world(room.filter(([x, , z]) => !(x === 3 && z === 0))), me));

  {
    const col = [0, 1, 2, 3].map((y) => ({ x: 0, y, z: 0 }));
    const side = { x: 2, y: 3, z: 0 };
    const feet = { x: 0.5, y: 4, z: 0.5 };
    const near = (r: { x: number; y: number; z: number }) => Math.hypot(r.x - 0.5, r.y - 4, r.z - 0.5);
    assert("a block beside the tower goes first", nextToClear([...col, side], feet, near, () => 1, 4) === side);
    assert("then the tower from its top", nextToClear(col, feet, near, () => 1, 4)?.y === 3);
    assert("the last block over a long drop stays", nextToClear([col[3]!], feet, near, () => 9, 4) === null);
    const tracker = new ScaffoldTracker();
    tracker.record(1, 2, 3, "dirt");
    tracker.remove(tracker.records[0]!);
    assert("a removed block that is gone stays removed", tracker.recheck(() => "air") === 0);
    assert("one the server put back is found again", tracker.recheck(() => "dirt") === 1 && tracker.count === 1);
    assert("nothing in reach", nextToClear([{ x: 20, y: 0, z: 0 }], feet, near, () => 1, 4) === null);
  }

  const roof: Array<[number, number, number]> = [];
  for (let x = 3; x <= 7; x++) for (let z = -2; z <= 2; z++) roof.push([x, 9, z]);
  const wall: Array<[number, number, number]> = Array.from({ length: 9 }, (_, y) => [3, y, 0] as [number, number, number]);
  const spots = towerSpots(world([], [...roof, ...wall]), { x: 3, y: 9, z: 0 }, me);
  const planned = new Set([...roof, ...wall].map((c) => c.join()));
  assert("a tower is found", spots.length > 0);
  assert(
    "it stays out of the blocks still to be built",
    spots.every((s) => Array.from({ length: s.footY - s.groundY }, (_, i) => `${s.x},${s.groundY + i},${s.z}`).every((c) => !planned.has(c))),
    JSON.stringify(spots)
  );
  assert("it ends within reach", spots.every((s) => Math.hypot(3 - s.x, 9.5 - s.footY - 1.62, s.z) <= 4.5), JSON.stringify(spots));
  const lid: Array<[number, number, number]> = [];
  for (let x = -6; x <= 14; x++) for (let z = -9; z <= 9; z++) lid.push([x, 4, z]);
  assert("a tower starts on top of a roof, not under it", towerSpots(world(lid), target, me).every((s) => s.groundY === 5));
}

async function placing() {
  const token = { cancelled: false } as never;
  const scaffolds = { protectStructure: () => {}, record: () => {} } as never;
  const floor = Object.fromEntries([-1, 0, 1, 2, 3].flatMap((x) => [0, 1, 2, 3].map((z) => [`${x},-1,${z}`, "stone"])));
  const stairs = (instance: unknown, x: number, z: number, half: string) =>
    placeBlockAt(instance as never, x, 0, z, "oak_stairs", token, scaffolds, { props: { facing: "east", half } });

  const strict = fakeBot(floor, true);
  const results = [];
  for (const x of [-1, 1, 2, 3]) results.push(await stairs(strict.instance, x, 2, "bottom"));
  assert("a server that refuses the kept look still gets its stairs", results.every((r) => r === "placed"), results.join());
  assert("after two refusals the kept look is not tried again", strict.log.map((l) => (l.kept ? "k" : "p")).join("") === "kpkppp", JSON.stringify(strict.log));

  const chest = fakeBot({ ...floor, "2,0,2": "chest" }, false);
  assert("top stairs beside a chest are sneak-clicked against it", (await stairs(chest.instance, 1, 2, "top")) === "placed" && chest.log.length === 1 && chest.log[0]!.against === "chest", JSON.stringify(chest.log));
  assert("the bot stands up again afterwards", !chest.sneaks());
  const beside = fakeBot({ ...floor, "2,0,2": "chest" }, false);
  assert("bottom stairs beside a chest use the floor", (await stairs(beside.instance, 1, 2, "bottom")) === "placed" && beside.log.every((l) => l.against === "stone"), JSON.stringify(beside.log));
  const wall = fakeBot({ ...floor, "2,0,2": "bricks" }, false);
  assert("top stairs beside a wall click the wall", (await stairs(wall.instance, 1, 2, "top")) === "placed" && wall.log[0]!.against === "bricks", JSON.stringify(wall.log));
}

async function main() {
  console.log("— build rules —\n");

  assert("air is not placed", shouldSkipBlock("air") === "not placeable");
  assert("a namespaced barrier is not placed", shouldSkipBlock("minecraft:barrier") === "not placeable");
  assert("stone is placed", shouldSkipBlock("stone") === null);
  assert("an upper door half is skipped", shouldSkipBlock("oak_door", { half: "upper" }) === "upper half (comes with bottom)");
  assert("a lower door half is placed", isUpperHalf("oak_door", { half: "lower" }) === false);
  assert("a bed head is skipped", isBedHead("red_bed", { part: "head" }) && shouldSkipBlock("red_bed", { part: "head" }) === "bed head (comes with foot)");
  assert("a bed foot is placed", !isBedHead("red_bed", { part: "foot" }));

  assert("short grass can be overwritten", isReplaceableBlock("minecraft:short_grass"));
  assert("dirt cannot be overwritten", !isReplaceableBlock("dirt"));
  assert("water is a liquid", isLiquid("flowing_water") && isAirLike("cave_air") && !isAirLike("water"));
  assert("bedrock is unbreakable", isUnbreakable("bedrock") && isUnbreakable("minecraft:end_portal_frame"));
  assert("stone can be broken", !isUnbreakable("stone"));
  assert("sand and concrete powder fall", isGravityBlock("sand") && isGravityBlock("white_concrete_powder") && isGravityBlock("powder_snow"));
  assert("dirt does not fall", !isGravityBlock("dirt"));
  assert("block suffix still matches the item", namesMatch("minecraft:dirt_block", "dirt"));

  // mineflayer looks along (-sin yaw, -cos yaw)
  const along = (f: string) => [-Math.sin(yawOfCardinal(f)), -Math.cos(yawOfCardinal(f))].map((v) => Math.round(v) + 0).join();
  assert("yaws look the right way", along("north") === "0,-1" && along("south") === "0,1" && along("west") === "-1,0" && along("east") === "1,0");
  assert("a yaw maps back to its direction", ["north", "south", "west", "east"].every((f) => cardinalOfYaw(yawOfCardinal(f)) === f) && cardinalOfYaw(-Math.PI / 2) === "east");

  const at = (name: string, props?: Record<string, string | number | boolean>) => attachOffset(name, props)?.map((v) => v + 0).join() ?? null;
  assert("a wall torch hangs on the block behind it", at("minecraft:wall_torch", { facing: "east" }) === "-1,0,0" && at("ladder", { facing: "south" }) === "0,0,-1");
  assert("a standing torch and stone hang on nothing", at("torch") === null && at("stone") === null);
  assert("a hanging lantern hangs on the ceiling", at("lantern", { hanging: true }) === "0,1,0" && at("soul_lantern", { hanging: "true" }) === "0,1,0");
  assert("a standing lantern stands on the floor", at("lantern", { hanging: "false" }) === "0,-1,0" && at("jack_o_lantern", { facing: "north" }) === null && at("sea_lantern") === null);
  assert("buttons follow their face", at("stone_button", { face: "ceiling", facing: "north" }) === "0,1,0" && at("lever", { face: "wall", facing: "west" }) === "1,0,0" && at("lever", { face: "floor", facing: "west" }) === null);
  assert("only halves of slabs, stairs and trapdoors count", wantedHalf("oak_stairs", { half: "top" }) === "top" && wantedHalf("oak_slab", { type: "double" }) === null && wantedHalf("oak_door", { half: "lower" }) === null && wantedHalf("chest", { type: "left" }) === null);
  assert("upside-down stairs are never clicked on the floor first", preferredOffsets("oak_stairs", { half: "top", facing: "north" })!.every((o) => o[1] !== -1));
  assert("plain blocks keep the old order", preferredOffsets("stone") === null && !needsNeighbor("stone") && lookFor("stone") === null);
  assert("a log is clicked along its axis", preferredOffsets("oak_log", { axis: "x" })!.every((o) => o[0] !== 0) && preferredOffsets("oak_log", { axis: "y" })!.every((o) => o[1] !== 0) && needsNeighbor("oak_log", { axis: "y" }));
  assert("a hopper is clicked where it points, a rod away from it", preferredOffsets("hopper", { facing: "east" })!.join() === "1,0,0" && preferredOffsets("end_rod", { facing: "up" })![0]![1] === -1);
  assert("a top trapdoor is clicked on its hinge side", preferredOffsets("oak_trapdoor", { half: "top", facing: "north" })!.some((o) => o[2] === 1));
  const looks = (name: string, props: Record<string, string>, clicked?: [number, number, number]) => {
    const l = lookFor(name, props, clicked);
    return l && `${cardinalOfYaw(l.yaw)}${l.pitch === null ? "" : l.pitch > 1 ? " up" : l.pitch < -1 ? " down" : " level"}`;
  };
  assert("stairs, doors and pots copy the look, chests turn it round", ["oak_stairs", "oak_door", "campfire", "decorated_pot", "oak_fence_gate"].every((n) => looks(n, { facing: "west" }) === "west") && ["chest", "furnace", "repeater", "chiseled_bookshelf", "end_portal_frame"].every((n) => looks(n, { facing: "west" }) === "east"));
  assert("a piston faces the player, an observer looks along", looks("piston", { facing: "up" })!.endsWith("down") && looks("observer", { facing: "up" })!.endsWith("up") && looks("piston", { facing: "west" }) === "east level" && looks("observer", { facing: "west" }) === "west level");
  assert("what hangs on a wall is placed looking at that wall", looks("wall_torch", { facing: "west" }) === "east level" && looks("oak_wall_hanging_sign", { facing: "north" }) === "south level");
  assert("a standing torch is placed looking down", looks("torch", {})!.endsWith("down") && lookFor("glowstone") === null);
  assert("an anvil turns with the player's right", looks("anvil", { facing: "west" }) === "south" && looks("anvil", { facing: "north" }) === "west");
  assert("signs show their front, heads look away", looks("oak_sign", { rotation: "8" }) === "south down" && looks("oak_sign", { rotation: "0" }) === "north down" && looks("skeleton_skull", { rotation: "0" }) === "south down");
  assert("a trapdoor clicked on its hinge needs no look", looks("oak_trapdoor", { facing: "north", half: "top" }, [0, 0, 1]) === null && looks("oak_trapdoor", { facing: "north" }, [0, -1, 0]) === "south");
  const cursor = (facing: string, hinge: string) => Object.values(hingeCursor("oak_door", { facing, hinge })!).map((v) => v.toFixed(1)).join();
  assert("the hinge follows the side of the click", cursor("south", "left") === "0.8,0.5" && cursor("south", "right") === "0.2,0.5" && cursor("east", "right") === "0.5,0.8" && hingeCursor("oak_stairs", { facing: "south", hinge: "left" }) === null);
  assert("a door has four cells beside it", hingeNeighbors("oak_door", { facing: "south", half: "lower" }).map((o) => o.map((v) => v + 0).join()).sort().join(" ") === "-1,0,0 -1,1,0 1,0,0 1,1,0" && hingeNeighbors("oak_door", { facing: "south", half: "upper" }).length === 0);
  assert("only what a placement decides counts as turned", isTurned("oak_log", { axis: "y" }, { axis: "x" }) && !isTurned("oak_door", { facing: "north", open: "true" }, { facing: "north", open: false }) && !isTurned("chest", { type: "left" }, { type: "single" }));
  const step = (name: string, props: Record<string, string>, now: Record<string, string | number | boolean>, nowName = name) => {
    const s = nextStep(name, props, { name: nowName, props: now });
    return s && `${s.how} ${s.items?.[0] ?? "hand"}${s.late ? " late" : ""}`;
  };
  assert("candles, snow and double slabs get the rest of their items", step("candle", { candles: "3" }, { candles: 1 }) === "add candle" && step("candle", { candles: "3" }, { candles: 3 }) === null && step("oak_slab", { type: "double" }, { type: "bottom" }) === "add oak_slab" && step("snow", { layers: "4" }, { layers: 2 }) === "add snow");
  assert("pots, cauldrons and fields are finished", step("potted_poppy", {}, {}, "flower_pot") === "click poppy" && step("water_cauldron", { level: "3" }, {}, "cauldron") === "click water_bucket" && step("farmland", {}, {}, "dirt")!.endsWith("_hoe") && step("farmland", {}, {}, "stone") === null);
  assert("trapdoors and levers are switched at the end only", step("oak_trapdoor", { open: "true" }, { open: false }) === "click hand late" && step("lever", { powered: "true" }, { powered: false }) === "click hand late" && step("iron_trapdoor", { open: "true" }, { open: false }) === null && step("repeater", { delay: "3" }, { delay: 1 }) === "click hand");
  assert("every item of a block is counted, water is not", JSON.stringify(materialsOf("candle", { candles: "3" })) === '[["candle",3]]' && JSON.stringify(materialsOf("potted_poppy")) === '[["potted_poppy",1],["poppy",1]]' && materialsOf("oak_stairs", { waterlogged: "true" }).length === 1 && materialsOf("stone")[0]![1] === 1);
  assert("only blocks with more clicks make the bot stand still", takesMore("candle", { candles: "2" }) && !takesMore("candle", { candles: "1" }) && !takesMore("campfire", { lit: "true" }) && !takesMore("oak_planks") && !takesMore("oak_stairs", { facing: "north", waterlogged: "false" }));
  assert("renamed blocks are found", nameOnServer("chain", (n) => n === "iron_chain") === "iron_chain" && nameOnServer("short_grass", (n) => n === "grass") === "grass" && nameOnServer("stone", () => false) === "stone");
  assert("a crop is sown with its seeds", itemNameForBlock("wheat").join() === "wheat_seeds" && itemNameForBlock("potted_poppy").join() === "flower_pot");
  assert("opposite of north is south", oppositeFacing("north") === "south" && oppositeFacing("east") === "west");

  assert("water is placed from a bucket", itemNameForBlock("water").join() === "water_bucket");
  assert("redstone wire uses redstone dust", itemNameForBlock("redstone_wire").join() === "redstone");
  assert("carrots use carrot items", itemNameForBlock("minecraft:carrots").join() === "carrot");
  assert("a wall torch uses the standing torch", itemNameForBlock("oak_wall_torch").join() === "oak_torch");
  assert("dirt places as dirt", itemNameForBlock("dirt").join() === "dirt");

  assert("dirt is scaffold", isScaffoldFamily("minecraft:dirt") && isScaffoldFamily("scaffolding"));
  assert("a sword is not scaffold", !isScaffoldFamily("diamond_sword"));

  const turned = applyTransform(
    [
      { dx: 0, dy: 0, dz: 0, name: "stone" },
      { dx: 1, dy: 0, dz: 0, name: "oak_stairs", properties: { facing: "north" } }
    ],
    { rotateY: 90 }
  );
  const stair = turned.blocks.find((b) => b.name === "oak_stairs");
  assert("a 90 degree turn keeps both blocks", turned.blocks.length === 2 && turned.width === 1 && turned.length === 2 && turned.height === 1);
  assert("stairs move onto the Z axis and face east", stair?.dx === 0 && stair.dz === 1 && stair.properties?.facing === "east");

  const mirrored = applyTransform([{ dx: 1, dy: 2, dz: 0, name: "chest", properties: { facing: "east" } }], { mirrorX: true });
  const chest = mirrored.blocks[0];
  assert("mirror X flips the chest to face west", chest?.dx === 0 && chest.dy === 0 && chest.properties?.facing === "west");
  assert("an empty schematic stays empty", applyTransform([]).blocks.length === 0 && applyTransform([]).width === 0);
  assert("only quarter turns are kept", normalizeRotateY(450) === 90 && normalizeRotateY(-90) === 270 && normalizeRotateY(45) === 0);

  assert("a schematic id is kept", assertSchematicId("sample-platform") === "sample-platform");
  assert("a path in a schematic id is rejected", throws(() => assertSchematicId("../secret")));
  assert("an empty schematic id is rejected", throws(() => assertSchematicId("  ")));
  assert("a very long schematic id is rejected", throws(() => assertSchematicId("a".repeat(81))));
  const resolved = resolveSchematicFile("nested/house.schem");
  assert("a schematic file name cannot leave its folder", path.basename(resolved) === "house.schem" && !resolved.includes(`${path.sep}nested${path.sep}`));
  assert("a parent schematic name is rejected", throws(() => resolveSchematicFile("..")));

  assert("a diamond sword outranks an iron axe", weaponScore("diamond_sword") > weaponScore("iron_axe"));
  assert("the best weapon ignores a banned sword", pickBestWeaponName(["diamond_sword", "iron_pickaxe", "dirt"], ["diamond_sword"]) === "iron_pickaxe");
  assert("no weapon means a bare hand", pickBestWeaponName(["dirt", "bread"], []) === null);

  towers();
  doors();
  await placing();

  console.log(failures ? `\nFAILED ${failures}` : "\nbuild rules passed");
  process.exit(failures ? 1 : 0);
}

void main();
