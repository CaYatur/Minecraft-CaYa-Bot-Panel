import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import type { BotInstance } from "../../core/BotInstance";
import { PRIORITY, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import { readEnchants } from "../inventory/enchants";
import { bounded, GateKeeper, isBaby, online, sleep, stopIfCancelled } from "./common";

const PROFESSIONS = ["none", "armorer", "butcher", "cartographer", "cleric", "farmer", "fisherman", "fletcher", "leatherworker", "librarian", "mason", "nitwit", "shepherd", "toolsmith", "weaponsmith"];

export interface Offer {
  index: number;
  give: Array<{ name: string; count: number }>;
  get: { name: string; count: number; detail?: string };
  left: number;
}
export interface KnownVillager {
  id: number;
  profession: string;
  x: number;
  y: number;
  z: number;
  seen: number;
  offers: Offer[];
}
export interface TradeOpts {
  /** Item to receive, item to hand over, or a villager and offer number. Nothing: only look. */
  get: string;
  give: string;
  villager: number | null;
  offer: number | null;
  /** Trades to make; 0 = as many as possible. */
  count: number;
  /** Highest price in the first item; 0 = any. */
  maxPrice: number;
  radius: number;
}

interface RawItem {
  name: string;
  displayName?: string;
  count: number;
  type: number;
}
interface RawTrade {
  inputItem1: RawItem;
  inputItem2?: RawItem;
  hasItem2: boolean;
  outputItem: RawItem;
  tradeDisabled: boolean;
  nbTradeUses: number;
  maximumNbTradeUses: number;
  realPrice: number;
}
interface VillagerWindow {
  slots: Array<{ type: number; count: number } | null>;
  selectedTrade: RawTrade | null;
  selectedItem: unknown;
  inventoryStart: number;
  inventoryEnd: number;
  trades: RawTrade[];
  trade(index: number, count: number): Promise<void>;
  count(type: number, metadata: number | null): number;
  emptySlotCount(): number;
  close(): void;
}

const memory = new WeakMap<Bot, Map<number, KnownVillager>>();
/** What the bot saw at villagers since it connected. */
export function knownVillagers(bot: Bot): KnownVillager[] {
  return [...(memory.get(bot)?.values() ?? [])].sort((a, b) => a.id - b.id);
}

/** Jobs before 1.14, by number. */
const OLD_JOBS = ["farmer", "librarian", "cleric", "blacksmith", "butcher", "nitwit"];

/** A villager without a job never sends its data: that is the default the server leaves out. */
export function professionOf(e: { metadata?: unknown }, bot?: Pick<Bot, "registry">): string {
  const from = (v: string) => (bot?.registry as { version?: { ">="?: (v: string) => boolean } } | undefined)?.version?.[">="]?.(v) ?? true;
  if (!from("1.14")) return OLD_JOBS[Number((e.metadata as unknown[] | undefined)?.[from("1.10") ? 13 : from("1.9") ? 12 : 16] ?? 0)] ?? "farmer";
  const data = (e.metadata as unknown[] | undefined)?.find((m) => m && typeof m === "object" && "villagerProfession" in m) as { villagerProfession: number } | undefined;
  return data ? (PROFESSIONS[data.villagerProfession] ?? "villager") : "none";
}

export function wanted(offer: Offer, o: Pick<TradeOpts, "get" | "give" | "offer" | "maxPrice">): boolean {
  if (offer.left <= 0) return false;
  if (o.maxPrice > 0 && (offer.give[0]?.count ?? 0) > o.maxPrice) return false;
  if (o.offer !== null) return offer.index === o.offer;
  if (o.get && offer.get.name !== o.get) return false;
  if (o.give && !offer.give.some((g) => g.name === o.give)) return false;
  return Boolean(o.get || o.give);
}

function readOffers(bot: Bot, w: VillagerWindow): Offer[] {
  return w.trades.map((t, index) => {
    const extra = readEnchants(bot.registry, t.outputItem)
      .map((e) => `${e.name} ${e.level}`)
      .join(", ");
    return {
      index,
      give: [{ name: t.inputItem1.name, count: t.realPrice }, ...(t.hasItem2 && t.inputItem2 ? [{ name: t.inputItem2.name, count: t.inputItem2.count }] : [])],
      get: { name: t.outputItem.name, count: t.outputItem.count, ...(extra ? { detail: extra } : {}) },
      left: t.tradeDisabled ? 0 : Math.max(0, t.maximumNbTradeUses - t.nbTradeUses)
    };
  });
}

const until = async (ok: () => boolean, ms: number, token: TaskToken): Promise<boolean> => {
  for (const end = Date.now() + ms; !ok(); await sleep(40)) {
    stopIfCancelled(token);
    if (Date.now() > end) return false;
  }
  return true;
};

/**
 * One trade, from 1.14 on: the server lays out the price once an offer is picked. The library waits for updates that
 * do not come when the counter shows another offer after the trade, so each step here checks the slots instead.
 */
async function tradeOnce(bot: Bot, w: VillagerWindow, index: number, token: TaskToken): Promise<void> {
  const t = w.trades[index]!;
  const own = bot as unknown as { supportFeature(f: string): boolean; putSelectedItemRange(a: number, b: number, w: unknown, slot: null): Promise<void> };
  if (!own.supportFeature("selectingTradeMovesItems")) return bounded(w.trade(index, 1), token, 8000, "Trading");
  const laid = () =>
    w.slots[2]?.type === t.outputItem.type &&
    w.slots[0]?.type === t.inputItem1.type &&
    w.slots[0].count >= t.realPrice &&
    (!t.hasItem2 || (w.slots[1]?.type === t.inputItem2!.type && w.slots[1].count >= t.inputItem2!.count));
  if (w.selectedTrade !== t || !laid()) {
    w.selectedTrade = t;
    bot._client.write("select_trade", { slot: index });
    if (!(await until(laid, 3000, token))) throw new Error("The villager did not accept the price.");
  }
  await sleep(60); // the last slot of the same answer
  const paid = w.slots[0]!.count;
  let failed: unknown;
  let taken = false;
  bot.clickWindow(2, 0, 0).then(
    () => (taken = true),
    (e) => (failed = e)
  );
  // before 1.17 the server only confirms the click, and the client works out what is left on the counter
  const silent = !own.supportFeature("setSlotAsTransaction");
  const gone = await until(() => Boolean(failed) || (silent ? taken : (w.slots[0]?.count ?? 0) < paid), 4000, token);
  if (silent && gone && !failed) {
    const pay = (slot: number, price: number) => {
      const lying = w.slots[slot];
      if (!lying) return 0;
      lying.count -= price;
      if (lying.count <= 0) w.slots[slot] = null;
      return Math.max(0, lying.count);
    };
    const first = pay(0, t.realPrice) >= t.realPrice;
    const second = !t.hasItem2 || pay(1, t.inputItem2!.count) >= t.inputItem2!.count;
    // the next one lies ready when the rest still covers the price
    if (first && second && t.nbTradeUses + 1 < t.maximumNbTradeUses) w.slots[2] = Object.assign(Object.create(Object.getPrototypeOf(t.outputItem)), t.outputItem, { slot: 2 });
    else w.slots[2] = null;
  }
  if (failed || !gone) throw new Error("The server refused the trade.");
  t.nbTradeUses++;
  if (t.nbTradeUses >= t.maximumNbTradeUses) t.tradeDisabled = true;
  if (w.selectedItem) await bounded(own.putSelectedItemRange(w.inventoryStart, w.inventoryEnd, w, null), token, 4000, "Taking the goods");
}

/** Puts what is left on the counter back, so the next offer starts empty. */
async function clearCounter(bot: Bot, w: VillagerWindow, token: TaskToken): Promise<void> {
  for (const slot of [0, 1]) {
    if (!w.slots[slot]) continue;
    bot.clickWindow(slot, 0, 1).catch(() => undefined);
    await until(() => !w.slots[slot], 1500, token);
  }
  w.selectedTrade = null;
  await sleep(150);
}

export async function runTrade(inst: BotInstance, opts: TradeOpts, state: { made: number }, token: TaskToken, report: ProgressFn): Promise<void> {
  const bot = online(inst);
  const looking = !opts.get && !opts.give && opts.offer === null;
  const say = (label: string) => report({ done: state.made, total: opts.count, label });
  const book = memory.get(bot) ?? new Map<number, KnownVillager>();
  memory.set(bot, book);
  const keep = inst.config.inventory.keepItems;
  const gates = new GateKeeper(bot);
  let visited = 0;
  let seen = 0;
  let why = "";
  const todo = Object.values(bot.entities)
    .filter((e) => e.name === "villager" && e.isValid && e.position.distanceTo(bot.entity.position) <= opts.radius)
    .filter((e) => (opts.villager === null ? !isBaby(bot, e) && !["none", "nitwit"].includes(professionOf(e, bot)) : e.id === opts.villager))
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
  if (!todo.length) throw new Error(opts.villager === null ? `No villager with a job within ${opts.radius} blocks.` : "This villager is no longer nearby.");

  const visit = async (e: Entity): Promise<void> => {
    say(`walking to a ${professionOf(e, bot)}`);
    if (!(await gates.arrive(inst, () => (e.isValid ? e.position : null), 3, token, say))) {
      why ||= "A villager could not be reached.";
      return;
    }
    visited++;
    let w: VillagerWindow;
    const client = bot._client as unknown as { listeners(e: string): Array<(...a: unknown[]) => void>; removeListener(e: string, f: (...a: unknown[]) => void): void };
    const channels = ["trade_list", "minecraft:trader_list", "MC|TrList"];
    const before = channels.map((c) => new Set(client.listeners(c)));
    try {
      w = (await bounded(bot.openVillager(e as never), token, 6000, "Talking to the villager")) as unknown as VillagerWindow;
    } catch (err) {
      stopIfCancelled(token);
      // the library's listener stays behind and would garble the offers of the next villager
      channels.forEach((c, i) => client.listeners(c).forEach((f) => before[i]!.has(f) || client.removeListener(c, f)));
      why ||= err instanceof Error ? err.message : String(err); // asleep, or busy with someone else
      if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
      return;
    }
    const remember = () =>
      book.set(e.id, {
        id: e.id,
        profession: professionOf(e, bot),
        x: Math.floor(e.position.x),
        y: Math.floor(e.position.y),
        z: Math.floor(e.position.z),
        seen: Date.now(),
        offers: readOffers(bot, w)
      });
    try {
      remember();
      seen++;
      if (looking) return void (await sleep(300));
      for (const first of readOffers(bot, w)) {
        if (!wanted(first, opts)) continue;
        for (;;) {
          stopIfCancelled(token);
          if (opts.count && state.made >= opts.count) return;
          const now = readOffers(bot, w)[first.index]!;
          const raw = w.trades[first.index]!;
          if (!wanted(now, opts)) break;
          const guarded = now.give.find((g) => g.name !== "emerald" && keep.includes(g.name));
          if (guarded) {
            why = `${guarded.name} is on the bot's protected list.`;
            break;
          }
          const own = (type: number) => w.count(type, null) + [0, 1].reduce((n, s) => n + (w.slots[s]?.type === type ? w.slots[s]!.count : 0), 0);
          const has = [own(raw.inputItem1.type), raw.hasItem2 && raw.inputItem2 ? own(raw.inputItem2.type) : Infinity];
          const short = now.give.find((g, i) => has[i]! < g.count);
          if (short) {
            why = `Not enough ${short.name}: ${short.count} needed.`;
            break;
          }
          if (w.emptySlotCount() < 1) throw new Error("No free inventory slot for the trade.");
          await tradeOnce(bot, w, first.index, token);
          state.made++;
          say(`${now.get.name}: ${state.made}${opts.count ? `/${opts.count}` : ""}`);
          await sleep(150 + Math.random() * 200);
        }
        await clearCounter(bot, w, token);
      }
    } finally {
      remember();
      w.close();
      await sleep(400); // the items left on the counter come back
    }
  };

  try {
    for (const e of todo) {
      stopIfCancelled(token);
      if (opts.count && state.made >= opts.count) break;
      if (e.isValid) await visit(e);
    }
    await gates.close(inst, token);
  } finally {
    gates.dispose();
  }
  if (looking) {
    if (!seen) throw new Error(why || "No villager could be reached.");
    return;
  }
  if (!state.made) throw new Error(why || `None of ${visited} villagers has this offer now.`);
  if (opts.count && state.made < opts.count) throw new Error(`Only ${state.made} of ${opts.count} trades. ${why || "No more offers left."}`);
}

export function enqueueTrade(inst: BotInstance, input: Record<string, unknown>, priority: number = PRIORITY.USER) {
  const name = (v: unknown) => String(v ?? "").trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_");
  const num = (v: unknown, or: number, max: number) => {
    const n = Math.floor(Number(v ?? or));
    return Number.isFinite(n) && n >= 0 ? Math.min(max, n) : or;
  };
  const id = (v: unknown) => (v === undefined || v === null || v === "" || !Number.isInteger(Number(v)) ? null : Number(v));
  const opts: TradeOpts = {
    get: name(input.get),
    give: name(input.give),
    villager: id(input.villager),
    offer: id(input.offer),
    count: num(input.count, 1, 1000),
    maxPrice: num(input.maxPrice, 0, 64),
    radius: Math.max(4, num(input.radius, 32, 64))
  };
  if (opts.offer !== null && opts.villager === null) throw new Error("An offer number needs its villager.");
  const what = opts.get || opts.give;
  const looking = !what && opts.offer === null;
  const state = { made: 0 };
  return inst.tasks.enqueue(
    { type: looking ? "look-trades" : "trade", label: looking ? "look at villager offers" : `trade ${what || `offer ${opts.offer! + 1}`}${opts.count ? ` ×${opts.count}` : ""}`, priority, params: { ...opts }, requeueOnPreempt: true },
    () => (token, report) => runTrade(inst, opts, state, token, report)
  );
}
