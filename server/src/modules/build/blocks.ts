/**
 * Schematic blok sınıflandırması — placeilemeyen / çoklu / özel.
 */

/** Placeme denemesi atlanır (sunucu / bot sınırları) */
export const SKIP_BLOCKS = new Set([
  "air",
  "cave_air",
  "void_air",
  "structure_void",
  "barrier",
  "light",
  "nether_portal",
  "end_portal",
  "end_gateway",
  "moving_piston",
  "piston_head",
  "bubble_column",
  "fire",
  "soul_fire"
]);

/** Blocks that were renamed: a schematic from an older or newer version uses the other name. */
const RENAMED: ReadonlyArray<readonly [string, string]> = [
  ["grass", "short_grass"],
  // before 1.13 the grass block and the snow block had the short names
  ["grass", "grass_block"],
  ["snow", "snow_block"],
  ["grass_path", "dirt_path"],
  ["chain", "iron_chain"],
  ["sign", "oak_sign"],
  ["wall_sign", "oak_wall_sign"]
];

/** The name this server knows the block by. */
export function nameOnServer(name: string, known: (name: string) => boolean): string {
  // before 1.13 "grass" is the block, the plant has a name of its own
  if (/^(short_)?grass$/.test(name) && known("tallgrass")) return "tallgrass";
  if (known(name)) return name;
  for (const [older, newer] of RENAMED) {
    if (name === older && known(newer)) return newer;
    if (name === newer && known(older)) return older;
  }
  return name;
}

/** Üst yarı — alt parça ile birlikte gelir; ayrı koyma */
export function isUpperHalf(name: string, props?: Record<string, string | number | boolean>): boolean {
  const n = name.replace(/^minecraft:/, "");
  if (props?.half === "upper" || props?.part === "head" || props?.part === "foot" && props?.occupied === true) {
    // bed head still needs place — skip only door upper / tall plant upper
  }
  if (props?.half === "upper") {
    if (n.includes("door") || n.includes("plant") || n === "sunflower" || n === "lilac" || n === "rose_bush" || n === "peony" || n === "tall_grass" || n === "large_fern") {
      return true;
    }
  }
  if (n.endsWith("_door") && props?.half === "upper") return true;
  if ((n === "tall_seagrass" || n === "tall_grass" || n === "large_fern") && props?.half === "upper") return true;
  return false;
}

/** Bed foot/head — mineflayer genelde foot placeir */
export function isBedHead(name: string, props?: Record<string, string | number | boolean>): boolean {
  return name.includes("bed") && props?.part === "head";
}

export function shouldSkipBlock(name: string, props?: Record<string, string | number | boolean>): string | null {
  const n = name.replace(/^minecraft:/, "");
  if (SKIP_BLOCKS.has(n)) return "not placeable";
  if (/^(flowing_)?(water|lava)$/.test(n) && Number(props?.level ?? 0) > 0) return "flows in from its source";
  if (isUpperHalf(n, props)) return "upper half (comes with bottom)";
  if (isBedHead(n, props)) return "bed head (comes with foot)";
  return null;
}
