/**
 * Pure build decisions. No Minecraft server and no compiled dist.
 * These are the current skip, facing, scaffold, and schematic rules.
 */
import { fakeWorld, type PlannedBlock } from "./build-world";
import * as files from "./build-files";
import { lastRungs } from "../server/src/modules/build/rungs";
import { firmGround, nextToClear, ScaffoldTracker } from "../server/src/modules/build/scaffold";
import { ChestStockIndex } from "../server/src/modules/build/stock";
import { bears, fallBelow, findStand, isBoxedIn, isShutIn, placesToTry, nearestOnFoot, SHAKY, shutInBy, stepsOnto, towerSpots, towerWorld } from "../server/src/modules/build/tower";
import { pickUpAround } from "../server/src/modules/build/drops";
import * as path from "path";
import { runInThisContext } from "vm";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { isBedHead, isUpperHalf, nameOnServer, shouldSkipBlock } from "../server/src/modules/build/blocks";
import { knownBefore113, namesToday, nameThere, rawOf, viewOf } from "../server/src/modules/build/oldNames";
import {
  isAirLike,
  isGravityBlock,
  isLiquid,
  holds,
  isDeepSnow,
  isReplaceableBlock,
  isUnbreakable,
  namesMatch,
  oppositeFacing
} from "../server/src/modules/build/maneuver";
import { CLICKABLE, pointOnSide } from "../server/src/modules/build/aim";
import { clickAndHear, clickPause } from "../server/src/modules/build/click";
import {
  attachOffset,
  cardinalOfYaw,
  chestSneak,
  clickOffsets,
  doorSides,
  goesAfterDoor,
  hingeBeside,
  hingeCursor,
  hingeNeighbors,
  hingeSpoiledBy,
  isTurned,
  lookFits,
  lookFor,
  needsNeighbor,
  preferredOffsets,
  sidePart,
  turnedProps,
  wantedHalf,
  yawOfCardinal,
  type Offset
} from "../server/src/modules/build/attach";
import { installBlockCache } from "../server/src/core/blockCache";
import { handUser, takeHand, withHand } from "../server/src/core/hand";
import { installOldDoors } from "../server/src/core/oldDoors";
import { installDoorMovementAssist } from "../server/src/modules/movement/doors";
import { PRIORITY, TaskQueue } from "../server/src/core/TaskQueue";
import { SurvivalService } from "../server/src/modules/survival/index";
import { nextInLayer, nextMove, type OpenBlock } from "../server/src/modules/build/jobs";
import { assertSchematicId, resolveSchematicFile } from "../server/src/modules/build/pathSafe";
import { allowedBag, countScaffoldItems, isScaffoldFamily, pickScaffoldItem } from "../server/src/modules/build/tools";
import { fitToVersion, parseSchem, parseState } from "../server/src/modules/build/schem";
import { applyTransform, normalizeRotateY, transformProperties, type RotateY } from "../server/src/modules/build/transform";
import { finishBlock, materialsOf, nextStep, takesMore } from "../server/src/modules/build/finish";
import { canPlaceFromHere, carriesAlone, closeOpened, distToBlock, firmStep, gentleDrop, guardStructure, itemNameForBlock, leftOpen, partOfBuild, pathNear, placeBlockAt, PLACE_REACH, reachForCleanup } from "../server/src/modules/build/place";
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
  assert("and leaves it room to jump", !isBoxedIn(world(room), me));
  // one deep, and something over the head: no jump gets it out
  const shaft: Array<[number, number, number]> = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
  assert("a hole one deep is left with a jump", !isBoxedIn(world(shaft), me));
  assert("with a block over the head it is not", isBoxedIn(world([...shaft, [0, 2, 0]]), me) && isBoxedIn(world(shaft), me, { x: 0, y: 2, z: 0 }));
  assert("the last wall shuts it in as well", isBoxedIn(world([...shaft.slice(1), [0, 2, 0]]), me, { x: 1, y: 0, z: 0 }) && !isBoxedIn(world([...shaft.slice(1), [0, 2, 0]]), me));
  assert("a ladder leads out", !isBoxedIn(world(shaft, [], [[0, 2, 0]]), me));
  const withDoor = room.filter(([x, , z]) => !(x === 3 && z === 0));
  assert("a room with a doorway does not", !isShutIn(world(withDoor), me));
  const ownTower: Array<[number, number, number]> = [[2, 0, 0], [2, 1, 0], [2, 2, 0]];
  const temporary = [...ownTower, [0, 9, 0], [9, 0, 0]].map(([x, y, z]) => ({ x: x!, y: y!, z: z! }));
  assert("a tower of its own in the doorway is what stands in the way", shutInBy(world([...withDoor, ...ownTower]), me, temporary).map((c) => `${c.x},${c.y}`).sort().join(" ") === "2,0 2,1");
  assert("nothing is in the way of a bot that gets out", shutInBy(world(withDoor), me, temporary).length === 0);
  // from the near cells the block shows only when the bot stands in the very middle of one
  const shaky = (c: { x: number }) => (c.x < 5 ? SHAKY : 0);
  const sure = findStand(world([]), { x: 5, y: 4, z: 0 }, me, undefined, shaky);
  assert("a place that surely sees the block is worth some steps", typeof sure === "object" && sure.x >= 5, JSON.stringify(sure));
  const only = findStand(world([]), { x: 5, y: 4, z: 0 }, me, undefined, (c) => (c.x < 5 ? SHAKY : null));
  assert("without one the other place will do", typeof only === "object" && only.x < 5, JSON.stringify(only));
  // the bot stands two blocks up, on wide ground with a pit in it or on a terrace
  const raised = (free: (x: number, z: number) => boolean) => {
    const cells: Array<[number, number, number]> = [];
    for (let x = -9; x <= 12; x++) for (let z = -9; z <= 9; z++) if (!free(x, z)) cells.push([x, 0, z], [x, 1, z]);
    return world(cells);
  };
  const sight = (c: { x: number; z: number }) => (!c.z && (c.x === 3 || c.x === 7) ? 0 : null);
  const from = { x: 0, y: 2, z: 0 };
  const pit = raised((x, z) => x >= 2 && x <= 4 && Math.abs(z) <= 1);
  const besidePit = findStand(pit, { x: 5, y: 2, z: 0 }, from, undefined, sight);
  assert("nobody jumps into a pit for a click that can be made from beside it", typeof besidePit === "object" && besidePit.x === 7 && besidePit.y === 2, JSON.stringify(besidePit));
  const inPit = findStand(pit, { x: 5, y: 2, z: 0 }, from, undefined, (c) => (!c.z && c.x === 3 ? 0 : null));
  assert("only when there is no other place", typeof inPit === "object" && inPit.x === 3 && inPit.y === 0, JSON.stringify(inPit));
  const terrace = findStand(raised((x) => x >= 2), { x: 5, y: 2, z: 0 }, from, undefined, sight);
  assert("a jump down from a terrace is no such thing", typeof terrace === "object" && terrace.x === 3 && terrace.y === 0, JSON.stringify(terrace));
  const onFoot = [nearestOnFoot(world([]), me, 5, (c) => c.x === 3 || c.z === 4)?.x, nearestOnFoot(world([]), me, 5, (c) => c.x === 6)];
  assert("the nearest place on foot, and none that is farther than asked for", onFoot[0] === 3 && onFoot[1] === null, JSON.stringify(onFoot));
  const below = [pit, raised((x) => x >= 2)].map((w) => nearestOnFoot(w, from, 8, (c) => c.y === 0));
  assert("down a terrace, but not into a pit", below[0] === null && below[1]?.x === 2, JSON.stringify(below));
  assert("and so it is with towers", towerSpots(world([]), target, me, 2, (c) => (c.x > target.x ? 0 : SHAKY)).every((s) => s.x > target.x) && towerSpots(world([]), target, me, 2, () => SHAKY).length === 2);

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
  const three = [0, 1, 2, 3].map((x) => ({ x, z: 0, groundY: 5, footY: 7 }));
  assert("a place for a tower the bot did not get to has its turn later", placesToTry(three, new Map([["0,5,0", 90], ["1,5,0", 10]]), 50).map((s) => s.x).join() === "1,2,3");
  assert("a bridge high up is not dug away under the feet", fallBelow({ solid: (_x, y) => y <= 100 }, { x: 0, y: 108, z: 0 }) === 8 && fallBelow({ solid: (_x, y) => y <= 107 }, { x: 0, y: 108, z: 0 }) === 1);
  assert("the weaker the bot, the smaller the jump down it takes while building", [20, 17, 14, 12, 5].map(gentleDrop).join() === "7,5,4,3,3");
  const bridge = [1, 2, 3].map((x) => ({ x, y: 107, z: 0 }));
  const roofAt = { solid: (x: number, y: number) => y <= 100 || (y === 107 && x <= 3 && x >= -4), passable: (_x: number, y: number) => y > 107 };
  const over = (blocks: string[], x: number, z: number, onGround = true) => ({ entity: { position: { x, y: 114, z }, onGround }, game: { gameMode: "survival" }, blockAt: (p: { x: number; y: number; z: number }) => ({ name: "stone", boundingBox: p.y <= 100 || blocks.includes(`${p.x},${p.y},${p.z}`) ? "block" : "empty" }) }) as never;
  const edge = { x: 0, y: 113, z: 4 };
  const rungs = (y: number, onGround = false) => ({ entity: { position: { x: 0.5, y, z: 0.5 }, onGround }, blockAt: (p: { y: number }) => ({ name: p.y < 113 ? "ladder" : "air", getProperties: () => ({ facing: "north" }) }) }) as never;
  const on = { x: 0.5, y: 113, z: 0.5 };
  assert("a block below the top of a ladder it still climbs, there it stops", lastRungs(rungs(112.1), on)?.join() === "0,1" && lastRungs(rungs(113.1), on) !== null && lastRungs(rungs(113, true), on) === null && lastRungs(rungs(110), on) === null && lastRungs(rungs(110.5), { ...on, y: 111 }) === null);
  assert("a block that carries the bot only by the edge of its feet stays", carriesAlone(over(["0,113,4"], 0.5, 3.91), edge) && !carriesAlone(over(["0,113,4", "0,113,3"], 0.5, 3.91), edge) && !carriesAlone(over(["0,113,4"], 0.5, 3.6), edge) && !carriesAlone(over(["0,113,4", "0,110,4"], 0.5, 3.91), edge));
  const narrow = (name: string, shapes: number[][], open?: boolean) => ({ entity: { position: { x: 0.5, y: 114, z: 3.8 }, onGround: true }, game: { gameMode: "survival" }, blockAt: (p: { x: number; y: number; z: number }) => (p.x === 0 && p.z === 4 && p.y === 113 ? { name: "stone", boundingBox: "block" } : p.x === 0 && p.z === 4 && p.y === 111 ? { name, boundingBox: "block", shapes, getProperties: () => ({ open }) } : { name: "air", boundingBox: "empty" }) }) as never;
  assert("a wall or an open trapdoor below, beside the feet, does not catch the bot", carriesAlone(narrow("stone_brick_wall", [[0.25, 0, 0.25, 0.75, 1.5, 0.75]]), edge) && carriesAlone(narrow("oak_trapdoor", [[0, 0, 0, 1, 0.1875, 1]], true), edge) && !carriesAlone(narrow("oak_trapdoor", [[0, 0, 0, 1, 0.1875, 1]], false), edge));
  assert("an open trapdoor is no floor", !bears({ name: "oak_trapdoor", boundingBox: "block", getProperties: () => ({ open: true }) }) && !bears({ name: "trapdoor", boundingBox: "block", getProperties: () => ({ open: "true" }) }) && bears({ name: "oak_trapdoor", boundingBox: "block", getProperties: () => ({ open: false }) }) && bears({ name: "stone", boundingBox: "block" }) && !bears(null));
  assert("the bot sneaks to put a block against what takes things in or switches", ["decorated_pot", "chiseled_bookshelf", "oak_shelf", "potted_poppy", "trapdoor", "fence_gate", "bed", "noteblock", "daylight_detector", "chest", "oak_trapdoor"].every((n) => CLICKABLE.test(n)) && !["bookshelf", "stone", "oak_planks", "bedrock", "oak_fence", "lantern", "redstone_lamp"].some((n) => CLICKABLE.test(n)));
  assert("no last step over a bridge that was not finished", !firmStep({ x: 0.5, y: 114, z: 4.9 }, { x: 0.5, y: 114, z: 5.5 }, (_x, z) => (z > 4 ? 13 : 1)) && firmStep({ x: 0.5, y: 114, z: 3.9 }, { x: 0.5, y: 114, z: 4.5 }, (_x, z) => (z > 4 ? 13 : 1)));
  assert("from a bridge of its own the bot goes back to the roof before it takes it away", JSON.stringify(firmGround(roofAt, bridge, { x: 3, y: 108, z: 0 })) === '{"x":3,"y":108,"z":-1}' && firmGround({ ...roofAt, solid: (_x, y) => y <= 100 }, bridge, { x: 3, y: 108, z: 0 }) === null);
  const hatchRoom: Array<[number, number, number]> = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
    if (x || z) hatchRoom.push([x, 9, z]);
    if (Math.max(Math.abs(x), Math.abs(z)) === 3) hatchRoom.push([x, 10, z], [x, 11, z]);
  }
  const outside = { x: 4, y: 8, z: 0 };
  const upstairs = { x: 1, y: 10, z: 1 };
  assert("from a room high up with an open hatch in its floor there is a way down to start a tower", towerSpots(world(hatchRoom, [], [[0, 9, 0]]), outside, upstairs).some((s) => s.groundY === 0) && !towerSpots(world([...hatchRoom, [0, 9, 0]]), outside, upstairs).some((s) => s.groundY === 0));
  assert("a shut hatch over a ladder is a way down as well, one over nothing is not", towerSpots(world([...hatchRoom, [0, 9, 0]], [], [[0, 9, 0], [0, 8, 0]]), outside, upstairs).some((s) => s.groundY === 0) && !towerSpots(world([...hatchRoom, [0, 9, 0]], [], [[0, 9, 0]]), outside, upstairs).some((s) => s.groundY === 0));
  assert("a tower starts on top of a roof, not under it", towerSpots(world(lid), target, me).every((s) => s.groundY === 5));
  const onto = stepsOnto(world(roof), { x: 2, y: 9, z: 0 });
  assert("from a tower beside the roof it steps onto the roof", onto.length === 1 && onto[0]!.x === 3 && onto[0]!.y === 10, JSON.stringify(onto));
  assert("not with something over its head", !stepsOnto(world([...roof, [2, 11, 0]]), { x: 2, y: 9, z: 0 }).length);
}

