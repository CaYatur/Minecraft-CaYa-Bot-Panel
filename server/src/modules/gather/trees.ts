import type { Vec3 } from "vec3";

/** What a log looks like to the checks below; a prismarine block fits. */
export interface TreeBlock {
  name: string;
  position: Vec3;
  getProperties?: () => Record<string, unknown>;
}
type At = (p: Vec3) => TreeBlock | null | undefined;

/** Wood that grows as a trunk. The stems of melons and pumpkins are plants, that of a mushroom drops nothing. */
export function isLogName(name: string): boolean {
  return name.endsWith("_log") || name === "crimson_stem" || name === "warped_stem" || name === "log" || name === "log2";
}

/** Things people build with; none of them grows beside a tree. */
const BUILT =
  /planks|stairs|_slab|_door|trapdoor|glass|_fence|_wall$|cobblestone|bricks?$|wool$|carpet|terracotta|concrete|_bed$|^bed$|torch|lantern|chest|barrel|furnace|crafting_table|bookshelf|ladder|stripped_|hay_block|smooth_stone|^dirt_path$|sandstone/;

/** Leaves that grew. Those a player put down never wither, and the game marks them. */
function hasGrownLeaves(at: At, top: Vec3): boolean {
  for (let dy = -2; dy <= 3; dy++)
    for (let dx = -2; dx <= 2; dx++)
      for (let dz = -2; dz <= 2; dz++) {
        const b = at(top.offset(dx, dy, dz));
        if (!b || !(b.name.includes("leaves") || b.name.endsWith("wart_block"))) continue;
        const p = b.getProperties?.() ?? {};
        if (String(p.persistent) === "true" || String(p.decayable) === "false") continue;
        return true;
      }
  return false;
}

/**
 * A corner post or a beam of a house, not a tree: something built touches the trunk and no leaves grew on it.
 * A trunk standing alone counts as a tree, also without leaves.
 */
export function isPartOfHouse(base: TreeBlock, at: At, isLog: (name: string) => boolean = isLogName): boolean {
  let top = base.position;
  const column = [base.position];
  for (let i = 0; i < 30; i++) {
    const up = at(top.offset(0, 1, 0));
    if (!up || !isLog(up.name)) break;
    top = top.offset(0, 1, 0);
    column.push(top);
  }
  if (hasGrownLeaves(at, top)) return false;
  return column.some((p) =>
    [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
      [0, 1, 0],
      [0, -1, 0]
    ].some(([x, y, z]) => BUILT.test(at(p.offset(x!, y!, z!))?.name ?? ""))
  );
}
