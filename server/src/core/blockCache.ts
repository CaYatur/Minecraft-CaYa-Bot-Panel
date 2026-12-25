import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";

/**
 * `bot.blockAt(pos, false)` builds the whole block anew on every call, and the route finder and the
 * movement simulation ask for the same few thousand blocks again and again: with eight bots at work
 * that alone kept a processor core busy, and every bot moved late. The block is kept instead and
 * used again as long as the world still holds the same state in that place.
 */

interface Pos {
  x: number;
  y: number;
  z: number;
}
interface Column {
  getBlockStateId(pos: Pos): number;
}
interface CachedBlock {
  stateId?: number;
}
type BlockAt = (pos: Pos, extraInfos?: boolean) => CachedBlock | null;

/** Blocks kept per bot; a route through open land touches some ten thousand. */
const MAX_BLOCKS = 40_000;

export function installBlockCache(bot: Bot): void {
  const b = bot as unknown as { blockAt: BlockAt; world?: { getColumnAt?(pos: Pos): Column | null | undefined } };
  const original = b.blockAt;
  if (typeof original !== "function") return;
  // a column that is loaded again is another object: what was known of the old one goes with it
  let columns = new WeakMap<Column, Map<number, CachedBlock>>();
  let kept = 0;

  b.blockAt = (pos, extraInfos = true) => {
    if (extraInfos || !pos) return original(pos, extraInfos);
    const column = b.world?.getColumnAt?.(pos);
    if (!column) return null;
    const x = Math.floor(pos.x) & 15;
    const y = Math.floor(pos.y);
    const z = Math.floor(pos.z) & 15;
    const state = column.getBlockStateId(new Vec3(x, y, z));
    let blocks = columns.get(column);
    const key = y * 256 + z * 16 + x;
    const known = blocks?.get(key);
    if (known && known.stateId === state) return known;
    const block = original(pos, false);
    if (!block || block.stateId !== state) return block;
    if (!known && ++kept > MAX_BLOCKS) {
      columns = new WeakMap();
      blocks = undefined;
      kept = 1;
    }
    if (!blocks) columns.set(column, (blocks = new Map()));
    blocks.set(key, block);
    return block;
  };
}
