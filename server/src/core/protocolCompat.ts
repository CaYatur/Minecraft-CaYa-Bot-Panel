import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { isFood } from "../modules/survival/foods";
import { installGamePhysics, type GamePhysics, type GameRules } from "./gamePhysics";

/**
 * Movement packet fixes for mineflayer on 1.21.2+ servers (issue #34).
 *
 * Vanilla servers accept the packets mineflayer 4.39 sends, but anti-cheats that
 * re-simulate movement (Grim, Vulcan, Polar…) pull the bot back on every step:
 *
 * 1. `tick_end` (1.21.2+) is never sent, so the server cannot count client ticks.
 * 2. `player_input` (1.21.3+) carries the movement keys, but mineflayer only sends
 *    it for sneak, so the server sees a player that moves with no key pressed.
 * 3. The physics turns the body to the new yaw at once, but the packet yaw only
 *    turns ~8.6° per tick: the bot says "facing north" while walking east.
 * 4. `entity_action` ids were renumbered in 1.21.6; mineflayer still sends the old
 *    numbers, so "start sprinting" (3) arrives as "start riding jump".
 * 5. Sprint toggles went out as they were made: before the position of the tick
 *    already simulated, and several times per tick while the route finder presses
 *    and releases the key. The game sends one at most, when a tick starts with
 *    another state than the last one.
 * 6. 1.21.2+ teleports carry a velocity of their own, which mineflayer ignores.
 * 7. 1.21+ attribute ids are decoded with a shifted name table (movement speed
 *    arrives as "scale"), so speed effects never reached the physics.
 * 8. 1.21.2+ entity teleports may be relative and carry degrees and a velocity;
 *    mineflayer reads them as absolute with byte angles, so the entity ended up
 *    near 0,0 or facing the wrong way. Fixed upstream in mineflayer 4.39.1.
 * 9. 1.21.9+ sends speeds in blocks per tick; mineflayer still divides them by 8000,
 *    so knockback, and the speed a server gives back after a teleport, did nothing.
 * 10. The physics follow old rules in water, on soul sand, honey and slime, in bushes and
 *    on vines, and drop tiny speeds per axis: see gamePhysics.
 * 11. The game's body is 0.6 wide as a float, a hair more than the physics' 0.6: a bot
 *    leaning on a wall stood that hair inside it, and Paper servers sent it back on
 *    every step along the wall.
 * 12. Clicks and item changes went out whenever the code made them. In the game they come
 *    first in a tick, before the step, with the look that belongs to them.
 * 13. The route finder ends a walk by moving the bot to the middle of the block and
 *    dropping its speed.
 *
 * 12 and 13 only change where the server keeps pulling the bot back.
 *
 * Every packet below describes exactly the state the physics simulated in that
 * tick, in vanilla order: input → sprint → movement → tick_end.
 */

type Params = Record<string, unknown>;
type Write = (name: string, params: Params) => void;
type ControlLike = Record<"forward" | "back" | "left" | "right" | "jump" | "sprint" | "sneak", boolean>;

interface SimState {
  control: ControlLike;
  yaw: number;
  pitch: number;
  onGround: boolean;
  isCollidedHorizontally: boolean;
  jumpPressed?: boolean;
}

interface CompatHooks {
  onTick(state: SimState): void;
}

const HOOK = Symbol.for("caya.protocolCompat");
const MOVE_PACKETS = new Set(["position", "position_look", "look", "flying"]);
/** entity_action ids as mineflayer still numbers them (pre-1.21.6). */
const LEGACY_ENTITY_ACTIONS = [
  "start_sneaking",
  "stop_sneaking",
  "stop_sleeping",
  "start_sprinting",
  "stop_sprinting",
  "start_riding_jump",
  "stop_riding_jump",
  "open_inventory",
  "start_fall_flying"
];

function req<T>(id: string): T {
  // mineflayer resolves its own copies; use the same ones.
  const from = require.resolve("mineflayer");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require(require.resolve(id, { paths: [from] })) as T;
}

let applyPatched = false;
/** The only call of PlayerState.apply is mineflayer's real physics tick (pathfinder simulates without applying). */
function patchPlayerStateApply() {
  if (applyPatched) return;
  applyPatched = true;
  const { PlayerState } = req<{ PlayerState: { prototype: { apply(bot: unknown): void } } }>("prismarine-physics");
  const orig = PlayerState.prototype.apply;
  PlayerState.prototype.apply = function (this: SimState, bot: unknown) {
    orig.call(this, bot);
    const hooks = (bot as Record<symbol, CompatHooks | undefined> | null)?.[HOOK];
    if (hooks) {
      try {
        hooks.onTick(this);
      } catch {
        /* never break the physics loop */
      }
    }
  };
}

/** Notchian degrees, exactly as mineflayer converts them. */
const toNotchianYaw = (yaw: number) => ((Math.PI - yaw) * 180) / Math.PI;
const toNotchianPitch = (pitch: number) => (-pitch * 180) / Math.PI;

