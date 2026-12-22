import { facesLikeStairs, facesTowardPlayer, oppositeFacing } from "./maneuver";

/**
 * Which neighbour a block has to be clicked against so it comes out the way the schematic wants
 * (issue #16): a wall torch on its wall, a hanging lantern on the ceiling, upside-down stairs
 * anywhere but on the floor below them.
 */
export type Offset = [number, number, number];
export type BlockProps = Record<string, string | number | boolean>;

const DOWN: Offset = [0, -1, 0];
const UP: Offset = [0, 1, 0];
const SIDES: Offset[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1]
];

const FACING: Record<string, Offset> = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  west: [-1, 0, 0],
  east: [1, 0, 0]
};

const base = (name: string) => name.replace(/^minecraft:/, "");
const isTrue = (v: unknown) => v === true || v === "true";
const flip = ([x, y, z]: Offset): Offset => [0 - x, 0 - y, 0 - z];

function hangsOnWall(name: string, props?: BlockProps): boolean {
  if (props?.face === "wall") return true;
  return (
    name === "ladder" ||
    name === "wall_torch" ||
    name === "tripwire_hook" ||
    name.endsWith("_wall_torch") ||
    name.endsWith("_wall_banner") ||
    name.endsWith("_wall_fan") ||
    name.endsWith("_wall_head") ||
    name.endsWith("_wall_skull") ||
    (name.endsWith("_wall_sign") && !name.endsWith("_hanging_sign"))
  );
}

/** Offset of the one block this block is fixed to, or null when it can stand anywhere. */
export function attachOffset(rawName: string, props?: BlockProps): Offset | null {
  const name = base(rawName);
  const facing = FACING[String(props?.facing ?? "")];
  if (hangsOnWall(name, props)) return facing ? flip(facing) : null;
  if (name === "cocoa") return facing ?? null;
  if (props?.face === "ceiling") return UP;
  if (name.endsWith("lantern") && props?.hanging !== undefined) return isTrue(props.hanging) ? UP : DOWN;
  if (name.endsWith("_hanging_sign") && !name.endsWith("_wall_hanging_sign")) return UP;
  if (name === "spore_blossom" || name === "hanging_roots") return UP;
  if (name === "pointed_dripstone" && props?.vertical_direction === "down") return UP;
  return null;
}

/** "top" / "bottom" for blocks that come in two halves, else null. */
export function wantedHalf(rawName: string, props?: BlockProps): "top" | "bottom" | null {
  const name = base(rawName);
  const half = name.endsWith("_slab") ? props?.type : name.endsWith("_stairs") || name.endsWith("_trapdoor") ? props?.half : null;
  return half === "top" || half === "bottom" ? half : null;
}

/** Neighbour offsets that give the wanted result, best first; null = no preference. */
export function preferredOffsets(rawName: string, props?: BlockProps): Offset[] | null {
  const fixed = attachOffset(rawName, props);
  if (fixed) return [fixed];
  const half = wantedHalf(rawName, props);
  if (!half) return null;
  let sides = SIDES;
  const facing = FACING[String(props?.facing ?? "")];
  // a trapdoor clicked on a side faces away from that side, whatever the player looks at
  if (facing && base(rawName).endsWith("_trapdoor")) sides = [flip(facing)];
  return half === "top" ? [UP, ...sides] : [DOWN, ...sides];
}

/** Direction the player has to look for the wanted `facing`, or null when it does not matter. */
export function lookFacing(rawName: string, props?: BlockProps, clicked?: Offset): string | null {
  const facing = String(props?.facing ?? "");
  if (!FACING[facing]) return null;
  const name = base(rawName);
  if (name.endsWith("_trapdoor")) return clicked && clicked[1] === 0 ? null : oppositeFacing(facing);
  if (props?.face === "ceiling" || props?.face === "floor") return facing;
  if (facesLikeStairs(name) || name === "observer" || /_(door|fence_gate|bed)$/.test(name)) return facing;
  if (name === "repeater" || name === "comparator") return oppositeFacing(facing);
  if (facesTowardPlayer(name)) return oppositeFacing(facing);
  return null;
}

/** Cardinal direction of a mineflayer yaw (0 = north, counter-clockwise). */
export function cardinalOfYaw(yaw: number): string {
  const quarter = Math.round(yaw / (Math.PI / 2));
  return ["north", "west", "south", "east"][((quarter % 4) + 4) % 4]!;
}

/** The mineflayer yaw that looks in a cardinal direction. */
export function yawOfCardinal(facing: string): number {
  const i = ["north", "west", "south", "east"].indexOf(facing);
  return (Math.max(0, i) * Math.PI) / 2;
}
