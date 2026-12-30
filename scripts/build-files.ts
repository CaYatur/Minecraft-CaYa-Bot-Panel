/** Writes schematic files of every kind the way other programs do, to be read back by the panel. */
import { gzipSync } from "zlib";

export interface Cell {
  x: number;
  y: number;
  z: number;
  /** "minecraft:oak_stairs[facing=east]" */
  state: string;
}
type Tag = { type: string; value: unknown };
const tag = (type: string, value: unknown): Tag => ({ type, value });
const int = (v: number) => tag("int", v);
const short = (v: number) => tag("short", v);
const compound = (v: Record<string, Tag>) => tag("compound", v);
const list = (type: string, value: unknown[]) => tag("list", { type: value.length ? type : "end", value });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const nbt = require("prismarine-nbt") as { writeUncompressed(v: unknown): Buffer };
const write = (name: string, value: Record<string, Tag>, zip = true) => {
  const raw = nbt.writeUncompressed({ type: "compound", name, value });
  return zip ? gzipSync(raw) : raw;
};

const varints = (values: number[]) =>
  values.flatMap((v) => {
    const out: number[] = [];
    for (; v > 127; v >>>= 7) out.push(((v & 127) | 128) - 256);
    return [...out, v];
  });

/** The palette starts with air; `first` puts names in front that no block uses, for numbers above 127. */
function box(cells: Cell[], filler = 0) {
  const names = ["minecraft:air", ...Array.from({ length: filler }, (_, i) => `minecraft:unused_${i}`), ...new Set(cells.map((c) => c.state))];
  const [w, h, l] = (["x", "y", "z"] as const).map((k) => Math.max(...cells.map((c) => c[k])) + 1) as [number, number, number];
  const at = new Array<number>(w * h * l).fill(0);
  for (const c of cells) at[c.x + c.z * w + c.y * w * l] = names.indexOf(c.state);
  return { names, w, h, l, at };
}

export function schem(version: 1 | 2 | 3, cells: Cell[], dataVersion: number): Buffer {
  const { names, w, h, l, at } = box(cells, 200);
  const palette = compound(Object.fromEntries(names.map((n, i) => [n, int(i)])));
  const data = tag("byteArray", varints(at));
  const size = { Version: int(version), Width: short(w), Height: short(h), Length: short(l) };
  if (version === 1) return write("Schematic", { ...size, Palette: palette, PaletteMax: int(names.length), BlockData: data });
  const game = { DataVersion: int(dataVersion), Offset: tag("intArray", [0, 0, 0]) };
  if (version === 2) return write("Schematic", { ...size, ...game, Palette: palette, PaletteMax: int(names.length), BlockData: data, Metadata: compound({ Name: tag("string", "hut") }) });
  return write("", { Schematic: compound({ ...size, ...game, Metadata: compound({ Date: tag("long", [390, 12345]) }), Blocks: compound({ Palette: palette, Data: data, BlockEntities: list("compound", []) }) }) });
}

/** Before 1.13: a number and a data value per block. */
export function numbered(cells: Array<{ x: number; y: number; z: number; id: number; data?: number; extra?: Record<string, Tag> }>, zip = true): Buffer {
  const [w, h, l] = (["x", "y", "z"] as const).map((k) => Math.max(...cells.map((c) => c[k])) + 1) as [number, number, number];
  const ids = new Array<number>(w * h * l).fill(0);
  const data = [...ids];
  const high = new Array<number>(Math.ceil(ids.length / 2)).fill(0);
  for (const c of cells) {
    const i = (c.y * l + c.z) * w + c.x;
    ids[i] = ((c.id & 255) << 24) >> 24;
    data[i] = c.data ?? 0;
    high[i >> 1]! |= (c.id >> 8) << (i & 1 ? 4 : 0);
  }
  const extras = cells.flatMap((c) => (c.extra ? [{ x: int(c.x), y: int(c.y), z: int(c.z), ...c.extra }] : []));
  return write(
    "Schematic",
    {
      Width: short(w),
      Height: short(h),
      Length: short(l),
      Materials: tag("string", "Alpha"),
      Blocks: tag("byteArray", ids),
      Data: tag("byteArray", data),
      ...(high.some(Boolean) ? { AddBlocks: tag("byteArray", high) } : {}),
      Entities: list("compound", []),
      TileEntities: list("compound", extras)
    },
    zip
  );
}
export const number = { int, byte: (v: number) => tag("byte", v), text: (v: string) => tag("string", v) };

/** One region; its palette is so long that entries cross the 64-bit words. */
export function litematic(cells: Cell[], dataVersion: number): Buffer {
  const { names, w, h, l, at } = box(cells, 30);
  const bits = Math.max(2, Math.ceil(Math.log2(names.length)));
  const longs = new Array<bigint>(Math.ceil((at.length * bits) / 64)).fill(0n);
  const full = (1n << 64n) - 1n;
  at.forEach((v, i) => {
    if (!v) return;
    const bit = i * bits;
    const [n, off] = [Math.floor(bit / 64), BigInt(bit % 64)];
    longs[n] = (longs[n]! | (BigInt(v) << off)) & full;
    if (bit % 64 + bits > 64) longs[n + 1]! |= BigInt(v) >> (64n - off);
  });
  const halves = longs.map((v) => [Number(BigInt.asIntN(32, v >> 32n)), Number(BigInt.asIntN(32, v))]);
  const state = (s: string) => {
    const [name, props] = s.replace("]", "").split("[");
    return { Name: tag("string", name), ...(props ? { Properties: compound(Object.fromEntries(props.split(",").map((p) => [p.split("=")[0]!, tag("string", p.split("=")[1])]))) } : {}) };
  };
  const vec = (x: number, y: number, z: number) => compound({ x: int(x), y: int(y), z: int(z) });
  const region = compound({ Size: vec(w, h, l), Position: vec(0, 0, 0), BlockStatePalette: list("compound", names.map(state)), BlockStates: tag("longArray", halves) });
  return write("", { MinecraftDataVersion: int(dataVersion), Version: int(6), Metadata: compound({ Name: tag("string", "hut") }), Regions: compound({ main: region }) });
}
