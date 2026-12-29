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
    if (at(x, y, z)?.name !== "ladder") continue;
    const i = whole.indexOf(step);
    const from = i > 0 ? whole[i - 1]!.hash : i === 0 ? start : "";
    if (!from) continue;
    const [fx, fy, fz] = cellOf(from);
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
  bot.on("physicsTick", () => {
    const step = path[0];
    const e = bot.entity;
    if (!step || !e || !bot.pathfinder?.goal || isParkourLocked(bot)) return;
    const plate = plateToMount(at, e.position, e.onGround, step);
    if (!plate) return;
    void bot.look(Math.atan2(-plate[0], -plate[1]), 0, true);
    bot.setControlState("jump", false);
    bot.setControlState("sprint", false);
    bot.setControlState("forward", true);
  });
}
