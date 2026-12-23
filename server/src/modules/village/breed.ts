import type { Entity } from "prismarine-entity";
import type { BotInstance } from "../../core/BotInstance";
import { PRIORITY, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import { approach, bounded, countOf, GateKeeper, isBaby, online, sleep, stopIfCancelled } from "./common";

/** What each animal is fed. Ones that must be tamed first are left out. */
export const FEED: Record<string, string[]> = {
  cow: ["wheat"],
  mooshroom: ["wheat"],
  sheep: ["wheat"],
  goat: ["wheat"],
  pig: ["carrot", "potato", "beetroot"],
  chicken: ["wheat_seeds", "beetroot_seeds", "melon_seeds", "pumpkin_seeds", "torchflower_seeds", "pitcher_pod"],
  rabbit: ["carrot", "dandelion", "golden_carrot"],
  turtle: ["seagrass"],
  camel: ["cactus"],
  armadillo: ["spider_eye"],
  hoglin: ["crimson_fungus"],
  strider: ["warped_fungus"]
};

export interface BreedOpts {
  /** One kind, or "" for every kind the bot has food for. */
  animal: string;
  /** Pairs to breed; 0 = every pair that is ready now. */
  pairs: number;
  /** No more once this many of the kind are around. */
  limit: number;
  radius: number;
}

export interface BreedState {
  bred: number;
  /** Fed, or not hungry: not tried again in this task. */
  done: Set<number>;
}

/** Animals that can be fed now, as pairs of the same kind that can reach each other. */
export function nextPair<T extends { id: number; name?: string; position: { distanceTo(p: T["position"]): number } }>(
  adults: T[],
  done: ReadonlySet<number>,
  from: T["position"]
): [T, T] | null {
  const ready = adults.filter((a) => !done.has(a.id)).sort((a, b) => a.position.distanceTo(from) - b.position.distanceTo(from));
  for (const a of ready) {
    const mate = ready.filter((b) => b !== a && b.name === a.name && b.position.distanceTo(a.position) <= 8).sort((x, y) => x.position.distanceTo(a.position) - y.position.distanceTo(a.position))[0];
    if (mate) return [a, mate];
  }
  return null;
}

export async function runBreed(inst: BotInstance, opts: BreedOpts, state: BreedState, token: TaskToken, report: ProgressFn): Promise<void> {
  const bot = online(inst);
  const say = (label: string) => report({ done: state.bred, total: opts.pairs, label });
  const foodFor = (name: string) => FEED[name]?.find((f) => countOf(bot, f) >= 1);
  const around = (name: string) =>
    Object.values(bot.entities).filter((e) => e.name === name && e.isValid && e.position.distanceTo(bot.entity.position) <= opts.radius);
  const kinds = () => (opts.animal ? [opts.animal] : Object.keys(FEED)).filter((k) => FEED[k]);
  const gates = new GateKeeper(bot);

  /** Hands one animal its food; true when it took it. */
  const feed = async (e: Entity): Promise<boolean> => {
    const food = foodFor(e.name!);
    if (!food || !(await approach(inst, () => (e.isValid ? e.position : null), 3, token, say))) return false;
    await gates.close(inst, token);
    if (!e.isValid || bot.entity.position.distanceTo(e.position) > 3.5) return false;
    stopIfCancelled(token);
    const item = bot.inventory.items().find((i) => i.name === food);
    if (!item) return false;
    if (bot.heldItem?.name !== food) await bounded(bot.equip(item, "hand"), token, 5000, "Holding the food");
    const before = countOf(bot, food);
    await bot.activateEntity(e);
    for (let i = 0; i < 15 && countOf(bot, food) >= before; i++) await sleep(100);
    return countOf(bot, food) < before;
  };

  let why = "";
  /** Fed and looking for a mate, for half a minute. */
  const love: { now: { one: Entity; until: number } | null } = { now: null };
  try {
    while (!opts.pairs || state.bred < opts.pairs) {
      stopIfCancelled(token);
      const free = kinds().filter((k) => {
        const herd = around(k);
        if (herd.length < 2) return false;
        if (herd.length >= opts.limit) {
          why = `There are already ${herd.length} of ${k} (limit ${opts.limit}).`;
          return false;
        }
        if (FEED[k]!.reduce((n, f) => n + countOf(bot, f), 0) < 2) {
          why = `No food for ${k}: ${FEED[k]!.slice(0, 3).join(", ")}.`;
          return false;
        }
        return true;
      });
      const adults = free.flatMap(around).filter((e) => !isBaby(bot, e));
      const lover: Entity | null = love.now && Date.now() < love.now.until ? love.now.one : null;
      const next: Entity | undefined = lover
        ? adults.filter((e) => e.name === lover.name && !state.done.has(e.id) && e.position.distanceTo(lover.position) <= 8).sort((x, y) => x.position.distanceTo(lover.position) - y.position.distanceTo(lover.position))[0]
        : nextPair(adults, state.done, bot.entity.position)?.[0];
      if (!next && lover) {
        love.now = null; // no mate for it: go on with others
        continue;
      }
      if (!next) break;
      say(`feeding ${next.name}`);
      state.done.add(next.id);
      if (!(await feed(next))) continue; // not hungry yet
      if (!lover) love.now = { one: next, until: Date.now() + 25_000 };
      else {
        love.now = null;
        state.bred++;
        say(`${state.bred} bred`);
      }
    }
    await gates.close(inst, token);
  } finally {
    gates.dispose();
  }
  if (!state.bred) throw new Error(why || (state.done.size ? "The animals are not ready yet." : `No pair of ${opts.animal || "animals"} within ${opts.radius} blocks.`));
}

export function enqueueBreed(inst: BotInstance, input: Record<string, unknown>, priority: number = PRIORITY.USER) {
  const animal = String(input.animal ?? "").trim().toLowerCase().replace(/^minecraft:/, "");
  if (animal && !FEED[animal]) throw new Error(`"${animal}" cannot be bred. Known: ${Object.keys(FEED).join(", ")}.`);
  const num = (v: unknown, or: number, min: number, max: number) => {
    const n = Math.floor(Number(v ?? or));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : or;
  };
  const opts: BreedOpts = { animal, pairs: num(input.count, 0, 0, 200), limit: num(input.limit, 24, 2, 500), radius: num(input.radius, 24, 4, 48) };
  const state: BreedState = { bred: 0, done: new Set() };
  return inst.tasks.enqueue({ type: "breed", label: `breed ${animal || "animals"}${opts.pairs ? ` ×${opts.pairs}` : ""}`, priority, params: { ...opts }, requeueOnPreempt: true }, () => (token, report) =>
    runBreed(inst, opts, state, token, report)
  );
}
