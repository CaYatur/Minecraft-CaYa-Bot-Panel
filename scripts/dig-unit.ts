/**
 * What the server makes of a dig (server/src/core/digAnswer.ts). No Minecraft server: the dig is the one of
 * the library, the packets go through the same queue as in the bot, and the tests play the server.
 */
import { EventEmitter } from "events";
import { createRequire } from "module";
import { Vec3 } from "vec3";
import { digsOpen, digsSettled, dugBefore, installDigAnswer, ON_NUMBER } from "../server/src/core/digAnswer";
import { installProtocolCompat } from "../server/src/core/protocolCompat";
import { clickAndHear } from "../server/src/modules/build/click";

const req = createRequire(import.meta.url);
let failures = 0;
const assert = (name: string, cond: boolean, detail?: string) => {
  if (!cond) failures++;
  console.log(cond ? `  ok ${name}` : `  FAIL ${name}${detail ? " — " + detail : ""}`);
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Params = Record<string | symbol, unknown>;
const DIRT = 10;
const WATER = 86;
const AIR = 0;
/** a block of dirt takes that long here */
const DIG_MS = 100;
/** after the answer: the time of the dig, 150 ms, and some more for the timers */
const SETTLED_MS = DIG_MS + 150 + 90;

function world(version: string, registry: unknown = req("prismarine-registry")(version)) {
  const states = new Map<string, number>();
  const sent: Array<{ name: string; params: Params }> = [];
  const told: string[] = [];
  /** what the bot's world said about a cell */
  const seen: string[] = [];
  const client = Object.assign(new EventEmitter(), { state: "play", write: (name: string, params: Params) => void sent.push({ name, params }) });
  const blockAt = (p: Vec3) => {
    const stateId = states.get(`${p.floored()}`) ?? AIR;
    return { stateId, type: stateId === AIR ? 0 : 1, name: stateId === AIR ? "air" : "dirt", position: p.floored(), diggable: true, shapes: [], digTime: () => DIG_MS };
  };
  const update = (p: Vec3, state: number) => {
    const old = blockAt(p);
    states.set(`${p}`, state);
    seen.push(`${p.x}:${state}`);
    bot.emit("blockUpdate", old, blockAt(p));
    bot.emit(`blockUpdate:${p}`, old, blockAt(p));
  };
  const bot = Object.assign(new EventEmitter(), {
    _client: client,
    version,
    registry,
    game: { gameMode: "survival" },
    inventory: { slots: [] as unknown[] },
    heldItem: null,
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.62, onGround: true, effects: {} },
    entities: {},
    blockAt,
    look: async () => {},
    lookAt: async () => {},
    swingArm: () => {},
    getEquipmentDestSlot: () => 5,
    clearControlStates: () => {},
    _updateBlockState: update
  }) as unknown as EventEmitter & {
    _updateBlockState(p: Vec3, state: number): void;
    dig(block: unknown, look: unknown): Promise<void>;
    entity: { position: Vec3 };
    targetDigBlock: unknown;
  };
  installDigAnswer(bot as never, (text) => told.push(text));
  const handle = installProtocolCompat(bot as never);
  req("mineflayer/lib/plugins/digging")(bot);
  client.on("block_change", (p: { location: Vec3; type: number }) => update(p.location, p.type));
  bot.emit("login");
  const still = { control: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }, yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false };
  const tick = () => (bot as unknown as Record<symbol, { onTick(s: unknown): void }>)[Symbol.for("caya.protocolCompat")]?.onTick(still);
  const digsSent = () => sent.filter((q) => q.name === "block_dig" && (q.params.status === 0 || q.params.status === 2));
  return {
    bot,
    client,
    sent,
    told,
    seen,
    handle,
    tick,
    at: (x: number) => blockAt(new Vec3(x, 64, 0)).stateId,
    set: (x: number, state = DIRT) => void states.set(`${new Vec3(x, 64, 0)}`, state),
    dig: async (x: number) => {
      const done = bot.dig(blockAt(new Vec3(x, 64, 0)), "ignore");
      const timer = setInterval(tick, 20);
      await done;
      await sleep(25);
      clearInterval(timer);
    },
    /** the number of the last end of a dig */
    last: () => Number(digsSent().at(-1)?.params.sequence),
    answer: (sequenceId: number) => client.emit("acknowledge_player_digging", { sequenceId }),
    say: (x: number, type: number) => client.emit("block_change", { location: new Vec3(x, 64, 0), type })
  };
}

