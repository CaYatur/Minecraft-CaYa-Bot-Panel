import type { Bot } from "mineflayer";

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
 * 10. Since 1.21.5 a player's sideways speed is dropped below 0.003 in all, no longer
 *    per axis: walking almost straight along an axis drifted by up to 0.003 per tick.
 * 11. The game's body is 0.6 wide as a float, a hair more than the physics' 0.6: a bot
 *    leaning on a wall stood that hair inside it, and Paper servers sent it back on
 *    every step along the wall.
 * 12. The route finder ends a walk by moving the bot to the middle of the block and
 *    dropping its speed. Only undone where the server keeps pulling the bot back.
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
  attributeFix: Map<string, string> | null;
  /** speeds arrive in blocks per tick (1.21.9+) */
  plainVelocity: boolean;
  /** a tiny sideways speed is dropped as a whole, not per axis (1.21.5+) */
  jointStop: boolean;
}

interface PhysicsLike {
  negligeableVelocity: number;
  playerHalfWidth: number;
  simulatePlayer(state: { vel: { x: number; y: number; z: number } }, world: unknown): unknown;
}

const HALF_WIDTH = Math.fround(0.6) / 2;

/** The game's rule for tiny speeds since 1.21.5. Exported for unit tests. */
export function patchTinySpeeds(physics: PhysicsLike): void {
  const simulate = physics.simulatePlayer;
  physics.negligeableVelocity = 0;
  physics.simulatePlayer = function (state, world) {
    const v = state.vel;
    if (Math.abs(v.y) < 0.003) v.y = 0;
    if (v.x * v.x + v.z * v.z < 9e-6) {
      v.x = 0;
      v.z = 0;
    }
    return simulate.call(physics, state, world);
  };
}

/** What this version needs. Exported for unit tests. */
export function compatInfoFor(version: string): CompatInfo {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mcData = require("minecraft-data")(version) as {
    protocol?: ProtocolTypes;
    attributesArray?: Array<{ resource: string }>;
    supportFeature(name: string): boolean;
    version: { ">="(v: string): boolean };
  } | null;
  if (!mcData) return { tickEnd: false, fullInput: false, entityActionNames: null, attributeFix: null, plainVelocity: false, jointStop: false };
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
  // Checked on real servers for 1.21.5+ (movement speed arrived as "scale"); older 1.21.x unverified.
  if (wire && registry?.length && mcData.version[">="]("1.21.5")) {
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
    attributeFix,
    plainVelocity: mcData.supportFeature("entityVelocityIsLpVec3"),
    jointStop: mcData.version[">="]("1.21.5")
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

/** Two pull-backs over a short way within this time: something checks the movement. */
const PULL_WINDOW_MS = 30_000;
const PULL_DISTANCE = 2;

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
  };

  client.write = (name: string, params: Params) => {
    if (own || !info) return rawWrite(name, params);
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
    if (name === "use_entity" || name === "attack") hitSince = true;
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
      if (!info || !playing()) return;
      if (info.fullInput) {
        const c = state.control;
        const inputs = {
          forward: !!c.forward,
          backward: !!c.back,
          left: !!c.left,
          right: !!c.right,
          jump: !!c.jump,
          shift: !!c.sneak,
          sprint: !!c.sprint
        };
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
      // vanilla yaw is continuous: never jump a full turn against what the server last saw
      let yawDeg = toNotchianYaw(state.yaw);
      if (sentYaw !== null) yawDeg -= Math.round((yawDeg - sentYaw) / 360) * 360;
      sim = {
        yaw: Math.fround(yawDeg),
        pitch: Math.fround(toNotchianPitch(state.pitch)),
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
  const fixAttributes = (packet: { properties?: Array<{ key: string; modifiers?: Array<Record<string, unknown>> }> }) => {
    const fix = info?.attributeFix;
    if (!fix || !Array.isArray(packet?.properties)) return;
    for (const prop of packet.properties) {
      const right = fix.get(String(prop.key));
      if (!right) continue;
      prop.key = right;
      if (right === "minecraft:movement_speed" && Array.isArray(prop.modifiers)) {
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
    client.prependListener("spawn_entity", scaleVelocity);
    const physics = (bot as unknown as { physics?: PhysicsLike }).physics;
    if (physics) physics.playerHalfWidth = HALF_WIDTH;
    if (info?.jointStop && physics) patchTinySpeeds(physics);
    if (typeof bot.clearControlStates === "function") {
      const clear = bot.clearControlStates.bind(bot);
      bot.clearControlStates = () => {
        clear();
        const e = bot.entity;
        if (!handle.stats.careful || !e?.position) return;
        snap = { x: e.position.x, z: e.position.z, vx: e.velocity.x, vz: e.velocity.z };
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
