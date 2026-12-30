/**
 * Falls with something in the bag that breaks them (server/src/modules/survival/fallGuard.ts). No Minecraft server:
 * the bot moves by the rules of the game in a world of its own, its packets go through the same queue as in the bot,
 * and the test plays the server. That one hears of everything a little later, looks whether a player could make a
 * click like that, and counts the fall as the game does. The clock runs as fast as the computer can.
 */
import { EventEmitter } from "events";
import { createRequire } from "module";
import { mock } from "node:test";
import { Vec3 } from "vec3";
import { installProtocolCompat } from "../server/src/core/protocolCompat";
import { FallGuardService } from "../server/src/modules/survival/fallGuard";

const req = createRequire(import.meta.url);
const { Physics, PlayerState } = createRequire(req.resolve("mineflayer"))("prismarine-physics");
let failures = 0;
const assert = (name: string, cond: boolean, detail?: string) => {
  if (!cond) failures++;
  console.log(cond ? `  ok ${name}` : `  FAIL ${name}${detail ? " — " + detail : ""}`);
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Params = Record<string, unknown>;
type Three = [number, number, number];
interface Block {
  name: string;
  stateId: number;
  shapes: number[][];
  position: Vec3;
}
interface Lib {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registry: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Block: any;
  newer(v: string): boolean;
}
const libs = new Map<string, Lib>();
function libOf(version: string): Lib {
  let lib = libs.get(version);
  if (!lib) {
    const registry = req("prismarine-registry")(version);
    libs.set(version, (lib = { registry, Block: req("prismarine-block")(registry), newer: (v) => registry.version[">="](v) as boolean }));
  }
  return lib;
}

const GROUND = 64;
const cellOf = (p: { x: number; y: number; z: number }): Three => [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)];

/** What one side holds for true. */
class World {
  readonly cells = new Map<string, number>();
  private readonly made = new Map<string, Block>();
  constructor(
    private readonly lib: Lib,
    private readonly base: (x: number, y: number, z: number) => number
  ) {}
  state(x: number, y: number, z: number): number {
    return this.cells.get(`${x},${y},${z}`) ?? this.base(x, y, z);
  }
  at(p: { x: number; y: number; z: number }): Block {
    const [x, y, z] = cellOf(p);
    const state = this.state(x, y, z);
    let block = this.made.get(`${x},${y},${z}`);
    if (!block || block.stateId !== state) {
      block = this.lib.Block.fromStateId(state, 0) as Block;
      block.position = new Vec3(x, y, z);
      this.made.set(`${x},${y},${z}`, block);
    }
    return block;
  }
}

interface Fall {
  version?: string;
  /** one fall after the other, each with the whole bag again */
  heights: number[];
  bag: string[];
  /** the way there and back, in ms */
  ping?: number;
  /** two steps in one go, as Windows runs them now and then */
  inPairs?: boolean;
  ground?: string;
  /** what lies or grows on it */
  top?: string;
  /** a wall beside the way down */
  wall?: boolean;
  dimension?: string;
  /** the bot never hears of the block that was poured */
  unheard?: boolean;
  /** falls in which the server takes back every click, or hears of none */
  refuses?: number;
  deaf?: number;
  /** how far what the bot breaks flies off */
  flies?: number;
  /** where in its cell the bot falls; the wall is at 1 */
  x?: number;
  health?: number;
}

const GIVES_WAY = /^(air|short_grass|tallgrass|leaf_litter|snow|snow_layer)$/;
const CATCHES = /^(cobweb|web|ladder|vine|scaffolding|water)$/;
const SIDES: Three[] = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];

