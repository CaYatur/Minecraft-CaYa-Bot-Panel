/**
 * Planned jumps: neos, posts, low ceilings, routes of several jumps. No Minecraft server:
 * blocks and physics are the ones the bot uses, the world is a handful of blocks.
 */
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { mock } from "node:test";
import { runInThisContext } from "node:vm";
import { Vec3 } from "vec3";
import { goals, Movements, pathfinder } from "mineflayer-pathfinder";
import { JumpRouter, safeFall } from "../server/src/modules/movement/jumpRoute";
import { halt, playPlan, standAt, takePlannedJump, think, travelByJumps } from "../server/src/modules/movement/jumpRunner";
import { canSprint, JumpSolver, rulesOfEngine, slowOnSoftGround, snapYaw, type EngineRules, type JumpPlan, type Moving, type SolveOptions } from "../server/src/modules/movement/jumpSolver";
import { dropPath, executeGapJump, groundGoesOn, installParkourKick, patchMovementsForTurningLadders, planBackShift, pruneBridgesFromThinTops, pruneJumpsOnThinTops, sneakBack, tryJumpAcrossToPlayer } from "../server/src/modules/movement/parkour";
import { Patience } from "../server/src/modules/movement/patience";
import { ASKED_FOR, ensureMovement, runFollow, runGoto, runParkourGoto, type GotoOptions } from "../server/src/modules/movement";
import { installGamePhysics } from "../server/src/core/gamePhysics";
import { compatInfoFor } from "../server/src/core/protocolCompat";

