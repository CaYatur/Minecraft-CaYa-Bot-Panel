import type { Entity } from "prismarine-entity";
import { goals } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";

/** What a player does with the feet between two blows, and with a shield and a bow. Pure parts. */

interface Body {
  position: Vec3;
  width?: number;
  height?: number;
}

const DEG = Math.PI / 180;

export function hitbox(e: Body): { min: Vec3; max: Vec3 } {
  const r = (e.width ?? 0.6) / 2;
  return { min: e.position.offset(-r, 0, -r), max: e.position.offset(r, e.height ?? 1.8, r) };
}

/** Where to aim: the height of the eye as far as the body reaches it, in the middle of the body. */
export function bestAim(eye: Vec3, e: Body): Vec3 {
  const h = e.height ?? 1.8;
  const y = Math.max(e.position.y + Math.min(0.15, h / 2), Math.min(e.position.y + h * 0.9, eye.y));
  return new Vec3(e.position.x, y, e.position.z);
}

/** How far the look from the eye through that point goes before it meets the body; Infinity past it. */
export function rayToBody(eye: Vec3, to: Vec3, e: Body): number {
  const { min, max } = hitbox(e);
  const way = to.minus(eye);
  const length = way.norm();
  if (length < 1e-6) return 0;
  let near = 0;
  let far = Infinity;
  for (const k of ["x", "y", "z"] as const) {
    const d = way[k] / length;
    if (Math.abs(d) < 1e-9) {
      if (eye[k] < min[k] || eye[k] > max[k]) return Infinity;
      continue;
    }
    const a = (min[k] - eye[k]) / d;
    const b = (max[k] - eye[k]) / d;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? near : Infinity;
}

const bare = (e: { name?: string; displayName?: string }) => String(e.name ?? e.displayName ?? "").replace(/^minecraft:/, "").toLowerCase();

/** Feet to feet: far enough that the mob cannot reach the bot, near enough for the sword. */
export function standOff(e: Entity): number {
  const name = bare(e);
  // its fuse starts at three blocks
  if (name === "creeper") return 3.2;
  if (SHOOTERS.has(name)) return 2;
  return Math.min(2.85, 2.55 + ((e.width ?? 0.6) - 0.6) / 2);
}

/** Those that shoot after drawing a weapon, which the others can see. */
const SHOOTERS = new Set(["skeleton", "stray", "bogged", "parched", "pillager", "illusioner"]);
/** Those no sword reaches while they stay in the air, or that are best met from afar. */
const FLIERS = new Set(["ghast", "phantom", "blaze", "breeze", "ender_dragon", "wither"]);

export const isShooter = (e: Entity) => SHOOTERS.has(bare(e));
export const isFlier = (e: Entity) => FLIERS.has(bare(e));
export const isCreeper = (e: Entity) => bare(e) === "creeper";

const meta = (e: Entity, i: number): unknown => (e.metadata as unknown as Record<number, unknown> | undefined)?.[i];

/**
 * Where a version keeps the two signs in the data of an entity: "hand in use" of the living ones, and the
 * fuse of a creeper (two places on is "lit by hand"). They moved with every field the game added before them.
 */
const PLACES: ReadonlyArray<{ since: number; hand: number; fuse: number }> = [
  { since: 17, hand: 8, fuse: 16 },
  { since: 15, hand: 7, fuse: 15 },
  { since: 14, hand: 7, fuse: 14 },
  { since: 10, hand: 6, fuse: 12 },
  { since: 9, hand: 5, fuse: 11 },
  { since: 0, hand: -1, fuse: 16 }
];

function places(version: string): { hand: number; fuse: number } {
  const [major = 1, minor = 0] = version.split(".").map(Number);
  return major > 1 ? PLACES[0]! : (PLACES.find((p) => minor >= p.since) ?? PLACES[0]!);
}

/** The mob holds a bow drawn or a crossbow (1.8 does not tell). */
export function isDrawing(e: Entity, version: string): boolean {
  const v = meta(e, places(version).hand);
  return typeof v === "number" && (v & 1) === 1;
}

/** The fuse of a creeper burns. */
export function isSwelling(e: Entity, version: string): boolean {
  if (!isCreeper(e)) return false;
  const { fuse } = places(version);
  const lit = meta(e, fuse + 2);
  return meta(e, fuse) === 1 || lit === true || lit === 1;
}

/**
 * Which way to step among several enemies: away from each that is near, more from the nearer ones.
 * pull is what the one that is being fought asks for (towards it, away from it, or nothing).
 */
export function wayOut(me: Vec3, others: readonly Vec3[], pull: { x: number; z: number }, room = 3.2): { x: number; z: number } | null {
  let { x, z } = pull;
  for (const o of others) {
    const dx = me.x - o.x;
    const dz = me.z - o.z;
    const d = Math.hypot(dx, dz);
    if (d >= room || d < 0.01) continue;
    const push = Math.min(1.6, (room - d) * 1.4);
    x += (dx / d) * push;
    z += (dz / d) * push;
  }
  const n = Math.hypot(x, z);
  return n < 0.35 ? null : { x: x / n, z: z / n };
}

/** The keys that walk that way while the eyes stay on the enemy. */
export function keysFor(yaw: number, way: { x: number; z: number } | null): { forward: boolean; back: boolean; left: boolean; right: boolean } {
  if (!way) return { forward: false, back: false, left: false, right: false };
  const ahead = -Math.sin(yaw) * way.x - Math.cos(yaw) * way.z;
  const aside = Math.cos(yaw) * way.x - Math.sin(yaw) * way.z; // to the right
  return { forward: ahead > 0.38, back: ahead < -0.38, right: aside > 0.38, left: aside < -0.38 };
}

export const eyeOf = (e: Entity) => e.position.offset(0, (e.height ?? 1.8) * 0.85, 0);

/** The angle between where it looks and the middle of the other one, in radians. */
export function offAim(from: Entity, to: Entity): number {
  const d = to.position.offset(0, (to.height ?? 1.8) / 2, 0).minus(eyeOf(from));
  const n = d.norm();
  if (n < 0.01) return 0;
  const look = new Vec3(-Math.sin(from.yaw) * Math.cos(from.pitch), Math.sin(from.pitch), -Math.cos(from.yaw) * Math.cos(from.pitch));
  return Math.acos(Math.max(-1, Math.min(1, look.dot(d) / n)));
}

/** Has it been teleported since the bot looked last? In the seconds of a chase it may as well have run there. */
export function wasTeleported(blocks: number, ms: number): boolean {
  return blocks >= 8 + (Math.max(0, ms) / 1000) * 12;
}

type LookAt = (x: number, y: number, z: number) => { name: string; boundingBox: string } | null | undefined;
const BAD = /lava|fire|magma|cactus|berry|powder_snow|wither_rose|campfire|web|water/;

/** Is there ground to step on in that direction, at most one block lower, with nothing that hurts? */
export function safeStep(at: LookAt, from: Vec3, dx: number, dz: number, reach = 1.2): boolean {
  const y = Math.floor(from.y + 0.01);
  for (let d = 0.6; d <= reach + 0.001; d += 0.6) {
    const x = Math.floor(from.x + dx * d);
    const z = Math.floor(from.z + dz * d);
    const feet = at(x, y, z);
    const head = at(x, y + 1, z);
    if (!feet || !head || feet.boundingBox !== "empty" || head.boundingBox !== "empty" || BAD.test(feet.name)) return false;
    const below = at(x, y - 1, z);
    if (!below || BAD.test(below.name)) return false;
    if (below.boundingBox === "empty") {
      const deeper = at(x, y - 2, z);
      if (!deeper || deeper.boundingBox === "empty" || BAD.test(deeper.name)) return false;
    }
  }
  return true;
}

const ARROW_SPEED = 3; // blocks a tick, bow fully drawn
const DRAG = 0.99;
const GRAVITY = 0.05;

/** The height an arrow has after that way, shot at this angle, and the ticks it takes. */
function flight(pitch: number, ground: number): { y: number; ticks: number } | null {
  let vx = Math.cos(pitch) * ARROW_SPEED;
  let vy = Math.sin(pitch) * ARROW_SPEED;
  let x = 0;
  let y = 0;
  for (let t = 0; t < 80; t++) {
    if (x + vx >= ground) {
      const part = (ground - x) / vx;
      return { y: y + vy * part, ticks: t + part };
    }
    x += vx;
    y += vy;
    vx *= DRAG;
    vy = vy * DRAG - GRAVITY;
  }
  return null;
}

/** Yaw and pitch (the way mineflayer counts them) to hit a moving body; null when it is out of range. */
export function aimBow(eye: Vec3, e: Body, velocity: { x: number; y: number; z: number }): { yaw: number; pitch: number } | null {
  const centre = e.position.offset(0, (e.height ?? 1.8) * 0.6, 0);
  let ticks = eye.distanceTo(centre) / ARROW_SPEED;
  let answer: { yaw: number; pitch: number } | null = null;
  for (let i = 0; i < 4; i++) {
    const to = centre.offset(velocity.x * ticks, velocity.y * ticks, velocity.z * ticks);
    const dx = to.x - eye.x;
    const dz = to.z - eye.z;
    const dy = to.y - eye.y;
    const ground = Math.max(0.01, Math.hypot(dx, dz));
    let lo = -89 * DEG;
    let hi = 45 * DEG;
    const top = flight(hi, ground);
    if (!top || top.y < dy) return null;
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2;
      const f = flight(mid, ground);
      if (f && f.y >= dy) hi = mid;
      else lo = mid;
    }
    answer = { yaw: Math.atan2(-dx, -dz), pitch: hi };
    ticks = flight(hi, ground)?.ticks ?? ticks;
  }
  return answer;
}

/** Anywhere far enough from all of them. */
export class GoalAway extends goals.Goal {
  constructor(private readonly threats: ReadonlyArray<{ x: number; z: number }>, private readonly far: number) {
    super();
  }

  private nearest(node: { x: number; z: number }): number {
    let best = Infinity;
    for (const t of this.threats) best = Math.min(best, Math.hypot(node.x + 0.5 - t.x, node.z + 0.5 - t.z));
    return best;
  }

  heuristic(node: { x: number; y: number; z: number }): number {
    return Math.max(0, this.far - this.nearest(node));
  }

  isEnd(node: { x: number; y: number; z: number }): boolean {
    return this.nearest(node) >= this.far;
  }

  hasChanged(): boolean {
    return false;
  }

  isValid(): boolean {
    return true;
  }
}
