import type { BotInstance } from "../../core/BotInstance";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import { withdrawBuildMaterials } from "../build/storage";
import { easeLookAt, entityLookPoint, runGotoPlayer } from "../movement";
import { online, sleep, stopIfCancelled } from "../village/common";
import { aimThrow, dropFrom } from "./drop";

/** Bring things to a player: what the bot carries, and the rest from chests nearby. */
export async function runFetch(inst: BotInstance, wanted: string, count: number, player: string, token: TaskToken, report: ProgressFn): Promise<void> {
  const item = wanted.replace(/^minecraft:/, "").trim().toLowerCase();
  const need = Math.max(1, Math.floor(count) || 1);
  if (!item) throw new Error("Item name required for fetch");
  if (!player) throw new Error("Target player name required for fetch");
  const bot = online(inst);
  // the exact name when there is one, else "log" also means oak_log
  const stacks = () => {
    const all = bot.inventory.items();
    const exact = all.filter((i) => i.name === item);
    return exact.length ? exact : all.filter((i) => i.name.includes(item));
  };
  const have = () => stacks().reduce((n, i) => n + i.count, 0);

  report({ done: 0, total: 3, label: "prepare" });
  if (have() < need && bot.registry.itemsByName[item]) {
    try {
      await withdrawBuildMaterials(inst, [item], need - have(), token, (label) => report({ done: 0, total: 3, label }));
    } catch {
      /* the count below tells */
    }
    stopIfCancelled(token);
  }
  if (have() < need) throw new Error(`Not enough ${item} in inventory (${have()}/${need}) and none in the chests nearby. Mine or craft it first.`);

  report({ done: 1, total: 3, label: "goto player" });
  await runGotoPlayer(inst, player, 2, token, report);
  stopIfCancelled(token);
  report({ done: 2, total: 3, label: "drop" });
  const them = bot.players[player]?.entity;
  if (them) await easeLookAt(bot, entityLookPoint(them), 30, 10).catch(() => undefined);
  if (them) await aimThrow(bot, them.position).catch(() => undefined);
  let left = need;
  while (left > 0) {
    stopIfCancelled(token);
    const stack = stacks()[0];
    if (!stack) throw new Error(`Item disappeared: ${item}`);
    const n = Math.min(left, stack.count);
    try {
      await dropFrom(bot, stack, n);
    } catch (e) {
      throw new Error(`Toss failed: ${e instanceof Error ? e.message : e}`);
    }
    left -= n;
    await sleep(100);
  }
  report({ done: 3, total: 3, label: "getir bitti" });
}