const require = createRequire(import.meta.url);
const fromMineflayer = createRequire(require.resolve("mineflayer"));
/** The game's own rules changed over the versions, below 1.13 the physics library's are used: the planner has to follow each. */
let VERSION = "";
let library = false;
/** what the server says a jump is worth, 0 for the usual */
let strength = 0;
/** too hungry to sprint */
let hungry = false;
/** busy with a meal */
let eating = false;
/** a computer that takes so many ms for each step of the physics, by its own clock */
let stepMs = 0;
let clock = 0;
/** What one look at the time costs in a scene with a time of its own, in ms. A slow computer has a higher one. */
const FAST = 0.01;
const SLOW = 0.3;
let glance = FAST;
let ownTime = 0;
/** Time that only `pass` moves on, and a little every look at it: how far a search gets must not depend on the computer. */
function ownClock() {
  const real = performance.now;
  ownTime = Math.max(ownTime, performance.now());
  performance.now = () => (ownTime += glance);
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  return {
    pass(ms: number) {
      ownTime += ms;
      mock.timers.tick(ms);
    },
    end() {
      mock.timers.reset();
      performance.now = real;
    }
  };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let registry: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let Block: any;
const { Physics, PlayerState } = fromMineflayer("prismarine-physics");

let failures = 0;
const assert = (name: string, cond: boolean, detail?: string) => {
  if (!cond) failures++;
  console.log(`  ${cond ? "ok" : "FAIL"} ${name}${!cond && detail ? " — " + detail : ""}`);
};

type Cell = [x: number, y: number, z: number, spec?: string];
/** Blocks as "name[key=value,...]"; feet of the bot are at y = 64. */
class Blocks {
  private readonly spec = new Map<string, string>();
  private readonly made = new Map<string, unknown>();
  constructor(cells: Cell[]) {
    for (const [x, y, z, s] of cells) this.spec.set(`${x},${y + 64},${z}`, s ?? "stone");
  }
  put([x, y, z, s]: Cell) {
    this.spec.set(`${x},${y + 64},${z}`, s ?? "stone");
    this.made.delete(`${x},${y + 64},${z}`);
  }
  at(p: { x: number; y: number; z: number }) {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    const key = `${x},${y},${z}`;
    let b = this.made.get(key);
    if (!b) {
      const [, name, props] = /^([a-z_]+)(?:\[(.*)\])?$/.exec(this.spec.get(key) ?? "air")!;
      const type = registry.blocksByName[name!];
      b = Block.fromStateId(type.defaultState, 0);
      if (props) {
        const set = Object.fromEntries(props.split(",").map((kv) => kv.split("=")).map(([k, v]) => [k, v === "true" ? true : v === "false" ? false : v]));
        b = Block.fromProperties(type.id, { ...(b as { getProperties(): object }).getProperties(), ...set }, 0);
      }
      (b as { position: Vec3 }).position = new Vec3(x, y, z);
      this.made.set(key, b);
    }
    return b;
  }
}

function botIn(cells: Cell[], at: [number, number, number]) {
  const world = new Blocks(cells);
  const physics = Physics(registry, { getBlock: (p: Vec3) => world.at(p) });
  physics.playerHalfWidth = Math.fround(0.6) / 2;
  const { rules } = compatInfoFor(VERSION);
  const lastStep = { sneak: false };
  if (rules && !library) installGamePhysics(physics, fromMineflayer("prismarine-physics/lib/attribute"), rules, () => eating, () => lastStep.sneak, () => hungry);
  if (stepMs) {
    const simulate = physics.simulatePlayer;
    physics.simulatePlayer = (...a: unknown[]) => {
      clock += stepMs;
      return simulate.apply(physics, a);
    };
  }
  const bot = new EventEmitter() as never as Record<string, unknown> & { entity: { position: Vec3; yaw: number } };
  Object.assign(bot, {
    version: VERSION,
    registry,
    supportFeature: (f: string) => registry.supportFeature(f),
    entity: {
      position: new Vec3(at[0], at[1] + 64, at[2]), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false,
      isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw: 0, pitch: 0, effects: {}, attributes: strength ? { "minecraft:jump_strength": { value: strength, modifiers: [] } } : {}, height: 1.8
    },
    jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, health: 20, food: 20, entities: {}, game: { minY: -64, gameMode: "survival" },
    inventory: { slots: [], items: () => [] },
    world: { getBlock: (p: Vec3) => world.at(p) },
    blockAt: (p: Vec3) => world.at(p),
    physics,
    scene: world,
    lastStep,
    clearControlStates() {}, setControlState() {}
  });
  return bot;
}

const row = (x0: number, x1: number, y = -1, z = 0, spec?: string): Cell[] => Array.from({ length: x1 - x0 + 1 }, (_, i) => [x0 + i, y, z, spec]);
const wall = (x: number, high = 2, z0 = 0, z1 = 0): Cell[] => {
  const out: Cell[] = [];
  for (let y = -1; y <= high; y++) for (let z = z0; z <= z1; z++) out.push([x, y, z]);
  return out;
};

function solve(cells: Cell[], from: [number, number, number], to: [number, number, number], options: SolveOptions = {}) {
  const bot = botIn(cells, [from[0] + 0.5, from[1], from[2] + 0.5]);
  const p = (c: [number, number, number]) => ({ x: c[0], y: c[1] + 64, z: c[2] });
  const solver = new JumpSolver(bot as never, p(from));
  const work = solver.solve(p(from), p(to), options);
  for (;;) {
    const r = work.next();
    if (r.done) return { bot, plan: r.value };
  }
}

/** Play the keys through the engine from scratch, with nothing of the planner in between. */
function replay(bot: ReturnType<typeof botIn>, plan: JumpPlan, hanging = false, moving?: Moving) {
  const s = new PlayerState(bot, { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });
  s.pos = new Vec3(plan.start.x, plan.start.y, plan.start.z);
  s.vel = moving ? new Vec3(moving.vel.x, moving.vel.y, moving.vel.z) : new Vec3(0, -0.08 * Math.fround(0.98), 0);
  s.onGround = moving ? moving.onGround : !hanging;
  s.sneakedBefore = hanging; // it held on to the ladder that way
  // a tick or two of standing there: on slime the feet leave the ground every other one
  if (!hanging && !moving) for (let t = 0; t < 2 || !s.onGround; t++) (bot.physics as { simulatePlayer(a: unknown, b: unknown): void }).simulatePlayer(s, bot.world);
  let bumps = 0;
  let fair = true;
  let off = 0;
  plan.inputs.forEach((k, t) => {
    Object.assign(s.control, { forward: k.forward, back: k.back, jump: k.jump, sprint: k.sprint, sneak: k.sneak });
    if ((k.sprint && !k.forward) || (k.forward && k.back) || (k.sprint && k.sneak)) fair = false;
    s.yaw = k.yaw;
    const vy = s.vel.y;
    (bot.physics as { simulatePlayer(a: unknown, b: unknown): void }).simulatePlayer(s, bot.world);
    if (!rulesOfEngine(bot as never).slowsOnSoftGround) slowOnSoftGround((q) => (bot as never as { blockAt(p: unknown): { name: string } }).blockAt(q), { pos: s.pos, vel: s.vel, onGround: s.onGround, sneak: k.sneak }, vy);
    if (s.isCollidedHorizontally && t >= plan.jumpTick && t < plan.landTick) bumps++;
    const want = plan.path[t]!;
    off = Math.max(off, Math.hypot(want.x - s.pos.x, want.y - s.pos.y, want.z - s.pos.z));
  });
  return { x: s.pos.x, y: s.pos.y - 64, z: s.pos.z, ground: s.onGround as boolean, bumps, fair, off };
}

function lands(name: string, cells: Cell[], from: [number, number, number], to: [number, number, number], over: { x: [number, number]; y: number; z?: [number, number] }, options?: SolveOptions, touches = 0) {
  const { bot, plan } = solve(cells, from, to, options);
  if (!plan) return assert(name, false, "no plan");
  const r = replay(bot, plan, options?.hanging);
  const z = over.z ?? [0, 1];
  const there = r.ground && r.x > over.x[0] - 0.3 && r.x < over.x[1] + 0.3 && r.z > z[0] - 0.3 && r.z < z[1] + 0.3 && Math.abs(r.y - over.y) < 0.01;
  assert(name, there && r.fair && r.bumps <= touches && r.off < 1e-9, JSON.stringify(r));
}
const refuses = (name: string, cells: Cell[], from: [number, number, number], to: [number, number, number]) => {
  const { plan } = solve(cells, from, to, { effort: 4 });
  assert(name, plan === null, plan ? `start ${JSON.stringify(plan.start)} end ${JSON.stringify(plan.end)}` : "");
};

/** A plan that ends hanging on the ladder it was meant for, and stays there. */
function climbs(name: string, cells: Cell[], from: [number, number, number], to: [number, number, number], options: SolveOptions) {
  const { bot, plan } = solve(cells, from, to, options);
  if (!plan) return assert(name, false, "no plan");
  const r = replay(bot, plan, options.hanging);
  assert(name, Math.floor(r.x) === to[0] && Math.floor(r.z) === to[2] && r.y > -1 && !r.ground && r.fair && r.off < 1e-9, JSON.stringify(r));
}

function route(cells: Cell[], at: [number, number, number], goal: [number, number, number], maxGap = 3, health = 20, maxDrop = 10, budgetMs = 8000) {
  const bot = botIn(cells, at) as ReturnType<typeof botIn> & { pathfinder: { setMovements(m: unknown): void } };
  pathfinder(bot as never);
  const walk = new Movements(bot as never);
  walk.canDig = false;
  walk.allow1by1towers = false;
  walk.scafoldingBlocks = [];
  walk.allowParkour = false;
  walk.climbables.add(registry.blocksByName.vine.id);
  patchMovementsForTurningLadders(walk);
  bot.pathfinder.setMovements(walk);
  const router = new JumpRouter(bot as never, { walk, goal: new goals.GoalNear(goal[0], goal[1] + 64, goal[2], 1), budgetMs, maxGap, maxDrop, maxFall: safeFall(health), cancelled: () => false });
  const work = router.search();
  for (;;) {
    const r = work.next();
    if (r.done) return r.value?.legs.map((l) => (l.kind === "walk" ? "walk" : `${l.from.cx},${l.from.cz}>${l.to.cx},${l.to.cz}`)) ?? null;
  }
}

function plans(version: string, want: EngineRules, byLibrary = false) {
  VERSION = version;
  library = byLibrary;
  registry = require("prismarine-registry")(VERSION);
  Block = require("prismarine-block")(registry);
  const edge = want.gripsAtEdge;
  console.log(`— jumps on ${VERSION}${library ? ", library rules" : ""} —`);
  const rules = rulesOfEngine(botIn([], [0.5, 0, 0.5]) as never);
  assert("the planner knows the rules of the physics", (Object.keys(want) as Array<keyof EngineRules>).every((k) => rules[k] === want[k]), JSON.stringify(rules));
  // A step ends past the edge of its block, the next one is a jump. From 1.20 on the game remembers the block:
  // its grip, its slowness and how high it lets a player jump still count. The numbers are the game's own formulas.
  if (!library)
    for (const [block, top, grip, slow, high] of [["stone", 0, 0.6, 1, 0.42], ["packed_ice", 0, 0.98, 1, 0.42], ["blue_ice", 0, 0.989, 1, 0.42], ["soul_sand", -0.125, 0.6, 0.4, 0.42], ["honey_block", -0.0625, 0.6, 0.4, 0.21]] as const) {
      if (!registry.blocksByName[block]) continue;
      const bot = botIn([[0, -1, 0, block]], [1.2, top, 0.5]);
      const s = new PlayerState(bot, { forward: true, back: false, left: false, right: false, jump: false, sprint: true, sneak: false });
      s.vel = new Vec3(0.1, -0.0784, 0);
      s.yaw = -Math.PI / 2;
      const way = () => {
        const { x, y } = s.pos;
        (bot.physics as { simulatePlayer(a: unknown, b: unknown): void }).simulatePlayer(s, bot.world);
        return [s.pos.x - x, s.pos.y - y];
      };
      const push = (slip: number) => (0.13 * 0.98 * 0.216) / slip ** 3;
      const first = 0.1 + push(grip);
      const second = first * grip * 0.91 * (want.keepsGround ? slow : 1) + push(want.keepsGround ? grip : 0.6) + 0.2;
      const got = [way(), ((s.control.jump = true), way())];
      const off = [got[0]![0]! - first, got[1]![0]! - second, got[1]![1]! - (want.keepsGround ? high : 0.42)];
      assert(`a jump from just past the edge of ${block} begins as in the game`, off.every((d) => Math.abs(d) < 1e-5), JSON.stringify({ got, first, second }));
    }
  // With its middle over soul sand a player is still on the higher block beside it, and that one counts from 1.20 on.
  if (!library) {
    const bot = botIn([[0, -1, 0], [1, -1, 0, "soul_sand"]], [1.05, 0, 0.5]);
    const s = new PlayerState(bot, { forward: true, back: false, left: false, right: false, jump: false, sprint: true, sneak: false });
    s.vel = new Vec3(0.1, -0.0784, 0);
    s.yaw = -Math.PI / 2;
    (bot.physics as { simulatePlayer(a: unknown, b: unknown): void }).simulatePlayer(s, bot.world);
    const want1 = (0.1 + 0.13 * 0.98) * 0.6 * 0.91 * (want.keepsGround || want.slowsPerBlock ? 1 : 0.4);
    assert("on a full block beside soul sand it is as fast as in the game", s.pos.y === 64 && Math.abs(s.vel.x - want1) < 1e-5, `${s.pos.y} ${s.vel.x} ${want1}`);
    // A step that ends past the edge is still one on the ground: when the next one touches the block behind the dip, it is a step onto it.
    const over = [[[1, -1, 0, "soul_sand"]], []].map((dip) => {
      const at = botIn([[0, -1, 0], ...(dip as Cell[]), [2, -1, 0]], [1.57, 0, 0.5]);
      const b = new PlayerState(at, { forward: true, back: false, left: false, right: false, jump: false, sprint: true, sneak: false });
      b.vel = new Vec3(0.15, -0.0784, 0);
      b.yaw = -Math.PI / 2;
      (at.physics as { simulatePlayer(a: unknown, b: unknown): void }).simulatePlayer(b, at.world);
      return [b.pos.x - 1.57 - 0.15 - 0.13 * 0.98, b.pos.y - 64, b.onGround ? 0 : 1];
    });
    assert("a run crosses a dip that is no wider than its step", over.every((r) => r.every((d) => Math.abs(d) < 1e-5)), JSON.stringify(over));
  }
  // the planner's own quick step against the engine, over random spots between random blocks
  {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    let worst = 0;
    let bumped = 0;
    let checked = 0;
    for (let round = 0; round < 40; round++) {
      const cells: Cell[] = [];
      for (let i = 0; i < 40; i++) cells.push([Math.floor(rnd() * 7) - 3, Math.floor(rnd() * 6) - 2, Math.floor(rnd() * 7) - 3, ["stone", "oak_slab[type=bottom]", "oak_fence", "glass_pane", "oak_stairs"][Math.floor(rnd() * 5)]]);
      const bot = botIn(cells, [0.5, 0, 0.5]);
      const solver = new JumpSolver(bot as never, { x: 0, y: 64, z: 0 }) as never as {
        terrain: { bodyFree(x: number, y: number, z: number): boolean };
        node(): number;
        nodes: Float64Array;
        count: number;
        fly(i: number, o: number, ax: number, az: number, keep: number): number;
      };
      for (let k = 0; k < 60; k++) {
        const x = rnd() * 5 - 2;
        const y = 64 + rnd() * 4 - 1;
        const z = rnd() * 5 - 2;
        if (!solver.terrain.bodyFree(x, y, z)) continue;
        const v = [rnd() * 0.7 - 0.35, rnd() * 1.1 - 0.7, rnd() * 0.7 - 0.35];
        const yaw = rnd() * 6.28;
        solver.count = 0;
        const i = solver.node();
        const o = solver.node();
        solver.nodes.set([x, y, z, v[0]!, v[1]!, v[2]!], i);
        const r = solver.fly(i, o, -Math.sin(yaw) * 0.026 * 0.98, -Math.cos(yaw) * 0.026 * 0.98, 0.91);
        const s = new PlayerState(bot, { forward: true, back: false, left: false, right: false, jump: false, sprint: true, sneak: false });
        s.pos = new Vec3(x, y, z);
        s.vel = new Vec3(v[0], v[1], v[2]);
        s.onGround = false;
        s.yaw = yaw;
        (bot.physics as { simulatePlayer(a: unknown, b: unknown): void }).simulatePlayer(s, bot.world);
        const n = solver.nodes;
        if (r === 0 || r === 1) {
          checked++;
          worst = Math.max(worst, Math.abs(n[o]! - s.pos.x), Math.abs(n[o + 1]! - s.pos.y), Math.abs(n[o + 2]! - s.pos.z), Math.abs(n[o + 3]! - s.vel.x), Math.abs(n[o + 4]! - s.vel.y), Math.abs(n[o + 5]! - s.vel.z));
          if ((r === 1) !== s.onGround) worst = 9;
        } else bumped++;
      }
    }
    assert("the quick air step is the engine's step", checked > 800 && worst < 1e-6, `checked ${checked}, bumped ${bumped}, worst ${worst}`);
  }

  // the same for a step on the ground and for the tick that leaves it, also with the middle of the body past an edge
  for (const [floor, top] of [["stone", 0], ["packed_ice", 0], ["blue_ice", 0], ["soul_sand", -0.125], ["stone beside soul sand", 0], ["ice beside soul sand", 0]] as const) {
    if (!edge && floor !== "stone") continue; // the library's own rules are left to the check of the whole plan
    const [base, side] = floor.includes(" ") ? [floor.split(" ")[0]!, "soul_sand"] : [floor, floor];
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const bot = botIn([...row(-1, 1, -1, -1, base), ...row(-1, 1, -1, 0, side), ...row(-1, 1, -1, 1, base)], [0.5, 0, 0.5]);
    const solver = new JumpSolver(bot as never, { x: 0, y: 64, z: 0 }) as never as {
      terrain: { carries(x: number, y: number, z: number, inset?: number): boolean };
      node(): number;
      nodes: Float64Array;
      count: number;
      pushOff(i: number, dir: number, jump: boolean): number;
    };
    let worst = 0;
    let checked = 0;
    const off = (o: number, s: InstanceType<typeof PlayerState>) => {
      const n = solver.nodes;
      return Math.max(Math.abs(n[o]! - s.pos.x), Math.abs(n[o + 1]! - s.pos.y), Math.abs(n[o + 2]! - s.pos.z), Math.abs(n[o + 3]! - s.vel.x), Math.abs(n[o + 4]! - s.vel.y), Math.abs(n[o + 5]! - s.vel.z));
    };
    for (let k = 0; k < 400; k++) {
      const [x, y, z] = [rnd() * 3.6 - 1.3, 64 + top, rnd() * 3.6 - 1.3];
      if (!solver.terrain.carries(x, y, z, 1e-6)) continue;
      const v = [rnd() * 0.5 - 0.25, -0.08 * Math.fround(0.98), rnd() * 0.5 - 0.25];
      const dir = rnd() * 6.28;
      const jump = rnd() < 0.5;
      solver.count = 0;
      const i = solver.node();
      solver.nodes.set([x, y, z, v[0]!, v[1]!, v[2]!, 0, 0, -1], i);
      const o = solver.pushOff(i, dir, jump);
      const s = new PlayerState(bot, { forward: true, back: false, left: false, right: false, jump, sprint: true, sneak: false });
      s.pos = new Vec3(x, y, z);
      s.vel = new Vec3(v[0], v[1], v[2]);
      s.onGround = true;
      s.yaw = Math.atan2(-Math.sin(dir), -Math.cos(dir));
      (bot.physics as { simulatePlayer(a: unknown, b: unknown): void }).simulatePlayer(s, bot.world);
      if (o < 0) {
        if (s.onGround !== jump) worst = 9; // it only turns down a step that leaves the ground
        continue;
      }
      checked++;
      worst = Math.max(worst, off(o, s));
    }
    assert(`the quick step on ${floor} is the engine's step`, checked > 150 && worst < 1e-6, `checked ${checked}, worst ${worst}`);
    // a step that ends past the edge, and the jump the feet can still make there
    worst = 0;
    checked = 0;
    for (let k = 0; k < 400; k++) {
      const [z, dir, v] = [rnd() * 3.6 - 1.3, rnd() * 1.6 + 0.8, rnd() * 0.3];
      solver.count = 0;
      const i = solver.node();
      solver.nodes.set([2.28, 64 + top, z, v, -0.08 * Math.fround(0.98), 0, 0, 0, -1], i);
      const o = solver.pushOff(i, dir, false);
      if (o < 0 || solver.terrain.carries(solver.nodes[o]!, 64 + top, solver.nodes[o + 2]!)) continue;
      const s = new PlayerState(bot, { forward: true, back: false, left: false, right: false, jump: false, sprint: true, sneak: false });
      s.pos = new Vec3(2.28, 64 + top, z);
      s.vel = new Vec3(v, -0.08 * Math.fround(0.98), 0);
      s.onGround = true;
      s.yaw = Math.atan2(-Math.sin(dir), -Math.cos(dir));
      const step = () => (bot.physics as { simulatePlayer(a: unknown, b: unknown): void }).simulatePlayer(s, bot.world);
      step();
      worst = Math.max(worst, off(o, s));
      const first = solver.node(); // the same spot, reached before the plan begins
      solver.nodes.copyWithin(first, o, o + 9);
      solver.nodes[first + 8] = -1;
      s.control.jump = true;
      step();
      for (const from of [o, first]) {
        const j = solver.pushOff(from, dir, true);
        worst = Math.max(worst, j < 0 ? 9 : off(j, s));
      }
      checked++;
    }
    assert(`and so is the one from ${floor} over the edge and the jump after it`, checked > 150 && worst < 1e-6, `checked ${checked}, worst ${worst}`);
  }

  const run = row(-4, 0);
  const far = (x: number, y = -1) => row(x, x + 5, y);
  // round a wall that stands between take-off and landing
  lands("neo round 1 block", [...run, ...wall(1), ...far(2)], [0, 0, 0], [2, 0, 0], { x: [2, 8], y: 0 });
  lands("neo round 1 block from a single block", [...row(0, 0), ...wall(1), ...far(2)], [0, 0, 0], [2, 0, 0], { x: [2, 8], y: 0 });
  lands("neo round 1 block onto a single block", [...run, ...wall(1), [2, -1, 0]], [0, 0, 0], [2, 0, 0], { x: [2, 3], y: 0 });
  lands("neo round 1 block and up", [...run, ...wall(1, 3), ...far(2, 0)], [0, 0, 0], [2, 1, 0], { x: [2, 8], y: 1 });
  lands("neo round 2 blocks", [...run, ...wall(1), ...wall(2), ...far(3)], [0, 0, 0], [3, 0, 0], { x: [3, 9], y: 0 });
  lands("neo round 3 blocks with a run-up", [...run, ...wall(1), ...wall(2), ...wall(3), ...far(4)], [0, 0, 0], [4, 0, 0], { x: [4, 10], y: 0 });
  // straight and diagonal
  lands("gap of 3 from a single block", [[0, -1, 0], ...far(4)], [0, 0, 0], [4, 0, 0], { x: [4, 10], y: 0 });
  lands("gap of 4", [...run, ...far(5)], [0, 0, 0], [5, 0, 0], { x: [5, 11], y: 0 });
  lands("gap of 3 and up 1", [...run, ...far(4, 0)], [0, 0, 0], [4, 1, 0], { x: [4, 10], y: 1 });
  lands("gap of 5 and down 1", [...run, ...far(6, -2)], [0, 0, 0], [6, -1, 0], { x: [6, 12], y: -1 });
  lands("diagonal over 3,3", [...run, [4, -1, 4], [5, -1, 4], [4, -1, 5]], [0, 0, 0], [4, 0, 4], { x: [4, 6], y: 0, z: [4, 6] });
  // little room above and below
  lands("under a ceiling two high", [...run, ...far(2), ...row(-4, 8, 2)], [0, 0, 0], [2, 0, 0], { x: [2, 8], y: 0 });
  lands("a gap of 2 under a ceiling two high", [...run, ...far(3), ...row(-4, 8, 2)], [0, 0, 0], [3, 0, 0], { x: [3, 9], y: 0 });
  lands("a gap of 3 past the side of a ceiling one wide", [...row(-9, 0), ...far(4), ...row(-9, 10, 2)], [0, 0, 0], [4, 0, 0], { x: [4, 10], y: 0 }, { effort: 4 });
  // so tight that it may brush along the wall
  lands("neo round 3 blocks with 3 blocks to run", [...row(-2, 0), ...wall(1), ...wall(2), ...wall(3), ...far(4)], [0, 0, 0], [4, 0, 0], { x: [4, 10], y: 0 }, { effort: 4 }, 2);
  lands("onto a fence post", [...run, [3, -1, 0, "oak_fence"]], [0, 0, 0], [3, 0.5, 0], { x: [3.375, 3.625], y: 0.5, z: [0.375, 0.625] });
  lands("from a fence post to the next", [[0, -1, 0, "oak_fence"], [3, -1, 0, "oak_fence"]], [0, 0.5, 0], [3, 0.5, 0], { x: [3.375, 3.625], y: 0.5, z: [0.375, 0.625] });
  lands("onto a single pane", [...run, [3, -1, 0, "glass_pane"]], [0, 0, 0], [3, 0, 0], { x: [3.4375, 3.5625], y: 0, z: [0.4375, 0.5625] });
  lands("onto a wall post", [...run, [3, -1, 0, "cobblestone_wall"]], [0, 0, 0], [3, 0.5, 0], { x: [3.25, 3.75], y: 0.5, z: [0.25, 0.75] });
  lands("from slabs up to a block", [...row(-4, 0, -1, 0, "oak_slab[type=bottom]"), ...far(4)], [0, -0.5, 0], [4, 0, 0], { x: [4, 10], y: 0 });
  lands("from soul sand", [...row(-4, 0, -1, 0, "soul_sand"), ...far(3)], [0, -0.125, 0], [3, 0, 0], { x: [3, 9], y: 0 });
  lands("from slime", [...row(-4, 0, -1, 0, "slime_block"), ...far(3)], [0, 0, 0], [3, 0, 0], { x: [3, 9], y: 0 });
  for (const [floor, onto] of [["packed_ice", "packed_ice"], ["blue_ice", "blue_ice"], ["stone", "ice"]] as const)
    lands(`from ${floor} onto a single block of ${onto}, gap of 3 and up 1`, [...row(-4, 0, -1, 0, floor), [4, 0, 0, onto]], [0, 0, 0], [4, 1, 0], { x: [4, 5], y: 1 });
  lands("a start fixed by the caller", [...run, ...far(3)], [0, 0, 0], [3, 0, 0], { x: [3, 9], y: 0 }, { from: { x: 0.4, y: 64, z: 0.55 } });
  // half a block higher and beyond a hole: a hop from up there would do, but the bot never gets there
  const starts = (["packed_ice", "stone"] as const).map((floor) => solve([[0, -1, 0, floor], [-3, -1, 0, "oak_fence"], ...far(4, 0)], [0, 0, 0], [4, 1, 0]).plan?.start);
  assert("no run-up begins on a post beyond a hole", starts.every((start) => start?.y === 64), JSON.stringify(starts));

  // ladders and vines
  const ladder = (x: number, z: number, y0: number, y1: number, facing: string): Cell[] => Array.from({ length: y1 - y0 + 1 }, (_, i) => [x, y0 + i, z, facing === "vine" ? "vine[east=true]" : `ladder[facing=${facing}]`]);
  climbs("onto a ladder over a gap of 2", [...run, ...wall(4, 6), ...ladder(3, 0, 0, 5, "west")], [0, 0, 0], [3, 1, 0], { grab: true });
  climbs("onto vines over a gap of 2", [...run, ...wall(4, 6), ...ladder(3, 0, 0, 5, "vine")], [0, 0, 0], [3, 1, 0], { grab: true });
  climbs("onto vines that go on below their wall", [...run, ...wall(4, 6), ...ladder(3, 0, -14, 5, "vine")], [0, 0, 0], [3, 1, 0], { grab: true });
  assert("no jump onto vines that hang in the air", !solve([...run, ...ladder(3, 0, 0, 5, "vine")], [0, 0, 0], [3, 1, 0], { grab: true }).plan);
  climbs("from one ladder to the next on the same wall", [...wall(1, 9, 0, 2), ...ladder(0, 0, -1, 4, "west"), ...ladder(0, 2, 0, 8, "west")], [0, 4, 0], [0, 3, 2], { hanging: true, grab: true });
  climbs("from a ladder to the one facing it", [...wall(1, 9), ...wall(-3, 9), ...ladder(0, 0, -1, 4, "west"), ...ladder(-2, 0, 0, 8, "east")], [0, 4, 0], [-2, 3, 0], { hanging: true, grab: true });
  lands("off a ladder onto a block beside it", [...wall(1, 9), ...ladder(0, 0, -1, 6, "west"), [-2, 3, 0], [-3, 3, 0]], [0, 5, 0], [-2, 4, 0], { x: [-3, -1], y: 4 }, { hanging: true });

  // a run that would carry the bot past the next step of a stair, caught at the lip and in the air
  {
    const steps: Cell[] = [...row(-2, 0), [2, 0, 0, "birch_stairs[facing=east]"], [4, 1, 0, "birch_stairs[facing=east]"], ...far(8, 2)];
    const at = (y: number) => ({ x: 4.625, y: 64 + y, z: 0.5 });
    const lip: Moving = { pos: { x: 2.973, y: 65, z: 0.5 }, vel: { x: 0.259, y: -0.0784, z: 0 }, yaw: -Math.PI / 2, onGround: true };
    const over: Moving = { pos: { x: 4.3, y: 66.9, z: 0.5 }, vel: { x: 0.27, y: 0, z: 0 }, yaw: -Math.PI / 2, onGround: false };
    for (const [name, from, jump] of [["at the lip", lip, true], ["in the air", over, false]] as const) {
      const bot = botIn(steps, [2.5, 1, 0.5]);
      const solver = new JumpSolver(bot as never, from.pos);
      assert(`a running jump that misses is noticed ${name}`, [true, false].every((letGo) => solver.comesDown(from, at(2), { jump, sprint: true }, letGo) === null));
      const plan = solver.solveMoving(from, at(2));
      const r = plan && replay(bot, plan, false, from);
      assert(`and has a better one ${name}`, r !== null && r.ground && Math.abs(r.y - 2) < 0.01 && r.x > 3.7 && r.x < 5.3 && r.fair && r.off < 1e-9, JSON.stringify(r));
    }
    const calm: Moving = { ...lip, pos: { x: 2.3, y: 65, z: 0.5 }, vel: { x: 0.05, y: -0.0784, z: 0 } };
    const solver = new JumpSolver(botIn(steps, [2.5, 1, 0.5]) as never, calm.pos);
    const down = solver.comesDown(calm, at(2), { jump: true, sprint: true }, true);
    assert("one that lands is left alone", down !== null && Math.abs(down.y - 66) < 0.01, JSON.stringify(down));
    // the way changed in the middle of the jump: the keys are up already, long before the landing
    const middle: Moving = { pos: { x: 2.043, y: 65.001, z: 0.5 }, vel: { x: 0.216, y: 0.165, z: 0 }, yaw: -Math.PI / 2, onGround: false };
    const ground: Cell[] = [...row(-4, 0), ...far(4, -2)];
    const back = { x: 4.5, y: 63, z: 0.5 };
    const flight = new JumpSolver(botIn(ground, [0.5, 0, 0.5]) as never, middle.pos);
    assert(
      "a jump whose keys were let go halfway does not count as one that lands",
      flight.comesDown(middle, back, { jump: false, sprint: true }, false) !== null && flight.comesDown(middle, back, { jump: false, sprint: true }, true) === null
    );
    const rest = flight.solveMoving(middle, back);
    const r = rest && replay(botIn(ground, [0.5, 0, 0.5]), rest, false, middle);
    assert("and is flown to its end", r !== null && r.ground && Math.abs(r.y + 1) < 0.01 && r.x > 3.7 && r.fair && r.off < 1e-9, JSON.stringify(r));
  }

  // what no player can jump is not offered
  refuses("no gap of 5 on the level", [...row(-9, 0), ...far(6)], [0, 0, 0], [6, 0, 0]);
  refuses("no gap of 4 and up 1", [...row(-9, 0), ...far(5, 0)], [0, 0, 0], [5, 1, 0]);
  {
    const beyond = (cells: Cell[], from: [number, number, number], to: [number, number, number]) => new JumpSolver(botIn(cells, from) as never, { x: 0, y: 64, z: 0 }).outOfReach({ x: from[0], y: from[1] + 64.001, z: from[2] }, { x: to[0], y: to[1] + 64, z: to[2] });
    assert("a gap of 5, and one of 4 up 1, is out of any player's reach", beyond([...row(-9, 0), ...far(6)], [0.5, 0, 0.5], [6, 0, 0]) && beyond([...row(-9, 0), ...far(5, 0)], [0.5, 0, 0.5], [5, 1, 0]));
    assert("a gap of 4, of 5 down 1, and of 5 on ice are not", !beyond([...row(-9, 0), ...far(5)], [0.5, 0, 0.5], [5, 0, 0]) && !beyond([...row(-9, 0), ...far(6, -2)], [0.5, 0, 0.5], [6, -1, 0]) && !beyond([...row(-9, 0, -1, 0, "packed_ice"), ...far(6)], [0.5, 0, 0.5], [6, 0, 0]));
  }
  refuses("no neo round 4 blocks", [...row(-9, 0), ...wall(1), ...wall(2), ...wall(3), ...wall(4), ...far(5)], [0, 0, 0], [5, 0, 0]);
  refuses("nothing 2 up", [...run, ...far(2, 1)], [0, 0, 0], [2, 2, 0]);
  if (want.jointStop) {
    strength = 0.56;
    lands("2 up when the server lets it jump higher", [...run, ...far(2, 1)], [0, 0, 0], [2, 2, 0], { x: [2, 8], y: 2 });
    strength = 0;
  }
  if (rules.slowsOnSoftGround) {
    // the bot can go down to that at any time: what it is offered then has to work at a walk
    hungry = true;
    assert("a bot too hungry to sprint knows it", !canSprint(botIn(run, [0.5, 0, 0.5]) as never));
    lands("a gap of 1 for a bot too hungry to sprint", [...run, ...far(2)], [0, 0, 0], [2, 0, 0], { x: [2, 8], y: 0 });
    refuses("no gap of 4 for it", [...run, ...far(5)], [0, 0, 0], [5, 0, 0]);
    hungry = false;
  }
  assert("a fed one can", canSprint(botIn(run, [0.5, 0, 0.5]) as never));
  refuses("not through a closed wall", [...run, ...wall(1, 6, -6, 6), ...far(2)], [0, 0, 0], [2, 0, 0]);
  refuses("a wide ceiling two high stops a gap of 3", [...row(-9, 0), ...far(4), ...[-2, -1, 0, 1, 2].flatMap((z) => row(-9, 10, 2, z))], [0, 0, 0], [4, 0, 0]);

}

/** Gives the bot keys, and a step of the game with them. */
function alive(bot: ReturnType<typeof botIn>) {
  const keys: Record<string, boolean> = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const live = bot as unknown as EventEmitter & {
    entity: { position: Vec3; yaw: number; onGround: boolean; velocity: Vec3 };
    jumpQueued: boolean;
    physics: { simulatePlayer(s: unknown, w: unknown): void };
    setControlState(k: string, v: boolean): void;
    getControlState(k: string): boolean;
    clearControlStates(): void;
  };
  Object.assign(bot, {
    controlState: keys,
    getControlState: (k: string) => keys[k] ?? false,
    setControlState: (k: string, v: boolean) => {
      if (k === "jump" && v && !keys[k]) live.jumpQueued = true;
      keys[k] = v;
    },
    clearControlStates: () => Object.keys(keys).forEach((k) => (keys[k] = false)),
    look: async (yaw: number) => void (live.entity.yaw = yaw),
    lookAt: async (p: Vec3) => void (live.entity.yaw = Math.atan2(live.entity.position.x - p.x, live.entity.position.z - p.z)),
    waitForTicks: (n: number) =>
      new Promise<void>((go) => {
        const each = () => {
          if (--n > 0) return;
          live.removeListener("physicsTick", each);
          go();
        };
        live.on("physicsTick", each);
      })
  });
  const tick = () => {
    const s = new PlayerState(bot, { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, ...keys });
    live.physics.simulatePlayer(s, bot.world);
    s.apply(bot);
    (bot.lastStep as { sneak: boolean }).sneak = s.control.sneak;
  };
  return { live, tick };
}

/**
 * Take a jump with the runner, tick by tick as the game does it. `hit` may move the bot after a tick.
 * `burst`: ticks that come at once now and then, as on a busy computer; `idle`: ticks of standing there first.
 */
async function take(cells: Cell[], from: [number, number, number], to: [number, number, number], hit: (bot: ReturnType<typeof botIn>, tick: number, plan: JumpPlan) => void = () => {}, burst = 1, idle = 2) {
  const { bot, plan } = solve(cells, from, to);
  const { live, tick } = alive(bot);
  Object.assign(bot.entity.position, plan!.start);
  for (let i = 0; i < idle; i++) tick();
  let result: { landed: boolean } | null = null;
  const run = playPlan(bot as never, plan!, new JumpSolver(bot as never, plan!.start), { cancelled: () => false }).then((r) => (result = r));
  for (let t = 0; t < 200 && !result; t++) {
    tick();
    hit(bot, t, plan!);
    live.emit("physicsTick");
    if (t % burst === burst - 1) await new Promise((next) => setImmediate(next));
  }
  await run;
  return result!;
}

async function main() {
  plans("1.15.2", { slowsOnSoftGround: false, slowsPerBlock: false, jointStop: false, gripsAtEdge: false, keepsGround: false }, true);
  plans("1.14.4", { slowsOnSoftGround: true, slowsPerBlock: true, jointStop: false, gripsAtEdge: true, keepsGround: false });
  plans("1.21.4", { slowsOnSoftGround: true, slowsPerBlock: false, jointStop: false, gripsAtEdge: true, keepsGround: true });
  plans("1.21.11", { slowsOnSoftGround: true, slowsPerBlock: false, jointStop: true, gripsAtEdge: true, keepsGround: true });

  {
    // one bot that thinks about a hard jump must not hold up the steps and blows of all the others
    const bot = botIn([...row(-9, 0), ...row(5, 10, 0)], [0.5, 0, 0.5]);
    const solver = new JumpSolver(bot as never, { x: 0, y: 64, z: 0 });
    let longest = 0;
    let last = 0;
    for (const work = solver.solve({ x: 0, y: 64, z: 0 }, { x: 5, y: 65, z: 0 }, { effort: 4 }); !work.next().done; last = solver.work) longest = Math.max(longest, solver.work - last);
    assert("a search for a jump that is none pauses all the time", solver.work > 50_000 && longest < 4_000, `${longest} of ${solver.work} steps in one go`);
  }

  // whole ways
  const run = row(-4, 0);
  const far = (x: number, y = -1) => row(x, x + 5, y);
  {
    // two of the walls may be passed in one jump, the last block has no run-up for that
    const chain = route([...run, ...wall(1), [2, -1, 0], ...wall(3), [4, -1, 0], ...wall(5), ...far(6)], [-2.5, 0, 0.5], [8, 0, 0])?.filter((l) => l !== "walk");
    assert("a route round three walls in a row", chain !== undefined && chain.length >= 2 && chain.at(-1)!.endsWith(">6,0"), String(chain));
    const pads = route([...run, [3, -1, 1], [6, 0, 0], ...far(9)], [-2.5, 0, 0.5], [11, 0, 0]);
    assert("a route over single blocks", pads?.filter((l) => l !== "walk").length === 3, String(pads));
    const climb = route([...run, ...wall(4, 4), ...Array.from({ length: 5 }, (_, i): Cell => [3, i, 0, "vine[east=true]"]), ...row(5, 8, 4)], [-2.5, 0, 0.5], [6, 5, 0]);
    assert("a route up vines behind a gap", climb?.filter((l) => l !== "walk").length === 1 && climb.at(-1) === "walk", String(climb));
    assert("walking alone needs no jump", route(row(-4, 8), [-2.5, 0, 0.5], [6, 0, 0])?.every((l) => l === "walk") === true);
    assert("a goal nothing leads to has no route", route([...run, ...far(12)], [-2.5, 0, 0.5], [14, 0, 0]) === null);
    // a jump of 1.25 up and 8 down falls 9.25: that costs 7 points
    const down = (falls: number, health: number, maxDrop?: number) => {
      const steps = Array.from({ length: falls }, (_, i) => row(3 + 5 * i, i === falls - 1 ? 9 + 5 * i : 5 + 5 * i, -9 - 8 * i)).flat();
      return route([...run, ...steps], [-2.5, 0, 0.5], [2 + 5 * falls, -8 * falls, 0], 3, health, maxDrop)?.filter((l) => l !== "walk").length ?? 0;
    };
    assert("a jump 8 down with health for it", down(1, 20) === 1 && down(1, 13) === 1);
    assert("no jump 8 down that leaves less than 6 points", down(1, 12.9) === 0 && down(1, 5) === 0 && down(1, 1) === 0);
    assert("the falls of a route add up", down(2, 20) === 2 && down(2, 19) === 0 && down(3, 20) === 0);
    assert("no jump deeper than the walking moves may step down", down(1, 20, 7) === 0);
    const steps = [...run, [2, -2, 1] as Cell, ...far(4, -3)];
    const jumpsDown = (health: number) => route(steps, [-2.5, 0, 0.5], [6, -2, 0], 3, health)?.filter((l) => l !== "walk");
    assert("a hurt bot goes down in small jumps instead", jumpsDown(20)?.length === 1 && jumpsDown(5)?.length === 2, `${jumpsDown(20)} / ${jumpsDown(5)}`);
    assert("the longest gap is the bot's own setting", route([...run, ...far(5)], [-2.5, 0, 0.5], [7, 0, 0], 3) === null && route([...run, ...far(5)], [-2.5, 0, 0.5], [7, 0, 0], 4) !== null);
  }

  {
    const at = (cells: Record<string, number[][]>) => ({ getBlock: (n: { x: number; y: number; z: number }, dx: number, dy: number, dz: number) => ({ shapes: cells[`${n.x + dx},${n.y + dy},${n.z + dz}`] ?? [] }) });
    const full = [[0, 0, 0, 1, 1, 1]];
    const pane = [[0.4375, 0, 0.4375, 0.5625, 1, 0.5625]];
    const node = { x: 0, y: 5, z: 0 };
    const hops = () => [{ x: 3, y: 5, z: 0, parkour: true, cost: 1 }, { x: 1, y: 5, z: 0, cost: 1 }];
    const onto = hops();
    pruneJumpsOnThinTops(at({ "0,4,0": full, "3,4,0": pane }), node as never, onto);
    assert("pathfinder does not sprint-jump at a single pane", onto.length === 1 && !("parkour" in onto[0]!));
    const plain = hops();
    pruneJumpsOnThinTops(at({ "0,4,0": full, "3,4,0": full }), node as never, plain);
    assert("jumps between whole blocks stay", plain.length === 2);
    const bridge = (under: number[][], dx: number, dz: number) => {
      const steps = [{ x: dx, y: 5, z: dz, toPlace: [{ x: 0, y: 4, z: 0, dx, dy: 0, dz }] }];
      pruneBridgesFromThinTops(at({ "0,4,0": under }), node as never, steps);
      return steps.length;
    };
    const stair = [[0, 0, 0, 1, 0.5, 1], [0, 0.5, 0, 1, 1, 0.5]];
    assert("no bridge begins at the low side of a stair, where the bot stands in the way of its block", bridge(stair, 0, 1) === 0);
    assert("one does at its high side, across it, and from a whole block", bridge(stair, 0, -1) + bridge(stair, 1, 0) + bridge(full, 0, 1) === 3);
  }

  {
    /** the sides on which a bot with blocks may put one against what it stands on */
    const sides = (...under: Cell[]) => {
      const bot = botIn([...under, ...row(3, 9)], [0.5, 0, 0.5]);
      pathfinder(bot as never);
      const walk = new Movements(bot as never);
      patchMovementsForTurningLadders(walk);
      return (walk.getNeighbors({ x: 0, y: 64, z: 0, remainingBlocks: 8 } as never) as unknown as Array<{ toPlace: Array<{ x: number; y: number; z: number; dx: number; dy: number; dz: number }> }>)
        .flatMap((n) => n.toPlace.filter((p) => p.dy === 0 && p.x === 0 && p.y === 63 && p.z === 0).map((p) => `${p.dx},${p.dz}`))
        .filter((side, i, all) => all.indexOf(side) === i)
        .sort()
        .join(" ");
    };
    const all = "-1,0 0,-1 0,1 1,0";
    const wide = ["stone", "soul_sand", "chest", "farmland"].map((name) => sides([0, -1, 0, name]));
    assert("a bridge begins on every side of a block", wide.every((s) => s === all), wide.join(" | "));
    const thin = ["glass_pane", "oak_fence", "cobblestone_wall[up=true]", "end_rod[facing=up]"].map((name) => sides([0, -1, 0, name]));
    assert("but not on the thin top of a pane, a post or a rod, where the bot cannot creep out far enough", thin.every((s) => s === ""), thin.join(" | "));
  }

  {
    // a pole with something to climb on its east side; a block put down beside the feet hangs on the cell below them
    const beside = (climb: string, feet: number) => {
      const pole = Array.from({ length: 7 }, (_, y): Cell => [0, y - 1, 0]);
      const rungs = Array.from({ length: 4 }, (_, y): Cell => [1, y, 0, climb]);
      const bot = botIn([...pole, ...rungs, ...[-1, 0, 1].flatMap((z) => row(1, 3, -1, z))], [1.5, feet, 0.5]);
      pathfinder(bot as never);
      const walk = new Movements(bot as never);
      walk.allow1by1towers = false;
      walk.climbables.add(registry.blocksByName.vine.id);
      patchMovementsForTurningLadders(walk);
      const from = { x: 1, y: 64 + feet, z: 0, remainingBlocks: 8 };
      return (walk.getNeighbors(from as never) as unknown as Array<{ toPlace: Array<{ x: number; y: number; z: number; dy: number }> }>)
        .filter((n) => n.toPlace.some((p) => p.dy === 0 && p.x === 1 && p.y === from.y - 1 && p.z === 0)).length;
    };
    const ladder = "ladder[facing=east]";
    const vine = "vine[west=true]";
    assert("no block is put down beside the feet from a rung in the air", beside(ladder, 2) === 0 && beside(vine, 2) === 0);
    assert("from the end of a ladder it is, from the end of vines not", beside(ladder, 4) > 0 && beside(vine, 4) === 0);
  }

  {
    const lower = [...run, ...row(3, 9, -9)];
    const stop = (bot: ReturnType<typeof botIn>) => (bot as unknown as { entity: { velocity: Vec3 } }).entity.velocity.set(0, -0.0784, 0);
    assert("a planned jump lands", (await take(lower, [0, 0, 0], [3, -8, 0])).landed);
    assert("and also when the fall hurts and the server stops the bot", (await take(lower, [0, 0, 0], [3, -8, 0], (bot, t, plan) => t === plan.landTick + 1 && stop(bot))).landed);
    const slime = [...row(-4, 0, -1, 0, "slime_block"), ...far(4)];
    const offSlime = await Promise.all([1, 2, 3].flatMap((burst) => [2, 3].map((idle) => take(slime, [0, 0, 0], [4, 0, 0], undefined, burst, idle))));
    assert("off slime, whichever tick it begins in and however the ticks come", offSlime.every((r) => r.landed), offSlime.map((r) => r.landed).join());
    assert("but not when it is stopped in the air", !(await take(lower, [0, 0, 0], [3, -8, 0], (bot, t, plan) => t === plan.jumpTick + 4 && stop(bot))).landed);
  }

  {
    /** a bot that comes down running on a single block and loses its path there */
    const afterLanding = (stop: (bot: ReturnType<typeof botIn>) => void) => {
      const bot = botIn([[0, -1, 0]], [0.8, 0, 0.5]);
      const { live, tick } = alive(bot);
      live.entity.velocity.set(0.28, -0.0784, 0);
      stop(bot);
      for (let t = 0; t < 30; t++) {
        tick();
        live.emit("physicsTick");
      }
      return { y: live.entity.position.y - 64, crouched: live.getControlState("sneak"), listeners: live.listenerCount("physicsTick") };
    };
    const slid = afterLanding((bot) => (bot as never as { clearControlStates(): void }).clearControlStates());
    const held = afterLanding((bot) => dropPath(bot as never, { path: [1] }));
    assert("a dropped path does not let the bot slide off a single block", slid.y < -1 && held.y === 0 && !held.crouched && held.listeners === 0, JSON.stringify([slid, held]));
  }

  {
    const bot = botIn(row(-2, 2), [0.5, 0, 0.5]);
    const { live, tick } = alive(bot);
    pathfinder(bot as never);
    installParkourKick({ bot, status: "online", controlEpoch: 0 } as never);
    for (let i = 0; i < 3; i++) tick();
    live.setControlState("jump", true);
    live.clearControlStates();
    tick();
    const stopped = live.entity.position.y;
    live.setControlState("jump", true);
    live.setControlState("jump", false);
    tick();
    assert("a stop also forgets a jump that was only just pressed, a tap still jumps", stopped === 64 && live.entity.position.y > 64.3, `${stopped} ${live.entity.position.y}`);
  }

  /** Where the server checks every step, a stop does not take the speed away. */
  const keepSpeed = (live: ReturnType<typeof alive>["live"]) => {
    const clear = live.clearControlStates.bind(live);
    let was: readonly [number, number, number, number] | null = null;
    live.clearControlStates = () => {
      clear();
      const { position: p, velocity: v } = live.entity;
      was ??= [p.x, p.z, v.x, v.z];
      queueMicrotask(() => {
        if (was && !v.x && !v.z && Math.hypot(p.x - was[0], p.z - was[1]) < 0.75) [p.x, p.z, v.x, v.z] = was;
        was = null;
      });
    };
  };

  {
    // where the server checks every step nothing takes the speed of the jump away when the walk is over
    const letGo = (cells: Cell[]) => {
      const bot = botIn(cells, [0.15, 0.9, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      installParkourKick({ bot, status: "online", controlEpoch: 0 } as never);
      Object.assign(live.entity, { onGround: false, velocity: new Vec3(0.26, -0.15, 0) });
      live.clearControlStates();
      let crouched = 0;
      for (let t = 0; t < 40; t++) {
        tick();
        live.emit("physicsTick");
        if (live.getControlState("sneak")) crouched++;
      }
      return { y: live.entity.position.y - 64, crouched, still: live.getControlState("sneak") };
    };
    const small = letGo([[0, -1, 0]]);
    const wide = letGo(row(-3, 6));
    assert("a bot whose walk ends in the air stays on the single block it lands on", small.y === 0 && small.crouched > 0 && !small.still, JSON.stringify(small));
    assert("and does not crouch where it has room", wide.y === 0 && wide.crouched === 0, JSON.stringify(wide));
    // searches that find nothing stop it, and the end of the task does so again: once in each of the next steps
    const ends = ["packed_ice", "blue_ice"].map((ice) => {
      const bot = botIn(row(-12, 0, -1, 0, ice), [0.3, 0, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      installParkourKick({ bot, status: "online", controlEpoch: 0 } as never);
      live.entity.velocity.set(0.24, -0.0784, 0);
      dropPath(bot as never, { path: [1] });
      for (let t = 0; t < 60; t++) {
        if (t < 8) live.clearControlStates();
        tick();
        live.emit("physicsTick");
      }
      const { x, y } = live.entity.position;
      return [x, y, live.getControlState("sneak")] as const;
    });
    assert("a bot that is stopped again and again on ice does not slide over its end", ends.every(([x, y, crouched]) => y === 64 && x > 0.5 && x < 1.3 && !crouched), JSON.stringify(ends));
    // it leans out as far as it can, and with the last bit of its speed it would be over the edge
    const leans = [0.0031, 0.0035, 0.005].map((v) => {
      const bot = botIn(row(-12, 0, -1, 0, "ice"), [1.299, 0, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      installParkourKick({ bot, status: "online", controlEpoch: 0 } as never);
      live.entity.velocity.set(v, -0.0784, 0);
      live.setControlState("sneak", true);
      live.clearControlStates();
      for (let t = 0; t < 60; t++) {
        tick();
        live.emit("physicsTick");
      }
      return [live.entity.position.y, live.getControlState("sneak")] as const;
    });
    assert("nor one that leans over that end and is almost at a stand", leans.every(([y, crouched]) => y === 64 && !crouched), JSON.stringify(leans));
    // it arrives in full run and nobody asks for anything more; then somebody stops it where it hangs over the edge
    const last = [];
    for (const [ice, again] of [["packed_ice", -1], ["packed_ice", 34], ["blue_ice", -1], ["blue_ice", 34]] as const) {
      const bot = botIn(row(-12, 0, -1, 0, ice), [-10.5, 0, 0.5]);
      const { live, tick } = alive(bot);
      keepSpeed(live);
      pathfinder(bot as never);
      installParkourKick({ bot, status: "online", controlEpoch: 0 } as never);
      live.pathfinder.setMovements(new Movements(bot as never));
      live.pathfinder.setGoal(new goals.GoalBlock(0, 64, 0));
      let after = 0;
      for (let t = 0; t < 400 && after < 90; t++) {
        tick();
        live.emit("physicsTick");
        if (after || !live.pathfinder.goal) after++;
        await null;
        if (after === again) {
          live.pathfinder.setGoal(null);
          live.entity.velocity.set(0, live.entity.velocity.y, 0);
          live.clearControlStates();
          await null;
        }
      }
      last.push([after, +live.entity.position.x.toFixed(2), live.entity.position.y - 64, live.getControlState("sneak")]);
    }
    assert("nor one whose walk ended there, whoever stops it", last.every(([after, x, y, crouched]) => after === 90 && Number(x) > 0.5 && y === 0 && !crouched), JSON.stringify(last));
  }

  {
    /** runs a movement of the runner to its end, with what the keys were in each step */
    const run = async (cells: Cell[], at: [number, number, number], vx: number, move: (bot: ReturnType<typeof botIn>) => Promise<unknown>) => {
      const bot = botIn(cells, at);
      const { live, tick } = alive(bot);
      live.entity.velocity.x = vx;
      Object.assign(bot, { pathfinder: { setGoal: () => live.clearControlStates() } });
      const keys: string[] = [];
      let done = false;
      const moving = move(bot).then(() => (done = true));
      for (let t = 0; t < 300 && !done; t++) {
        tick();
        keys.push((live.getControlState("forward") ? "f" : "") + (live.getControlState("sneak") ? "c" : ""));
        live.emit("physicsTick");
        await new Promise((next) => (done || t % 60 !== 59 ? setImmediate(next) : setTimeout(next, 150)));
      }
      await moving;
      return { x: live.entity.position.x, y: live.entity.position.y - 64, keys };
    };
    const ice = await run(row(-9, 0, -1, 0, "packed_ice"), [0.3, 0, 0.5], 0.237, (bot) => halt(bot as never, { cancelled: () => false }));
    assert("a bot that comes running on ice stops before the edge", ice.y === 0 && ice.x > 1 && ice.x < 1.3 && ice.keys.at(-1) === "", `${ice.x} ${ice.y}`);
    const walk = await run(row(-9, 0), [-3.5, 0, 0.5], 0, (bot) => standAt(bot as never, new JumpSolver(bot as never, { x: 0, y: 64, z: 0 }), { x: 0.71, y: 64, z: 0.43 }, { cancelled: () => false }));
    const changes = walk.keys.filter((k, i) => i > 0 && k.includes("c") !== walk.keys[i - 1]!.includes("c"));
    assert("a walk to an exact spot ends there", Math.abs(walk.x - 0.71) < 0.004, String(walk.x));
    assert("the crouch key changes only in a step without walking", changes.length >= 2 && walk.keys.includes("f") && walk.keys.includes("fc") && changes.every((k) => !k.includes("f")), walk.keys.join());
    // the older long jump moves its start back by a few hundredths of a block
    const east = { ux: 1, uz: 0 };
    let shifts: number[] = [];
    const back = await run(row(-9, 0), [0.5, 0, 0.5], 0, async (bot) => {
      bot.entity.yaw = -Math.PI / 2;
      await sneakBack(bot as never, east, 0.08, { cancelled: false } as never);
      const crouching = planBackShift(bot as never, east);
      (bot.lastStep as { sneak: boolean }).sneak = false;
      shifts = [crouching, planBackShift(bot as never, east)];
    });
    assert("a small step back is a small one", back.x < 0.44 && back.x > 0.34, String(back.x));
    assert("and the run is planned as it will be, standing up", shifts[0] === shifts[1], shifts.join());
    // no room behind the bot: half a second and no more
    const walled = [...row(0, 6), [-1, 0, 0], [-1, 1, 0], [6, 0, 0], [6, 1, 0]] as Cell[];
    let room: boolean | undefined;
    const against = await run(walled, [0.3, 0, 0.5], 0, async (bot) => {
      bot.entity.yaw = -Math.PI / 2;
      room = await sneakBack(bot as never, east, 0.3, { cancelled: false } as never);
    });
    assert("a step back against a wall is given up at once", room === false && against.keys.length <= 10, `${room} ${against.keys.length}`);
    let off = 0;
    const barred = await run(walled, [4.2, 0, 0.5], 0, async (bot) => {
      off = await standAt(bot as never, new JumpSolver(bot as never, { x: 4, y: 64, z: 0 }), { x: 6.5, y: 64, z: 0.5 }, { cancelled: () => false });
    });
    assert("and so is a walk to a spot that something stands in front of", off > 0.7 && barred.x > 5.6 && barred.keys.length < 60 && barred.keys.at(-1) === "", `${off} ${barred.x} ${barred.keys.length}`);
    // vines that hang down to the ground, as in a jungle: a crouch holds on to them
    const grown: Cell[] = [...row(-3, 6), ...[0, 1, 2].flatMap((y): Cell[] => [[1, y, -1], [1, y, 0, "vine[north=true]"]])];
    const among = [];
    for (const [x, to] of [[1.44, 1.91], [1.9, 1.6], [0.6, 1.3], [1.7, 2.4], [0.4, 2.6]] as const) {
      let left = 9;
      const { keys } = await run(grown, [x, 0, 0.58], 0, async (bot) => {
        left = await standAt(bot as never, new JumpSolver(bot as never, { x: Math.floor(x), y: 64, z: 0 }), { x: to, y: 64, z: 0.5 }, { cancelled: () => false }, 0.02);
      });
      among.push([left, keys.length]);
    }
    assert("nor does it hang in vines on the way", among.every(([left, steps]) => left! < 0.05 && steps! < 80), JSON.stringify(among));
    // the crouch holds it back short of the spot, and on ice it still has the speed it pushed with
    const leaning = [];
    for (const [x, z, to] of [[0.699999988079071, 1.037852831250079, 1.2850000119209293], [0.7, 1.0379, 1.33]] as const) {
      const { y, keys } = await run([[0, -1, 0, "blue_ice"]], [x, 0, z], 0, (bot) => standAt(bot as never, new JumpSolver(bot as never, { x: 0, y: 64, z: 0 }), { x: 0.5, y: 64, z: to }, { cancelled: () => false }, 0.02));
      leaning.push([y, keys.at(-1)]);
    }
    assert("a bot held back at the edge of ice does not slip off as it stands up", leaning.every(([y, key]) => y === 0 && key === ""), JSON.stringify(leaning));
  }

  {
    // the whole jump with the bot's own settings, from a platform round a pillar onto the next one
    const neo = [...run, ...wall(1), ...far(2)];
    const jump = async (movement: Record<string, unknown>, way: "jump" | "route" | "straight", cells = neo, meal = 0) => {
      const bot = botIn(cells, [-1.5, 0, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      const quiet = () => {};
      const instance = { bot, status: "online", controlEpoch: 0, config: { movement }, getLogger: () => ({ debug: quiet, info: quiet, warn: quiet }) } as never;
      const walk = new Movements(bot as never);
      walk.canDig = false;
      walk.allowParkour = false;
      walk.scafoldingBlocks = [];
      walk.allow1by1towers = false;
      (bot as unknown as { pathfinder: { setMovements(m: unknown): void } }).pathfinder.setMovements(walk);
      const token = { cancelled: false } as never;
      let result: boolean | "none" | null | undefined;
      let keys = 0;
      bot.usingHeldItem = eating = meal > 0;
      const work = (way === "straight" ? executeGapJump(instance, { x: 4, y: 64, z: 0 }, 3, token) : way === "jump" ? takePlannedJump(instance, { x: 2, y: 64, z: 0 }, token) : travelByJumps(instance, new goals.GoalNear(4, 64, 0, 3), token, { walkingMoves: () => walk, walkTo: async () => {} })).then((r) => (result = r));
      for (let t = 0; t < 1500 && result === undefined; t++) {
        if (t === meal) bot.usingHeldItem = eating = false;
        tick();
        if (["forward", "back", "jump"].some((k) => live.getControlState(k))) keys++;
        live.emit("physicsTick");
        // the straight sprint jump goes by the clock
        await new Promise((next) => (way === "straight" ? setTimeout(next, 45) : t % 40 !== 39 ? setImmediate(next) : setTimeout(next, 60)));
      }
      await work;
      return { result, keys, x: live.entity.position.x, y: live.entity.position.y - 64 };
    };
    for (const way of ["jump", "route"] as const) {
      const on = await jump({}, way);
      assert(`a neo from the first look to the landing, as a ${way}`, on.result === true && on.x > 1.7 && on.y === 0, JSON.stringify(on));
      if (way === "route") {
        const after = await jump({}, way, neo, 30);
        assert("also asked for during a meal, once that is over", after.result === true && after.x > 1.7 && after.y === 0, JSON.stringify(after));
      }
      const off = await Promise.all([{ allowParkour: false }, { parkourSprint: false }, { allowSprint: false }].map((m) => jump(m, way)));
      hungry = true;
      off.push(await jump({}, way));
      hungry = false;
      const none = await jump({}, way, [...run, ...wall(1, 5, -5, 5), ...far(2)]);
      assert("no key pressed where there is no way", (way === "jump" ? none.result === "none" : none.result === false) && none.keys === 0 && none.x === -1.5, JSON.stringify(none));
      assert("and nothing at all with parkour, long jumps or sprinting switched off, or too hungry to sprint", off.every((r) => !r.result && r.keys === 0 && r.x === -1.5), JSON.stringify(off));
    }
    // the straight sprint jump over a gap of 3, which a bot at a walk misses by a little
    const gap = [...run, ...far(4)];
    const fed = await jump({}, "straight", gap);
    assert("a gap of 3 straight ahead", fed.result === true && fed.x > 3.7 && fed.y === 0, JSON.stringify(fed));
    const after = await jump({}, "straight", gap, 30);
    assert("also asked for during a meal, once that is over", after.result === true && after.x > 3.7 && after.y === 0, JSON.stringify(after));
    hungry = true;
    const weak = await jump({}, "straight", gap);
    hungry = false;
    assert("not tried by a bot too hungry to sprint", weak.result === false && weak.y === 0 && weak.x < 1.3, JSON.stringify(weak));
    const shut = await jump({}, "straight", [...gap, ...wall(2, 5, -5, 5)]);
    assert("nor through a wall", shut.result === false && shut.y === 0 && shut.x < 1.3, JSON.stringify(shut));
  }

  {
    // The same jump on a busy computer, where the steps come three at a time.
    const busy = async (cells: Cell[], landing: { x: number; y: number; z: number }, gap: number, shift: number, x = -1.5, vx = 0, burst = 3) => {
      const bot = botIn(cells, [x, 0, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      const quiet = () => {};
      const instance = { bot, status: "online", controlEpoch: 0, config: { movement: {} }, getLogger: () => ({ debug: quiet, info: quiet, warn: quiet }) } as never;
      installParkourKick(instance);
      live.pathfinder.setMovements(new Movements(bot as never));
      live.entity.velocity.set(vx, -0.0784, 0);
      live.setControlState("sneak", vx > 0);
      const time = ownClock();
      let result: boolean | undefined;
      const work = executeGapJump(instance, landing, gap, { cancelled: false } as never).then((r) => (result = r));
      for (let t = shift; t < 400 && result === undefined && live.entity.position.y > 50; t++) {
        tick();
        live.emit("physicsTick");
        if (t % burst !== burst - 1) continue;
        time.pass(50 * burst);
        for (let i = 0; i < 3; i++) await new Promise((next) => setImmediate(next));
      }
      if (result !== undefined) await work;
      time.end();
      return [result, +live.entity.position.x.toFixed(2), +(live.entity.position.y - 64).toFixed(2)];
    };
    const tries = [];
    for (const shift of [0, 1, 2]) {
      tries.push(await busy([...run, ...row(3, 5, -2)], { x: 3, y: 63, z: 0 }, 2, shift), await busy([...run, ...row(2, 6, -4)], { x: 2, y: 61, z: 0 }, 1, shift));
      tries.push(await busy([...run, [4, -1, 0, "stone_slab[type=bottom]"]], { x: 4, y: 63, z: 0 }, 3, shift));
    }
    assert("a jump down or onto a slab lands on a busy computer too", tries.every(([landed]) => landed), JSON.stringify(tries));
    // crouched it hangs over the edge of the ice, still sliding: that crouch is not let go of before it stands
    const edge = [];
    for (const x of [1.15, 1.2, 1.25, 1.28]) edge.push(await busy([...row(-9, 0, -1, 0, "ice"), ...row(5, 9)], { x: 5, y: 64, z: 0 }, 4, 0, x, 0.04));
    assert("nor does a bot that leans over the edge of ice slip off it as the jump begins", edge.every(([landed]) => landed), JSON.stringify(edge));
    // where it comes down on ice it slides on, over the end of it if nothing holds it
    const slides = [];
    for (const burst of [1, 3]) for (const x of [0.35, 0.4, 0.45]) slides.push(await busy([...run, ...row(2, 4, -2, 0, "blue_ice")], { x: 2, y: 63, z: 0 }, 1, 0, x, 0, burst));
    slides.push(await busy([...row(-5, 0, -1, 0, "ice"), [4, 0, 0, "packed_ice"]], { x: 4, y: 65, z: 0 }, 3, 0, 1.2, 0.04, 1));
    assert("a jump onto ice stays on it, or is not taken", slides.every(([landed, , y]) => (landed ? Math.abs(Number(y)) === 1 : y === 0)), JSON.stringify(slides));
  }

  {
    // The one it follows falls over an edge: the route finder has no way on, and does not let go of the keys.
    const ends = [];
    for (const at of [-3.5, -2.5, -1.6, -1, -0.4]) {
      const bot = botIn(row(-14, 0), [-12.5, 0, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      installParkourKick({ bot, status: "online", controlEpoch: 0 } as never);
      const leader = { isValid: true, position: new Vec3(0.5, 64, 0.5) };
      live.pathfinder.setMovements(new Movements(bot as never));
      live.pathfinder.setGoal(new goals.GoalFollow(leader as never, 1), true);
      let fastest = 0;
      for (let t = 0; t < 160; t++) {
        tick();
        live.emit("physicsTick");
        const { x } = live.entity.position;
        if (x < at) fastest = Math.max(fastest, live.entity.velocity.x);
        else if (leader.position.y > 20) leader.position = new Vec3(2.5, leader.position.y - 3, 0.5);
      }
      ends.push([at, fastest, live.entity.position.y] as const);
    }
    assert("a bot does not run over an edge after somebody who fell", ends.every(([, v, y]) => v > 0.1 && y === 64), JSON.stringify(ends));
  }

  {
    // The route finder takes the block in hand in every step and clicks after that, also when its way is gone by then.
    const bot = botIn(run, [0.5, 0, 0.5]);
    const { live } = alive(bot);
    const clicks: string[] = [];
    Object.assign(bot, { equip: async () => {}, placeBlock: async (_on: unknown, face: string) => void clicks.push(face) });
    pathfinder(bot as never);
    installParkourKick({ bot, status: "online", controlEpoch: 0 } as never);
    const click = runInThisContext("(bot, face) => bot.equip({}, 'hand').then(() => bot.placeBlock({}, face))", { filename: "node_modules/mineflayer-pathfinder/index.js" }) as (bot: unknown, face: string) => Promise<void>;
    await click(bot, "first way");
    const old = click(bot, "given up").catch(() => {});
    live.pathfinder.setGoal(null);
    live.emit("physicsTick"); // on a busy computer the next step comes before anything that waits
    await Promise.all([old, click(bot, "second way")]);
    assert("no block is put down for a way that was given up", clicks.join() === "first way,second way", clicks.join());
  }

  {
    // The player stands where no jump gets: a follower asks for the same few jumps every second.
    const near = [...row(-4, 0), ...row(6, 11)];
    const { live: asker, tick: step } = alive(botIn(near, [-1.5, 0, 0.5]));
    const bot = asker as never as ReturnType<typeof botIn>;
    pathfinder(bot as never);
    const quiet = () => {};
    const instance = { bot, status: "online", controlEpoch: 0, config: { movement: {} }, getLogger: () => ({ debug: quiet, info: quiet, warn: quiet }) } as never;
    // as a server sends it; the physics writes the sprinting into it, and a search leaves it there
    Object.assign(bot.entity, { attributes: { "minecraft:movement_speed": { value: 0.1, modifiers: [] } } });
    const { solve } = JumpSolver.prototype;
    const gaveUp = Object.getOwnPropertyDescriptor(JumpSolver.prototype, "gaveUp")!;
    let searches = 0;
    let atStart = quiet;
    JumpSolver.prototype.solve = function (...a: Parameters<typeof solve>) {
      searches++;
      atStart();
      return solve.apply(this, a);
    };
    const ask = async (token = { cancelled: false }, x = 6) => {
      const before = searches;
      let answer: unknown;
      const work = takePlannedJump(instance, { x, y: 64, z: 0 }, token as never).then((r) => (answer = r));
      for (let t = 0; t < 400 && answer === undefined; t++) {
        step();
        asker.emit("physicsTick");
        await new Promise((next) => setImmediate(next));
      }
      await work;
      return { answer, searches: searches - before };
    };
    const now = Date.now;
    let later = 0;
    Date.now = () => now() + later;
    const off = { cancelled: false };
    atStart = () => (off.cancelled = true);
    const calledOff = await ask(off);
    atStart = quiet;
    const first = await ask();
    assert("a jump whose search was called off is no jump that does not exist", calledOff.answer === false && first.answer === "none" && first.searches === 3, JSON.stringify([calledOff, first]));
    // another item in the hand changes how fast the bot hits, not how far it jumps
    Object.assign(bot.entity.attributes, { "minecraft:attack_speed": { value: 1.6, modifiers: [] } });
    const again = await ask();
    assert("a jump that does not exist is not searched for again", again.answer === "none" && again.searches === 0, JSON.stringify(again));
    const beside = await ask(undefined, 7);
    const beyondThat = await ask(undefined, 9);
    assert("nor one to the block beside it, only one farther on", beside.answer === "none" && beside.searches === 0 && beyondThat.searches === 3, JSON.stringify([beside, beyondThat]));
    Object.assign(bot.entity, { effects: { "2": { id: 2, amplifier: 0, duration: 600 } } });
    const slower = await ask();
    Object.assign(bot.entity, { effects: {}, attributes: { "minecraft:movement_speed": { value: 0.12, modifiers: [] } } });
    const faster = await ask();
    Object.assign(bot.entity, { attributes: { "minecraft:movement_speed": { value: 0.1, modifiers: [] } } });
    later = 61_000;
    const muchLater = await ask();
    assert("until the bot is faster or slower, or a minute has passed", slower.searches === 3 && faster.searches === 3 && muchLater.searches === 3, JSON.stringify([slower, faster, muchLater]));
    const { blockAt } = bot;
    const built = new Blocks([...near, [5, 2, 0]]);
    bot.blockAt = (q: Vec3) => built.at(q);
    const changed = [await ask(), await ask()].map((r) => r.searches);
    bot.blockAt = blockAt;
    assert("or a block there changes", changed.join() === "3,0", changed.join());
    // the search ended because it took too long
    Object.defineProperty(JumpSolver.prototype, "gaveUp", { get: () => true, configurable: true });
    const waits = [];
    for (const wait of [61_000, 9_000, 2_000, 11_000, 10_000]) {
      later += wait;
      waits.push((await ask()).searches);
    }
    assert("a search that gave up is tried again after ten seconds, then after twenty", waits.join() === "3,0,3,0,3", waits.join());
    // the same where a way with jumps is looked for: up over a gap of three, from a single block of soul sand
    const post = new Blocks([[0, -1, 0, "soul_sand"], ...row(4, 11, 0)]);
    bot.blockAt = (q: Vec3) => post.at(q);
    asker.entity.position = new Vec3(0.5, 63.875, 0.5);
    const walk = new Movements(bot as never);
    Object.assign(walk, { canDig: false, allow1by1towers: false, scafoldingBlocks: [], allowParkour: false });
    const round = (x = 8, y = 65) => {
      const before = searches;
      const router = new JumpRouter(bot as never, { walk, goal: new goals.GoalNear(x, y, 0, 1), budgetMs: 5000, maxGap: 4, maxDrop: 3, maxFall: safeFall(20), cancelled: () => false });
      const work = router.search();
      for (;;) {
        const r = work.next();
        if (r.done) return [r.value, searches - before];
      }
    };
    later += 61_000;
    const rounds = [round(), round()];
    // round three blocks from a runway of three: only the thorough look finds that, and it must have its turn again
    const hard = new Blocks([...row(-2, 0), ...wall(1), ...wall(2), ...wall(3), ...far(4)]);
    bot.blockAt = (q: Vec3) => hard.at(q);
    asker.entity.position = new Vec3(-1.5, 64, 0.5);
    const found = [round(6, 64), round(6, 64)].map(([r, n]) => [(r as { cells: string } | null)?.cells, Number(n)] as const);
    assert("a jump that only a thorough look finds is found each time", found.every(([cells]) => cells?.includes("^4,64,0")) && found[1]![1] < found[0]![1], JSON.stringify(found));
    assert("nor is it when a way with jumps is looked for", rounds[0]![0] === null && Number(rounds[0]![1]) > 0 && rounds[1]![0] === null && rounds[1]![1] === 0, JSON.stringify(rounds));
    JumpSolver.prototype.solve = solve;
    Object.defineProperty(JumpSolver.prototype, "gaveUp", gaveUp);
    Date.now = now;
  }

  {
    // The route finder walks along its best guess while it still searches, and jumps. When the search
    // ends without a way in the middle of such a jump, whatever follow does next has to wait for the landing.
    const { prototype: search } = require("mineflayer-pathfinder/lib/astar") as { prototype: { compute(): { status: string } } };
    const compute = search.compute;
    const pad = [-1, 0, 1].flatMap((z) => row(-1, 1, -1, z));
    const beyond: Cell[] = [...pad, [4, -1, 0], [7, -1, 0], [11, -1, 0]];
    const upwards: Cell[] = [...pad, [4, -1, 0], [7, 0, 0], [10, 1, 0]];
    /** `endsInAir`: the step of a jump in which a search ends; the first `early` ones end before the bot moves. */
    const follow = async (cells: Cell[], to: Vec3, endsInAir: number, early: number, gone = false) => {
      const bot = botIn(cells, [0.5, 0, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      const quiet = () => {};
      const player = { position: to, velocity: new Vec3(0, 0, 0), onGround: true, height: 1.8 };
      const players: Record<string, { entity?: typeof player }> = { runner: { entity: player } };
      Object.assign(bot, { players });
      const instance = { bot, status: "online", controlEpoch: 0, config: { movement: { allowPlace: false }, inventory: { bannedItems: [] } }, getLogger: () => ({ debug: quiet, info: quiet, warn: quiet }) } as never;
      const token = { cancelled: false };
      let flying = 0;
      let jumps = 0;
      const searches = new Map<object, number>();
      search.compute = function (this: object) {
        const r = compute.call(this);
        if (r.status !== "noPath") return r;
        const asked = (searches.get(this) ?? 0) + 1;
        searches.set(this, asked);
        return searches.size > early && flying !== endsInAir && asked < 25 ? { ...r, status: "partial" } : r;
      };
      const time = ownClock();
      let ended = false;
      const work = runFollow(instance, "runner", 1, token as never, quiet).catch(quiet).finally(() => (ended = true));
      let low = 64;
      let there = 0;
      for (let t = 0; t < 400 && !ended; t++) {
        tick();
        flying = live.entity.onGround ? 0 : flying + 1;
        if (flying === 1) jumps++;
        low = Math.min(low, live.entity.position.y);
        if (gone && flying === endsInAir) delete players.runner!.entity;
        there = live.entity.position.x > to.x - 0.5 && live.entity.onGround ? there + 1 : 0;
        if (there > 10 || low < 60 || (gone && jumps && t > 200)) token.cancelled = true;
        live.emit("physicsTick");
        time.pass(50);
        for (let i = 0; i < 3; i++) await new Promise((next) => setImmediate(next));
      }
      await work;
      time.end();
      search.compute = compute;
      return { low: low - 64, x: +live.entity.position.x.toFixed(2), jumps, there: there > 10 };
    };
    const floor = [-4, -3, -2, -1, 0, 1, 2, 3, 4].flatMap((z) => row(-6, 20, -7, z));
    const level = new Vec3(11.5, 64, 0.5);
    for (const [name, cells, to] of [
      ["single blocks with nothing", beyond, level],
      ["single blocks with a floor six lower", [...beyond, ...floor], level],
      ["a stair of single blocks with a floor six lower", [...upwards, ...floor], new Vec3(10.5, 66, 0.5)]
    ] as const) {
      const runs = [];
      for (const early of [1, 2]) for (const step of [1, 3, 5]) runs.push(await follow(cells, to, step, early));
      assert(`follow over ${name} below, the search ends in mid-jump`, runs.every((r) => r.low === 0 && r.there), JSON.stringify(runs));
    }
    const lost = [];
    for (const step of [2, 6]) lost.push(await follow([...row(-5, 1), ...row(4, 14)], level, step, 0, true));
    assert("a player who goes out of sight in the middle of a jump does not end the jump", lost.every((r) => r.low === 0 && r.x > 4), JSON.stringify(lost));

    // the end of a walk moves the bot to the middle of the cell its feet are in
    const stopAt = (cells: Cell[]) => {
      const bot = botIn(cells, [1.2, 0, 0.5]);
      alive(bot);
      pathfinder(bot as never);
      installParkourKick({ bot, status: "online", controlEpoch: 0 } as never);
      const pf = (bot as unknown as { pathfinder: { stop(): void; setGoal(g: null): void } }).pathfinder;
      pf.stop();
      pf.setGoal(null);
      return bot.entity.position.x;
    };
    assert("a stop at the edge of a block does not push the bot off it", stopAt([[0, -1, 0]]) === 1.2 && stopAt([[0, -1, 0], [1, -1, 0]]) === 1.5);
  }

  {
    // The player stands where no way leads: on a tower. The searches get rarer, the answer to a change does not.
    const { prototype: search } = require("mineflayer-pathfinder/lib/astar") as { prototype: { compute(): { status: string } } };
    const compute = search.compute;
    const plain = [-3, -2, -1, 0, 1, 2, 3].flatMap((z) => row(-3, 12, -1, z));
    const tower = (high: number) => Array.from({ length: high }, (_, y): Cell => [8, y, 0]);
    let allowPlace = false;
    /** Follows for `secs`; `then` happens at `at` seconds, `off` says how long the bot took to move after it. */
    const below = async (cells: Cell[], high: number, secs: number, at = 99, then?: (bot: ReturnType<typeof botIn>, player: { position: Vec3 }) => void, each?: (now: number, player: { position: Vec3 }) => void) => {
      const bot = botIn(cells, [0.5, 0, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      const player = { position: new Vec3(8.5, 64 + high, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, height: 1.8 };
      Object.assign(bot, { players: { runner: { entity: player } } });
      const out = { began: [] as number[], pauses: [] as number[], paused: [] as number[], from: 99, x: 0, off: -1 };
      let now = 0;
      const seen = new Set<object>();
      search.compute = function (this: object) {
        if (!seen.has(this)) out.began.push(now);
        seen.add(this);
        return compute.call(this);
      };
      const quiet = () => {};
      const debug = (what: string, more = "") => {
        const pause = /next look in (\d+) s/.exec(more)?.[1];
        if (!pause) return;
        out.pauses.push(+pause);
        out.paused.push(now);
        out.from = Math.min(out.from, live.entity.position.x);
      };
      const instance = { bot, status: "online", controlEpoch: 0, config: { movement: { allowPlace }, inventory: { bannedItems: [] } }, getLogger: () => ({ debug, info: quiet, warn: quiet }) } as never;
      const token = { cancelled: false };
      const time = ownClock();
      let ended = false;
      const work = runFollow(instance, "runner", 1, token as never, quiet).catch(quiet).finally(() => (ended = true));
      let rest = bot.entity.position;
      for (let t = 0; t < secs * 20; t++) {
        now = t / 20;
        each?.(now, player);
        if (now === at) {
          rest = live.entity.position.clone();
          then?.(bot, player);
        }
        tick();
        if (now >= at && out.off < 0 && live.entity.position.distanceTo(rest) > 0.1) out.off = +(now - at).toFixed(2);
        live.emit("physicsTick");
        time.pass(50);
        for (let i = 0; i < 3; i++) await new Promise((next) => setImmediate(next));
      }
      token.cancelled = true;
      // in the middle of a jump it ends with the landing
      for (let t = 0; t < 400 && !ended; t++) {
        tick();
        live.emit("physicsTick");
        time.pass(50);
        await new Promise((next) => setImmediate(next));
      }
      await work;
      time.end();
      search.compute = compute;
      return { ...out, x: +live.entity.position.x.toFixed(2) };
    };
    const place = (cell: Cell) => (b: ReturnType<typeof botIn>) => {
      const at = new Vec3(cell[0], cell[1] + 64, cell[2]);
      const was = b.blockAt(at);
      (b as unknown as { scene: Blocks }).scene.put(cell);
      (b as unknown as EventEmitter).emit("blockUpdate", was, b.blockAt(at));
    };
    const scene = [...plain, ...tower(2)];
    const during = (r: { began: number[] }, from: number, to: number) => r.began.filter((t) => t >= from && t < to).length;
    const growing = (r: { pauses: number[] }) => r.pauses.length > 1 && r.pauses.every((s, i) => s > (r.pauses[i - 1] ?? 0));
    /** All has been tried by then, and only quick looks follow until half a minute is over. */
    const calm = (r: Awaited<ReturnType<typeof below>>, until = 28) => {
      const all = r.paused.filter((t) => t < 15).at(-1)!;
      return all < 9 && during(r, all + 1.2, until) <= 4;
    };
    const still = await below(scene, 2, 46, 45.5);
    glance = SLOW;
    const slow = await below(scene, 2, 46, 45.5);
    glance = FAST;
    for (const r of [still, slow])
      assert(`below a player who cannot be reached the searches get rarer${r === slow ? ", also on a slow computer" : ""}`, growing(r) && calm(r) && during(r, 30, 46) >= 4 && r.off < 0, JSON.stringify(r));
    assert("but only at the place nearest to them", still.from > 7 && during(still, 0, 3) > 6, JSON.stringify(still));
    const hops = await below([...plain, ...tower(4)], 4, 40, 99, undefined, (now, p) => p.position.set(8.5, 68 + ([0, 0.42, 0.75, 1, 1.17, 1.25, 1.25, 1.17, 1.02, 0.79, 0.48, 0.1][Math.round(now * 20) % 13] ?? 0), 0.5));
    assert("also when they hop on the spot", growing(hops) && calm(hops), JSON.stringify(hops));
    allowPlace = true;
    const empty = await below(scene, 2, 20);
    allowPlace = false;
    assert("nor is a bridge looked for without a block to build it with", growing(empty) && calm(empty, 20) && during(empty, 0, 20) <= during(still, 0, 20) + 1, JSON.stringify(empty));
    const step = await below(scene, 2, 28, 22, (_, p) => p.position.set(9.5, 64, 0.5));
    assert("a step of the player to a place that can be reached is answered within a second", growing(step) && step.off >= 0 && step.off <= 1.2 && step.x > 8.7, JSON.stringify(step));
    // down the back of the tower, behind a wall with one end far off
    const long = [-24, -23, -22, -21, -20, -19, -18, -17, -16, -15, -14, -13, -12, -11, -10, -9, -8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3].flatMap((z) => row(-3, 12, -1, z));
    const fence = Array.from({ length: 27 }, (_, i) => i - 23).flatMap((z): Cell[] => [[9, 0, z], [9, 1, z], [9, 2, z]]);
    const detour = await below([...long, ...fence, ...tower(4)], 4, 40, 22, (_, p) => p.position.set(10.5, 65.5, 0.5), (now, p) => now > 22.5 && p.position.set(10.5, 64, 0.5));
    assert("a long way round to such a place is found after the pause", detour.off >= 0 && detour.off <= 9 && detour.x > 9.5, JSON.stringify(detour));
    // two rooms, and somebody opens a door between them far from both
    const room = [-3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].flatMap((z) => row(-1, 19, -1, z));
    for (let z = -9; z < 19; z++) room.push([9, 0, z], [9, 1, z], [9, 2, z]);
    const open: Cell[] = [[9, 0, 12, "air"], [9, 1, 12, "air"]];
    const door = await below(room, 0, 45, 22, (b) => open.forEach((c) => place(c)(b)), (_, p) => p.position.set(19.5, 64, 0.5));
    assert("so is one that opens far from both", door.pauses.length > 0 && door.off >= 0 && door.off <= 9 && door.x > 16, JSON.stringify(door));
    const away = await below([...plain, ...tower(4)], 4, 28, 22, (_, p) => p.position.set(10.5, 64, 2.5));
    assert("a player who goes further away is followed at once", away.off >= 0 && away.off <= 0.3 && away.x > 9, JSON.stringify(away));
    const stair = await below(scene, 2, 28, 22, place([7, 0, 0]));
    assert("a new way beside them is taken at once", stair.off >= 0 && stair.off <= 0.4 && stair.x > 7.9, JSON.stringify(stair));
    const moved = await below(scene, 2, 24, 22, (b) => {
      b.entity.position = new Vec3(3.5, 64, 2.5);
      (b as unknown as EventEmitter).emit("caya_teleported");
    });
    assert("a teleported bot looks at once", moved.began.some((t) => t >= 22 && t < 22.4) && moved.x > 7, JSON.stringify(moved));
    const roof = [...plain, ...[-1, 0, 1].flatMap((z) => [...row(8, 14, 0, z), ...row(8, 14, 1, z)])];
    const busy = await below(roof, 2, 30, 99, undefined, (now, p) => p.position.set(Math.floor(now / 2) % 2 ? 13.5 : 8.5, 66, 0.5));
    assert("a player who walks about up there does not make the bot slow", Math.max(...busy.pauses) <= 2, JSON.stringify(busy));
  }

  {
    // the same rules one by one
    let now = 0;
    const p = new Patience(() => now);
    const [bot, player] = [new Vec3(0.5, 64, 0.5), new Vec3(4.5, 68, 0.5)];
    const block = (name: string, x = 4, y = 67) => Object.assign(Block.fromStateId(registry.blocksByName[name].defaultState, 0), { position: new Vec3(x, y, 0) });
    const round = (guess = 5, able = "", all = true) => {
      p.aim(player, true, able);
      now += 100;
      return p.rest(bot, player, guess, all);
    };
    const wait = (ms: number, b = bot, q = player, able = "") => {
      now += ms;
      return p.next(b, q, () => able);
    };
    const grow = [round(), wait(900), wait(200), wait(1800), wait(300), wait(4100), wait(8100), wait(8100), wait(8100), round()];
    assert("the pauses are 1, 2, 4 and 8 seconds, with a quick look after each and all the searches after half a minute", grow.join() === "1,wait,look,wait,look,look,look,look,round,8", grow.join());
    assert("a search called off starts none", (p.aim(player, true), !new Patience().resting) && wait(100) === "wait" && wait(100, bot.offset(2, 0, 0)) === "round" && !p.resting && round() === 1, String(p.resting));
    p.wake();
    round();
    p.blockChanged(block("stone"), block("cobblestone"), [bot, player]);
    p.blockChanged(block("air"), block("short_grass"), [bot, player]);
    const plain = [wait(200), wait(900)];
    for (const [was, is] of [["air", "stone"], ["cobweb", "air"], ["air", "vine"]]) {
      p.blockChanged(block(was!, 90), block(is!, 90), [bot, player]);
      plain.push(wait(200), wait(8000), round());
    }
    assert("a block that is walked differently anywhere brings on all the searches after the pause", plain.join() === "wait,look,wait,round,4,wait,round,8,wait,round,8", plain.join());
    p.blockChanged(block("air"), block("stone"), [bot, player]);
    assert("one near them ends the pause", wait(50) === "round" && round() === 1);
    p.worldGrew();
    assert("so does more of the world, or a bot that is able to do more, after the pause", wait(1100) === "round" && round(5, "hurt") === 2 && wait(2100, bot, player, "hurt") === "look" && wait(4100, bot, player, "well") === "round");
    p.wake();
    assert("and so it is while there is still something else to try", round(5, "", false) === 1 && wait(1100) === "round" && round() === 2 && wait(2100) === "look");
    p.wake();
    p.aim(player, true);
    now += 50;
    p.blockChanged(block("stone"), block("air"), [bot, player]);
    now += 50;
    assert("no pause when that happened during the search", p.rest(bot, player, 5) === 0 && !p.resting && round() === 1);
    p.wake();
    const near = [round(3), round(3)];
    now += 3000;
    near.push(round(3));
    p.wake();
    assert("nor while the best guess leads nearer, unless the bot got nowhere with it", near.join() === "0,0,1" && (p.aim(player, true), p.rest(bot.offset(2, 0, 0), player, 2) === 0), near.join());
    round(5);
    now += 100;
    const back = [round(3), p.next(bot.offset(2, 0, 0), player), round(3)];
    now += 4000;
    back.push(p.rest(bot, player.offset(0, 0, 2), 3));
    assert("but a bot that was pushed away, or whose player stands elsewhere, may try again", back.slice(1).join() === "round,0,0", back.join());
    p.wake();
    round();
    wait(1100); // two seconds now
    const stepped = player.offset(1, 0, 0);
    const small = [wait(300, bot, stepped), wait(800, bot, stepped), wait(300, bot, stepped), wait(700, bot, stepped), wait(300, bot, player.offset(0, 0, 3.5))];
    assert("a step of the player gets a quick look, then all the searches after the pause, a longer way both at once", small.join() === "wait,look,wait,round,round", small.join());
    p.wake();
    round();
    const hop = [0.42, 1, 1.25, 1.02, 0.1].map((y) => wait(130, bot, player.offset(0, y, 0)));
    const up = [0.42, 1, 1, 1, 1, 1, 1, 1].map((y) => wait(130, bot, player.offset(0, y, 0)));
    assert("a hop on the spot is no step, a step up is", hop.join() === "wait,wait,wait,wait,wait" && up.includes("look") !== up.includes("round"), `${hop} ${up}`);
  }

  {
    // The player stands a few blocks on. Is there a gap to jump, or ground to walk on?
    const hop = async (cells: Cell[], player: [number, number, number]) => {
      const bot = botIn(cells, [-0.5, 0, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      for (let i = 0; i < 3; i++) tick();
      const quiet = () => {};
      const instance = { bot, status: "online", controlEpoch: 0, config: { movement: {} }, getLogger: () => ({ debug: quiet, info: quiet, warn: quiet }) } as never;
      const time = ownClock();
      let jumped: boolean | undefined;
      const to = { position: { x: player[0] + 0.5, y: player[1] + 64, z: player[2] + 0.5 } };
      const work = tryJumpAcrossToPlayer(instance, to, { cancelled: false } as never, quiet, { force: true }).then((r) => (jumped = r));
      let low = 0;
      for (let t = 0, rest = 0; t < 500 && rest < 15; t++) {
        tick();
        if (jumped !== undefined) rest++;
        low = Math.min(low, live.entity.position.y - 64);
        live.emit("physicsTick");
        time.pass(50);
        for (let i = 0; i < 3; i++) await new Promise((next) => setImmediate(next));
      }
      await work;
      time.end();
      return { jumped, low, x: +live.entity.position.x.toFixed(2) };
    };
    const lawn = (x0: number, x1: number, y = -1, z1 = 1) => Array.from({ length: z1 + 2 }, (_, i) => row(x0, x1, y, i - 1, "grass_block")).flat();
    const stayed = (r: { jumped?: boolean; x: number }) => r.jumped === false && r.x === -0.5;
    const meadow = await hop([...lawn(-4, 4), [0, 0, 0, "short_grass"], [1, 0, 0, "poppy"], [2, 0, 0, "torch"]], [4, 0, 0]);
    const slope = await hop([...lawn(-4, 0), ...lawn(1, 5, -2, 3)], [4, -1, 2]);
    assert("no run-up where the ground goes on: over grass and flowers, or a step down", stayed(meadow) && stayed(slope), JSON.stringify([meadow, slope]));
    const goesOn = (cells: Cell[], to: [number, number, number]) => groundGoesOn(botIn(cells, [0.5, 0, 0.5]) as never, { x: 0.5, y: 64, z: 0.5 }, { x: to[0], y: to[1] + 64, z: to[2] });
    const flat = lawn(-4, 5);
    const pit = (deep: number) => [...lawn(-4, 1), ...lawn(2, 2, -1 - deep), ...lawn(3, 5)];
    const ground = [goesOn(flat, [4, 0, 0]), goesOn([...flat, [2, 0, 0, "short_grass"]], [4, 0, 0]), goesOn(pit(1), [4, 0, 0]), goesOn([...lawn(-4, 1), ...lawn(2, 5, -3)], [4, -2, 0])];
    const holes = [goesOn(pit(2), [4, 0, 0]), goesOn(pit(40), [4, 0, 0]), goesOn([...flat, [2, 0, 0, "oak_fence"]], [4, 0, 0]), goesOn([...flat, [2, 0, 0], [2, 1, 0]], [4, 0, 0])];
    assert("ground goes on over a shallow hole and down a ledge, not over a pit, a fence or a wall", ground.every(Boolean) && !holes.some(Boolean), JSON.stringify([ground, holes]));
    const gaps = [];
    for (const [free, plant] of [[2, "short_grass"], [3, "short_grass"], [3, "snow[layers=1]"]] as const)
      gaps.push(await hop([...lawn(-5, 0), ...lawn(free + 1, free + 6), [0, 0, 0, plant], [free + 1, 0, 0, plant], [free + 2, 0, 0, plant]], [free + 3, 0, 0]));
    assert("a real gap is jumped, whatever grows at its edges", gaps.every((r, i) => r.jumped === true && r.low === 0 && r.x > [2, 3, 3][i]! + 0.7), JSON.stringify(gaps));
    // below 1.20 or so the thin snow cover counts as a block, though it has no body
    const [now, blocks, makes] = [VERSION, registry, Block];
    VERSION = "1.16.5";
    registry = require("prismarine-registry")(VERSION);
    Block = require("prismarine-block")(registry);
    const covered = (x0: number, x1: number) => [...lawn(x0, x1), ...[-1, 0, 1].flatMap((z) => row(x0, x1, 0, z, "snow[layers=1]"))];
    const winter = await hop([...covered(-5, 0), ...covered(4, 9)], [6, 0, 0]);
    [VERSION, registry, Block] = [now, blocks, makes];
    assert("the same in thin snow on an older version", winter.jumped === true && winter.low === 0 && winter.x > 3.7, JSON.stringify(winter));
    const short = await hop([...row(-5, 0), ...row(3, 4)], [4, 0, 0]);
    assert("and onto a landing two deep without running off its end", short.jumped === true && short.low === 0 && short.x > 2.7 && short.x < 5.3, JSON.stringify(short));

    // Gathering or mining asks for jumps also when parkour is switched off in the settings.
    const meadows: Cell[] = [...lawn(-6, 0), ...lawn(4, 9), [5, 0, 0, "short_grass"]];
    const job = async (movement: Record<string, unknown>, parkour?: boolean, cells = meadows, to = new Vec3(4, 64, 0)) => {
      const bot = botIn(cells, [-4.5, 0, 0.5]);
      const { live, tick } = alive(bot);
      pathfinder(bot as never);
      const quiet = () => {};
      const says: string[] = [];
      const instance = { bot, status: "online", controlEpoch: 0, config: { movement: { ...movement, allowPlace: false }, inventory: { bannedItems: [] } }, getLogger: () => ({ debug: quiet, info: (what: string) => says.push(what), warn: quiet }) } as never;
      const time = ownClock();
      let there: boolean | undefined;
      const work = runGoto(instance, to.x, to.y, to.z, 0, { cancelled: false } as never, quiet, { parkour, canDig: false, allowPlace: false, timeoutMs: 20_000 }).then(() => (there = true), () => (there = false));
      for (let t = 0; t < 900 && there === undefined; t++) {
        tick();
        live.emit("physicsTick");
        time.pass(50);
        for (let i = 0; i < 3; i++) await new Promise((next) => setImmediate(next));
      }
      await work;
      time.end();
      return { there, braked: says.includes("Parkour assist"), x: +live.entity.position.x.toFixed(2) };
    };
    const jobs = [await job({}), await job({ allowParkour: false }, true), await job({ allowParkour: false })];
    assert("grass behind a landing is room to run out", jobs[0]!.there === true && !jobs[0]!.braked && jobs[0]!.x > 3.7, JSON.stringify(jobs));
    assert("with parkour switched off a job that jumps keeps the older rule, and a walk makes no jump", jobs[1]!.there === true && jobs[1]!.braked && jobs[1]!.x > 3.7 && jobs[2]!.there === false && jobs[2]!.x < 1.3, JSON.stringify(jobs));
    const ledge = [[] as Cell[], [[0, 0, 0, "short_grass"], [2, -2, 0, "poppy"]] as Cell[]];
    const downs = [];
    for (const plants of ledge) downs.push(await job({}, true, [...lawn(-6, 0), ...lawn(2, 7, -3), ...plants], new Vec3(2, 62, 0)));
    assert("a job gets over a hole and two down, also from the very edge", downs.every((r) => r.there === true && r.x > 1.7), JSON.stringify(downs));

    const rules = (gameMode: string, opts: Parameters<typeof ensureMovement>[1]) => {
      const bot = botIn(meadows, [-4.5, 0, 0.5]);
      alive(bot);
      pathfinder(bot as never);
      Object.assign(bot, { game: { gameMode } });
      const instance = { bot, status: "online", controlEpoch: 0, config: { movement: { canDig: true, allowPlace: true, scaffoldBlocks: ["dirt"] }, inventory: { bannedItems: [] } } } as never;
      const { canDig, scafoldingBlocks } = ensureMovement(instance, opts).pathfinder.movements;
      return `${canDig} ${scafoldingBlocks.length}`;
    };
    const asked = { mode: "goto", canDig: true, allowPlace: true } as const;
    const may = [rules("survival", { mode: "goto" }), rules("survival", asked), rules("adventure", { mode: "goto" }), rules("adventure", asked)];
    assert("in adventure mode no way leads through a block or over one the bot would have to place", may.join() === "true 1,true 1,false 0,false 0", may.join());
  }

  {
    // Digging and placing are allowed in the settings at first: what is broken or put down on the way?
    const across = async (task: (instance: never, to: Vec3) => Promise<void>, cells: Cell[], to: Vec3, opts: { movement?: Record<string, unknown>; dirt?: number; secs?: number; at?: [number, number, number]; checked?: boolean; refused?: number; burst?: number; land?: (cell: Vec3) => boolean; cow?: [x: number, y: number, z: number, secs: number] } = {}) => {
      const bot = botIn(cells, opts.at ?? [-1.5, 0, 0.5]);
      const { live, tick } = alive(bot);
      const world = bot.scene as Blocks;
      const dug: string[] = [];
      const put: string[] = [];
      let refused = opts.refused ?? 0;
      let ticks = 0;
      let first = 0;
      let deepest = 0;
      let ends: ((broken: boolean) => void) | null = null;
      const change = (at: Vec3, spec: string) => {
        const was = world.at(at);
        world.put([at.x, at.y - 64, at.z, spec]);
        live.emit("blockUpdate", was, world.at(at));
      };
      const dirt = { type: registry.itemsByName.dirt.id, name: "dirt", count: opts.dirt ?? 0 };
      Object.assign(bot, {
        heldItem: null,
        inventory: { slots: [], items: () => (dirt.count ? [dirt] : []), emptySlotCount: () => 30 },
        equip: async () => {},
        targetDigBlock: null,
        dig: async (block: { name: string; position: Vec3; digTime(...a: unknown[]): number }) => {
          await null;
          first ||= ticks * 50;
          Object.assign(bot, { targetDigBlock: block });
          const broken = await new Promise<boolean>((end) => {
            const timer = setTimeout(() => ends!(true), block.digTime(null, false, false, false, [], {}));
            ends = (done) => {
              clearTimeout(timer);
              ends = null;
              Object.assign(bot, { targetDigBlock: null });
              if (done) dug.push(`${block.name} ${block.position}`);
              if (done) change(block.position, "air");
              live.emit(done ? "diggingCompleted" : "diggingAborted", block);
              end(done);
            };
          });
          if (!broken) throw new Error("Digging aborted");
        },
        stopDigging: () => ends?.(false),
        activateBlock: async (block: { name: string; position: Vec3 }) => {
          await null;
          for (const dy of [-1, 0, 1]) {
            const half = world.at(block.position.offset(0, dy, 0)) as unknown as { name: string; getProperties(): Record<string, unknown> };
            if (half.name !== block.name) continue;
            const props = half.getProperties();
            change(block.position.offset(0, dy, 0), `${half.name}[${Object.entries({ ...props, open: String(props.open) !== "true" }).map(([k, v]) => `${k}=${v}`).join()}]`);
          }
        },
        placeBlock: async (on: { position: Vec3 }, face: Vec3) => {
          if (refused-- > 0) {
            // an anti-cheat took it back and tells nobody
            await new Promise((end) => setTimeout(end, 5_000));
            throw new Error("Server did not answer the placement");
          }
          // the turn of the head, the way there and back; and no block goes where the bot is
          const cell = on.position.plus(face);
          await new Promise((end) => setTimeout(end, 200));
          const { x, y, z } = live.entity.position;
          const inIt = x + 0.3 > cell.x && x - 0.3 < cell.x + 1 && z + 0.3 > cell.z && z - 0.3 < cell.z + 1 && y < cell.y + 1 && y + 1.8 > cell.y;
          if (inIt || opts.land?.(cell) || Object.values(live.entities).some((e) => e.position.floored().equals(cell))) throw new Error("Server refused to place dirt");
          dirt.count--;
          put.push(`${cell}`);
          change(cell, "dirt");
        }
      });
      if (opts.checked) keepSpeed(live);
      pathfinder(bot as never);
      const quiet = () => {};
      const instance = { bot, status: "online", controlEpoch: 0, protocolCompat: { stats: { careful: Boolean(opts.checked) } }, config: { movement: { canDig: true, allowPlace: true, allowTower: true, humanize: false, scaffoldBlocks: ["dirt"], ...opts.movement }, inventory: { bannedItems: [] } }, getLogger: () => ({ debug: quiet, info: quiet, warn: quiet }) } as never;
      const time = ownClock();
      let there: boolean | undefined;
      if (opts.cow) live.entities[7] = { name: "cow", width: 0.9, height: 1.4, position: new Vec3(opts.cow[0] + 0.5, opts.cow[1] + 64, opts.cow[2] + 0.5) } as never;
      const work = task(instance, to).then(() => (there = true), () => (there = false));
      for (; ticks < (opts.secs ?? 60) * 20 && there === undefined; ticks++) {
        if (opts.cow && ticks === opts.cow[3] * 20) delete live.entities[7];
        tick();
        live.emit("physicsTick");
        deepest = Math.min(deepest, live.entity.position.y - 64);
        if (live.entity.position.y < 40) break; // it fell
        // a busy computer makes up for up to three steps at once, with nothing in between
        if (opts.burst && ticks % opts.burst < 2) continue;
        await new Promise((next) => setImmediate(next)); // what waits for this step goes on before the server answers
        time.pass(opts.burst && ticks % opts.burst === 2 ? 150 : 50);
        for (let i = 0; i < 3; i++) await new Promise((next) => setImmediate(next));
      }
      const end = { there, secs: ticks / 20, first: first / 1000, dug, put, x: +live.entity.position.x.toFixed(1), y: +(live.entity.position.y - 64).toFixed(1), deepest: +deepest.toFixed(1) };
      Object.assign(instance, { controlEpoch: 1 });
      for (let i = 0; i < 100 && there === undefined; i++) {
        if (live.entity.position.y < 40) live.emit("physicsTick");
        time.pass(50);
        await new Promise((next) => setImmediate(next));
      }
      if (there !== undefined) await work; // (a bot that fell may wait for the ground for ever)
      for (let t = 0; t < 50 && opts.checked; t++) {
        tick();
        live.emit("physicsTick");
      }
      time.end();
      return { ...end, after: live.entity.position.y - 64 };
    };
    const quiet = () => {};
    const token = () => ({ cancelled: false }) as never;
    const course = (instance: never, to: Vec3) => runParkourGoto(instance, to.x, to.y, to.z, 1, token(), quiet);
    const neo = [...row(-6, 0), ...wall(1), ...far(2)];
    const shut = [...[-2, -1, 0, 1, 2].flatMap((z) => row(-6, 7, -1, z)), ...wall(1, 4, -9, 9)];
    const goal = new Vec3(4, 64, 0);
    const neos = [await across(course, neo, goal), await across(course, neo, goal, { dirt: 64 })];
    assert("the parkour action jumps round a wall and leaves it as it is, with blocks in the bag too", neos.every((r) => r.there === true && !r.dug.length && !r.put.length && r.secs < 8), JSON.stringify(neos));
    const inside = await across(course, shut, goal);
    assert("where no jump leads on it digs", inside.there === true && inside.dug.length === 2 && inside.first < 4, JSON.stringify(inside));
    const wide = [...row(-6, 0), ...row(9, 14)];
    const bridge = await across(course, wide, new Vec3(11, 64, 0), { dirt: 64, secs: 20 });
    assert("over a gap too wide for a jump it still builds", bridge.put.length > 0, JSON.stringify(bridge));
    // it leans out over the edge to put the block down, and stands there while no answer comes
    const leans = [];
    for (const refused of [1, 2, 3]) leans.push(await across((instance, to) => runGoto(instance, to.x, to.y, to.z, 1, token(), quiet, ASKED_FOR), [...row(-6, 0), ...row(5, 9, -1, 0, "stone_slab[type=bottom]")], new Vec3(6, 63, 0), { dirt: 64, refused, movement: { canDig: false } }));
    assert("where the server refuses its block it does not jump from the edge it leans over", leans.every((r) => r.there === true && r.y === -0.5), leans.map((r) => `${r.there} x ${r.x} y ${r.y} ${r.secs} s, ${r.put.length} put`).join(" | "));
    // the block it leans over is near enough to the goal, the cell its middle is in is not
    const over = await across((instance, to) => runGoto(instance, to.x, to.y, to.z, 1, token(), quiet), row(-6, 0), new Vec3(-1, 64, 0), { at: [1.25, 0, 0.5] });
    assert("a walk that ends on the block it leans over comes to its end", over.there === true && over.secs < 3 && over.x < 1, JSON.stringify(over));
    // near enough as well, but the bot stands on the low half of a stair: its own cell is one too low
    const low = await across((instance, to) => runGoto(instance, to.x, to.y, to.z, 1, token(), quiet), row(0, 1, -1, 0, "stone_brick_stairs[facing=east,half=bottom]"), new Vec3(1, 64, 0), { at: [0.17, -0.5, 0.5] });
    assert("and so does one that begins half a block below its goal", low.there === true && low.secs < 3, JSON.stringify(low));
    // two or three blocks lost one after the other: it stands there for a long time, and is on another way by then
    const lost = [];
    for (const [cells, to, checked] of [
      [[...row(-7, 0), ...row(3, 7), ...row(13, 14, -4)], new Vec3(14, 61, 0), false],
      [[...row(-7, 0), ...row(5, 6, -3)], new Vec3(6, 62, 0), false],
      [[...row(-7, 0, -1, 0, "packed_ice"), ...row(5, 6, -3, 0, "ice")], new Vec3(6, 62, 0), true],
      [[...row(-8, 0, -1, 0, "packed_ice"), ...row(4, 6, 0, -1)], new Vec3(6, 65, -1), false]
    ] as [Cell[], Vec3, boolean][])
      for (const [refused, burst] of [[2, 0], [3, 5]] as const) lost.push(await across((instance, to) => runGoto(instance, to.x, to.y, to.z, 1, token(), quiet, ASKED_FOR), cells, to, { dirt: 64, refused, checked, burst, at: [cells[0]![0] + 0.5, 0, 0.5] }));
    assert("nor does it fall when more of them are lost, on ice and on a busy computer either", lost.every((r) => r.there === true), lost.map((r) => `${r.there} x ${r.x} y ${r.y} ${r.secs} s, ${r.put.length} put`).join(" | "));
    // protected land: the server answers, and every block is gone again
    const asked1 = (instance: never, to: Vec3) => runGoto(instance, to.x, to.y, to.z, 1, token(), quiet, ASKED_FOR);
    const land = { dirt: 64, land: () => true };
    const jumps = [await across(asked1, neo, goal, land), await across(asked1, [...row(-6, 0), ...far(4)], new Vec3(6, 64, 0), land)];
    assert("on protected land it soon stops putting blocks down and jumps", jumps.every((r) => r.there === true && r.secs < 7), JSON.stringify(jumps));
    const none = [await across(asked1, wide, new Vec3(11, 64, 0), land), await across(course, wide, new Vec3(11, 64, 0), land), await across(asked1, [...row(-9, 0, -1, 0, "packed_ice"), ...far(6)], new Vec3(8, 64, 0), { ...land, checked: true, at: [-8.5, 0, 0.5] })];
    assert("and gives up where no jump leads on, without a fall", none.every((r) => r.there === false && r.secs < 30 && r.after === 0), JSON.stringify(none));
    const cow = await across(asked1, wide, new Vec3(11, 64, 0), { dirt: 64, cow: [2, -1, 0, 8] });
    assert("nor does somebody in the way of a block make it give up the bridge", cow.there === true && cow.put.length > 3, JSON.stringify(cow));
    const shores = [...row(-6, 0), ...far(8)];
    for (let z = 1; z < 12; z++) shores.push(...row(0, 0, -1, z), ...row(8, 10, -1, z));
    const partly = await across(asked1, shores, new Vec3(11, 64, 0), { dirt: 64, land: (c) => c.z < 10 });
    assert("where only part of the land is protected it builds the bridge beside that", partly.there === true && partly.put.length > 3 && partly.secs < 40, JSON.stringify(partly));
    // A course a few blocks over a wide meadow. The search for a walk takes a while there, and its best guess is
    // the grass under the goal: no way leads up again from down there.
    const meadow: Cell[] = [];
    for (let x = -30; x <= 60; x++) for (let z = -30; z <= 30; z++) meadow.push([x, -6 + Math.round(1.2 * Math.sin(x / 7) + 1.2 * Math.cos(z / 6)), z]);
    const plate = (x0: number, x1: number, y: number, z0: number, z1: number) => Array.from({ length: z1 - z0 + 1 }, (_, i) => row(x0, x1, y, z0 + i)).flat();
    const tower = (x: number, z: number, y0: number, y1: number, spec?: string): Cell[] => Array.from({ length: y1 - y0 + 1 }, (_, i) => [x, y0 + i, z, spec]);
    const over5: Cell[] = [...meadow, ...plate(-1, 1, -1, -1, 1), [5, -1, 0], [8, 0, 0], [12, 0, 1], ...tower(13, 1, 0, 3), [14, 0, 1], ...tower(16, 1, 0, 4, "ladder[facing=west]"), ...tower(17, 1, -1, 4), [21, 4, 0], [24, 3, -1], ...plate(28, 30, 2, -2, 0)];
    // the same with a first landing that is a block lower, and a neo behind it
    const dips: Cell[] = [...meadow, ...plate(-1, 1, -1, -1, 1), [4, -2, 0], [7, -1, 0], ...tower(8, 0, -1, 3), [9, -1, 0], ...plate(12, 14, 0, -1, 1)];
    const still = { canDig: false, allowPlace: false };
    const high = [];
    for (const [cells, to, look] of [[over5, new Vec3(29, 67, -1), FAST], [over5, new Vec3(29, 67, -1), 0.1], [dips, new Vec3(13, 65, 0), FAST], [dips, new Vec3(13, 65, 0), SLOW]] as const) {
      glance = look;
      high.push(await across(course, cells, to, { at: [0.5, 0, 0.5], movement: still }));
    }
    assert("over a meadow the parkour action stays on the course, and turns round in no jump", high.every((r) => r.there === true && r.deepest >= -1), JSON.stringify(high.map((r) => [r.there, r.x, r.y, r.deepest, r.secs])));
    const down = await across(course, [...meadow, ...plate(-1, 1, -1, -1, 1)], new Vec3(20, 60, 6), { at: [0.5, 0, 0.5], movement: still });
    glance = FAST;
    assert("and goes down where that is the way", down.there === true && down.y < -3, JSON.stringify([down.there, down.x, down.y, down.secs]));
    // What is in the way on a walk is no end of a course either: doors, webs, vines, scaffolding.
    const slab3 = (x0: number, x1: number, y = -1) => plate(x0, x1, y, -1, 1);
    const pads = (len: number, dy = 0) => [...slab3(-5, -1), ...slab3(len, len + 4, dy - 1)];
    const sides = (len: number): Cell[] => Array.from({ length: len }, (_, x) => [0, 1, 2].flatMap((y) => [[x, y, -2], [x, y, 2]] as Cell[])).flat();
    const fence = (x: number, high: number, spec: (y: number, z: number) => string | undefined): Cell[] => Array.from({ length: high }, (_, y) => [-1, 0, 1].map((z): Cell => [x, y, z, spec(y, z)])).flat();
    const ways: [string, Cell[], Vec3][] = [
      ["door", [...pads(4), ...slab3(0, 3), ...sides(4), ...fence(2, 3, (y, z) => (z || y > 1 ? undefined : `oak_door[half=${y ? "upper" : "lower"},facing=east]`))], new Vec3(6, 64, 0)],
      ["gate", [...pads(4), ...slab3(0, 3), ...sides(4), ...fence(2, 1, (_, z) => (z ? "oak_fence" : "oak_fence_gate[facing=east]"))], new Vec3(6, 64, 0)],
      ["web", [...pads(5), ...slab3(0, 4), ...sides(5), ...fence(2, 2, () => "cobweb")], new Vec3(7, 64, 0)],
      ["vine", [...pads(1, 6), [0, -1, 0], ...tower(0, 0, 0, 5, "vine[east=true]"), ...tower(1, 0, -1, 5)], new Vec3(3, 70, 0)],
      ["deep fall", [...slab3(-5, 1), ...slab3(5, 9, -7)], new Vec3(7, 58, 0)],
      ["up scaffolding", [...pads(2, 5), ...slab3(0, 1), ...tower(1, 0, 0, 4, "scaffolding")], new Vec3(4, 69, 0)],
      ["down scaffolding", [...slab3(-5, 1), ...tower(2, 0, -5, -1, "scaffolding"), ...row(2, 7, -6)], new Vec3(5, 59, 0)]
    ];
    const walked = [];
    for (const [what, cells, to] of ways)
      for (const [how, task] of [["parkour action", course], ["goto", asked1]] as const)
        for (const movement of [still, {}]) walked.push({ what: `${what}, ${how}`, ...(await across(task, cells, to, { at: [-3.5, 0, 0.5], movement, secs: 25 })) });
    assert("the parkour action and a walk get through doors, gates and webs, up vines, up and down scaffolding, and break nothing", walked.every((r) => r.there === true && !r.dug.length && r.secs < 10), JSON.stringify(walked.filter((r) => r.there !== true || r.dug.length || r.secs >= 10)));
    // the short way is a deep fall, the long one has jumps
    const either = await across(course, [...slab3(-5, 0), [3, -1, 0], [6, -1, 0], ...slab3(9, 11), ...plate(-8, 14, -9, -3, 3), ...tower(12, 0, -8, -1, "ladder[facing=west]"), ...tower(13, 0, -8, -1)], new Vec3(10, 64, 0), { at: [-3.5, 0, 0.5], movement: still });
    assert("a course is not left for a deep fall while jumps lead on", either.there === true && either.deepest >= -1, JSON.stringify(either));
    // more than 20 seconds of jumps: the action looks for the rest of the way anew then
    const long = [];
    for (const [back, gap, len] of [[4, 2, 3], [6, 3, 4]] as const) {
      const pads = Array.from({ length: Math.ceil(130 / (gap + len)) }, (_, i) => row(1 + gap + i * (gap + len), gap + i * (gap + len) + len)).flat();
      long.push(await across(course, [...row(-back, 0), ...pads], new Vec3(pads.at(-1)![0] - 1, 64, 0), { movement: { canDig: false, allowPlace: false }, at: [-back + 0.5, 0, 0.5] }));
    }
    assert("the time limit of the parkour action does not end a jump in the air", long.every((r) => r.there === true && r.y === 0), JSON.stringify(long.map((r) => [r.there, r.x, r.y, r.secs])));
    const off = await across(course, neo, goal, { movement: { allowParkour: false } });
    assert("with parkour switched off it digs at once, as before", off.dug.length === 2 && off.first < 1, JSON.stringify(off));
    // it runs to the edge to have a look from there, finds no jump and gives up
    const touchNothing = { canDig: false, allowPlace: false };
    const ends = [];
    for (const ice of ["packed_ice", "blue_ice"])
      for (const from of [-11.5, -11.4, -11.3, -11.2])
        ends.push(await across((instance, to) => runGoto(instance, to.x, to.y, to.z, 1, token(), quiet, ASKED_FOR), [...row(-13, 0, -1, 0, ice), ...far(6)], new Vec3(7, 64, 0), { movement: touchNothing, at: [from, 0, 0.5], checked: true }));
    assert("in front of a gap too wide for it a bot stays on the ice", ends.every((r) => r.there === false && r.x > 0 && r.after === 0), ends.map((r) => `${r.there} ${r.x} ${r.after}`).join(" | "));

    // A walk somebody asked for, and the same one as part of a job.
    const walk = (options?: GotoOptions) => (instance: never, to: Vec3) => runGoto(instance, to.x, to.y, to.z, 1, token(), quiet, options);
    const job = [await across(walk(), neo, goal), await across(walk(ASKED_FOR), neo, goal, { movement: { allowParkour: false } }), await across(walk(), shut, goal)];
    assert("a job digs, and so does a walk with parkour switched off", job.every((r) => r.there === true && r.dug.length === 2), JSON.stringify(job));
    const asked = [];
    const closed = [];
    for (glance of [FAST, FAST * 5, SLOW]) {
      asked.push(await across(walk(ASKED_FOR), neo, goal));
      closed.push(await across(walk(ASKED_FOR), shut, goal));
    }
    glance = FAST;
    assert("a walk somebody asked for jumps round a wall that takes long to dig, on a slow computer too", asked.slice(0, 2).every((r) => r.there === true && !r.dug.length && r.secs < 8), JSON.stringify(asked));
    assert("where no jump leads on it digs as soon as a job does, however slow the computer is", closed.every((r) => r.dug.length === 2 && r.first <= job[2]!.first && r.secs < job[2]!.secs + 0.5), JSON.stringify([closed, job[2]]));
    const soft = neo.map(([x, y, z]): Cell => (x === 1 && y >= 0 ? [x, y, z, "dirt"] : [x, y, z]));
    const quick = await across(walk(ASKED_FOR), soft, goal);
    assert("a wall that takes a moment to dig is dug", quick.there === true && quick.dug.length === 2, JSON.stringify(quick));
    const later = await across(walk(ASKED_FOR), [...row(-26, 0), ...wall(1), ...far(2)], goal, { at: [-24.5, 0, 0.5] });
    assert("a wall far along the way is seen from the start", later.there === true && !later.dug.length && later.secs < 13, JSON.stringify(later));
  }

  {
    const real = performance.now;
    performance.now = () => clock;
    stepMs = 1;
    const slow = route([...run, ...wall(1), ...wall(2), ...far(3)], [-2.5, 0, 0.5], [5, 0, 0], 3, 20, 10, 2000);
    performance.now = real;
    stepMs = 0;
    assert("a slow computer takes longer to find a jump, but finds it", clock > 2000 && slow?.filter((l) => l !== "walk").length === 1, `${slow} after ${clock} ms`);
  }

  {
    let round = 0;
    let open = 4;
    const count = () => {
      round++;
      if (open) setImmediate(count);
    };
    setImmediate(count);
    const slices: number[] = [];
    const work = function* (): Generator<void, true, void> {
      for (let i = 0; i < 5; i++) {
        slices.push(round);
        for (const t = performance.now(); performance.now() - t < 9; );
        yield;
      }
      return true;
    };
    const ends = await Promise.all([1, 2, 3, 4].map(() => think(work(), () => false).finally(() => open--)));
    const later = slices.slice(4); // each begins at once
    assert("bots that think at the same time take turns", ends.every(Boolean) && later.length === 16 && new Set(later).size === 16, slices.join());
  }

  {
    const drop = (from: number) => {
      const bot = botIn([[0, -1, 0], [0, 0, 0, "powder_snow"]], [0.5, from, 0.5]);
      const s = new PlayerState(bot, { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });
      s.onGround = false;
      let caught = false;
      let fastest = 0;
      for (let t = 0; t < 120 && !s.onGround; t++) {
        fastest = s.vel.y;
        (bot.physics as { simulatePlayer(a: unknown, b: unknown): void }).simulatePlayer(s, bot.world);
        caught ||= s.onGround && s.pos.y > 64.8;
      }
      return { caught, fastest };
    };
    const [low, ...high] = [2, 12, 25, 60].map(drop);
    assert("powder snow catches who falls far, and swallows who steps in", !low!.caught && high.every((h) => h.caught), JSON.stringify([low, ...high]));
  }

  const step = (0.15 * Math.PI) / 180;
  assert("headings turn in mouse steps", Math.abs((snapYaw(1, 2) - 1) / step - Math.round((snapYaw(1, 2) - 1) / step)) < 1e-9 && Math.abs(snapYaw(3.1, -3.1) - 3.183) < 0.01);

  console.log(failures ? `\nFAILED ${failures}` : "\njump unit passed");
  process.exit(failures ? 1 : 0);
}

// waiting for something that never comes ends the program without a word
process.exitCode = 1;
void main();