async function numbers() {
  console.log("numbers of what the bot does");
  {
    const { client, sent } = world("1.20.4");
    const at = new Vec3(1, 64, 0);
    let told = 0;
    const write = (name: string, params: Params) => (client as unknown as { write(n: string, p: Params): void }).write(name, params);
    write("block_place", { location: at, sequence: 0 });
    write("block_dig", { status: 0, location: at, face: 1 });
    write("block_dig", { status: 1, location: at, face: 1 });
    write("block_dig", { status: 0, location: at, face: 1 });
    write("block_dig", { status: 2, location: at, face: 1 });
    write("block_dig", { status: 4, location: new Vec3(0, 0, 0), face: 0 });
    write("use_item", { hand: 0, sequence: 1 });
    write("block_place", { location: at, sequence: 7, [ON_NUMBER]: (n: number) => (told = n) });
    write("arm_animation", { hand: 0 });
    const got = sent.map((q) => q.params.sequence);
    assert("clicks, items and digs share one counter, whatever number came along", got.join() === "1,2,0,3,4,0,5,6,", got.join());
    assert("a click is told its number", told === 6, String(told));
  }
  // one look a tick: the second click waits for the next one, and what is done meanwhile leaves before it
  {
    const { bot, client, sent, handle, tick } = world("1.21.11");
    const write = (client as unknown as { write(n: string, p: Params): void }).write;
    handle.stats.careful = true;
    tick();
    await sleep(1);
    sent.length = 0;
    const look = bot.entity as unknown as { yaw: number };
    write("block_place", { location: new Vec3(1, 64, 0), sequence: 0 });
    look.yaw = 1;
    write("block_place", { location: new Vec3(2, 64, 0), sequence: 0 });
    tick();
    write("use_item", { hand: 0, sequence: 1 });
    await sleep(1);
    tick();
    await sleep(1);
    const acts = sent.filter((q) => q.params.sequence !== undefined);
    const cells = acts.map((q) => (q.params.location as Vec3 | undefined)?.x ?? "item").join();
    assert("the numbers rise in the order in which the packets leave", cells === "1,item,2" && acts.map((q) => q.params.sequence).join() === "1,2,3", `${cells} ${acts.map((q) => q.params.sequence).join()}`);
  }
  {
    const w = world("1.21.11");
    const at = new Vec3(1, 64, 0);
    w.set(1, AIR);
    await w.dig(1).catch(() => {});
    const before = w.last();
    const click = { way: { ref: { position: at.offset(0, -1, 0) }, at: [0, -1, 0] }, point: new Vec3(1.5, 64, 0.5) };
    const said = clickAndHear(w.bot as never, click as never, at, null, { swing: false });
    await sleep(160);
    w.answer(before);
    const early = await Promise.race([said, sleep(30).then(() => "waits")]);
    w.answer(before + 1);
    assert("a click of the build waits for its own number, not for that of a dig", early === "waits" && (await said) === "refused", String(early));
  }
}

/** the way a count asks: was that one dug before, since the count began? */
const before = (w: { bot: unknown }, x: number, since = 0) => dugBefore(w.bot as never, new Vec3(x, 64, 0), since);

