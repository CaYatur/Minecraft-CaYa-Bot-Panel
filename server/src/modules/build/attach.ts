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

/** The neighbours to click so the block comes out as wanted, best first; null = any of them will do. */
export function clickOffsets(rawName: string, props?: BlockProps): Offset[] | null {
  const name = base(rawName);
  const prefer = preferredOffsets(name, props);
  if (prefer) return prefer;
  // clicked on a wall they would hang on it; a door gets its hinge from the spot on the floor
  if (STANDING.test(name) || props?.face === "floor" || hingeCursor(name, props)) return [DOWN];
  if (/^(vine|glow_lichen|sculk_vein|resin_clump)$/.test(name)) {
    const sides = Object.keys(DIRECTIONS).filter((dir) => isTrue(props?.[dir]));
    return sides.length ? sides.map((dir) => DIRECTIONS[dir]!) : null;
  }
  return null;
}

/** From where to where on the axes x, y, z (0 to 1) a side has to be clicked. */
export type SidePart = { [axis: number]: [number, number] };

/** The part of the clicked side that gives the wanted half or hinge; null = all of it. */
export function sidePart(rawName: string, props: BlockProps | undefined, at: Offset): SidePart | null {
  const name = base(rawName);
  if (at[1] === 0) {
    const half = wantedHalf(name, props);
    return half && { 1: half === "top" ? [0.5, 1] : [0, 0.5] };
  }
  const hinge = hingeCursor(name, props);
  if (!hinge) return null;
  const from = (at: number): [number, number] => (at > 0.5 ? [0.5, 1] : [0, 0.5]);
  return hinge.x !== 0.5 ? { 0: from(hinge.x) } : { 2: from(hinge.z) };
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

/** Looking that way while clicking gives the wanted direction. */
export function lookFits(look: Look, yaw: number, pitch: number): boolean {
  const off = Math.abs(Math.atan2(Math.sin(yaw - look.yaw), Math.cos(yaw - look.yaw)));
  if (off > look.tolerance) return false;
  if (look.pitch === null) return true;
  // the game takes the main direction of the look
  const steep = Math.tan(Math.abs(pitch));
  return look.pitch === LEVEL ? steep < Math.cos(off) - 0.05 : pitch * look.pitch > 0 && steep > 1.05;
}

/**
 * Direction the player has to look for the wanted state, or null when it does not matter. `clicked` = the
 * neighbour that is clicked: the game asks that one first, before it takes the direction of the look.
 */
export function lookFor(rawName: string, props?: BlockProps, clicked?: Offset): Look | null {
  const name = base(rawName);
  const facing = String(props?.facing ?? "");
  const at = (dir: string, pitch: number | null, tolerance = 0.7): Look => ({ yaw: yawOfCardinal(dir), tolerance, pitch });
  const upright = Boolean(clicked && clicked[1] !== 0);
  if (clicked && (hangsOnWall(name, props) || name === "cocoa") && attachOffset(name, props)?.every((v, i) => v === clicked[i])) return null;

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
  // on the floor or under a ceiling one looks down or up at it anyway
  if (name === "pointed_dripstone") return upright ? null : { yaw: 0, tolerance: Math.PI, pitch: props?.vertical_direction === "down" ? UPWARD : DOWNWARD };
  if (/^((detector|powered|activator)_)?rail$/.test(name)) {
    const shape = String(props?.shape ?? "");
    return shape === "north_south" || /^ascending_(north|south)$/.test(shape) ? at("north", null) : shape === "east_west" || shape.startsWith("ascending_") ? at("east", null) : null;
  }
  // signs and banners show their front to the player, heads look away
  const rotation = Number(props?.rotation);
  if (props?.rotation !== undefined && Number.isFinite(rotation)) {
    const degrees = rotation * 22.5 - (/_(skull|head)$/.test(name) ? 0 : 180);
    return { yaw: Math.PI - (degrees * Math.PI) / 180, tolerance: 0.15, pitch: upright || name.endsWith("_hanging_sign") ? null : DOWNWARD };
  }
  if (!FACING[facing]) return STANDING.test(name) && !upright ? { yaw: 0, tolerance: Math.PI, pitch: DOWNWARD } : null;

  if (name.endsWith("_trapdoor")) return clicked && clicked[1] === 0 ? null : at(oppositeFacing(facing), null);
  if (props?.face === "ceiling") return at(facing, upright ? null : UPWARD);
  if (props?.face === "floor") return at(facing, upright ? null : DOWNWARD);
  if (name === "bell") return props?.attachment === "floor" || props?.attachment === "ceiling" ? at(facing, null) : null;
  if (name === "anvil" || name.endsWith("_anvil")) return at(TURN_LEFT[facing]!, null);
  if (name === "cocoa") return at(facing, LEVEL);
  if (name.endsWith("_wall_hanging_sign")) return at(oppositeFacing(facing), clicked ? null : LEVEL);
  if (hangsOnWall(name, props)) return at(oppositeFacing(facing), LEVEL);
  if (LIKE_PLAYER.test(name)) return at(facing, null);
  if (AT_PLAYER.test(name)) return at(oppositeFacing(facing), null);
  return null;
}

const TURN_LEFT: Record<string, string> = { north: "west", west: "south", south: "east", east: "north" };

/** The cells left and right of a door as seen by someone looking through it; null for everything else. */
export function doorSides(name: string, props?: BlockProps): { left: Offset; right: Offset } | null {
  const facing = FACING[String(props?.facing ?? "")];
  if (!name.endsWith("_door") || !facing || props?.half === "upper") return null;
  const [x, , z] = facing;
  return { left: [z, 0, 0 - x], right: [0 - z, 0, x] };
}

/** The four cells beside a door; empty for everything else. */
export function hingeNeighbors(name: string, props?: BlockProps): Offset[] {
  const sides = doorSides(name, props);
  return sides ? [0, 1].flatMap((y): Offset[] => [sides.left, sides.right].map(([x, , z]) => [x, y, z])) : [];
}

/** What stands beside a door: full blocks (0 to 2, one per half) and other doors. */
export interface BesideDoor {
  walls: { left: number; right: number };
  doors: { left: boolean; right: boolean };
}

/** The hinge the game gives a door put down there: on the side with more wall, away from another door, else (null) where it was clicked. */
export function hingeBeside({ walls, doors }: BesideDoor): "left" | "right" | null {
  if ((doors.left && !doors.right) || walls.right > walls.left) return "right";
  if ((doors.right && !doors.left) || walls.left > walls.right) return "left";
  return null;
}

/** The side whose finished walls would push the hinge of this door to the wrong side: it has to go in before them. */
export function hingeSpoiledBy(hinge: unknown, walls: BesideDoor["walls"]): "left" | "right" | null {
  if (hinge === "left" && walls.right > walls.left) return "right";
  if (hinge === "right" && walls.left > walls.right) return "left";
  return null;
}

/** The hinge comes out right with another door standing at `beside`; null when that cell is not beside this door. */
function hingeFitsDoor(name: string, props: BlockProps | undefined, beside: Offset): boolean | null {
  const sides = doorSides(name, props);
  const is = (o: Offset) => o[0] === beside[0] && o[2] === beside[2];
  if (!sides || props?.hinge === undefined) return null;
  return is(sides.left) ? props.hinge === "right" : is(sides.right) ? props.hinge === "left" : null;
}

/**
 * Two doors side by side, `beside` = where the other one is: the second one gets its hinge from the first.
 * True when this one has to be the second. Never true for both of them.
 */
export function goesAfterDoor(name: string, props: BlockProps | undefined, beside: Offset, other: { name: string; props?: BlockProps }): boolean {
  return hingeFitsDoor(name, props, beside) === true && hingeFitsDoor(other.name, other.props, flip(beside)) === false;
}

const CLOCKWISE: Record<string, string> = { north: "east", east: "south", south: "west", west: "north" };
const sameCell = (a: Offset | null, b: Offset | null) => a === b || Boolean(a && b && a.every((v, i) => v === b[i]));

/** Where the other half of a double chest stands; null for a single one. */
export function chestPartner(props: BlockProps): Offset | null {
  const right = CLOCKWISE[String(props.facing ?? "")];
  if (!right || (props.type !== "left" && props.type !== "right")) return null;
  return FACING[props.type === "left" ? right : oppositeFacing(right)] ?? null;
}

/**
 * A chest joins a single one beside it on its own, but not while the player sneaks: then it only joins the
 * one it is clicked on. True = sneak for this click, false = do not, null = it comes out wrong either way.
 * `single` = the facing of a single chest of the same kind in a cell, seen from the new one.
 */
export function chestSneak(props: BlockProps, at: Offset, opens: boolean, single: (o: Offset) => string | null): boolean | null {
  const facing = String(props.facing ?? "");
  const [cw, ccw] = [FACING[CLOCKWISE[facing] ?? ""], FACING[oppositeFacing(CLOCKWISE[facing] ?? "")]];
  if (!cw || !ccw) return opens;
  const half = chestPartner(props);
  // the first half stands alone until the other one comes
  const wanted = half && single(half) === facing ? half : null;
  const alone = single(cw) === facing ? cw : single(ccw) === facing ? ccw : null;
  if (!opens && sameCell(alone, wanted)) return false;
  const clicked = at[1] === 0 ? single(at) : null;
  const joined = clicked && FACING[clicked]![0] === 0 !== (at[0] === 0) ? at : null;
  return sameCell(joined, wanted) ? true : null;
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
  return turnedProps(rawName, wanted, now).length > 0;
}

/** What is wrong with it: "axis", "facing", "half", … */
export function turnedProps(rawName: string, wanted: BlockProps | undefined, now: BlockProps): string[] {
  if (!wanted) return [];
  const name = base(rawName);
  return DECIDED.filter((k) => {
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