/** Which sides of the blocks around it a player can click, and what it has to look at for that. */
function sight() {
  const world = (cells: Record<string, number[][]>) => (x: number, y: number, z: number) => cells[`${x},${y},${z}`] ?? (y < 0 ? [[0, 0, 0, 1, 1, 1]] : []);
  const cube = [[0, 0, 0, 1, 1, 1]];
  const eye = { x: 0.5, y: 1.62, z: 0.5 };
  const wall = world({ "3,0,0": cube, "3,1,0": cube });
  const sees = (x: number, y: number, z: number, face: Offset, shapes = wall, from = eye) => pointOnSide(shapes, from, { x, y, z }, face);
  assert("the front of a wall can be clicked, its back and its far side not", Boolean(sees(3, 0, 0, [-1, 0, 0])) && !sees(3, 0, 0, [1, 0, 0]) && !sees(3, 1, 0, [0, 0, 1]));
  assert("the top of a wall only from above it", !sees(3, 1, 0, [0, 1, 0]) && Boolean(sees(3, 1, 0, [0, 1, 0], wall, { ...eye, y: 2.7 })));
  assert("the ground behind the wall is hidden", !sees(4, -1, 0, [0, 1, 0]) && Boolean(sees(2, -1, 0, [0, 1, 0])));
  assert("a corner that shows is enough", Boolean(sees(3, 0, 0, [-1, 0, 0], world({ "3,0,0": cube, "2,0,0": [[0, 0, 0, 1, 0.5, 1]] }))));
  assert("nothing further than a player reaches", !sees(5, -1, 0, [0, 1, 0]) && Boolean(sees(4, -1, 0, [0, 1, 0], world({}))));
  const slab = world({ "2,0,0": [[0, 0, 0, 1, 0.5, 1]] });
  assert("the top of a slab is in the middle of its cell", sees(2, 0, 0, [0, 1, 0], slab)?.y === 0.5 && !pointOnSide(slab, eye, { x: 2, y: 0, z: 0 }, [-1, 0, 0], { 1: [0.5, 1] }));
  const fence = world({ "2,0,0": [[0.375, 0, 0.375, 0.625, 1.5, 0.625]] });
  assert("a fence ends at its cell for the eyes", sees(2, 0, 0, [0, 1, 0], fence)?.y === 1);
  const touching = [world({ "1,0,2": cube, "2,0,1": cube }), world({ "1,0,1": cube, "2,0,1": cube, "1,0,2": cube })];
  assert("nothing is seen through the edge where two blocks touch, however exactly the bot stands", touching.every((w) => !sees(2, -1, 2, [0, 1, 0], w)) && Boolean(sees(2, -1, 2, [0, 1, 0], world({ "2,0,1": cube }))));

  const looks = (dir: string, pitch: number, off: number, by: number) => lookFits({ yaw: yawOfCardinal(dir), tolerance: 0.7, pitch }, yawOfCardinal(dir) + off, by);
  assert("a look a little beside the direction still counts", looks("east", 0, 0.5, 0.2) && !looks("east", 0, 0.8, 0) && !looks("east", 0, 0, 0.9));
  assert("up and down need a steep look", looks("east", 1.45, 0, 0.9) && !looks("east", 1.45, 0, 0.5) && !looks("east", 1.45, 0, -0.9));
  assert("the clicked wall decides, not the look", lookFor("wall_torch", { facing: "north" }, [0, 0, 1]) === null && lookFor("torch", {}, [0, -1, 0]) === null && lookFor("lever", { face: "floor", facing: "east" }, [0, -1, 0])?.pitch === null);
  assert("torches, signs and doors go in from the floor", ["torch", "oak_sign", "oak_door"].every((n) => clickOffsets(n, { facing: "north", hinge: "left" })?.join() === "0,-1,0") && clickOffsets("stone") === null);
  assert("a vine is clicked on what it holds on to", clickOffsets("vine", { east: "true", north: "false" })?.join() === "1,0,0");
  const parts = (["left", "right"] as const).map((hinge) => JSON.stringify(sidePart("oak_door", { facing: "north", hinge, half: "lower" }, [0, -1, 0])));
  assert("half and hinge need a part of the side", sidePart("oak_slab", { type: "top" }, [1, 0, 0])?.[1]?.join() === "0.5,1" && sidePart("oak_slab", { type: "top" }, [0, 1, 0]) === null && parts[0] !== parts[1]);
}

/** Which chests join: the game decides that by what stands beside the new one and by sneaking. */
function chests() {
  const beside = (cells: Record<string, string>) => (o: Offset) => cells[o.join()] ?? null;
  const [floor, east, west]: Offset[] = [[0, -1, 0], [1, 0, 0], [-1, 0, 0]];
  // facing north the partner of a left half is in the east, that of a right half in the west
  const sneak = (type: string, at: Offset, opens: boolean, cells: Record<string, string> = {}) => chestSneak({ facing: "north", type }, at, opens, beside(cells));
  const both = { "1,0,0": "north", "-1,0,0": "north" };
  assert("a chest beside nothing goes in as always", sneak("left", floor!, false) === false && sneak("single", floor!, false) === false && sneak("left", floor!, false, { "1,0,0": "south" }) === false);
  assert("the second half joins the first on its own", sneak("left", floor!, false, { "1,0,0": "north" }) === false && sneak("right", floor!, false, { "-1,0,0": "north" }) === false);
  assert("on top of another chest only when clicked on its partner", sneak("left", floor!, true, { "1,0,0": "north" }) === null && sneak("left", east!, true, { "1,0,0": "north" }) === true && sneak("left", floor!, true) === true);
  assert("between two single ones it joins the right one", sneak("right", floor!, false, both) === null && sneak("right", west!, true, both) === true && sneak("right", east!, true, both) === null && sneak("left", floor!, false, both) === false);
  assert("a single chest beside a single one stays single", sneak("single", floor!, false, { "1,0,0": "north" }) === true && sneak("single", east!, true, { "1,0,0": "north" }) === null);
}

async function placing() {
  const token = { cancelled: false } as never;
  const server = (options: Parameters<typeof fakeWorld>[0], before?: (w: ReturnType<typeof fakeWorld>) => void) => {
    const w = fakeWorld({ items: { oak_stairs: 32, dirt: 16 }, ...options });
    before?.(w);
    const scaffolds = new ScaffoldTracker();
    const put = (x: number, z: number, props: Record<string, string>, name = "oak_stairs", y = 64) => placeBlockAt(w.instance as never, x, y, z, name, token, scaffolds, { props });
    const is = (x: number, z: number, props: Record<string, string>, y = 64) => Object.entries(props).every(([k, v]) => w.get(x, y, z).getProperties()[k] === v);
    return { w, put, is };
  };
  const ways = ["east", "west", "north", "south", "east", "west"].map((facing) => ({ facing, half: "bottom" }));

  // looks past the block are refused, then the bot goes where the honest look gives the direction
  const strict = server({ strict: true });
  const results = [];
  for (const [i, props] of ways.entries()) results.push(`${await strict.put(i, 3, props)} ${strict.is(i, 3, props)}`);
  assert("where clicks are checked stairs still come out as planned", results.every((r) => r === "placed true"), results.join());
  assert("a look past the block is not tried again and again", strict.w.stats.refused <= 2 && strict.w.stats.blind === 0, JSON.stringify(strict.w.stats));
  assert("nor is anything dug up for it", strict.w.stats.dug === 0);

  // on the way the bot goes on building, also where it wanted to stand
  const walk = fakeWorld();
  walk.bot.pathfinder.setGoal = () => {};
  const since = Date.now();
  await pathNear(walk.instance as never, 6.5, 64, 6.5, 0.35, token, { onTick: () => walk.set(6, 64, 6, "stone") });
  assert("a walk ends when its goal was built over", Date.now() - since < 1_000, `${Date.now() - since} ms`);

  const snowy = server({ items: { powder_snow_bucket: 1 } });
  assert("powder snow is placed like a block", (await snowy.put(1, 3, {}, "powder_snow")) === "placed" && snowy.w.get(1, 64, 3).name === "powder_snow", JSON.stringify(snowy.w.stats));

  const lazy = server({});
  const where = lazy.w.bot.entity.position.toString();
  for (const [i, props] of ways.entries()) if (i < 3) await lazy.put(0 - i, 2, props);
  assert("elsewhere it places them from where it stands", lazy.w.bot.entity.position.toString() === where && ways.every((props, i) => i > 2 || lazy.is(0 - i, 2, props)));

  let sneaked = 0;
  const chest = server({}, (w) => {
    w.set(1, 64, 2, "chest");
    const key = w.bot.setControlState.bind(w.bot);
    w.bot.setControlState = (name, on) => (name === "sneak" && on && sneaked++, key(name, on));
  });
  assert("top stairs beside a chest are sneak-clicked against it", (await chest.put(0, 2, { facing: "east", half: "top" })) === "placed" && sneaked === 1 && chest.is(0, 2, { half: "top" }));
  assert("the bot stands up again afterwards", !chest.w.bot.controlState.sneak);
  assert("bottom stairs beside a chest use the floor", (await chest.put(1, 1, { facing: "east", half: "bottom" })) === "placed" && sneaked === 1);

  // three high the top of the wall is above the eyes: with a jump, higher up from a tower
  const close = server({ items: { stone: 4 } }, (w) => (w.bot.entity.position = new Vec3(-0.2, 64, 0.5)));
  const besideMe = [await close.put(0, 0, {}, "stone"), await close.put(0, 0, {}, "stone", 65)];
  assert("a block the body reaches into is not clicked from there", besideMe.join() === "placed,placed" && close.w.stats.refused === 0, `${besideMe} ${JSON.stringify(close.w.stats)}`);
  const high = server({ strict: true, items: { oak_planks: 32, dirt: 16 } }, (w) => [0, 1, 2].forEach((y) => w.set(0, 64 + y, 0, "stone")));
  const y3 = [await high.put(0, 0, {}, "oak_planks", 67), high.w.get(0, 67, 0).name];
  const jump = server({ strict: true, items: { oak_planks: 32 } }, (w) => [0, 1].forEach((y) => w.set(0, 64 + y, 0, "stone")));
  const y2 = [await jump.put(0, 0, {}, "oak_planks", 66), jump.w.get(0, 66, 0).name];
  assert("the top of a wall is reached with a jump", y2.join() === "placed,oak_planks" && jump.w.stats.refused === 0 && jump.w.stats.placed === 1, `${y2} ${JSON.stringify(jump.w.stats)}`);
  assert("a higher one from a tower beside it", y3.join() === "placed,oak_planks" && high.w.stats.refused === 0 && high.w.stats.placed > 1, `${y3} ${JSON.stringify(high.w.stats)}`);

  // the last walk was about to click a gate when it ended, and the click comes a moment later
  const gate = fakeWorld();
  for (const x of [-1, 1]) for (const y of [64, 65]) gate.set(x, y, 0, "stone");
  gate.set(0, 64, 0, "oak_fence_gate", { facing: "south", open: "false" });
  gate.bot.entity.position = new Vec3(0.5, 64, 1.5);
  installDoorMovementAssist(gate.bot as never);
  const click = gate.bot.activateBlock.bind(gate.bot);
  gate.bot.activateBlock = async (ref, face, spot) => {
    if (!face) await sleep(150);
    await click(ref, face ?? new Vec3(0, 1, 0), spot ?? new Vec3(0.5, 0.5, 0.5));
  };
  gate.bot.pathfinder.goal = { x: 0.5, y: 64, z: -2.5 };
  gate.bot.emit("path_update", { path: [{ x: 0.5, y: 64, z: 0.5 }, { x: 0.5, y: 64, z: -0.5 }] });
  await sleep(40);
  gate.bot.pathfinder.goal = null;
  await closeOpened(gate.instance as never, [{ wx: 0, wy: 64, wz: 0, name: "oak_fence_gate", props: { facing: "south", open: false } }], token, new ScaffoldTracker());
  await sleep(250);
  assert("a gate that opens only after the last walk is shut again too", String(gate.get(0, 64, 0).getProperties().open) === "false" && gate.stats.used === 2, `${gate.get(0, 64, 0).getProperties().open} after ${gate.stats.used} clicks`);

  // what was dug lies around: beside the bot, some steps away, on a wall, in a pit, behind a wall, and one that never comes
  const litter = (items: Record<number, [number, number, number]>, w = fakeWorld()) => {
    const lying = w.bot.entities as Record<number, { id: number; name: string; position: Vec3 }>;
    for (const [id, at] of Object.entries(items)) lying[Number(id)] = { id: Number(id), name: "item", position: new Vec3(...at) };
    w.bot.on("physicsTick", () => {
      const p = w.bot.entity.position;
      for (const { id, position: i } of Object.values(lying)) if (id < 9 && Math.abs(i.x - p.x) < 1.4 && Math.abs(i.z - p.z) < 1.4 && i.y > p.y - 0.7 && i.y < p.y + 2.2) delete lying[id];
    });
    return { w, left: () => Object.keys(lying).join() };
  };
  const site = litter({ 1: [-2, 64, 1.2], 2: [1.6, 64, 0.4], 3: [2.5, 66, 2.5], 4: [-2.5, 62, 5.5], 5: [6.5, 64, 9.5], 9: [1.2, 64, 1.5] });
  for (const y of [64, 65]) site.w.set(2, y, 2, "stone");
  for (const y of [62, 63]) site.w.set(-3, y, 5, "air");
  const began = Date.now();
  await pickUpAround(site.w.instance as never, token, new ScaffoldTracker(), { steps: 7, maxMs: 8_000 });
  assert("what was dug is picked up where a few steps lead to it", site.left() === "4,5,9", site.left());
  assert("and nothing else is waited for", Date.now() - began < 2_500, `${Date.now() - began} ms`);
  const wrongOne = litter({ 1: [4.5, 64, 4.5] }, fakeWorld({ items: { stone: 4, dirt: 8 } }));
  wrongOne.w.set(2, 64, 2, "dirt");
  wrongOne.w.order([{ dx: 2, dy: 0, dz: 2, name: "stone" }]);
  assert("so it is when a build had to dig", (await wrongOne.w.finish()) && wrongOne.w.get(2, 64, 2).name === "stone" && wrongOne.left() === "", wrongOne.left());

  // closed in on all sides, and a walk ends a little beside the middle of a cell
  const shut = server({ items: { oak_log: 4, dirt: 16 } }, (w) => {
    for (let y = 64; y <= 66; y++) for (const [x, z] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) w.set(x!, y, z!, "stone");
    for (const y of [64, 65]) w.set(0, y, 0, "stone");
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) w.set(x, 67, z, "oak_planks");
    w.bot.entity.position = new Vec3(-2.5, 64, -1.5);
  });
  let walks = 0;
  shut.w.bot.on("goal_reached", () => {
    walks++;
    shut.w.bot.entity.position = shut.w.bot.entity.position.offset(0.08, 0, -0.05);
  });
  assert("for a block that is closed in the bot does not go round and round", (await shut.put(0, 0, { axis: "z" }, "oak_log", 66)) === "placed" && shut.is(0, 0, { axis: "z" }, 66) && walks === 0 && shut.w.stats.placed === 1, `${walks} walks ${JSON.stringify(shut.w.stats)}`);

  // a server that refuses what is clicked while walking gets only clicks from a bot that stands
  const strider = fakeWorld({ items: { oak_planks: 16 }, refuse: () => true });
  await strider.bot.equip({ name: "oak_planks" });
  const passing = (x: number) => placeBlockAt(strider.instance as never, x, 64, 1, "oak_planks", token, new ScaffoldTracker(), { skipPath: true, softSettle: true });
  const mayPlace = (walking: boolean) => canPlaceFromHere(strider.instance as never, { x: -4, y: 64, z: 1 }, "oak_planks", undefined, walking);
  const first = mayPlace(true);
  await passing(0);
  await passing(-1);
  assert("clicks while walking stop where they are refused", first && !mayPlace(true) && mayPlace(false) && strider.stats.refused === 2, `${first} ${mayPlace(true)} ${JSON.stringify(strider.stats)}`);

  // the legs go where the head looks: a click to the side made a jump go to the side, and into a hole
  const onItsWay = async (x: number, z: number, before: (bot: ReturnType<typeof fakeWorld>["bot"]) => void = () => {}) => {
    const w = fakeWorld({ items: { oak_planks: 16 } });
    const { bot } = w;
    await bot.equip({ name: "oak_planks" });
    for (const key of ["forward", "sprint"]) bot.setControlState(key, true); // north, where it looks
    before(bot);
    const placed = (await placeBlockAt(w.instance as never, x, 64, z, "oak_planks", token, new ScaffoldTracker(), { skipPath: true, softSettle: true })) === "placed";
    return `${placed ? "placed" : "not placed"}, ${bot.controlState.forward ? "goes on" : "lets go"}`;
  };
  const ahead = await onItsWay(-3, -3);
  const aside = [await onItsWay(0, 0), await onItsWay(-3, 3)];
  assert("a click ahead on the way leaves the walking keys alone", ahead === "placed, goes on", ahead);
  assert("for one to the side they are let go, or the bot walks there", aside.every((a) => a === "placed, lets go"), aside.join(" | "));
  const busy = [
    await onItsWay(0, 0, (bot) => bot.setControlState("jump", true)),
    await onItsWay(0, 0, (bot) => (bot.entity.onGround = false)),
    await onItsWay(0, 0, (bot) => Object.assign(bot, { targetDigBlock: {} }))
  ];
  assert("in a jump, a fall or a dig the bot clicks nothing on its way", busy.every((a) => a === "not placed, goes on"), busy.join(" | "));

  const wet = fakeWorld({});
  for (const [x, z] of [[-4, 0], [-2, 0], [-3, -1], [-3, 1]]) wet.set(x!, 64, z!, "water");
  const dry = findStand(towerWorld(wet.instance as never, new ScaffoldTracker()), { x: 5, y: 64, z: 0 }, { x: -3, y: 64, z: 0 });
  assert("shallow water is waded through, but no place to stand", typeof dry === "object" && wet.get(dry.x, dry.y, dry.z).name === "air", JSON.stringify(dry));

  // the answer is late, not missing
  const slow = server({ latency: 900 });
  const late = [await slow.put(0, 2, ways[0]!), await slow.put(1, 2, ways[1]!), await slow.put(2, 2, ways[2]!)];
  assert("a slow server is not taken for one that refuses", late.every((r) => r === "placed") && [0, 1, 2].every((i) => slow.is(i, 2, ways[i]!)) && slow.w.stats.placed === 3, `${late} ${JSON.stringify(slow.w.stats)}`);
}

