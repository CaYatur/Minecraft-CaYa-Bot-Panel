import { Vec3 } from "vec3";

/**
 * One tick of player movement by the rules of Minecraft 1.13 and newer.
 *
 * The collision, step and sneak code follows prismarine-physics (MIT, PrismarineJS), which mineflayer
 * runs; its rules for water, soul sand, honey, slime, bushes, powder snow and climbing are those of
 * old versions, so the bot moved in a way the game does not and servers that check it sent it back.
 * Gliding with an elytra still goes through the original.
 */

type Shape = [number, number, number, number, number, number];
interface PhysBlock {
  type: number;
  name: string;
  metadata: number;
  shapes: Shape[];
  boundingBox: string;
  isWaterlogged?: boolean;
  position: Vec3;
  getProperties(): Record<string, unknown>;
}
interface PhysWorld {
  getBlock(pos: Vec3): PhysBlock | null;
}
interface Box {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}
export interface PhysState {
  pos: Vec3;
  vel: Vec3;
  onGround: boolean;
  isInWater: boolean;
  isInLava: boolean;
  isInWeb: boolean;
  isCollidedHorizontally: boolean;
  isCollidedVertically: boolean;
  elytraFlying: boolean;
  jumpTicks: number;
  jumpQueued: boolean;
  /** this step was made with the jump key, held or only tapped: the server is told the same */
  jumpPressed?: boolean;
  fireworkRocketDuration: number;
  attributes?: Record<string, unknown>;
  yaw: number;
  pitch: number;
  control: Record<"forward" | "back" | "left" | "right" | "jump" | "sprint" | "sneak", boolean>;
  jumpBoost: number;
  speed: number;
  slowness: number;
  dolphinsGrace: number;
  slowFalling: number;
  levitation: number;
  depthStrider: number;
  /** the sneak key in the step before; the slow walk starts and ends one step after the key (1.15+) */
  sneakedBefore?: boolean;
  /** the block it stands on, also just after a step that ended past the edge of it (1.20+) */
  footing?: Column | null;
}
type Column = readonly [x: number, z: number];
export interface GamePhysics {
  playerHalfWidth: number;
  playerHeight: number;
  gravity: number;
  playerSpeed: number;
  sprintSpeed: number;
  sprintingUUID: string;
  movementSpeedAttribute: string;
  stepHeight: number;
  sneakSpeed: number;
  simulatePlayer(state: PhysState, world: PhysWorld): PhysState;
}
interface AttributeLib {
  createAttributeValue(base: number): unknown;
  addAttributeModifier(value: unknown, modifier: { uuid: string; amount: number; operation: number }): unknown;
  checkAttributeModifier(value: unknown, uuid: string): boolean;
  deleteAttributeModifier(value: unknown, uuid: string): unknown;
  getAttributeValue(value: unknown): number;
}

export interface GameRules {
  /** a player whose step ended past the edge of its block keeps the surface of that one (1.20+) */
  keepsGround?: boolean;
  /** the server tells jump strength, step height and the like (1.21+, see protocolCompat) */
  attributes: boolean;
  /** what a block does to a player inside it is applied at the end of the tick (1.21.2+) */
  lateEffects: boolean;
  /** a tiny sideways speed is dropped as a whole (1.21.5+) */
  jointStop: boolean;
  /** soul sand slows once for each block the feet are in, and no jump leaves shallow water (1.13, 1.14) */
  before115: boolean;
}

const WATER = 8 / 9;
const WATER_PLANTS = new Set(["seagrass", "tall_seagrass", "kelp", "kelp_plant", "bubble_column"]);
const CLIMBABLE = new Set(["ladder", "vine", "scaffolding", "weeping_vines", "weeping_vines_plant", "twisting_vines", "twisting_vines_plant", "cave_vines", "cave_vines_plant"]);
const SLIPPERY: Record<string, number> = { slime_block: 0.8, ice: 0.98, packed_ice: 0.98, frosted_ice: 0.98, blue_ice: 0.989 };
const SIDES = [
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 0]
] as const;

