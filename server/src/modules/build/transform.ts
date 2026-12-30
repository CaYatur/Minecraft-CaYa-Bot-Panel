import type { SchematicBlock } from "./types";

export type RotateY = 0 | 90 | 180 | 270;

export interface BuildTransform {
  /** Y ekseni etrafında saat yönü (üstten bakınca) derece */
  rotateY?: RotateY;
  /** X eksenine göre aynala (dx → -dx) */
  mirrorX?: boolean;
  /** Z eksenine göre aynala (dz → -dz) */
  mirrorZ?: boolean;
}

/**
 * Göreli blokları döndür / aynala + yaygın block-state (facing/axis) dönüşümü.
 * Sonra 0-tabanlı köşeye normalize et.
 */
export function applyTransform(
  blocks: SchematicBlock[],
  transform: BuildTransform = {}
): { blocks: SchematicBlock[]; width: number; height: number; length: number } {
  const rot = (Number(transform.rotateY) || 0) as RotateY;
  const mx = Boolean(transform.mirrorX);
  const mz = Boolean(transform.mirrorZ);

  let mapped = blocks.map((b) => {
    let { dx, dy, dz } = b;
    if (mx) dx = -dx;
    if (mz) dz = -dz;
    const [rx, rz] = rotateY(dx, dz, rot);
    const properties = transformProperties(b.properties, rot, mx, mz);
    return { ...b, dx: rx, dy, dz: rz, properties };
  });

  if (!mapped.length) {
    return { blocks: [], width: 0, height: 0, length: 0 };
  }

  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const b of mapped) {
    minX = Math.min(minX, b.dx);
    minY = Math.min(minY, b.dy);
    minZ = Math.min(minZ, b.dz);
    maxX = Math.max(maxX, b.dx);
    maxY = Math.max(maxY, b.dy);
    maxZ = Math.max(maxZ, b.dz);
  }

  mapped = mapped.map((b) => ({
    ...b,
    dx: b.dx - minX,
    dy: b.dy - minY,
    dz: b.dz - minZ
  }));

  return {
    blocks: mapped,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    length: maxZ - minZ + 1
  };
}

function rotateY(x: number, z: number, deg: RotateY): [number, number] {
  switch (deg) {
    case 90:
      return [-z, x];
    case 180:
      return [-x, -z];
    case 270:
      return [z, -x];
    default:
      return [x, z];
  }
}

type Props = Record<string, string | number | boolean>;
const SIDES: readonly string[] = ["north", "east", "south", "west"];

/** The state of a block that was mirrored and then turned, as the game gives it when it places a structure that way. */
export function transformProperties(props: Props | undefined, rot: RotateY, mirrorX: boolean, mirrorZ: boolean): Props | undefined {
  if (!props || (!rot && !mirrorX && !mirrorZ)) return props ? { ...props } : undefined;
  const steps = rot / 90;
  /** where a side ends up; up and down stay */
  const side = (name: string): string => {
    const i = SIDES.indexOf(name);
    if (i < 0) return name;
    return SIDES[(i + ((i % 2 ? mirrorX : mirrorZ) ? 2 : 0) + steps) % 4]!;
  };
  // one mirror swaps left and right, a second one swaps them back
  const hand = (v: string) => (mirrorX === mirrorZ ? v : v.replace(/left|right/, (h) => (h === "left" ? "right" : "left")));
  const railShape = (v: string): string => {
    const ends = v.split("_");
    if (ends[0] === "ascending") return `ascending_${side(ends[1]!)}`;
    if (!ends.every((e) => SIDES.includes(e))) return hand(v); // stairs
    // the game says north_south, east_west and south_east, never the other way round
    return ends.map(side).sort((p, q) => rank(p) - rank(q)).join("_");
  };
  const rank = (s: string) => ["north", "south", "east", "west"].indexOf(s);

  const out: Props = {};
  for (const [key, value] of Object.entries(props)) {
    const text = String(value).toLowerCase();
    if (SIDES.includes(key)) out[side(key)] = value; // vines, fences, redstone
    else if (key === "facing" || key === "facing_horizontal") out[key] = side(text);
    else if (key === "axis") out[key] = steps % 2 && text !== "y" ? (text === "x" ? "z" : "x") : text;
    else if (key === "rotation" && /^\d+$/.test(text)) {
      // signs, banners and heads: sixteenths of a turn from the south
      let r = Number(text);
      if (mirrorX) r = 16 - r;
      if (mirrorZ) r = 24 - r;
      r = (r + steps * 4) % 16;
      out[key] = typeof value === "number" ? r : String(r);
    } else if (key === "rotation") out[key] = side(text);
    else if (key === "orientation") out[key] = text.split("_").map(side).join("_"); // crafter
    else if (key === "shape") out[key] = railShape(text);
    else if (key === "hinge" || key === "type" || key === "side_chain") out[key] = hand(text);
    else out[key] = value;
  }
  return out;
}

export function normalizeRotateY(v: unknown): RotateY {
  const n = Number(v) || 0;
  const r = ((n % 360) + 360) % 360;
  if (r === 90 || r === 180 || r === 270) return r;
  return 0;
}
