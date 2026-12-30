import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { isParkourLocked } from "./parkour";

/**
 * Getting onto a ladder from beside its plate, and off its top onto a block one higher. The walker aims at
 * the top edge of the plate, which cannot be reached from the side, and takes the last rung for reached
 * while the bot still hangs a block below it: it let go of all keys and slid down the whole ladder, again and again.
 */

type Block = NonNullable<ReturnType<Bot["blockAt"]>>;
type Look = (x: number, y: number, z: number) => Block | null;
type Cell = readonly [x: number, y: number, z: number];
export interface LadderStep {
  x: number;
  y: number;
  z: number;
  hash: string;
  toBreak: unknown[];
  toPlace: unknown[];
}

const cellOf = (hash: string) => hash.split(",").map(Number) as unknown as Cell;
const propsOf = (b: Block) => b.getProperties() as { facing?: string; open?: unknown };
/** from the ladder's plate into its cell */
const AWAY: Record<string, readonly [x: number, z: number]> = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };

/** Onto a ladder: through the middle of its cell, past the plate. `path` may have lost its first steps, `whole` has them. */
export function aimOntoLadders(path: LadderStep[], whole: LadderStep[], start: string, at: Look): void {
  for (const step of path) {
    const [x, y, z] = cellOf(step.hash);
    const own = at(x, y, z);
    if (own?.name !== "ladder" && !own?.name.endsWith("trapdoor")) continue;
    const i = whole.indexOf(step);
    const from = i > 0 ? whole[i - 1]!.hash : i === 0 ? start : "";
    if (!from) continue;
    const [fx, fy, fz] = cellOf(from);
    if (own.name !== "ladder") {
      // a shut hatch on the way up: nobody comes to stand on it, it is open by then
      if (fx === x && fz === z && fy < y) Object.assign(step, { x: x + 0.5, y, z: z + 0.5 });
      continue;
    }
    if ((fx === x && fz === z) || at(fx, fy, fz)?.name === "ladder" || at(fx, fy - 1, fz)?.name === "ladder") continue;
    step.x = x + 0.5;
    step.z = z + 0.5;
    // (from below it has to be up at the ladder before it can climb)
    step.y = fy < y ? y + 0.97 : y;
  }
}

/** The height of a ladder's upper end over a cell of it, and the way to its plate; an open trapdoor on top is climbed too. */
function topOf(at: Look, x: number, y: number, z: number): { y: number; plate: readonly [number, number] } | null {
  const first = at(x, y, z);
  const facing = first?.name === "ladder" ? propsOf(first).facing : undefined;
  const away = facing && AWAY[facing];
  if (!away) return null;
  let top = y;
  while (at(x, top + 1, z)?.name === "ladder") top++;
  const over = at(x, top + 1, z);
  if (over?.name.endsWith("trapdoor") && String(propsOf(over).open) === "true" && propsOf(over).facing === facing) return null;
  return { y: top + 1, plate: [-away[0], -away[1]] };
}

/** Where to press to get on top of the plate, when the next step is a hop up from there; null: nothing to do. */
export function plateToMount(at: Look, p: Vec3, onGround: boolean, step: LadderStep): readonly [number, number] | null {
  if (step.toBreak.length || step.toPlace.length) return null;
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  const [sx, sy, sz] = cellOf(step.hash);
  if (Math.max(Math.abs(sx - x), Math.abs(sz - z)) !== 1) return null;
  const y = Math.floor(p.y);
  const top = topOf(at, x, y, z) ?? topOf(at, x, y - 1, z);
  if (!top || sy !== top.y + 1 || (onGround && p.y > top.y - 0.01)) return null;
  return top.plate;
}

/**
 * Straight down a ladder there is nothing to press. The walker pushed on toward the middle it was a hundredth of a
 * block past, against the plate, and that is how one climbs: in a narrow shaft it bobbed there for seconds.
 */
export function slidesDown(at: Look, p: Vec3, onGround: boolean, step: LadderStep): boolean {
  if (onGround || step.toBreak.length || step.toPlace.length) return false;
  const [sx, sy, sz] = cellOf(step.hash);
  if (Math.floor(p.x) !== sx || Math.floor(p.z) !== sz || sy >= Math.floor(p.y)) return false;
  if (Math.abs(p.x - sx - 0.5) > 0.2 || Math.abs(p.z - sz - 0.5) > 0.2) return false;
  return at(sx, Math.floor(p.y), sz)?.name === "ladder" || at(sx, Math.floor(p.y) - 1, sz)?.name === "ladder";
}

/** The way leads straight down, and the bot stands on the thin edge of a ladder or of the hatch that opened under it: the way to the middle; 0, 0 = there it is.
 * With the ladder on one side and the open hatch on the other there is a hand's breadth of air more than the bot is wide. */
export function offTheEdge(at: Look, p: Vec3, onGround: boolean, step: LadderStep): readonly [number, number] | null {
  if (!onGround || step.toBreak.length || step.toPlace.length) return null;
  const [sx, sy, sz] = cellOf(step.hash);
  const y = Math.floor(p.y - 0.01);
  if (Math.floor(p.x) !== sx || Math.floor(p.z) !== sz || sy > y) return null;
  const under = at(sx, y, sz);
  if (under?.name !== "ladder" && !(under?.name.endsWith("trapdoor") && String(propsOf(under).open) === "true")) return null;
  const way = [sx + 0.5 - p.x, sz + 0.5 - p.z] as const;
  return Math.max(Math.abs(way[0]), Math.abs(way[1])) < 0.013 ? [0, 0] : way;
}

/** On a ladder without a key, about to dig or to build from there: it would slide down, and off its lower end. */
export function mustCling(at: Look, p: Vec3, onGround: boolean, step: LadderStep): boolean {
  if (onGround || !step.toBreak.length || step.toPlace.length) return false;
  return at(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))?.name === "ladder";
}

const installed = new WeakSet<Bot>();

export function installLadderAssist(bot: Bot): void {
  if (installed.has(bot)) return;
  installed.add(bot);
  const at: Look = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
  let path: LadderStep[] = [];
  bot.on("path_update" as never, ((r: { path?: LadderStep[]; whole?: LadderStep[]; start?: string }) => {
    path = r.path ?? [];
    aimOntoLadders(path, r.whole ?? path, r.start ?? "", at);
  }) as never);
  const over = () => {
    path = [];
  };
  for (const ev of ["path_reset", "path_stop", "goal_updated", "goal_reached"]) bot.on(ev as never, over as never);
  let clings = false;
  bot.on("physicsTick", () => {
    const step = path[0];
    const e = bot.entity;
    const cling = Boolean(step && e && bot.pathfinder?.goal) && !isParkourLocked(bot) && mustCling(at, e.position, e.onGround, step!) && !(["forward", "back", "jump"] as const).some((k) => bot.getControlState(k));
    if (cling || clings) bot.setControlState("sneak", cling);
    clings = cling;
    if (!step || !e || !bot.pathfinder?.goal || isParkourLocked(bot)) return;
    const edge = offTheEdge(at, e.position, e.onGround, step);
    if (slidesDown(at, e.position, e.onGround, step) || (edge && !edge[0] && !edge[1])) {
      for (const key of ["forward", "sprint", "jump"] as const) bot.setControlState(key, false);
      return;
    }
    const plate = plateToMount(at, e.position, e.onGround, step) ?? edge;
    if (!plate) return;
    void bot.look(Math.atan2(-plate[0], -plate[1]), 0, true);
    bot.setControlState("jump", false);
    bot.setControlState("sprint", false);
    bot.setControlState("forward", true);
  });
}
