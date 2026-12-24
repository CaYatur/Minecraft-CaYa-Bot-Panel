/**
 * Pure movement and MLG decisions. No Minecraft server.
 * These numbers are the current fall, parkour, door, and look rules.
 */
import { EventEmitter } from "node:events";
import { liftToSurface } from "../server/src/modules/movement/water";
import { underRoof, wayToAir } from "../server/src/modules/survival/air";
import { installDoorMovementAssist, isWoodenOpenableBlock, patchMovementsForDoors } from "../server/src/modules/movement/doors";
import { PlayerTrail } from "../server/src/modules/movement/trail";
import { entityLookPoint } from "../server/src/modules/movement/look";
import { limitReturnPos } from "../server/src/modules/movement";
import { Vec3 } from "vec3";
import {
  findGapLanding,
  GoalFollowAtHeight,
  isLongSprintGap,
  parkourFromMovement,
  preferFirmFooting,
  pruneObservedJumps,
  pushObservedJump,
  type ObservedJump
} from "../server/src/modules/movement/parkour";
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
 */
function doorClicks(at: [number, number], route: Array<[number, number]>, o: { doors?: Record<string, boolean>; ground?: boolean; gate?: boolean } = {}): { clicks: number; isOpen: boolean } {
  const doors = new Map(Object.entries(o.doors ?? { "0,0": false }));
  let clicks = 0;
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
    pathfinder: { goal: { x: goal[0] + 0.5, y: 64, z: goal[1] + 0.5 } },
    blockAt,
    setControlState: () => {},
    lookAt: () => {},
    activateBlock: async (b: { position: Vec3 }) => {
      clicks++;
      const key = `${b.position.x},${b.position.z}`;
      doors.set(key, !doors.get(key));
    }
  });
  installDoorMovementAssist(bot as never);
  bot.emit("path_update", { path: route.map(([x, z]) => ({ x: x + 0.5, y: 64, z: z + 0.5 })) });
  bot.emit("physicsTick");
  return { clicks, isOpen: doors.get("0,0")! };
}

function doors() {
  const once = (at: [number, number], route: Array<[number, number]>, o?: Parameters<typeof doorClicks>[2]) => {
    const r = doorClicks(at, route, o);
    return r.clicks === 1 && r.isOpen;
  };
  const never = (at: [number, number], route: Array<[number, number]>, o?: Parameters<typeof doorClicks>[2]) => doorClicks(at, route, o).clicks === 0;
  const open = { doors: { "0,0": true } };

  assert("a shut door on a straight way is opened, from inside and outside", once([0, 1], [[0, 0], [0, -1], [0, -2]]) && once([0, -1], [[0, 0], [0, 1], [0, 2]]));
  assert("an open one is left alone", never([0, 1], [[0, 0], [0, -1], [0, -2]], open) && never([0, -1], [[0, 0], [0, 1], [0, 2]], open));
  for (const [side, x] of [["left", -1], ["right", 1]] as const) {
    assert(`the way turns ${side} right behind the door: it is opened, from inside and outside`, once([0, 1], [[0, 0], [x, -1], [x, -2]]) && once([0, -1], [[0, 0], [x, 1], [x, 2]]));
    assert(`and from within the door`, once([0, 0], [[x, -1], [x, -2]]) && once([0, 0], [[x, 1], [x, 2]]));
    assert(`an open one stays open there`, never([0, 1], [[0, 0], [x, -1], [x, -2]], open) && never([0, 0], [[x, -1], [x, -2]], open));
  }
  assert("a door without walls is walked around", never([0, 0], [[1, -1], [1, -2]], { ground: true }) && never([0, 0], [[-1, -1], [-1, -2]], { ground: true }));
  const pair = (left: boolean, right: boolean) => ({ doors: { "0,0": left, "1,0": right } });
  assert("of a shut double door one half is opened when the way crosses to the other", once([0, 1], [[0, 0], [1, -1], [1, -2]], pair(false, false)) && once([0, 0], [[1, -1], [1, -2]], pair(false, false)));
  assert("not when the other half stands open", never([0, 0], [[1, -1], [1, -2]], pair(false, true)));
  assert("a gate is opened on a straight way and on one that turns", once([0, 1], [[0, 0], [0, -1]], { gate: true }) && once([0, 1], [[0, 0], [1, -1]], { gate: true }));
  assert("an open gate is left alone", never([0, 1], [[0, 0], [1, -1]], { gate: true, ...open }));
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

function main() {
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

  doors();
  assert("wooden doors can be opened", isWoodenOpenableBlock({ name: "oak_door" }));
  assert("fence gates can be opened", isWoodenOpenableBlock({ name: "oak_fence_gate" }));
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
  console.log(failures ? `\nFAILED ${failures}` : "\nmovement unit passed");
  process.exit(failures ? 1 : 0);
}

main();