interface ProtocolTypes {
  play: { toServer: { types: Record<string, unknown> }; toClient: { types: Record<string, unknown> } };
}

function mapperNames(type: unknown): Record<string, string> | null {
  const m = JSON.stringify(type ?? null).match(/"mappings":(\{[^}]*\})/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]!) as Record<string, string>;
  } catch {
    return null;
  }
}

/** Starting or stopping to sprint; 3 and 4 in the numbering mineflayer uses on every version. */
const isSprint = (action: unknown, info: CompatInfo) => /sprint/.test(String(action)) || (!info.entityActionNames && (action === 3 || action === 4));

export interface CompatInfo {
  tickEnd: boolean;
  fullInput: boolean;
  entityActionNames: Set<string> | null;
  /** the server learns of sneaking from its own packet next to player_input (1.21.2-1.21.5) */
  sneakAction: boolean;
  attributeFix: Map<string, string> | null;
  /** speeds arrive in blocks per tick (1.21.9+) */
  plainVelocity: boolean;
  /** movement by the game's own rules (1.13+), see gamePhysics */
  rules: GameRules | null;
}


type Cell3 = { x: number; y: number; z: number };
/** Does a look (radians, as the library counts them) from this eye meet the block within reach? */
export function looksAt(eye: Cell3, yaw: number, pitch: number, cell: Cell3, reach = 4.5): boolean {
  const flat = Math.cos(pitch);
  const dir = { x: -Math.sin(yaw) * flat, y: Math.sin(pitch), z: -Math.cos(yaw) * flat };
  let [from, to] = [0, reach];
  for (const k of ["x", "y", "z"] as const) {
    if (Math.abs(dir[k]) < 1e-9) {
      if (eye[k] < cell[k] || eye[k] > cell[k] + 1) return false;
      continue;
    }
    const [a, b] = [(cell[k] - eye[k]) / dir[k], (cell[k] + 1 - eye[k]) / dir[k]];
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  return from <= to;
}

/** The wanted side of a block when the bot can see it, else the one it sees best. Exported for unit tests. */
export function visibleFace(bot: Pick<Bot, "entity">, cell: Cell3, wanted: number): number {
  const p = bot.entity?.position;
  if (!p || !cell) return wanted;
  const eye = { x: p.x, y: p.y + 1.62, z: p.z };
  // how far the eye is in front of each side: down, up, north, south, west, east
  const front = [cell.y - eye.y, eye.y - cell.y - 1, cell.z - eye.z, eye.z - cell.z - 1, cell.x - eye.x, eye.x - cell.x - 1];
  if (!(front[wanted]! <= 0)) return wanted;
  const best = front.indexOf(Math.max(...front));
  return front[best]! > 0 ? best : wanted;
}

const HALF_WIDTH = Math.fround(0.6) / 2;


/** What this version needs. Exported for unit tests. */
export function compatInfoFor(version: string): CompatInfo {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mcData = require("minecraft-data")(version) as {
    protocol?: ProtocolTypes;
    attributesArray?: Array<{ resource: string }>;
    supportFeature(name: string): boolean;
    version: { ">="(v: string): boolean };
  } | null;
  if (!mcData) return { tickEnd: false, fullInput: false, entityActionNames: null, sneakAction: false, attributeFix: null, plainVelocity: false, rules: null };
  const tickEnd = mcData.supportFeature("sendsClientTickEndPacket");
  const fullInput = mcData.supportFeature("newPlayerInputPacket");

  let entityActionNames: Set<string> | null = null;
  const actions = mapperNames(mcData.protocol?.play.toServer.types.packet_entity_action);
  if (actions) {
    const names = Object.values(actions);
    if (!names.includes("start_sneaking")) entityActionNames = new Set(names);
  }

  // attribute ids: the protocol name table vs the registry (registry order is the wire order)
  let attributeFix: Map<string, string> | null = null;
  const wire = mapperNames(mcData.protocol?.play.toClient.types.packet_entity_update_attributes);
  const registry = mcData.attributesArray;
  // Checked on real servers from 1.21 on; before that the wire has names, or a right table (1.20.6).
  if (wire && registry?.length && mcData.version[">="]("1.21")) {
    attributeFix = new Map();
    for (const [id, wrongName] of Object.entries(wire)) {
      const right = registry[Number(id)]?.resource;
      if (right) attributeFix.set(wrongName, right);
    }
    for (let i = Object.keys(wire).length; i < registry.length; i++) {
      // ids past the protocol table arrive as raw numbers
      attributeFix.set(String(i), registry[i]!.resource);
    }
  }
  return {
    tickEnd,
    fullInput,
    entityActionNames,
    sneakAction: fullInput && entityActionNames === null,
    attributeFix,
    plainVelocity: mcData.supportFeature("entityVelocityIsLpVec3"),
    rules: mcData.version[">="]("1.13") ? { attributes: attributeFix !== null, lateEffects: mcData.version[">="]("1.21.2"), keepsGround: mcData.version[">="]("1.20"), jointStop: mcData.version[">="]("1.21.5"), before115: !mcData.version[">="]("1.15") } : null
  };
}

interface TeleportedEntity {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number; set(x: number, y: number, z: number): unknown };
  yaw: number;
  pitch: number;
}