/** Which block comes next when none can be placed the normal way. */
function moves() {
  const block = (job: string, over: Partial<OpenBlock<string>> = {}): OpenBlock<string> => ({ job, hasItem: true, waits: false, touches: true, inWork: true, retryAt: 0, ...over });
  const say = (open: Array<OpenBlock<string>>, first: boolean, again = first) => {
    const m = nextMove(open, 100, { first, again });
    return m.kind === "place" ? `place ${m.from.join("+")}` : m.kind === "wait" ? `wait ${m.until}` : m.kind;
  };
  const lamp = block("lamp", { waits: true });
  const stone = block("stone", { hasItem: false });
  const roof = block("roof", { inWork: false });
  assert("a block tried a moment ago is waited for", say([block("a", { retryAt: 300 }), block("b", { retryAt: 200 })], true) === "wait 200");
  assert("two blocks that wait for each other go in anyway", say([lamp, block("lamp2", { waits: true })], true) === "place lamp+lamp2");
  assert("material is looked for before the layers above", say([stone, roof], true) === "acquire");
  assert("without any the layers above go on", say([stone, roof], false) === "place roof");
  assert("what waits for a neighbour comes after them", say([stone, roof, lamp], false) === "place roof" && say([stone, lamp], true) === "acquire" && say([stone, lamp], false) === "place lamp");
  assert("material is looked for once more at the end", say([stone], false, true) === "acquire" && say([stone], false) === "giveUp");
  assert("a block in the air waits for one that touches something", say([block("air", { touches: false }), block("wall", { retryAt: 150 })], false) === "wait 150" && say([block("air", { touches: false })], false) === "place air");
  // whatever is left: with all items there it never looks for material and never gives up
  const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => block(String(n), { waits: Boolean(n & 1), touches: Boolean(n & 2), inWork: Boolean(n & 4), retryAt: n & 8 ? 500 : 0 }));
  assert("with all items there is always a block or a time", all.every((a) => all.every((b) => /^(place|wait)/.test(say([a, b], true)))));
}

/** Which block of a layer comes next, seen from where the bot is. */
function rows() {
  const cells = (list: Array<[number, number]>) => list.map(([wx, wz], ord) => ({ wx, wz, ord }));
  /** how far the bot walks when it does everything within its reach and then goes to the next block */
  const walk = (list: Array<[number, number]>, from: { x: number; z: number }) => {
    let open = cells(list);
    let at = from;
    let far = 0;
    let crossings = 0;
    while (open.length) {
      const next = nextInLayer(open, at, (c) => c.ord)!;
      const d = Math.hypot(next.wx + 0.5 - at.x, next.wz + 0.5 - at.z);
      if (d > 6) crossings++;
      if (d > 3) at = { x: next.wx + 0.5 + ((at.x - next.wx - 0.5) / d) * 3, z: next.wz + 0.5 + ((at.z - next.wz - 0.5) / d) * 3 };
      far += Math.max(0, d - 3);
      open = open.filter((c) => Math.hypot(c.wx + 0.5 - at.x, c.wz + 0.5 - at.z) > 3.5);
    }
    return { far: Math.round(far), crossings };
  };
  const row = (z: number, xs: number[]) => (z % 2 ? [...xs].reverse() : xs).map((x): [number, number] => [x, z]);
  const line = (n: number) => Array.from({ length: n }, (_, i) => i);
  const ends = walk(line(12).flatMap((z) => row(z, [0, 20])), { x: 0.5, z: 0.5 });
  assert("one end of a roof is finished before the other", ends.crossings === 1, JSON.stringify(ends));
  const ring = walk(line(10).flatMap((z) => row(z, z % 9 ? [0, 17] : line(18))), { x: 8.5, z: -1.5 });
  assert("round a house without crossing it again and again", ring.crossings <= 2 && ring.far < 90, JSON.stringify(ring));
  const floor = walk(line(25).flatMap((z) => row(z, line(25))), { x: -1.5, z: 0.5 });
  assert("over a wide floor in rows", floor.crossings <= 3 && floor.far < 260, JSON.stringify(floor));
  const small = cells([[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]]);
  assert("in a small layer the rows decide", nextInLayer(small, { x: 2.5, z: 2.5 }, (c) => c.ord)?.ord === 0 && nextInLayer([], { x: 0, z: 0 }, () => 0) === null);
}

function hinges() {
  const beside = (l: number, r: number, dl = false, dr = false) => hingeBeside({ walls: { left: l, right: r }, doors: { left: dl, right: dr } });
  assert("the hinge goes to the wall", beside(2, 0) === "left" && beside(0, 1) === "right" && beside(2, 2) === null && beside(0, 0) === null);
  assert("and away from another door", beside(0, 0, true) === "right" && beside(2, 0, true) === "right" && beside(0, 0, false, true) === "left" && beside(0, 0, true, true) === null);
  assert("a door with its hinge on the open side goes in before the wall", hingeSpoiledBy("left", { left: 0, right: 2 }) === "right" && hingeSpoiledBy("right", { left: 1, right: 0 }) === "left" && hingeSpoiledBy("left", { left: 2, right: 2 }) === null);
  const waits = (facing: string, l: string, r: string) => {
    const door = (hinge: string) => ({ name: "oak_door", props: { facing, hinge, half: "lower" } });
    const { left, right } = doorSides("oak_door", door(l).props)!;
    return `${goesAfterDoor("oak_door", door(l).props, right, door(r))} ${goesAfterDoor("oak_door", door(r).props, left, door(l))}`;
  };
  const every = (l: string, r: string, want: string) => ["north", "south", "west", "east"].every((f) => waits(f, l, r) === want);
  assert("the doors of a double door do not wait for each other", every("left", "right", "false false") && every("right", "left", "false false"));
  assert("of two doors with the hinge on the same side one goes first", every("left", "left", "true false") && every("right", "right", "false true"));
}

/** Whole builds by the real build service in a small fake world. */
/** What is left of the wait when a timer rings early must not come after the aiming: in a hop the bot is lower by then. */
async function pauses() {
  const at = new Vec3(0, 64, 0);
  const waited = await Promise.all(
    Array.from({ length: 3000 }, async (_, i) => {
      let clicked = 0;
      const bot = { registry: {}, heldItem: null, on: () => {}, removeListener: () => {}, activateBlock: async () => {}, blockAt: () => ((clicked ||= Date.now()), { stateId: 0 }) } as never;
      await sleep(i % 50);
      await clickAndHear(bot, { way: { ref: { position: at }, at: [0, 1, 0] }, point: at } as never, at, null, { atMostMs: 1 });
      await sleep(i % 37);
      await clickPause(bot);
      return Date.now() - clicked;
    })
  );
  const early = waited.filter((ms) => ms < 100).length;
  assert("the wait between two clicks is over when it ends", early === 0, `${early} of ${waited.length} too early`);
}

async function wholeBuilds() {
  const door = (dx: number, dz: number, hinge: string, facing = "south") => (["lower", "upper"] as const).map((half, dy) => ({ dx, dy, dz, name: "oak_door", properties: { facing, hinge, half } }));
  const wall = (cells: Array<[number, number, number]>, name = "oak_planks"): PlannedBlock[] => cells.map(([dx, dy, dz]) => ({ dx, dy, dz, name }));
  // looking south the left side is east (+x)
  const pair = (z: number, east: string, west: string) => [...door(2, z, east), ...door(1, z, west), ...wall([[0, 0, z], [0, 1, z], [3, 0, z], [3, 1, z], [0, 2, z], [1, 2, z], [2, 2, z], [3, 2, z]])];
  const doors: PlannedBlock[] = [...pair(0, "left", "right"), ...pair(4, "left", "left"), ...pair(8, "right", "right")];

  const run = async (blocks: PlannedBlock[], options: Parameters<typeof fakeWorld>[0], more = {}, before?: (w: ReturnType<typeof fakeWorld>) => void) => {
    const w = fakeWorld(options);
    before?.(w);
    w.order(blocks, more);
    const ended = await w.finish();
    const r = w.service.getRuntime();
    return { w, r, ended, wrong: w.wrong(blocks), text: `${ended ? r.phase : "still running"}: ${r.label} / ${w.wrong(blocks).join("; ")}` };
  };

  const one = (dx: number, dy: number, dz: number, name: string, properties: PlannedBlock["properties"] = {}): PlannedBlock => ({ dx, dy, dz, name, properties });
  // one click is not enough for these; the lever, the trapdoor and the top of the snow are above the eyes
  const clicks = [
    one(0, 0, 0, "candle", { candles: 3 }),
    one(2, 0, 0, "repeater", { facing: "north", delay: 3 }),
    ...wall([[4, 0, 0], [4, 1, 0], [4, 2, 0], [4, 3, 0], [6, 0, 0], [8, 0, 0]], "stone_bricks"),
    one(4, 2, 1, "lever", { face: "wall", facing: "south", powered: true }),
    one(3, 3, 0, "oak_trapdoor", { facing: "west", half: "bottom", open: true }),
    one(6, 1, 0, "snow", { layers: 8 }),
    one(8, 1, 0, "oak_slab", { type: "double" }),
    one(0, 0, 3, "oak_fence_gate", { facing: "south", open: true }),
    one(3, 0, 3, "farmland"),
    one(3, 1, 3, "carrots")
  ];
  const upright = (name: string, cells: Array<[number, number, number]>) => wall(cells, name).map((b) => ({ ...b, properties: { axis: "y" } }));
  const row = upright("oak_log", Array.from({ length: 12 }, (_, i) => [i, 0, 0] as [number, number, number]));
  /** Somebody turns the first log again and again, once the second one stands. */
  const turnedLater = (w: ReturnType<typeof fakeWorld>, times: number) => {
    const t = setInterval(() => {
      if (w.get(0, 64, 0).name !== "oak_log" || w.get(0, 64, 0).getProperties().axis !== "y" || w.get(1, 64, 0).name !== "oak_log") return;
      w.set(0, 64, 0, "oak_log", { axis: "x" });
      if (!--times) clearInterval(t);
    }, 5);
    t.unref();
  };
  const beam = upright("deepslate", [[0, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0]]);
  const stairs = ["north", "east", "south", "west"].map((facing, i) => ({ dx: i * 2, dy: 0, dz: 0, name: "oak_stairs", properties: { facing, half: "bottom" } }));

  await Promise.all([
    // a block in the air can only be clicked from the side, so it lies down; digging it up again would lose it
    run(beam, { items: { deepslate: 4, iron_pickaxe: 1 } }).then((t) => assert("a block that cannot stand up stays and is not dug up", t.r.phase === "done" && t.w.stats.dug === 0 && t.wrong.length === 2, `${t.w.stats.dug} dug, ${t.text}`)),
    run(beam, { items: { deepslate: 4, iron_pickaxe: 1, dirt: 4 } }).then((t) => assert("with a temporary block below it stands", t.r.phase === "done" && !t.wrong.length, t.text)),
    run(upright("oak_log", [[0, 0, 0]]), { items: { oak_log: 1 } }, {}, (w) => w.set(0, 64, 0, "oak_log", { axis: "x" })).then((t) => assert("a log that was lying there before is put right", t.w.stats.dug === 1 && !t.wrong.length, t.text)),
    run(row, { items: { oak_log: 14 } }, {}, (w) => turnedLater(w, 1)).then((t) => assert("a block that was turned during the build is put right at the end", t.r.phase === "done" && t.w.stats.dug === 1 && !t.wrong.length, `${t.w.stats.dug} dug, ${t.text}`)),
    run(row, { items: { oak_log: 14 } }, {}, (w) => turnedLater(w, 99)).then((t) => assert("one that is turned each time ends the build all the same", t.r.phase === "done" && t.w.stats.dug <= 3 && t.wrong.length === 1 && t.r.failed === 0 && /1 turned/.test(t.r.label ?? ""), `${t.w.stats.dug} dug, ${t.text}`)),
    run(upright("deepslate", [[0, 0, 0]]), { items: { deepslate: 1, iron_pickaxe: 1 } }, {}, (w) => w.set(0, 64, 0, "deepslate", { axis: "x" })).then((t) =>
      assert("one that would come back as something else is left alone", t.r.phase === "done" && t.w.stats.dug === 0, t.text)
    ),
    run(stairs, { items: { oak_stairs: 4 }, refuse: (_cell, _item, look) => !look }).then((t) => assert("nothing is dug up where the server refuses the kept look", t.r.phase === "done" && t.w.stats.dug === 0 && t.w.stats.placed === 4, `${t.w.stats.dug} dug, ${t.text}`)),
    run(doors, { items: { oak_door: 6, oak_planks: 24, dirt: 8 } }).then((t) => assert("double doors go in with their hinges as planned", t.r.phase === "done" && !t.wrong.length, t.text)),
    run(doors, { creative: true }).then((t) => assert("in creative too", t.r.phase === "done" && !t.wrong.length, t.text)),
    run(wall([[0, 0, 0], [0, 2, 0]], "stone_bricks"), { creative: true }).then((t) => assert("a block in the air gets a temporary one below it in creative", t.r.phase === "done" && !t.wrong.length && t.w.get(0, 65, 0).name === "air", t.text)),
    run(clicks, { creative: true, strict: true }).then((t) => assert("candles, snow, levers and gates are finished with clicks a player can make", t.r.phase === "done" && !t.wrong.length && !t.w.stats.blind && t.w.stats.refused < 3, `${JSON.stringify(t.w.stats)} ${t.text}`)),
    run([one(0, 0, 0, "oak_slab", { type: "bottom" }), one(0, 1, 0, "oak_slab", { type: "bottom" })], { creative: true }).then((t) => assert("a slab above a slab does not make a double one", t.r.phase === "done" && !t.wrong.length && !t.w.stats.used, t.text)),
    // stone for the walls is nowhere to be found: the roof with its material still goes up, then the reason is named
    run(
      [...wall([[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0]], "stone_bricks"), ...wall([[1, 0, 0], [2, 0, 0], [2, 1, 0], [2, 2, 0], [2, 3, 0], [2, 4, 0], [1, 4, 0]])],
      { items: { oak_planks: 7, dirt: 16 } },
      { collectMissing: false, allowPartial: true }
    ).then((t) => assert("a missing material does not hold up the rest", t.w.stats.placed >= 7 && t.wrong.length === 4 && /4 failed/.test(t.r.label), t.text))
  ]);
}