async function fall({ version = "1.21.11", heights, bag, ping = 0, inPairs = false, ground = "stone", top, wall = false, dimension = "overworld", unheard = false, refuses = 0, deaf = 0, flies = 0, x: startX = 0.5, health = 20 }: Fall) {
  const lib = libOf(version);
  const { registry, newer } = lib;
  const stateNamed = (name: string) => registry.blocksByName[name].defaultState as number;
  const base = (x: number, y: number) => (y < GROUND ? stateNamed(ground) : wall && x === 1 ? stateNamed("stone") : y === GROUND && top ? stateNamed(top) : 0);
  const real = new World(lib, base);
  const seen = new World(lib, base);
  const later = (fn: () => void) => void setTimeout(fn, ping / 2);

  // what the server knows of the bot
  const server = { x: 0.5, y: GROUND, z: 0.5, yaw: 0, pitch: 0, sneaking: false, fallen: 0, held: 0, bag: [] as { name: string; count: number }[] };
  /** around: a web or powder snow was put down where the feet are, and the next step goes on to the ground in it */
  let round = { hurt: 0, placed: 0, pours: 0, scoops: 0, refused: 0, astray: 0, stuck: 0, opened: 0, blind: 0, around: false };
  /** steps since the snow under the bot went into the bucket */
  let sinceSnow = -1;
  /** the block that broke since the last step */
  let broken: Three | null = null;
  let landed: { pours: number; scoops: number; at: number } | null = null;
  let turn = 0;
  let lying: { id: number; name: string; at: number; x: number; z: number }[] = [];
  /** clicks whose look has to be that of the step before or of the next one */
  let doubts: { on: Three; face: Three; eye: Three }[] = [];
  /** The looks named in clicks since the last step: each has to be the one of its step. */
  let named: { x: number; y: number }[] = [];
  // what the bot knows of itself
  let mine: { name: string; count: number }[] = [];
  let offhand = "";
  let slot = 0;

  const tellBag = () => {
    const now = server.bag.map((i) => ({ ...i }));
    later(() => void (mine = now));
  };
  const tellBlock = ([x, y, z]: Three) => {
    const state = real.state(x, y, z);
    if (!unheard) later(() => world.setBlockStateId(new Vec3(x, y, z), state));
  };
  const eyeOf = (): Three => [server.x, server.y + (server.sneaking && newer("1.14") ? 1.27 : 1.62), server.z];
  const wayOf = (yaw: number, pitch: number): Three => {
    const [a, b] = [(yaw * Math.PI) / 180, (pitch * Math.PI) / 180];
    return [-Math.sin(a) * Math.cos(b), -Math.sin(b), Math.cos(a) * Math.cos(b)];
  };
  /** The look meets that side of the block within reach. */
  const meets = ({ on, face, eye }: { on: Three; face: Three; eye: Three }) => {
    const way = wayOf(server.yaw, server.pitch);
    const k = face.findIndex((v) => v !== 0);
    const far = (on[k]! + (face[k]! > 0 ? 1 : 0) - eye[k]!) / way[k]!;
    return far > 0 && far <= 4.5 && [0, 1, 2].every((i) => i === k || (eye[i]! + way[i]! * far > on[i]! - 1e-3 && eye[i]! + way[i]! * far < on[i]! + 1.001));
  };
  const body = (x: number, y: number, z: number) => [x - 0.3, y, z - 0.3, x + 0.3, y + 1.8, z + 0.3];
  const overlap = (block: Block, cell: Three, who: number[], by = 1e-6) =>
    block.shapes.some((s) => [0, 1, 2].every((i) => cell[i]! + s[i]! < who[i + 3]! - by && cell[i]! + s[i + 3]! > who[i]! + by));
  const stateFor = (name: string, face: Three): number | null => {
    if (!registry.blocksByName[name]) return null;
    if (name !== "ladder") return stateNamed(name);
    const facing = face[2] < 0 ? 0 : face[2] > 0 ? 1 : face[0] < 0 ? 2 : 3;
    if (!newer("1.13")) return (registry.blocksByName.ladder.minStateId as number) + facing + 2;
    return lib.Block.fromProperties(registry.blocksByName.ladder.id, { facing: ["north", "south", "west", "east"][facing], waterlogged: false }, 0).stateId as number;
  };

  const puts = (p: Params) => {
    if (turn <= deaf) return;
    const at = p.location as Vec3;
    const face = SIDES[p.direction as number]!;
    const on: Three = [at.x, at.y, at.z];
    const cell: Three = [on[0] + face[0], on[1] + face[1], on[2] + face[2]];
    const held = server.bag[server.held];
    const name = held?.name === "powder_snow_bucket" ? "powder_snow" : held?.name;
    const click = { on, face, eye: eyeOf() };
    if (!meets(click)) doubts.push(click);
    const clicked = real.at(at);
    const there = real.at({ x: cell[0], y: cell[1], z: cell[2] });
    const state = name && held!.count > 0 ? stateFor(name, face) : null;
    if (clicked.name === "crafting_table" && !server.sneaking) round.opened++;
    else if (
      turn <= refuses ||
      state === null ||
      !GIVES_WAY.test(there.name) ||
      there.shapes.length ||
      (name === "scaffolding" && ground.includes("leaves")) ||
      // scaffolding is in nobody's way
      (name !== "scaffolding" && overlap(lib.Block.fromStateId(state, 0), cell, body(server.x, server.y, server.z)))
    )
      round.refused++;
    else {
      real.cells.set(cell.join(), state);
      round.placed++;
      if (name === "powder_snow") Object.assign(held!, { name: "bucket" }), round.pours++;
      else held!.count--;
      round.around = Math.floor(server.y) === cell[1] && (name === "cobweb" || (name === "powder_snow" && server.y < cell[1] + 0.9));
    }
    tellBlock(on);
    tellBlock(cell);
    tellBag();
  };
  /** The bucket is emptied or filled where the look ends: the server finds the block by itself. */
  const uses = (pitch: number) => {
    if (turn <= deaf) return;
    const held = server.bag[server.held];
    if (!held || !/^(water_)?bucket$/.test(held.name)) return;
    const eye = eyeOf();
    const way = wayOf(server.yaw, pitch);
    const reach = newer("1.20.5") ? 4.5 : 5;
    let before = cellOf({ x: eye[0], y: eye[1], z: eye[2] });
    for (let far = 0; far <= reach; far += 0.01) {
      const cell = cellOf({ x: eye[0] + way[0] * far, y: eye[1] + way[1] * far, z: eye[2] + way[2] * far });
      const { name } = real.at({ x: cell[0], y: cell[1], z: cell[2] });
      if (name !== "air" && !(held.name === "water_bucket" && name === "water")) {
        if (held.name === "bucket" && (name === "water" || name === "powder_snow")) {
          held.name = `${name}_bucket`;
          round.scoops++;
          if (name === "powder_snow") sinceSnow = 0;
          real.cells.set(cell.join(), 0);
          tellBlock(cell);
          return tellBag();
        }
        if (held.name === "bucket" || turn <= refuses) return;
        held.name = "bucket";
        round.pours++;
        // leaves take it in
        if (!ground.includes("leaves")) real.cells.set(before.join(), stateNamed("water"));
        tellBlock(before);
        return tellBag();
      }
      before = cell;
    }
  };
  const moves = (to: { x: number; y: number; z: number }, onGround: boolean) => {
    const from = { x: server.x, y: server.y, z: server.z };
    const far = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    if (far >= 1 && newer("1.18.2"))
      for (let i = 0; i <= 50; i++) if (CATCHES.test(real.at({ x: from.x + ((to.x - from.x) * i) / 50, y: from.y + ((to.y - from.y) * i) / 50, z: from.z + ((to.z - from.z) * i) / 50 }).name)) server.fallen = 0;
    server.fallen += Math.max(0, from.y - to.y);
    // in snow a step down is half as long again: the first one after the click still, the second one no longer
    if (sinceSnow >= 0 && ++sinceSnow <= 2 && Math.abs(from.y - to.y - (sinceSnow === 1 ? 0.0784 : 0.1176)) < 1e-3) round.stuck++;
    // nobody stands on a block that is gone
    if (broken && onGround && Math.floor(to.x) === broken[0] && Math.floor(to.z) === broken[2] && Math.abs(to.y - broken[1] - 1) < 0.01) round.stuck++;
    broken = null;
    Object.assign(server, to);
    const me = body(to.x, to.y, to.z);
    const feet = real.at(to).name;
    const touches = (names: RegExp) => [0, 1].some((up) => names.test(real.at({ x: to.x, y: to.y + up, z: to.z }).name));
    if (touches(/^water$/) || (!newer("1.21.2") && (touches(/^(cob)?web$/) || feet === "powder_snow"))) server.fallen = 0;
    for (const dx of [-0.29, 0.29]) {
      const cell = cellOf({ x: to.x + dx, y: to.y + 0.01, z: to.z });
      const block = real.at({ x: cell[0], y: cell[1], z: cell[2] });
      // nobody stands in a block; who sneaks may be in scaffolding
      if (block.name !== "scaffolding" && overlap(block, cell, me, 0.02)) {
        round.stuck++;
        break;
      }
    }
    if (onGround || (round.around && to.y < from.y)) {
      const under = round.around ? "stone" : real.at({ x: to.x, y: to.y - 0.2, z: to.z }).name;
      const part = under === "hay_block" && newer("1.9") ? 0.2 : (/^slime/.test(under) && !server.sneaking) || under === "powder_snow" ? 0 : 1;
      const hurt = Math.ceil((server.fallen - 3) * part);
      server.fallen = 0;
      if (hurt > 0) {
        round.hurt = Math.max(round.hurt, hurt);
        later(() => void (bot.health = Math.max(0, bot.health - hurt)));
      }
    }
    round.around = false;
    if (onGround || touches(/^(water|(cob)?web)$/) || feet === "powder_snow") landed ??= { pours: round.pours, scoops: round.scoops, at: Date.now() };
  };
  const breaks = (cell: Three, tool: string) => {
    const { name } = real.at({ x: cell[0], y: cell[1], z: cell[2] });
    if (name === "air") return;
    real.cells.set(cell.join(), 0);
    broken = cell;
    tellBlock(cell);
    if (/^(cobweb|web|vine)$/.test(name) && (tool !== "shears" || (name === "web" && !newer("1.9")))) return;
    const id = 100 + lying.length + turn * 10;
    const at = { x: cell[0] + 0.5 - flies, y: GROUND, z: cell[2] + 0.5 };
    lying.push({ id, name, at: Date.now(), x: at.x, z: at.z });
    later(() => void (bot.entities[id] = { id, name: "item", position: new Vec3(at.x, at.y, at.z) }));
  };
  const arrives = (name: string, params: Params) => {
    if (name === "position" || name === "position_look" || name === "look" || name === "flying") {
      if (typeof params.pitch === "number") Object.assign(server, { yaw: params.yaw, pitch: params.pitch });
      round.astray += named.filter((a) => Math.fround(a.x) !== server.yaw || Math.fround(a.y) !== server.pitch).length + doubts.filter((d) => !meets(d)).length;
      named = [];
      doubts = [];
      if (typeof params.y === "number") moves({ x: params.x as number, y: params.y, z: params.z as number }, !!params.onGround);
    } else if (name === "use_item" || (name === "block_place" && (params.location as Vec3).y >= 200)) {
      if (newer("1.21")) named.push(params.rotation as { x: number; y: number });
      uses(newer("1.21") ? (params.rotation as { y: number }).y : server.pitch);
    } else if (name === "block_place") puts(params);
    else if (name === "held_item_slot") server.held = params.slotId as number;
    else if (name === "player_input") server.sneaking = (params.inputs as { shift: boolean }).shift;
    else if (name === "entity_action" && /^[01]$|sneaking/.test(String(params.actionId))) server.sneaking = /^(0|start_sneaking)$/.test(String(params.actionId));
  };

  const client = Object.assign(new EventEmitter(), { state: "play", write: (name: string, params: Params) => later(() => arrives(name, params)) });
  const write = (name: string, params: Params) => (client as { write(n: string, p: Params): void }).write(name, params);
  const keys = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const entity = {
    id: 1, position: new Vec3(0.5, GROUND, 0.5), velocity: new Vec3(0, 0, 0), yaw: 2, pitch: 0, eyeHeight: 1.62, height: 1.8, width: 0.6, onGround: true, effects: {}, attributes: {},
    isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false, elytraFlying: false
  };
  /** the look as the library tells it to a server */
  const toldLook = () => ({ x: Math.fround(180 - (entity.yaw * 180) / Math.PI), y: Math.fround((-entity.pitch * 180) / Math.PI) });
  const world = {
    getBlock: (p: Vec3) => seen.at(p),
    setBlockStateId: (p: Vec3, state: number) => {
      const was = seen.at(p);
      seen.cells.set(cellOf(p).join(), state);
      bot.emit(`blockUpdate:${p}`, was, seen.at(p));
    }
  };
  const bot = Object.assign(new EventEmitter(), {
    _client: client,
    username: "Bot",
    player: { ping },
    players: {},
    version,
    registry,
    supportFeature: (f: string) => registry.supportFeature(f),
    health: 20,
    food: 20,
    game: { gameMode: "survival", dimension },
    entity,
    entities: {} as Record<number, { id: number; name: string; position: Vec3 }>,
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    world,
    physics: Physics(registry, world),
    blockAt: (p: Vec3) => seen.at(p),
    canSeeBlock: () => true,
    inventory: { slots: [] as unknown[], items: () => mine.map(({ name, count }, i) => ({ name, count, type: 1, slot: 36 + i })).filter((i) => i.count > 0) },
    equip: async ({ name }: { name: string }, to: string) => {
      const i = mine.findIndex((q) => q.name === name && q.count > 0);
      if (to === "off-hand") {
        offhand = name;
        bot.inventory.slots[45] = { name };
        mine[i]!.count = server.bag[i]!.count = 0;
        return;
      }
      slot = i;
      write("held_item_slot", { slotId: i });
    },
    // the library turns at once when it is told to
    look: async (yaw: number, pitch: number) => void Object.assign(entity, { yaw, pitch }),
    lookAt: async (p: Vec3) => {
      const [dx, dy, dz] = [p.x - entity.position.x, p.y - entity.position.y - 1.62, p.z - entity.position.z];
      Object.assign(entity, { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) });
    },
    setControlState: (k: keyof typeof keys, on: boolean) => {
      if (keys[k] === on) return;
      keys[k] = on;
      if (k !== "sneak") return;
      if (newer("1.21.6")) write("player_input", { inputs: { shift: on } });
      else write("entity_action", { entityId: 1, actionId: on ? 0 : 1, jumpBoost: 0 });
    },
    swingArm: () => {},
    clearControlStates: () => void Object.assign(keys, { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }),
    deactivateItem: () => write("block_dig", { status: 5, location: new Vec3(0, 0, 0), face: 0, sequence: 0 }),
    activateItem: () => {
      const rotation = toldLook();
      if (newer("1.9")) write("use_item", { hand: 0, sequence: 1, rotation });
      else write("block_place", { location: new Vec3(-1, 255, -1), direction: -1 });
    },
    _genericPlace: async (b: Block, face: Vec3, { delta }: { delta: Vec3 }) => {
      const direction = SIDES.findIndex((s) => s[0] === face.x && s[1] === face.y && s[2] === face.z);
      if ([delta.x, delta.y, delta.z].some((v) => !(v >= 0 && v <= 1))) round.astray++;
      write("block_place", { location: b.position, direction, hand: 0 });
    },
    digTime: (b: Block) => (/^(slime|scaffolding)/.test(b.name) ? 0 : /web$/.test(b.name) && !/shears|sword/.test(mine[slot]?.name ?? "") ? 20_000 : 250),
    canDigBlock: () => true,
    dig: async (b: Block) => {
      const tool = mine[slot]?.count ? mine[slot]!.name : "";
      const cell = cellOf(b.position);
      // with the head in its cell the look at the middle of a ladder goes past it
      const blind = /^(ladder|vine)$/.test(b.name) && cellOf({ ...entity.position, y: entity.position.y + 1.62 }).join() === cell.join();
      const ms = bot.digTime(b);
      // what breaks at once does so with the first click; the library hears of it a moment later
      if (!ms) atStep.push(() => breaks(cell, tool));
      await sleep(ms || 20);
      if (blind) return void round.blind++;
      if (ms) atStep.push(() => breaks(cell, tool));
      world.setBlockStateId(b.position, 0);
    }
  });
  /** clicks that go out with the next step */
  const atStep: (() => void)[] = [];
  Object.defineProperty(bot, "heldItem", { get: () => (mine[slot]?.count ? { name: mine[slot]!.name, type: 1, slot: 36 + slot } : null) });
  installProtocolCompat(bot as never);
  bot.emit("login");

  const quiet = () => {};
  const instance = { bot, status: "online", config: { id: "t", survival: {}, inventory: { bannedItems: [] } }, getLogger: () => ({ info: quiet, warn: quiet, debug: quiet, success: quiet }), emit: quiet, combat: undefined };
  const guard = new FallGuardService(instance as never);

  let told = toldLook();
  const step = () => {
    // the dead do not move
    if (bot.health <= 0) return;
    (bot.physics as { simulatePlayer(s: unknown, w: unknown): { apply(b: unknown): void } }).simulatePlayer(new PlayerState(bot, keys), world).apply(bot);
    bot.emit("physicsTick");
    const now = toldLook();
    const turned = now.x !== told.x || now.y !== told.y;
    told = now;
    const { x, y, z } = entity.position;
    for (const go of atStep.splice(0)) later(go);
    write(turned ? "position_look" : "position", { x, y, z, ...(turned ? { yaw: now.x, pitch: now.y } : {}), onGround: entity.onGround, flags: { onGround: entity.onGround } });
  };
  guard.attach(bot as never);
  let n = 0;
  const run = setInterval(() => {
    n++;
    if (!inPairs) step();
    else if (n % 2) {
      step();
      step();
    }
  }, 50);
  const ticks = setInterval(() => {
    const at = real.at(server).name;
    if (/^(ladder|vine|scaffolding|cobweb|web|powder_snow)$/.test(at) || /web$/.test(real.at({ ...server, y: server.y + 1 }).name)) server.fallen = 0;
    for (const item of lying.filter((i) => Date.now() - i.at > 500 && Math.abs(i.x - server.x) < 1.4 && Math.abs(i.z - server.z) < 1.4 && server.y - GROUND < 1.5)) {
      lying = lying.filter((i) => i !== item);
      const same = server.bag.find((i) => i.name === item.name);
      if (same) same.count++;
      else server.bag.push({ name: item.name, count: 1 });
      later(() => void delete bot.entities[item.id]);
      tellBag();
    }
  }, 50);

  const rounds = [];
  for (const height of heights) {
    turn++;
    round = { hurt: 0, placed: 0, pours: 0, scoops: 0, refused: 0, astray: 0, stuck: 0, opened: 0, blind: 0, around: false };
    landed = null;
    sinceSnow = -1;
    lying = [];
    real.cells.clear();
    seen.cells.clear();
    offhand = "";
    bot.inventory.slots.length = 0;
    Object.assign(server, { x: startX, y: GROUND + height, z: 0.5, fallen: 0, bag: bag.map((name) => ({ name, count: 1 })) });
    mine = bag.map((name) => ({ name, count: 1 }));
    Object.assign(entity, { position: new Vec3(startX, GROUND + height, 0.5), velocity: new Vec3(0, 0, 0), onGround: false });
    bot.health = health;
    const from = Date.now();
    let rest = 0;
    let freeAt: number | null = null;
    while (Date.now() - from < 60_000 && rest < 700 + ping * 4) {
      await sleep(20);
      const free = landed !== null && !guard.holdsMovement();
      rest = (free && (entity.onGround || entity.isInWater)) || bot.health <= 0 ? rest + 20 : 0;
      freeAt = free ? freeAt ?? Date.now() : null;
    }
    const bagNow = server.bag.filter((i) => i.count > 0).map((i) => i.name);
    const left = [...real.cells.entries()].filter(([, state]) => state !== 0).map(([cell]) => real.at(new Vec3(...(cell.split(",").map(Number) as Three))).name);
    const ghosts = [...seen.cells.keys()].filter((cell) => seen.cells.get(cell) !== real.state(...(cell.split(",").map(Number) as Three)));
    const at = landed as { pours: number; scoops: number; at: number } | null;
    rounds.push({
      ...round,
      dead: bot.health <= 0,
      at: { pours: at?.pours ?? -1, scoops: at?.scoops ?? -1 },
      missing: bag.filter((name) => !bagNow.includes(name)),
      left,
      ghosts: ghosts.length,
      busy: guard.holdsMovement(),
      sneaks: keys.sneak,
      /** how long after the landing the guard let go of the bot */
      free: (freeAt ?? Infinity) - (at?.at ?? 0),
      offhand
    });
    // whoever died is back in a moment, and the last answers have come in
    await sleep(bot.health <= 0 ? 3_000 : 500);
  }
  clearInterval(run);
  clearInterval(ticks);
  guard.detach();
  bot.emit("end");
  return rounds;
}
type Round = Awaited<ReturnType<typeof fall>>[number];

