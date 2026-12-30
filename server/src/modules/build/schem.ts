import type { SchematicBlock } from "./types";
import { isCompound, readNbt, type NbtCompound } from "./nbt";

/** Reads .schem files of all three versions, and .schematic files from before Minecraft 1.13. Nothing here touches the disk. */

type Props = Record<string, string | number | boolean>;
export interface SchemFile {
  blocks: SchematicBlock[];
  width: number;
  height: number;
  length: number;
  /** data version of the game that saved it; 0 = before 1.13, null = the file does not say */
  dataVersion: number | null;
}

const EMPTY = new Set(["air", "cave_air", "void_air", "structure_void"]);
export const isEmptyName = (name: string) => EMPTY.has(name);

/** "minecraft:oak_door[half=lower,open=false]" */
export function parseState(state: string): { name: string; properties?: Props } {
  const m = /^(?:minecraft:)?([^[]+)(?:\[(.*)\])?$/.exec(state.trim());
  if (!m) return { name: "air" };
  const pairs = (m[2] ?? "").split(",").flatMap((p) => {
    const [k, v] = p.split("=");
    return k && v !== undefined ? [[k.trim(), v.trim()] as const] : [];
  });
  return pairs.length ? { name: m[1]!, properties: Object.fromEntries(pairs) } : { name: m[1]! };
}

export function parseSchem(file: Buffer, maxBlocks: number): SchemFile {
  let root = readNbt(file);
  if (isCompound(root.Schematic)) root = root.Schematic; // version 3
  const size = (k: string) => (Number(root[k]) || 0) & 0xffff;
  const dim = { width: size("Width"), height: size("Height"), length: size("Length") };
  if (!dim.width || !dim.height || !dim.length) throw new Error("the file has no size");
  if (root.Blocks instanceof Int8Array) return { ...dim, dataVersion: 0, blocks: readNumbered(root, root.Blocks, dim, maxBlocks) };

  const box = isCompound(root.Blocks) ? root.Blocks : root;
  const [palette, data] = [box.Palette, box.Data ?? root.BlockData];
  if (!isCompound(palette) || !(data instanceof Int8Array)) throw new Error("the file has no list of blocks");
  const states: Array<{ name: string; properties?: Props } | undefined> = [];
  for (const [state, i] of Object.entries(palette)) states[Number(i)] = parseState(state);
  const blocks: SchematicBlock[] = [];
  let at = 0;
  for (let dy = 0; dy < dim.height; dy++)
    for (let dz = 0; dz < dim.length; dz++)
      for (let dx = 0; dx < dim.width; dx++) {
        let index = 0;
        for (let shift = 0; ; shift += 7) {
          const b = data[at++];
          if (b === undefined || shift > 28) throw new Error("the list of blocks is cut off");
          index |= (b & 0x7f) << shift;
          if (!(b & 0x80)) break;
        }
        const s = states[index];
        if (!s) throw new Error("the list of blocks is damaged");
        add(blocks, dx, dy, dz, s, maxBlocks);
      }
  return { ...dim, dataVersion: typeof root.DataVersion === "number" ? root.DataVersion : null, blocks };
}

function add(blocks: SchematicBlock[], dx: number, dy: number, dz: number, s: { name: string; properties?: Props }, maxBlocks: number) {
  if (isEmptyName(s.name)) return;
  if (blocks.length >= maxBlocks) throw new Error(`more than ${maxBlocks} blocks`);
  // every block gets its own properties: a turned build changes them
  blocks.push(s.properties ? { dx, dy, dz, name: s.name, properties: { ...s.properties } } : { dx, dy, dz, name: s.name });
}

/** Block and item numbers from before 1.13 ("5:2") with the name they got then ("minecraft:birch_planks"). */
export function oldNumbers(): { blocks: Record<string, string>; items: Record<string, string> } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require("minecraft-data") as { legacy: { pc: { blocks: Record<string, string>; items: Record<string, string> } } }).legacy.pc;
}

export const COLORS = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
const SKULLS = ["skeleton", "wither_skeleton", "zombie", "player", "creeper", "dragon"];
export const POTTED: Record<string, number> = { red_flower: 38, yellow_flower: 37, sapling: 6, red_mushroom: 40, brown_mushroom: 39, cactus: 81, deadbush: 32, tallgrass: 31 };
/** clockwise of the way a chest looks: there is the partner of a "left" half */
const CLOCKWISE: Record<string, [number, number]> = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] };

