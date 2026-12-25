import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";

/**
 * Where is a player this bot cannot see? A server shows players only to those who are near, often no
 * farther than 48 blocks. Three things still tell where they are:
 *  - another bot of this panel that sees them, or is that player itself;
 *  - from 1.21.6 on the server, which reports players out of sight for the bar the game shows them on:
 *    up to 332 blocks away their chunk, beyond that only the direction. Whoever sneaks is left out,
 *    and a server can switch all of it off;
 *  - the place where one of the bots saw them last, and the way they were going there.
 */

/** Where a player is said to be, give or take `near` blocks. */
export interface Report {
  x: number;
  z: number;
  near: number;
  /** Only the direction is known: the spot lies somewhere on the way. */
  direction?: boolean;
}

interface Waypoint {
  uuid?: string;
  type?: "empty" | "vec3i" | "chunk" | "azimuth";
  data?: { x: number; y: number; z: number } | { chunkX: number; chunkZ: number } | number;
}

interface World {
  name?: string;
  worldName?: string;
  dimension?: unknown;
  hashedSeed?: unknown;
}

interface Spot {
  x: number;
  z: number;
  at: number;
}

interface Watcher {
  /** the server profile the bot is on */
  server: () => string;
  /** the world it is in there: a server can have several of the same kind */
  world: string;
  /** what the server reports, by player id */
  waypoints: Map<string, Waypoint>;
  /** where a player went out of sight and how fast they were then (blocks in a second), by name */
  seen: Map<string, Spot & { vx: number; vz: number; world: string }>;
  /** when this bot went to look there itself */
  looked: Map<string, number>;
}

/** The bots of this panel that are on a server now. */
const watchers = new Map<Bot, Watcher>();
/** How far ahead to aim when only the direction is known. */
const AIM = 200;
/** After this long a player is no longer where they were. */
const FORGET_MS = 5 * 60_000;
/** For how long a player who went out of sight is taken to have gone on the same way. */
const ON_THE_WAY_MS = 20_000;
/** No faster than this: somebody who flew by is not looked for at the end of the world. */
const RUNNING = 6;

const key = (name: string) => name.toLowerCase();

/** To be called before the bot joins: a player who stands still is reported only once. */
export function installLocator(bot: Bot, server: () => string): void {
  if (watchers.has(bot)) return;
  const own: Watcher = { server, world: "", waypoints: new Map(), seen: new Map(), looked: new Map() };
  watchers.set(bot, own);
  bot.once("end", () => {
    watchers.delete(bot);
  });
  // the two last places of each player, at least a second apart
  const steps = new Map<number, [Spot, Spot]>();
  bot.on("entityMoved", (e: Entity) => {
    if (e.type !== "player" || e === bot.entity) return;
    const at = Date.now();
    const known = steps.get(e.id);
    if (known && at - known[1].at < 1000) return;
    const now = { x: e.position.x, z: e.position.z, at };
    steps.set(e.id, [known?.[1] ?? now, now]);
  });
  bot.on("entityGone", (e: Entity) => {
    const from = steps.get(e.id)?.[0];
    steps.delete(e.id);
    if (e.type !== "player" || !e.username || !e.position || e === bot.entity) return;
    const { x, z } = e.position;
    const at = Date.now();
    const seconds = Math.max(1, (at - (from?.at ?? at)) / 1000);
    const vx = (x - (from?.x ?? x)) / seconds;
    const vz = (z - (from?.z ?? z)) / seconds;
    const slower = Math.min(1, RUNNING / (Math.hypot(vx, vz) || 1));
    own.seen.set(key(e.username), { x, z, at, vx: vx * slower, vz: vz * slower, world: own.world });
  });
  const client = (bot as unknown as { _client: { on(event: string, cb: (p: never) => void): void } })._client;
  client.on("tracked_waypoint", ({ operation, waypoint }: { operation: string; waypoint?: Waypoint }) => {
    if (!waypoint?.uuid) return;
    if (operation === "untrack") own.waypoints.delete(waypoint.uuid);
    else own.waypoints.set(waypoint.uuid, waypoint);
  });
  const enter = (p: World & { worldState?: World }) => {
    const w = p.worldState ?? p;
    own.world = JSON.stringify([w.name ?? w.worldName ?? w.dimension, w.hashedSeed], (_, v) => (typeof v === "bigint" ? String(v) : v));
    own.waypoints.clear(); // the server starts over
  };
  client.on("login", enter);
  client.on("respawn", enter);
}

/** The other bots of this panel in the same world of the same server. */
function mates(bot: Bot): Array<[Bot, Watcher]> {
  const own = watchers.get(bot);
  if (!own) return [];
  return [...watchers].filter(([other, w]) => other !== bot && w.server() === own.server() && w.world === own.world);
}

function seenByOthers(bot: Bot, player: string): Report | null {
  for (const [other] of mates(bot)) {
    const p = key(other.username ?? "") === key(player) ? other.entity?.position : other.players?.[player]?.entity?.position;
    if (p) return { x: p.x, z: p.z, near: 3 };
  }
  return null;
}

function reportedByServer(bot: Bot, player: string): Report | null {
  const id = bot.players[player]?.uuid;
  const w = id ? watchers.get(bot)?.waypoints.get(id) : undefined;
  const here = bot.entity?.position;
  if (!w || !here || w.data === undefined) return null;
  if (typeof w.data === "number") return { x: here.x - Math.sin(w.data) * AIM, z: here.z + Math.cos(w.data) * AIM, near: AIM / 4, direction: true };
  if ("chunkX" in w.data) return { x: w.data.chunkX * 16 + 8, z: w.data.chunkZ * 16 + 8, near: 12 };
  return { x: w.data.x + 0.5, z: w.data.z + 0.5, near: 3 };
}

function lastSeen(bot: Bot, player: string): Report | null {
  const own = watchers.get(bot);
  if (!own) return null;
  const since = Math.max(Date.now() - FORGET_MS, own.looked.get(key(player)) ?? 0);
  const places = [own, ...mates(bot).map(([, w]) => w)].map((w) => w.seen.get(key(player)));
  let last: (typeof places)[number];
  for (const p of places) if (p && p.world === own.world && p.at > (last?.at ?? since)) last = p;
  if (!last) return null;
  const on = Math.min(Date.now() - last.at, ON_THE_WAY_MS) / 1000;
  return { x: last.x + last.vx * on, z: last.z + last.vz * on, near: Math.hypot(last.vx, last.vz) > 1 ? 8 : 3 };
}

/** Where a player is who is out of this bot's sight, as far as anybody knows. */
export function whereabouts(bot: Bot, player: string): Report | null {
  if (!bot.players[player]) return null; // not on the server any more
  return seenByOthers(bot, player) ?? reportedByServer(bot, player) ?? lastSeen(bot, player);
}

/** The bot has been where the player was last seen: that place says nothing any more. */
export function lookedFor(bot: Bot, player: string): void {
  watchers.get(bot)?.looked.set(key(player), Date.now());
}
