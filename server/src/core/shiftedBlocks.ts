import type { Bot } from "mineflayer";

/**
 * Bamboo and pointed dripstone do not stand in the middle of their cell: the game shifts each one a little,
 * by a number it works out from where it stands. The library has every one of them where the one at 0, 0
 * stands. So a bot that came down on a stalk saw nothing under its feet, "fell", was put back by the
 * server, and hung there for good.
 */
const FURTHEST: Record<string, number> = { bamboo: 0.25, pointed_dripstone: 0.125 };

/** How far a block that stands in this column is shifted, to the east and to the south. */
export function shiftAt(x: number, z: number, furthest: number): [number, number] {
  let n = BigInt(Math.imul(x, 3129871)) ^ BigInt.asIntN(64, BigInt(z) * 116129781n);
  n = BigInt.asIntN(64, n * n * 42317861n + n * 11n) >> 16n;
  const shift = (bits: bigint) => Math.max(-furthest, Math.min(furthest, (Number(bits & 15n) / 15 - 0.5) * 0.5));
  return [shift(n), shift(n >> 8n)];
}

type Shape = [number, number, number, number, number, number];
interface Placed {
  name: string;
  position: { x: number; y: number; z: number };
  shapes: Shape[];
}
type BlockAt = (pos: unknown, extraInfos?: boolean) => Placed | null;

/** Call it before the block cache: a kept block is shifted once. */
export function installShiftedBlocks(bot: Bot): void {
  const b = bot as unknown as { blockAt: BlockAt };
  const original = b.blockAt;
  if (typeof original !== "function") return;
  b.blockAt = (pos, extraInfos) => {
    const block = original(pos, extraInfos);
    const furthest = block ? FURTHEST[block.name] : undefined;
    if (!block || !furthest) return block;
    const [x, z] = shiftAt(block.position.x, block.position.z, furthest);
    // the shapes of the library are those at 0, 0, where both shifts are the furthest to the west and north
    const dx = x + furthest;
    const dz = z + furthest;
    block.shapes = block.shapes.map(([x0, y0, z0, x1, y1, z1]) => [x0 + dx, y0, z0 + dz, x1 + dx, y1, z1 + dz]);
    return block;
  };
}
