import { oppositeFacing } from "./maneuver";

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
const DIRECTIONS: Record<string, Offset> = { ...FACING, up: UP, down: DOWN };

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
  if (name === "bell") return props?.attachment === "ceiling" ? UP : String(props?.attachment).endsWith("_wall") && facing ? facing : null;
  if (hangsOnWall(name, props)) return facing ? flip(facing) : null;
  if (/^amethyst_cluster$|_amethyst_bud$/.test(name)) return props?.facing ? flip(DIRECTIONS[String(props.facing)] ?? UP) : null;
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

/** Blocks that point away from the face they are clicked on. */
const POINTS_AWAY = /^(end_rod|(.*_)?lightning_rod|(.*_)?shulker_box)$/;

/** Neighbour offsets that give the wanted result, best first; null = no preference. */
export function preferredOffsets(rawName: string, props?: BlockProps): Offset[] | null {
  const fixed = attachOffset(rawName, props);
  if (fixed) return [fixed];
  const name = base(rawName);
  const half = wantedHalf(name, props);
  const facing = String(props?.facing ?? "");
  if (half) {
    // a trapdoor clicked on a side faces away from that side, whatever the player looks at
    const sides = FACING[facing] && name.endsWith("_trapdoor") ? [flip(FACING[facing]!)] : SIDES;
    return half === "top" ? [UP, ...sides] : [DOWN, ...sides];
  }
  if (props?.axis === "y") return [DOWN, UP];
  if (props?.axis === "x") return [FACING.east!, FACING.west!];
  if (props?.axis === "z") return [FACING.south!, FACING.north!];
  if (name === "hopper" && DIRECTIONS[facing]) return facing === "down" ? [DOWN, UP] : [FACING[facing]!];
  if (POINTS_AWAY.test(name) && DIRECTIONS[facing]) return [flip(DIRECTIONS[facing]!)];
  if (name.endsWith("_wall_hanging_sign") && FACING[facing]) return facing === "north" || facing === "south" ? [FACING.east!, FACING.west!] : [FACING.south!, FACING.north!];
  if (name === "bell") return [DOWN];
  return null;
}

/** Clicked anywhere else the block comes out wrong: it waits for such a neighbour or gets a temporary one. */
export function needsNeighbor(rawName: string, props?: BlockProps): boolean {
  if (attachOffset(rawName, props)) return true;
  const half = wantedHalf(rawName, props);
  return half ? half === "top" : preferredOffsets(rawName, props) !== null;
}

/** Where to look while clicking. `yaw` in mineflayer radians within `tolerance`; pitch null = at the block. */
export interface Look {
  yaw: number;
  tolerance: number;
  pitch: number | null;
}

const LEVEL = 0;
const DOWNWARD = -1.45;
const UPWARD = 1.45;
/** the block looks the way the player looks */
const LIKE_PLAYER = /(_stairs|_door|_fence_gate|_bed|^(soul_)?campfire|^decorated_pot|^calibrated_sculk_sensor)$/;
/** the block looks at the player */
const AT_PLAYER =
  /^(furnace|blast_furnace|smoker|(.*_)?chest|lectern|loom|stonecutter|beehive|bee_nest|chiseled_bookshelf|carved_pumpkin|jack_o_lantern|big_dripleaf|small_dripleaf|end_portal_frame|repeater|comparator|vault|pink_petals|wildflowers|leaf_litter|.*_glazed_terracotta|.*_shelf|.*copper_golem_statue)$/;
/** these take one of six directions, also up and down */
const SIX_WAY = /^(piston|sticky_piston|dispenser|dropper|barrel|observer|(chain_|repeating_)?command_block)$/;
/** stands on the floor, but the same item also hangs on a wall */
const STANDING = /^((redstone_|soul_|copper_)?torch|.*_(sign|banner|skull|head|fan))$/;

