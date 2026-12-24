import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { TaskToken } from "../../core/TaskQueue";
import { bounded, sleep, stopIfCancelled } from "../village/common";

/** How many things one piece of this fuel smelts; 0 = no fuel. */
export function burns(name: string): number {
  if (name === "coal" || name === "charcoal") return 8;
  if (name === "coal_block") return 80;
  if (name === "dried_kelp_block") return 20;
  if (name === "blaze_rod") return 12;
  if (/_(log|wood|planks)$|^(log|log2|planks)$/.test(name)) return 1.5;
  return name === "stick" ? 0.5 : 0;
}

export interface Pile {
  name: string;
  type: number;
  metadata: number | null;
  count: number;
}

interface Slot {
  name: string;
  count: number;
}
export interface Oven {
  inputItem(): Slot | null;
  fuelItem(): Slot | null;
  outputItem(): Slot | null;
  putInput(type: number, metadata: number | null, count: number): Promise<void>;
  putFuel(type: number, metadata: number | null, count: number): Promise<void>;
  takeOutput(): Promise<unknown>;
  close(): void;
}

/** The fuel the bot may burn, the best first: coal, then other fuel made for it, wood last. */
export function fuelsOf(bot: Pick<Bot, "inventory">, spare: (name: string) => number = () => Infinity): Pile[] {
  const piles = new Map<string, Pile>();
  for (const i of bot.inventory.items()) {
    if (!burns(i.name)) continue;
    const pile = piles.get(i.name);
    if (pile) pile.count += i.count;
    else piles.set(i.name, { name: i.name, type: i.type, metadata: i.metadata ?? null, count: i.count });
  }
  for (const p of piles.values()) p.count = Math.min(p.count, spare(p.name));
  return [...piles.values()].filter((p) => p.count > 0).sort((a, b) => Number(burns(b.name) === 8) - Number(burns(a.name) === 8) || burns(b.name) - burns(a.name));
}

export async function openOven(bot: Bot, block: Block, token: TaskToken): Promise<Oven> {
  return (await bounded(bot.openFurnace(block), token, 8_000, "Furnace")) as unknown as Oven;
}

/** Ends as soon as the last piece is out. The inventory of the library stands still while the furnace is open, so the pieces are counted here. */
export async function bake(oven: Oven, input: Pile, msPerPiece: number, fuels: Pile[], token: TaskToken, taken: (count: number) => void): Promise<number> {
  let done = 0;
  const addFuel = async () => {
    const pile = fuels.find((f) => f.count > 0);
    if (!pile) return false;
    const n = Math.min(64, pile.count, Math.ceil((input.count - done) / burns(pile.name)));
    await bounded(oven.putFuel(pile.type, pile.metadata, n), token, 8_000, "Furnace");
    pile.count -= n;
    return true;
  };

  if (!oven.fuelItem() && !(await addFuel())) throw new Error("No fuel for the furnace");
  await bounded(oven.putInput(input.type, input.metadata, input.count), token, 8_000, "Furnace");
  let changedAt = Date.now();
  while (done < input.count) {
    stopIfCancelled(token);
    const out = oven.outputItem();
    const quiet = Date.now() - changedAt;
    if (out?.count) {
      await bounded(oven.takeOutput(), token, 8_000, "Furnace");
      done += out.count;
      changedAt = Date.now();
      taken(out.count);
    } else if (quiet > msPerPiece * 1.3 && !oven.fuelItem() && oven.inputItem() && (await addFuel())) changedAt = Date.now();
    else if (!oven.inputItem() && quiet > msPerPiece * 1.3) break; // somebody took it
    else if (quiet > msPerPiece * 2.5) throw new Error(oven.fuelItem() ? "The furnace does not work" : "The fuel ran out");
    await sleep(250);
  }
  return done;
}
