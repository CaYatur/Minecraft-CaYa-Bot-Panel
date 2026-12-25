import type { Bot } from "mineflayer";
import { goals } from "mineflayer-pathfinder";
import type { Entity } from "prismarine-entity";
import type { BotInstance } from "../../core/BotInstance";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import { inMeleeRange, tryRealisticAttack } from "../combat/realism";
import { runSmartCollectDrops } from "../gather/smartGather";
import { ensureMovement } from "../movement";
import { isBaby, online, sleep, stopIfCancelled } from "../village/common";
import { HUNTABLE } from "./foods";

const WANTED = 3;
const LIMIT_MS = 5 * 60_000;
/** No nearer to it for this long: there is no way there. */
const NO_CLOSER_MS = 6_000;

/** Grown animals only: the young drop nothing. Animals with a name belong to somebody. */
export function nearestPrey(bot: Bot, radius: number, skip: ReadonlySet<number>): Entity | null {
  let best: Entity | null = null;
  let bestD = radius;
  for (const e of Object.values(bot.entities)) {
    if (!e || e === bot.entity || skip.has(e.id) || !HUNTABLE.has(String(e.name ?? "").replace(/^minecraft:/, ""))) continue;
    const d = bot.entity.position.distanceTo(e.position);
    if (d > bestD || isBaby(bot, e) || e.getCustomName?.()) continue;
    best = e;
    bestD = d;
  }
  return best;
}

/** Kill up to three animals nearby and take what they drop. */
export async function runHunt(instance: BotInstance, radius: number, token: TaskToken, report: ProgressFn, swing: { t: number }): Promise<void> {
  const bot = online(instance);
  const start = () => ensureMovement(instance, { mode: "goto", canDig: false, allowPlace: false });
  start(); // also loads the route finder on a bot that has not walked yet
  await instance.combat.equipBestWeapon();
  const cfg = instance.config.combat;
  const started = Date.now();
  const skip = new Set<number>();
  const dead = new Set<number>();
  const onDead = (e: Entity) => {
    dead.add(e.id);
  };
  bot.on("entityDead", onDead);
  let kills = 0;
  let again = false;
  const say = (label: string) => report({ done: kills, total: WANTED, label });

  try {
    while (kills < WANTED && Date.now() - started < LIMIT_MS) {
      stopIfCancelled(token);
      const animal = nearestPrey(bot, radius, skip);
      if (!animal) {
        // just after joining the ground on the way is not there yet: one more try before giving up
        if (kills || again || !skip.size) break;
        again = true;
        skip.clear();
        await sleep(2500);
        continue;
      }
      say(`hunting: ${animal.name}`);
      let nearest = Infinity;
      let nearerAt = Date.now();
      let hit = false;
      try {
        while (!dead.has(animal.id)) {
          stopIfCancelled(token);
          online(instance);
          if (!animal.isValid) break;
          if (inMeleeRange(bot, animal, cfg.reach)) {
            nearerAt = Date.now();
            bot.pathfinder.setGoal(null);
            const res = await tryRealisticAttack(bot, animal, cfg, swing, token);
            if (res.ok) hit = true;
            else if (res.reason === "los") {
              skip.add(animal.id); // behind a fence or a wall
              break;
            }
            await sleep(150);
            continue;
          }
          const d = bot.entity.position.distanceTo(animal.position);
          if (d < nearest - 0.5) {
            nearest = d;
            nearerAt = Date.now();
          } else if (Date.now() - nearerAt > NO_CLOSER_MS) {
            skip.add(animal.id);
            break;
          }
          if (!bot.pathfinder.goal) {
            // it runs after the first hit, so the goal moves with it; no digging up a meadow for a cow
            start();
            bot.pathfinder.setGoal(new goals.GoalFollow(animal, 2), true);
            nearest = d;
          }
          await sleep(150);
        }
      } finally {
        bot.pathfinder.setGoal(null);
      }
      if (dead.has(animal.id) || (hit && !animal.isValid)) {
        kills++;
        skip.add(animal.id);
        await sleep(1100); // the body falls first, then come the drops
        stopIfCancelled(token);
        await runSmartCollectDrops(instance, undefined, 8, token, (p) => say(p.label ?? "picking up"), 12_000);
      }
    }
  } finally {
    bot.removeListener("entityDead", onDead);
  }
  if (!kills) throw new Error(skip.size ? "No way to the animals nearby" : "No hunt animals nearby");
  instance.getLogger().success(`Hunt finished: ${kills} animal${kills > 1 ? "s" : ""}`);
}
