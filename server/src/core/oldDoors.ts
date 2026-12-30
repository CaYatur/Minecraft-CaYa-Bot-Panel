import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";

/**
 * Before 1.13 each half of a door stored only half of its state: the lower one where it faces and whether
 * it is open, the upper one where it hangs. The library reads a half by itself and guesses the rest, so a
 * bot saw a leaf in its way where none was, or none where one was, and stayed in front of every second door.
 * The game puts the two together, and so does this: both halves get the whole state and its shape. Fence
 * gates know everything themselves, but to the library most of them are shut and stand the same way round.
 *
 * Up to 1.11 it is the same with ladders, stairs, trapdoors and more: all of them got the shape of the first
 * state of their kind. A bot could climb the ladders on one side of a wall and go up the stairs in one
 * direction, and got stuck in front of all others.
 */

const SIDES = ["east", "south", "west", "north"];
/** the leaf in its cell when the door is shut and faces one of these sides */
const LEAF = [
  [0, 0, 0, 0.1875, 1, 1],
  [0, 0, 0, 1, 1, 0.1875],
  [0.8125, 0, 0, 1, 1, 1],
  [0, 0, 0.8125, 1, 1, 1]
];
const GONE = -1;

/** Made once: a door is read some hundred times a second. The other half can be missing for a moment. */
const DOORS = ["lower", "upper"].map((half) =>
  [GONE, 0, 1, 2, 3].map((top) =>
    [GONE, 0, 1, 2, 3, 4, 5, 6, 7].map((low) => {
      const open = low > 3;
      const right = top === 1 || top === 3;
      const leaf = low === GONE ? 0 : (low + (open ? (right ? 3 : 1) : 0)) & 3;
      const lower = low === GONE ? {} : { facing: SIDES[low & 3]!, open };
      const upper = top === GONE ? {} : { hinge: right ? "right" : "left", powered: top > 1 };
      return { shapes: [LEAF[leaf]!], properties: { half, ...lower, ...upper } };
    })
  )
);

const GATES = Array.from({ length: 16 }, (_, data) => ({
  shapes: data & 4 ? [] : [data & 1 ? [0.375, 0, 0, 0.625, 1.5, 1] : [0, 0, 0.375, 1, 1.5, 0.625]],
  properties: { facing: SIDES[(data + 1) & 3]!, open: (data & 4) > 0, powered: data > 7, in_wall: false }
}));

/** oak and iron, then the five other woods */
const isDoor = (type: number) => type === 64 || type === 71 || (type >= 193 && type <= 197);
const isGate = (type: number) => type === 107 || (type >= 183 && type <= 187);

type Pos = { x: number; y: number; z: number };
interface World {
  getBlockType(pos: Pos): number;
  getBlockData(pos: Pos): number;
}
interface Kinds {
  blocks: Record<string, { id: number; name: string; variations?: unknown; stateShapes?: unknown[] }>;
  /** the number of a shape, or one for each state */
  blockCollisionShapes: { blocks: Record<string, number | number[]>; shapes: Record<number, unknown> };
}

/** The right shapes are in the data, and the library takes them when they are here. */
function shapeByState({ blocks, blockCollisionShapes: all }: Kinds): void {
  for (const kind of Object.values(blocks)) {
    const shapes = all.blocks[kind.name];
    if (Array.isArray(shapes) && !kind.variations && !isDoor(kind.id) && !isGate(kind.id)) kind.stateShapes = shapes.map((n) => all.shapes[n]);
  }
}

type Cells = { getBlock(p: Vec3): Block | null };
interface Steps {
  simulatePlayer?: (state: unknown, world: Cells) => unknown;
}

/** From 1.9 on an open trapdoor on top of a ladder that faces the same way is climbed like it; the physics know that from 1.13 on only. */
export function climbOpenHatches(physics: Steps, ladder: number): void {
  const step = physics.simulatePlayer?.bind(physics);
  if (!step) return;
  const known = new WeakMap<Cells, Cells>();
  const say = (b: Block) => b.getProperties() as { open?: unknown; facing?: string };
  physics.simulatePlayer = (state, world) => {
    let seen = known.get(world);
    if (!seen) {
      seen = {
        getBlock: (p) => {
          const b = world.getBlock(p);
          if (!b?.name.endsWith("trapdoor") || String(say(b).open) !== "true") return b;
          const under = world.getBlock(p.offset(0, -1, 0));
          return under?.type === ladder && say(under).facing === say(b).facing ? (Object.create(b, { type: { value: ladder } }) as Block) : b;
        }
      };
      known.set(world, seen);
    }
    return step(state, seen);
  };
}

/** Call it after the library fixes: they keep blocks, and a kept half must not keep the state of the other one. */
export function installOldDoors(bot: Bot): void {
  const install = () => {
    const { version } = bot.registry as unknown as { version: { "<"(v: string): boolean } };
    if (!version["<"]("1.13")) return;
    shapeByState(bot.registry as unknown as Kinds);
    const ladder = bot.registry.blocksByName.ladder?.id;
    if (!version["<"]("1.9") && ladder !== undefined && bot.physics) climbOpenHatches(bot.physics as unknown as Steps, ladder);
    const blockAt = bot.blockAt;
    const cell = { x: 0, y: 0, z: 0 };

    const doorAt = (block: Block) => {
      const world = bot.world as unknown as World;
      const upper = block.metadata > 7;
      cell.x = block.position.x;
      cell.y = block.position.y + (upper ? -1 : 1);
      cell.z = block.position.z;
      const beside = world.getBlockType(cell) === block.type ? world.getBlockData(cell) : GONE;
      const other = beside > 7 === upper ? GONE : beside;
      const low = upper ? other : block.metadata;
      const top = upper ? block.metadata : other;
      return DOORS[upper ? 1 : 0]![top === GONE ? 0 : (top & 3) + 1]![low + 1]!;
    };

    bot.blockAt = (point, extraInfos) => {
      const block = blockAt(point, extraInfos);
      if (!block) return block;
      const right = isDoor(block.type) ? doorAt(block) : isGate(block.type) ? GATES[block.metadata]! : null;
      if (right) {
        block.shapes = right.shapes as Block["shapes"];
        (block as unknown as { _properties: object })._properties = right.properties;
      }
      return block;
    };
  };
  if (typeof bot.blockAt === "function") install();
  else (bot as unknown as { once(event: string, run: () => void): void }).once("inject_allowed", install);
}