/** Block numbers with a data value, as before 1.13. A few things only came out together with the block next to them. */
function readNumbered(root: NbtCompound, ids: Int8Array, { width, height, length }: { width: number; height: number; length: number }, maxBlocks: number): SchematicBlock[] {
  const table = oldNumbers().blocks;
  const volume = width * height * length;
  const data = root.Data instanceof Int8Array ? root.Data : new Int8Array(volume);
  const high = root.AddBlocks instanceof Int8Array ? root.AddBlocks : null;
  if (ids.length < volume) throw new Error("the list of blocks is cut off");
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= width || y >= height || z >= length ? -1 : (y * length + z) * width + x);
  const idAt = (i: number) => (i < 0 ? 0 : (ids[i]! & 0xff) | (high ? ((high[i >> 1] ?? 0) >> (i & 1 ? 4 : 0) & 0xf) << 8 : 0));
  const known = new Map<string, { name: string; properties?: Props }>();
  const state = (i: number) => {
    const [id, meta] = [idAt(i), (data[i] ?? 0) & 0xf];
    const key = `${id}:${meta}`;
    let s = known.get(key);
    // a data value nobody wrote down: the plain block; a number nobody knows: say so
    if (!s) known.set(key, (s = parseState(table[key] ?? table[`${id}:0`] ?? `block number ${id}`)));
    return s;
  };

  const out: SchematicBlock[] = [];
  const extras = new Map<number, NbtCompound>();
  for (const e of Array.isArray(root.TileEntities) ? root.TileEntities : []) {
    if (isCompound(e)) extras.set(at(Number(e.x), Number(e.y), Number(e.z)), e);
  }
  for (let y = 0; y < height; y++)
    for (let z = 0; z < length; z++)
      for (let x = 0; x < width; x++) {
        const i = at(x, y, z);
        const id = idAt(i);
        if (!id) continue;
        let { name, properties: p } = state(i);
        const above = at(x, y + 1, z);
        const below = at(x, y - 1, z);
        const extra = extras.get(i);
        if (name.endsWith("_door")) {
          // the lower half knows facing and open, the upper one hinge and powered
          const other = p?.half === "lower" ? above : below;
          const o = idAt(other) === id ? state(other).properties : undefined;
          if (o && o.half !== p?.half) p = p?.half === "lower" ? { ...p, hinge: o.hinge!, powered: o.powered! } : { ...p, facing: o.facing!, open: o.open! };
        } else if (id === 175 && p?.half === "upper" && idAt(below) === id) {
          name = state(below).name;
        } else if (/chest$/.test(name) && p?.type === "single") {
          const [cx, cz] = CLOCKWISE[String(p.facing)] ?? [0, 0];
          const same = (n: number) => idAt(n) === id && state(n).properties?.facing === p!.facing;
          p = { ...p, type: same(at(x + cx, y, z + cz)) ? "left" : same(at(x - cx, y, z - cz)) ? "right" : "single" };
        } else if (extra) {
          ({ name, properties: p } = toldBy(extra, name, p));
        }
        add(out, x, y, z, { name, properties: p }, maxBlocks);
      }
  return out;
}

/** The colour of a bed or a banner, whose head it is and what grows in a pot: not in the number, but in the data beside it. */
export function toldBy(extra: Record<string, unknown>, name: string, properties?: Props): { name: string; properties?: Props } {
  if (name === "red_bed" && typeof extra.color === "number") return { name: `${COLORS[extra.color & 15]}_bed`, properties };
  if (/^white_(wall_)?banner$/.test(name) && typeof extra.Base === "number") return { name: name.replace("white", COLORS[15 - (extra.Base & 15)]!), properties };
  if (/^skeleton_(wall_)?skull$/.test(name)) {
    const kind = SKULLS[Number(extra.SkullType) || 0] ?? "skeleton";
    const rotation = String((Number(extra.Rot) || 0) & 15);
    return { name: `${kind}${name.includes("_wall_") ? "_wall" : ""}_${/skeleton/.test(kind) ? "skull" : "head"}`, properties: properties?.rotation === undefined ? properties : { ...properties, rotation } };
  }
  if (/^(flower_pot$|potted_)/.test(name)) {
    const plant = typeof extra.Item === "string" ? POTTED[extra.Item.replace("minecraft:", "")] : Number(extra.Item);
    const inside = plant && oldNumbers().blocks[`${plant}:${Number(extra.Data) || 0}`];
    if (inside) return { name: `potted_${parseState(inside).name}`, properties };
  }
  return { name, properties };
}

/** Same block, other name: the older one first. */
const RENAMED: ReadonlyArray<readonly [string, string]> = [
  ["sign", "oak_sign"],
  ["wall_sign", "oak_wall_sign"],
  ["grass_path", "dirt_path"],
  ["grass", "short_grass"],
  ["chain", "iron_chain"]
];
const BEFORE_1_14 = 1901;

/** What a block or an item with a name from 1.13 is called today. */
export const nameToday = (name: string) => (name === "stone_slab" ? "smooth_stone_slab" : (RENAMED.find(([older]) => older === name)?.[1] ?? name));

/**
 * Blocks by the names the server's version uses. One it does not know at all is left out and counted: a
 * bot would look for its item for ever.
 */
export function fitToVersion(blocks: SchematicBlock[], knows: (name: string) => boolean, dataVersion: number | null = null): { blocks: SchematicBlock[]; unknown: Record<string, number> } {
  const unknown: Record<string, number> = {};
  const names = new Map<string, string | null>();
  const nameFor = (name: string): string | null => {
    if (name === "stone_slab" && dataVersion !== null && dataVersion < BEFORE_1_14 && knows("smooth_stone_slab")) return "smooth_stone_slab";
    if (knows(name)) return name;
    // before 1.13 every pumpkin had a face, and before 1.12 every bed was red
    if (name === "pumpkin" && knows("carved_pumpkin")) return "carved_pumpkin";
    if (name.endsWith("_bed") && knows("red_bed")) return "red_bed";
    const other = RENAMED.find((r) => r.includes(name))?.find((n) => n !== name && knows(n));
    return other ?? null;
  };
  const out: SchematicBlock[] = [];
  // kelp and blocks with water in them came with the same version
  const dry = !knows("kelp");
  for (const block of blocks) {
    const b = dry && block.properties?.waterlogged !== undefined ? { ...block, properties: { ...block.properties, waterlogged: false } } : block;
    let name = names.get(b.name);
    if (name === undefined) names.set(b.name, (name = nameFor(b.name)));
    // a cauldron with water in it is a block of its own since 1.17
    if (name === "cauldron" && Number(b.properties?.level) > 0 && knows("water_cauldron")) name = "water_cauldron";
    if (name === null) unknown[b.name] = (unknown[b.name] ?? 0) + 1;
    else out.push(name === b.name ? b : { ...b, name });
  }
  return { blocks: out, unknown };
}
