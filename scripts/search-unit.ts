/**
 * The faster route search has to find exactly what the library finds: kept blocks (blockCache.ts),
 * remembered cells, shared time and the shortened walk check (searchBudget.ts). No Minecraft server.
 */
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import { installBlockCache } from "../server/src/core/blockCache";
import { installStateGuard } from "../server/src/core/stateGuard";
import { installShiftedBlocks, shiftAt } from "../server/src/core/shiftedBlocks";
import { installNearestBlocks, quickLook } from "../server/src/core/nearestBlocks";
import { readMap } from "../server/src/modules/map";
import { installSearchBudget, SearchBudget, stopWhenStill } from "../server/src/core/searchBudget";

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
const registryOf = require("prismarine-registry") as (v: string) => any;
const AStar = require("mineflayer-pathfinder/lib/astar") as any;
const { Movements, goals } = require("mineflayer-pathfinder") as any;
const PathPhysics = require("mineflayer-pathfinder/lib/physics") as any;
const { Physics } = require("prismarine-physics") as any;

let failures = 0;
const assert = (name: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "ok" : "FAIL"} ${name}${cond || !detail ? "" : ` — ${detail}`}`);
};
/** the same terrain on every run */
let seed = 7;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);

function worldOf(registry: any, fill: (c: any, cx: number, cz: number) => void) {
  const World = require("prismarine-world")(registry);
  const Chunk = require("prismarine-chunk")(registry);
  const world = new World(null).sync;
  const fresh = () => new Chunk({ minY: 0, worldHeight: 128 });
  for (const cx of [-1, 0, 1])
    for (const cz of [-1, 0, 1]) {
      const c = fresh();
      fill(c, cx, cz);
      world.setColumn(cx, cz, c);
    }
  return { world, fresh };
}

console.log("kept blocks are the ones the world holds");
for (const version of ["1.8.8", "1.12.2", "1.13.2", "1.16.5", "1.17.1", "1.21.11"]) {
  const registry = registryOf(version);
  const { world, fresh } = worldOf(registry, () => undefined);
  const states = Object.keys(registry.blocksByStateId).map(Number).filter((s) => registry.blocksByStateId[s]).slice(0, 8000);
  const plain = (p: Vec3) => world.getBlock(p);
  const bot = { world, blockAt: plain as (p: Vec3, extra?: boolean) => any };
  installBlockCache(bot as never);
  const places = Array.from({ length: 200 }, () => new Vec3(random() * 30 - 15, random() * 120, random() * 30 - 15));
  let wrong = 0;
  for (let i = 0; i < 3000; i++) {
    const p = places[i % places.length]!;
    if (random() < 0.2) world.setBlockStateId(p.floored(), states[Math.floor(random() * states.length)]);
    const [a, b] = [bot.blockAt(p, false), plain(p)];
    if (a.stateId !== b.stateId || a.name !== b.name || !a.position.equals(b.position) || JSON.stringify(a.shapes) !== JSON.stringify(b.shapes) || JSON.stringify(a.getProperties()) !== JSON.stringify(b.getProperties())) wrong++;
  }
  world.setColumn(0, 0, fresh());
  const inside = places.find((p) => p.x > 0 && p.z > 0)!;
  assert(`${version}: after changes, and after the chunk came again`, wrong === 0 && bot.blockAt(inside, false).stateId === 0 && bot.blockAt(new Vec3(900, 5, 900), false) === null, `${wrong} wrong`);
}

const registry = registryOf("1.21.11");
const id = (name: string) => registry.blocksByName[name].defaultState as number;
const CLUTTER = ["stone", "dirt", "oak_slab", "water", "oak_leaves", "sand", "ladder", "oak_fence"];
const botIn = (world: any) => ({
  world,
  registry,
  version: "1.21.11",
  game: { minY: 0, height: 128 },
  entities: {},
  inventory: { items: () => [], slots: [] },
  blockAt: (p: Vec3) => world.getBlock(p),
  entity: { position: new Vec3(0, 66, 0), velocity: new Vec3(0, 0, 0), onGround: true, effects: {}, attributes: {}, yaw: 0, pitch: 0, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false },
  controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
  getEquipmentDestSlot: () => 8,
  jumpTicks: 0,
  jumpQueued: false,
  fireworkRocketDuration: 0,
  pathfinder: { bestHarvestTool: () => null }
});
const lands = Array.from({ length: 16 }, (_, k) =>
  botIn(
    worldOf(registry, (c, cx, cz) => {
      for (let x = 0; x < 16; x++)
        for (let z = 0; z < 16; z++) {
          const h = 60 + Math.round(2 * Math.sin((cx * 16 + x + k) / 4) + 2 * Math.cos((cz * 16 + z) / 5));
          for (let y = 55; y <= h; y++) c.setBlockStateId(new Vec3(x, y, z), id("stone"));
          if (random() < 0.15) c.setBlockStateId(new Vec3(x, h + 1, z), id(CLUTTER[Math.floor(random() * CLUTTER.length)]!));
        }
    }).world
  )
);
const floorAt = (bot: any, x: number, z: number) => {
  let y = 72;
  while (bot.world.getBlock(new Vec3(x, y - 1, z)).boundingBox !== "block") y--;
  return y;
};

const route = (bot: any, dig: boolean, goal: unknown, blocks = 0) => {
  const m = new Movements(bot);
  m.canDig = dig;
  const y = floorAt(bot, -14, -14);
  const search = new AStar({ x: -14, y, z: -14, hash: `-14,${y},-14`, cost: 0, remainingBlocks: blocks, toBreak: [], toPlace: [], parkour: false }, m, goal, 60_000, 60_000);
  const r = search.compute();
  return `${r.status} ${r.cost.toFixed(4)} ${r.visitedNodes} ${r.path.map((p: any) => `${p.x},${p.y},${p.z}`).join(";")}`;
};
const far = () => new goals.GoalXZ(28, 28);
const nowhere = () => new goals.GoalBlock(10, 120, 10);

/** Straight walks on the land: some are free, some end at a wall, in water or on a slab. */
const walks = (bot: any) => {
  bot.physics = Physics(registry, { getBlock: (p: Vec3) => bot.blockAt(p, false) });
  const check = new PathPhysics(bot);
  let out = "";
  for (const [x, z] of [[2, 0], [0, 3], [-3, -2], [5, 1], [1, -6], [-4, 4]] as const) {
    bot.entity.position = new Vec3(0.5, floorAt(bot, 0, 0), 0.5);
    const to = new Vec3(x + 0.5, floorAt(bot, x, z), z + 0.5);
    out += [true, false].map((sprint) => (check.canStraightLine([to], sprint) ? "1" : "0")).join("");
  }
  return out;
};

console.log("same routes, same walks");
{
  const before = lands.map((b, i) => [route(b, i % 2 === 1, far()), i < 3 ? route(b, false, nowhere()) : "", walks(b), route(b, false, far(), 32)]);
  installSearchBudget();
  for (const b of lands) installBlockCache(b as never);
  const after = lands.map((b, i) => [route(b, i % 2 === 1, far()), i < 3 ? route(b, false, nowhere()) : "", walks(b), route(b, false, far(), 32)]);
  const same = (k: number) => before.filter((b, i) => b[k] !== after[i]![k]).length;
  const found = before.filter((b) => b[0]!.startsWith("success")).length;
  assert(`16 routes over rough land, half of them with digging (${found} arrive)`, same(0) === 0 && found >= 12, `${same(0)} differ, ${found} arrive: ${before.map((b) => b[0]!.split(" ").slice(0, 3).join(" ")).join(" | ")}`);
  assert("a goal nobody can reach: the same search until the end", same(1) === 0 && before.slice(0, 3).every((b) => b[1]!.startsWith("noPath")));
  assert("with blocks in the bag to put down on the way", same(3) === 0 && before.every((b) => b[3]!.startsWith("success")), `${same(3)} differ`);
  const all = before.map((b) => b[2]).join("");
  assert("straight walks, free and blocked", same(2) === 0 && all.includes("1") && all.includes("0"), `${same(2)} differ`);
}

console.log("the nearest blocks, also in the section next door");
for (const version of ["1.8.8", "1.9.4", "1.12.2", "1.13.2", "1.14.4", "1.16.5", "1.21.11"]) {
  const reg = registryOf(version);
  const state = (name: string) => reg.blocksByName[name].minStateId ?? reg.blocksByName[name].id << 4;
  const { world } = worldOf(reg, (c) => {
    for (let x = 0; x < 16; x++)
      for (let z = 0; z < 16; z++) {
        for (let y = 0; y < 20; y++) c.setBlockStateId(new Vec3(x, y, z), state(random() < 0.3 ? "dirt" : "stone"));
        if (random() < 0.02) c.setBlockStateId(new Vec3(x, 20 + Math.floor(random() * 25), z), state("chest"));
      }
  });
  const bot: any = { world, registry: reg, game: { minY: 0, height: 128 }, entity: { position: new Vec3(0, 0, 0) }, blockAt: (p: Vec3) => world.getBlock(p) };
  installNearestBlocks(bot);
  const name = (n: string) => (b: any) => b?.name === n;
  const open = (b: any) => world.getBlock(b.position.offset(0, 1, 0))?.boundingBox === "empty";
  const asks = [
    { matching: name("chest"), maxDistance: 32, count: 1 },
    { matching: reg.blocksByName.chest.id, maxDistance: 24, count: 5 },
    { matching: name("stone"), maxDistance: 16, count: 48, useExtraInfo: open },
    { matching: [reg.blocksByName.dirt.id, reg.blocksByName.chest.id], maxDistance: 9, count: 5000 },
    { matching: name("chest"), maxDistance: 12, count: 3, useExtraInfo: true }
  ];
  let wrong = 0;
  for (let i = 0; i < 20; i++) {
    const ask: any = asks[i % asks.length];
    const at = new Vec3(random() * 30 - 8, 15 + random() * 12, random() * 30 - 8);
    bot.entity.position = at;
    const from = at.floored();
    const all: number[] = [];
    const m = typeof ask.matching === "function" ? ask.matching : (b: any) => [ask.matching].flat().includes(b.type);
    for (let x = -ask.maxDistance; x <= ask.maxDistance; x++)
      for (let y = -ask.maxDistance; y <= ask.maxDistance; y++)
        for (let z = -ask.maxDistance; z <= ask.maxDistance; z++) {
          if (Math.hypot(x, y, z) > ask.maxDistance) continue;
          const b = world.getBlock(from.offset(x, y, z));
          if (b && m(b) && (typeof ask.useExtraInfo !== "function" || ask.useExtraInfo(b))) all.push(Math.hypot(x, y, z));
        }
    const want = all.sort((a, b) => a - b).slice(0, ask.count);
    const got = bot.findBlocks(ask) as Vec3[];
    if (got.length !== want.length || got.some((p, k) => Math.abs(p.distanceTo(from) - want[k]!) > 1e-9 || !m(world.getBlock(p)))) wrong++;
  }
  assert(`${version}: 20 searches give what a look at every block gives`, wrong === 0, `${wrong} wrong`);

  // the two others that read a chunk without making blocks of it
  const look = quickLook(bot);
  let odd = 0;
  for (let i = 0; i < 400; i++) {
    const p = new Vec3(Math.floor(random() * 30) - 10, Math.floor(random() * 45), Math.floor(random() * 30) - 10);
    if (look(p.x, p.y, p.z)?.name !== world.getBlock(p)?.name) odd++;
  }
  assert(`${version}: the light look sees the same blocks`, odd === 0, `${odd} of 400`);
  bot.entities = {};
  const tile = readMap(bot, { x: 3, z: 3, radius: 16 }).tiles.find((t) => t.x === 0 && t.z === 0);
  const data = Buffer.from(tile?.d ?? "", "base64");
  let low = 0;
  for (let z = 0; z < 16; z++)
    for (let x = 0; x < 16; x++) {
      let top = 60;
      while (top > 0 && world.getBlock(new Vec3(x, top, z))?.name === "air") top--;
      if (data.length !== 1280 || data.readInt16LE((z * 16 + x) * 5 + 3) !== top) low++;
    }
  assert(`${version}: the map shows the highest block`, low === 0, `${low} of 256 differ`);
}

console.log("a walk against a wall is not played to the end");
{
  let steps = 0;
  const p = {
    simulateUntil(goal: (s: any) => boolean, controller: (s: any, t: number) => void, ticks: number) {
      const s = { pos: new Vec3(0, 0, 0), vel: new Vec3(0, 0, 0) };
      for (let i = 0; i < ticks; i++) {
        controller(s, i);
        steps++;
        if (i < 3) s.pos.x += 0.1;
        if (goal(s)) break;
      }
      return s;
    },
    canStraightLine() {
      this.simulateUntil(() => false, () => undefined, 200);
      return false;
    }
  };
  stopWhenStill(p as never);
  p.canStraightLine();
  const walk = steps;
  steps = 0;
  p.simulateUntil(() => false, () => undefined, 200);
  assert("it stops when nothing moves any more; other simulations run on", walk > 10 && walk < 20 && steps === 200, `${walk} ${steps}`);
}

console.log("search time is shared");
{
  const alone = new SearchBudget();
  const one = {};
  const grants: number[] = [];
  for (let t = 1000; t < 2000; t += 50) {
    const ms = alone.share(one, 40, t);
    grants.push(ms);
    alone.used(one, ms, false);
  }
  assert("one search keeps its 40 ms in every step", grants.every((g) => g === 40));

  const many = new SearchBudget();
  const bots = Array.from({ length: 8 }, () => ({}));
  let used = 0;
  for (let t = 1000; t < 3000; t += 50)
    for (const b of bots) {
      const ms = many.share(b, 40, t);
      if (t >= 1100) used += ms;
      many.used(b, ms, false);
    }
  assert("eight together leave time for the steps", used / 1900 < 0.65, `${(used / 1900).toFixed(2)} of the time`);
  assert("a caller that wants one long answer gets it", many.share({}, 120, 3000) === 120);
  for (const b of bots) many.used(b, 0, true);
  assert("searches that ended do not count", many.share(one, 40, 3600) === 40);
  let burst = 0;
  for (let i = 0; i < 4; i++) {
    const ms = many.share(one, 40, 5000 + i);
    burst += ms;
    many.used(one, ms, false);
  }
  assert("four steps at once do not get the time of four", burst < 55, `${burst} ms`);
}

console.log("bamboo stands where the game puts it");
for (const version of ["1.14.4", "1.21.11"]) {
  const registry = registryOf(version);
  const { world } = worldOf(registry, () => undefined);
  const bot = { world, blockAt: ((p: Vec3) => world.getBlock(p)) as (p: Vec3, extra?: boolean) => any };
  installShiftedBlocks(bot as never);
  installBlockCache(bot as never);
  const put = (x: number, z: number, name: string) => world.setBlockStateId(new Vec3(x, 5, z), registry.blocksByName[name].defaultState);
  const west = (x: number, z: number) => bot.blockAt(new Vec3(x, 5, z), false).shapes[0][0] as number;
  put(0, 0, "bamboo");
  put(3, 7, "bamboo");
  put(4, 7, "stone");
  // twice: the kept block must not move on
  const at = [west(3, 7), west(3, 7)];
  assert(`${version}: the one at 0, 0 is the one of the library, the others are shifted`, west(0, 0) === 0.15625 && at[0] === 0.40625 + shiftAt(3, 7, 0.25)[0] && at[1] === at[0] && west(4, 7) === 0, `${west(0, 0)} ${at}`);
}
{
  // two spots of a real server where a bot hung in the air on a stalk it did not see
  const on = (x: number, z: number, px: number, pz: number) => {
    const [dx, dz] = shiftAt(x, z, 0.25);
    const hits = (from: number, p: number) => from + 0.1875 > p - 0.3 && from < p + 0.3;
    return hits(x + 0.40625 + dx, px) && hits(z + 0.40625 + dz, pz);
  };
  assert("a bot that the server held up was held up by bamboo", on(14178, 14026, 14178.85, 14026.47) && on(14004, 14155, 14004.785, 14155.476));
}

console.log("a broken look is reported by the bot it belongs to");
{
  const named: string[] = [];
  const [one, two] = ["one", "two"].map((name) => {
    const { world } = worldOf(registryOf("1.21.11"), () => undefined);
    const bot = Object.assign(new EventEmitter(), { world, entities: {}, _client: new EventEmitter() });
    installStateGuard(bot as never, () => void named.push(name));
    return world;
  });
  const bad = () => new Vec3(NaN, 0, 0);
  const hit = two.raycast(new Vec3(0, 5, 0), bad(), 10);
  one.raycast(bad(), new Vec3(1, 0, 0), 10);
  assert("it hits nothing, and the second bot's report has the second bot's name", hit === null && named.join() === "two,one", named.join());
}

console.log(failures ? `\nsearch unit FAILED (${failures})` : "\nsearch unit passed");
process.exit(failures ? 1 : 0);