/** Pause holds the user's jobs back, not the bot's defence. */
async function pausedQueue() {
  const q = new TaskQueue();
  const ran: string[] = [];
  const job = (label: string, priority: number, ms = 0, requeueOnPreempt = true) =>
    q.enqueue({ type: "job", label, priority, params: {}, requeueOnPreempt }, () => async (token) => {
      ran.push(label);
      for (const end = Date.now() + ms; Date.now() < end && !token.cancelled; ) await new Promise((r) => setTimeout(r, 5));
    });
  const rest = () => new Promise((r) => setTimeout(r, 60));
  const mining = job("mine", PRIORITY.USER, 10_000);
  await rest();
  q.pause();
  await rest();
  job("fight", PRIORITY.DEFENSE, 0, false);
  job("eat", PRIORITY.SURVIVAL, 0, false);
  job("dig", PRIORITY.USER);
  await rest();
  assert("a paused bot fights and eats, nothing else goes on", ran.join() === "mine,fight,eat" && q.isHeld && q.queueSummaries.length === 2, `${ran} ${q.isHeld}`);
  for (const t of q.queueSummaries) q.cancel(t.id);
  assert("with the last paused job gone the pause is over", !q.isHeld && !q.cancel(mining.id));
  job("dig", PRIORITY.USER);
  await rest();
  assert("the next job starts", ran.at(-1) === "dig", ran.join());
}

/** A fight, a lost connection or a second start in the middle of a build. */
/** Blocks to climb and bridge with: which ones, taken back when they are needed, and said when there are none. */
async function temporaryBlocks() {
  const bag = (items: Record<string, number>) => ({ inventory: { items: () => Object.entries(items).map(([name, count]) => ({ name, count })) } }) as never;
  const order = ["dirt", "cobblestone"];
  assert("the build's own material is the last choice to climb with", pickScaffoldItem(bag({ dirt: 10, cobblestone: 20 }), order, (n) => (n === "dirt" ? 10 : 0)) === "cobblestone");
  assert("without a choice it is used all the same", pickScaffoldItem(bag({ cobblestone: 20 }), order, () => 64) === "cobblestone" && pickScaffoldItem(bag({ glass: 5 }), order) === null);
  assert("nor with what the user has banned", pickScaffoldItem(allowedBag(bag({ dirt: 10, cobblestone: 20 }), ["dirt"]), order) === "cobblestone" && countScaffoldItems(allowedBag(bag({ dirt: 10 }), ["dirt"]), order) === 0);
  assert("the bot does not climb with the block it wants to place up there", countScaffoldItems(bag({ cobblestone: 3 }), order, ["cobblestone"]) === 2 && countScaffoldItems(bag({ cobblestone: 3, glass: 2 }), order, ["glass"]) === 3);
  const say = (w: ReturnType<typeof fakeWorld>) => `${w.service.getRuntime().phase}: ${w.service.getRuntime().label} / ${w.service.getRuntime().error} / ${JSON.stringify([...w.bag])}`;
  const hut = (name: string): PlannedBlock[] => [0, 1, 2, 3, 4].flatMap((dy) => [0, 1, 2, 3, 4].flatMap((dx) => [0, 1, 2, 3, 4].filter((dz) => dy === 4 || dx % 4 === 0 || dz % 4 === 0).map((dz) => ({ dx, dy, dz, name }))));
  const pole = (dx: number): PlannedBlock[] => [0, 1, 2, 3, 4, 5, 6, 7, 8].map((dy) => ({ dx, dy, dz: 0, name: "stone_bricks" }));
  await Promise.all([
    (async () => {
      const plan = hut("cobblestone");
      const w = fakeWorld({ items: { cobblestone: plan.length + 4, iron_pickaxe: 1 } });
      w.instance.config.movement.scaffoldBlocks = order;
      w.order(plan);
      await w.finish(60_000);
      assert("four cobblestones more than it takes, also to climb with: the temporary blocks are taken back", w.service.getRuntime().phase === "done" && !w.wrong(plan).length, say(w));
    })(),
    (async () => {
      const plan = [...pole(0), ...pole(12)];
      const w = fakeWorld({ items: { stone_bricks: plan.length, dirt: 8 } });
      w.order(plan);
      await w.finish(60_000);
      assert("a few blocks of dirt are enough for two poles", w.service.getRuntime().phase === "done" && !w.wrong(plan).length, say(w));
    })(),
    (async () => {
      const w = fakeWorld({ items: { stone_bricks: 9 } });
      w.order(pole(0));
      await w.finish(60_000);
      assert("without temporary blocks the build says what it needs", /out of reach without temporary blocks \(dirt\)/.test(w.service.getRuntime().error ?? ""), say(w));
    })(),
    // the route finder bridges with a block of dirt; somebody stands beside it and puts one down too
    (async () => {
      const plan: PlannedBlock[] = [0, 2, 4, 6].map((dx) => ({ dx, dy: 0, dz: 0, name: "oak_planks" }));
      const w = fakeWorld({ items: { oak_planks: 4, dirt: 4 } });
      w.bot.players = { Guest: { username: "Guest", entity: { position: new Vec3(1.5, 64, 2.5) } } };
      const bridge = runInThisContext("(async (bot, dirt, guest, ground, up) => { await bot.equip(dirt, 'hand'); guest(); await bot.placeBlock(ground, up); })", { filename: "mineflayer-pathfinder.js" }) as (...args: unknown[]) => Promise<void>;
      let bridged: Promise<void> | null = null;
      w.bot.on("blockUpdate", () => {
        bridged ??= sleep(1).then(() => bridge(w.bot, w.bot.inventory.items().find((i) => i.name === "dirt"), () => w.bot.put(3, 64, 1, w.bot.registry.blocksByName.dirt.defaultState), w.bot.blockAt(new Vec3(1, 63, 1)), new Vec3(0, 1, 0)));
      });
      let was = "";
      w.bot.on("blockUpdate:(1, 64, 1)", (_old: unknown, now: { name: string }) => (was ||= now.name));
      w.order(plan);
      await w.finish(60_000);
      await bridged;
      assert("a block the route finder put down goes away again, also while somebody stands beside it", was === "dirt" && w.get(1, 64, 1).name === "air" && !w.wrong(plan).length, `${was} ${w.get(1, 64, 1).name} ${say(w)}`);
      assert("the block that player put down stays", w.get(3, 64, 1).name === "dirt", w.get(3, 64, 1).name);
    })(),
    // a zombie comes between the click and the answer of the server: once with the route finder's block, once with the bot's own tower
    ...[false, true].map(async (tower) => {
      const plan = tower ? pole(0) : [0, 2, 4, 6].map((dx): PlannedBlock => ({ dx, dy: 0, dz: 0, name: "stone_bricks" }));
      const w = fakeWorld({ items: { stone_bricks: plan.length, dirt: 8 }, latency: 150 });
      let fought = 0;
      const fight = () => {
        fought++;
        w.instance.tasks.enqueue({ type: "defend", label: "self-defense: zombie", priority: 80, params: {}, requeueOnPreempt: false }, () => () => new Promise((r) => setTimeout(r, 300)));
      };
      const place = w.bot._genericPlace;
      w.bot._genericPlace = async (...args) => {
        if (w.bot.heldItem?.name === "dirt" && !fought) setTimeout(fight, 20);
        return place(...args);
      };
      const bridge = runInThisContext("(async (bot, dirt, ground, up) => { await bot.equip(dirt, 'hand'); await bot.placeBlock(ground, up); })", { filename: "mineflayer-pathfinder.js" }) as (...args: unknown[]) => Promise<void>;
      let bridged: Promise<void> | null = tower ? Promise.resolve() : null;
      w.bot.on("blockUpdate", () => {
        bridged ??= sleep(1).then(() => bridge(w.bot, w.bot.inventory.items().find((i) => i.name === "dirt"), w.bot.blockAt(new Vec3(1, 63, 1)), new Vec3(0, 1, 0)));
      });
      w.order(plan);
      await w.finish(60_000);
      await bridged;
      assert(`a temporary block that lands after the build was interrupted is taken away too (${tower ? "tower" : "bridge"})`, fought === 1 && w.bag.get("dirt") === 8 && !w.wrong(plan).length, `${fought} ${say(w)}`);
    }),
    // somebody stands there for a while
    (async () => {
      let busy = 6;
      const plan = hut("oak_planks").filter((b) => b.dy < 2);
      const w = fakeWorld({ items: { oak_planks: plan.length }, refuse: (cell) => cell.x === 0 && cell.y === 65 && cell.z === 2 && busy-- > 0 });
      w.order(plan);
      await w.finish(60_000);
      const { phase, placed, failed } = w.service.getRuntime();
      assert("a block that failed gets one more try at the end", phase === "done" && failed === 0 && placed === plan.length && busy < 0, say(w));
    })(),
    // to the place from where the block can be reached it is one step more
    (async () => {
      const w = fakeWorld();
      const { bot } = w;
      bot.entity.position = new Vec3(4.45, 64, 2);
      bot.on("physicsTick", () => {
        const { position: p, yaw } = bot.entity;
        if (bot.controlState.forward) bot.entity.position = p.offset(0 - Math.sin(yaw) * 0.1, 0, 0 - Math.cos(yaw) * 0.1);
      });
      w.set(0, 67, 0, "dirt");
      const far = () => distToBlock(w.instance as never, 0, 67, 0);
      const before = far();
      await reachForCleanup(w.instance as never, { x: 0, y: 67, z: 0 }, { cancelled: false } as never, new ScaffoldTracker(), 0);
      assert("a walk to a temporary block goes on until it is in reach", before > PLACE_REACH && far() <= PLACE_REACH, `${before.toFixed(2)} ${far().toFixed(2)}`);
    })()
  ]);
}

/** From inside a corner is seen past the blocks beside it only. Once both stand the bot has to walk out and around for it. */
async function corners() {
  const line = (n: number) => Array.from({ length: n }, (_, i) => i);
  // three high, with a doorway; where the bot starts
  const rooms: Array<[number, number, number, number]> = [[5, 5, 3, 3], [6, 5, 2, 2], [7, 6, 2, 0], [9, 5, 2, 2]];
  const seen = await Promise.all(
    rooms.map(async ([nx, nz, sx, sz]) => {
      const w = fakeWorld({ strict: true, items: { oak_planks: 200, dirt: 16 } });
      const plan: PlannedBlock[] = line(3).flatMap((dy) =>
        line(nx).flatMap((dx) => line(nz).filter((dz) => (dx % (nx - 1) === 0 || dz % (nz - 1) === 0) && (dx !== 2 || dz || dy > 1)).map((dz) => ({ dx, dy, dz, name: "oak_planks" })))
      );
      let outside = 0;
      w.bot.on("blockUpdate", () => {
        const { x, z } = w.bot.entity.position;
        if (x < 0 || x > nx || z < 0 || z > nz) outside++;
      });
      w.bot.entity.position = new Vec3(sx + 0.5, 64, sz + 0.5);
      w.order(plan);
      await w.finish(40_000);
      return `${w.wrong(plan).length} of ${plan.length} wrong, ${outside} from outside`;
    })
  );
  assert("four walls go up from inside, with their corners", seen.every((t) => /^0 .* 0 from/.test(t)), seen.join(" | "));
}

/** A roof is built from below: what is over the walls goes in before the blocks beside it hide it. */
async function roofs() {
  const line = (n: number) => Array.from({ length: n }, (_, i) => i);
  // the walls stand, there is no door, and the bot is inside; the last ones with the corners of the roof
  const rooms: Array<[number, number, number, number, number, 2 | 3]> = [[5, 5, 3, 2, 3, 2], [6, 6, 3, 4, 4, 2], [7, 5, 3, 2, 3, 2], [8, 6, 3, 6, 4, 2], [8, 6, 3, 2, 2, 3], [6, 5, 5, 1, 3, 3], [7, 7, 6, 1, 3, 3]];
  const left = await Promise.all(
    rooms.map(async ([nx, nz, high, x, z, walls]) => {
      const w = fakeWorld({ strict: true, items: { oak_planks: nx * nz, dirt: 24 } });
      const cells = line(nx).flatMap((dx) => line(nz).map((dz) => ({ dx, dz, walls: Number(dx % (nx - 1) === 0) + Number(dz % (nz - 1) === 0) })));
      for (const c of cells) for (const y of line(high)) if (c.walls) w.set(c.dx, 64 + y, c.dz, "stone_bricks");
      const plan: PlannedBlock[] = cells.filter((c) => c.walls < walls).map(({ dx, dz }) => ({ dx, dy: high, dz, name: "oak_planks" }));
      w.bot.entity.position = new Vec3(x + 0.5, 64, z + 0.5);
      w.order(plan);
      await w.finish(60_000);
      return `${w.wrong(plan).length} of ${plan.length}`;
    })
  );
  assert("the roof of a room without a door is finished from inside", left.slice(0, 4).every((t) => t.startsWith("0 ")), `left over: ${left.join(", ")}`);
  assert("... with its corners, which are seen from inside only as long as one side of them is open", left.slice(4).every((t) => t.startsWith("0 ")), `left over: ${left.join(", ")}`);
}