async function lost() {
  console.log("digs the server does not take");
  await Promise.all([
    (async () => {
      const w = world("1.21.11");
      for (const x of [1, 2, 3]) w.set(x);
      await w.dig(1);
      const first = w.at(1);
      w.answer(w.last());
      const open = digsOpen(w.bot as never);
      const waited = await digsSettled(w.bot as never, { cancelled: false });
      assert("the block goes back into the bot's world", first === AIR && w.at(1) === DIRT && w.told.length === 1, `${first} ${w.at(1)} ${w.told.join()}`);
      assert("until then the dig is open", open === 1 && waited && digsOpen(w.bot as never) === 0 && !(await digsSettled(w.bot as never, { cancelled: false })), `${open} ${digsOpen(w.bot as never)}`);
      await w.dig(2);
      w.answer(w.last());
      await sleep(SETTLED_MS);
      assert("two of them in a row do not make the connection a careful one", w.at(2) === DIRT && w.handle.stats.careful === false);
      const counted = [before(w, 1), before(w, 1), before(w, 3), before(w, 2, Date.now())];
      assert("such a block is counted once, and again by one that began to count later", counted.join() === "true,false,false,false", counted.join());
      await w.dig(3);
      w.answer(w.last() - 1);
      await sleep(SETTLED_MS);
      assert("the answer to the beginning of the dig says nothing yet", w.at(3) === AIR && digsOpen(w.bot as never) === 1);
    })(),
    (async () => {
      const w = world("1.21.11");
      for (const x of [1, 2, 3, 4, 5]) w.set(x);
      await w.dig(1);
      w.say(1, AIR);
      w.answer(w.last());
      await w.dig(2);
      w.answer(w.last());
      await sleep(DIG_MS);
      w.say(2, AIR); // it waited, and the server broke it by itself
      await sleep(SETTLED_MS);
      assert("a dig the server takes, at once or a little later, stays one", w.at(1) === AIR && w.at(2) === AIR && !w.told.length && !w.seen.includes(`1:${DIRT}`) && !w.seen.includes(`2:${DIRT}`), w.seen.join());
      await w.dig(3);
      w.answer(w.last());
      await sleep(SETTLED_MS);
      const back = w.at(3);
      w.say(3, AIR);
      assert("back too early and broken after all: it ends as air, and a bot that was turning to it does not count it again", back === DIRT && w.at(3) === AIR && before(w, 3), `${back} ${w.at(3)}`);
      w.told.length = 0;
      await w.dig(4);
      w.answer(w.last());
      await sleep(SETTLED_MS);
      const again = w.dig(4);
      await sleep(DIG_MS / 2);
      w.say(4, AIR);
      await again;
      assert("also when the bot is at it again by then", w.at(4) === AIR && before(w, 4));
      await w.dig(5);
      w.answer(w.last());
      w.say(5, WATER);
      await sleep(SETTLED_MS);
      assert("what the server says about the cell counts", w.at(5) === WATER && w.told.length === 1, `${w.at(5)} ${w.told.join()}`);
      w.set(5);
      await w.dig(5);
      w.say(5, DIRT);
      w.answer(w.last());
      await sleep(SETTLED_MS);
      assert("a block the server itself sends back is counted once too", w.at(5) === DIRT && w.told.length === 1 && before(w, 5));
      // some servers send the block when the dig begins, and that comes late
      await w.dig(5);
      w.say(5, DIRT);
      w.say(5, AIR);
      await sleep(1_050);
      assert("and what is dug there a second later is another block", w.at(5) === AIR && !before(w, 5));
      // the line stands still: the answer is late, and so is the news of the block
      w.set(5);
      w.told.length = 0;
      await w.dig(5);
      await sleep(400);
      w.answer(w.last());
      await sleep(DIG_MS + 150 + 100);
      const waits = w.at(5);
      await sleep(250);
      assert("after a late answer the bot waits longer", waits === AIR && w.at(5) === DIRT, `${waits} ${w.at(5)}`);
    })(),
    // a new life, another chunk, the end of the connection
    ...(["respawn", "login", "chunk", "end"] as const).map(async (what) => {
      const w = world("1.21.11");
      w.set(1);
      await w.dig(1);
      w.answer(w.last());
      if (what === "respawn" || what === "login") w.client.emit(what, {});
      else if (what === "chunk") w.bot.emit("chunkColumnLoad", new Vec3(0, 0, 0));
      else w.bot.emit("end");
      await sleep(SETTLED_MS);
      assert(`nothing is put back after: ${what}`, w.at(1) === AIR && !w.told.length);
    }),
    (async () => {
      const w = world("1.21.11");
      for (let x = 1; x <= 8; x++) w.set(x);
      for (let x = 1; x <= 8; x++) {
        await w.dig(x);
        w.answer(w.last());
      }
      await sleep(SETTLED_MS);
      const stands = [1, 2, 3, 4, 5, 6, 7, 8].map((x) => (w.at(x) === DIRT ? 1 : 0)).join("");
      assert("where the server takes nothing the bot stops believing it could", stands === "11111100", stands);
      await w.dig(1);
      w.say(1, AIR);
      const one: number[] = [];
      w.set(9);
      for (let i = 0; i < 3; i++) {
        await w.dig(9);
        w.answer(w.last());
        await sleep(SETTLED_MS);
        one.push(w.at(9));
        w.set(9);
      }
      assert("nor does it dig at one block forever", one.join() === `${DIRT},${DIRT},${AIR}`, one.join());
    })()
  ]);
  // the bot stands still itself (and everything beside it): what has come in meanwhile is heard first
  const w = world("1.20.4");
  w.set(1);
  await w.dig(1);
  w.answer(w.last());
  setTimeout(() => w.say(1, AIR), DIG_MS + 230);
  setTimeout(() => {
    for (const until = Date.now() + 300; Date.now() < until; );
  }, DIG_MS + 60);
  await sleep(SETTLED_MS + 400);
  assert("a bot that was held up listens before it puts a block back", w.at(1) === AIR && !w.told.length, w.seen.join());
}

