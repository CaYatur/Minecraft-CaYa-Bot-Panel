import type { Bot } from "mineflayer";

/**
 * Non-finite numbers in the bot's state froze the whole backend (issue #44).
 *
 * A NaN or Infinity position on any entity near the bot made the line-of-sight raycast
 * loop forever: prismarine-world's iterator never reaches its distance limit with a NaN
 * direction. A NaN velocity made prismarine-physics loop while sneaking, a huge one walked
 * millions of blocks per tick, and a NaN yaw got the bot kicked with "Invalid move player
 * packet received". This guard keeps such values out:
 * - raycasts with a non-finite origin, direction or range hit nothing;
 * - look/lookAt ignore non-finite targets;
 * - before each physics step the bot's own velocity, yaw and pitch are checked;
 * - entities whose position turns non-finite are dropped from bot.entities.
 * The first hit of each kind is reported with the last packets received.
 */

export interface StateGuardReport {
  kind: "self" | "entity" | "look" | "raycast";
  detail: string;
  recentPackets: string[];
}

const MAX_SPEED = 20; // blocks per tick; the game caps far lower, elytra/riptide stay under this
const MAX_RANGE = 1024;

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const finiteVec = (v: { x?: unknown; y?: unknown; z?: unknown } | null | undefined): boolean =>
  !!v && finite(v.x) && finite(v.y) && finite(v.z);

const patchedProtos = new WeakSet<object>();
/** whose world it is: the one to be named in the report */
const reporters = new WeakMap<object, (detail: string) => void>();

/** Patch the world class once: every bot shares it, and a dimension change makes a new world. */
function guardRaycast(world: unknown, onBad: (detail: string) => void) {
  if (!world || typeof world !== "object") return;
  reporters.set(world, onBad);
  const proto = Object.getPrototypeOf(world) as { raycast?: (...a: unknown[]) => unknown } | null;
  if (!proto || typeof proto.raycast !== "function" || patchedProtos.has(proto)) return;
  patchedProtos.add(proto);
  const original = proto.raycast;
  proto.raycast = function (this: unknown, from: unknown, direction: unknown, range: unknown, ...rest: unknown[]) {
    const r = Number(range);
    if (!finiteVec(from as never) || !finiteVec(direction as never) || !Number.isFinite(r)) {
      reporters.get(this as object)?.(`raycast from ${fmt(from)} dir ${fmt(direction)} range ${String(range)}`);
      return null;
    }
    return original.call(this, from, direction, Math.min(r, MAX_RANGE), ...rest);
  };
}

function fmt(v: unknown): string {
  if (!v || typeof v !== "object") return String(v);
  const p = v as { x?: number; y?: number; z?: number };
  return `(${p.x}, ${p.y}, ${p.z})`;
}

export function installStateGuard(bot: Bot, report: (r: StateGuardReport) => void): void {
  const recent: string[] = [];
  const client = (bot as unknown as { _client?: { on?: (e: string, cb: (...a: unknown[]) => void) => void } })._client;
  client?.on?.("packet", (_data: unknown, meta: unknown) => {
    const name = (meta as { name?: string })?.name;
    if (!name) return;
    recent.push(name);
    if (recent.length > 30) recent.shift();
  });

  const seen = new Set<string>();
  const once = (kind: StateGuardReport["kind"], detail: string) => {
    if (seen.has(kind)) return;
    seen.add(kind);
    report({ kind, detail, recentPackets: recent.slice() });
  };

  const tryRaycastGuard = () => guardRaycast((bot as unknown as { world?: unknown }).world, (d) => once("raycast", d));
  tryRaycastGuard();

  let lookPatched = false;
  const patchLook = () => {
    if (lookPatched || typeof bot.look !== "function" || typeof bot.lookAt !== "function") return;
    lookPatched = true;
    const look = bot.look.bind(bot);
    const lookAt = bot.lookAt.bind(bot);
    bot.look = (yaw: number, pitch: number, force?: boolean) => {
      if (!finite(yaw) || !finite(pitch)) {
        once("look", `look(${yaw}, ${pitch})`);
        return Promise.resolve();
      }
      return look(yaw, pitch, force);
    };
    bot.lookAt = ((point: { x: number; y: number; z: number }, force?: boolean) => {
      if (!finiteVec(point)) {
        once("look", `lookAt ${fmt(point)}`);
        return Promise.resolve();
      }
      return lookAt(point as never, force);
    }) as Bot["lookAt"];
  };
  patchLook();

  // own state, checked right before mineflayer runs the physics step
  let good = { yaw: 0, pitch: 0 };
  let physicsPatched = false;
  const patchPhysics = () => {
    const physics = (bot as unknown as { physics?: { simulatePlayer?: (...a: unknown[]) => unknown } }).physics;
    if (physicsPatched || !physics || typeof physics.simulatePlayer !== "function") return;
    physicsPatched = true;
    const simulate = physics.simulatePlayer.bind(physics);
    physics.simulatePlayer = (state: unknown, world: unknown) => {
      const s = state as { vel?: { x: number; y: number; z: number; set?: (x: number, y: number, z: number) => void }; yaw?: number; pitch?: number };
      const e = bot.entity;
      const v = s?.vel;
      if (v && (!finiteVec(v) || Math.abs(v.x) > MAX_SPEED || Math.abs(v.y) > MAX_SPEED || Math.abs(v.z) > MAX_SPEED)) {
        once("self", `velocity ${fmt(v)} at ${fmt(e?.position)}`);
        v.x = 0;
        v.y = 0;
        v.z = 0;
        if (e?.velocity) e.velocity.set(0, 0, 0);
      }
      if (s && (!finite(s.yaw) || !finite(s.pitch))) {
        once("self", `yaw ${s.yaw} pitch ${s.pitch} at ${fmt(e?.position)}`);
        s.yaw = good.yaw;
        s.pitch = good.pitch;
        if (e) {
          e.yaw = good.yaw;
          e.pitch = good.pitch;
        }
      } else if (s) {
        good = { yaw: s.yaw!, pitch: s.pitch! };
      }
      return simulate(state, world);
    };
  };
  patchPhysics();

  const checkEntity = (entity: { id?: number; position?: unknown; name?: string; type?: string } | null | undefined) => {
    if (!entity || finiteVec(entity.position as never)) return;
    if (entity === (bot.entity as unknown)) {
      once("self", `own position ${fmt(entity.position)}`);
      return; // mineflayer already skips physics and sends nothing while its own position is not finite
    }
    once("entity", `${entity.name ?? entity.type ?? "entity"} #${entity.id} at ${fmt(entity.position)}`);
    const entities = bot.entities as Record<string, unknown>;
    if (entity.id != null && entities[entity.id] === entity) delete entities[entity.id];
  };
  bot.on("entitySpawn", checkEntity as never);
  bot.on("entityMoved", checkEntity as never);
  bot.on("entityUpdate", checkEntity as never);

  // world, look and physics exist once mineflayer's plugins are in; a dimension change makes a new world
  const late = () => {
    tryRaycastGuard();
    patchLook();
    patchPhysics();
  };
  bot.once("login", late);
  bot.on("spawn", late);
  bot.on("respawn", late);
}