/** All falls of a group at once. */
async function play(falls: Fall[]): Promise<Round[][]> {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_700_000_000_000 });
  try {
    let over = false;
    const work = Promise.all(falls.map(fall)).finally(() => (over = true));
    while (!over) {
      mock.timers.tick(5);
      await new Promise((r) => setImmediate(r));
    }
    return await work;
  } finally {
    mock.timers.reset();
  }
}
const tell = (f: Fall, r: Round) =>
  `${f.version ?? "1.21.11"} ${f.heights.join("+")}${f.inPairs ? " pairs" : ""}${f.ping ? ` ${f.ping} ms` : ""} ${f.bag.join("+")}${f.ground || f.top ? ` on ${f.top ?? f.ground}` : ""}: hurt ${r.hurt}${r.dead ? " dead" : ""}, placed ${r.placed}, poured ${r.at.pours}/${r.pours}, scooped ${r.at.scoops}/${r.scoops}, refused ${r.refused}, astray ${r.astray}, stuck ${r.stuck}, opened ${r.opened}, blind ${r.blind}, missing ${r.missing.join("+") || "-"}, left ${r.left.join("+") || "-"}, ghosts ${r.ghosts}, busy ${r.busy}, sneaks ${r.sneaks}, off-hand ${r.offhand || "-"}, free after ${r.free} ms`;
