/**
 * Pure movement and MLG decisions. No Minecraft server.
 * These numbers are the current fall, parkour, door, and look rules.
 */
import { installWaterMovementAssist, liftToSurface, slowDiggingAfloat, swimAtSurface } from "../server/src/modules/movement/water";
import { holdAgainstCurrent } from "../server/src/modules/movement/current";
import { underRoof, wayToAir } from "../server/src/modules/survival/air";
import { awaitsDoor, installDoorMovementAssist, noteAsked, isWoodenOpenableBlock, patchMovementsForDoors } from "../server/src/modules/movement/doors";
import { EventEmitter } from "node:events";
import { installOwnAir } from "../server/src/core/libraryFixes";
import { climbOpenHatches } from "../server/src/core/oldDoors";
import { PlayerTrail } from "../server/src/modules/movement/trail";
import { entityLookPoint } from "../server/src/modules/movement/look";
import { limitReturnPos, sparePainfulDrops, stopMovement } from "../server/src/modules/movement";
import { inLegs, LegGoal, towardsUnseen } from "../server/src/modules/movement/far";
import { installLocator, lookedFor, whereabouts } from "../server/src/modules/movement/locator";
import { aimAtMiddles, aimInVines, installStepGuard, keepGoal, leaveOutFailed, pruneThroughFloor, putBackRoom, putBackSteps, vinesOnWall } from "../server/src/modules/movement/steps";
import { installHatchAssist, passedCells } from "../server/src/modules/movement/hatches";
import { aimOntoLadders, installLadderAssist, mustCling, offTheEdge, plateToMount, slidesDown } from "../server/src/modules/movement/ladders";
import { SurvivalService } from "../server/src/modules/survival";
import { goals } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import {
  addWaterExits,
  dropPath,
  lockParkour,
  unlockParkour,
  whenGrounded,
  findGapLanding,
  GoalFollowAtHeight,
  isLongSprintGap,
  parkourFromMovement,
  preferFirmFooting,
  pruneVineHops,
  pruneJumpsIntoWater,
  pruneObservedJumps,
  pushObservedJump,
  type ObservedJump
} from "../server/src/modules/movement/parkour";
import { takeHand } from "../server/src/core/hand";
import { fallDamageHp } from "../server/src/modules/survival/fallGuard";
import { foodScore, isFood, isRawMeat } from "../server/src/modules/survival/foods";
import type { MovementConfig } from "../server/src/types";