/**
 * Rewrites a 1.21.2+ entity_teleport into what mineflayer 4.39.0 expects (absolute position, byte
 * angles) and applies the velocity it ignores. Older layouts are left alone. Exported for unit tests.
 */
export function normalizeEntityTeleport(packet: Params, entity: TeleportedEntity | undefined): void {
  const f = packet.flags as Record<string, boolean> | undefined;
  if (!f || typeof f !== "object" || typeof packet.dx !== "number") return;
  const n = (key: string) => packet[key] as number;
  const oldYaw = entity ? toNotchianYaw(entity.yaw) : 0;
  const oldPitch = entity ? toNotchianPitch(entity.pitch) : 0;
  const yaw = (f.yaw ? oldYaw : 0) + n("yaw");
  const pitch = (f.pitch ? oldPitch : 0) + n("pitch");
  if (entity) {
    if (f.x) packet.x = entity.position.x + n("x");
    if (f.y) packet.y = entity.position.y + n("y");
    if (f.z) packet.z = entity.position.z + n("z");
    let { x: vx, y: vy, z: vz } = entity.velocity;
    if (f.yawDelta) {
      // vanilla turns the kept velocity with the entity: Vec3.xRot, then Vec3.yRot
      const xr = ((oldPitch - pitch) * Math.PI) / 180;
      const yr = ((oldYaw - yaw) * Math.PI) / 180;
      const y1 = vy * Math.cos(xr) + vz * Math.sin(xr);
      const z1 = vz * Math.cos(xr) - vy * Math.sin(xr);
      const x2 = vx * Math.cos(yr) + z1 * Math.sin(yr);
      vz = z1 * Math.cos(yr) - vx * Math.sin(yr);
      vx = x2;
      vy = y1;
    }
    entity.velocity.set((f.dx ? vx : 0) + n("dx"), (f.dy ? vy : 0) + n("dy"), (f.dz ? vz : 0) + n("dz"));
  }
  packet.yaw = (yaw * 256) / 360;
  packet.pitch = (pitch * 256) / 360;
}

/** mineflayer reads the 1.21.2+ entity teleport itself from 4.39.1 on. */
function mineflayerReadsEntityTeleport(): boolean {
  try {
    const [major = 0, minor = 0, patch = 0] = req<{ version: string }>("mineflayer/package.json").version.split(".").map(Number);
    return major > 4 || (major === 4 && (minor > 39 || (minor === 39 && patch >= 1)));
  } catch {
    return false;
  }
}

export interface ProtocolCompatHandle {
  info: CompatInfo | null;
  stats: { setbacks: number; lastSetbackAt: number; careful: boolean };
}

/** Five ticks lie between two blocks a player digs, one more for the network. */
const BETWEEN_DIGS_MS = 300;
/** Two steps of the game: a new look has gone out by then. */
const LOOK_FIRST_MS = 100;
/** What a player does by hand: goes out at the start of a tick, before the step. */
const ACTIONS = new Set(["held_item_slot", "block_dig", "block_place", "use_item", "use_entity", "attack", "arm_animation", "entity_action", "set_creative_slot", "window_click", "close_window"]);
/** Of those, the ones that depend on where the player looks. */
const AIMED = new Set(["block_place", "use_item", "use_entity", "attack"]);
/**
 * Blows and the use of an item wait for the tick on every server: a check on the order of packets sees them at
 * once, and it costs them no reach. So does the use of a block: chest, door, furnace, hoe, seeds. Placing does
 * so only for a careful bot, builds would get slower.
 */
const AT_TICK = new Set(["use_item", "use_entity", "attack"]);
interface Waiting {
  name: string;
  params: Params;
  /** where the bot looked when it acted */
  look: { yaw: number; pitch: number } | null;
}

/** Two pull-backs over a short way within this time: something checks the movement. */
const PULL_WINDOW_MS = 30_000;
const PULL_DISTANCE = 2;

const inFight = new WeakSet<Bot>();
/** In a fight the bot stops where it is; the walk library would move it to the middle of the block at once. */
export function stopInPlace(bot: Bot, on: boolean): void {
  if (on) inFight.add(bot);
  else inFight.delete(bot);
}

/** How long an item keeps the hand busy, in milliseconds; those held until they are let go have no end. */
function useTime(item: string | undefined): number {
  if (!item) return 0;
  if (/^(bow|crossbow|shield|trident|spyglass|brush|goat_horn)$/.test(item)) return 60_000;
  if (item === "honey_bottle") return 2_000;
  if (item === "dried_kelp") return 800;
  return item === "potion" || item === "milk_bucket" || isFood(item) ? 1_600 : 0;
}