/** Water is poured when its rim stands and before there is a lid on it, and into every cell the plan wants a source in. */
async function pools() {
  const cells = (y: number) => [0, 1, 2, 3, 4].flatMap((dx) => [0, 1, 2, 3, 4].map((dz) => ({ dx, dy: y, dz, rim: dx % 4 === 0 || dz % 4 === 0 })));
  const floor: PlannedBlock[] = [...cells(0), ...cells(1).filter((c) => c.rim)].map(({ dx, dy, dz }) => ({ dx, dy, dz, name: "stone_bricks" }));
  const inside = cells(1).filter((c) => !c.rim).map(({ dx, dy, dz }) => ({ dx, dy, dz }));
  const level = (v: number) => ({ name: "water", properties: { level: String(v) } });
  const pool: PlannedBlock[] = [...floor, ...inside.map((c) => ({ ...c, ...level(0) })), ...[0, 1, 2, 3, 4].flatMap((dx) => [1, 2, 3].map((dz) => ({ dx, dy: 2, dz, name: "stone_bricks" })))];
  const fountain: PlannedBlock[] = [...floor, ...inside.map((c) => ({ ...c, ...level(Math.abs(c.dx - 2) + Math.abs(c.dz - 2)) }))];
  const trough: PlannedBlock[] = [...cells(0), ...cells(1)].filter((c) => c.dz < 3).map(({ dx, dy, dz }) => ({ dx, dy, dz, ...(dy && dz === 1 && dx % 4 ? level(0) : { name: "stone_bricks" }) }));
  await Promise.all(
    [
      { kind: "a pool with a lid on it", plan: pool, buckets: 9, dirt: 16 },
      { kind: "a fountain with one source", plan: fountain, buckets: 1, dirt: 16 },
      // its rim stands, and with nothing to climb on the bot sees over it in the air only
      { kind: "a trough filled with a jump", plan: trough, buckets: 3, dirt: 0, stands: true }
    ].map(async ({ kind, plan, buckets, dirt, stands }) => {
      const w = fakeWorld({ items: { stone_bricks: 64, dirt, water_bucket: buckets } });
      if (stands) for (const b of plan) if (b.name !== "water") w.set(b.dx, 64 + b.dy, b.dz, b.name);
      w.order(plan);
      await w.finish(60_000);
      const { phase, materials } = w.service.getRuntime();
      assert(`${kind}: every source is one, and nothing runs out`, phase === "done" && !w.wrong(plan).length && !w.stats.spilled, `${phase}, spilled ${w.stats.spilled}, ${w.wrong(plan).join("; ")}, ${JSON.stringify([...w.bag])}, ${JSON.stringify(materials)}`);
    })
  );
}

/** Where the server takes back what the bot does, and where the world ends. */
async function notAllowed() {
  const wall = [0, 1, 2].flatMap((dy) => [0, 1, 2, 3, 4, 5, 6, 7].map((dx) => ({ dx, dy, dz: 0, name: "stone_bricks" }))) as PlannedBlock[];
  const say = (w: ReturnType<typeof fakeWorld>) => `${w.service.getRuntime().phase}: ${w.service.getRuntime().label} / ${w.service.getRuntime().error}`;
  await Promise.all([
    (async () => {
      let clicks = 0;
      const w = fakeWorld({ items: { stone_bricks: 64, dirt: 64 }, refuse: () => ++clicks > 0 });
      const t0 = Date.now();
      w.order(wall);
      await w.finish(30_000);
      assert("in a protected area the build stops soon and says why", /does not let the bot build here: a protected area/.test(w.service.getRuntime().error ?? "") && clicks < 40 && Date.now() - t0 < 15_000, `${clicks} clicks, ${say(w)}`);
    })(),
    (async () => {
      const w = fakeWorld({ items: { stone_bricks: 64, dirt: 64 }, refuse: () => true });
      Object.assign(w.bot.game, { gameMode: "adventure" });
      w.order(wall);
      await w.finish(30_000);
      assert("in adventure mode it names the mode", /adventure mode/.test(w.service.getRuntime().error ?? ""), say(w));
    })(),
    (async () => {
      const w = fakeWorld({ items: { stone_bricks: 64, dirt: 64 }, refuse: (cell) => cell.x >= 4 });
      w.order([0, 1].flatMap((dy) => Array.from({ length: 16 }, (_, dx) => ({ dx, dy, dz: 0, name: "stone_bricks" }))));
      await w.finish(60_000);
      const { placed, failed, error } = w.service.getRuntime();
      assert("at the edge of a protected area the rest is built", placed === 8 && failed === 24 && /taken back by the server/.test(error ?? ""), say(w));
    })(),
    (async () => {
      const w = fakeWorld({ items: { stone_bricks: 64, dirt: 64 } });
      Object.assign(w.bot.game, { minY: 0, height: 66 });
      w.order(wall);
      await w.finish(30_000);
      const { phase, placed, total, label } = w.service.getRuntime();
      assert("what lies above the world is left out and said", phase === "done" && placed === 16 && total === 16 && label.includes("8 outside the world"), say(w));
    })()
  ]);
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The numbers and the state the panel shows. */
async function shown() {
  const wall = [0, 1].flatMap((dy) => [0, 1, 2, 3, 4, 5, 6, 7].map((dx) => ({ dx, dy, dz: 0, name: "stone_bricks" }))) as PlannedBlock[];
  const runtime = (w: ReturnType<typeof fakeWorld>) => w.service.getRuntime();
  await Promise.all([
    (async () => {
      const w = fakeWorld({ items: { stone_bricks: 64, dirt: 64 } });
      w.order(wall);
      await w.finish(20_000, () => runtime(w).placed >= wall.length - 1);
      for (let x = 0; x < 6; x++) w.set(x, 64, 0, "air");
      await w.finish(20_000);
      const { placed, repaired, phase } = runtime(w);
      assert("a block that was put back counts once", phase === "done" && placed === wall.length && repaired === 6 && !w.wrong(wall).length, runtime(w).label);
    })(),
    (async () => {
      const w = fakeWorld({ items: { stone_bricks: 64, dirt: 64 } });
      w.order(wall);
      await w.finish(20_000, () => runtime(w).phase === "cleanup");
      for (const y of [64, 65]) w.set(3, y, 0, "air");
      await w.finish(20_000);
      assert("a hole the bot broke on its way out at the end is closed", runtime(w).phase === "done" && !w.wrong(wall).length, `${runtime(w).phase}: ${runtime(w).label}, ${w.wrong(wall).join()}`);
    })(),
    (async () => {
      const w = fakeWorld({ items: { stone_bricks: 64, dirt: 64 } });
      let gone = 0;
      const melts = setInterval(() => {
        if (w.get(0, 64, 0).name === "stone_bricks") w.set(0, 64, 0, "air"), gone++;
      }, 5);
      w.order(wall.slice(0, 3));
      const ended = await w.finish(40_000);
      clearInterval(melts);
      assert("a block that never stays does not keep the build going forever", ended && gone < 14 && runtime(w).failed === 1, `gone ${gone}, ${runtime(w).phase}: ${runtime(w).label}`);
    })(),
    (async () => {
      const w = fakeWorld({ items: {} });
      w.order(wall);
      const schematicId = runtime(w).schematicId!;
      w.instance.tasks.cancelAll("test");
      await w.finish();
      Object.assign(w.instance.gather, {
        runCollectDrops: async (_name: unknown, _range: number, token: { cancelled: boolean }) => {
          while (!token.cancelled) await sleep(10);
          throw new Error("cancelled");
        }
      });
      w.service.enqueueCollectMissing({ schematicId });
      await w.finish(5_000, () => runtime(w).label.startsWith("Picking up"));
      const during = runtime(w).phase;
      w.instance.tasks.cancelAll("test");
      await w.finish();
      assert("collecting that was cancelled does not look busy", during === "acquiring" && runtime(w).phase === "cancelled", `${during} -> ${runtime(w).phase}`);

      let busy = true;
      w.instance.tasks.enqueue({ type: "gather", label: "gather", priority: 50, params: {} }, () => async () => {
        while (busy) await sleep(10);
      });
      const queued = w.order(wall);
      const before = runtime(w).phase;
      w.instance.tasks.cancel(queued.id, "test");
      assert("nor does a build that was cancelled before it began", before === "preparing" && runtime(w).phase === "cancelled", `${before} -> ${runtime(w).phase}`);
      busy = false;
    })()
  ]);
}

/** What lies in chests counts as material: every chest once, and only those the bot can go to. */
async function stock() {
  const planks = (...counts: number[]) => counts.map((count) => ({ name: "oak_planks", count }));
  const chest = (x: number, items: Array<{ name: string; count: number }>, more = {}) => ({ x, y: 64, z: 9, dimension: "overworld", items, updatedAt: 1, ...more });
  const w = fakeWorld({ items: { dirt: 8 } });
  const here = { dimension: "overworld", position: { x: 0, y: 64, z: 9 } };
  const seen = (rows: ReturnType<typeof chest>[], bot: { blockAt: unknown } | null = null) => {
    const index = new ChestStockIndex(() => here);
    index.refresh(rows, bot as never);
    return index;
  };
  assert("remembered stacks of the same thing add up", seen([chest(5, planks(64, 64, 10))]).stockOf(["oak_planks"]) === 138);
  assert("chests in another dimension or far away are no stock", seen([chest(5, planks(9)), chest(9, planks(64), { dimension: "the_nether" }), chest(400, planks(64))]).stockOf(["oak_planks"]) === 9);
  const index = seen([chest(5, planks(9))]);
  index.refresh([chest(5, planks(20), { updatedAt: 2 })], null);
  assert("what was put into a chest since then counts too", index.stockOf(["oak_planks"]) === 20);
  assert("two halves of a chest out of sight count once", seen([chest(5, planks(40)), chest(6, planks(40)), chest(7, planks(3))]).stockOf(["oak_planks"]) === 43);
  w.set(5, 64, 9, "chest", { facing: "north", type: "left" });
  w.set(6, 64, 9, "chest", { facing: "north", type: "right" });
  w.set(7, 64, 9, "chest", { facing: "north" });
  w.set(9, 64, 9, "barrel");
  const near = seen([chest(5, planks(40)), chest(6, planks(12), { updatedAt: 2 }), chest(7, planks(12)), chest(8, planks(64)), chest(9, planks(12)), chest(10, planks(12))], { blockAt: (p: Vec3) => (p.x === 10 ? null : w.bot.blockAt(p)) });
  assert("in sight the blocks tell what belongs together and what is gone", near.stockOf(["oak_planks"]) === 48, String(near.stockOf(["oak_planks"])));

  // a double chest with 40 planks behind the house
  let inside = 40;
  let opened = 0;
  const hut: PlannedBlock[] = [0, 1, 2, 3].flatMap((dy) => [0, 1, 2].flatMap((dx) => [0, 1, 2].filter((dz) => dx % 2 === 0 || dz % 2 === 0).map((dz) => ({ dx, dy, dz, name: "oak_planks" }))));
  Object.assign(w.bot, {
    findBlocks: ({ matching }: { matching(b: { name: string }): boolean }) => [5, 6].map((x) => new Vec3(x, 64, 9)).filter((p) => matching(w.bot.blockAt(p))),
    openContainer: async () => {
      opened++;
      return {
        containerItems: () => (inside ? [{ name: "oak_planks", count: inside, type: 1 }] : []),
        items: () => w.bot.inventory.items(),
        emptySlotCount: () => 30,
        withdraw: async (_type: number, _meta: null, n: number) => {
          inside -= n;
          w.bag.set("oak_planks", (w.bag.get("oak_planks") ?? 0) + n);
        },
        close() {}
      };
    }
  });
  const told: Array<{ items: unknown[] }> = [];
  w.instance.on("chestOpened", (e: { items: unknown[] }) => told.push(e));
  w.service.enqueueScanStorage(32);
  await w.finish();
  assert("a double chest is opened once and counted once", w.service.stock.stockOf(["oak_planks"]) === 40 && opened === 1, `${w.service.stock.stockOf(["oak_planks"])} ${opened}`);
  w.order(hut);
  await w.finish();
  assert("the build takes its planks from the chest", inside === 8 && w.service.getRuntime().phase === "done" && !w.wrong(hut).length, `${inside} ${w.service.getRuntime().label}`);
  assert("others hear what is left in it", JSON.stringify(told[told.length - 1]!.items) === JSON.stringify(planks(8)), JSON.stringify(told));

  // the bot looks into the chests around when something is missing, now or later
  const pole: PlannedBlock[] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((dy) => ({ dx: 0, dy, dz: 0, name: "stone_bricks" }));
  const beside = (inside: Record<string, number>, items: Record<string, number>, at = new Vec3(5, 64, 9)) => {
    const w = fakeWorld({ items });
    const box = { opened: 0, inside };
    w.set(at.x, at.y, at.z, "chest");
    Object.assign(w.bot, {
      findBlocks: ({ maxDistance }: { maxDistance: number }) => (w.bot.entity.position.distanceTo(at) <= maxDistance ? [at] : []),
      openContainer: async () => {
        box.opened++;
        return {
          containerItems: () => Object.entries(inside).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, type: w.bot.registry.itemsByName[name].id })),
          items: () => w.bot.inventory.items(),
          emptySlotCount: () => 30,
          withdraw: async (type: number, _meta: null, n: number) => {
            const { name } = w.bot.registry.items[type];
            inside[name]! -= n;
            w.bag.set(name, (w.bag.get(name) ?? 0) + n);
          },
          close() {}
        };
      }
    });
    const end = async (plan: PlannedBlock[]) => {
      w.order(plan);
      await w.finish(60_000);
      const { phase, label, error } = w.service.getRuntime();
      return { done: phase === "done" && !w.wrong(plan).length, say: `${phase}: ${label} / ${error} / opened ${box.opened} / left ${JSON.stringify(inside)}` };
    };
    return { w, box, end };
  };
  await Promise.all([
    (async () => {
      const { box, end } = beside({ oak_planks: 64 }, { oak_planks: 32, dirt: 4 });
      const { done, say } = await end(hut);
      assert("a bot with everything in its bag begins without a look into the chests", done && box.opened === 0, say);
    })(),
    (async () => {
      const { box, end } = beside({ glass: 3 }, { oak_planks: 32 });
      const { done, say } = await end([...hut.filter((b) => b.dy === 0), { dx: 1, dy: 0, dz: 5, name: "glass" }]);
      assert("one kind that is not in the bag comes from the chest", done && box.inside.glass === 2, say);
    })(),
    (async () => {
      const { w, box, end } = beside({ oak_planks: 64 }, { oak_planks: 32 });
      // some of it is lost on the way
      w.bot.on("blockUpdate", () => w.stats.placed === 12 && w.bag.set("oak_planks", Math.min(5, w.bag.get("oak_planks")!)));
      const { done, say } = await end(hut);
      assert("what gets lost on the way is looked for in the chests then", done && box.inside.oak_planks! < 64, say);
    })(),
    (async () => {
      const { w, end } = beside({ oak_planks: 64 }, { oak_planks: 32 }, new Vec3(-30, 64, 9));
      w.bot.on("blockUpdate", () => w.stats.placed === 12 && w.bag.set("oak_planks", Math.min(5, w.bag.get("oak_planks")!)));
      const { done, say } = await end(hut.map((b) => ({ ...b, dx: b.dx + 12 })));
      assert("also in one that was near where the bot began only", done, say);
    })(),
    (async () => {
      const { box, end } = beside({ dirt: 40, cobblestone: 7 }, { stone_bricks: 9 });
      const { done, say } = await end(pole);
      assert("without blocks to climb with it fetches some from the chest", done && box.inside.dirt === 0 && box.inside.cobblestone === 7, say);
    })()
  ]);
}

