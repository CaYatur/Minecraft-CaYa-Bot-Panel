import type { Bot } from "mineflayer";
import type { Movements } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { isParkourLocked } from "./parkour";

/**
 * Scaffolding is a floor from above and air from everywhere else: the jump key lifts whoever is inside, the
 * sneak key lets them down. To the route finder it was a wall.
 */
export function walkThroughScaffolding(movements: Movements, id: number | undefined): void {
  if (id === undefined) return;
  movements.climbables.add(id);
}

type Step = { x: number; y: number; z: number; toBreak: unknown[]; toPlace: unknown[] };

/** The key for the next step inside scaffolding; null: walk as anywhere else. */
export function scaffoldingKey(isScaffolding: (x: number, y: number, z: number) => boolean, p: { x: number; y: number; z: number }, step: Step): "jump" | "sneak" | null {
  if (step.toBreak.length || step.toPlace.length) return null;
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  if (Math.floor(step.x) !== x || Math.floor(step.z) !== z) return null;
  if (step.y > p.y + 0.01) return isScaffolding(x, Math.floor(p.y), z) ? "jump" : null;
  return step.y < p.y - 0.01 && isScaffolding(x, Math.floor(p.y - 0.01), z) ? "sneak" : null;
}

const installed = new WeakSet<Bot>();

export function installScaffoldingAssist(bot: Bot): void {
  if (installed.has(bot)) return;
  installed.add(bot);
  const isScaffolding = (x: number, y: number, z: number) => bot.blockAt(new Vec3(x, y, z), false)?.name === "scaffolding";
  let path: Step[] = [];
  let sneaks = false;
  const over = () => {
    path = [];
  };
  bot.on("path_update" as never, ((r: { path?: Step[] }) => {
    path = r.path ?? [];
  }) as never);
  for (const ev of ["path_reset", "path_stop", "goal_updated", "goal_reached"]) bot.on(ev as never, over as never);
  bot.on("physicsTick", () => {
    const step = path[0];
    const key = step && bot.entity && bot.pathfinder?.goal && !isParkourLocked(bot) ? scaffoldingKey(isScaffolding, bot.entity.position, step) : null;
    if (key === "sneak" || sneaks) bot.setControlState("sneak", key === "sneak");
    sneaks = key === "sneak";
    if (!key) return;
    for (const k of ["forward", "sprint"] as const) bot.setControlState(k, false);
    bot.setControlState("jump", key === "jump");
  });
}
