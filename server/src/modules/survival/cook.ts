import type { Block } from "prismarine-block";
import type { BotInstance } from "../../core/BotInstance";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import { borrowFurnace } from "../craft/smartCraft";
import { runGoto } from "../movement";
import { bounded, online, sleep, stopIfCancelled } from "../village/common";
import { isRawMeat, RAW_TO_COOKED } from "./foods";

/** How many things one piece of this fuel cooks; 0 = no fuel. */
export function burns(name: string): number {
  if (name === "coal" || name === "charcoal") return 8;
  if (name === "coal_block") return 80;
  if (name === "dried_kelp_block") return 20;
  if (name === "blaze_rod") return 12;
  if (/_(log|wood|planks)$/.test(name)) return 1.5;
  return name === "stick" ? 0.5 : 0;
}

interface Oven {
  inputItem(): { name: string; count: number } | null;
  fuelItem(): { name: string; count: number } | null;
  outputItem(): { name: string; count: number } | null;
  putInput(type: number, metadata: number | null, count: number): Promise<void>;
  putFuel(type: number, metadata: number | null, count: number): Promise<void>;
  takeOutput(): Promise<unknown>;
  close(): void;
}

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
    const kinds = new Map<number, { type: number; metadata: number | null; count: number }>();
    for (const i of raw()) kinds.set(i.type, { type: i.type, metadata: i.metadata ?? null, count: (kinds.get(i.type)?.count ?? 0) + i.count });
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
      const fuel = bot.inventory
        .items()
        .filter((i) => burns(i.name))
        .sort((a, b) => Number(burns(b.name) === 8) - Number(burns(a.name) === 8) || burns(b.name) - burns(a.name))[0];
      const oven = (await bounded(bot.openFurnace(block), token, 8_000, "Furnace")) as unknown as Oven;
      try {
        const inside = oven.inputItem();
        if (inside && !(isRawMeat(inside.name) && RAW_TO_COOKED[inside.name])) {
          why = "The furnace is in use";
          continue;
        }
        let hasFuel = Boolean(oven.fuelItem());
        const step = block.name === "smoker" ? 5_000 : 10_000;
        for (const { type, metadata, count } of todo) {
          if (!hasFuel) {
            if (!fuel) throw new Error("No fuel for the furnace");
            await bounded(oven.putFuel(fuel.type, fuel.metadata ?? null, Math.min(64, fuel.count, Math.ceil(total / burns(fuel.name)))), token, 8_000, "Furnace");
            hasFuel = true; // enough for all of it
          }
          await bounded(oven.putInput(type, metadata, count), token, 8_000, "Furnace");
          const before = cooked;
          let changedAt = Date.now();
          while (cooked - before < count) {
            stopIfCancelled(token);
            online(instance);
            const out = oven.outputItem();
            if (out?.count) {
              await bounded(oven.takeOutput(), token, 8_000, "Furnace");
              cooked += out.count;
              changedAt = Date.now();
              say(`cooking ${cooked}/${total}`);
            } else if (Date.now() - changedAt > step * 2.5) throw new Error(oven.fuelItem() ? "The furnace does not cook" : "The fuel ran out");
            else if (!oven.inputItem() && Date.now() - changedAt > step) break; // somebody took it
            await sleep(300);
          }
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