/** A hungry bot eats while it builds: the server lets it eat only while the food stays in the hand. */
async function meals() {
  const bot = {} as Bot;
  const first = await takeHand(bot, "build");
  const again = await takeHand(bot, "build");
  const order: string[] = [];
  const eats = withHand(bot, "eat", async () => void order.push("eat"));
  const bridges = withHand(bot, "route", async () => void order.push("route"));
  first!();
  first!();
  await new Promise((r) => setTimeout(r, 20));
  const kept = order.length === 0 && handUser(bot) === "build";
  again!();
  await Promise.all([eats, bridges]);
  assert("the hand goes from one to the next, and only when all of a job is done", kept && order.join() === "eat,route" && handUser(bot) === null, order.join());
  const keeps = await takeHand(bot, "eat");
  assert("nobody waits for the hand forever", (await takeHand(bot, "build", 30)) === null);
  keeps!();
  assert("somebody who stopped waiting does not get it later", handUser(bot) === null);

  const box: PlannedBlock[] = [0, 1, 2].flatMap((dy) => [0, 1, 2, 3, 4].flatMap((dx) => [0, 1, 2, 3, 4].filter((dz) => dx % 4 === 0 || dz % 4 === 0).map((dz) => ({ dx, dy, dz, name: "oak_planks" }))));
  const w = fakeWorld({ items: { oak_planks: box.length, bread: 9 } });
  const eaten = { tries: 0, meals: 0 };
  Object.assign(w.bot, {
    food: 6,
    health: 20,
    consume: async () => {
      eaten.tries++;
      for (const end = Date.now() + 250; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) if (w.bot.heldItem?.name !== "bread") throw new Error("Promise timed out.");
      w.bag.set("bread", w.bag.get("bread")! - 1);
      eaten.meals++;
    }
  });
  Object.assign(w.instance.config, { survival: { autoEat: true, foodBlacklist: [] }, inventory: { keepItems: [], bannedItems: [] } });
  const survival = new SurvivalService(w.instance as never);
  w.order(box);
  for (let i = 0; i < 4; i++) {
    await w.finish(20_000, () => w.stats.placed >= 4 + i * 10);
    await survival.eatBest();
  }
  await w.finish();
  assert("a hungry bot eats while it builds, and the build goes on after the meal", eaten.meals === 4 && eaten.tries === 4 && w.service.getRuntime().phase === "done" && !w.wrong(box).length, `${JSON.stringify(eaten)} ${w.service.getRuntime().label} ${w.wrong(box)}`);
}