const boxAt = (p: { x: number; y: number; z: number }, half: number, height: number): Box => ({ minX: p.x - half, minY: p.y, minZ: p.z - half, maxX: p.x + half, maxY: p.y + height, maxZ: p.z + half });
const shifted = (b: Box, x: number, y: number, z: number): Box => ({ minX: b.minX + x, minY: b.minY + y, minZ: b.minZ + z, maxX: b.maxX + x, maxY: b.maxY + y, maxZ: b.maxZ + z });
const grown = (b: Box, x: number, y: number, z: number): Box => ({
  minX: x < 0 ? b.minX + x : b.minX,
  minY: y < 0 ? b.minY + y : b.minY,
  minZ: z < 0 ? b.minZ + z : b.minZ,
  maxX: x > 0 ? b.maxX + x : b.maxX,
  maxY: y > 0 ? b.maxY + y : b.maxY,
  maxZ: z > 0 ? b.maxZ + z : b.maxZ
});
const meets = (a: Box, b: Box) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY && a.minZ < b.maxZ && a.maxZ > b.minZ;

type Axis = "X" | "Y" | "Z";
const HAIR = 1e-7;
/** How far the box gets along one axis before it hits one of the others; overlaps of a rounding error do not count. */
function reach(boxes: Box[], me: Box, axis: Axis, by: number): number {
  const [a, b] = axis === "X" ? (["Y", "Z"] as const) : axis === "Y" ? (["X", "Z"] as const) : (["X", "Y"] as const);
  for (const o of boxes) {
    if (Math.abs(by) < HAIR) return 0;
    if (me[`max${a}`] - HAIR <= o[`min${a}`] || me[`min${a}`] + HAIR >= o[`max${a}`] || me[`max${b}`] - HAIR <= o[`min${b}`] || me[`min${b}`] + HAIR >= o[`max${b}`]) continue;
    if (by > 0) {
      const gap = o[`min${axis}`] - me[`max${axis}`];
      if (gap >= -HAIR) by = Math.min(gap, by);
    } else {
      const gap = o[`max${axis}`] - me[`min${axis}`];
      if (gap <= HAIR) by = Math.max(gap, by);
    }
  }
  return by;
}

const isWater = (b: PhysBlock | null): boolean => !!b && (b.name === "water" || WATER_PLANTS.has(b.name) || b.isWaterlogged === true);
const HOLDS_WATER_BACK = /(sign|banner|pressure_plate|lantern|amethyst_cluster|amethyst_bud|pointed_dripstone)$/;
const LETS_WATER_PAST = /^(ladder|snow|scaffolding|cobweb|bamboo_sapling)$/;
/** Water runs into a block that is not solid; small ones (lever, flower pot, trapdoor) are not. */
const solid = (b: PhysBlock | null): boolean => {
  if (!b || b.name === "lava" || LETS_WATER_PAST.test(b.name)) return false;
  if (HOLDS_WATER_BACK.test(b.name)) return true;
  if (!b.shapes.length) return false;
  const lo = [0, 1, 2].map((i) => Math.min(...b.shapes.map((s) => s[i]!)));
  const size = [0, 1, 2].map((i) => Math.max(...b.shapes.map((s) => s[i + 3]!)) - lo[i]!);
  return size[1]! >= 1 || (size[0]! + size[1]! + size[2]!) / 3 >= 0.7291666666666666;
};
/** Height of the water a block holds by itself. */
const ownHeight = (b: PhysBlock | null): number => (!isWater(b) ? 0 : b!.name === "water" && b!.metadata < 8 ? (8 - b!.metadata) / 9 : WATER);