let failures = 0;
const ok = (name: string) => console.log(`  ok ${name}`);
const fail = (name: string, detail?: string) => {
  failures++;
  console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`);
};
const assert = (name: string, cond: boolean, detail?: string) => (cond ? ok(name) : fail(name, detail));

/**
 * A bot in front of a door, or in it, with its route. Returns how often the door assist clicks a door in one step.
 * The door is in 0,0 and faces south: shut it blocks north-south. Walls west and east of it unless `open` ground.
 * With `digs` set the bot still stands there a second later, digging or not: is it pushed on? `ends` = the walk is
 * over before the head has turned to the door.
 */
async function doorClicks(at: [number, number], route: Array<[number, number]>, o: { doors?: Record<string, boolean>; ground?: boolean; gate?: boolean; digs?: boolean; ends?: boolean } = {}): Promise<{ clicks: number; isOpen: boolean; pushed: boolean }> {
  const doors = new Map(Object.entries(o.doors ?? { "0,0": false }));
  let clicks = 0;
  let pushed = false;
  const blockAt = (p: Vec3) => {
    const { x, y, z } = p.floored();
    const key = `${x},${z}`;
    const position = new Vec3(x, y, z);
    const name = y < 64 ? "stone" : y > 65 ? "air" : doors.has(key) && (!o.gate || y === 64) ? (o.gate ? "oak_fence_gate" : "oak_door") : z === 0 && !o.ground && !doors.has(key) ? "stone" : "air";
    const props = { facing: "south", hinge: x ? "right" : "left", half: y === 64 ? "lower" : "upper", open: doors.get(key) };
    return { name, position, boundingBox: name === "air" ? "empty" : "block", getProperties: () => props };
  };
  const goal = route[route.length - 1]!;
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(at[0] + 0.5, 64, at[1] + 0.5), yaw: 0, onGround: true },
    pathfinder: { goal: { x: goal[0] + 0.5, y: 64, z: goal[1] + 0.5 } as object | null },
    blockAt,
    targetDigBlock: o.digs ? {} : null,
    setControlState: (key: string, on: boolean) => {
      if (key === "forward" && on) pushed = true;
    },
    look: async () => {},
    lookAt: (_at: Vec3, force: boolean) => new Promise<void>((done) => (force ? done() : setTimeout(done, 3))),
    activateBlock: async (b: { position: Vec3 }) => {
      clicks++;
      const key = `${b.position.x},${b.position.z}`;
      doors.set(key, !doors.get(key));
    }
  });
  installDoorMovementAssist(bot as never);
  bot.emit("path_update", { path: route.map(([x, z]) => ({ x: x + 0.5, y: 64, z: z + 0.5 })) });
  bot.emit("physicsTick");
  if (o.digs !== undefined) {
    const { now } = Date;
    Date.now = () => now() + 1000;
    bot.emit("physicsTick");
    Date.now = now;
  }
  if (o.ends) bot.pathfinder.goal = null;
  await new Promise((done) => setTimeout(done, 9));
  return { clicks, isOpen: doors.get("0,0")!, pushed };
}

async function doors() {
  const once = async (at: [number, number], route: Array<[number, number]>, o?: Parameters<typeof doorClicks>[2]) => {
    const r = await doorClicks(at, route, o);
    return r.clicks === 1 && r.isOpen;
  };
  const never = async (at: [number, number], route: Array<[number, number]>, o?: Parameters<typeof doorClicks>[2]) => (await doorClicks(at, route, o)).clicks === 0;
  const open = { doors: { "0,0": true } };

  assert("a shut door on a straight way is opened, from inside and outside", (await once([0, 1], [[0, 0], [0, -1], [0, -2]])) && (await once([0, -1], [[0, 0], [0, 1], [0, 2]])));
  assert("an open one is left alone", (await never([0, 1], [[0, 0], [0, -1], [0, -2]], open)) && (await never([0, -1], [[0, 0], [0, 1], [0, 2]], open)));
  for (const [side, x] of [["left", -1], ["right", 1]] as const) {
    assert(`the way turns ${side} right behind the door: it is opened, from inside and outside`, (await once([0, 1], [[0, 0], [x, -1], [x, -2]])) && (await once([0, -1], [[0, 0], [x, 1], [x, 2]])));
    assert(`and from within the door`, (await once([0, 0], [[x, -1], [x, -2]])) && (await once([0, 0], [[x, 1], [x, 2]])));
    assert(`an open one stays open there`, (await never([0, 1], [[0, 0], [x, -1], [x, -2]], open)) && (await never([0, 0], [[x, -1], [x, -2]], open)));
  }
  assert("a door without walls is walked around", (await never([0, 0], [[1, -1], [1, -2]], { ground: true })) && (await never([0, 0], [[-1, -1], [-1, -2]], { ground: true })));
  assert("a shut door the way jumps into over a gap is opened from the edge", (await once([0, 2], [[0, 0], [0, -1]])) && (await once([0, -3], [[0, 0], [0, 1]])));
  assert("not when it stands open, and not before its turn", (await never([0, 2], [[0, 0], [0, -1]], open)) && (await never([0, 2], [[0, 1], [0, 0], [0, -1]])));
  const pair = (left: boolean, right: boolean) => ({ doors: { "0,0": left, "1,0": right } });
  assert("of a shut double door one half is opened when the way crosses to the other", (await once([0, 1], [[0, 0], [1, -1], [1, -2]], pair(false, false))) && (await once([0, 0], [[1, -1], [1, -2]], pair(false, false))));
  assert("not when the other half stands open", (await never([0, 0], [[1, -1], [1, -2]], pair(false, true))));
  assert("a gate is opened on a straight way and on one that turns", (await once([0, 1], [[0, 0], [0, -1]], { gate: true })) && (await once([0, 1], [[0, 0], [1, -1]], { gate: true })));
  assert("an open gate is left alone", (await never([0, 1], [[0, 0], [1, -1]], { gate: true, ...open })));
  const pushed = async (digs: boolean) => (await doorClicks([0, 1], [[0, 0], [0, -1]], { digs, ...open })).pushed;
  assert("a bot that got stuck in front of a door is pushed on, one that stands there and digs is not", (await pushed(false)) && !(await pushed(true)));
  assert("a door is not clicked any more when the walk ends before the head has turned to it", !(await doorClicks([0, -1], [[0, 0], [0, 1], [0, 2]], { ends: true })).clicks && (await doorClicks([0, -1], [[0, 0], [0, 1], [0, 2]])).clicks === 1);
}

/** Hatches over a shaft, and ladders whose plate is in the way or whose top lies a block below the way out. */
async function shafts() {
  const Block = require("prismarine-block")("1.21.11");
  const cells = (blocks: Record<string, [string, object]>) => (x: number, y: number, z: number) => {
    const [name, props] = blocks[`${x},${y},${z}`] ?? ["air", {}];
    return Object.assign(name === "air" ? Block.fromStateId(0, 1) : Block.fromProperties(name, props, 1), { position: new Vec3(x, y, z) });
  };
  const list = (way: number[][]) => passedCells(way as never).map(([, y]) => y).join();
  assert("a way straight down passes the floor it begins on, a way up the cell over the head", list([[0, 65, 0], [0, 62, 0]]) === "62,63,64,65" && list([[0, 62, 0], [0, 63, 0]]) === "63,64");
  assert("a way to the side passes no hatch", list([[0, 65, 0], [1, 65, 0], [2, 66, 0]]) === "");

  const hatch = async (name: string, open: boolean, y: number, way: string[], feet = 65) => {
    const at = cells({ [`0,${y},0`]: [name, { facing: "east", half: "top", open, powered: false, waterlogged: false }] });
    let clicks = 0;
    const bot = Object.assign(new EventEmitter(), {
      entity: { position: new Vec3(0.5, feet, 0.5), yaw: 0, pitch: 0, onGround: true },
      pathfinder: { goal: {} },
      blockAt: (p: Vec3) => at(p.x, p.y, p.z),
      look: async () => {},
      lookAt: async () => {},
      activateBlock: async () => void clicks++
    });
    installHatchAssist(bot as never);
    const path = way.map((hash) => ({ hash }));
    bot.emit("path_update", { path, whole: path, start: `0,${feet},0` });
    for (let i = 0; i < 5; i++) bot.emit("physicsTick");
    await new Promise((done) => setTimeout(done, 5));
    return clicks;
  };
  assert("a shut hatch under the feet is opened once when the way leads down there", (await hatch("oak_trapdoor", false, 64, ["0,60,0"])) === 1);
  assert("and one over the head on the way up", (await hatch("oak_trapdoor", false, 67, ["0,66,0", "0,67,0"])) === 1);
  assert("an open one is left alone, one of iron, and one the way does not pass", (await hatch("oak_trapdoor", true, 64, ["0,60,0"])) + (await hatch("iron_trapdoor", false, 64, ["0,60,0"])) + (await hatch("oak_trapdoor", false, 64, ["1,65,0"])) === 0);
  assert("nor is one opened that lies further down", (await hatch("oak_trapdoor", false, 61, ["0,60,0"])) === 0);

  const rung: [string, object] = ["ladder", { facing: "east", waterlogged: false }];
  const at = cells({ "0,64,0": rung, "0,65,0": rung, "0,66,0": rung, "1,67,0": ["stone", {}] });
  const step = (x: number, y: number, z: number) => ({ x: x + 0.296875, y: y + 1, z: z + 0.5, hash: `${x},${y},${z}`, toBreak: [], toPlace: [] });
  const on = [step(0, 64, 0), step(0, 65, 0)];
  aimOntoLadders(on, on.slice(), "0,64,1", at as never);
  assert("the way onto a ladder leads through the middle of its cell, not over the plate", on[0]!.x === 0.5 && on[0]!.y === 64 && on[1]!.x < 0.3 && on[1]!.y === 66);
  const cut = [step(0, 65, 0)];
  aimOntoLadders(cut, [step(0, 64, 0), cut[0]!], "0,64,1", at as never);
  assert("a bot that climbs already is not turned round", cut[0]!.x < 0.3);
  const shut = cells({ "0,64,0": rung, "0,65,0": rung, "0,66,0": ["oak_trapdoor", { facing: "west", half: "top", open: false, powered: false, waterlogged: false }] });
  const through = [step(0, 65, 0), step(0, 66, 0), step(1, 67, 0)];
  aimOntoLadders(through, through.slice(), "0,64,0", shut as never);
  assert("on the way up through a shut hatch the bot does not aim at its top", through[1]!.y === 66 && through[1]!.x === 0.5 && through[0]!.y === 66);
  const old = require("prismarine-block")("1.12.2");
  const hatchOver = (data: number) => {
    const world = { getBlock: (p: Vec3) => Object.assign(new old(p.y === 60 ? 96 : 65, 1, p.y === 60 ? data : 5), { position: p }) };
    let seen = 0;
    const physics = { simulatePlayer: (_: unknown, w: typeof world) => void (seen = w.getBlock(new Vec3(0, 60, 0)).type) };
    climbOpenHatches(physics as never, 65);
    physics.simulatePlayer({}, world);
    return seen;
  };
  assert("on 1.12 an open hatch over a ladder is climbed when it faces the same way", hatchOver(7) === 65 && hatchOver(3) === 96 && hatchOver(6) === 96);
  const below = step(0, 64, 0);
  const open = (isOpen: boolean) => cells({ "0,65,0": rung, "0,66,0": ["oak_trapdoor", { facing: "west", half: "top", open: isOpen, powered: false, waterlogged: false }] }) as never;
  const edge = offTheEdge(open(true), new Vec3(0.3, 67, 0.5), true, below);
  assert("off the edge of the hatch that opened under it the bot steps to the middle", edge !== null && edge[0] > 0.19 && edge[1] === 0 && !offTheEdge(open(false), new Vec3(0.3, 67, 0.5), true, below) && !offTheEdge(open(true), new Vec3(0.3, 67, 0.5), true, step(1, 67, 0)));
  const dig = { ...below, toBreak: [{}] } as never;
  assert("digging from a ladder the bot holds on to it", mustCling(open(true), new Vec3(0.5, 65.9, 0.5), false, dig) && !mustCling(open(true), new Vec3(0.5, 65.9, 0.5), false, below) && !mustCling(open(true), new Vec3(1.5, 65.9, 0.5), false, dig));
  assert("and there it lets itself fall", offTheEdge(open(true), new Vec3(0.5125, 67, 0.5), true, below)?.join() === "0,0" && offTheEdge(open(true), new Vec3(0.46, 67, 0.5), true, below)?.[0]! > 0.03);
  let state = 5;
  const slow = { blockAt: () => ({ stateId: state }) } as never;
  noteAsked(slow, { x: 1, y: 2, z: 3 }, 1000);
  const waits = [awaitsDoor(slow, 1400).join(), awaitsDoor(slow, 2600).join()];
  noteAsked(slow, { x: 1, y: 2, z: 3 }, 3000);
  state = 6;
  assert("a hatch is not clicked again before the server has answered", waits[0] === "1,2,3" && waits[1] === "" && awaitsDoor(slow, 3100).length === 0);
  assert("straight down a ladder no key is held", slidesDown(shut as never, new Vec3(0.49, 65.6, 0.5), false, below) && !slidesDown(shut as never, new Vec3(0.49, 65.6, 0.5), true, below));
  assert("up a ladder, off it, and from its rim the walker goes on", !slidesDown(shut as never, new Vec3(0.49, 64.2, 0.5), false, step(0, 65, 0)) && !slidesDown(shut as never, new Vec3(0.49, 65.2, 0.5), false, step(1, 64, 0)) && !slidesDown(shut as never, new Vec3(0.9, 65.2, 0.5), false, below));
  const client = new EventEmitter();
  const diver = { entity: { id: 7 }, _client: client, oxygenLevel: undefined as number | undefined };
  client.on("entity_metadata", (p: { air: number }) => (diver.oxygenLevel = p.air));
  installOwnAir(diver);
  const heard = [[9, 3], [7, 12], [9, 0]].map(([entityId, air]) => (client.emit("entity_metadata", { entityId, air }), diver.oxygenLevel));
  client.emit("respawn");
  assert("the air of others is not the bot's own, and a new body has all of it", heard.join() === ",12,12" && diver.oxygenLevel === 20);
  const drops = (liquid: boolean, health = 20) => {
    const m = { getNeighbors: () => [61, 57, 53].map((y) => Object.assign(new Vec3(1, y, 0), { cost: 1 })), getBlock: () => ({ liquid }) };
    sparePainfulDrops(m, () => health);
    return m.getNeighbors(new Vec3(0, 60, 0) as never).map((s) => s.cost).join();
  };
  assert("a fall that hurts costs a detour, one of three blocks or into water does not", drops(false) === "1,1,17" && drops(true) === "1,1,1" && drops(false, 10) === "1,1,33", drops(false));
  const up = step(1, 68, 0);
  const press = (y: number, ground: boolean, to = up) => plateToMount(at as never, new Vec3(0.4875, y, 0.5), ground, to)?.join();
  assert("off the top of a ladder a block higher the bot climbs onto the plate first", press(66.3, false) === "-1,0" && press(67.05, false) === "-1,0");
  assert("and hops from there", press(67, true) === undefined);
  assert("a way out as high as the top needs none of that", press(66.3, false, step(1, 67, 0)) === undefined);
  const keys: Record<string, boolean> = {};
  const climber = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0.4875, 66.3, 0.5), onGround: false },
    pathfinder: { goal: {} },
    blockAt: (p: Vec3) => at(p.x, p.y, p.z),
    look: async () => {},
    setControlState: (key: string, set: boolean) => (keys[key] = set)
  });
  installLadderAssist(climber as never);
  climber.emit("path_update", { path: [up], whole: [step(0, 67, 0), up], start: "0,64,0" });
  climber.emit("physicsTick");
  assert("it holds on there instead of letting go of all keys", keys.forward === true && keys.jump === false);

  const floor = (own: object) => {
    const steps = [{ x: 0, y: 60, z: 0 }, { x: 1, y: 64, z: 0 }];
    pruneThroughFloor({ getBlock: () => own }, { x: 0, y: 64, z: 0 }, steps);
    return steps.length;
  };
  assert("no way leads down through the slab the bot stands on", floor({ physical: true }) === 1);
  assert("through a hatch, down a ladder or through the air one does", floor({ physical: true, openable: true }) + floor({ physical: true, climbable: true }) + floor({ physical: false }) === 6);

  const AStar = require("mineflayer-pathfinder/lib/astar");
  installStepGuard({ bot: Object.assign(new EventEmitter(), { blockAt: () => null }), getLogger: () => ({ debug: () => {} }) } as never);
  const first = { data: { hash: "0,64,0" }, parent: null, g: 0 };
  const node = { data: { x: 0, y: 65, z: 0, hash: "0,65,0", toBreak: [], toPlace: [] }, parent: first, g: 1 };
  const search = new AStar({ hash: "0,64,0" }, {}, { heuristic: () => 0 }, 1000);
  search.makeResult("partial", node).path[0].y++;
  assert("a long search hands out its steps where they are, however often the walker moves them", search.makeResult("partial", node).path[0].y === 65);
}

/** Real doors in all eight positions: the way leads past the leaf, and a bot that got stuck in an open one is pushed past it. */
function leaves() {
  const Block = require("prismarine-block")("1.21.11");
  const into: string[] = [];
  const tight: string[] = [];
  for (const facing of ["north", "south", "west", "east"]) {
    for (const hinge of ["left", "right"]) {
      const door = (half: string, open = true) => Block.fromProperties("oak_door", { facing, hinge, half, open, powered: false }, 1);
      const blockAt = (p: Vec3) => {
        const { x, y, z } = p.floored();
        const block = x || z || y < 64 || y > 65 ? Block.fromStateId(y < 64 ? 1 : 0, 1) : door(y === 64 ? "lower" : "upper");
        return Object.assign(block, { position: new Vec3(x, y, z) });
      };
      const [gx, gz] = facing === "north" || facing === "south" ? [0, 3] : [3, 0];
      const position = new Vec3(0.5, 64, 0.5);
      let push = new Vec3(0, 0, 0);
      const bot = Object.assign(new EventEmitter(), {
        entity: { position, yaw: 0, onGround: true },
        pathfinder: { goal: { x: gx, y: 64, z: gz } },
        blockAt,
        setControlState: () => {},
        lookAt: (at: Vec3) => (push = at.minus(position)),
        activateBlock: async () => {}
      });
      installDoorMovementAssist(bot as never);
      const way = [{ x: 0.5, y: 64, z: 0.5 }];
      bot.emit("path_update", { path: way });
      const { x, z } = way[0]!;
      for (const open of [true, false]) {
        const [x1, , z1, x2, , z2] = door("lower", open).shapes[0] as number[];
        const gap = Math.max(x - 0.3 - x2!, x1! - x - 0.3, z - 0.3 - z2!, z1! - z - 0.3);
        const wall = Math.min(x - 0.3, z - 0.3, 0.7 - x, 0.7 - z);
        if (gap < 0.05 || wall < 0.05) tight.push(`${facing} ${hinge} ${open ? "open" : "shut"} ${gap.toFixed(3)}`);
      }
      bot.emit("path_update", { path: [] });
      bot.emit("physicsTick");
      const { now } = Date;
      Date.now = () => now() + 1000;
      bot.emit("physicsTick");
      Date.now = now;
      const [x1, , z1, x2, , z2] = door("lower").shapes[0] as number[];
      const leaf = [(x1! + x2!) / 2 - 0.5, (z1! + z2!) / 2 - 0.5];
      if (push.x * leaf[0]! + push.z * leaf[1]! >= 0) into.push(`${facing} ${hinge}`);
    }
  }
  assert("through a doorway the way keeps away from the leaf and from the walls", !tight.length, tight.join(", "));
  assert("a bot that got stuck in an open door is pushed away from the leaf, not into it", !into.length, into.join(", "));
}

const move = (patch: Partial<MovementConfig> = {}): MovementConfig =>
  ({
    allowParkour: true,
    parkourMaxGap: 3,
    ladderParkour: true,
    parkourSprint: true,
    ...patch
  }) as MovementConfig;

/** A bot standing in a world of solid blocks given as "x,y,z" keys. */
function fakeBot(solid: string[], at: [number, number, number]) {
  const set = new Set(solid);
  return {
    health: 20,
    entity: { position: new Vec3(at[0], at[1], at[2]) },
    blockAt: (p: { x: number; y: number; z: number }) => {
      const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
      return set.has(k) ? { name: "stone", boundingBox: "block" } : { name: "air", boundingBox: "empty" };
    }
  } as unknown as Parameters<typeof findGapLanding>[0];
}
const row = (x0: number, x1: number, y: number, z: number) => {
  const out: string[] = [];
  for (let x = x0; x <= x1; x++) out.push(`${x},${y},${z}`);
  return out;
};

async function main() {
  {
    const at = (cells: Record<string, object>) => ({
      getBlock: (n: { x: number; y: number; z: number }, dx: number, dy: number, dz: number) =>
        cells[`${n.x + dx},${n.y + dy},${n.z + dz}`] ?? { physical: false, climbable: false, name: "air" }
    });
    const node = { x: 0, y: 5, z: 0 };
    const jump = () => ({ x: 0, y: 5, z: 2, parkour: true, cost: 1 });
    const hung = [jump(), { x: 1, y: 5, z: 0, cost: 1 }];
    preferFirmFooting(at({ "0,4,0": { climbable: true, physical: true } }) as never, node as never, hung);
    assert("a jump from a ladder top costs more than stepping off first", hung.length === 2 && hung[0]!.cost > 3 && hung[1]!.cost === 1);
    const stood = [jump()];
    preferFirmFooting(at({ "0,4,0": { physical: true } }) as never, node as never, stood);
    assert("a jump from a block costs the same as before", stood[0]!.cost === 1);
    const door = at({ "1,5,1": { physical: true, name: "iron_door" }, "1,5,0": { physical: true, name: "iron_door" } });
    const hops = [{ x: 1, y: 6, z: 1, cost: 2 }, { x: 1, y: 6, z: 0, cost: 2 }];
    preferFirmFooting(door as never, node as never, hops);
    assert("no diagonal hop onto the edge of a door", hops.length === 1 && hops[0]!.z === 0);
  }
  {
    let now = 0;
    const bot = new Vec3(20.5, 70, 3.5);
    const spot = new Vec3(5, 70, 5);
    limitReturnPos(spot as never, () => bot, () => now);
    const middle = () => (kept as Vec3).clone().offset(0.5, 0, 0.5);
    const kept = spot.clone();
    assert("after bridging the bot first steps back to its block", middle().equals(new Vec3(5.5, 70, 5.5)));
    now = 2_000;
    assert("a way back that takes too long is given up", middle().distanceTo(bot) === 0);
  }
  console.log("— movement unit —\n");


  // gap landings (issue #34)
  {
    const pad = row(0, 4, 99, 0);
    const down2 = fakeBot([...pad, ...row(8, 11, 97, 0)], [4.5, 100, 0.5]);
    const l = findGapLanding(down2, { x: 10.5, y: 98, z: 0.5 }, 4);
    assert("3-gap down 2 lands on the first cell past the gap, not a farther one", l?.x === 8 && l?.gap === 3, JSON.stringify(l));
    const diag = fakeBot([...pad, ...row(7, 10, 99, 1)], [4.5, 100, 0.5]);
    const d = findGapLanding(diag, { x: 9.5, y: 100, z: 1.5 }, 4);
    assert("a pad one block to the side is found (diagonal jump)", d !== null && d.z === 1 && d.x >= 7, JSON.stringify(d));
    const hop = fakeBot([...pad, ...row(6, 9, 96, 0)], [4.5, 100, 0.5]);
    const h = findGapLanding(hop, { x: 8.5, y: 97, z: 0.5 }, 4);
    assert("a 1-block gap with a 3-block drop is a hop onto the first cell", h?.x === 6 && h?.y === 97 && h?.gap === 1, JSON.stringify(h));
    const walk = fakeBot([...pad, ...row(6, 9, 99, 0)], [4.5, 100, 0.5]);
    assert("a 1-block gap at the same height is left to walking", findGapLanding(walk, { x: 8.5, y: 100, z: 0.5 }, 4) === null);
    const far = fakeBot([...pad, ...row(10, 13, 99, 0)], [4.5, 100, 0.5]);
    assert("a 5-gap is not offered with max gap 4", findGapLanding(far, { x: 12.5, y: 100, z: 0.5 }, 4) === null);
    const corner = fakeBot([...pad, ...row(9, 12, 99, 4)], [4.5, 100, 0.5]);
    assert(
      "a same-level corner jump longer than 4 is never offered, even to the jump-to-player check (max 10)",
      findGapLanding(corner, { x: 10.5, y: 100, z: 4.5 }, 10) === null
    );
  }

  assert("fall of 3 blocks is safe", fallDamageHp(3) === 0);
  assert("fall of 4 blocks is 1 HP", fallDamageHp(4) === 1);
  assert("fall of 10 blocks is 7 HP", fallDamageHp(10) === 7);
  assert("water landing cancels fall damage", fallDamageHp(20, 0, 0, -1, 0) === 0);
  assert("a half-absorbed landing keeps half the damage", fallDamageHp(10, 0, 0, -1, 0.5) === 3);
  assert("feather falling IV cuts a 10-block fall", fallDamageHp(10, 4) === 3);
  assert("feather falling and protection stack under the armor cap", fallDamageHp(10, 4, 4) === 2);
  assert("armor reduction never exceeds 80 percent", fallDamageHp(10, 4, 20) === 1);
  assert("resistance V cancels fall damage", fallDamageHp(10, 0, 0, 4) === 0);

  assert("a 4-block gap is a sprint jump", isLongSprintGap({ y: 64, gap: 4 }, 64));
  assert("a 3-block gap with a 2-block drop is a sprint jump", isLongSprintGap({ y: 62, gap: 3 }, 64));
  assert("a 2-block gap with a 4-block drop is a sprint jump", isLongSprintGap({ y: 60, gap: 2 }, 64));
  assert("a 2-block same-level gap stays on pathfinder", !isLongSprintGap({ y: 64, gap: 2 }, 64));
  assert("a short drop of one block is not a sprint jump", !isLongSprintGap({ y: 63, gap: 3 }, 64));

  const defaults = parkourFromMovement(move());
  assert("parkour defaults to a 3-block gap", defaults.enabled && defaults.maxGap === 3 && defaults.sprintJumps && defaults.ladderParkour);
  assert("parkour gap is clamped to 2..4", parkourFromMovement(move({ parkourMaxGap: 9 })).maxGap === 4 && parkourFromMovement(move({ parkourMaxGap: 1 })).maxGap === 2);
  assert("parkour can be turned off", parkourFromMovement(move({ allowParkour: false })).enabled === false);

  const jumps: ObservedJump[] = [];
  pushObservedJump(jumps, { x: 0, y: 64, z: 0 }, { x: 1, y: 64, z: 0 });
  assert("a step shorter than 1.7 blocks is not a remembered jump", jumps.length === 0);
  pushObservedJump(jumps, { x: 0, y: 64, z: 0 }, { x: 4, y: 64, z: 0 });
  assert("a 4-block jump is remembered", jumps.length === 1);
  for (let i = 0; i < 12; i++) pushObservedJump(jumps, { x: i, y: 64, z: 0 }, { x: i + 4, y: 64, z: 0 });
  assert("only the last 8 jumps are kept", jumps.length === 8);
  jumps[0]!.at = Date.now() - 60_000;
  const kept = jumps.length - 1;
  pruneObservedJumps(jumps, 45_000);
  assert("only jumps older than 45 seconds are forgotten", jumps.length === kept);

  await doors();
  leaves();
  await shafts();
  assert("wooden doors can be opened", isWoodenOpenableBlock({ name: "oak_door" }));
  assert("fence gates can be opened", isWoodenOpenableBlock({ name: "oak_fence_gate" }));
  assert("also the oak one of servers before 1.13", isWoodenOpenableBlock({ name: "fence_gate" }) && !isWoodenOpenableBlock({ name: "fence" }));
  assert("wooden trapdoors can be opened", isWoodenOpenableBlock({ name: "oak_trapdoor" }));
  assert("iron doors are not opened by hand", !isWoodenOpenableBlock({ name: "iron_door" }));
  {
    // closed iron door: stays a wall for A* (the bot pushed into one forever); open wooden door: walkable
    const cell = (name: string, open: boolean) => ({ name, safe: false, physical: true, height: 65, getProperties: () => ({ open }) });
    let next = cell("iron_door", false);
    const mv = { getBlock: () => next };
    patchMovementsForDoors({} as never, mv);
    const iron = mv.getBlock() as { safe: boolean; physical: boolean };
    assert("a closed iron door is not walkable", !iron.safe && iron.physical);
    next = cell("iron_door", true);
    assert("an open iron door is walkable", (mv.getBlock() as { safe: boolean }).safe);
    next = cell("oak_door", false);
    assert("a closed wooden door is walkable (opened on the way)", (mv.getBlock() as { safe: boolean }).safe);
    next = cell("fence_gate", false);
    assert("and so is an old oak gate, it is not dug out", (mv.getBlock() as { safe: boolean }).safe);
    // with a button beside it the door assist presses it on the way: walkable again
    const withButton = { blockAt: (v: Vec3) => (v.x === 11 && v.y === 65 && v.z === 4 ? { name: "stone_button" } : { name: "stone" }) };
    const mv2 = { getBlock: () => ({ ...cell("iron_door", false), position: new Vec3(10, 64, 5) }) };
    patchMovementsForDoors(withButton as never, mv2);
    assert("a closed iron door with a button beside it is walkable", (mv2.getBlock() as { safe: boolean }).safe);
  }
  {
    // a leader that moves while the follower is mid-jump: no re-plan until it stands again
    const leader = { position: new Vec3(0.5, 64, 0.5) };
    let grounded = false;
    const g = new GoalFollowAtHeight(leader as never, 2, () => grounded);
    leader.position = new Vec3(8.5, 64, 0.5);
    assert("follow goal holds still while the bot is in the air", !g.hasChanged());
    grounded = true;
    assert("follow goal re-plans once the bot stands", g.hasChanged());
    assert("and only once for the same move", !g.hasChanged());
  }
  {
    // a long way in legs
    let known = 200;
    const bot = { entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt: (p: Vec3) => (Math.hypot(p.x - bot.entity.position.x, p.z) < known ? {} : null) };
    const at = (x: number, y = 64) => new Vec3(x, y, 0) as never;
    const close = new goals.GoalNear(50, 64, 0, 2);
    assert("a goal 50 blocks away is searched for as a whole", inLegs(bot as never, close) === close);
    let stands = true;
    let begun = 0;
    const way = inLegs(bot as never, new goals.GoalNear(300, 64, 0, 2), () => stands) as LegGoal;
    way.onLeg = () => begun++;
    assert("one 300 blocks away in legs of 48", way instanceof LegGoal && !way.last && way.isEnd(at(48)) && !way.isEnd(at(47)) && way.heuristic(at(0)) === 48);
    assert("nothing changes on the first blocks of a leg", (bot.entity.position.x = 30.5) > 0 && !way.hasChanged());
    bot.entity.position.x = 40.5;
    stands = false;
    assert("nor in the middle of a jump", !way.hasChanged());
    stands = true;
    assert("the next leg begins before the end of this one", way.hasChanged() && begun === 1 && !way.isEnd(at(48)) && way.isEnd(at(88)));
    known = 30;
    bot.entity.position.x = 80.5;
    assert("a leg ends where the known world does", way.hasChanged() && !way.isEnd(at(99)) && way.isEnd(at(100)));
    known = 200;
    bot.entity.position.x = 240.5;
    assert("the last one at the goal", way.hasChanged() && way.last && !way.isEnd(at(290)) && way.isEnd(at(299)) && !way.hasChanged());

    // a player who is followed from far away, and walks
    const leader = { position: new Vec3(200.5, 64, 0.5) };
    bot.entity.position.x = 0.5;
    const after = new LegGoal(new GoalFollowAtHeight(leader as never, 2), bot as never);
    leader.position.x = 210.5;
    assert("a few steps of a far player change nothing", !after.hasChanged());
    leader.position.x = 240.5;
    assert("many do", after.hasChanged() && after.isEnd(at(48)) && after.entity === leader);
  }
  {
    // where players out of sight are
    const join = (username: string, server: string, world = "minecraft:overworld") => {
      const bot = Object.assign(new EventEmitter(), {
        _client: new EventEmitter(),
        username,
        entity: { position: new Vec3(0, 64, 0) },
        players: { Ann: { uuid: "a" }, Bob: { uuid: "b" }, Scout: { uuid: "s" } } as Record<string, { uuid: string; entity?: unknown }>
      });
      installLocator(bot as never, () => server);
      bot._client.emit("login", { worldState: { name: world, hashedSeed: 7n } });
      return bot;
    };
    const bot = join("Me", "home");
    const find = (player: string) => whereabouts(bot as never, player);
    const tell = (operation: string, uuid: string, type: string, data?: unknown) => bot._client.emit("tracked_waypoint", { operation, waypoint: { uuid, type, data } });
    assert("nobody is reported at first", find("Ann") === null && towardsUnseen(bot as never, "Ann") === null);
    tell("track", "a", "chunk", { chunkX: -13, chunkZ: 2 });
    assert("a player 200 blocks away is reported by chunk", find("Ann")?.x === -200 && find("Ann")?.z === 40);
    const goal = towardsUnseen(bot as never, "Ann")!;
    assert("the bot goes there", goal.x === -200 && goal.z === 40 && goal.isEnd(new Vec3(-195, 80, 44)) && !goal.isEnd(new Vec3(-180, 64, 40)));
    tell("update", "a", "chunk", { chunkX: -15, chunkZ: 2 });
    assert("and after them when they walk on", goal.hasChanged() && goal.x === -232 && !goal.hasChanged());
    tell("track", "b", "azimuth", Math.PI / 2);
    const west = towardsUnseen(bot as never, "Bob")!;
    assert("farther away only the direction is known", Math.abs(west.x + 200) < 0.01 && Math.abs(west.z) < 0.01);
    bot.entity.position = new Vec3(-20, 64, 0);
    assert("the bot keeps going that way", !west.hasChanged());
    bot.entity.position = new Vec3(-120, 64, 0);
    assert("and looks farther ahead in time", west.hasChanged() && Math.abs(west.x + 320) < 0.01);

    const scout = join("Scout", "home");
    const nether = join("Miner", "home", "minecraft:the_nether");
    const away = join("Tourist", "elsewhere");
    for (const other of [nether, away]) other.players.Ann!.entity = { position: new Vec3(1, 64, 1) };
    assert("a bot in another world or on another server knows nothing", find("Ann")?.x === -232);
    scout.players.Ann!.entity = { position: new Vec3(150, 70, 20) };
    assert("another bot of the panel that sees the player knows better", find("Ann")?.x === 150 && find("Ann")?.z === 20);
    scout.entity.position = new Vec3(-90, 64, 300);
    assert("and a bot of the panel knows where it is itself", find("Scout")?.z === 300);
    scout.emit("end");
    assert("one that left says nothing any more", find("Ann")?.x === -232 && find("Scout") === null);

    tell("untrack", "a", "empty");
    const gone = (player: string, x: number) => bot.emit("entityGone", { type: "player", username: player, position: new Vec3(x, 64, 9) });
    gone("Ann", 9);
    assert("a player who hides is looked for where the bot saw them last", find("Ann")?.x === 9);
    lookedFor(bot as never, "Ann");
    assert("but there only once", find("Ann") === null);
    const now = Date.now;
    Date.now = () => now() + 1000;
    gone("Ann", 40);
    assert("until they were seen again", find("Ann")?.x === 40);
    Date.now = () => now() + 6 * 60_000;
    assert("and not after some minutes", find("Ann") === null);
    let clock = now();
    Date.now = () => clock;
    const runner = { type: "player", id: 5, username: "Ann", position: new Vec3(0, 64, 9) };
    for (let i = 0; i < 100; i++) {
      runner.position = runner.position.offset(0.28, 0, 0);
      clock += 50;
      bot.emit("entityMoved", runner);
    }
    bot.emit("entityGone", runner);
    assert("somebody who ran out of sight is looked for further on", Math.abs(find("Ann")!.x - 28) < 0.1 && (clock += 10_000) > 0 && Math.abs(find("Ann")!.x - 84) < 1);
    clock += 60_000;
    assert("but not without end", Math.abs(find("Ann")!.x - 140) < 1.5);
    Date.now = now;
    gone("Ann", 50);
    delete bot.players.Ann;
    assert("nor when they left the server", find("Ann") === null);
  }
  {
    // the steps the walker could not make
    const step = (x: number, y: number, z: number, more: object = {}) => ({ x: x + 0.5, y, z: z + 0.5, hash: `${x},${y},${z}`, toBreak: [], toPlace: [], ...more });
    const up = [step(1, 65, 0), step(0, 66, -1), step(-1, 67, -2)];
    const cut = up.slice(1);
    putBackSteps(cut, up, 64, true);
    assert("in the middle of a jump onto a block that block stays the next step", cut[0] === up[0] && cut.length === 3);
    const there = up.slice(1);
    putBackSteps(there, up, 65, false);
    assert("standing on it the one after it is", there[0] === up[1]);
    const flat = [step(1, 64, 0), step(2, 64, 0)];
    const past = flat.slice(1);
    putBackSteps(past, flat, 64, false);
    assert("a step on the level the bot has passed is not taken again", past.length === 1);
    const pool = [step(1, 70, 0), step(2, 60, 0), step(2, 60, 1), step(2, 61, 2), step(3, 61, 2)];
    const beside = pool.slice(3);
    putBackSteps(beside, pool, 70, false);
    assert("a deep drop goes to the water it was planned for, not to the ground beside it", beside[0] === pool[1] && beside.length === 4);
    const falling = pool.slice(3);
    putBackSteps(falling, pool, 70, true);
    assert("also when the new way comes during the fall", falling[0] === pool[1]);
    const landed = pool.slice(3);
    putBackSteps(landed, pool, 60, false);
    assert("and not again once the bot is down", landed.length === 2);
    const stairs = [step(1, 63, 0), step(2, 62, 0), step(3, 61, 0)];
    const run = stairs.slice(2);
    putBackSteps(run, stairs, 64, true);
    assert("running down a stair the bot does not turn round", run.length === 1);
    {
      // up a wall: back to 0,1, a block onto 0,0 where the bot stands now, and up on it
      const block = { x: 0, y: 63, z: 0, dx: 0, dy: 1, dz: 0 };
      const next = (way: ReturnType<typeof step>[], x: number, y: number, z: number, from = 1) => {
        const left = way.slice(from);
        putBackRoom(left as never, way as never, new Vec3(x, y, z));
        return way.indexOf(left[0]!);
      };
      const way = [step(0, 64, 1), step(0, 65, 0, { toPlace: [block] })];
      assert("the bot first makes room for a block that goes where it stands", next(way, 0.5, 64, 0.6) === 0 && next(way, 0.5, 64, 0.9) === 0);
      assert("where it does not stand in the way it puts it down at once", next(way, 0.5, 64, 1.1) === 1);
      const tower = [step(0, 64, 1), step(0, 65, 0, { toPlace: [{ ...block, jump: true }] })];
      assert("a block under a jumping bot needs no room", next(tower, 0.5, 64, 0.5) === 1);
      const dug = [step(0, 64, 1, { toBreak: [{}] }), way[1]!];
      assert("no way back over a step that has something to dig", next(dug, 0.5, 64, 0.6) === 1);
    }

    const plants = (names: Record<string, string>) => (x: number, y: number, z: number) => ({ name: names[`${x},${y},${z}`] ?? "air", boundingBox: (names[`${x},${y},${z}`] ?? "vine") === "vine" ? "empty" : "block" });
    const wall = plants({ "0,65,0": "vine", "1,65,0": "stone", "0,66,0": "vine", "0,67,0": "vine" });
    assert("vines on a wall are climbed", vinesOnWall(wall, 0, 65, 0));
    assert("vines that hang in the air are not", !vinesOnWall(wall, 0, 66, 0));
    const climb = [step(0, 65, 0), { ...step(0, 66, 0), y: 64 }, { ...step(0, 67, 0), y: 63 }, step(1, 67, 0)];
    aimInVines(climb, wall);
    {
      // two columns of vines on one wall, the left one with a hole, and a ledge beside the right one
      const trunk = plants({ "0,64,0": "vine", "0,65,0": "vine", "0,67,0": "vine", "1,64,0": "vine", "1,65,0": "vine", "1,66,0": "vine", "2,65,0": "stone" });
      const ways = (x: number, y: number, to: number[][]) => {
        const list = to.map(([a, b, c]) => ({ x: a!, y: b!, z: c! }));
        pruneVineHops({ getBlock: (n, dx, dy, dz) => trunk(n.x + dx, n.y + dy, n.z + dz) }, { x, y, z: 0 }, list);
        return list.map((n) => `${n.x},${n.y}`).join(" ");
      };
      assert("vines are climbed up and sideways, not in hops", ways(0, 65, [[0, 66, 0], [1, 65, 0], [1, 66, 0], [1, 67, 0]]) === "0,66 1,65");
      assert("nobody jumps off the top of a vine to the next one", ways(1, 67, [[0, 68, 0], [0, 67, 0]]) === "0,67");
      assert("the way from vines onto a ledge stays", ways(1, 65, [[2, 66, 0]]) === "2,66");
    }
    assert("the way up vines ends as high as the way out", climb[0]!.y === 65 && climb[1]!.y === 67 && climb[2]!.y === 68);
    const down = [{ ...step(0, 67, 0), y: 66 }, step(0, 66, 0)];
    aimInVines(down, wall);
    assert("and the way down at the cell itself", down[0]!.y === 67);

    const afterDig = [{ ...step(3, 64, -2), x: 3, z: -2 }, { ...step(4, 64, -2), x: 4.5, z: -1.7 }];
    aimAtMiddles(afterDig);
    assert("behind a dug block the walker aims at the middle of the cell, and where it already has an aim nothing changes", afterDig[0]!.x === 3.5 && afterDig[0]!.z === -1.5 && afterDig[1]!.x === 4.5 && afterDig[1]!.z === -1.7);

    const pads = [{ x: 0.5, y: 60, z: 0.5 }, { x: 1.5, y: 62, z: 0.5 }];
    liftToSurface(pads, (_x, y) => (y <= 62 ? { name: "water", boundingBox: "empty" } : y === 63 ? { name: "lily_pad", boundingBox: "block" } : { name: "air", boundingBox: "empty" }));
    assert("under a lily pad the way leads over it", pads[0]!.y === 63 && pads[1]!.y === 63);

    let goal: unknown = { entity: undefined };
    let planned = 0;
    const entity = { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true };
    const bot = Object.assign(new EventEmitter(), {
      entity,
      blockAt: () => ({ name: "air", boundingBox: "empty" }),
      pathfinder: {
        get goal() {
          return goal;
        },
        setGoal: (g: unknown) => {
          goal = g;
          planned++;
          bot.emit("goal_updated");
        },
        isMining: () => false,
        isBuilding: () => false
      }
    });
    const said: string[] = [];
    const pressedKeys: Record<string, boolean> = { back: true, sneak: true };
    Object.assign(bot, { getControlState: (k: string) => pressedKeys[k], setControlState: (k: string, v: boolean) => (pressedKeys[k] = v) });
    installStepGuard({ bot, getLogger: () => ({ debug: (_: string, m: string) => said.push(m) }) } as never);
    const plan = (path: ReturnType<typeof step>[], more: object = {}) => bot.emit("path_update", { status: "success", path: path.slice(), whole: path, start: "0,64,0", ...more });
    const ticks = (n: number) => {
      for (let i = 0; i < n; i++) bot.emit("physicsTick");
    };
    const left = () => {
      const steps = [step(1, 64, 0), step(0, 64, 1)];
      leaveOutFailed(bot as never, { hash: "0,64,0" }, steps);
      return steps.length;
    };
    bot.emit("path_reset", "block_updated");
    assert("a new plan in the middle of a bridge lets go of the back key and goes on sneaking", pressedKeys.back === false && pressedKeys.sneak === true);
    const way = [step(1, 64, 0), step(2, 64, 0)];
    plan(way);
    ticks(9);
    assert("a moment of standing is nothing", planned === 0 && left() === 2);
    ticks(6);
    assert("after half a second the step is given up and left out of the next plan", planned === 1 && left() === 1);
    {
      const beside = (name: string, n: number) => {
        const was = planned;
        plan(way, { status: "noPath" });
        plan(way);
        Object.assign(bot, { blockAt: () => ({ name, boundingBox: "block" }) });
        ticks(n);
        Object.assign(bot, { blockAt: () => ({ name: "air", boundingBox: "empty" }) });
        const gaveUp = planned - was;
        planned = was;
        return gaveUp;
      };
      assert("beside a shut door it takes its time, but not for ever", beside("oak_door", 60) === 0 && beside("oak_door", 130) === 1);
      {
        const was = planned;
        plan(way, { status: "noPath" });
        plan(way);
        Object.assign(bot, { blockAt: () => ({ name: "oak_trapdoor", stateId: 5 }) });
        noteAsked(bot as never, { x: 0, y: 63, z: 0 });
        ticks(40);
        const waited = planned - was;
        Object.assign(bot, { blockAt: () => ({ name: "air", boundingBox: "empty", stateId: 6 }) });
        ticks(8);
        const opened = planned - was;
        ticks(6);
        assert("the time for a step begins when the clicked hatch is open", waited === 0 && opened === 0 && planned - was === 1);
        planned = was;
      }
      assert("a trapdoor nearby is no reason to wait", beside("oak_trapdoor", 16) === 1);
      const refuse = (n: number) => {
        plan(way, { status: "noPath" });
        for (let i = 0; i < n; i++) {
          plan(way);
          bot.emit("path_reset", "place_error");
        }
        return left();
      };
      assert("a block refused again and again for one step leaves that step out", refuse(3) === 2 && refuse(6) === 1);
      plan(way, { status: "noPath" });
      plan(way);
      ticks(15);
      planned = 1;
    }
    ticks(100);
    assert("without a path the bot just stands", planned === 1);
    plan(way, { status: "noPath" });
    assert("when there is no other way the step may be tried again", left() === 2);
    entity.position = new Vec3(0.5, 62, 3.5);
    plan(way);
    ticks(15);
    assert("somewhere else than the step begins it is planned again first", planned === 2 && left() === 2);
    plan(way);
    ticks(15);
    assert("and left out the second time", planned === 3 && left() === 1);
    Object.assign(bot, { targetDigBlock: {} });
    plan([step(1, 64, 0, { toBreak: [{}] })]);
    ticks(200);
    assert("digging takes its time", planned === 3);
    Object.assign(bot, { targetDigBlock: null });
    ticks(20);
    entity.onGround = false;
    ticks(60);
    entity.onGround = true;
    assert("a fall before it is no reason to give up", planned === 3);
    ticks(12);
    assert("a step at which nobody digs is", planned === 4);
    planned = 3;
    plan(way);
    for (let i = 0; i < 40; i++) {
      entity.position = entity.position.offset(0.1, 0, 0);
      ticks(1);
    }
    assert("a bot that gets on is left alone", planned === 3);
    plan(way);
    const placed = await takeHand(bot as never, "build");
    ticks(100);
    assert("neither is one that stands still to place a block of its build", planned === 3);
    placed?.();
    ticks(15);
    assert("only when it does not get on after that", planned === 4);
    planned = 3;
    const hop = (n: number, step: ReturnType<typeof way.at>) => {
      for (let i = 0; i < n; i++) {
        if (i % 8 === 0) plan([step!, way[1]!]);
        entity.position = new Vec3(4.5, 62 + (i % 5) / 6, 3.5);
        ticks(1);
      }
    };
    hop(20, way[0]);
    assert("neither is one that hops for a second", planned === 3);
    hop(20, step(4, 63, 4));
    assert("but hopping in one place through plan after plan is not getting on", planned === 4);

    const keys = new Set<string>();
    Object.assign(bot, { getControlState: (key: string) => keys.has(key) });
    const mine = { mine: true };
    let held = false;
    goal = mine;
    const stop = keepGoal(bot as never, () => (goal = mine), () => held);
    ticks(30);
    goal = null;
    ticks(8);
    assert("a goal that is gone for a moment is left to whoever took it", goal === null);
    keys.add("forward");
    ticks(40);
    held = true;
    keys.clear();
    ticks(40);
    held = false;
    entity.onGround = false;
    ticks(40);
    assert("nor is it set while somebody steers or holds the bot, or in the air", goal === null);
    entity.onGround = true;
    ticks(12);
    assert("half a second after that the bot goes on to its goal", goal === mine);
    const other = {};
    goal = other;
    ticks(40);
    assert("the goal of somebody else is not touched", goal === other);
    stop();
    goal = null;
    ticks(40);
    assert("and with the task the care for its goal ends", goal === null);
  }
  {
    // over a lake: a sunken block one down made the route finder jump three far into the water
    const lake = (dry: number[] = []) => ({
      getBlock: (n: { x: number; y: number }, dx: number, dy: number) => ({ liquid: n.y + dy <= 62 && n.x + dx > 0 && !dry.includes(n.x + dx), safe: n.y + dy >= 62 })
    });
    const jumps = () => [{ x: 1, y: 62, z: 0 }, { x: 3, y: 62, z: 0, parkour: true }, { x: 3, y: 63, z: 0, parkour: true }];
    const left = (m: ReturnType<typeof lake>) => {
      const list = jumps();
      pruneJumpsIntoWater(m as never, { x: 0, y: 63, z: 0 } as never, list);
      return list.length;
    };
    assert("from the shore the bot walks into the water, it only jumps to dry ground", left(lake()) === 2);
    assert("it still jumps over a bank into the water behind", left(lake([2])) === 3);
  }
  {
    // digging in water: the walker wants ground under its feet for it
    const pool = (depth: number, bank: number) => (x: number, y: number) =>
      x >= 1 ? (y < 63 + bank ? "dirt" : "air") : y >= 63 ? "air" : y > 62 - depth ? "water" : "dirt";
    const scene = (depth: number) => {
      const name = pool(depth, 1);
      const keys: Record<string, boolean> = {};
      const dug: string[] = [];
      let finish = () => {};
      const bot = Object.assign(new EventEmitter(), {
        entity: { position: new Vec3(0.5, 62.4, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, onGround: false, isInWater: true },
        blockAt: (p: Vec3) => ({ name: name(p.x, p.y), boundingBox: name(p.x, p.y) === "dirt" ? "block" : "empty", position: p.floored(), metadata: 0 }),
        setControlState: (key: string, on: boolean) => (keys[key] = on),
        dig: (b: { position: Vec3 }) => new Promise<void>((done, abort) => {
          dug.push(b.position.toString());
          finish = done;
          bot.stopDigging = () => (dug.push("stopped"), abort(new Error("aborted")));
        }),
        stopDigging: () => {},
        pathfinder: { goal: {} as object | null, isMoving: () => true, isMining: () => false }
      });
      installWaterMovementAssist(bot as never);
      const path = [{ x: 1, y: 63, z: 0, toBreak: [new Vec3(1, 63, 0)], toPlace: [] }];
      const tick = (n: number) => {
        for (let i = 0; i < n; i++) bot.emit("physicsTick");
      };
      return { bot, keys, dug, path, tick, plan: () => bot.emit("path_update", { status: "success", path }), done: () => finish() };
    };
    const low = scene(1);
    low.plan();
    low.tick(3);
    assert("where the bot can stand it goes down to dig the bank", low.keys.jump === false && low.keys.sneak === true && low.dug.length === 0);
    low.bot.entity.position.y = 62;
    low.bot.entity.onGround = true;
    low.tick(1);
    assert("and digs from there, the walker does", low.keys.sneak === false && low.keys.jump === false && low.dug.length === 0);
    low.path[0]!.toBreak.length = 0;
    low.tick(1);
    assert("then it swims on", low.keys.jump === true);

    const deep = scene(3);
    deep.plan();
    deep.tick(30);
    assert("in deep water it digs while it swims, once", deep.keys.jump === true && !deep.keys.sneak && deep.dug.join() === "(1, 63, 0)");
    deep.done();
    await new Promise((done) => setTimeout(done, 5));
    assert("that block is done with", deep.path[0]!.toBreak.length === 0);
    const away = scene(3);
    away.plan();
    away.tick(2);
    away.bot.pathfinder.goal = null;
    away.tick(2);
    assert("no goal any more, no digging", away.dug.at(-1) === "stopped");

    const cells = (bank: number) => {
      const name = pool(3, bank);
      const cell = (n: { x: number; y: number }, dx: number, dy: number) => name(n.x + dx, n.y + dy);
      return {
        getBlock: (n: { x: number; y: number }, dx: number, dy: number) => ({ name: cell(n, dx, dy), liquid: cell(n, dx, dy) === "water", physical: cell(n, dx, dy) === "dirt", safe: cell(n, dx, dy) !== "dirt" }),
        safeOrBreak: (b: { safe: boolean }, out: unknown[]) => (b.safe ? 0 : (out.push(b), 3))
      };
    };
    const outs = (bank: number) => {
      const list: Array<{ x: number; y: number; cost: number; toBreak: unknown[] }> = [];
      addWaterExits(cells(bank) as never, { x: 0, y: 62, z: 0 } as never, list);
      slowDiggingAfloat(cells(bank), { x: 0, y: 62, z: 0 }, list);
      return list.filter((mv) => mv.x === 1);
    };
    assert("out of deep water: a level bank is climbed", outs(0).length === 1 && outs(0)[0]!.toBreak.length === 0 && outs(0)[0]!.cost === 2.5);
    assert("a higher one is dug down, and that is dear", outs(1).length === 1 && outs(1)[0]!.toBreak.length === 1 && outs(1)[0]!.cost > 15);
    assert("two blocks higher it takes two", outs(2)[0]!.toBreak.length === 2);

    // a pool three deep with a waterfall at x = -2, ice over x = -3
    const water = (x: number, y: number) => {
      if (y < 60 || x > 2) return { name: "stone", boundingBox: "block" };
      if (y < 63) return { name: "water", boundingBox: "empty", metadata: 0 };
      if (x === -2 && y < 70) return { name: "water", boundingBox: "empty", metadata: 8 };
      return x === -3 && y === 63 ? { name: "ice", boundingBox: "block" } : { name: "air", boundingBox: "empty" };
    };
    let wanted = "";
    const search = (from: [number, number], ...to: Array<[number, number]>) => {
      const list = to.map(([x, y]) => ({ x, y, z: 0, hash: `${x},${y},0` }));
      swimAtSurface({ getBlock: (n, dx, dy) => water(n.x + dx, n.y + dy) }, { x: from[0], y: from[1], z: 0 }, list, (c) => `${c.x},${c.y}` === wanted);
      return list.map((mv) => mv.hash).join(" ");
    };
    assert("the search swims at the surface", search([1, 63], [0, 61], [1, 60]) === "0,62,0 1,62,0");
    assert("from the ground of a pool it goes up", search([1, 60], [0, 60]) === "0,62,0 1,62,0");
    assert("not up a waterfall, and not through ice", search([0, 62], [-2, 61], [-3, 61]) === "-2,62,0 -3,61,0");
    wanted = "0,61";
    assert("a goal under water stays where it is", search([1, 63], [0, 61], [1, 61]) === "0,61,0 1,62,0");
    const foot = [{ x: -1.5, y: 61, z: 0.5 }];
    liftToSurface(foot, (x, y) => water(x, y));
    assert("nor does the walker climb the waterfall", foot[0]!.y === 62);
  }
  assert("iron trapdoors are not opened by hand", !isWoodenOpenableBlock({ name: "iron_trapdoor" }));
  assert("solid blocks are not doors", !isWoodenOpenableBlock({ name: "stone" }));
  assert("a missing block is not a door", !isWoodenOpenableBlock(null));

  const look = entityLookPoint({ position: { x: 10, y: 64, z: -3 }, height: 1.8 } as never);
  assert("look aims at 85 percent of entity height", look.x === 10 && look.z === -3 && Math.abs(look.y - (64 + 1.8 * 0.85)) < 0.001);
  const defaultLook = entityLookPoint({ position: { x: 0, y: 70, z: 0 } } as never);
  assert("a missing height still aims at eye level", Math.abs(defaultLook.y - (70 + 1.8 * 0.85)) < 0.001);

  assert("steak outranks bread", foodScore("cooked_beef") > foodScore("bread") && foodScore("cooked_beef") > 0);
  assert("unknown items are not food", !isFood("dirt") && foodScore("dirt") === 0);
  assert("raw beef is raw meat", isRawMeat("beef") && !isRawMeat("cooked_beef"));
  assert("a potato is raw food", isFood("potato") && isRawMeat("potato"));
  assert("a pie name still counts as food", isFood("pumpkin_pie") && foodScore("pumpkin_pie") === 0);

  const trail = new PlayerTrail(5);
  trail.record({ x: 0, y: 64, z: 0 }, true);
  trail.record({ x: 0.5, y: 64, z: 0 }, true);
  assert("trail keeps one point per ~1.2 blocks", trail.size === 1);
  trail.record({ x: 2, y: 64, z: 0 }, false);
  assert("trail skips points in the air", trail.size === 1);
  trail.record({ x: 2, y: 64, z: 0 }, true);
  trail.recordJump({ x: 3, y: 64, z: 0 }, { x: 8, y: 64, z: 0 });
  const takeoff = trail.get(trail.end - 2);
  assert("a gap jump marks its takeoff with the landing", Boolean(takeoff?.jumpTo) && takeoff!.jumpTo!.x === 8);
  assert("the walk stops at a takeoff", trail.nextIndex(trail.start, 50) === trail.end - 2);
  assert("a takeoff leads to the jump, not a walk", trail.nextIndex(trail.end - 2) === trail.end - 2);
  for (let x = 9; x < 20; x += 1.5) trail.record({ x, y: 64, z: 0 }, true);
  assert("old points drop past the cap but indices stay absolute", trail.size === 5 && trail.start > 0 && trail.get(trail.start) !== undefined);
  assert("nearest point to the bot comes first", trail.get(trail.nearestIndices({ x: 19, y: 64, z: 0 }, 5)[0])!.x > 17);
  trail.record({ x: 60, y: 64, z: 0 }, true);
  assert("a teleport starts a new trail", trail.size === 1 && trail.get(trail.start)!.x === 60);

  const dropped = (onGround: boolean) => {
    let released = false;
    const path = [1, 2, 3];
    dropPath({ entity: { onGround, velocity: { x: 0, z: 0 } }, clearControlStates: () => (released = true) } as never, { path });
    return { released, left: path.length };
  };
  assert("a path that is dropped takes its keys with it", dropped(true).released && dropped(true).left === 0);
  assert("in the air the keys stay down until the bot lands", !dropped(false).released && dropped(false).left === 0);
  {
    const steps: Array<() => void> = [];
    const flier = {
      entity: { onGround: false },
      on: (_: string, fn: () => void) => steps.push(fn),
      removeListener: () => (steps.length = 0)
    };
    const step = () => steps.slice().forEach((fn) => fn());
    let done = 0;
    whenGrounded(flier as never, () => done++);
    step();
    assert("what waits for the landing does not come in the air", done === 0);
    flier.entity.onGround = true;
    lockParkour(flier as never);
    step();
    assert("nor before a planned jump has stopped the bot", done === 0);
    unlockParkour(flier as never);
    step();
    step();
    assert("but once after it", done === 1);
  }
  {
    // eating slows a player down, in the air too
    const steps: Array<() => void> = [];
    const hungry = {
      entity: { onGround: false, position: new Vec3(0.5, 65.4, 0.5) },
      food: 10,
      health: 20,
      blockAt: () => null,
      on: (_: string, fn: () => void) => steps.push(fn),
      removeListener: () => (steps.length = 0)
    };
    const survival = new SurvivalService({ status: "online", config: { survival: { autoEat: true, eatAtFood: 14 } }, combat: { getRuntime: () => ({ fighting: false }) } } as never);
    let meals = 0;
    Object.assign(survival, { bot: hungry, eatBest: async () => ++meals > 0 });
    void survival.maybeAutoEat();
    void survival.maybeAutoEat();
    assert("no meal in the middle of a jump", meals === 0 && steps.length === 1);
    hungry.entity.onGround = true;
    steps.slice().forEach((fn) => fn());
    assert("it comes when the bot has landed", meals === 1 && steps.length === 0);
  }
  {
    const speedAfterStop = (gravity: number) => {
      const velocity = new Vec3(0, -0.0784, 0);
      stopMovement({ tasks: { cancelAll: () => {} }, bot: { physics: { gravity }, entity: { velocity }, clearControlStates: () => {} } } as never);
      return velocity.y;
    };
    assert("a stop leaves a standing bot on the ground", speedAfterStop(0.08) === -0.0784);
    assert("and ends a flight in creative mode", speedAfterStop(0) === 0);
  }
  // a river two to four deep, ice over it with one hole
  const river = (x: number, y: number, z: number) => {
    const block = (name: string) => ({ name, boundingBox: name === "water" || name === "air" ? "empty" : "block" });
    if (y < 60 + (x > 5 ? 2 : 0)) return block("gravel");
    if (Math.abs(z) > 3 || Math.abs(x) > 12) return block("stone");
    if (y < 64) return block("water");
    return y === 64 && !(x === 9 && z === 2) ? block("ice") : block("air");
  };
  const noIce = (x: number, y: number, z: number) => (y >= 64 && Math.abs(z) <= 3 && Math.abs(x) <= 12 ? { name: "air", boundingBox: "empty" } : river(x, y, z));
  const steps = [{ x: 0.5, y: 60, z: 0.5 }, { x: 7.5, y: 62, z: 0.5 }, { x: 14.5, y: 65, z: 0.5 }];
  const bottom = steps[0];
  liftToSurface(steps, noIce);
  assert("a way along the bottom of a river moves up to the surface", steps[0]!.y === 63 && steps[1]!.y === 63 && steps[2]!.y === 65);
  assert("the planner's own nodes stay as they were", bottom!.y === 60);
  const iced = [{ x: 0.5, y: 60, z: 0.5 }];
  liftToSurface(iced, river);
  assert("no step moves up under ice", iced[0]!.y === 60);
  assert("ice is a roof, open water is none", underRoof(river, { x: 0, y: 61, z: 0 }) && !underRoof(noIce, { x: 0, y: 61, z: 0 }));
  const out = wayToAir(river, { x: 0, y: 60, z: 0 });
  assert("the way out ends below the hole", out?.at(-1)?.x === 9 && out?.at(-1)?.z === 2 && out?.at(-1)?.y === 63);
  assert("no way out of a closed pool", wayToAir((x, y, z) => (y === 64 ? { name: "ice", boundingBox: "block" } : river(x, y, z)), { x: 0, y: 60, z: 0 }) === null);

  // flowing water carries the bot along while it digs, unless it swims against it
  const inCurrent = (yaw: number, hold: boolean, others: string[] = [], wet = true) => {
    const keys: Record<string, boolean> = Object.fromEntries(others.map((k) => [k, true]));
    const swimmer = Object.assign(new EventEmitter(), {
      entity: { position: new Vec3(0.5, 60, 0.5), velocity: new Vec3(0, 0, 0), yaw, isInWater: wet },
      getControlState: (k: string) => Boolean(keys[k]),
      setControlState: (k: string, on: boolean) => void (keys[k] = on)
    });
    const letGo = hold ? holdAgainstCurrent(swimmer as never) : () => undefined;
    let far = 0;
    for (let i = 0; i < 80; i++) {
      const { position: p, velocity: v } = swimmer.entity;
      const [ahead, left] = [Number(keys.forward ?? 0) - Number(keys.back ?? 0), Number(keys.left ?? 0) - Number(keys.right ?? 0)];
      const n = Math.max(1, Math.hypot(ahead, left));
      v.x += (0.0196 * (-Math.sin(yaw) * ahead - Math.cos(yaw) * left)) / n - (wet ? 0.014 : 0);
      v.z += (0.0196 * (-Math.cos(yaw) * ahead + Math.sin(yaw) * left)) / n;
      p.x += v.x;
      p.z += v.z;
      v.x *= 0.8;
      v.z *= 0.8;
      far = Math.max(far, Math.hypot(p.x - 0.5, p.z - 0.5));
      swimmer.emit("physicsTick");
    }
    letGo();
    return { far, keys, listeners: swimmer.listenerCount("physicsTick") };
  };
  assert("without a hold the current takes the bot out of reach", inCurrent(0, false).far > 3);
  for (const yaw of [0, 0.7, Math.PI / 2, 2.6, -1.9]) {
    const held = inCurrent(yaw, true);
    assert(`it stays where it digs, looking along ${yaw.toFixed(1)}`, held.far < 0.35, held.far.toFixed(2));
    assert(`and lets go of every key afterwards (${yaw.toFixed(1)})`, !Object.values(held.keys).some(Boolean) && held.listeners === 0);
  }
  const led = inCurrent(0, true, ["forward"]);
  assert("whoever else steers keeps the keys", led.keys.forward === true && !led.keys.left && !led.keys.right && !led.keys.back);
  assert("on land no key is pressed", inCurrent(0, true, [], false).far === 0);

  console.log(failures ? `\nFAILED ${failures}` : "\nmovement unit passed");
  process.exit(failures ? 1 : 0);
}

void main();