async function older() {
  console.log("older versions");
  await Promise.all([
    (async () => {
      const w = world("1.16.5");
      for (const x of [1, 2, 3, 4]) w.set(x);
      const answer = (x: number, block: number, status = 2, successful = true) => w.client.emit("acknowledge_player_digging", { location: new Vec3(x, 64, 0), block, status, successful });
      await w.dig(1);
      assert("no numbers before 1.19", w.sent.every((q) => !("sequence" in q.params)));
      answer(1, DIRT, 0);
      await w.dig(4);
      answer(4, DIRT);
      await sleep(SETTLED_MS);
      assert("1.14.4 to 1.18.2: the answer to the end of a dig names the block that still stands", w.at(1) === AIR && w.at(4) === DIRT, `${w.at(1)} ${w.at(4)}`);
      answer(1, AIR);
      await w.dig(2);
      answer(2, AIR);
      await sleep(SETTLED_MS);
      assert("and air when it is gone", w.at(2) === AIR && digsOpen(w.bot as never) === 0);
      await w.dig(3);
      answer(3, DIRT, 2, false);
      await sleep(40);
      assert("a refused one is back at once", w.at(3) === DIRT);
    })(),
    (async () => {
      const w = world("1.12.2");
      for (const x of [1, 2, 3]) w.set(x);
      const begun = Date.now();
      await w.dig(1);
      await sleep(SETTLED_MS);
      assert("before 1.14.4 nothing is numbered and nothing put back", w.at(1) === AIR && !w.client.listenerCount("acknowledge_player_digging") && w.sent.every((q) => !("sequence" in q.params)));
      const settled = digsSettled(w.bot as never, { cancelled: false });
      let done = false;
      void settled.then(() => (done = true));
      await sleep(120);
      const waits = !done;
      w.say(1, AIR);
      await settled;
      assert("but the bot waits for a word about its last digs", waits && digsOpen(w.bot as never) === 0);
      await w.dig(2);
      w.say(2, DIRT);
      const again = [digsOpen(w.bot as never), w.at(2), dugBefore(w.bot as never, new Vec3(2, 64, 0), begun)];
      assert("and a block that is sent again is counted once", again.join() === `0,${DIRT},true`, again.join());
      await w.dig(3);
      w.say(3, DIRT);
      w.say(3, AIR);
      assert("also when the server breaks it a moment later", dugBefore(w.bot as never, new Vec3(3, 64, 0), begun) && digsOpen(w.bot as never) === 0);
      assert("where nothing is open nobody waits", (await digsSettled(w.bot as never, { cancelled: false })) === false);
    })(),
    (async () => {
      const w = world("1.21.11", { version: { ">=": () => true } });
      w.set(1);
      await w.dig(1);
      w.answer(9);
      await sleep(SETTLED_MS);
      assert("where the packets of a version are not known all stays as it was", w.at(1) === AIR && w.sent.every((q) => !("sequence" in q.params)) && !digsOpen(w.bot as never));
    })()
  ]);
}

async function main() {
  console.log("— digs and their answers —");
  await numbers();
  await lost();
  await older();
  console.log(failures ? `\ndigs FAILED (${failures})` : "\ndigs passed");
  process.exit(failures ? 1 : 0);
}

void main();
