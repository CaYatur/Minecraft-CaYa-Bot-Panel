/**
 * Falls with a bucket in the bag (server/src/modules/survival/fallGuard.ts). No Minecraft server: the steps of the bot
 * and its packets go through the same queue as in the bot, and the test plays the server: it hears of everything a
 * little later, pours where the bot looks when that is in reach, and scoops up again on the next click.
 */
import { EventEmitter } from "events";
import { createRequire } from "module";
import { Vec3 } from "vec3";
import { installProtocolCompat } from "../server/src/core/protocolCompat";
import { FallGuardService } from "../server/src/modules/survival/fallGuard";

const req = createRequire(import.meta.url);
let failures = 0;
const assert = (name: string, cond: boolean, detail?: string) => {
  if (!cond) failures++;
  console.log(cond ? `  ok ${name}` : `  FAIL ${name}${detail ? " — " + detail : ""}`);
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Params = Record<string, unknown>;
interface Fall {
  version: string;
  height: number;
  /** the way there and back, in ms */
  ping?: number;
  /** two steps in one go, as Windows runs them now and then */
  inPairs?: boolean;
  bucket?: "water_bucket" | "powder_snow_bucket";
  ground?: string;
  /** what else is in the bag */
  bag?: string[];
  /** the bot never hears of the block that was poured */
  unheard?: boolean;
}

const GROUND = 64;

async function fall({ version, height, ping = 0, inPairs = false, bucket = "water_bucket", ground = "stone", bag = [], unheard = false }: Fall) {
  const registry = req("prismarine-registry")(version);
  const newer = (v: string) => registry.version[">="](v) as boolean;
  const reach = newer("1.20.5") ? 4.5 : 5;
  const poured = bucket === "water_bucket" ? "water" : "powder_snow";

  // what the server knows
  const real = new Map<string, string>();
  const nameIn = (cells: Map<string, string>, x: number, y: number, z: number) => cells.get(`${x},${y},${z}`) ?? (y < GROUND ? ground : "air");
  const server = { x: 0.5, y: GROUND + height, z: 0.5, yaw: 0, pitch: 0, full: true, peak: GROUND + height, hurt: 0, pours: 0, scoops: 0 };
  /** The looks named in clicks since the last step, and how many of them were not the look of their step. */
  let aimed: { x: number; y: number }[] = [];
  let astray = 0;
  /** the clicks up to the end of the fall */
  let before: { pours: number; scoops: number } | null = null;
  // what the bot knows
  const seen = new Map<string, string>();
  const names = [bucket, ...bag];
  let held = "";
  const items = () => names.map((name, i) => ({ name, type: 1, slot: 36 + i, count: 1 }));

  const later = (fn: () => void) => void setTimeout(fn, ping / 2);
  const say = (x: number, y: number, z: number, name: string) => {
    real.set(`${x},${y},${z}`, name);
    if (!unheard) later(() => seen.set(`${x},${y},${z}`, name));
  };
  const hand = () => {
    const name = server.full ? bucket : "bucket";
    later(() => {
      if (held === names[0]) held = name;
      names[0] = name;
    });
  };
  /** straight enough down: the cell the server finds along the look, from the top */
  const click = (pitch: number, asBlock: boolean) => {
    if (pitch < 60 || (server.full && (bucket === "powder_snow_bucket") !== asBlock) || (!server.full && asBlock)) return;
    const eye = server.y + 1.62;
    const [x, z] = [Math.floor(server.x), Math.floor(server.z)];
    for (let y = Math.floor(eye); eye - y - 1 <= (asBlock ? reach + 1 : reach); y--) {
      const name = nameIn(real, x, y, z);
      if (name === "air") continue;
      if (server.full) {
        server.full = false;
        server.pours++;
        say(x, y + 1, z, ground.includes("leaves") && poured === "water" ? "air" : poured);
      } else if (name === poured) {
        server.full = true;
        server.scoops++;
        say(x, y, z, "air");
      } else return;
      return hand();
    }
  };
  const arrives = (name: string, params: Params) => {
    if (name === "position" || name === "position_look" || name === "look" || name === "flying") {
      if (typeof params.pitch === "number") Object.assign(server, { yaw: params.yaw, pitch: params.pitch });
      astray += aimed.filter((a) => Math.fround(a.x) !== server.yaw || Math.fround(a.y) !== server.pitch).length;
      aimed = [];
      if (typeof params.y === "number") {
        server.y = params.y;
        const inside = /water|powder/.test(nameIn(real, 0, Math.floor(server.y), 0));
        if (inside) server.peak = server.y;
        if (server.y <= GROUND + 0.001) {
          server.hurt = Math.max(server.hurt, Math.floor(server.peak - server.y - 3));
          server.peak = server.y;
        }
        // in the water the fall is over
        if (inside || server.y <= GROUND + 0.001) before ??= { pours: server.pours, scoops: server.scoops };
      }
    } else if (name === "use_item" || (name === "block_place" && (params.location as Vec3).y >= 200)) {
      if (newer("1.21")) aimed.push(params.rotation as { x: number; y: number });
      click(newer("1.21") ? (params.rotation as { y: number }).y : server.pitch, false);
    } else if (name === "block_place") click(90, true);
  };

  const client = Object.assign(new EventEmitter(), { state: "play", write: (name: string, params: Params) => later(() => arrives(name, params)) });
  const blockAt = (p: Vec3) => {
    const [x, y, z] = [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)];
    const name = nameIn(seen, x, y, z);
    const solid = !/air|water|powder/.test(name);
    return { name, stateId: name === "air" ? 0 : 1, type: name === "air" ? 0 : 1, boundingBox: solid ? "block" : "empty", position: new Vec3(x, y, z), metadata: 0, getProperties: () => ({ level: 0 }), shapes: [] };
  };
  const keys: Record<string, boolean> = {};
  /** the look as the library tells it to a server */
  const toldLook = () => ({ x: 180 - (entity.yaw * 180) / Math.PI, y: (-entity.pitch * 180) / Math.PI });
  const entity = { id: 1, position: new Vec3(0.5, GROUND + height, 0.5), velocity: new Vec3(0, 0, 0), yaw: 2, pitch: 0, eyeHeight: 1.62, height: 1.8, width: 0.6, onGround: false, effects: {} };
  const bot = Object.assign(new EventEmitter(), {
    _client: client,
    username: "Bot",
    player: { ping },
    players: {},
    version,
    registry,
    health: 20,
    game: { gameMode: "survival" },
    entity,
    entities: {},
    blockAt,
    canSeeBlock: () => true,
    inventory: { slots: [] as unknown[], items },
    equip: async (item: { name: string }) => void (held = item.name),
    // the library turns at once when it is told to
    look: async (yaw: number, pitch: number) => void Object.assign(entity, { yaw, pitch }),
    lookAt: async (p: Vec3) => {
      const [dx, dy, dz] = [p.x - entity.position.x, p.y - entity.position.y - 1.62, p.z - entity.position.z];
      Object.assign(entity, { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) });
    },
    setControlState: (k: string, on: boolean) => void (keys[k] = on),
    swingArm: () => {},
    clearControlStates: () => {},
    deactivateItem: () => write("block_dig", { status: 5, location: new Vec3(0, 0, 0), face: 0, sequence: 0 }),
    activateItem: () => {
      const rotation = toldLook();
      if (newer("1.9")) write("use_item", { hand: 0, sequence: 1, rotation });
      else write("block_place", { location: new Vec3(-1, 255, -1), direction: -1 });
    },
    activateBlock: async (b: { position: Vec3 }) => write("block_place", { location: b.position, direction: 1, hand: 0 }),
    _genericPlace: async (b: { position: Vec3 }) => write("block_place", { location: b.position, direction: 1, hand: 0 }),
    placeBlock: async () => {
      throw new Error("not in this test");
    }
  });
  Object.defineProperty(bot, "heldItem", { get: () => (held ? { name: held, type: 1, slot: 36 } : null) });
  const write = (name: string, params: Params) => (client as { write(n: string, p: Params): void }).write(name, params);
  installProtocolCompat(bot as never);
  bot.emit("login");

  const quiet = () => {};
  const instance = { bot, status: "online", config: { id: "t", survival: {}, inventory: { bannedItems: [] } }, getLogger: () => ({ info: quiet, warn: quiet, debug: quiet, success: quiet }), emit: quiet, combat: undefined };
  const guard = new FallGuardService(instance as never);

  let told = { x: 0, y: 0 };
  const step = () => {
    const state = { control: { forward: !!keys.forward, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }, yaw: entity.yaw, pitch: entity.pitch, onGround: entity.onGround, isCollidedHorizontally: false };
    (bot as unknown as Record<symbol, { onTick(s: unknown): void }>)[Symbol.for("caya.protocolCompat")]?.onTick(state);
    const wet = /water|powder/.test(nameIn(seen, 0, Math.floor(entity.position.y), 0));
    entity.velocity.y = wet ? entity.velocity.y * 0.5 - 0.02 : (entity.velocity.y - 0.08) * 0.98;
    let y = entity.position.y + entity.velocity.y;
    entity.onGround = y <= GROUND;
    if (entity.onGround) {
      y = GROUND;
      entity.velocity.y = 0;
    }
    entity.position = new Vec3(0.5, y, 0.5);
    bot.emit("physicsTick");
    const now = toldLook();
    const turned = now.x !== told.x || now.y !== told.y;
    told = now;
    write(turned ? "position_look" : "position", { x: 0.5, y, z: 0.5, ...(turned ? { yaw: now.x, pitch: now.y } : {}), onGround: entity.onGround, flags: { onGround: entity.onGround } });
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
  for (const until = Date.now() + 9_000; Date.now() < until && !entity.onGround; ) await sleep(10);
  for (const until = Date.now() + 2_500 + ping * 6; Date.now() < until && !(names[0] === bucket && server.full); ) await sleep(10);
  await sleep(ping + 400);
  clearInterval(run);
  guard.detach();
  bot.emit("end");
  const left = [...real.values()].filter((v) => v === poured).length;
  const { pours, scoops } = (before as { pours: number; scoops: number } | null) ?? { pours: -1, scoops: -1 };
  return { hurt: server.hurt, pours, scoops, poursAfter: server.pours - pours, full: server.full && names[0] === bucket, left, astray };
}