async function many(name: string, falls: Fall[], good: (last: Round, f: Fall, all: Round[]) => boolean) {
  const out = await play(falls);
  const bad = out.map((all, i) => [falls[i]!, all] as const).filter(([f, all]) => !good(all.at(-1)!, f, all));
  assert(`${name} (${falls.length})`, falls.length > 0 && !bad.length, `${bad.length} of ${falls.length}: ${bad.slice(0, 4).map(([f, all]) => tell(f, all.at(-1)!)).join(" | ")}`);
}

/** Heights a little apart: they decide how far from the ground the last steps are. */
const near = (h: number, n = 4) => Array.from({ length: n }, (_, i) => h + i * 0.23);
/** Some step from there ends so high above the ground, and with the ground within reach. */
const stepsIn = (low: number, high = 2.875) => (height: number) => {
  for (let y = height, v = 0; y > 0; v = (v - 0.08) * 0.98, y += v) if (y >= low && y < high) return true;
  return false;
};
/** Nothing went wrong with the clicks, the bag is as before, nothing is left behind, and the bot is free. */
const tidy = (r: Round) => !r.refused && !r.astray && !r.stuck && !r.opened && !r.blind && !r.missing.length && !r.left.length && !r.ghosts && !r.busy && !r.sneaks;
/** one click before the landing and one after it */
const clean = (r: Round) => tidy(r) && r.hurt <= 0 && r.at.pours === 1 && r.at.scoops === 0 && r.pours === 1 && r.scoops === 1;
const unhurt = (r: Round) => tidy(r) && r.hurt <= 0 && r.placed === 1;

