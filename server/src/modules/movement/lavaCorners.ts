interface Cell {
  name?: string;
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
    if (sides.some(([x, z]) => m.getBlock(node, x, 0, z).physical || m.getBlock(node, x, 1, z).physical)) neighbors.splice(i, 1);
    else n.cost += DETOUR;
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