/** Direction the player has to look for the wanted state, or null when it does not matter. */
export function lookFor(rawName: string, props?: BlockProps, clicked?: Offset): Look | null {
  const name = base(rawName);
  const facing = String(props?.facing ?? "");
  const at = (dir: string, pitch: number | null, tolerance = 0.7): Look => ({ yaw: yawOfCardinal(dir), tolerance, pitch });

  if (name === "crafter") {
    const [front, top] = String(props?.orientation ?? "").split("_");
    if (front === "up") return at(top!, DOWNWARD);
    if (front === "down") return at(oppositeFacing(top!), UPWARD);
    return FACING[front ?? ""] ? at(oppositeFacing(front!), LEVEL) : null;
  }
  if (SIX_WAY.test(name) && DIRECTIONS[facing]) {
    const same = name === "observer";
    if (facing === "up" || facing === "down") return { yaw: 0, tolerance: Math.PI, pitch: (facing === "up") === same ? UPWARD : DOWNWARD };
    return at(same ? facing : oppositeFacing(facing), LEVEL);
  }
  if (name === "pointed_dripstone") return { yaw: 0, tolerance: Math.PI, pitch: props?.vertical_direction === "down" ? UPWARD : DOWNWARD };
  if (/^((detector|powered|activator)_)?rail$/.test(name)) {
    const shape = String(props?.shape ?? "");
    return shape === "north_south" || /^ascending_(north|south)$/.test(shape) ? at("north", null) : shape === "east_west" || shape.startsWith("ascending_") ? at("east", null) : null;
  }
  // signs and banners show their front to the player, heads look away
  const rotation = Number(props?.rotation);
  if (props?.rotation !== undefined && Number.isFinite(rotation)) {
    const degrees = rotation * 22.5 - (/_(skull|head)$/.test(name) ? 0 : 180);
    return { yaw: Math.PI - (degrees * Math.PI) / 180, tolerance: 0.12, pitch: name.endsWith("_hanging_sign") ? null : DOWNWARD };
  }
  if (!FACING[facing]) return STANDING.test(name) ? { yaw: 0, tolerance: Math.PI, pitch: DOWNWARD } : null;

  if (name.endsWith("_trapdoor")) return clicked && clicked[1] === 0 ? null : at(oppositeFacing(facing), null);
  if (props?.face === "ceiling") return at(facing, UPWARD);
  if (props?.face === "floor") return at(facing, DOWNWARD);
  if (name === "bell") return props?.attachment === "floor" || props?.attachment === "ceiling" ? at(facing, null) : null;
  if (name === "anvil" || name.endsWith("_anvil")) return at(TURN_LEFT[facing]!, null);
  if (name === "cocoa") return at(facing, LEVEL);
  if (hangsOnWall(name, props) || name.endsWith("_wall_hanging_sign")) return at(oppositeFacing(facing), LEVEL);
  if (LIKE_PLAYER.test(name)) return at(facing, null);
  if (AT_PLAYER.test(name)) return at(oppositeFacing(facing), null);
  return null;
}

const TURN_LEFT: Record<string, string> = { north: "west", west: "south", south: "east", east: "north" };

/** The four cells beside a door; empty for everything else. */
export function hingeNeighbors(name: string, props?: BlockProps): Offset[] {
  const facing = FACING[String(props?.facing ?? "")];
  if (!name.endsWith("_door") || !facing || props?.half === "upper") return [];
  const [x, , z] = facing;
  return [0, 1].flatMap((y): Offset[] => [[z, y, x], [0 - z, y, 0 - x]]);
}

/** Where on the face to click so a door gets its hinge on the wanted side. */
export function hingeCursor(name: string, props?: BlockProps): { x: number; z: number } | null {
  const facing = FACING[String(props?.facing ?? "")];
  if (!name.endsWith("_door") || !facing || (props?.hinge !== "left" && props?.hinge !== "right")) return null;
  // left and right as seen by someone looking through the door
  const right = props.hinge === "right" ? 0.3 : -0.3;
  return { x: 0.5 - facing[2] * right, z: 0.5 + facing[0] * right };
}

/** What a placement decides; everything else (open, powered, neighbours) changes by itself. */
const DECIDED = ["axis", "facing", "half", "type", "hinge", "rotation", "face", "orientation", "vertical_direction", "attachment"];

/** The block has the right name but was put down the wrong way round. */
export function isTurned(rawName: string, wanted: BlockProps | undefined, now: BlockProps): boolean {
  if (!wanted) return false;
  const name = base(rawName);
  return DECIDED.some((k) => {
    if (wanted[k] === undefined || now[k] === undefined) return false;
    if (k === "type" && (!name.endsWith("_slab") || wanted.type === "double")) return false;
    if (k === "attachment" && String(wanted.attachment).endsWith("_wall")) return !String(now.attachment).endsWith("_wall");
    return String(wanted[k]) !== String(now[k]);
  });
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
