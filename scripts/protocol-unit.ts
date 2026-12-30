/**
 * Movement packet compatibility (server/src/core/protocolCompat.ts). No Minecraft server.
 * The live check against Paper + ViaVersion + GrimAC is described in test-server/README.md.
 */
import { EventEmitter } from "events";
import { Vec3 } from "vec3";
import { compatInfoFor, installProtocolCompat, looksAt, normalizeEntityTeleport } from "../server/src/core/protocolCompat";
import { BotInstance } from "../server/src/core/BotInstance";
import { TickPacer } from "../server/src/core/tickPacer";
import { compareVersions, mineflayerSpeaks, normalizeViaProxyMode, parseJavaMajor, pickReleaseJar } from "../server/src/modules/versions/viaProxy";

let failures = 0;
const ok = (name: string) => console.log(`  ok ${name}`);
const fail = (name: string, detail?: string) => {
  failures++;
  console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`);
};
const assert = (name: string, cond: boolean, detail?: string) => (cond ? ok(name) : fail(name, detail));

type Sent = { name: string; params: Record<string, unknown> };
const HOOK = Symbol.for("caya.protocolCompat");

function fakeBot(version: string, beforeLogin?: (bot: Record<string, unknown>, client: EventEmitter) => void) {
  const sent: Sent[] = [];
  const client = new EventEmitter() as EventEmitter & { write: (n: string, p: Record<string, unknown>) => void; state: string };
  client.state = "play";
  client.write = (name, params) => {
    sent.push({ name, params });
  };
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown> & Record<symbol, unknown>;
  bot._client = client;
  bot.version = version;
  bot.entity = { position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, isCollidedHorizontally: false };
  bot.clearControlStates = () => {};
  const handle = installProtocolCompat(bot as never);
  beforeLogin?.(bot, client); // mineflayer adds its handlers in between
  bot.emit("login");
  const tick = (state: Record<string, unknown>) => (bot[HOOK] as { onTick(s: unknown): void }).onTick(state);
  return { bot, client, sent, handle, tick };
}

/** What mineflayer 4.39.0 makes of the angles (lib/conversions.js). */
const yawFromByte = (b: number) => (((Math.PI - (b * 360) / 256 / (180 / Math.PI)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

async function clickChecks() {
  console.log("window clicks up to 1.16.5");
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const click = (b: ReturnType<typeof fakeBot>, action: number) => (b.client as unknown as { write(n: string, p: object): void }).write("window_click", { windowId: 0, slot: 37, action });
  const seen = (b: ReturnType<typeof fakeBot>) => {
    const got: number[] = [];
    b.client.on("transaction", (p: { action: number }) => got.push(p.action));
    return got;
  };
  const silent = fakeBot("1.16.5");
  const a = seen(silent);
  click(silent, 1);
  await wait(300);
  assert("a server gets time to confirm a click", a.length === 0);
  await wait(1400);
  assert("a server that never confirms is not waited for", a.join() === "1", a.join());
  click(silent, 2);
  await wait(250);
  assert("the next clicks go on at once", a.join() === "1,2", a.join());
  silent.client.emit("transaction", { windowId: 0, action: 2, accepted: true });
  click(silent, 3);
  await wait(300);
  assert("one real answer, however late, and the bot waits again", a.join() === "1,2,2", a.join());
  const normal = fakeBot("1.12.2");
  const b = seen(normal);
  click(normal, 1);
  normal.client.emit("transaction", { windowId: 0, action: 1, accepted: false });
  click(normal, 2);
  await wait(1700);
  assert("a server that answers decides itself", b.join() === "1", b.join());
}

function entityTeleportChecks() {
  console.log("entity_teleport on 1.21.2+");
  const none = { x: false, y: false, z: false, yaw: false, pitch: false, dx: false, dy: false, dz: false, yawDelta: false };
  const cow = () => ({ position: new Vec3(100, 64, 200), velocity: new Vec3(0.1, 0, 0), yaw: Math.PI, pitch: 0 });
  const base = { entityId: 7, x: 5, y: 1, z: -3, dx: 0, dy: 0.4, dz: 0, yaw: 90, pitch: 0, onGround: true };

  const abs: Record<string, unknown> = { ...base, flags: { ...none } };
  let e = cow();
  normalizeEntityTeleport(abs, e);
  assert("absolute teleport keeps its position", abs.x === 5 && abs.y === 1 && abs.z === -3);
  assert("90 degrees is read as 90 degrees", Math.abs(yawFromByte(abs.yaw as number) - Math.PI / 2) < 1e-9, String(abs.yaw));
  assert("teleport velocity is applied", e.velocity.x === 0 && e.velocity.y === 0.4);

  const rel: Record<string, unknown> = { ...base, flags: { ...none, x: true, y: true, z: true, yaw: true, dx: true } };
  e = cow();
  normalizeEntityTeleport(rel, e);
  assert("relative teleport is added to the position", rel.x === 105 && rel.y === 65 && rel.z === 197, `${rel.x},${rel.y},${rel.z}`);
  assert("relative velocity is added", e.velocity.x === 0.1 && e.velocity.y === 0.4);

  const old: Record<string, unknown> = { entityId: 7, x: 5, y: 1, z: -3, yaw: 64, pitch: 0, onGround: true };
  normalizeEntityTeleport(old, cow());
  assert("pre-1.21.2 layout is untouched", old.yaw === 64 && old.x === 5);
}
entityTeleportChecks();

const control = (patch: Record<string, boolean> = {}) => ({
  forward: false,
  back: false,
  left: false,
  right: false,
  jump: false,
  sprint: false,
  sneak: false,
  ...patch
});
const flush = () => new Promise<void>((r) => setImmediate(r));

/** The library's own loop around its steps, on a clock of ours. Answers the steps made in each call. */
function pacerChecks() {
  const run = (calls: number[], work = 0) => {
    let now = 0;
    let last = 0;
    let debt = 0;
    const limit = new TickPacer(() => now) as unknown as number;
    return calls.map((at) => {
      now = Math.max(now, at);
      debt += now - last;
      last = now;
      let steps = 0;
      while (debt >= 50) {
        now += work;
        debt -= 50;
        steps++;
        if (steps >= limit) break;
      }
      return steps;
    });
  };
  const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);
  const every = (ms: number, from: number, to: number) => Array.from({ length: Math.floor((to - from) / ms) }, (_, i) => from + (i + 1) * ms);
  const calm = sum(run(every(62, 0, 10_000)));
  assert("a slow timer still gives twenty steps a second", calm >= 198 && calm <= 200, `${calm} in 10 s`);
  const after = run([...every(50, 0, 1_000), ...every(50, 4_000, 6_000)]);
  assert("a pause of three seconds is made up for by three steps at most", after[20] === 3 && sum(after.slice(21)) <= 40, after.slice(18, 30).join(" "));
  const busy = sum(run(every(50, 0, 10_000), 40));
  assert("steps that take long themselves do not add up either", busy <= 201, `${busy} in 10 s`);
}

async function main() {
  pacerChecks();
  console.log("— protocol compat unit —\n");

  const v26 = compatInfoFor("26.1");
  assert("26.1 sends tick_end and the full input packet", v26.tickEnd && v26.fullInput);
  assert(
    "26.1 entity_action uses the renumbered names",
    Boolean(v26.entityActionNames?.has("start_sprinting")) && !v26.entityActionNames?.has("start_sneaking")
  );
  assert(
    "26.1 movement speed attribute is re-keyed from the shifted name",
    v26.attributeFix?.get("generic.scale") === "minecraft:movement_speed",
    String(v26.attributeFix?.get("generic.scale"))
  );
  const v1214 = compatInfoFor("1.21.4");
  assert("1.21.4 keeps the old entity_action numbers", v1214.tickEnd && v1214.entityActionNames === null);
  const v1204 = compatInfoFor("1.20.4");
  assert("1.20.4 needs no tick_end, input or attribute fix", !v1204.tickEnd && !v1204.fullInput && v1204.attributeFix === null);

  // the door watch lets go of the jump key, the step jumps all the same: both ends must agree
  {
    const { sent, tick } = fakeBot("26.1");
    const step = async (jumpPressed: boolean) => {
      sent.length = 0;
      tick({ control: control({ forward: true }), jumpPressed, yaw: 0, pitch: 0, onGround: !jumpPressed, isCollidedHorizontally: false } as Parameters<typeof tick>[0]);
      await flush();
      return (sent.find((s) => s.name === "player_input")?.params.inputs as Record<string, boolean> | undefined)?.jump;
    };
    assert("a jump key let go before the step still counts for the jump it made", (await step(true)) === true);
    assert("and is up again in the next step", (await step(false)) === false);
  }

  // packet order inside one tick: input → sprint → movement → tick_end
  {
    const { client, sent, tick } = fakeBot("26.1");
    tick({ control: control({ forward: true, sprint: true }), yaw: Math.PI / 2, pitch: 0, onGround: true, isCollidedHorizontally: false });
    client.write("position", { x: 0, y: 64, z: 1, onGround: true, flags: { onGround: true } });
    await flush();
    const names = sent.map((s) => s.name).join(",");
    assert("tick order is player_input, sprint, position_look, tick_end", names === "player_input,entity_action,position_look,tick_end", names);
    const input = sent[0]?.params.inputs as Record<string, boolean>;
    assert("player_input carries forward and sprint", input?.forward === true && input?.sprint === true && input?.jump === false);
    assert("the movement packet carries the simulated yaw", sent[2]?.params.yaw === Math.fround(90), String(sent[2]?.params.yaw));

    sent.length = 0;
    tick({ control: control({ forward: true, sprint: true }), yaw: Math.PI / 2, pitch: 0, onGround: true, isCollidedHorizontally: false });
    client.write("position_look", { x: 0, y: 64, z: 2, yaw: 77, pitch: 0, onGround: true, flags: { onGround: true } });
    await flush();
    const names2 = sent.map((s) => s.name).join(",");
    assert("unchanged keys and yaw: no input packet, plain position", names2 === "position,tick_end", names2);

    sent.length = 0;
    tick({ control: control(), yaw: Math.PI / 2 + 2 * Math.PI, pitch: 0, onGround: true, isCollidedHorizontally: false });
    await flush();
    const look = sent.find((s) => s.name === "look");
    assert("a full extra turn is not sent as a 360° jump", !look, JSON.stringify(sent.map((s) => s.name)));
  }

  // entity_action: renumbered ids, sprint deferred to the next tick
  {
    const { client, sent, tick } = fakeBot("26.1");
    client.write("entity_action", { entityId: 1, actionId: 3, jumpBoost: 0 });
    assert("sprinting waits for the tick", sent.length === 0);
    const run = (sprint: boolean) => tick({ control: control({ forward: true, sprint }), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false });
    const sprints = () => sent.filter((s) => s.name === "entity_action").map((s) => s.params.actionId).join();
    run(true);
    assert("start sprinting (legacy 3) goes out by name", sprints() === "start_sprinting", JSON.stringify(sent));
    await flush();
    sent.length = 0;
    // the route finder lets go of the key and presses it again, all within one tick
    for (const a of [4, 3, 4, 3]) client.write("entity_action", { entityId: 1, actionId: a, jumpBoost: 0 });
    run(true);
    await flush();
    assert("a key let go and pressed again within a tick is not sent", sprints() === "", sprints());
    client.write("use_entity", { target: 5, mouse: 1 });
    for (const a of [4, 3]) client.write("entity_action", { entityId: 1, actionId: a, jumpBoost: 0 });
    run(true);
    await flush();
    run(true);
    await flush();
    assert("after a hit it starts the sprint anew, once", sprints() === "start_sprinting", sprints());
    client.emit("respawn", {});
    sent.length = 0;
    run(true);
    await flush();
    assert("a new body starts to sprint again", sprints() === "start_sprinting", sprints());
    sent.length = 0;
    client.write("entity_action", { entityId: 1, actionId: 0, jumpBoost: 0 });
    client.write("player_input", { inputs: { shift: true } });
    assert("legacy sneak action and partial player_input are dropped", sent.length === 0, JSON.stringify(sent));

    run(true);
    client.write("entity_action", { entityId: 1, actionId: 4, jumpBoost: 0 });
    await flush();
    assert("a mid-tick sprint stop waits for the next tick", !sent.some((s) => s.name === "entity_action"));
    sent.length = 0;
    run(false);
    assert(
      "the sprint stop goes out with the next tick, after the keys",
      sent[0]?.name === "player_input" && sent[1]?.params.actionId === "stop_sprinting",
      JSON.stringify(sent.map((s) => s.name))
    );
  }

  // older version keeps numbers and sends no tick_end
  {
    const { client, sent, tick } = fakeBot("1.20.4");
    tick({ control: control({ forward: true }), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false });
    client.write("entity_action", { entityId: 1, actionId: 3, jumpBoost: 0 });
    client.write("entity_action", { entityId: 1, actionId: 0, jumpBoost: 0 });
    await flush();
    assert("1.20.4: no tick_end or player_input", !sent.some((s) => s.name === "tick_end" || s.name === "player_input"));
    assert("1.20.4: sneaking goes out as it is", sent.filter((s) => s.name === "entity_action").map((s) => s.params.actionId).join() === "0");
    sent.length = 0;
    tick({ control: control({ forward: true, sprint: true }), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false });
    await flush();
    assert("1.20.4: sprinting goes out with the tick", sent.filter((s) => s.name === "entity_action").length === 1);
    sent.length = 0;
    tick({ control: control({ forward: true, sprint: true }), yaw: Math.PI / 2, pitch: 0, onGround: true, isCollidedHorizontally: false });
    client.write("position_look", { x: 0, y: 64, z: 1, yaw: 12, pitch: 0, onGround: true });
    await flush();
    assert(
      "1.20.4: movement packets keep mineflayer's yaw",
      sent.length === 1 && sent[0]?.name === "position_look" && sent[0]?.params.yaw === 12,
      JSON.stringify(sent)
    );
  }

  // speeds: blocks per tick from 1.21.9 on, 1/8000 of that before
  for (const [version, factor] of [["1.21.11", 8000], ["1.21.8", 1], ["1.20.4", 1]] as const) {
    const { client } = fakeBot(version);
    const pkt = { entityId: 1, velocity: { x: 0.5, y: -0.25, z: 0 } };
    client.emit("entity_velocity", pkt);
    assert(`${version}: speed reaches mineflayer in the unit it divides by`, pkt.velocity.x === 0.5 * factor && pkt.velocity.y === -0.25 * factor, JSON.stringify(pkt));
  }

  {
    let width = 0;
    fakeBot("1.20.4", (b) => {
      const ph = { playerHalfWidth: 0.3, simulatePlayer: () => {} };
      b.physics = ph;
      (b as unknown as EventEmitter).on("login", () => (width = ph.playerHalfWidth));
    });
    assert("the body is as wide as the game's", width > 0.3 && width < 0.3000001, String(width));
  }

  // the route finder's stop: middle of the block, no speed
  {
    const { bot, client, sent, handle, tick } = fakeBot("1.21.11");
    const ent = bot.entity as { position: Vec3; velocity: Vec3 };
    const stop = () => {
      ent.position = new Vec3(0.1, 64, 0.5);
      ent.velocity = new Vec3(0.15, -0.08, 0);
      (bot.clearControlStates as () => void)();
      ent.velocity.x = 0;
      ent.velocity.z = 0;
      ent.position.x = 0.5;
    };
    stop();
    await flush();
    assert("the stop is left alone where nobody checks the movement", ent.position.x === 0.5 && ent.velocity.x === 0);

    const flags = { x: false, y: false, z: false, yaw: false, pitch: false, dx: false, dy: false, dz: false, yawDelta: false };
    const pull = (x: number) => client.emit("position", { teleportId: 1, x, y: 64, z: 0.5, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags });
    const now = Date.now;
    try {
      pull(0.1);
      pull(0.1);
      assert("teleports right after joining do not count as pull-backs", !handle.stats.careful);
      Date.now = () => now() + 10_000;
      pull(300);
      pull(300);
      assert("neither do long teleports", !handle.stats.careful);
      pull(0.1);
      assert("nor a single pull-back", !handle.stats.careful);
      pull(0.1);
      assert("two do", handle.stats.careful);
    } finally {
      Date.now = now;
    }

    stop();
    await flush();
    assert("then the bot keeps its place and speed", ent.position.x === 0.1 && ent.velocity.x === 0.15 && ent.velocity.y === -0.08, `${ent.position} ${ent.velocity}`);

    stop();
    (bot.clearControlStates as () => void)(); // a listener that stops the bot once more
    await flush();
    assert("also when it is stopped twice", ent.position.x === 0.1 && ent.velocity.x === 0.15, `${ent.position} ${ent.velocity}`);

    sent.length = 0;
    tick({ control: control(), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false });
    stop(); // inside the tick, before mineflayer sends the position
    client.write("position", { x: ent.position.x, y: 64, z: ent.position.z, onGround: true, flags: { onGround: true } });
    assert("also when it stops within a tick", sent.find((q) => /position/.test(q.name))?.params.x === 0.1, JSON.stringify(sent));
    await flush();
  }

  // clicks where the movement is checked: start of the tick, before the step, with their look
  {
    const { bot, client, sent, handle, tick } = fakeBot("1.21.11");
    const ent = bot.entity as { yaw: number; pitch: number; position: Vec3 };
    const still = { control: control(), pitch: 0, onGround: true, isCollidedHorizontally: false };
    client.write("held_item_slot", { slotId: 1 });
    assert("on other servers a click goes out at once", sent.length === 1);
    handle.stats.careful = true;
    tick({ ...still, yaw: 0 });
    await flush();
    sent.length = 0;
    client.write("held_item_slot", { slotId: 2 });
    ent.yaw = Math.PI / 2;
    client.write("block_place", { location: { x: 1, y: 64, z: 0 } });
    client.write("use_item", { hand: 0, rotation: { x: 1, y: 1 } });
    ent.yaw = Math.PI;
    client.write("block_place", { location: { x: 2, y: 64, z: 0 } });
    assert("else it waits for the tick", sent.length === 0);
    tick({ ...still, yaw: Math.PI });
    await flush();
    const names = sent.map((q) => q.name).join();
    assert("then it comes before the step, one look per tick", names === "held_item_slot,block_place,use_item,look,tick_end", names);
    const look = sent.find((q) => q.name === "look")?.params;
    assert("the step carries the look of the click", look?.yaw === Math.fround(90) && (sent[2]?.params.rotation as { x: number }).x === look?.yaw, JSON.stringify(sent));
    sent.length = 0;
    tick({ ...still, yaw: Math.PI });
    await flush();
    assert("the next look gets the next tick", sent.map((q) => q.name).join() === "block_place,look,tick_end" && sent[1]?.params.yaw === 0, JSON.stringify(sent));
    sent.length = 0;
    client.write("arm_animation", { hand: 0 });
    await new Promise((r) => setTimeout(r, 220));
    assert("without ticks (dead, no chunk) it still goes out", sent.map((q) => q.name).join() === "arm_animation");
    sent.length = 0;
    ent.position = new Vec3(0.5, 64, 0.5);
    client.write("block_dig", { status: 0, location: { x: 0, y: 65, z: 2 }, face: 1 });
    client.write("block_dig", { status: 2, location: { x: 0, y: 65, z: 2 }, face: 1 });
    tick({ ...still, yaw: 0 });
    await flush();
    const digs = sent.filter((q) => q.name === "block_dig");
    assert("a block that breaks at once takes one packet, on a side in view", digs.length === 1 && digs[0]?.params.face === 2, JSON.stringify(digs));
  }

  // a bridge: the library turns the head and clicks in the same moment
  {
    const { bot, client, sent, tick } = fakeBot("1.21.11");
    const ent = bot.entity as { yaw: number; pitch: number; velocity: Vec3 };
    const still = { control: control(), pitch: 0, onGround: true, isCollidedHorizontally: false };
    const b = bot as unknown as { activateBlock(): Promise<void>; placeBlock(yaw: number): Promise<void>; emit(name: string): void };
    b.activateBlock = async () => {};
    b.placeBlock = async (yaw) => {
      ent.yaw = yaw;
      client.write("block_place", { location: { x: 1, y: 63, z: 0 }, sequence: 0 });
      client.write("arm_animation", { hand: 0 });
    };
    b.emit("inject_allowed");
    tick({ ...still, yaw: 0 });
    await flush();
    sent.length = 0;
    await b.placeBlock(Math.PI / 2);
    assert("a block is not placed before the server knows the look", sent.length === 0, JSON.stringify(sent));
    tick({ ...still, yaw: Math.PI / 2 });
    await flush();
    const names = sent.map((q) => q.name).join();
    assert("it goes out with the step that carries the look", names === "block_place,arm_animation,look,tick_end" && sent[2]?.params.yaw === Math.fround(90), names);
    sent.length = 0;
    await b.placeBlock(Math.PI / 2);
    assert("with the look known already it is not held up", sent.map((q) => q.name).join() === "block_place,arm_animation", JSON.stringify(sent));
    sent.length = 0;
    ent.velocity.y = -0.9;
    await b.placeBlock(0);
    assert("nor in a deep fall, where every moment counts", sent[0]?.name === "block_place", JSON.stringify(sent));
  }
  // two steps in one go: a bucket is emptied from within the step, the server knows the look of that step
  {
    const { bot, client, sent, tick } = fakeBot("1.21.11");
    (bot.entity as { yaw: number }).yaw = 7;
    tick({ control: control(), yaw: 0, pitch: -1, onGround: false, isCollidedHorizontally: false });
    client.write("use_item", { hand: 0, rotation: { x: 999, y: 1 } });
    await flush();
    const turn = sent.find((q) => q.name === "use_item")?.params.rotation as { x: number; y: number };
    assert("an item used within a step has the look of that step", Math.abs(turn?.x) <= 180.01 && turn.y > 50, JSON.stringify(sent));
  }
  // on the edge of a bridge the bot slides on while it turns its head
  {
    const { bot, tick } = fakeBot("1.21.11");
    const ent = bot.entity as { yaw: number; pitch: number; position: Vec3; velocity: Vec3 };
    ent.position = new Vec3(1.1, 64, 0.5);
    const how: object[] = [];
    const b = bot as unknown as { activateBlock(): Promise<void>; placeBlock(block: object, face: Vec3): Promise<void>; look: unknown; _placeBlockWithOptions: unknown; emit(name: string): void };
    b.activateBlock = async () => {};
    b.placeBlock = async () => {};
    b.look = async (yaw: number, pitch: number, atOnce: boolean) => {
      [ent.yaw, ent.pitch] = [yaw, pitch];
      if (!atOnce) ent.position.x += 0.12;
    };
    b._placeBlockWithOptions = async (_b: object, _f: Vec3, options: object) => void how.push(options);
    b.emit("inject_allowed");
    tick({ control: control(), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false });
    await flush();
    await b.placeBlock({ position: new Vec3(0, 63, 0) }, new Vec3(1, 0, 0));
    const seenAt = 64 + 1.62 + (ent.position.x - 1) * (Math.tan(ent.pitch));
    assert("it looks at the side of the block from where it is by then", seenAt > 63.1 && seenAt < 64 && Math.abs(ent.yaw - Math.PI / 2) < 1e-6, `${seenAt} ${ent.yaw}`);
    assert("and the library does not turn the head again", (how[0] as { forceLook?: string })?.forceLook === "ignore");
  }

  // a chest, door or furnace is used at the start of a step, a block that is placed goes out at once
  {
    const { bot, client, sent, tick } = fakeBot("1.21.11");
    const still = { control: control(), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false };
    const b = bot as unknown as { activateBlock(at: unknown): Promise<void>; emit(name: string): void };
    b.activateBlock = async (at) => {
      await Promise.resolve(); // the look
      client.write("block_place", { location: at, sequence: 0 });
      client.write("arm_animation", { hand: 0 });
    };
    b.emit("inject_allowed");
    tick(still);
    await flush();
    sent.length = 0;
    client.write("block_place", { location: { x: 1, y: 64, z: 0 }, sequence: 1 });
    assert("a block of a build is placed at once", sent.length === 1);
    sent.length = 0;
    await b.activateBlock({ x: 2, y: 64, z: 0 });
    assert("the use of a block waits for the step", sent.length === 0, JSON.stringify(sent));
    tick(still);
    await flush();
    assert("and comes before it, with the swing", sent.map((q) => q.name).join() === "block_place,arm_animation,look,tick_end" || sent.map((q) => q.name).join() === "block_place,arm_animation,tick_end", JSON.stringify(sent));
    client.write("block_place", { location: { x: 1, y: 64, z: 0 }, sequence: 2 });
    assert("then blocks are placed at once again", sent.at(-1)?.name === "block_place");
  }

  // digging from below: the side in view, and a server that puts the block back
  {
    const { bot, client, sent, handle, tick } = fakeBot("1.21.11");
    tick({ control: control(), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false });
    await flush();
    (bot.entity as { position: Vec3 }).position = new Vec3(0.5, 64, 0.5);
    (bot as unknown as { blockAt: unknown }).blockAt = () => ({ stateId: 7 });
    const location = { x: 0, y: 67, z: 0 };
    const dig = (back: number) => {
      sent.length = 0;
      client.write("block_dig", { status: 0, location, face: 1 });
      client.write("block_dig", { status: 2, location, face: 1 });
      (client as unknown as { emit(name: string, p: unknown): void }).emit("block_change", { location, type: back });
    };
    dig(0);
    assert("digging waits for the start of a step on every server", sent.length === 0);
    tick({ control: control(), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false });
    await flush();
    const digs = sent.filter((q) => q.name === "block_dig");
    assert("a block over the head is dug from below", digs.length === 2 && digs.every((q) => q.params.face === 0), JSON.stringify(sent));
    dig(0);
    dig(7);
    assert("one block that comes back says nothing", !handle.stats.careful);
    dig(7);
    assert("two make the bot careful", handle.stats.careful);
  }

  // the server knows the new look before the dig begins, else it refuses the block
  {
    const at = { x: 0.5, y: 65.62, z: 0.5 };
    assert("a look meets a block or passes it", looksAt(at, 0, 0, { x: 0, y: 65, z: -3 }) && !looksAt(at, 0, 0, { x: 0, y: 65, z: -6 }) && !looksAt(at, 0, 0, { x: 1, y: 65, z: -3 }) && looksAt(at, -Math.PI / 2, -0.35, { x: 3, y: 64, z: 0 }));
    const order: string[] = [];
    const state = () => ({ control: control(), yaw: b.bot.entity.yaw, pitch: 0, onGround: true, isCollidedHorizontally: false });
    const b = fakeBot("1.21.11", (bot) => {
      bot.lookAt = async () => void ((bot.entity as { yaw: number }).yaw = -Math.PI / 2);
      bot.dig = async () => void order.push("dig");
    }) as unknown as { bot: { entity: { yaw: number }; dig(block: object): Promise<void> }; sent: Sent[]; tick(state: object): void };
    b.tick(state());
    await flush();
    b.sent.length = 0;
    const block = { position: new Vec3(2, 65, 0) };
    const first = b.bot.dig(block);
    await flush();
    assert("a bot that looks elsewhere does not dig yet", !order.length);
    b.tick(state());
    await first;
    assert("it digs once the look has gone out", b.sent.map((q) => q.name).join() === "look,tick_end" && order.length === 1, JSON.stringify(b.sent));
    const second = b.bot.dig(block);
    await flush();
    assert("one that looks at the block already digs at once", order.length === 2);
    await second;
  }

  // a right click on an entity: where, then the click itself, in one tick
  {
    const { bot, client, sent, tick } = fakeBot("1.21.11");
    const s = { control: control(), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false };
    tick(s);
    await flush();
    (bot.entity as { position: Vec3 }).position = new Vec3(0.5, 64, 0.5);
    (bot as unknown as { entities: unknown }).entities = { 9: { id: 9, position: new Vec3(0.5, 64, 3.5), width: 0.6, height: 1.95 } };
    sent.length = 0;
    client.write("use_entity", { target: 9, mouse: 0, hand: 0, sneaking: false });
    tick(s);
    await flush();
    const clicks = sent.filter((q) => q.name === "use_entity").map((q) => q.params);
    assert("a click on an entity tells the place first", clicks.map((q) => q.mouse).join() === "2,0" && Math.abs((clicks[0]?.z as number) + 0.3) < 1e-9 && Math.abs((clicks[0]?.y as number) - 1.62) < 1e-9, JSON.stringify(clicks));
    sent.length = 0;
    client.write("use_entity", { target: 9, mouse: 1, sneaking: false });
    tick(s);
    await flush();
    assert("a blow stays one packet", sent.filter((q) => q.name === "use_entity").length === 1);
  }

  // sneaking has its own packet next to the input on 1.21.2-1.21.5
  {
    const { sent, tick } = fakeBot("1.21.4");
    const s = { yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false };
    for (const sneak of [true, true, false]) tick({ ...s, control: { ...control(), sneak } });
    await flush();
    const acts = sent.filter((q) => q.name === "entity_action").map((q) => q.params.actionId).join();
    assert("the server is told about sneaking on 1.21.4", acts === "start_sneaking,stop_sneaking", acts);
    const late = fakeBot("1.21.11");
    late.tick({ ...s, control: { ...control(), sneak: true } });
    await flush();
    assert("on 1.21.6+ the input is enough", !late.sent.some((q) => q.name === "entity_action"));
  }

  // 1.17-1.20.4 name the field differently
  {
    const { client } = fakeBot("1.20.4");
    const pkt = { entityId: 1, properties: [{ name: "minecraft:generic.movement_speed", key: undefined as string | undefined, value: 0.1, modifiers: [] }] };
    client.emit("entity_update_attributes", pkt);
    assert("movement speed has a name on 1.17-1.20.4", pkt.properties[0]!.key === "generic.movement_speed", String(pkt.properties[0]!.key));
  }

  // attributes and teleport velocity
  {
    // what mineflayer's own handler does with every teleport
    const { bot, client } = fakeBot("26.1", (b, c) =>
      c.on("position", () => {
        const e = b.entity as { onGround: boolean; velocity: Vec3 };
        e.onGround = false;
        e.velocity.set(0, 0, 0);
      })
    );
    const pkt = { entityId: 1, properties: [{ key: "generic.scale", value: 0.1, modifiers: [{ id: "minecraft:sprinting", amount: 0.3, operation: 2 }] }] };
    client.emit("entity_update_attributes", pkt);
    assert(
      "movement speed arrives under the key the physics reads, without the sprint modifier",
      pkt.properties[0]!.key === "minecraft:movement_speed" && pkt.properties[0]!.modifiers.length === 0,
      JSON.stringify(pkt.properties[0])
    );

    const ent = bot.entity as { velocity: Vec3 };
    ent.velocity = new Vec3(0.2, 0, 0.2);
    const flags = { x: false, y: false, z: false, yaw: false, pitch: false, dx: false, dy: false, dz: false, yawDelta: false };
    client.emit("position", { teleportId: 1, x: 0, y: 64, z: 0, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags });
    assert("an absolute setback clears velocity", ent.velocity.x === 0 && ent.velocity.z === 0, ent.velocity.toString());
    ent.velocity = new Vec3(0.2, 0, 0);
    client.emit("position", { teleportId: 2, x: 0, y: 64, z: 0, dx: 0.1, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: { ...flags, dx: true } });
    assert("a relative teleport velocity is added", Math.abs(ent.velocity.x - 0.3) < 1e-9, ent.velocity.toString());

    // mineflayer marks the bot airborne on every teleport; the game keeps the ground state
    const g = bot.entity as unknown as { onGround: boolean };
    g.onGround = true;
    client.emit("position", { teleportId: 3, x: 0, y: 64, z: 0, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags });
    assert("a setback keeps the bot on the ground (no air-speed step that is set back again)", g.onGround === true);
    g.onGround = false;
    client.emit("position", { teleportId: 4, x: 0, y: 80, z: 0, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags });
    assert("a teleport while airborne stays airborne", g.onGround === false);
  }

  // ViaProxy bridge helpers
  {
    assert("Java 1.8 is major 8", parseJavaMajor('openjdk version "1.8.0_402"') === 8);
    assert("Java 17 is major 17", parseJavaMajor('openjdk version "17.0.21" 2026-10-20') === 17);
    assert("ViaProxy versions compare numerically", compareVersions("3.4.14", "3.4.2") > 0 && compareVersions("3.4.14", "3.4.14") === 0);
    assert("mineflayer speaks 26.1 (775)", mineflayerSpeaks(775));
    assert("mineflayer does not speak 26.3 (777)", !mineflayerSpeaks(777));
    assert("an unknown protocol number is left to mineflayer", mineflayerSpeaks(0));
    const good = {
      tag_name: "v3.5.0",
      assets: [
        { name: "ViaProxy-3.5.0+java8.jar", browser_download_url: "https://github.com/ViaVersion/ViaProxy/releases/download/v3.5.0/ViaProxy-3.5.0+java8.jar", digest: `sha256:${"a".repeat(64)}` },
        { name: "ViaProxy-3.5.0.jar", browser_download_url: "https://github.com/ViaVersion/ViaProxy/releases/download/v3.5.0/ViaProxy-3.5.0.jar", digest: `sha256:${"b".repeat(64)}` }
      ]
    };
    const picked = pickReleaseJar(good);
    assert("release picks the Java 17 jar with its digest", picked?.version === "3.5.0" && picked.sha256 === "b".repeat(64) && !picked.url.includes("java8"));
    assert("a release without a digest is not used", pickReleaseJar({ ...good, assets: [{ ...good.assets[1], digest: undefined }] }) === null);
    assert("a prerelease is not used", pickReleaseJar({ ...good, prerelease: true }) === null);
    assert(
      "a jar hosted outside the ViaProxy releases is not used",
      pickReleaseJar({ ...good, assets: [{ ...good.assets[1], browser_download_url: "https://example.com/ViaProxy-3.5.0.jar" }] }) === null
    );
    assert("ViaProxy modes default to auto", normalizeViaProxyMode(undefined) === "auto" && normalizeViaProxyMode("off") === "off" && normalizeViaProxyMode("x") === "auto");
  }

  // escape hatch
  {
    process.env.CAYA_PROTOCOL_COMPAT = "off";
    const { client, sent } = fakeBot("26.1");
    client.write("entity_action", { entityId: 1, actionId: 3, jumpBoost: 0 });
    assert("CAYA_PROTOCOL_COMPAT=off leaves packets alone", sent[0]?.params.actionId === 3);
    delete process.env.CAYA_PROTOCOL_COMPAT;
  }

  // a stopped bot: whoever tidies up at the end of the connection is told before the listeners go
  {
    const calls: string[] = [];
    const teardown = (ended: boolean) => {
      calls.length = 0;
      const bot = Object.assign(new EventEmitter(), { _client: new EventEmitter() });
      const onEnd = () => void calls.push("panel");
      bot.on("end", () => {
        throw new Error("one that fails");
      });
      bot.on("end", onEnd);
      bot.on("end", (why) => void calls.push(`timer ${why}`));
      const stub = { detach() {}, onDisconnect() {} };
      const me = { bot, onEnd, config: { id: "x", auth: "offline" }, viaLease: { release: () => calls.push("bridge") }, combat: stub, survival: stub, build: stub, emit() {}, clearServerCommands() {} };
      (BotInstance.prototype as unknown as { teardownBot(ended?: boolean): void }).teardownBot.call(me, ended);
      return { left: bot.listenerCount("end"), gone: me.bot === null, calls: calls.join() };
    };
    const stopped = teardown(false);
    assert("a stopped bot tidies up once and the panel does not take it for a lost connection", stopped.gone && stopped.left === 0 && stopped.calls === "bridge,timer stopped", JSON.stringify(stopped));
    assert("a connection that ended by itself is not told twice", teardown(true).calls === "bridge");
  }

  await clickChecks();
  console.log(failures ? `\nprotocol FAILED (${failures})` : "\nprotocol passed");
  process.exit(failures ? 1 : 0);
}

void main();