async function main() {
  const water = (heights: number[], more: Partial<Fall> = {}): Fall[] => heights.map((h) => ({ heights: [h], bag: ["water_bucket"], ...more }));
  // who ends a step just below the top of the snow needs a moment for the server to see it: not with the next step at once
  const inSnow = stepsIn(0.9, 1);
  const snow = (heights: number[], more: Partial<Fall> = {}) => water(heights.filter((h) => stepsIn(0.9)(h) && !(more.inPairs && inSnow(h))), { bag: ["powder_snow_bucket"], ...more });
  console.log("— falls with a bucket —");
  const heights = [12, 25, 40, 60, 100].flatMap((h) => near(h));
  for (const ping of [0, 120]) {
    await many(`1.21.11, ${ping} ms: poured once in time, and scooped up again`, water(heights, { ping }), clean);
    await many(`1.21.11, ${ping} ms, two steps in one go: no step is missed`, water(heights, { ping, inPairs: true }), clean);
  }
  await many("1.20.4, 1.12.2 and 1.8.8, where the click goes out by itself", ["1.20.4", "1.12.2", "1.8.8"].flatMap((version) => [0, 120].flatMap((ping) => water([12, 25, 60].flatMap((h) => near(h, 2)), { version, ping }))), clean);
  await many("powder snow is put down like a block", [0, 120].flatMap((ping) => [false, true].flatMap((inPairs) => snow([12, 25, 60].flatMap((h) => near(h, 6)), { ping, inPairs }))), clean);
  await many("and with the feet around the top of it already", snow(Array.from({ length: 400 }, (_, i) => 25 + i * 0.1).filter((h) => inSnow(h) && !stepsIn(1)(h))), clean);
  await many("powder snow on leaves, which take in water", snow(near(25), { ground: "oak_leaves" }), clean);
  await many("1.20.4: powder snow, where the answer to a click may come before the next step", snow([12, 25, 60].flatMap((h) => near(h, 6)), { version: "1.20.4" }), clean);
  await many("the bucket is filled again although the bot never heard of the water", water([12, 40].flatMap((h) => near(h, 2)), { version: "1.12.2", unheard: true }), (r) => clean({ ...r, ghosts: 0 }));
  const everything = ["hay_block", "slime_block", "cobweb", "ladder", "vine", "scaffolding", "powder_snow_bucket", "totem_of_undying"];
  await many("the water bucket comes first, whatever else there is", water([12, 25, 60].flatMap((h) => near(h, 3)), { bag: [...everything, "water_bucket"], wall: true }), (r) => clean(r) && !r.placed && !r.offhand);

  console.log("— falls with something else —");
  const SAVES: Array<{ item: string; with?: string[]; wall?: boolean; low: number; left?: number }> = [
    { item: "scaffolding", low: 0 },
    { item: "ladder", wall: true, low: 0 },
    { item: "vine", with: ["shears"], wall: true, low: 0 },
    { item: "hay_block", low: 1, left: 0.2 },
    { item: "slime_block", low: 1 },
    { item: "cobweb", with: ["shears"], low: 1 }
  ];
  for (const { item, with: more = [], wall, low, left = 0 } of SAVES) {
    const falls = [0, 120].flatMap((ping) =>
      [false, true].flatMap((inPairs) => [12, 25, 40, 60].flatMap((h) => near(h, 6)).filter(stepsIn(low)).map((h): Fall => ({ heights: [h], bag: [item, ...more], wall, ping, inPairs })))
    );
    // two steps in one go: the server sees the bot below the ladder only, and counts the last step on it
    const may = (f: Fall) => (left ? Math.ceil((f.heights[0]! - 3) * left) + 1 : f.inPairs && wall ? 1 : 0);
    await many(`${item} is put down in time and taken back`, falls, (r, f) => tidy(r) && r.placed === 1 && r.hurt <= may(f));
  }
  await many("after a jump off a low roof too", SAVES.flatMap(({ item, with: more = [], wall }) => [8, 8.6, 9.5].map((h): Fall => ({ heights: [h], bag: [item, ...more], wall }))), (r) => tidy(r) && r.hurt <= 2 && r.placed === 1);
  await many("the item is fetched when it has flown off", SAVES.filter((s) => !s.wall).map(({ item, with: more = [] }): Fall => ({ heights: [25], bag: [item, ...more], flies: 2 })), tidy);

  // from 60 blocks on some falls have no step with the feet above the block and the ground in reach
  const none = Array.from({ length: 24 }, (_, i) => 60 + i * 0.05).filter((h) => !stepsIn(0.9)(h));
  await many("no step for hay, slime, snow or a web: the scaffolding is taken", none.map((h) => ({ heights: [h], bag: ["hay_block", "slime_block", "cobweb", "powder_snow_bucket", "scaffolding"] })), unhurt);
  await many("and with none of that the totem", none.map((h) => ({ heights: [h], bag: ["hay_block", "slime_block", "cobweb", "totem_of_undying"] })), (r) => !r.placed && !r.refused && r.offhand === "totem_of_undying");
  await many("a boat breaks no fall, the totem does", near(25, 2).map((h) => ({ heights: [h], bag: ["oak_boat", "totem_of_undying"] })), (r) => !r.placed && r.offhand === "totem_of_undying");
  await many("nor does hay when a fifth of the damage is too much", near(60, 6).filter(stepsIn(1)).map((h) => ({ heights: [h], health: 9, bag: ["hay_block", "totem_of_undying"] })), (r) => !r.placed && r.offhand === "totem_of_undying");
  await many("anywhere in its cell a ladder catches the bot", [0.42, 0.51].flatMap((x) => near(25, 3).map((h) => ({ heights: [h], bag: ["ladder"], wall: true, x }))), unhurt);
  await many("closer to the wall it would be in the way: a vine", near(25, 3).map((h) => ({ heights: [h], bag: ["ladder", "vine", "shears"], wall: true, x: 0.6 })), unhurt);
  await many("a ladder without a wall is not taken for one", near(25, 2).map((h) => ({ heights: [h], bag: ["ladder", "vine", "hay_block"] })), (r) => tidy(r) && r.placed === 1 && r.hurt > 0 && r.hurt < 6);
  await many("without shears the web stays, and the bot is free at once", near(25, 3).map((h) => ({ heights: [h], bag: ["cobweb"] })), (r) => r.hurt <= 0 && !r.refused && r.left.join() === "cobweb" && !r.busy && r.free < 1_500);
  await many("a sword at least gets it out of the web", near(25, 3).map((h) => ({ heights: [h], bag: ["cobweb", "iron_sword"] })), (r) => r.hurt <= 0 && !r.left.length && !r.busy && r.free < 1_500);

  console.log("— where it goes wrong, and other places —");
  const each = [...SAVES.map(({ item, with: more = [], wall }) => ({ bag: [item, ...more], wall })), { bag: ["water_bucket"], wall: false }, { bag: ["powder_snow_bucket"], wall: false }];
  const well = (r: Round) => tidy(r) && r.hurt < 6 && r.placed + r.pours >= 1;
  await many("the server took it back: the bot dies, and the next fall goes well", each.map(({ bag, wall }) => ({ heights: [25, 25.3], refuses: 1, bag, wall })), (r, _f, [first]) => first!.dead && !first!.ghosts && !first!.busy && well(r));
  await many("the click got lost: nothing is left of it in the bot's world, and the next fall goes well", each.map(({ bag, wall }) => ({ heights: [25, 25.3], deaf: 1, bag, wall })), (r, _f, [first]) => first!.dead && !first!.ghosts && !first!.busy && well(r));
  await many("water is of no use in the nether", near(25).map((h) => ({ heights: [h], dimension: "the_nether", ground: "netherrack", bag: ["water_bucket", "slime_block"] })), (r) => unhurt(r) && !r.pours);
  await many("and stays in the bucket there", near(25, 2).map((h) => ({ heights: [h], dimension: "the_nether", ground: "netherrack", bag: ["water_bucket"] })), (r) => r.dead && !r.pours && !r.missing.length);
  const plants = ["short_grass", "leaf_litter", "snow"];
  await many("grass, leaf litter and a layer of snow are no ground", plants.flatMap((top) => [...each.filter((e) => !e.wall).map(({ bag }) => bag)].flatMap((bag) => near(25, 2).map((h): Fall => ({ heights: [h], ground: "grass_block", top, bag })))), well);
  await many("before 1.13 grass is a block, and the bucket is emptied on it", ["1.12.2", "1.8.8"].flatMap((version) => [undefined, "tallgrass", "snow_layer"].flatMap((top) => water([25, 40, 60].flatMap((h) => near(h)), { version, ground: "grass", top }))), clean);
  await many("hay, slime and a web stand on leaves, scaffolding does not", [["hay_block"], ["slime_block"], ["cobweb", "shears"], ["scaffolding", "slime_block"]].flatMap((bag) => near(25, 2).map((h): Fall => ({ heights: [h], ground: "oak_leaves", bag }))), well);
  await many("a crafting table is not opened: the bot sneaks for the click", [["hay_block"], ["cobweb", "shears"], ["powder_snow_bucket"], ["scaffolding"]].flatMap((bag) => near(25, 2).map((h): Fall => ({ heights: [h], ground: "crafting_table", bag }))), well);
  const soon: Record<number, number> = { 12: 6_500, 25: 8_500, 60: 11_000 };
  await many(
    "on slime the bot sneaks once a jump is so low that it does no harm, and stands",
    [12, 25, 60].flatMap((h) => near(h).filter(stepsIn(1)).flatMap((height) => ["1.21.11", "1.8.8"].map((version): Fall => ({ version, heights: [height], bag: [version === "1.8.8" ? "slime" : "slime_block"] })))),
    (r, { heights: [h] }) => unhurt(r) && r.free < soon[h! < 20 ? 12 : h! < 40 ? 25 : 60]!
  );
  await many("slime is no help to who sneaks, so it is not taken there", near(25, 2).map((h) => ({ heights: [h], ground: "crafting_table", bag: ["slime_block", "totem_of_undying"] })), (r) => !r.placed && r.offhand === "totem_of_undying");
  await many("it comes down through scaffolding that stands there", [25, 60].flatMap((h) => near(h)).map((h) => ({ heights: [h], top: "scaffolding", bag: [] })), (r) => r.hurt <= 0 && !r.sneaks);

  console.log("— other versions —");
  const old = (version: string, items: string[][], all: number[], more: Partial<Fall> = {}) => items.flatMap((bag) => all.map((h): Fall => ({ version, heights: [h], bag, wall: /ladder|vine/.test(bag[0]!), ...more })));
  const high = [12, 25, 60].flatMap((h) => near(h));
  await many("1.8.8 and 1.12.2: slime, web, ladder and vine", ["1.8.8", "1.12.2"].flatMap((v) => [...old(v, [["slime"]], high.filter(stepsIn(1))), ...old(v, [["ladder"], ["vine", "shears"], ...(v === "1.8.8" ? [] : [["web", "shears"]])], high)]), unhurt);
  await many("1.8.8: shears make string of a web, so nobody waits for it", old("1.8.8", [["web", "shears"]], high), (r) => r.hurt <= 0 && r.placed === 1 && !r.left.length && r.missing.join() === "web" && r.free < 1_500);
  await many("1.12.2: hay takes four fifths of the damage", old("1.12.2", [["hay_block"]], near(25)), (r) => tidy(r) && r.placed === 1 && Math.abs(r.hurt - 5) <= 1);
  await many("1.8.8: hay does not help, so it stays in the bag", old("1.8.8", [["hay_block", "slime"]], near(25)), unhurt);
  await many("1.20.4: all of them", [...old("1.20.4", [["slime_block"]], high.filter(stepsIn(1))), ...old("1.20.4", [["cobweb", "shears"], ["ladder"], ["scaffolding"]], high)], unhurt);
  await many("1.16.5: scaffolding where a step ends in it", old("1.16.5", [["scaffolding"]], high.filter(stepsIn(0.01, 0.99))), unhurt);
  await many("1.16.5: something else where none does", old("1.16.5", [["scaffolding", "slime_block"]], high.filter((h) => !stepsIn(0, 1)(h) && stepsIn(1)(h))), unhurt);
  console.log(failures ? `falls FAILED (${failures})` : "falls passed");
  process.exit(failures ? 1 : 0);
}
void main();
