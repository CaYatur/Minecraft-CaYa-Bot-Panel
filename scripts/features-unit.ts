/** Fishing, animals, villagers, enchanting, driving by hand, the map and clock rules: the parts that need no Minecraft server. */
import type { Bot } from "mineflayer";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import { pickTool } from "../server/src/core/toolChoice";
import { PRIORITY, TaskQueue } from "../server/src/core/TaskQueue";
import { worldAround } from "../server/src/core/worldReady";
import { clockDue, RuleEngine } from "../server/src/modules/automation/RuleEngine";
import { cleanInput, driveInput, dropDriver, isInteractive, startDrive } from "../server/src/modules/drive";
import { readEnchants } from "../server/src/modules/inventory/enchants";
import { bandsOf, boxFrom, unloadedPart } from "../server/src/modules/gather/area";
import { nextPair } from "../server/src/modules/village/breed";
import { isBaby } from "../server/src/modules/village/common";
import { chooseOffer } from "../server/src/modules/village/enchant";
import { professionOf, wanted, type Offer } from "../server/src/modules/village/trade";
import { findSpot, isBiteMetadata, openness, pickRod, rodUsesLeft } from "../server/src/modules/fishing";
import { isSeen, readMap } from "../server/src/modules/map";

let failures = 0;
function assert(name: string, cond: boolean) {
  if (cond) console.log(`  ok ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- clock rules
const monday8 = new Date(2026, 11, 21, 8, 5);
assert("clock: the minute matches", clockDue({ at: "08:05" }, monday8) && clockDue({ at: "8:05", days: [] }, monday8));
assert("clock: another minute does not", !clockDue({ at: "08:06" }, monday8) && !clockDue({ at: "20:05" }, monday8));
{
  // two bots and one rule for all of them, ten seconds apart
  const engine = new RuleEngine({ bots: new Map() } as never) as unknown as { heldBack(rule: object, bot: string): string | null };
  const rule = (type: string) => ({ id: type, trigger: { type }, cooldownMs: 10_000, maxTriggersPerMinute: 2 });
  {
    let slots: Array<{ name: string; count: number }> = [];
    let status = "online";
    const gained: string[] = [];
    const bots = new Map([["a", { status: "online", getSnapshot: () => ({ inventory: { slots } }) }]]);
    Object.defineProperty(bots.get("a")!, "status", { get: () => status });
    const items = new RuleEngine(bots as never) as unknown as { rules: object[]; tryFire: unknown; itemsSettledAt: Map<string, number>; onItemGainedTick(b: string): void };
    items.rules = [{ ...rule("item_gained"), enabled: true, botIds: "all" }];
    items.tryFire = (_r: object, _b: string, v: { item: string; delta: string }) => gained.push(`${v.item}${v.delta}`);
    const tick = (now: typeof slots, settled = true) => {
      slots = now;
      if (settled) items.itemsSettledAt.set("a", 0);
      items.onItemGainedTick("a");
    };
    tick([], false);
    tick([{ name: "dirt", count: 5 }], false); // arrives with the login
    tick([{ name: "dirt", count: 7 }]);
    tick([]);
    tick([{ name: "diamond", count: 1 }]); // the first thing in an empty inventory
    status = "offline";
    tick([]);
    status = "online";
    tick([{ name: "stone", count: 9 }], false);
    assert("the first item in an empty inventory is gained, what comes with the login is not", gained.join() === "dirt2,diamond1", gained.join());
  }
  {
    const timed = new RuleEngine({ bots: new Map() } as never) as unknown as { rules: object[]; intervals: Map<string, { ms: number; timer: NodeJS.Timeout }>; rewireIntervals(): void };
    const hourly = { ...rule("interval"), id: "hourly", enabled: true, trigger: { type: "interval", everyMs: 3_600_000 } };
    timed.rules = [hourly];
    timed.rewireIntervals();
    const before = new Map([...timed.intervals].map(([k, v]) => [k, v.timer]));
    timed.rules = [{ ...hourly, name: "renamed" }, { ...hourly, id: "other" }];
    timed.rewireIntervals();
    assert("saving a rule leaves the timers of the others running", [...before].every(([k, t]) => timed.intervals.get(k)?.timer === t) && timed.intervals.has("other"));
    timed.rules = [{ ...hourly, trigger: { type: "interval", everyMs: 60_000 } }, { ...hourly, id: "other", enabled: false }];
    timed.rewireIntervals();
    assert("another time or switching it off counts at once", timed.intervals.get("hourly")?.ms === 60_000 && !timed.intervals.has("other"));
    for (const { timer } of timed.intervals.values()) clearInterval(timer);
  }
  assert("a timer for all bots runs on each of them, and then waits", engine.heldBack(rule("interval"), "a") === null && engine.heldBack(rule("interval"), "b") === null && engine.heldBack(rule("interval"), "a") !== null && engine.heldBack(rule("interval"), "b") !== null);
  assert("one bot answers in chat, not all of them", engine.heldBack(rule("chat"), "a") === null && engine.heldBack(rule("chat"), "b") !== null);
}
assert("clock: weekdays", clockDue({ at: "08:05", days: [1] }, monday8) && !clockDue({ at: "08:05", days: [0, 6] }, monday8));
assert("clock: a wrong time never runs", !["", "25:00", "8", "08:5", "08:05:00"].some((at) => clockDue({ at }, monday8)) && !clockDue({}, monday8));

// ---- fishing
const rod = (used: number) => ({ name: "fishing_rod", maxDurability: 64, durabilityUsed: used });
assert("fishing: the worn rod first, the broken one never", pickRod([rod(0), rod(40), rod(63)])?.durabilityUsed === 40);
assert("fishing: no rod, or a banned one", pickRod([{ name: "stick" }]) === null && pickRod([rod(0)], ["fishing_rod"]) === null && rodUsesLeft(rod(63)) === 1);
assert("fishing: bite flag", isBiteMetadata([{ key: 8, value: 0 }, { key: 9, value: true }]) && !isBiteMetadata([{ key: 9, value: false }]) && !isBiteMetadata([{ key: 5, value: true }]) && !isBiteMetadata(null));
assert("fishing: open water count", openness(() => true) === 25 && openness((x) => x < 0) === 10);

/** Grass everywhere at y 63, a 7x7 pond at x 3..9, z -3..3. */
function pond(at: Vec3) {
  const block = (p: Vec3) => {
    const wet = p.x >= 3 && p.x <= 9 && p.z >= -3 && p.z <= 3;
    const name = p.y > 63 ? "air" : p.y === 63 ? (wet ? "water" : "grass_block") : "stone";
    return { name, boundingBox: name === "grass_block" || name === "stone" ? "block" : "empty" };
  };
  return {
    entity: { position: at },
    registry: { blocksByName: { water: { id: 1 } } },
    blockAt: (p: Vec3) => block(p.floored()),
    findBlocks: () => Array.from({ length: 49 }, (_, i) => new Vec3(3 + (i % 7), 63, -3 + Math.floor(i / 7)))
  } as unknown as Parameters<typeof findSpot>[0];
}
const near = findSpot(pond(new Vec3(1.5, 64, 0.5)), new Set());
assert("fishing: casts from where it stands", Boolean(near?.stand.equals(new Vec3(1, 64, 0))) && near!.water.x >= 3);
const far = findSpot(pond(new Vec3(-12.5, 64, 0.5)), new Set());
assert("fishing: walks to the shore, not into the water", Boolean(far) && far!.stand.y === 64 && !(far!.stand.x >= 3 && far!.stand.x <= 9 && Math.abs(far!.stand.z) <= 3));
const second = findSpot(pond(new Vec3(1.5, 64, 0.5)), new Set([`${near!.stand}|${near!.water}`]));
assert("fishing: a bad place is not tried again", Boolean(second) && `${second!.stand}|${second!.water}` !== `${near!.stand}|${near!.water}`);

// ---- animals, villagers, enchanting
const beast = (id: number, name: string, x: number) => ({ id, name, position: new Vec3(x, 64, 0) });
const herd = [beast(1, "cow", 2), beast(2, "sheep", 3), beast(3, "cow", 5), beast(4, "cow", 40), beast(5, "sheep", 30)];
assert("breed: the nearest two of one kind", nextPair(herd, new Set(), new Vec3(0, 64, 0))?.map((a) => a.id).join() === "1,3");
assert("breed: fed ones and lonely ones are left alone", nextPair(herd, new Set([1]), new Vec3(0, 64, 0)) === null);
const breedBot = { registry: { entitiesByName: { cow: { height: 1.4, metadataKeys: ["a", "baby"] }, pig: { height: 0.9 } } } };
assert(
  "breed: young ones",
  isBaby(breedBot as never, { name: "cow", height: 1.4, metadata: [0, true] } as never) &&
    !isBaby(breedBot as never, { name: "cow", height: 1.4, metadata: [0] } as never) &&
    isBaby(breedBot as never, { name: "pig", height: 0.45 } as never) &&
    !isBaby(breedBot as never, { name: "pig", height: 0.9 } as never)
);
const offer: Offer = { index: 2, give: [{ name: "emerald", count: 5 }, { name: "book", count: 1 }], get: { name: "enchanted_book", count: 1 }, left: 3 };
const ask = { get: "", give: "", offer: null, maxPrice: 0 };
assert("trade: by what comes and what goes", wanted(offer, { ...ask, get: "enchanted_book" }) && wanted(offer, { ...ask, give: "book" }) && !wanted(offer, { ...ask, get: "enchanted_book", give: "wheat" }) && !wanted(offer, ask));
assert("trade: too dear, sold out, other number", !wanted(offer, { ...ask, get: "enchanted_book", maxPrice: 4 }) && !wanted({ ...offer, left: 0 }, { ...ask, offer: 2 }) && !wanted(offer, { ...ask, offer: 1 }) && wanted(offer, { ...ask, offer: 2 }));
{
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const oldBot = (v: string) => ({ registry: require("prismarine-registry")(v) }) as never;
  const data = (at: number, value: unknown) => Object.assign([], { [at]: value });
  assert(
    "trade: jobs before 1.14 are numbers",
    professionOf({ metadata: data(13, 3) }, oldBot("1.12.2")) === "blacksmith" && professionOf({ metadata: data(16, 0) }, oldBot("1.8.8")) === "farmer" && professionOf({ metadata: data(12, 5) }, oldBot("1.9.4")) === "nitwit"
  );
  const young = (v: string, at: number, value: unknown) => isBaby(oldBot(v), { name: "cow", height: 1.4, metadata: data(at, value) } as never);
  assert("breed: babies on every version", young("1.8.8", 12, -100) && !young("1.8.8", 12, 0) && young("1.12.2", 12, true) && young("1.14.4", 14, true) && young("1.16.5", 15, true) && young("1.18.2", 16, true) && !young("1.18.2", 16, false));
}
assert("trade: no data means no job", professionOf({ metadata: [] }) === "none" && professionOf({ metadata: [null, { villagerProfession: 9 }] }) === "librarian");
const table = [{ level: 3 }, { level: 15 }, { level: 30 }];
assert("enchant: the best the bot can pay", chooseOffer(table, 40, 9, 0) === 2 && chooseOffer(table, 20, 9, 0) === 1 && chooseOffer(table, 40, 1, 0) === 0);
assert(
  "enchant: says what is missing",
  /experience/.test(String(chooseOffer(table, 20, 9, 30))) && /lapis/.test(String(chooseOffer(table, 40, 2, 30))) && /at most/.test(String(chooseOffer([{ level: 3 }, { level: -1 }, { level: 0 }], 40, 9, 30))) && /nothing/.test(String(chooseOffer([{ level: 0 }], 40, 9, 0)))
);
const reg = { enchantments: { 23: { name: "mending" }, 33: { name: "sharpness" } } };
assert(
  "enchantments in every shape",
  readEnchants(reg, { enchants: { enchantments: [{ id: 33, level: 3 }] } })[0]?.name === "sharpness" &&
    readEnchants(reg, { enchants: [], components: [{ type: "stored_enchantments", data: { enchantments: [{ id: 23, level: 1 }] } }] })[0]?.name === "mending" &&
    readEnchants(reg, { enchants: [{ name: "looting", lvl: 2 }] })[0]?.level === 2 &&
    readEnchants(reg, { get enchants() { throw new Error("x"); } }).length === 0
);

// ---- driving
const input = cleanInput({ keys: { forward: true, jump: 1, evil: true }, yaw: Infinity, pitch: 9 });
assert("drive: only known keys and sane angles", input.keys?.forward === true && input.keys.jump === false && !("evil" in input.keys) && input.yaw === undefined && input.pitch === Math.PI / 2);
assert("drive: doors open, iron doors and stone do not", isInteractive("oak_door") && isInteractive("chest") && !isInteractive("iron_door") && !isInteractive("stone"));

function fakeInst(id: string) {
  const controls: Record<string, boolean> = {};
  const newBot = () => ({
    entity: { yaw: 1, pitch: 0, position: new Vec3(0, 64, 0) },
    pathfinder: {},
    getControlState: (k: string) => controls[k] === true,
    setControlState: (k: string, v: boolean) => void (controls[k] = v),
    clearControlStates: () => Object.keys(controls).forEach((k) => (controls[k] = false)),
    look: async () => undefined
  });
  const tasks = new TaskQueue();
  const inst = { config: { id, combat: {}, inventory: {} }, status: "online", bot: newBot(), tasks };
  return { inst: inst as unknown as Parameters<typeof startDrive>[0], raw: inst, controls, newBot };
}
/** A job waits for the world to come in, the bot's defence does not. */
async function worldFirst() {
  const columns = new Set<string>();
  const bot = { entity: { position: { x: 8, y: 64, z: 8 } }, world: { getColumn: (x: number, z: number) => (columns.has(`${x},${z}`) ? {} : undefined) } } as unknown as Bot;
  const q = new TaskQueue();
  q.ready = (token) => worldAround(bot, token);
  const ran: string[] = [];
  const job = (label: string, priority: number) => q.enqueue({ type: "job", label, priority, params: {}, requeueOnPreempt: false }, () => async () => void ran.push(label));
  job("fight", PRIORITY.DEFENSE);
  await sleep(30);
  job("till", PRIORITY.USER);
  await sleep(150);
  assert("a job waits until the world round the bot is there, a fight does not", ran.join() === "fight", ran.join());
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) columns.add(`${x},${z}`);
  await sleep(150);
  assert("and starts as soon as it is", ran.join() === "fight,till", ran.join());
  columns.clear();
  const stopped = job("dig", PRIORITY.USER);
  await sleep(60);
  q.cancel(stopped.id);
  await sleep(150);
  assert("a job stopped while it waits never starts", ran.join() === "fight,till", ran.join());
}

async function main() {
  await worldFirst();
  {
    const { inst, raw, controls, newBot } = fakeInst("a");
    startDrive(inst, "page1");
    await sleep(60);
    driveInput(inst, "page1", { keys: { forward: true } });
    await sleep(60);
    assert("drive: the key reaches the bot", controls.forward === true);
    controls.forward = false; // other code let go of it
    await sleep(60);
    assert("drive: a held key comes back", controls.forward === true);
    let refused = false;
    try {
      startDrive(inst, "page2");
    } catch {
      refused = true;
    }
    assert("drive: one driver at a time", refused && !driveInput(inst, "page2", {}));
    await sleep(800);
    assert("drive: silence lets go of the keys", controls.forward === false);

    // self-defence pushes it aside, then it goes on
    inst.tasks.enqueue({ type: "defend", label: "d", priority: PRIORITY.DEFENSE, params: {} }, () => async () => void (await sleep(80)));
    await sleep(200);
    assert("drive: goes on after self-defence", inst.tasks.currentSummary?.type === "drive" && driveInput(inst, "page1", {}));

    // cleared while pushed aside: must be possible to drive again
    inst.tasks.enqueue({ type: "defend", label: "d", priority: PRIORITY.DEFENSE, params: {} }, () => async (tk) => {
      while (!tk.cancelled) await sleep(10);
    });
    await sleep(60);
    inst.tasks.cancelAll("stopped by user");
    await sleep(60);
    assert("drive: stop ends it", !driveInput(inst, "page1", {}));
    startDrive(inst, "page1");
    await sleep(60);
    assert("drive: works again after stop", inst.tasks.currentSummary?.type === "drive" && driveInput(inst, "page1", {}));

    raw.bot = newBot(); // reconnected
    await sleep(100);
    assert("drive: a new connection ends it", !driveInput(inst, "page1", {}));
    startDrive(inst, "page1");
    await sleep(60);
    assert("drive: works again after a reconnect", driveInput(inst, "page1", {}));
    dropDriver("page1");
    await sleep(100);
    assert("drive: closing the page ends it", inst.tasks.currentSummary === null);

    (raw.config.combat as { hunter?: { enabled: boolean } }).hunter = { enabled: true };
    let locked = false;
    try {
      startDrive(inst, "page1");
    } catch {
      locked = true;
    }
    assert("drive: Hunter mode keeps its lock", locked);
  }

  // ---- map
  assert("map: grass is looked through, water and snow are not", !isSeen("short_grass", "empty") && isSeen("water", "empty") && isSeen("snow", "empty") && isSeen("stone", "block") && !isSeen("cave_air", "empty"));
  {
    const names = ["air", "stone", "water"];
    const world = () =>
      Object.assign(new EventEmitter(), {
        top: 70,
        getColumn(x: number, z: number) {
          return x === 0 && z === 0 ? { minY: 0, worldHeight: 256, getBlockStateId: (p: { y: number }) => (p.y > this.top ? 0 : 1) } : null;
        }
      });
    const bot = {
      game: { dimension: "overworld" },
      entity: { position: new Vec3(8, 71, 8), yaw: 0 },
      entities: {},
      world: world(),
      registry: { blocksByStateId: names.map((name) => ({ name, boundingBox: name === "stone" ? "block" : "empty" })) }
    };
    const read = (q: object) => readMap(bot as never, q);
    const a = read({ radius: 16 });
    const height = Buffer.from(a.tiles[0]!.d, "base64").readInt16LE(3);
    assert("map: only loaded chunks, with their height", a.tiles.length === 1 && height === 70 && a.pending === 0);
    const again = read({ radius: 16, since: a.version, epoch: a.epoch });
    assert("map: nothing new is sent twice", again.tiles.length === 0 && again.epoch === a.epoch);
    bot.world.top = 71;
    bot.world.emit("blockUpdate", null, { position: { x: 3, z: 3 } });
    assert("map: a changed block is drawn again", read({ radius: 16, since: a.version, epoch: a.epoch }).tiles.length === 1);
    bot.world = world();
    const other = read({ radius: 16, since: 999, epoch: a.epoch });
    assert("map: a new world starts over, also in the same dimension", other.epoch !== a.epoch && other.tiles.length === 1);
    assert("map: another connection starts over", readMap({ ...bot } as never, { radius: 16, since: 999, epoch: other.epoch }).tiles.length === 1);
  }

  // ---- which tool for a block
  {
    const registry = require("prismarine-registry")("1.21.11");
    const Block = require("prismarine-block")(registry);
    const block = (name: string) => new Block(registry.blocksByName[name].id, 0, 0);
    const item = (name: string, efficiency = 0) => ({ name, type: registry.itemsByName[name].id as number, enchants: efficiency ? [{ name: "efficiency", lvl: efficiency }] : [] });
    const [iron, diamond, sword] = [item("iron_shovel"), item("diamond_shovel"), item("diamond_sword")];
    const free = { banned: [] as string[], bareHand: true };
    assert("tool: the fastest one", pickTool(block("dirt"), [sword, iron, diamond], free) === diamond);
    assert("tool: never a banned one", pickTool(block("dirt"), [sword, iron, diamond], { ...free, banned: ["diamond_shovel"] }) === iron);
    assert("tool: also not when it is in the hand", pickTool(block("dirt"), [iron, diamond], { ...free, banned: ["diamond_shovel"], held: diamond }) === iron);
    const quick = item("iron_shovel", 5);
    assert("tool: enchantments count", pickTool(block("dirt"), [diamond, quick], free) === quick);
    assert("tool: the bare hand when nothing is faster", pickTool(block("dirt"), [sword], free) === undefined);
    assert("tool: what is in the hand stays when it is as good", pickTool(block("dirt"), [sword], { ...free, held: sword }) === sword);
    const dirt = item("dirt");
    assert("tool: a decorated pot is not broken into bricks", pickTool(block("decorated_pot"), [iron, sword], { ...free, held: iron }) === undefined && pickTool(block("decorated_pot"), [iron, dirt], { ...free, held: iron, bareHand: false }) === dirt);
    assert("tool: none that brings the block in", pickTool(block("iron_ore"), [item("diamond_pickaxe"), iron], { ...free, banned: ["diamond_pickaxe"], mustHarvest: true }) === null);
  }

  // ---- digging out an area
  {
    const show = (b: ReturnType<typeof boxFrom>) => [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].join();
    const refused = (input: Record<string, unknown>, bot?: Parameters<typeof boxFrom>[1]) => {
      try {
        boxFrom(input, bot);
        return false;
      } catch {
        return true;
      }
    };
    const corners = { x1: 5, y1: 60, z1: -3, x2: "1", y2: 64, z2: 2 };
    assert("area: corners in any order", show(boxFrom(corners)) === "1,60,-3,5,64,2");
    assert("area: a missing corner is refused", refused({ ...corners, y2: "" }) && refused({}));
    assert("area: one too large is refused", refused({ ...corners, x2: 200 }) && refused({ x1: 0, y1: 0, z1: 0, x2: 99, y2: 9, z2: 99 }));
    const bot = { position: { x: 0.5, y: 64, z: 0.5 }, yaw: 0 };
    assert("area: a tunnel ahead starts in front of the bot", show(boxFrom({ length: 5 }, bot)) === "0,64,-5,0,65,-1");
    assert("area: it follows the look", show(boxFrom({ length: 2 }, { ...bot, yaw: Math.PI / 2 })) === "-2,64,0,-1,65,0" && show(boxFrom({ length: 2 }, { ...bot, yaw: -Math.PI / 2 })) === "1,64,0,2,65,0");
    assert("area: three wide and high, to the east", show(boxFrom({ length: 4, width: 3, height: 3, direction: "east" }, bot)) === "1,64,-1,4,66,1");
    assert("area: a tunnel needs the bot", refused({ length: 5 }));
    const long = boxFrom({ x1: 0, y1: 60, z1: 0, x2: 100, y2: 61, z2: 2 });
    const dark = unloadedPart(long, { x: 3.5, z: 1.5 }, (x) => x < 64);
    assert("area: its nearest part that is not loaded", dark?.x === 64 && dark.z === 1, JSON.stringify(dark));
    assert("area: none when all of it is", unloadedPart(long, { x: 3.5, z: 1.5 }, () => true) === null);
    assert("area: bands from the top, all layers once", bandsOf(boxFrom({ ...corners, y1: 57 })).join("|") === "62,64|59,61|57,58");
  }

  console.log(failures ? `features unit: ${failures} failed` : "features unit passed");
  process.exit(failures ? 1 : 0);
}

void main();
