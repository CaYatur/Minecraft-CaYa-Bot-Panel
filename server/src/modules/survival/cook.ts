import type { Block } from "prismarine-block";
import type { BotInstance } from "../../core/BotInstance";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import { bake, fuelsOf, openOven, type Pile } from "../craft/furnace";
import { borrowFurnace } from "../craft/smartCraft";
import { runGoto } from "../movement";
import { online, sleep, stopIfCancelled } from "../village/common";
import { isRawMeat, RAW_TO_COOKED } from "./foods";

/** Cook all raw food the bot carries: in a smoker or furnace nearby, else in its own. */
export async function runCook(instance: BotInstance, token: TaskToken, report: ProgressFn): Promise<void> {
  const bot = online(instance);
  const raw = () => bot.inventory.items().filter((i) => isRawMeat(i.name) && RAW_TO_COOKED[i.name]);
  const total = raw().reduce((n, i) => n + i.count, 0);
  if (!total) throw new Error("No raw meat to cook");
  let cooked = 0;
  const say = (label: string) => report({ done: cooked, total, label });

  say("looking for furnace");
  /** The library's inventory stands still while a window is open: note what there is before. */
  const list = () => {
    const kinds = new Map<number, Pile>();
    for (const i of raw()) kinds.set(i.type, { name: i.name, type: i.type, metadata: i.metadata ?? null, count: (kinds.get(i.type)?.count ?? 0) + i.count });
    return [...kinds.values()].flatMap((k) => Array.from({ length: Math.ceil(k.count / 64) }, (_, n) => ({ ...k, count: Math.min(64, k.count - n * 64) })));
  };
  const near = bot
    .findBlocks({ matching: (b) => b.name === "smoker" || b.name === "furnace" || b.name === "lit_furnace", maxDistance: 32, count: 6 })
    .map((p) => bot.blockAt(p))
    .filter((b): b is Block => b !== null);
  const own = near.length ? null : await borrowFurnace(instance, token, report);
  const ovens = own ? [own.block] : near;
  let why = "";
  try {
    for (const at of ovens) {
      if (!raw().length) break;
      stopIfCancelled(token);
      if (!own) {
        try {
          await runGoto(instance, at.position.x, at.position.y, at.position.z, 2, token, (p) => say(p.label ?? "walking to the furnace"));
        } catch (e) {
          stopIfCancelled(token);
          why = e instanceof Error ? e.message : String(e);
          continue;
        }
      }
      const block = bot.blockAt(at.position);
      if (!block) continue;
      const todo = list();
      const fuels = fuelsOf(bot);
      const oven = await openOven(bot, block, token);
      try {
        const inside = oven.inputItem();
        if (inside && !(isRawMeat(inside.name) && RAW_TO_COOKED[inside.name])) {
          why = "The furnace is in use";
          continue;
        }
        for (const pile of todo) {
          await bake(oven, pile, block.name === "smoker" ? 5_000 : 10_000, fuels, token, (n) => {
            cooked += n;
            say(`cooking ${cooked}/${total}`);
          });
        }
      } finally {
        oven.close();
        await sleep(300); // the inventory comes up to date
      }
    }
  } finally {
    await own?.takeBack();
  }
  stopIfCancelled(token);
  if (!cooked) throw new Error(why || "Nothing was cooked");
  instance.getLogger().success(`Cooked ${cooked} of ${total}`);
}
