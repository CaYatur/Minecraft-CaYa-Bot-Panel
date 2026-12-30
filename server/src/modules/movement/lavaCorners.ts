interface Cell {
  name?: string;
  height?: number;
  liquid?: boolean;
  physical?: boolean;
}
interface Node {
  x: number;
  y: number;
  z: number;
}
interface Step extends Node {
  cost: number;
  toBreak?: unknown[];
}

/** Enough to prefer the straight way round, or the other side of the pool. */
const DETOUR = 20;

/**
 * A slanting step passes between two cells beside it. With a wall on one side the bot is pushed out
 * over the other one, and it fell in when that was lava, again and again on the same route.
 */
export function avoidLavaCorners(m: { getBlock(node: Node, dx: number, dy: number, dz: number): Cell }, node: Node, neighbors: unknown[]): void {
  for (let i = neighbors.length - 1; i >= 0; i--) {
    const n = neighbors[i] as Step;
    const [dx, dz] = [Math.round(n.x - node.x), Math.round(n.z - node.z)];
    if (Math.abs(dx) !== 1 || Math.abs(dz) !== 1) continue;
    const sides = [[dx, 0], [0, dz]] as const;
    if (!sides.some(([x, z]) => lavaIn(m, node, x, z))) continue;
    if (sides.some(([x, z]) => m.getBlock(node, x, 0, z).physical || wallAt(m, node, x, z))) neighbors.splice(i, 1);
    else n.cost += DETOUR;
  }
}

/**
 * How high the feet are over this cell. On a carpet or a shut hatch the finder plans from the cell above it, and
 * a wall as high as a block, which the bot stood beside, was no wall for it.
 */
function feetAt(m: { getBlock(node: Node, dx: number, dy: number, dz: number): Cell }, node: Node): number {
  const floor = m.getBlock(node, 0, -1, 0);
  return floor.physical && floor.height !== undefined && floor.height < node.y ? floor.height : node.y;
}

function wallAt(m: { getBlock(node: Node, dx: number, dy: number, dz: number): Cell }, node: Node, dx: number, dz: number): boolean {
  const step = feetAt(m, node) + 0.6;
  if (m.getBlock(node, dx, 1, dz).physical) return true;
  return [0, -1].some((dy) => {
    const cell = m.getBlock(node, dx, dy, dz);
    return Boolean(cell.physical) && (cell.height ?? node.y + dy + 1) > step;
  });
}

/**
 * The same where the open side has no floor: along the wall the bot walks out over the deep and falls before it
 * is round the corner. (Up a block it jumps round it.)
 */
export function avoidDeepCorners(m: { getBlock(node: Node, dx: number, dy: number, dz: number): Cell }, node: Node, neighbors: unknown[]): void {
  const wall = (x: number, z: number) => wallAt(m, node, x, z);
  const deep = (x: number, z: number) => {
    for (let dy = 0; dy >= -4; dy--) {
      const b = m.getBlock(node, x, dy, z);
      if (b.physical || b.liquid) return false;
    }
    return true;
  };
  for (let i = neighbors.length - 1; i >= 0; i--) {
    const n = neighbors[i] as Step & { parkour?: boolean };
    const [dx, dz] = [Math.round(n.x - node.x), Math.round(n.z - node.z)];
    if (n.parkour || Math.abs(dx) !== 1 || Math.abs(dz) !== 1 || n.y > node.y) continue;
    const landing = m.getBlock(node, dx, Math.round(n.y - node.y) - 1, dz);
    if (landing.physical && (landing.height ?? n.y) > feetAt(m, node) + 0.6) continue; // it jumps up from the hatch it stands on
    if ((wall(dx, 0) && deep(0, dz)) || (wall(0, dz) && deep(dx, 0))) neighbors.splice(i, 1);
  }
}

function lavaIn(m: { getBlock(node: Node, dx: number, dy: number, dz: number): Cell }, node: Node, dx: number, dz: number): boolean {
  for (let dy = 0; dy >= -3; dy--) {
    const b = m.getBlock(node, dx, dy, dz);
    if (/lava/.test(b.name ?? "")) return true;
    if (b.physical) return false;
  }
  return false;
}
