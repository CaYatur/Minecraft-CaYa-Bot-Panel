import type { Bot } from "mineflayer";
import { rawOf } from "./oldNames";

/** Tool selection + scaffold item helpers (no BotInstance dependency). */

export function isScaffoldFamily(name: string): boolean {
  const n = name.replace(/^minecraft:/, "");
  return (
    n === "dirt" ||
    n === "cobblestone" ||
    n === "netherrack" ||
    n === "scaffolding" ||
    n === "oak_planks" ||
    n === "dirt_path" ||
    n === "grass_block" ||
    n === "sand" ||
    n === "gravel"
  );
}

type Bag = { inventory: { items(): Array<{ name: string; count: number }> } };

/** The bag of the bot without the items the user has banned. */
export const allowedBag = (bot: Bag, banned: readonly string[] = []): Bag => ({ inventory: { items: () => bot.inventory.items().filter((i) => !banned.includes(i.name)) } });

/** A block to climb or bridge with. What the build itself still needs (`needs` = how much of it) comes last. */
export function pickScaffoldItem(bot: Bag, preferred: string[], needs: (item: string) => number = () => 0): string | null {
  const count = new Map<string, number>();
  for (const i of bot.inventory.items()) count.set(i.name, (count.get(i.name) ?? 0) + i.count);
  const names = [...preferred, ...[...count.keys()].filter(isScaffoldFamily)].filter((n) => count.has(n));
  return names.find((n) => count.get(n)! > needs(n)) ?? names[0] ?? null;
}

/** Digging it gives the block back: cobblestone does so only with a pickaxe. */
export function comesBack(bot: Pick<Bot, "inventory" | "registry">, name: string): boolean {
  const tools = bot.registry.blocksByName[name]?.harvestTools;
  return !tools || bot.inventory.items().some((i) => tools[i.type]);
}

/** How many blocks there are to climb and bridge with; one of those the bot is about to place (`keep`) does not count. */
export function countScaffoldItems(bot: Bag, preferred: string[], keep: readonly string[] = []): number {
  const fit = bot.inventory.items().filter((i) => preferred.includes(i.name) || isScaffoldFamily(i.name));
  return fit.reduce((sum, i) => sum + i.count, 0) - (fit.some((i) => keep.includes(i.name)) ? 1 : 0);
}

/** Equip the right tool before digging, as core/toolChoice.ts picks it; the scores below are for a bot without it. */
export async function equipBestToolForBlock(bot: Bot, block: { name: string }): Promise<void> {
  const { tool } = bot as unknown as { tool?: { equipForBlock(b: unknown): Promise<void> } };
  if (tool) {
    // it leaves out what the user has banned: when it finds nothing, nothing else is tried
    await tool.equipForBlock(rawOf(block)).catch(() => {});
    return;
  }

  const n = block.name.replace(/^minecraft:/, "");
  const wantPick =
    n.includes("stone") ||
    n.includes("cobble") ||
    n.includes("ore") ||
    n.includes("deepslate") ||
    n === "netherrack" ||
    n.includes("brick") ||
    n.includes("concrete") ||
    n === "obsidian" ||
    n.includes("basalt") ||
    n.includes("blackstone");
  const wantShovel =
    n === "dirt" ||
    n === "grass_block" ||
    n === "sand" ||
    n === "gravel" ||
    n === "dirt_path" ||
    n.includes("snow") ||
    n === "clay" ||
    n === "soul_sand";

  const items = bot.inventory.items();
  const score = (name: string): number => {
    const tier =
      name.startsWith("netherite_") ? 50
      : name.startsWith("diamond_") ? 40
      : name.startsWith("iron_") ? 30
      : name.startsWith("stone_") ? 20
      : name.startsWith("golden_") ? 15
      : name.startsWith("wooden_") ? 10
      : 0;
    if (wantPick && name.endsWith("_pickaxe")) return 100 + tier;
    if (wantShovel && name.endsWith("_shovel")) return 100 + tier;
    if (name.endsWith("_pickaxe")) return 40 + tier;
    if (name.endsWith("_axe") && (n.includes("log") || n.includes("plank") || n.includes("wood"))) return 90 + tier;
    if (name.endsWith("_shovel")) return 20 + tier;
    return 0;
  };

  let best: (typeof items)[0] | null = null;
  let bestS = 0;
  for (const it of items) {
    const s = score(it.name);
    if (s > bestS) {
      bestS = s;
      best = it;
    }
  }
  if (!best || bestS <= 0) return;
  if (bot.heldItem?.name === best.name) return;
  try {
    await bot.equip(best, "hand");
  } catch {
    /* best-effort */
  }
}