const slowed = new WeakSet<Bot>();
const slowDown = (bot: Bot) => {
  bot.entity.velocity.x *= 0.6;
  bot.entity.velocity.z *= 0.6;
};
/** A blow at a run costs the attacker speed in the next step, also of the push it gets until then. */
export function payForRunningBlow(bot: Bot): void {
  slowDown(bot);
  slowed.add(bot);
}

/** Install right after createBot(); safe on every version (no-ops where not needed). */
export function installProtocolCompat(bot: Bot): ProtocolCompatHandle {
  const handle: ProtocolCompatHandle = { info: null, stats: { setbacks: 0, lastSetbackAt: 0, careful: false } };
  const client = (bot as unknown as { _client: { write: Write; state: string; on: Function; prependListener: Function } })._client;
  if (!client || typeof client.write !== "function") return handle;
  if (/^(0|off|false)$/i.test(process.env.CAYA_PROTOCOL_COMPAT ?? "")) return handle; // escape hatch
  patchPlayerStateApply();

  const rawWrite: Write = client.write.bind(client);
  let info: CompatInfo | null = null;
  let own = false;
  let inTick = false;
  let sim: { yaw: number; pitch: number; onGround: boolean; hcol: boolean } | null = null;
  let sentYaw: number | null = null;
  let sentPitch: number | null = null;
  let lastInput = "";
  /** what the server believes, and whether a hit made it drop the sprint */
  let sentSprint = false;
  let sentSneak = false;
  let sneaked = false;
  let hitSince = false;
  let toggled = false;

  const writeOwn = (name: string, params: Params) => {
    own = true;
    try {
      rawWrite(name, params);
    } finally {
      own = false;
    }
  };
  const playing = () => client.state === "play";

  let snap: { x: number; z: number; vx: number; vz: number } | null = null;
  /** Take back the jump to the middle of the block and the lost speed; true when the bot had been moved. */
  const undoSnap = (): boolean => {
    const e = bot.entity;
    const s = snap;
    snap = null;
    if (!s || !e?.position) return false;
    if (e.velocity.x === 0 && e.velocity.z === 0) {
      e.velocity.x = s.vx;
      e.velocity.z = s.vz;
    }
    if ((e.position.x === s.x && e.position.z === s.z) || Math.hypot(e.position.x - s.x, e.position.z - s.z) > 0.75) return false;
    e.position.x = s.x;
    e.position.z = s.z;
    return true;
  };

  const endTick = () => {
    if (!inTick) return;
    inTick = false;
    if (!info || !sim || !playing()) return;
    if (sentYaw !== sim.yaw || sentPitch !== sim.pitch) {
      writeOwn("look", {
        yaw: sim.yaw,
        pitch: sim.pitch,
        onGround: sim.onGround,
        flags: { onGround: sim.onGround, hasHorizontalCollision: sim.hcol }
      });
      sentYaw = sim.yaw;
      sentPitch = sim.pitch;
    }
    if (info.tickEnd) writeOwn("tick_end", {});
    for (const go of afterTick.splice(0)) go();
  };
  const afterTick: Array<() => void> = [];
  /** Until the state of the next tick has gone out, or its time is over while the physics rest. */
  const nextTickOut = () =>
    new Promise<void>((r) => {
      afterTick.push(r);
      setTimeout(r, LOOK_FIRST_MS);
    });

  let waiting: Waiting[] = [];
  /** a player who eats, draws or blocks walks at a fifth of the speed */
  let usingUntil = 0;
  let lateTimer: ReturnType<typeof setTimeout> | null = null;
  let digStart: { key: string; at: number; was?: number } = { key: "", at: 0 };
  /** blocks dug a moment ago, with what they were */
  const dug = new Map<string, { was: number; at: number }>();
  const refused: number[] = [];
  let dugAt = 0;
  const stateAt = (c: Cell3): number | undefined => {
    try {
      return (bot.blockAt(new Vec3(c.x, c.y, c.z), false) as { stateId?: number } | null)?.stateId;
    } catch {
      return undefined;
    }
  };
  /** The look as the server gets it. Vanilla yaw is continuous: never jump a full turn against what it last saw. */
  const degrees = (yaw: number, pitch: number) => {
    let deg = toNotchianYaw(yaw);
    if (sentYaw !== null) deg -= Math.round((deg - sentYaw) / 360) * 360;
    return { yaw: Math.fround(deg), pitch: Math.fround(toNotchianPitch(pitch)) };
  };
  /**
   * Send what waits, at the start of a tick (`held` is where it looks) or late. A bot that stands still
   * keeps the look of its action for that tick, and one aimed somewhere else waits for the next.
   */
  const sendWaiting = (held: { yaw: number; pitch: number } | null, still = false): Waiting["look"] => {
    if (lateTimer) clearTimeout(lateTimer);
    lateTimer = null;
    let look: Waiting["look"] = null;
    let i = 0;
    for (; i < waiting.length; i++) {
      const next = waiting[i]!.look;
      if (still && look && next && waiting.length < 40 && (Math.abs(next.yaw - look.yaw) > 1e-4 || Math.abs(next.pitch - look.pitch) > 1e-4)) break;
      if (still) look ??= next;
    }
    const now = waiting.slice(0, i);
    waiting = waiting.slice(i);
    for (const a of now) {
      if (a.name === "use_item" && a.params.rotation && held !== null) {
        const seen = degrees(look?.yaw ?? held.yaw, look?.pitch ?? held.pitch);
        a.params.rotation = { x: seen.yaw, y: seen.pitch };
      }
      if (playing()) writeOwn(a.name, a.params);
    }
    if (waiting.length) waitForTick();
    return still ? look : null;
  };
  /** The physics rest while the bot is dead or its chunk is missing. */
  const waitForTick = () => {
    lateTimer ??= setTimeout(() => {
      lateTimer = null;
      sendWaiting(null);
    }, 150);
  };

  // Up to 1.16.5 a server confirms every click in a window, and mineflayer waits for it. A newer server
  // behind a version bridge never does: no armour went on, nothing came out of a chest. The game does not wait.
  const clicks = new Map<number, ReturnType<typeof setTimeout> | null>();
  let confirms = false;
  let silent = false;
  let answering = false;
  const awaitConfirm = ({ action, windowId }: Params) => {
    if (confirms || typeof action !== "number") return;
    const late = setTimeout(() => {
      clicks.set(action, null); // the real answer may still come
      if (clicks.size > 50) clicks.delete(clicks.keys().next().value!);
      silent = true;
      answering = true;
      try {
        (client as unknown as { emit: Function }).emit("transaction", { windowId, action, accepted: true });
      } finally {
        answering = false;
      }
    }, silent ? 120 : 1_500);
    clicks.set(action, late);
  };
  client.prependListener("transaction", (p: Params) => {
    const late = clicks.get(p.action as number);
    if (answering || late === undefined) return;
    if (late) clearTimeout(late);
    clicks.delete(p.action as number);
    confirms = true;
  });
  bot.once("end", () => {
    for (const late of clicks.values()) if (late) clearTimeout(late);
    clicks.clear();
  });

  /** calls under way that use a block; a block that is placed goes another way */
  let using = 0;
  let placing = 0;
  bot.once("inject_allowed", () => {
    const activate = bot.activateBlock?.bind(bot);
    if (!activate) return;
    bot.activateBlock = async (...args) => {
      using++;
      try {
        await activate(...args);
      } finally {
        using--;
      }
    };
    const place = bot.placeBlock?.bind(bot);
    if (!place) return;
    const placeWith = (bot as unknown as { _placeBlockWithOptions?: (block: unknown, face: Vec3, how: object) => Promise<void> })._placeBlockWithOptions?.bind(bot);
    bot.placeBlock = async (block, face) => {
      placing++;
      try {
        const p = block?.position;
        if (!info?.tickEnd || !placeWith || !p || !face || !bot.entity || fallsFast()) return await place(block, face);
        // The library aims once and then turns slowly. On the edge of a bridge the bot has moved on by then, and
        // looking almost straight down a hand's breadth is enough to look past the block.
        await aimAt(p, face, false);
        await aimAt(p, face, true);
        await placeWith(block, face, { swingArm: "right", forceLook: "ignore" });
      } finally {
        placing--;
      }
    };
  });
  /**
   * The library clicks as soon as the bot has turned, before a step has told the server of it: a server that
   * checks took one block in seven of a bridge back. Falling fast there is no time to wait.
   */
  const fallsFast = () => (bot.entity?.velocity?.y ?? 0) < -0.6;
  const aimAt = async (block: Cell3, face: Cell3, atOnce: boolean) => {
    const { position: p, velocity: v } = bot.entity;
    const eye = { x: p.x + v.x, y: p.y + ((bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62), z: p.z + v.z };
    // the upper part of a side: whoever moves outwards still sees it
    const [dx, dy, dz] = [block.x + 0.5 + face.x / 2 - eye.x, block.y + (face.y ? 0.5 + face.y / 2 : 0.8) - eye.y, block.z + 0.5 + face.z / 2 - eye.z];
    await bot.look(Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)), atOnce);
  };
  const unseen = () => {
    const e = bot.entity;
    if (!placing || !e || sentYaw === null || sentPitch === null || fallsFast()) return false;
    const now = degrees(e.yaw, e.pitch);
    return Math.abs(now.yaw - sentYaw) > 0.5 || Math.abs(now.pitch - sentPitch) > 0.5;
  };

  client.write = (name: string, params: Params) => {
    if (name === "window_click" && params) awaitConfirm(params);
    if (own || !info) return rawWrite(name, params);
    if (name === "use_item") usingUntil = Date.now() + useTime(params.hand === 1 ? bot.inventory?.slots[45]?.name : bot.heldItem?.name);
    else if (name === "block_dig" && params.status === 5) usingUntil = 0;
    if (name === "block_dig" && params.status === 5) params = { ...params, face: 0 }; // letting go of an item has no side
    else if (name === "block_dig" && Number(params.status) < 3) {
      const cell = params.location as Cell3;
      const key = `${cell.x},${cell.y},${cell.z}`;
      if (params.status === 0) digStart = { key, at: Date.now(), was: stateAt(cell) };
      // a block that breaks at once takes one packet
      else if (handle.stats.careful && params.status === 2 && digStart.key === key && Date.now() - digStart.at < 40) return;
      if (params.status === 2) dugAt = Date.now();
      if (params.status === 2 && digStart.key === key && digStart.was) dug.set(key, { was: digStart.was, at: Date.now() });
      // only a side the player can see is hit; servers that check it put the block back otherwise
      params = { ...params, face: visibleFace(bot, cell, params.face as number) };
    }
    if (info.fullInput && name === "player_input") return; // the full key state goes out each tick instead
    if (info.tickEnd && name === "tick_end") return; // mineflayer 4.39.1+ sends its own; one per tick is enough
    if (name === "entity_action" && params && typeof params.actionId === "number" && info.entityActionNames) {
      const legacy = LEGACY_ENTITY_ACTIONS[params.actionId];
      if (!legacy || !info.entityActionNames.has(legacy)) return; // sneak lives in player_input now
      params = { ...params, actionId: legacy };
    }
    if (name === "entity_action" && params && isSprint(params.actionId, info)) {
      toggled = true; // goes out with the next simulated tick
      return;
    }
    if (name === "attack" || (name === "use_entity" && params.mouse === 1)) hitSince = true;
    if (name === "use_entity" && params.mouse === 0) {
      // the game says where the entity was clicked first; servers that check the order drop a click without it
      const e = bot.entities?.[params.target as number];
      const p = bot.entity?.position;
      if (e?.position && p) {
        const half = (e.width || 0.6) / 2;
        const within = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
        const x = within(p.x - e.position.x, -half, half);
        const y = within(p.y + 1.62 - e.position.y, 0, e.height || 1.8);
        const z = within(p.z - e.position.z, -half, half);
        client.write(name, { ...params, mouse: 2, x, y, z, location: new Vec3(x, y, z) });
      }
    }
    // what comes after something that waits has to wait too, or the hand would change before the blow
    const waits = handle.stats.careful || inFight.has(bot) || waiting.length > 0 || AT_TICK.has(name) || name === "block_dig" || (name === "block_place" && (using > 0 || unseen()));
    // inside a step the server knows the look of that step, the library still has its own
    if (name === "use_item" && inTick && sim && params.rotation) params = { ...params, rotation: { x: sim.yaw, y: sim.pitch } };
    if (waits && info.tickEnd && !inTick && playing() && ACTIONS.has(name)) {
      waiting.push({ name, params: { ...params }, look: AIMED.has(name) && bot.entity ? { yaw: bot.entity.yaw, pitch: bot.entity.pitch } : null });
      waitForTick();
      return;
    }
    if (MOVE_PACKETS.has(name) && params) {
      if (snap && undoSnap() && typeof params.x === "number") {
        // mineflayer's own record of what it sent last
        params.x = bot.entity.position.x;
        params.z = bot.entity.position.z;
      }
      if (inTick && sim) {
        if (sentYaw !== sim.yaw || sentPitch !== sim.pitch) {
          if (name === "position") name = "position_look";
          else if (name === "flying") name = "look";
          params = { ...params, yaw: sim.yaw, pitch: sim.pitch };
          sentYaw = sim.yaw;
          sentPitch = sim.pitch;
        } else if (name === "position_look") {
          name = "position";
        } else if (name === "look") {
          name = "flying";
        }
      } else if (typeof params.yaw === "number") {
        // teleport confirmation and other out-of-tick packets
        sentYaw = params.yaw as number;
        sentPitch = params.pitch as number;
      }
      if (info.tickEnd && params.flags && typeof params.flags === "object") {
        const entity = bot.entity as unknown as { isCollidedHorizontally?: boolean } | undefined;
        params = {
          ...params,
          flags: {
            onGround: Boolean((params.flags as Params).onGround),
            hasHorizontalCollision: inTick && sim ? sim.hcol : Boolean(entity?.isCollidedHorizontally)
          }
        };
      }
    }
    return rawWrite(name, params);
  };

  const hooks: CompatHooks = {
    onTick(state) {
      endTick(); // catch-up loop: the previous tick closes first
      slowed.delete(bot);
      sneaked = !!state.control.sneak;
      if (!info || !playing()) return;
      let look: Waiting["look"] = null;
      if (waiting.length) {
        const c = state.control;
        look = sendWaiting(state, !(c.forward || c.back || c.left || c.right));
      }
      if (info.fullInput) {
        const c = state.control;
        const inputs = {
          forward: !!c.forward,
          backward: !!c.back,
          left: !!c.left,
          right: !!c.right,
          jump: !!(c.jump || state.jumpPressed),
          shift: !!c.sneak,
          sprint: !!c.sprint
        };
        if (info.sneakAction && bot.entity && inputs.shift !== sentSneak) {
          sentSneak = inputs.shift;
          writeOwn("entity_action", { entityId: bot.entity.id, actionId: sentSneak ? "start_sneaking" : "stop_sneaking", jumpBoost: 0 });
        }
        const key = JSON.stringify(inputs);
        if (key !== lastInput) {
          lastInput = key;
          writeOwn("player_input", { inputs });
        }
      }
      if (bot.entity) {
        const sprint = !!state.control.sprint;
        // a hit ends the sprint on the server; pressing the key again starts it anew
        if (sprint !== sentSprint || (sprint && toggled && hitSince)) {
          writeOwn("entity_action", { entityId: bot.entity.id, actionId: sprint ? "start_sprinting" : "stop_sprinting", jumpBoost: 0 });
          sentSprint = sprint;
          hitSince = false;
        }
        toggled = false;
      }
      // Yaw sync and tick_end were measured on 1.21.2+ only; older servers keep
      // mineflayer's packets (their anti-cheats were not tested).
      if (!info.tickEnd) return;
      sim = {
        ...degrees(look?.yaw ?? state.yaw, look?.pitch ?? state.pitch),
        onGround: !!state.onGround,
        hcol: !!state.isCollidedHorizontally
      };
      inTick = true;
      queueMicrotask(endTick);
    }
  };

  // clientbound teleport (setback): 1.21.2+ carries velocity + its own relative flags
  let before: { vx: number; vy: number; vz: number; yaw: number; onGround: boolean } | null = null;
  const pulls: number[] = [];
  let joinedAt = 0;
  client.prependListener("position", (p: Params) => {
    const e = bot.entity;
    snap = null;
    const f = p.flags as Record<string, boolean> | undefined;
    const now = Date.now();
    if (info?.tickEnd && e?.position && f && typeof f === "object" && now - joinedAt > 3000) {
      const away = Math.hypot(...(["x", "y", "z"] as const).map((k) => (p[k] as number) - (f[k] ? 0 : e.position[k])));
      if (away > 0.001 && away < PULL_DISTANCE) {
        while (pulls.length && now - pulls[0]! > PULL_WINDOW_MS) pulls.shift();
        if (pulls.push(now) >= 2) handle.stats.careful = true;
      }
    }
    before = e ? { vx: e.velocity.x, vy: e.velocity.y, vz: e.velocity.z, yaw: e.yaw, onGround: Boolean(e.onGround) } : null;
  });
  // a dug block that comes back as it was: the server did not accept the dig, so the next ones are sent with care
  client.on("block_change", (p: Params) => {
    const c = p.location as Cell3 | undefined;
    const now = Date.now();
    for (const [k, d] of dug) if (now - d.at > 1_500) dug.delete(k);
    const key = c && `${c.x},${c.y},${c.z}`;
    if (!key || dug.get(key)?.was !== p.type) return;
    dug.delete(key);
    while (refused.length && now - refused[0]! > 60_000) refused.shift();
    if (refused.push(now) >= 2) handle.stats.careful = true;
  });
  const afterTeleport = (p: Params) => {
    handle.stats.setbacks++;
    handle.stats.lastSetbackAt = Date.now();
    inTick = false; // the confirm went out mid-cycle; next tick starts clean
    // mineflayer marks the bot airborne on every teleport. The game keeps the ground
    // state (the next move re-checks it), and an anti-cheat predicts from that: with
    // air speed the next step missed again, and GrimAC set the bot back every tick
    // for as long as it kept pressing forward (it stood at a jump lip, issue #34).
    if (info?.tickEnd && before && bot.entity) bot.entity.onGround = before.onGround;
    const f = p.flags as Record<string, boolean> | undefined;
    if (!before || !bot.entity || typeof p.dx !== "number" || !f || typeof f !== "object") return;
    let vx = before.vx;
    let vz = before.vz;
    if (f.yawDelta) {
      const d = -(bot.entity.yaw - before.yaw);
      const c = Math.cos(d);
      const s = Math.sin(d);
      const nx = vx * c - vz * s;
      vz = vx * s + vz * c;
      vx = nx;
    }
    bot.entity.velocity.set(
      f.dx ? vx + (p.dx as number) : (p.dx as number),
      f.dy ? before.vy + (p.dy as number) : (p.dy as number),
      f.dz ? vz + (p.dz as number) : (p.dz as number)
    );
  };

  /** mineflayer divides by 8000, whatever the unit */
  const scaleVelocity = (packet: Params) => {
    const v = packet.velocity as { x: number; y: number; z: number } | undefined;
    if (info?.plainVelocity && v) packet.velocity = { x: v.x * 8000, y: v.y * 8000, z: v.z * 8000 };
  };

  // attribute names: re-key with the registry name the physics looks up
  const fixAttributes = (packet: { properties?: Array<{ key?: string; name?: string; modifiers?: Array<Record<string, unknown>> }> }) => {
    if (!Array.isArray(packet?.properties)) return;
    const fix = info?.attributeFix;
    for (const prop of packet.properties) {
      // 1.17-1.20.4 call the field "name": every value was stored as "undefined", speed potions did nothing
      if (prop.key === undefined && prop.name !== undefined) prop.key = prop.name.replace(/^minecraft:/, "");
      const right = fix?.get(String(prop.key));
      if (!right) continue;
      prop.key = right;
      if (/[:.]movement_speed$/.test(right) && Array.isArray(prop.modifiers)) {
        // the physics adds its own client-side sprint boost
        prop.modifiers = prop.modifiers.filter((m) => !/sprint/i.test(String(m.uuid ?? m.id ?? "")));
      }
    }
  };
  client.prependListener("entity_update_attributes", fixAttributes);

  if (!mineflayerReadsEntityTeleport()) {
    client.prependListener("entity_teleport", (packet: Params) => {
      normalizeEntityTeleport(packet, bot.entities?.[packet.entityId as number] as unknown as TeleportedEntity | undefined);
    });
  }

  // a new body does not sprint
  client.on("respawn", () => {
    sentSprint = false;
    sentSneak = false;
    lastInput = "";
    joinedAt = Date.now();
  });

  bot.once("login", () => {
    try {
      info = compatInfoFor(bot.version);
    } catch {
      info = null;
    }
    handle.info = info;
    joinedAt = Date.now();
    // mineflayer adds its own handlers after this function ran: only now is this one behind them
    client.on("position", afterTeleport);
    client.prependListener("entity_velocity", scaleVelocity);
    client.on("entity_velocity", (packet: Params) => {
      if (slowed.has(bot) && packet.entityId === bot.entity?.id) slowDown(bot);
    });
    client.prependListener("spawn_entity", scaleVelocity);
    const physics = (bot as unknown as { physics?: GamePhysics }).physics;
    if (physics) physics.playerHalfWidth = HALF_WIDTH;
    if (info?.rules && physics) {
      installGamePhysics(physics, req("prismarine-physics/lib/attribute"), info.rules, () => (handle.stats.careful || inFight.has(bot)) && Date.now() < usingUntil, () => sneaked, () => handle.stats.careful && bot.food <= 6);
      let held: string | undefined;
      bot.on("heldItemChanged" as never, (() => {
        // one loaf less in the hand is no other item
        if (bot.heldItem?.name !== held) usingUntil = 0;
        held = bot.heldItem?.name;
      }) as never);
      client.on("entity_status", (packet: Params) => {
        if (packet.entityStatus === 9 && packet.entityId === bot.entity?.id) usingUntil = 0;
      });
    }
    if (typeof bot.dig === "function") {
      // the game lets five ticks pass between two blocks; a server that checks refuses a block begun sooner
      const dig = bot.dig.bind(bot) as (...a: unknown[]) => Promise<void>;
      bot.dig = (async (...a: unknown[]) => {
        const p = (a[0] as { position?: Vec3 } | null)?.position;
        const e = bot.entity;
        // the game knows where the player looks before the click comes; a block that is dug while the bot still
        // turns to it is refused by servers that check. That is the time of one step.
        if (info?.tickEnd && p && e?.position && bot.game?.gameMode !== "creative" && a[1] !== "ignore" && !looksAt(e.position.offset(0, (e as { eyeHeight?: number }).eyeHeight ?? 1.62, 0), e.yaw, e.pitch, p)) {
          await bot.lookAt(p.offset(0.5, 0.5, 0.5), true);
          await nextTickOut();
        }
        const left = dugAt + BETWEEN_DIGS_MS - Date.now();
        if (handle.stats.careful && left > 0 && bot.game?.gameMode !== "creative") await new Promise((r) => setTimeout(r, left));
        return dig(...a);
      }) as typeof bot.dig;
    }
    if (typeof bot.clearControlStates === "function") {
      const clear = bot.clearControlStates.bind(bot);
      bot.clearControlStates = () => {
        clear();
        const e = bot.entity;
        if (!(handle.stats.careful || inFight.has(bot)) || !e?.position) return;
        // a second stop in the same step must not take the moved place for the real one
        snap ??= { x: e.position.x, z: e.position.z, vx: e.velocity.x, vz: e.velocity.z };
        queueMicrotask(undoSnap);
      };
    }
    (bot as unknown as Record<symbol, CompatHooks>)[HOOK] = hooks;
  });
  bot.once("end", () => {
    delete (bot as unknown as Record<symbol, CompatHooks | undefined>)[HOOK];
  });
  return handle;
}