async function interrupted() {
  const cells = (name: string, at: Array<[number, number, number]>): PlannedBlock[] => at.map(([dx, dy, dz]) => ({ dx, dy, dz, name }));
  const box = cells("oak_planks", [0, 1, 2].flatMap((y) => [0, 1, 2, 3].flatMap((x) => [0, 1, 2, 3].filter((z) => x % 3 === 0 || z % 3 === 0).map((z): [number, number, number] => [x, y, z]))));
  const say = (w: ReturnType<typeof fakeWorld>) => `${w.service.getRuntime().phase}: ${w.service.getRuntime().label} / ${JSON.stringify([...w.bag])} / ${w.logs.slice(-3).join("; ")}`;
  const counted = (w: ReturnType<typeof fakeWorld>) => (({ placed, skipped, failed }) => [placed, skipped, failed].join())(w.service.getRuntime());
  const fight = (w: ReturnType<typeof fakeWorld>) =>
    w.instance.tasks.enqueue({ type: "defend", label: "self-defense: zombie", priority: 80, params: {}, requeueOnPreempt: false }, () => () => new Promise((r) => setTimeout(r, 60)));
  const placed = (w: ReturnType<typeof fakeWorld>, n: number) => w.finish(20_000, () => w.stats.placed >= n);

  await Promise.all([
    // just enough material: what stands already must not be asked for again
    (async () => {
      const w = fakeWorld({ items: { oak_planks: box.length } });
      w.order(box);
      for (const n of [10, 22]) {
        await placed(w, n);
        fight(w);
      }
      await w.finish();
      assert("after a fight the build goes on with the material that is left", w.service.getRuntime().phase === "done" && !w.wrong(box).length && counted(w) === `${box.length},0,0`, say(w));
    })(),
    (async () => {
      const w = fakeWorld({ items: { oak_planks: 12, oak_log: 1 } });
      box.slice(0, 24).forEach((b) => w.set(b.dx, 64 + b.dy, b.dz, b.name));
      const more = [...box, { dx: 1, dy: 0, dz: 1, name: "oak_log", properties: { axis: "y" } }];
      w.order(more);
      await w.finish();
      assert("a second start asks only for what is missing", w.service.getRuntime().phase === "done" && !w.wrong(more).length && counted(w) === "13,24,0", say(w));
    })(),
    (async () => {
      const w = fakeWorld({ items: { oak_planks: 1 } });
      const logs = [0, 2, 4].map((dx) => ({ dx, dy: 0, dz: 0, name: "oak_log", properties: { axis: "y" } }));
      logs.forEach((b) => w.set(b.dx, 64, b.dz, "oak_log", { axis: b.dx ? "y" : "x" }));
      w.set(6, 64, 0, "candle", { candles: 1 });
      const more = [...logs, { dx: 6, dy: 0, dz: 0, name: "candle", properties: { candles: 3 } }];
      w.order(more, { allowPartial: false });
      await w.finish();
      const r = w.service.getRuntime();
      assert("a turned block gives its own material, two more candles are asked for", r.phase === "failed" && r.label === "Missing materials: candle×2", say(w));
    })(),
    // it dies in the Nether and wakes up in its bed; the second time a fight had the build waiting
    ...[false, true].map(async (fighting) => {
      const w = fakeWorld({ items: { oak_planks: box.length } });
      w.instance.runtime.dimension = "the_nether";
      w.order(box);
      await placed(w, 8);
      if (fighting) w.instance.tasks.enqueue({ type: "defend", label: "self-defense: blaze", priority: 80, params: {}, requeueOnPreempt: false }, () => () => new Promise((r) => setTimeout(r, 200)));
      await new Promise((r) => setTimeout(r, 50));
      w.instance.runtime.dimension = "overworld";
      w.service.onSpawn();
      await w.finish(5_000, () => w.service.getRuntime().phase === "paused");
      const n = w.stats.placed;
      await new Promise((r) => setTimeout(r, 300));
      const { phase, label } = w.service.getRuntime();
      assert(`a build in the Nether waits while the bot is in the overworld${fighting ? ", also after a fight" : ""}`, phase === "paused" && label === "the build is in the nether, the bot in the overworld — goes on when the bot is back there" && w.stats.placed === n && n < box.length, `${phase} ${label} ${n} ${w.stats.placed}`);
      w.instance.runtime.dimension = "the_nether";
      w.service.onSpawn();
      await w.finish(20_000, () => w.service.getRuntime().phase === "done");
      assert(`and goes on when it is back${fighting ? ", also after a fight" : ""}`, !w.wrong(box).length && counted(w) === `${box.length},0,0`, say(w));
    }),
    // Pause in the Tasks tab: a zombie does not start the build again, only Resume does, and in the same place
    (async () => {
      const w = fakeWorld({ items: { oak_planks: box.length } });
      w.order(box, { origin: { mode: "here" } });
      await placed(w, 8);
      const at = JSON.stringify(w.service.getRuntime().origin);
      w.instance.tasks.pause("paused from panel");
      await new Promise((r) => setTimeout(r, 400));
      const n = w.stats.placed;
      const { phase, label } = w.service.getRuntime();
      let fought = false;
      w.instance.tasks.enqueue({ type: "defend", label: "self-defense: zombie", priority: 80, params: {}, requeueOnPreempt: false }, () => async () => void (fought = true));
      await new Promise((r) => setTimeout(r, 600));
      assert("a paused build stays paused, also after a fight", fought && phase === "paused" && /Resume/.test(label) && w.service.getRuntime().phase === "paused" && w.stats.placed === n, `${phase} ${n} ${w.stats.placed} ${say(w)}`);
      w.bot.entity.position = new Vec3(-4.5, 64, 3.5);
      w.instance.tasks.resume();
      await w.finish();
      assert("after Resume it goes on in the same place", w.service.getRuntime().phase === "done" && JSON.stringify(w.service.getRuntime().origin) === at && counted(w) === `${box.length},0,0`, `${at} ${say(w)}`);
    })(),
    (async () => {
      const w = fakeWorld({ items: { oak_planks: box.length } });
      w.order(box);
      await placed(w, 5);
      w.instance.tasks.pause("paused from panel");
      await new Promise((r) => setTimeout(r, 300));
      w.service.stopBuild("panel");
      w.order(box);
      await w.finish();
      assert("Stop and Start work after a pause", w.service.getRuntime().phase === "done" && !w.instance.tasks.isHeld, say(w));
    })(),
    (async () => {
      const w = fakeWorld({ items: { oak_planks: box.length } });
      w.order(box);
      await placed(w, 5);
      w.instance.tasks.pause("paused from panel");
      await new Promise((r) => setTimeout(r, 300));
      w.instance.tasks.cancelAll("connection lost");
      Object.assign(w.instance, { status: "offline", bot: null });
      w.service.onDisconnect();
      w.service.onDisconnect();
      Object.assign(w.instance, { status: "online", bot: w.bot });
      w.service.onSpawn();
      await new Promise((r) => setTimeout(r, 3_000));
      const { phase, placed: n } = w.service.getRuntime();
      w.instance.tasks.resume();
      await w.finish();
      assert("a lost connection does not start a paused build either", phase === "paused" && n < box.length && w.service.getRuntime().phase === "done" && !w.wrong(box).length, `${phase} ${n} ${say(w)}`);
    })(),
    (async () => {
      const w = fakeWorld({ items: { iron_hoe: 1 } });
      w.set(0, 64, 0, "dirt");
      w.set(2, 64, 0, "oak_log", { axis: "x" });
      const plan: PlannedBlock[] = [{ dx: 0, dy: 0, dz: 0, name: "farmland" }, { dx: 2, dy: 0, dz: 0, name: "oak_log", properties: { axis: "y" } }];
      w.order(plan);
      await w.finish();
      assert("dirt is tilled and a lying log put up without another one in the bag", w.service.getRuntime().phase === "done" && !w.wrong(plan).length, `${w.wrong(plan)} ${say(w)}`);
    })(),
    // the bot stands on temporary blocks when the connection breaks off
    (async () => {
      const tower = cells("stone_bricks", [0, 1, 2, 3, 4, 5, 6, 7].flatMap((y): Array<[number, number, number]> => [[0, y, 0], [1, y, 0]]));
      const w = fakeWorld({ items: { stone_bricks: tower.length, dirt: 16 } });
      const dirt = () => [-3, -2, -1, 0, 1, 2, 3].flatMap((x) => [-3, -2, -1, 0, 1, 2, 3].flatMap((z) => [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((y) => w.get(x, 64 + y, z).name === "dirt"))).length;
      w.order(tower);
      await w.finish(20_000, () => dirt() > 1);
      const standing = dirt();
      w.instance.tasks.cancelAll("connection lost");
      Object.assign(w.instance, { status: "offline", bot: null });
      w.service.onDisconnect();
      await new Promise((r) => setTimeout(r, 300));
      const waits = w.service.getRuntime().phase;
      Object.assign(w.instance, { status: "online", bot: w.bot });
      w.service.onSpawn();
      await new Promise((r) => setTimeout(r, 2_700));
      await w.finish();
      assert("after a lost connection it goes on and takes its old temporary blocks away", standing > 1 && waits === "paused" && w.service.getRuntime().phase === "done" && !w.wrong(tower).length && !dirt() && counted(w) === `${tower.length},0,0`, `${standing} ${waits} ${dirt()} ${say(w)}`);
    })()
  ]);
}

async function schematicFiles() {
  const cells: files.Cell[] = [
    { x: 0, y: 0, z: 0, state: "minecraft:stone" },
    { x: 2, y: 0, z: 1, state: "minecraft:oak_stairs[facing=east,half=top,shape=straight,waterlogged=false]" },
    { x: 1, y: 1, z: 2, state: "minecraft:oak_door[facing=south,half=lower,hinge=left,open=false,powered=false]" },
    { x: 1, y: 2, z: 2, state: "minecraft:oak_door[facing=south,half=upper,hinge=left,open=false,powered=false]" },
    { x: 3, y: 0, z: 0, state: "minecraft:pale_oak_planks" },
    { x: 3, y: 1, z: 0, state: "minecraft:structure_void" }
  ];
  const text = (b: { dx: number; dy: number; dz: number; name: string; properties?: Record<string, unknown> }) => `${b.dx},${b.dy},${b.dz} ${b.name} ${JSON.stringify(b.properties ?? {})}`;
  const same = (got: Array<Parameters<typeof text>[0]>, from = cells) => {
    const want = from.filter((c) => !c.state.endsWith("_void")).map((c) => text({ dx: c.x, dy: c.y, dz: c.z, ...parseState(c.state) }));
    return got.map(text).sort().join("\n") === want.sort().join("\n");
  };
  for (const v of [1, 2, 3] as const) {
    const r = parseSchem(files.schem(v, cells, 4189), 1000);
    assert(`.schem version ${v}: every block with its place and its state`, same(r.blocks) && r.width === 4 && r.height === 3 && r.length === 3 && r.dataVersion === (v === 1 ? null : 4189), r.blocks.map(text).join(" / "));
  }
  assert("a cut off file is refused", throws(() => parseSchem(files.schem(2, cells, 4189).subarray(0, 60), 1000)) && throws(() => parseSchem(Buffer.from("no schematic at all"), 1000)));
  assert("too many blocks are refused", throws(() => parseSchem(files.schem(2, cells, 4189), 3)));

  // from before 1.13: numbers. The two halves of a door, a tall plant and a chest each know a part only
  const old = [
    { x: 0, y: 0, z: 0, id: 5, data: 1 },
    { x: 1, y: 0, z: 0, id: 53, data: 7 },
    { x: 2, y: 0, z: 0, id: 193, data: 1 },
    { x: 2, y: 1, z: 0, id: 193, data: 9 },
    { x: 3, y: 0, z: 0, id: 175, data: 4 },
    { x: 3, y: 1, z: 0, id: 175, data: 8 },
    { x: 4, y: 0, z: 0, id: 54, data: 2 },
    { x: 5, y: 0, z: 0, id: 54, data: 2 },
    { x: 6, y: 0, z: 0, id: 54, data: 3 },
    { x: 7, y: 0, z: 0, id: 26, data: 0, extra: { id: files.number.text("minecraft:bed"), color: files.number.int(11) } },
    { x: 7, y: 1, z: 0, id: 144, data: 1, extra: { id: files.number.text("minecraft:skull"), SkullType: files.number.byte(4), Rot: files.number.byte(5) } },
    { x: 8, y: 0, z: 0, id: 300, data: 2 },
    { x: 9, y: 0, z: 0, id: 251, data: 14 },
    { x: 10, y: 0, z: 0, id: 140, extra: { id: files.number.text("minecraft:flower_pot"), Item: files.number.text("minecraft:sapling"), Data: files.number.int(2) } },
    { x: 11, y: 0, z: 0, id: 31, data: 1 },
    { x: 12, y: 0, z: 0, id: 43 }
  ];
  const now = fitToVersion(parseSchem(files.numbered(old), 1000).blocks, (n) => !["block number 300", "grass"].includes(n), 0);
  const at = (x: number, y = 0) => {
    const b = now.blocks.find((o) => o.dx === x && o.dy === y);
    return `${b?.name} ${["facing", "half", "hinge", "type", "rotation"].flatMap((k) => (b?.properties?.[k] === undefined ? [] : [b.properties[k]])).join(" ")}`.trim();
  };
  const expected: Array<[number, number, string]> = [
    [0, 0, "spruce_planks"], [1, 0, "oak_stairs north top"], [2, 0, "spruce_door south lower right"], [2, 1, "spruce_door south upper right"], [3, 0, "rose_bush lower"], [3, 1, "rose_bush upper"],
    [4, 0, "chest north left"], [5, 0, "chest north right"], [6, 0, "chest south single"], [7, 0, "blue_bed south"], [7, 1, "creeper_head 5"], [9, 0, "red_concrete"], [10, 0, "potted_birch_sapling"], [11, 0, "short_grass"], [12, 0, "smooth_stone_slab double"]
  ];
  for (const [x, y, want] of expected) assert(`old block number at ${x},${y} is ${want}`, at(x, y) === want, at(x, y));
  assert("a number nobody knows is reported", now.unknown["block number 300"] === 1 && Object.keys(now.unknown).length === 1);
  assert("an old file that is not zipped", parseSchem(files.numbered(old, false), 1000).blocks.length === old.length);

  const knows = (n: string) => ["stone", "chain", "oak_sign", "cauldron", "water_cauldron", "stone_slab"].includes(n);
  const renamed = fitToVersion(["stone", "iron_chain", "sign", "cauldron", "stone_slab", "pale_oak_planks"].map((name, dx) => ({ dx, dy: 0, dz: 0, name, properties: name === "cauldron" ? { level: "2" } : undefined })), knows, 4189);
  assert("a block that has another name in this version", renamed.blocks.map((b) => b.name).join() === "stone,chain,oak_sign,water_cauldron,stone_slab" && renamed.unknown.pale_oak_planks === 1, renamed.blocks.map((b) => b.name).join());

  const { parseLitematicBuffer } = require("../server/src/modules/build/litematic") as typeof import("../server/src/modules/build/litematic");
  const lit = await parseLitematicBuffer(files.litematic(cells, 4189));
  assert(".litematic: every block with its place and its state", same(lit.blocks) && lit.dataVersion === 4189 && lit.name === "hut", lit.blocks.map(text).join(" / "));
  const tall = [...cells, { x: 99, y: 99, z: 99, state: "minecraft:stone" }];
  assert("a large region with few blocks in it", same((await parseLitematicBuffer(files.litematic(tall, 4189))).blocks, tall));

  const library = require("../server/src/modules/build/library") as typeof import("../server/src/modules/build/library");
  const names = (p: { blocks: Array<{ name: string }> }) => p.blocks.map((b) => b.name).sort().join();
  for (const [file, data] of [["hut.schem", files.schem(3, cells, 4189)], ["hut.litematic", files.litematic(cells, 4189)], ["hut.schematic", files.numbered(old)], ["old.schem", files.numbered(old)]] as const) {
    const meta = await library.addSchematicFromBase64({ name: file, filename: file, dataBase64: data.toString("base64") });
    const [older, newer] = [await library.loadParsedSchematic(meta.id, "1.20.4"), await library.loadParsedSchematic(meta.id, "1.21.11")];
    const lost = data.equals(files.numbered(old)) ? "block number 300" : "pale_oak_planks";
    assert(`${file}: what 1.20.4 does not have is left out and named`, older.unknown?.[lost] === 1 && !names(older).includes(lost), JSON.stringify(older.unknown));
    if (lost === "pale_oak_planks") assert(`${file}: 1.21.11 has it`, names(newer).includes(lost) && !Object.keys(newer.unknown ?? {}).length);
  }
  const bad = [[{ x: 1, y: 2, z: 3, name: "stone" }], [{ dx: 0, dy: 0, dz: Number.NaN, name: "stone" }], [{ dx: 0, dy: 0, dz: 0.5, name: "stone" }], [{ dx: 0, dy: 0, dz: 0 }]];
  assert("blocks without a place or a name are refused", bad.every((blocks) => throws(() => library.addCayaJsonSchematic({ name: "bad", blocks: blocks as never }))));
  const json = library.addCayaJsonSchematic({ name: "own", blocks: [{ dx: -1, dy: 0, dz: 0, name: "minecraft:stone" }, { dx: 0, dy: 0, dz: 0, name: "redstone" }, { dx: 1, dy: 0, dz: 0, name: "nonsense" }] });
  const own = await library.loadParsedSchematic(json.id, "1.21.11");
  assert("own blocks: item names stay, nonsense is reported", names(own) === "redstone,stone" && own.unknown?.nonsense === 1 && own.width === 3, names(own));
}

/** Before 1.13 each half of a door knew half of it. Put together they have to look and act like a door of today. */
function oldDoors() {
  const today = require("prismarine-block")("1.16.5");
  const sides = ["east", "south", "west", "north"];
  for (const v of ["1.8.8", "1.12.2"]) {
    const registry = require("prismarine-registry")(v);
    const world = new (require("prismarine-world")(v))(null, null).sync;
    world.setColumn(0, 0, new (require("prismarine-chunk")(v))(null));
    const put = (x: number, y: number, z: number, id: number, data = 0) => {
      world.setBlockType(new Vec3(x, y, z), id);
      world.setBlockData(new Vec3(x, y, z), data);
    };
    const bot = { registry, world, blockAt: (p: Vec3) => world.getBlock(p) } as unknown as Bot;
    installBlockCache(bot);
    const kept = bot.blockAt;
    installOldDoors(bot);

    const wrong: string[] = [];
    // read again and again, as the route finder does: a kept half has to follow the other one
    for (const id of [64, 71, 197])
      for (let low = 0; low < 8; low++)
        for (let top = 0; top < 4; top++) {
          put(4, 5, 4, id, low);
          put(4, 6, 4, id, top + 8);
          for (const half of ["lower", "upper"]) {
            const wanted = { facing: sides[low & 3], half, hinge: top & 1 ? "right" : "left", open: low > 3, powered: top > 1 };
            const seen = bot.blockAt(new Vec3(4, half === "lower" ? 5 : 6, 4), false)!;
            const now = seen.getProperties() as Record<string, unknown>;
            const like = today.fromProperties("oak_door", wanted, 0);
            if (JSON.stringify(seen.shapes) !== JSON.stringify(like.shapes) || Object.entries(wanted).some(([k, x]) => now[k] !== x)) wrong.push(`${id} ${low} ${top} ${half}`);
          }
        }
    assert(`${v}: a door has the shape and the state of a door of today`, wrong.length === 0, wrong.slice(0, 6).join(", "));

    const turned: string[] = [];
    for (const id of [107, 183, 187])
      for (let data = 0; data < 16; data++) {
        put(4, 5, 4, id, data);
        const wanted = { facing: ["south", "west", "north", "east"][data & 3], open: (data & 4) > 0, powered: data > 7, in_wall: false };
        const seen = bot.blockAt(new Vec3(4, 5, 4), false)!;
        const now = seen.getProperties() as Record<string, unknown>;
        const like = today.fromProperties("oak_fence_gate", wanted, 0);
        if (JSON.stringify(seen.shapes) !== JSON.stringify(like.shapes) || Object.entries(wanted).some(([k, x]) => now[k] !== x)) turned.push(`${id} ${data}`);
      }
    assert(`${v}: and so has a gate`, turned.length === 0, turned.slice(0, 6).join(", "));

    put(4, 5, 4, 64, 7);
    put(4, 6, 4, 0);
    const alone = bot.blockAt(new Vec3(4, 5, 4))!.getProperties() as Record<string, unknown>;
    assert(`${v}: half a door says only what it knows`, alone.facing === "north" && alone.open === true && alone.hinge === undefined, JSON.stringify(alone));

    put(8, 5, 8, 96, 4);
    const trapdoor = new Vec3(8, 5, 8);
    assert(`${v}: all other blocks are left as they are`, bot.blockAt(trapdoor, false) === kept(trapdoor, false) && (bot.blockAt(trapdoor)!.getProperties() as Record<string, unknown>).open === "true");

    // a bot in a corridor with the door across it
    for (let x = 0; x < 9; x++) for (let z = 0; z < 16; z++) for (let y = 4; y < 8; y++) put(x, y, z, y === 4 || x !== 4 ? 1 : 0);
    const { Physics, PlayerState } = require("prismarine-physics");
    const physics = Physics(registry, { getBlock: (p: Vec3) => bot.blockAt(p, false) });
    const walk = (low: number, top: number) => {
      put(4, 5, 8, 64, low);
      put(4, 6, 8, 64, top);
      const entity = { position: new Vec3(4.5, 5, 5.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: Math.PI, pitch: 0, effects: {}, attributes: {} };
      const walker = { entity, jumpTicks: 0, jumpQueued: false, inventory: { slots: [] }, version: v, registry, game: { gameMode: "survival" }, fireworkRocketDuration: 0 };
      const keys = { forward: true, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
      for (let i = 0; i < 40; i++) physics.simulatePlayer(new PlayerState(walker, keys), { getBlock: (p: Vec3) => bot.blockAt(p, false) }).apply(walker);
      return entity.position.z > 10;
    };
    const ways = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((low) => [8, 9].map((top) => [low, top, walk(low, top)] as const));
    // across the corridor stands a door that is shut and faces along it, or open and faces across it
    const open = ways.filter(([low, , through]) => through !== ((low & 1) === (low > 3 ? 1 : 0)));
    assert(`${v}: a bot walks through a door that is not in its way, and through no other`, open.length === 0, open.map((w) => w.join(" ")).join(", "));
  }
  const bot = { registry: require("prismarine-registry")("1.13.2"), blockAt: () => null } as unknown as Bot;
  const before = bot.blockAt;
  installOldDoors(bot);
  assert("from 1.13 on blocks are read as before", bot.blockAt === before);
}

/** Up to 1.11 every ladder, all stairs and all trapdoors had the shape of the first state of their kind. */
function oldShapes() {
  const today = require("prismarine-block")("1.16.5");
  const { Physics, PlayerState } = require("prismarine-physics");
  // the same body can be cut into boxes in more than one way
  const body = (shapes: number[][]) => {
    let out = "";
    for (let x = 1; x < 32; x += 2)
      for (let y = 1; y < 32; y += 2) for (let z = 1; z < 32; z += 2) out += shapes.some((s) => x > s[0]! * 32 && x < s[3]! * 32 && y > s[1]! * 32 && y < s[4]! * 32 && z > s[2]! * 32 && z < s[5]! * 32) ? 1 : 0;
    return out;
  };
  const by = ["north", "south", "west", "east"];
  const up = ["east", "west", "south", "north"];
  for (const v of ["1.8.8", "1.9.4", "1.11.2", "1.12.2"]) {
    const registry = require("prismarine-registry")(v);
    const Block = require("prismarine-block")(registry);
    const world = new (require("prismarine-world")(v))(null, null).sync;
    world.setColumn(0, 0, new (require("prismarine-chunk")(v))(null));
    const put = (x: number, y: number, z: number, id: number, data = 0) => {
      world.setBlockType(new Vec3(x, y, z), id);
      world.setBlockData(new Vec3(x, y, z), data);
    };
    const bot = { registry, world, blockAt: (p: Vec3) => world.getBlock(p) } as unknown as Bot;
    installOldDoors(bot);
    const { ladder, trapdoor, oak_stairs: stairs, purpur_slab: slab } = registry.blocksByName as Record<string, { id: number } | undefined>;
    const states: Array<[number, number, string, Record<string, unknown>]> = [
      ...[2, 3, 4, 5].map((m): [number, number, string, Record<string, unknown>] => [ladder!.id, m, "ladder", { facing: by[m - 2], waterlogged: false }]),
      ...Array.from({ length: 16 }, (_, m): [number, number, string, Record<string, unknown>] => [trapdoor!.id, m, "oak_trapdoor", { facing: by[m & 3], open: (m & 4) > 0, half: m & 8 ? "top" : "bottom", powered: false, waterlogged: false }]),
      ...Array.from({ length: 8 }, (_, m): [number, number, string, Record<string, unknown>] => [stairs!.id, m, "oak_stairs", { facing: up[m & 3], half: m & 4 ? "top" : "bottom", shape: "straight", waterlogged: false }]),
      ...(slab ? [0, 8].map((m): [number, number, string, Record<string, unknown>] => [slab.id, m, "purpur_slab", { type: m ? "top" : "bottom", waterlogged: false }]) : [])
    ];
    const off = states.filter(([id, m, name, props]) => {
      put(4, 5, 4, id, m);
      return body(bot.blockAt(new Vec3(4, 5, 4), false)!.shapes) !== body(today.fromProperties(name, props, 0).shapes);
    });
    assert(`${v}: ladders, stairs and trapdoors have the shape of their own state`, off.length === 0, off.map(([, m, name]) => `${name} ${m}`).join(", "));
    const lost = Object.values(registry.blocks as Record<string, { id: number; name: string }>).filter(({ id }) => Array.from({ length: 16 }, (_, m) => m).some((m) => !Array.isArray(Block.fromStateId((id << 4) + m, 0).shapes)));
    assert(`${v}: and no block is without one`, lost.length === 0, lost.map((b) => b.name).join(" "));

    // to each side: a ladder on a wall, and stairs
    const steps = { getBlock: (p: Vec3) => bot.blockAt(p, false) };
    const physics = Physics(registry, steps);
    const walk = (dx: number, dz: number, lay: (at: (far: number, y: number) => [number, number, number]) => void) => {
      for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 4; y < 12; y++) put(x, y, z, y === 4 ? 1 : 0);
      lay((far, y) => [8 + dx * far, y, 8 + dz * far]);
      const entity = { position: new Vec3(8.5 - dx, 5, 8.5 - dz), velocity: new Vec3(0, 0, 0), onGround: true, yaw: Math.atan2(-dx, -dz), pitch: 0, effects: {}, attributes: {} };
      const walker = { entity, jumpTicks: 0, jumpQueued: false, inventory: { slots: [] }, version: v, registry, game: { gameMode: "survival" }, fireworkRocketDuration: 0 };
      const keys = { forward: true, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
      let top = 0;
      for (let i = 0; i < 60; i++) {
        physics.simulatePlayer(new PlayerState(walker, keys), steps).apply(walker);
        top = Math.max(top, entity.position.y);
      }
      return top - 5;
    };
    const climbs = ([[0, 1, 2], [0, -1, 3], [1, 0, 4], [-1, 0, 5]] as const).map(([dx, dz, m]) =>
      walk(dx, dz, (at) => {
        for (let y = 5; y < 10; y++) put(...at(2, y), 1), put(...at(1, y), ladder!.id, m);
      })
    );
    assert(`${v}: a bot climbs a ladder on every side of a wall`, climbs.every((h) => h > 3), climbs.map((h) => h.toFixed(1)).join(" "));
    const goes = ([[1, 0, 0], [-1, 0, 1], [0, 1, 2], [0, -1, 3]] as const).map(([dx, dz, m]) =>
      walk(dx, dz, (at) => {
        for (let i = 0; i < 3; i++) put(...at(1 + i, 5 + i), stairs!.id, m);
        for (let y = 5; y < 8; y++) put(...at(4, y), 1);
      })
    );
    assert(`${v}: and walks up stairs in every direction`, goes.every((h) => h > 2.9), goes.map((h) => h.toFixed(1)).join(" "));
  }
}

/** Before 1.13 the game knew blocks by a number and a data value. The build sees them under the names of today. */
async function oldServers() {
  type Entry = { name: string; id: number; metadata: number };
  const today = require("minecraft-data")("1.21.11");
  const { items: oldItems } = require("minecraft-data").legacy.pc as { items: Record<string, string> };
  // what is in a pot was no block of its own: the server tells of it a moment after the click
  let [inPot, clicks] = ["flower_pot", 0];
  const gardener = { bot: { blockAt: () => ({ name: inPot, getProperties: () => ({}) }), inventory: { items: () => [{ name: "poppy", count: 1 }] } } };
  const use = async () => {
    clicks++;
    setTimeout(() => (inPot = inPot === "flower_pot" ? "potted_poppy" : "flower_pot"), 60);
    return false;
  };
  const potted = await finishBlock(gardener as never, new Vec3(0, 64, 0), "potted_poppy", undefined, { cancelled: false } as never, { use } as never);
  assert("a flower goes into its pot once and is not taken out again", potted && clicks === 1, `${potted}, ${clicks} clicks`);

  for (const v of ["1.13.2", "1.21.11"]) {
    const instance = { bot: { registry: require("prismarine-registry")(v) } } as never;
    assert(`${v}: the build works with the bot itself`, viewOf(instance) === instance && nameThere((instance as { bot: never }).bot, "stone") === "stone");
  }

  for (const v of ["1.8.8", "1.12.2"]) {
    const registry = require("prismarine-registry")(v);
    const Block = require("prismarine-block")(registry);
    const Item = require("prismarine-item")(registry);
    const cells = new Map<string, unknown>();
    const given: unknown[] = [];
    const real = {
      registry,
      heldItem: null as unknown,
      name: "bot",
      inventory: { slots: [] as unknown[], items: () => real.inventory.slots.filter(Boolean) },
      world: {
        getBlockType: ({ x, y, z }: Vec3) => (cells.get(String(new Vec3(x, y, z))) as { type: number } | undefined)?.type ?? 0,
        getBlockData: ({ x, y, z }: Vec3) => (cells.get(String(new Vec3(x, y, z))) as { metadata: number } | undefined)?.metadata ?? 0
      },
      blockAt: (p: Vec3) => cells.get(String(p)) ?? null,
      equip(item: unknown) {
        given.push(item, this);
      }
    };
    installOldDoors(real as never);
    const instance = { bot: real } as never;
    const bot = (viewOf(instance) as unknown as { bot: Bot }).bot;
    const known = knownBefore113(registry)!;
    const names = (bot.registry as unknown as { itemsByName: Record<string, Entry> }).itemsByName;
    const seenAs = (id: number, metadata: number) => {
      real.heldItem = new Item(id, 1, metadata);
      return bot.heldItem!.name;
    };
    const off = Object.values(names).filter((i) => seenAs(i.id, i.metadata) !== i.name);
    assert(`${v}: every item goes to its old number and back`, off.length === 0 && Object.keys(names).length > 500, off.map((i) => i.name).join(" "));
    const strange = Object.keys(names).filter((n) => !(n in today.itemsByName) && !(n in today.blocksByName) && !/^(rose_red|cactus_green|dandelion_yellow)$/.test(n));
    assert(`${v}: they are the names of today`, strange.length === 0, strange.join(" "));
    assert(`${v}: planks, wool and signs have names of their own`, ["birch_planks", "dark_oak_log", "red_wool", "oak_sign", "oak_door", "spruce_door", "short_grass", "smooth_stone_slab", "red_bed"].every(known) && !["planks", "wool", "kelp", "oxidized_copper"].some(known) && seenAs(35, 14) === "red_wool" && seenAs(276, 1200) === "diamond_sword");
    assert(`${v}: other parts of the program ask by the old name`, nameThere(bot, "birch_planks") === "planks" && namesToday(bot, "planks").length === 6 && namesToday(bot, "cobblestone").join() === "cobblestone" && nameThere(bot, "no_such_thing") === "no_such_thing");

    const put = (x: number, y: number, z: number, id: number, metadata: number, beside?: Record<string, unknown>) => {
      const block = new Block(id, 1, metadata);
      block.position = new Vec3(x, y, z);
      if (beside) block.entity = { value: Object.fromEntries(Object.entries(beside).map(([k, value]) => [k, { value }])) };
      cells.set(String(block.position), block);
      return block;
    };
    const at = (x: number, y: number, z: number) => {
      const b = bot.blockAt(new Vec3(x, y, z))!;
      const p = b.getProperties() as Record<string, unknown>;
      return `${b.name} ${Object.keys(p).sort().filter((k) => /^(facing|half|hinge|open|axis|type|rotation|part)$/.test(k)).map((k) => p[k]).join(" ")}`.trim();
    };
    put(0, 0, 0, 5, 2);
    put(1, 0, 0, 17, 6);
    put(2, 0, 0, 44, 9);
    const wool = put(3, 0, 0, 35, 14);
    assert(`${v}: blocks have names and states of today`, at(0, 0, 0) === "birch_planks" && at(1, 0, 0) === "birch_log x" && at(2, 0, 0) === "sandstone_slab top" && at(3, 0, 0) === "red_wool", [0, 1, 2, 3].map((x) => at(x, 0, 0)).join(", "));
    put(0, 2, 0, 64, 1);
    put(0, 3, 0, 64, 9);
    assert(`${v}: a door is put together from its halves`, at(0, 2, 0) === "oak_door south lower right false" && at(0, 3, 0) === "oak_door south upper right false", `${at(0, 2, 0)}, ${at(0, 3, 0)}`);
    put(2, 2, 0, 175, 5);
    put(2, 3, 0, 175, 10);
    assert(`${v}: the upper half of a peony is one too`, at(2, 2, 0) === "peony lower" && at(2, 3, 0) === "peony upper", at(2, 3, 0));
    put(4, 2, 0, 54, 2);
    assert(`${v}: a chest does not say whether it is half of one`, at(4, 2, 0) === "chest north", at(4, 2, 0));
    put(8, 2, 0, 69, 5);
    put(9, 2, 0, 77, 4);
    assert(`${v}: only a lever on a wall has a side`, at(8, 2, 0) === "lever" && at(9, 2, 0) === "stone_button north", `${at(8, 2, 0)}, ${at(9, 2, 0)}`);
    put(5, 2, 0, 140, 0, { Item: "minecraft:red_flower", Data: 0 });
    put(6, 2, 0, 176, 8, { Base: 1 });
    put(7, 2, 0, 144, 1, { SkullType: 2, Rot: 4 });
    assert(`${v}: pots, banners and heads tell the rest beside the block`, at(5, 2, 0) === "potted_poppy" && at(6, 2, 0) === "red_banner 8" && at(7, 2, 0).startsWith("zombie_head") && at(7, 2, 0).endsWith("4"), [5, 6, 7].map((x) => at(x, 2, 0)).join(", "));

    // a finished block of the build is known by its old name too
    guardStructure(bot, { plannedName: (x: number, y: number) => (x === 3 && y === 0 ? "red_wool" : undefined) } as never);
    assert(`${v}: the others leave alone what is being built`, partOfBuild(real as never, wool) && partOfBuild(bot, bot.blockAt(new Vec3(3, 0, 0))) && !partOfBuild(real as never, cells.get(String(new Vec3(0, 0, 0))) as never));
    guardStructure(bot, null);

    real.inventory.slots = [null, new Item(17, 3, 2), new Item(17, 5, 1)];
    const birch = bot.inventory.items().find((i) => i.name === "birch_log")!;
    void bot.equip(birch, "hand");
    assert(`${v}: the bot gets the things themselves`, birch.count === 3 && bot.inventory.slots[2]?.name === "spruce_log" && given[0] === real.inventory.slots[1] && given[1] === real && rawOf(bot) === (real as never));
    (bot as unknown as { name: string }).name = "other";
    assert(`${v}: and is changed itself`, real.name === "other");

    const plan = fitToVersion(
      [
        { dx: 0, dy: 0, dz: 0, name: "birch_planks" },
        { dx: 1, dy: 0, dz: 0, name: "oak_stairs", properties: { facing: "east", waterlogged: "true" } },
        { dx: 2, dy: 0, dz: 0, name: "blue_bed" },
        { dx: 3, dy: 0, dz: 0, name: "blackstone" }
      ],
      known
    );
    assert(`${v}: a schematic of today fits as far as it can`, plan.blocks.map((b) => b.name).join() === `birch_planks,oak_stairs,${v === "1.8.8" ? "red" : "blue"}_bed` && plan.blocks[1]!.properties?.waterlogged === false && JSON.stringify(plan.unknown) === '{"blackstone":1}', JSON.stringify(plan));
    assert(`${v}: every old item has a name`, Object.keys(oldItems).every((key) => !registry.items[Number(key.split(":")[0])] || seenAs(...(key.split(":").map(Number) as [number, number])) !== ""));
  }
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
  for (const v of ["1.12.2", "1.16.5", "1.20.1", "1.21.11"]) {
    const names = new Set((require("minecraft-data")(v).blocksArray as Array<{ name: string }>).map((b) => b.name));
    const mixed = [...names].filter((n) => n.endsWith("_block") && names.has(n.replace(/_block$/, "")) && namesMatch(n, n.replace(/_block$/, "")));
    assert(`${v}: a snow layer is no snow block, bamboo no bamboo block`, mixed.length === 0, mixed.join(" "));
    const burning = [...names].filter((n) => n.includes("fire") && isReplaceableBlock(n));
    assert(`${v}: a campfire is not overwritten like fire`, burning.every((n) => n === "fire" || n === "soul_fire") && burning.length > 0, burning.join(" "));
  }
  const fluid = (name: string, level: number) => ({ name, getProperties: () => ({ level }) }) as unknown as Parameters<typeof holds>[0];
  assert("only a source counts as the planned water", holds(fluid("water", 0), "water") && !holds(fluid("water", 3), "water") && holds(fluid("flowing_water", 0), "water") && !holds(fluid("lava", 0), "water") && holds(fluid("stone", 0), "stone"));
  assert("nobody pours what flows in by itself", shouldSkipBlock("water", { level: "3" }) !== null && shouldSkipBlock("minecraft:lava", { level: 8 }) !== null && shouldSkipBlock("water", { level: "0" }) === null && shouldSkipBlock("water") === null);
  assert("deep snow is dug away first", isDeepSnow({ name: "snow", getProperties: () => ({ layers: 3 }) }) && !isDeepSnow({ name: "snow", getProperties: () => ({ layers: 1 }) }) && !isDeepSnow({ name: "snow_block" }));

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
  assert("and it is known what is wrong", turnedProps("oak_stairs", { facing: "north", half: "top", shape: "straight" }, { facing: "south", half: "top", shape: "inner_left" }).join() === "facing" && turnedProps("oak_door", { facing: "north", hinge: "left" }, { facing: "east", hinge: "right" }).join() === "facing,hinge");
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
  assert("grass stays the plant where both names are known", nameOnServer("grass", (n) => n === "grass" || n === "grass_block") === "grass");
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
  // what the game makes of these with /place template; only double chests it tears apart in a mirror
  const states: Array<[string, Record<string, string>, Record<"90" | "180" | "270" | "x" | "z", string>]> = [
    ["a sign", { rotation: "3" }, { "90": "7", "180": "11", "270": "15", x: "13", z: "5" }],
    ["a crafter", { orientation: "up_east" }, { "90": "up_south", "180": "up_west", "270": "up_north", x: "up_west", z: "up_east" }],
    ["a crafter on its side", { orientation: "north_up" }, { "90": "east_up", "180": "south_up", "270": "west_up", x: "north_up", z: "south_up" }],
    ["a rail", { shape: "north_south" }, { "90": "east_west", "180": "north_south", "270": "east_west", x: "north_south", z: "north_south" }],
    ["a curve", { shape: "south_east" }, { "90": "south_west", "180": "north_west", "270": "north_east", x: "south_west", z: "north_east" }],
    ["a slope", { shape: "ascending_east" }, { "90": "ascending_south", "180": "ascending_west", "270": "ascending_north", x: "ascending_west", z: "ascending_east" }],
    ["a stair in a corner", { shape: "outer_left" }, { "90": "outer_left", "180": "outer_left", "270": "outer_left", x: "outer_right", z: "outer_right" }],
    ["a door", { hinge: "left" }, { "90": "left", "180": "left", "270": "left", x: "right", z: "right" }],
    ["half a chest", { type: "right" }, { "90": "right", "180": "right", "270": "right", x: "left", z: "left" }],
    ["a slab", { type: "top" }, { "90": "top", "180": "top", "270": "top", x: "top", z: "top" }],
    ["a log", { axis: "x" }, { "90": "z", "180": "x", "270": "z", x: "x", z: "x" }]
  ];
  for (const [what, props, want] of states) {
    const key = Object.keys(props)[0]!;
    const got = Object.fromEntries([[90, false, false], [180, false, false], [270, false, false], [0, true, false], [0, false, true]].map(([rot, mx, mz]) => [rot ? String(rot) : mx ? "x" : "z", String(transformProperties(props, rot as RotateY, mx as boolean, mz as boolean)![key])]));
    const both = transformProperties(props, 0, true, true)![key];
    assert(`${what} is turned and mirrored like in the game`, JSON.stringify(got) === JSON.stringify(Object.fromEntries(Object.entries(got).map(([k]) => [k, want[k as "x"]]))) && both === want["180"], `${JSON.stringify(got)}, both mirrors ${both}`);
  }
  const vine = transformProperties({ north: "true", east: "false", south: "false", west: "true", up: "false" }, 90, true, false)!;
  assert("a vine goes round with its wall", ["north", "east", "south", "west", "up"].map((k) => vine[k]).join() === "false,true,true,false,false", JSON.stringify(vine));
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

  oldDoors();
  oldShapes();
  await oldServers();
  await schematicFiles();
  towers();
  doors();
  moves();
  rows();
  hinges();
  sight();
  chests();
  await pauses();
  await placing();
  await wholeBuilds();
  await stock();
  await temporaryBlocks();
  await corners();
  await roofs();
  await pools();
  await notAllowed();
  await shown();
  await meals();
  await pausedQueue();
  await interrupted();

  console.log(failures ? `\nFAILED ${failures}` : "\nbuild rules passed");
  process.exit(failures ? 1 : 0);
}

void main();
