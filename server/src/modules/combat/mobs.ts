import type { Entity } from "prismarine-entity";

/** Hostile (or commonly fought) mobs for clear-mobs / defense mode. */

const HOSTILE = new Set([
  "zombie",
  "husk",
  "drowned",
  "zombie_villager",
  "skeleton",
  "stray",
  "wither_skeleton",
  "creeper",
  "spider",
  "cave_spider",
  "enderman",
  "witch",
  "phantom",
  "slime",
  "magma_cube",
  "blaze",
  "ghast",
  "hoglin",
  "zoglin",
  "piglin_brute",
  "vindicator",
  "evoker",
  "pillager",
  "ravager",
  "vex",
  "guardian",
  "elder_guardian",
  "shulker",
  "silverfish",
  "endermite",
  "warden",
  "breeze",
  "bogged",
  "parched",
  "illusioner",
  "giant",
  // what 1.8 to 1.12 call them
  "cavespider",
  "lavaslime",
  "vindication_illager",
  "evocation_illager",
  "illusion_illager"
]);

/** Peaceful until somebody hits them, looks at them or stands too near to their young. */
const NEUTRAL = new Set([
  "enderman",
  "wolf",
  "zombified_piglin",
  "zombie_pigman",
  "pigzombie",
  "piglin",
  "polar_bear",
  "iron_golem",
  "villager_golem",
  "bee",
  "panda",
  "llama",
  "trader_llama",
  "goat",
  "dolphin",
  "creaking"
]);

const bare = (name: string) => name.replace(/^minecraft:/, "").toLowerCase();

export function isHostileMob(name: string): boolean {
  return HOSTILE.has(bare(name));
}

export function isNeutralFighter(name: string): boolean {
  return NEUTRAL.has(bare(name));
}

/** A hostile one that leaves people alone until it is provoked; the game marks an enderman that has been. */
export function isCalm(e: Pick<Entity, "name" | "displayName" | "metadata">, keys: readonly string[] | undefined): boolean {
  if (bare(String(e.name ?? e.displayName ?? "")) !== "enderman") return false;
  const at = keys?.indexOf("creepy") ?? -1;
  return at < 0 || (e.metadata as unknown as unknown[] | undefined)?.[at] !== true;
}

export function isPlayerEntity(entity: { type?: string; username?: string }): boolean {
  return entity.type === "player" || Boolean(entity.username);
}
