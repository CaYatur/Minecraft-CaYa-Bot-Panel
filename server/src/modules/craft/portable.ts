import { isReplaceableBlock } from "../build/maneuver";
import { isInteractive } from "../drive";

type Cell = { x: number; y: number; z: number };
type Look = (x: number, y: number, z: number) => { name: string; boundingBox?: string } | null | undefined;

export interface PortableSpot {
  /** where the block goes */
  cell: Cell;
  /** the block it is clicked on, and the side of it */
  on: Cell;
  side: Cell;
}

const SIDES: Cell[] = [
  { x: 0, y: 1, z: 0 },
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
  { x: 0, y: -1, z: 0 }
];
const HALF = 0.3;
const EYE = 1.62;

/** Where a crafting table or a furnace can be put down for a moment, best place first. */
export function portableSpots(pos: Cell, look: Look): PortableSpot[] {
  const feet = { x: Math.floor(pos.x), y: Math.floor(pos.y + 0.001), z: Math.floor(pos.z) };
  const eye = { x: pos.x, y: pos.y + EYE, z: pos.z };
  const free = (c: Cell) => {
    const b = look(c.x, c.y, c.z);
    return Boolean(b && isReplaceableBlock(b.name) && !/water|lava|seagrass|kelp|bubble/.test(b.name));
  };
  const inBody = (c: Cell) =>
    c.x < pos.x + HALF && c.x + 1 > pos.x - HALF && c.z < pos.z + HALF && c.z + 1 > pos.z - HALF && c.y < pos.y + 1.8 && c.y + 1 > pos.y;

  const found: Array<PortableSpot & { cost: number }> = [];
  for (let dx = -2; dx <= 2; dx++)
    for (let dz = -2; dz <= 2; dz++)
      for (let dy = -1; dy <= 2; dy++) {
        const cell = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz };
        if (inBody(cell) || !free(cell)) continue;
        for (const side of SIDES) {
          const on = { x: cell.x - side.x, y: cell.y - side.y, z: cell.z - side.z };
          const b = look(on.x, on.y, on.z);
          if (!b || b.boundingBox !== "block" || isInteractive(b.name)) continue;
          // the bot has to see the side it clicks
          const front = (eye.x - on.x - 0.5) * side.x + (eye.y - on.y - 0.5) * side.y + (eye.z - on.z - 0.5) * side.z;
          if (front <= 0.5) continue;
          const far = Math.hypot(cell.x + 0.5 - eye.x, cell.y + 0.5 - eye.y, cell.z + 0.5 - eye.z);
          // on the ground beside the bot first; diagonal and farther cells may be hidden behind a corner
          const cost = (Math.abs(dx) + Math.abs(dz)) * 2 + Math.abs(dy) * 3 + (side.y === 1 ? 0 : 2) + far * 0.1 + (hidden(eye, cell, on, side, look) ? 20 : 0);
          found.push({ cell, on, side, cost });
        }
      }
  found.sort((a, b) => a.cost - b.cost);
  // one way to click per cell is enough
  const seen = new Set<string>();
  return found.filter(({ cell: c }) => {
    const key = `${c.x},${c.y},${c.z}`;
    return !seen.has(key) && Boolean(seen.add(key));
  });
}

/** Something solid stands between the eye and the middle of the side to click. */
function hidden(eye: Cell, cell: Cell, on: Cell, side: Cell, look: Look): boolean {
  const to = { x: on.x + 0.5 + side.x * 0.51, y: on.y + 0.5 + side.y * 0.51, z: on.z + 0.5 + side.z * 0.51 };
  const steps = 24;
  for (let i = 1; i < steps; i++) {
    const at = (k: "x" | "y" | "z") => Math.floor(eye[k] + ((to[k] - eye[k]) * i) / steps);
    const [x, y, z] = [at("x"), at("y"), at("z")];
    if (x === cell.x && y === cell.y && z === cell.z) continue;
    if (look(x, y, z)?.boundingBox === "block") return true;
  }
  return false;
}