async function many(name: string, falls: Fall[], good: (r: Awaited<ReturnType<typeof fall>>) => boolean) {
  const out = await Promise.all(falls.map(fall));
  const bad = out.map((r, i) => [falls[i]!, r] as const).filter(([, r]) => !good(r));
  assert(name, !bad.length, `${bad.length} of ${falls.length}: ${bad.slice(0, 4).map(([f, r]) => `${f.version} ${f.height}${f.inPairs ? " pairs" : ""} hurt ${r.hurt} pours ${r.pours} scoops ${r.scoops}, poured again ${r.poursAfter}, full ${r.full} left ${r.left}, looks astray ${r.astray}`).join(" | ")}`);
}

/** Heights a little apart: they decide how far from the ground the last steps are. */
const near = (h: number, n = 4) => Array.from({ length: n }, (_, i) => h + i * 0.23);
/** one click before the landing, one after it, the bucket full, nothing left behind, and each click looks where its step looks */
const clean = (r: Awaited<ReturnType<typeof fall>>) => r.hurt <= 0 && r.pours === 1 && r.scoops === 0 && r.poursAfter === 0 && r.full && r.left === 0 && !r.astray;

async function main() {
  console.log("— falls with a bucket —");
  const heights = [12, 25, 40, 60, 100].flatMap((h) => near(h));
  for (const ping of [0, 120]) {
    await many(`1.21.11, ${ping} ms: poured once in time, and scooped up again`, heights.map((height) => ({ version: "1.21.11", height, ping })), clean);
    await many(`1.21.11, ${ping} ms, two steps in one go: no step is missed`, heights.map((height) => ({ version: "1.21.11", height, ping, inPairs: true })), clean);
  }
  await many("1.20.4, 1.12.2 and 1.8.8, where the click goes out by itself", ["1.20.4", "1.12.2", "1.8.8"].flatMap((version) => [12, 25, 60].flatMap((h) => near(h, 2).flatMap((height) => [0, 120].map((ping) => ({ version, height, ping }))))), clean);
  await many("powder snow is put down like a block", [12, 25, 60].flatMap((h) => near(h)).map((height) => ({ version: "1.21.11", height, bucket: "powder_snow_bucket" as const })), clean);
  await many("powder snow on leaves, which take in water", near(25).map((height) => ({ version: "1.21.11", height, ground: "oak_leaves", bucket: "powder_snow_bucket" as const })), clean);
  await many("water before hay when the ground takes it", near(25).map((height) => ({ version: "1.21.11", height, bag: ["hay_block"] })), clean);
  await many("the bucket is filled again although the bot never heard of the water", [12, 40].flatMap((h) => near(h, 2)).map((height) => ({ version: "1.12.2", height, unheard: true })), clean);
  console.log(failures ? `falls FAILED (${failures})` : "falls passed");
  process.exit(failures ? 1 : 0);
}
void main();
