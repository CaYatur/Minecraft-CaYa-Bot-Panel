import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { isWaterName } from "../movement/water";

/** The way out for a bot under a roof: ice over a river, the ceiling of a flooded cave, the hull of a ship. */

interface CellLike {
  name: string;
  boundingBox?: string;
}
export type CellAt = (x: number, y: number, z: number) => CellLike | null | undefined;
export interface Cell {
  x: number;
  y: number;
  z: number;
}

const RANGE = 24;
const MAX_CELLS = 6_000;

const wet = (b: CellLike | null | undefined) => Boolean(b) && isWaterName(b!.name);
const open = (b: CellLike | null | undefined) => Boolean(b) && (wet(b) || (b!.boundingBox === "empty" && b!.name !== "lava"));

/** Nothing but swimming straight up leads to air from here? Then there is no roof. */
export function underRoof(at: CellAt, head: Cell): boolean {
  for (let y = head.y; y < head.y + 64; y++) {
    const b = at(head.x, y, head.z);
    if (!wet(b)) return Boolean(b) && !open(b);
  }
  return false;
}

/** Shortest swim to a cell where the head is out of the water, as cells for the feet. Null when there is none. */
export function wayToAir(at: CellAt, feet: Cell): Cell[] | null {
  const key = (c: Cell) => `${c.x},${c.y},${c.z}`;
  const fits = (x: number, y: number, z: number) => open(at(x, y, z)) && open(at(x, y + 1, z));
  const from = new Map<string, Cell | null>([[key(feet), null]]);
  let ring: Cell[] = [feet];
  while (ring.length && from.size < MAX_CELLS) {
    const next: Cell[] = [];
    for (const c of ring) {
      if (!wet(at(c.x, c.y + 1, c.z)) && open(at(c.x, c.y + 1, c.z))) {
        const way: Cell[] = [];
        for (let step: Cell | null = c; step; step = from.get(key(step)) ?? null) way.unshift(step);
        return way;
      }
      for (const [dx, dy, dz] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]] as const) {
        const to = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
        if (Math.abs(to.x - feet.x) > RANGE || Math.abs(to.z - feet.z) > RANGE || Math.abs(to.y - feet.y) > RANGE) continue;
        if (from.has(key(to)) || !fits(to.x, to.y, to.z)) continue;
        from.set(key(to), c);
        next.push(to);
      }
    }
    ring = next;
  }
  return null;
}

/** The farthest cell of the way that a straight swim reaches, so the bot cuts the corners. */
export function aimAlong(at: CellAt, way: Cell[], pos: Cell): Cell {
  let best = way[Math.min(1, way.length - 1)]!;
  for (const c of way.slice(1, 16)) {
    const [tx, ty, tz] = [c.x + 0.5, c.y + 0.1, c.z + 0.5];
    const n = Math.ceil(Math.hypot(tx - pos.x, ty - pos.y, tz - pos.z) * 4);
    for (let i = 1; i <= n; i++)
      for (const [ox, oz] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]] as const)
        for (const oy of [0, 0.9, 1.8]) {
          const k = i / n;
          if (!open(at(Math.floor(pos.x + (tx - pos.x) * k + ox), Math.floor(pos.y + (ty - pos.y) * k + oy), Math.floor(pos.z + (tz - pos.z) * k + oz)))) return best;
        }
    best = c;
  }
  return best;
}

export function cellsOf(bot: Bot): CellAt {
  return (x, y, z) => bot.blockAt(new Vec3(x, y, z), false) as unknown as CellLike | null;
}

export function roofed(bot: Bot): boolean {
  const head = bot.entity.position.offset(0, 1.62, 0).floored();
  const at = cellsOf(bot);
  return wet(at(head.x, head.y, head.z)) && underRoof(at, head);
}

/**
 * Swims out from under a roof. It steers in every tick, after whoever else steers the bot, and lets go
 * when the head is out. Without a way it digs up. Answers whether the bot breathes again.
 */
export function swimOut(bot: Bot, stop: () => boolean, mayDig: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const at = cellsOf(bot);
    let way: Cell[] | null = null;
    let plannedAt = 0;
    let digging = false;
    const end = (ok: boolean) => {
      bot.removeListener("physicsTick", tick);
      bot.removeListener("end", gone);
      if (digging) bot.stopDigging();
      for (const key of ["forward", "jump", "sneak"] as const) bot.setControlState(key, false);
      resolve(ok);
    };
    const gone = () => end(false);
    const tick = () => {
      const p = bot.entity?.position;
      if (!p || stop() || Date.now() - started > 30_000) return end(false);
      const head = p.offset(0, 1.62, 0).floored();
      if (!wet(at(head.x, head.y, head.z))) return end(true);
      if (Date.now() - plannedAt > 700) {
        plannedAt = Date.now();
        way = wayToAir(at, p.floored());
      }
      if (way) {
        const to = aimAlong(at, way, p);
        const [dx, dz] = [to.x + 0.5 - p.x, to.z + 0.5 - p.z];
        const flat = Math.hypot(dx, dz);
        if (flat > 0.1) void bot.look(Math.atan2(-dx, -dz), 0, true);
        bot.setControlState("forward", flat > 0.15);
        bot.setControlState("sprint", false);
        bot.setControlState("jump", to.y + 0.1 > p.y);
        bot.setControlState("sneak", to.y + 0.6 < p.y);
        return;
      }
      bot.setControlState("forward", false);
      bot.setControlState("sneak", false);
      bot.setControlState("jump", true);
      const lid = bot.blockAt(p.offset(0, 2.1, 0));
      if (!mayDig || digging || !lid || open(lid) || !bot.canDigBlock(lid)) return;
      digging = true;
      bot
        .dig(lid, true)
        .catch(() => {})
        .then(() => {
          digging = false;
          plannedAt = 0;
        });
    };
    bot.on("physicsTick", tick);
    bot.once("end", gone);
  });
}
