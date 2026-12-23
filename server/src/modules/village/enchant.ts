import type { BotInstance } from "../../core/BotInstance";
import { PRIORITY, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import { readEnchants } from "../inventory/enchants";
import { approach, bounded, countOf, GateKeeper, online, sleep, stopIfCancelled } from "./common";

export interface EnchantOpts {
  item: string;
  /** Only take an offer that asks for at least this many levels; 0 = the best one the bot can pay. */
  minLevel: number;
}
interface TableOffer {
  level: number;
}
interface Slot {
  name: string;
  slot: number;
  count: number;
}
interface EnchantWindow {
  slots: Array<Slot | null>;
  enchantments: TableOffer[];
  enchant(choice: number): Promise<Slot>;
  putTargetItem(item: Slot): Promise<void>;
  putLapis(item: Slot): Promise<void>;
  takeTargetItem(): Promise<Slot>;
  close(): void;
}

/** The dearest offer that level, lapis and the wish allow, or the reason there is none. Offer n costs n+1 lapis. */
export function chooseOffer(offers: TableOffer[], level: number, lapis: number, minLevel: number): number | string {
  const real = offers.map((o, i) => ({ i, level: o.level })).filter((o) => o.level > 0);
  if (!real.length) return "The table offers nothing for this item.";
  const good = real.filter((o) => o.level >= minLevel);
  if (!good.length) return `The table offers level ${Math.max(...real.map((o) => o.level))} at most, wanted ${minLevel}. More bookshelves raise it.`;
  const paid = good.filter((o) => o.level <= level && lapis > o.i);
  if (!paid.length) return good.some((o) => o.level <= level) ? "Not enough lapis lazuli." : `Not enough experience: level ${Math.min(...good.map((o) => o.level))} needed, the bot has ${level}.`;
  return paid[paid.length - 1]!.i;
}

export async function runEnchant(inst: BotInstance, opts: EnchantOpts, token: TaskToken, report: ProgressFn): Promise<void> {
  const bot = online(inst);
  const say = (label: string) => report({ done: 0, total: 1, label });
  const plain = (i: Slot | null): i is Slot => Boolean(i) && i!.name === opts.item && !readEnchants(bot.registry, i).length;
  if (!bot.inventory.items().some((i) => plain(i as unknown as Slot))) throw new Error(`No unenchanted ${opts.item} in the inventory.`);
  if (!countOf(bot, "lapis_lazuli")) throw new Error("No lapis lazuli in the inventory.");
  const id = bot.registry.blocksByName.enchanting_table?.id;
  const table = id === undefined ? null : bot.findBlock({ matching: id, maxDistance: 32 });
  if (!table) throw new Error("No enchanting table within 32 blocks.");
  const gates = new GateKeeper(bot);
  try {
    say("walking to the enchanting table");
    const mid = table.position.offset(0.5, 0.4, 0.5);
    if (!(await approach(inst, () => mid, 3.8, token, say))) throw new Error("The enchanting table cannot be reached.");
    await gates.close(inst, token);
    say("enchanting");
    const w = (await bounded(bot.openEnchantmentTable(table), token, 8000, "Opening the table")) as unknown as EnchantWindow;
    try {
      const item = w.slots.find((s, i) => i > 1 && plain(s));
      const lapis = w.slots.filter((s, i) => i > 1 && s?.name === "lapis_lazuli").sort((a, b) => b!.count - a!.count)[0];
      if (!item || !lapis) throw new Error("The item or the lapis lazuli is gone.");
      await bounded(w.putTargetItem(item), token, 5000, "Putting the item in");
      await bounded(w.putLapis(lapis), token, 5000, "Putting the lapis in");
      for (let i = 0; i < 25 && w.enchantments.some((o) => o.level < 0); i++) await sleep(100);
      await sleep(200);
      const pick = chooseOffer(w.enchantments, bot.experience.level, w.slots[1]?.count ?? 0, opts.minLevel);
      if (typeof pick === "string") throw new Error(pick);
      stopIfCancelled(token);
      await sleep(300 + Math.random() * 400);
      const done = await bounded(w.enchant(pick), token, 6000, "Enchanting");
      const got = [done, w.slots[0]].map((i) => readEnchants(bot.registry, i)).find((l) => l.length);
      if (!got) throw new Error("The server did not enchant the item.");
      const text = got.map((e) => `${e.name} ${e.level}`).join(", ");
      inst.getLogger().success(`Enchanted ${opts.item}: ${text}`);
      report({ done: 1, total: 1, label: text });
    } finally {
      // closing gives everything on the table back; taken by hand first in case a server does not
      if (w.slots[0]) await bounded(w.takeTargetItem(), token, 3000, "Taking the item").catch(() => undefined);
      w.close();
      await sleep(400);
    }
  } finally {
    gates.dispose();
  }
}

export function enqueueEnchant(inst: BotInstance, input: Record<string, unknown>, priority: number = PRIORITY.USER) {
  const item = String(input.item ?? "").trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_");
  if (!item) throw new Error("Which item should be enchanted?");
  const n = Math.floor(Number(input.minLevel ?? 0));
  const opts: EnchantOpts = { item, minLevel: Number.isFinite(n) ? Math.min(30, Math.max(0, n)) : 0 };
  return inst.tasks.enqueue({ type: "enchant", label: `enchant ${item}`, priority, params: { ...opts }, requeueOnPreempt: true }, () => (token, report) => runEnchant(inst, opts, token, report));
}