export function installGamePhysics(physics: GamePhysics, attribute: AttributeLib, rules: GameRules, usingItem: () => boolean = () => false, sneaked: () => boolean | undefined = () => undefined, tooHungry: () => boolean = () => false): void {
  const original = physics.simulatePlayer;
  const at = new Vec3(0, 0, 0);
  const blockAt = (world: PhysWorld, x: number, y: number, z: number) => {
    at.x = Math.floor(x);
    at.y = Math.floor(y);
    at.z = Math.floor(z);
    return world.getBlock(at);
  };
  const boxOf = (p: Vec3) => boxAt(p, physics.playerHalfWidth, physics.playerHeight);

  const attr = (s: PhysState, name: string, otherwise: number): number => {
    const all = rules.attributes ? s.attributes : undefined;
    const v = all?.[`minecraft:${name}`] ?? all?.[`minecraft:generic.${name}`] ?? all?.[`minecraft:player.${name}`];
    if (!v) return otherwise;
    const n = attribute.getAttributeValue(v);
    return Number.isFinite(n) ? n : otherwise;
  };
  /** Walking speed with the client's own sprint bonus. */
  const walkSpeed = (s: PhysState): number => {
    let v = s.attributes?.[physics.movementSpeedAttribute] ?? attribute.createAttributeValue(physics.playerSpeed);
    v = attribute.deleteAttributeModifier(v, physics.sprintingUUID);
    if (s.control.sprint) v = attribute.addAttributeModifier(v, { uuid: physics.sprintingUUID, amount: physics.sprintSpeed, operation: 2 });
    return attribute.getAttributeValue(v);
  };

  /** Scaffolding carries only somebody standing on it who does not sneak. */
  const PLATE: Shape[] = [[0, 0.875, 0, 1, 1, 1]];
  /** Powder snow catches who comes down from more than 2.5 blocks; slower ones sink in. */
  const CATCHES: Shape[] = [[0, 0, 0, 1, 0.9, 1]];
  const collisions = (s: PhysState, world: PhysWorld, q: Box): Box[] => {
    const out: Box[] = [];
    for (let y = Math.floor(q.minY) - 1; y <= Math.floor(q.maxY); y++)
      for (let z = Math.floor(q.minZ); z <= Math.floor(q.maxZ); z++)
        for (let x = Math.floor(q.minX); x <= Math.floor(q.maxX); x++) {
          const b = blockAt(world, x, y, z);
          if (!b) continue;
          let shapes = b.shapes;
          if (b.name === "scaffolding") shapes = s.pos.y > y + 1 - 1e-5 && !s.control.sneak ? PLATE : [];
          else if (b.name === "powder_snow" && s.vel.y < -0.62) shapes = CATCHES;
          for (const c of shapes) out.push({ minX: x + c[0], minY: y + c[1], minZ: z + c[2], maxX: x + c[3], maxY: y + c[4], maxZ: z + c[5] });
        }
    return out;
  };

  /** Which way the water in a cell pushes. */
  const flowOf = (world: PhysWorld, x: number, y: number, z: number, b: PhysBlock): Vec3 => {
    const own = ownHeight(b);
    const flow = new Vec3(0, 0, 0);
    for (const [dx, dz] of SIDES) {
      const side = blockAt(world, x + dx, y, z + dz);
      let by = 0;
      if (isWater(side)) by = own - ownHeight(side);
      else if (side && side.name !== "lava" && !solid(side)) {
        const under = ownHeight(blockAt(world, x + dx, y - 1, z + dz));
        if (under > 0) by = own - (under - WATER);
      }
      flow.x += dx * by;
      flow.z += dz * by;
    }
    if (b.name === "water" && b.metadata >= 8) {
      const wall = (q: PhysBlock | null) => solid(q) && !q!.name.endsWith("ice");
      if (SIDES.some(([dx, dz]) => wall(blockAt(world, x + dx, y, z + dz)) || wall(blockAt(world, x + dx, y + 1, z + dz)))) flow.normalize().translate(0, -6, 0);
    }
    return flow.normalize();
  };

  /** Depth of the water at the feet, and the push of the current. */
  const wade = (s: PhysState, world: PhysWorld): number => {
    const box = boxOf(s.pos);
    const minY = box.minY + 0.001;
    let depth = 0;
    let cells = 0;
    let px = 0;
    let py = 0;
    let pz = 0;
    for (let x = Math.floor(box.minX + 0.001); x < Math.ceil(box.maxX - 0.001); x++)
      for (let y = Math.floor(minY); y < Math.ceil(box.maxY - 0.001); y++)
        for (let z = Math.floor(box.minZ + 0.001); z < Math.ceil(box.maxZ - 0.001); z++) {
          const b = blockAt(world, x, y, z);
          if (!isWater(b)) continue;
          const top = y + (isWater(blockAt(world, x, y + 1, z)) ? 1 : ownHeight(b));
          if (top < minY) continue;
          depth = Math.max(depth, top - minY);
          const flow = flowOf(world, x, y, z, b!);
          const k = depth < 0.4 ? depth : 1;
          px += flow.x * k;
          py += flow.y * k;
          pz += flow.z * k;
          cells++;
        }
    const len = Math.hypot(px, py, pz);
    if (len > 0) {
      let k = 0.014 / cells;
      if (Math.abs(s.vel.x) < 0.003 && Math.abs(s.vel.z) < 0.003 && len * k < 0.0045) k = 0.0045 / len;
      s.vel.x += px * k;
      s.vel.y += py * k;
      s.vel.z += pz * k;
    }
    return depth;
  };
  const anyLiquid = (world: PhysWorld, b: Box): boolean => {
    for (let x = Math.floor(b.minX); x < Math.ceil(b.maxX); x++)
      for (let y = Math.floor(b.minY); y < Math.ceil(b.maxY); y++)
        for (let z = Math.floor(b.minZ); z < Math.ceil(b.maxZ); z++) {
          const q = blockAt(world, x, y, z);
          if (isWater(q) || q?.name === "lava") return true;
        }
    return false;
  };
  const inLava = (world: PhysWorld, p: Vec3): boolean => {
    const b = boxOf(p);
    for (let y = Math.floor(b.minY + 0.4); y <= Math.floor(b.maxY - 0.4); y++)
      for (let z = Math.floor(b.minZ + 0.1); z <= Math.floor(b.maxZ - 0.1); z++)
        for (let x = Math.floor(b.minX + 0.1); x <= Math.floor(b.maxX - 0.1); x++) if (blockAt(world, x, y, z)?.name === "lava") return true;
    return false;
  };

  const climbs = (world: PhysWorld, p: Vec3): PhysBlock | null => {
    const b = blockAt(world, p.x, p.y, p.z);
    if (!b) return null;
    if (CLIMBABLE.has(b.name)) return b;
    // an open trapdoor above a ladder that faces the same way
    if (!b.name.endsWith("_trapdoor")) return null;
    const t = b.getProperties();
    const below = blockAt(world, p.x, p.y - 1, p.z);
    return below?.name === "ladder" && String(t.open) === "true" && t.facing === below.getProperties().facing ? b : null;
  };

  /** The nearest block that carries the player; with `back` the one that did before a step that went this far. */
  const carrier = ({ pos: { x, y, z } }: PhysState, world: PhysWorld, back?: (block: string) => [x: number, z: number]): Column | null => {
    const w = physics.playerHalfWidth - 1e-7;
    const far = w + (back ? 1 : 0);
    const cy = Math.floor(y - 1e-5);
    let best: Column | null = null;
    let near = Infinity;
    for (let cx = Math.floor(x - far); cx <= Math.floor(x + far); cx++)
      for (let cz = Math.floor(z - far); cz <= Math.floor(z + far); cz++) {
        const d = (cx + 0.5 - x) ** 2 + (cz + 0.5 - z) ** 2;
        const q = d < near ? blockAt(world, cx, cy, cz) : null;
        if (!q || !q.shapes.length) continue;
        // (soul sand beside a full block does not reach up to the feet of somebody who stands on that one)
        if (rules.keepsGround) {
          const gone = back?.(q.name);
          const px = x - cx - (gone ? gone[0] : 0);
          const pz = z - cz - (gone ? gone[1] : 0);
          if (!q.shapes.some((b) => Math.abs(cy + b[4] - y) < 1e-5 && b[0] < px + w && b[3] > px - w && b[2] < pz + w && b[5] > pz - w)) continue;
        }
        near = d;
        best = [cx, cz];
      }
    return best;
  };
  /** How much of the way of a step on this block is left as speed after it. */
  const leftOver = (block: string) => (SLIPPERY[block] ?? 0.6) * 0.91 * (block === "slime_block" ? 0.41568 : slowdown(block));
  const footing = (s: PhysState, world: PhysWorld, back: (block: string) => [x: number, z: number]) => (rules.keepsGround && s.onGround ? carrier(s, world) ?? carrier(s, world, back) : null);

  /** The block whose surface counts: the one that carries the player (before 1.20 only where there is none under the middle). */
  const ground = (s: PhysState, world: PhysWorld, down: number): PhysBlock | null => {
    const { x, y, z } = s.pos;
    if (s.onGround && s.footing) return blockAt(world, s.footing[0], y - down, s.footing[1]);
    const under = blockAt(world, x, y - down, z);
    if (!s.onGround || rules.keepsGround || (under && under.shapes.length)) return under;
    const at = carrier(s, world);
    return at ? blockAt(world, at[0], y - down, at[1]) : under;
  };
  const surface = (s: PhysState, world: PhysWorld, factor: (name: string) => number, wet: boolean): number => {
    const own = blockAt(world, s.pos.x, s.pos.y, s.pos.z);
    const f = own ? factor(own.name) : 1;
    if (f !== 1 || (wet && own && (own.name === "water" || own.name === "bubble_column"))) return f;
    const below = ground(s, world, 0.500001);
    return below ? factor(below.name) : 1;
  };
  const slowdown = (name: string) => (name === "soul_sand" || name === "honey_block" ? 0.4 : 1);
  const jumpiness = (name: string) => (name === "honey_block" ? 0.5 : 1);

  /** Cobweb, berry bush, powder snow: the next step is only a part of it, and the speed is gone. */
  const stuckIn = (s: PhysState, world: PhysWorld): [number, number, number] | null => {
    const b = boxOf(s.pos);
    let k: [number, number, number] | null = null;
    s.isInWeb = false;
    for (let y = Math.floor(b.minY + 0.001); y <= Math.floor(b.maxY - 0.001); y++)
      for (let z = Math.floor(b.minZ + 0.001); z <= Math.floor(b.maxZ - 0.001); z++)
        for (let x = Math.floor(b.minX + 0.001); x <= Math.floor(b.maxX - 0.001); x++) {
          const name = blockAt(world, x, y, z)?.name;
          if (name === "cobweb") {
            k = [0.25, 0.05, 0.25];
            s.isInWeb = true;
          } else if (name === "sweet_berry_bush") k = [0.8, 0.75, 0.8];
          else if (name === "powder_snow" && blockAt(world, s.pos.x, s.pos.y, s.pos.z)?.name === "powder_snow") k = [0.9, 1.5, 0.9];
        }
    return k;
  };

  /** Bubble columns and sliding down a honey block. */
  const insideEffects = (s: PhysState, world: PhysWorld) => {
    const b = boxOf(s.pos);
    const vel = s.vel;
    for (let y = Math.floor(b.minY + 0.001); y <= Math.floor(b.maxY - 0.001); y++)
      for (let z = Math.floor(b.minZ + 0.001); z <= Math.floor(b.maxZ - 0.001); z++)
        for (let x = Math.floor(b.minX + 0.001); x <= Math.floor(b.maxX - 0.001); x++) {
          const q = blockAt(world, x, y, z);
          if (q?.name !== "bubble_column") continue;
          const open = /^(cave_|void_)?air$/.test(blockAt(world, x, y + 1, z)?.name ?? "");
          if (!q.metadata) vel.y = Math.max(open ? -0.9 : -0.3, vel.y - 0.03);
          else vel.y = Math.min(open ? 1.8 : 0.7, vel.y + (open ? 0.1 : 0.06));
        }
    if (s.onGround) return;
    const before = rules.lateEffects ? vel.y / 0.98 + 0.08 : vel.y;
    if (before >= -0.08) return;
    const near = 0.4375 + physics.playerHalfWidth;
    for (let y = Math.floor(b.minY); y <= Math.floor(b.maxY); y++)
      for (let z = Math.floor(b.minZ - 0.07); z <= Math.floor(b.maxZ + 0.07); z++)
        for (let x = Math.floor(b.minX - 0.07); x <= Math.floor(b.maxX + 0.07); x++) {
          if (blockAt(world, x, y, z)?.name !== "honey_block" || s.pos.y > y + 0.9375 - 1e-7) continue;
          // the honey is a little smaller than its cell, the body has to be in that cell
          if (!meets(b, { minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 })) continue;
          if (Math.abs(x + 0.5 - s.pos.x) + 1e-7 <= near && Math.abs(z + 0.5 - s.pos.z) + 1e-7 <= near) continue;
          if (before < -0.13) {
            vel.x *= -0.05 / before;
            vel.z *= -0.05 / before;
          }
          vel.y = rules.lateEffects ? (-0.05 - 0.08) * 0.98 : -0.05;
          return;
        }
  };

  const move = (s: PhysState, world: PhysWorld) => {
    const { vel, pos } = s;
    let dx = vel.x;
    let dy = vel.y;
    let dz = vel.z;
    const stuck = stuckIn(s, world);
    if (stuck) {
      dx *= stuck[0];
      dy *= stuck[1];
      dz *= stuck[2];
      vel.x = vel.y = vel.z = 0;
    }
    const start = boxOf(pos);

    if (s.control.sneak && s.onGround && dy <= 0) {
      const step = 0.05;
      const less = (d: number) => (d < step && d >= -step ? 0 : d > 0 ? d - step : d + step);
      const open = (x: number, z: number) => {
        // nothing to stand on within a step below
        const b = shifted(start, x, 0, z);
        const under = { ...b, minY: b.minY - stepHeight(s) - 1e-5, maxY: b.minY };
        return !collisions(s, world, under).some((o) => meets(o, under));
      };
      while (dx !== 0 && open(dx, 0)) dx = less(dx);
      while (dz !== 0 && open(0, dz)) dz = less(dz);
      while (dx !== 0 && dz !== 0 && open(dx, dz)) {
        dx = less(dx);
        dz = less(dz);
      }
    }
    const wantX = dx;
    const wantY = dy;
    const wantZ = dz;

    /** y first, then the longer of the two sides */
    const slide = (boxes: Box[], from: Box, x: number, y: number, z: number): [number, number, number] => {
      let b = from;
      const oy = reach(boxes, b, "Y", y);
      b = shifted(b, 0, oy, 0);
      const order: Array<"X" | "Z"> = Math.abs(x) < Math.abs(z) ? ["Z", "X"] : ["X", "Z"];
      const got = { X: x, Z: z };
      for (const axis of order) {
        got[axis] = reach(boxes, b, axis, got[axis]);
        b = shifted(b, axis === "X" ? got.X : 0, 0, axis === "Z" ? got.Z : 0);
      }
      return [got.X, oy, got.Z];
    };
    [dx, dy, dz] = slide(collisions(s, world, grown(start, dx, dy, dz)), start, dx, dy, dz);

    const step = stepHeight(s);
    const landed = dy !== wantY && wantY < 0;
    if (step > 0 && (s.onGround || landed) && (dx !== wantX || dz !== wantZ)) {
      // up any of the heights around, the lowest that gets further
      const from = landed ? shifted(start, 0, dy, 0) : start;
      const near = collisions(s, world, grown(grown(from, wantX, step, wantZ), 0, landed ? 0 : -1e-5, 0));
      const heights = new Set<number>();
      for (const o of near) for (const y of [o.minY, o.maxY]) {
        const h = y - from.minY;
        // (0: over a dip that is as wide as one step, onto the block behind it)
        if (h >= 0 && h <= step && Math.fround(h) !== Math.fround(dy)) heights.add(Math.fround(h));
      }
      for (const h of [...heights].sort((a, b) => a - b)) {
        const [x, y, z] = slide(near, from, wantX, h, wantZ);
        if (x * x + z * z > dx * dx + dz * dz) {
          dx = x;
          dz = z;
          dy = y + (from.minY - start.minY);
          break;
        }
      }
    }

    pos.x += dx;
    pos.y += dy;
    pos.z += dz;
    s.isCollidedHorizontally = Math.abs(dx - wantX) > 1e-5 || Math.abs(dz - wantZ) > 1e-5;
    s.isCollidedVertically = dy !== wantY;
    s.onGround = s.isCollidedVertically && wantY < 0;
    s.footing = footing(s, world, () => [dx, dz]);

    if (Math.abs(dx - wantX) > 1e-5) vel.x = 0;
    if (Math.abs(dz - wantZ) > 1e-5) vel.z = 0;
    const feet = ground(s, world, 0.2);
    if (dy !== wantY) vel.y = feet?.name === "slime_block" && !s.control.sneak && wantY < 0 ? -vel.y : 0;
    if (s.onGround && feet?.name === "slime_block" && !s.control.sneak && Math.abs(vel.y) < 0.1) {
      const k = 0.4 + Math.abs(vel.y) * 0.2;
      vel.x *= k;
      vel.z *= k;
    }
    if (!rules.lateEffects) insideEffects(s, world);
    if (rules.before115) {
      const b = boxOf(pos);
      for (let z = Math.floor(b.minZ + 0.001); z <= Math.floor(b.maxZ - 0.001); z++)
        for (let x = Math.floor(b.minX + 0.001); x <= Math.floor(b.maxX - 0.001); x++) {
          if (blockAt(world, x, b.minY + 0.001, z)?.name !== "soul_sand") continue;
          vel.x *= 0.4;
          vel.z *= 0.4;
        }
      return;
    }
    const slow = surface(s, world, slowdown, true);
    const k = slow + (1 - slow) * attr(s, "movement_efficiency", 0);
    vel.x *= k;
    vel.z *= k;
  };
  const stepHeight = (s: PhysState) => attr(s, "step_height", physics.stepHeight);

  const push = (s: PhysState, strafe: number, forward: number, by: number) => {
    const len = Math.hypot(strafe, forward);
    if (len * len < 1e-7) return;
    const k = by / Math.max(len, 1);
    const yaw = Math.PI - s.yaw;
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    s.vel.x -= (strafe * cos + forward * sin) * k;
    s.vel.z += (forward * cos - strafe * sin) * k;
  };

  const travel = (s: PhysState, world: PhysWorld, strafe: number, forward: number) => {
    const { vel, pos } = s;
    const falling = vel.y <= 0;
    const base = attr(s, "gravity", physics.gravity);
    const gravity = falling && s.slowFalling > 0 ? Math.min(base, 0.01) : base;

    if (s.isInWater || s.isInLava) {
      const fromY = pos.y;
      if (s.isInWater) {
        let keep = s.control.sprint ? 0.9 : 0.8;
        let by = 0.02;
        let ease = attr(s, "water_movement_efficiency", Math.min(s.depthStrider, 3) / 3);
        if (!s.onGround) ease *= 0.5;
        if (ease > 0) {
          keep += (0.54600006 - keep) * ease;
          by += (walkSpeed(s) - by) * ease;
        }
        if (s.dolphinsGrace > 0) keep = 0.96;
        push(s, strafe, forward, by);
        move(s, world);
        if (s.isCollidedHorizontally && climbs(world, pos)) vel.y = 0.2;
        vel.x *= keep;
        vel.y *= 0.8;
        vel.z *= keep;
        if (gravity !== 0 && !s.control.sprint) {
          vel.y = falling && Math.abs(vel.y - 0.005) >= 0.003 && Math.abs(vel.y - gravity / 16) < 0.003 ? -0.003 : vel.y - gravity / 16;
        }
      } else {
        push(s, strafe, forward, 0.02);
        move(s, world);
        vel.x *= 0.5;
        vel.y = vel.y * 0.5 - gravity / 4;
        vel.z *= 0.5;
      }
      const out = shifted(boxOf(pos), vel.x, vel.y + 0.6 - pos.y + fromY, vel.z);
      if (s.isCollidedHorizontally && !collisions(s, world, out).some((o) => meets(o, out)) && !anyLiquid(world, out)) vel.y = 0.3;
      return;
    }

    const under = ground(s, world, 0.500001);
    const grip = under ? (SLIPPERY[under.name] ?? 0.6) : 0.6;
    const keep = s.onGround ? grip * 0.91 : 0.91;
    push(s, strafe, forward, s.onGround ? walkSpeed(s) * (0.21600002 / (grip * grip * grip)) : s.control.sprint ? 0.025999999 : 0.02);
    const hold = climbs(world, pos);
    if (hold) {
      vel.x = Math.max(-0.15, Math.min(0.15, vel.x));
      vel.z = Math.max(-0.15, Math.min(0.15, vel.z));
      vel.y = Math.max(vel.y, -0.15);
      if (vel.y < 0 && s.control.sneak && hold.name !== "scaffolding") vel.y = 0;
    }
    move(s, world);
    if ((s.isCollidedHorizontally || s.control.jump) && climbs(world, pos)) vel.y = 0.2;
    if (s.levitation > 0) vel.y += (0.05 * s.levitation - vel.y) * 0.2;
    else vel.y -= gravity;
    vel.x *= keep;
    vel.y *= Math.fround(0.98);
    vel.z *= keep;
  };

  physics.simulatePlayer = (s, world) => {
    if (s.elytraFlying || s.fireworkRocketDuration > 0) return original.call(physics, s, world);
    const { vel } = s;
    // the state is made anew for every step: how far the last one went shows in the speed that is left of it
    s.footing = footing(s, world, (block) => [vel.x / leftOver(block), vel.z / leftOver(block)]);
    const using = usingItem();
    if (using || (s.control.sprint && tooHungry())) s.control = { ...s.control, sprint: false };
    const depth = wade(s, world);
    s.isInWater = depth > 0;
    s.isInLava = inLava(world, s.pos);
    if (s.isInWater && s.control.sneak) vel.y -= 0.04;

    if (Math.abs(vel.y) < 0.003) vel.y = 0;
    if (rules.jointStop) {
      if (vel.x * vel.x + vel.z * vel.z < 9e-6) vel.x = vel.z = 0;
    } else {
      if (Math.abs(vel.x) < 0.003) vel.x = 0;
      if (Math.abs(vel.z) < 0.003) vel.z = 0;
    }

    s.jumpPressed = s.control.jump || s.jumpQueued;
    if (s.jumpPressed) {
      if (s.jumpTicks > 0) s.jumpTicks--;
      // with the feet on the ground in shallow water it is a normal jump
      if ((s.isInWater && (!s.onGround || depth > (rules.before115 ? 0 : 0.4))) || s.isInLava) vel.y += 0.04;
      else if (s.onGround && s.jumpTicks === 0) {
        vel.y = attr(s, "jump_strength", Math.fround(0.42)) * surface(s, world, jumpiness, false) + 0.1 * s.jumpBoost;
        if (s.control.sprint) {
          const yaw = Math.PI - s.yaw;
          vel.x -= Math.sin(yaw) * 0.2;
          vel.z += Math.cos(yaw) * 0.2;
        }
        s.jumpTicks = 10;
      }
    } else s.jumpTicks = 0;
    s.jumpQueued = false;

    const crouched = rules.before115 ? s.control.sneak : (s.sneakedBefore ?? sneaked() ?? s.control.sneak);
    s.sneakedBefore = s.control.sneak;
    const slow = (crouched ? attr(s, "sneaking_speed", physics.sneakSpeed) : 1) * (using ? 0.2 : 1);
    travel(s, world, (Number(s.control.right) - Number(s.control.left)) * 0.98 * slow, (Number(s.control.forward) - Number(s.control.back)) * 0.98 * slow);
    if (rules.lateEffects) insideEffects(s, world);
    return s;
  };
}
