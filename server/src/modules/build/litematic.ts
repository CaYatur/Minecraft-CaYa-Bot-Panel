/**
 * Litematica (.litematic) NBT okuyucu.
 * Format: Regions → her bölge Size/Position + BlockStatePalette + BlockStates (packed longs).
 * @see https://github.com/maruohon/litematica
 */
import type { SchematicBlock } from "./types";
import { isCompound, readNbt } from "./nbt";
import { isEmptyName } from "./schem";

export interface LitematicParseResult {
  blocks: SchematicBlock[];
  width: number;
  height: number;
  length: number;
  regionCount: number;
  name?: string;
  dataVersion: number | null;
}

/** Maks. blok (DoS / bellek) */
export const MAX_LITEMATIC_BLOCKS = 150_000;
/** cells of one region, most of them air */
const MAX_CELLS = 50_000_000;

export async function parseLitematicBuffer(buf: Buffer): Promise<LitematicParseResult> {
  const root = readNbt(buf);
  if (!isCompound(root.Regions)) {
    throw new Error("Litematic: Regions not found — file corrupt or unsupported version");
  }

  const all: SchematicBlock[] = [];
  let regionCount = 0;

  for (const region of Object.values(root.Regions)) {
    regionCount++;
    if (!isCompound(region)) continue;
    const size = asVec3(region.Size);
    const pos = asVec3(region.Position ?? { x: 0, y: 0, z: 0 });
    // Size negatif olabilir (Litematica yön işareti)
    const sizeX = Math.abs(size.x) || 1;
    const sizeY = Math.abs(size.y) || 1;
    const sizeZ = Math.abs(size.z) || 1;
    const ox = size.x < 0 ? pos.x + size.x + 1 : pos.x;
    const oy = size.y < 0 ? pos.y + size.y + 1 : pos.y;
    const oz = size.z < 0 ? pos.z + size.z + 1 : pos.z;

    const palette = normalizePalette(region.BlockStatePalette);
    const packed = region.BlockStates;
    if (!palette.length || !Buffer.isBuffer(packed)) continue;

    const bits = Math.max(2, Math.ceil(Math.log2(Math.max(palette.length, 2))));
    const volume = sizeX * sizeY * sizeZ;
    if (volume > MAX_CELLS) throw new Error(`Litematic region too large (${volume} > ${MAX_CELLS})`);

    // Litematica index: y * (x*z) + z * x + x  (common layout)
    let i = 0;
    for (let y = 0; y < sizeY; y++)
      for (let z = 0; z < sizeZ; z++)
        for (let x = 0; x < sizeX; x++) {
          const entry = palette[paletteIndex(packed, i++, bits)];
          if (!entry || isEmptyName(entry.name)) continue;
          if (all.length >= MAX_LITEMATIC_BLOCKS) throw new Error(`Litematic total block limit exceeded (${MAX_LITEMATIC_BLOCKS})`);
          all.push({ dx: ox + x, dy: oy + y, dz: oz + z, name: entry.name, properties: entry.properties });
        }
  }

  if (!all.length) throw new Error("Litematic: no placeable blocks (empty schematic?)");

  // normalize to 0-based
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const b of all) {
    minX = Math.min(minX, b.dx);
    minY = Math.min(minY, b.dy);
    minZ = Math.min(minZ, b.dz);
    maxX = Math.max(maxX, b.dx);
    maxY = Math.max(maxY, b.dy);
    maxZ = Math.max(maxZ, b.dz);
  }

  const blocks = all.map((b) => ({
    ...b,
    dx: b.dx - minX,
    dy: b.dy - minY,
    dz: b.dz - minZ
  }));

  const metaName = isCompound(root.Metadata) ? root.Metadata.Name || root.Metadata.name : undefined;

  return {
    blocks,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    length: maxZ - minZ + 1,
    regionCount,
    name: typeof metaName === "string" ? metaName : undefined,
    dataVersion: typeof root.MinecraftDataVersion === "number" ? root.MinecraftDataVersion : null
  };
}

interface PaletteEntry {
  name: string;
  properties?: Record<string, string | number | boolean>;
}

function asVec3(v: unknown): { x: number; y: number; z: number } {
  if (!v || typeof v !== "object") return { x: 0, y: 0, z: 0 };
  const o = v as Record<string, unknown>;
  return {
    x: Number(o.x ?? o.X ?? 0) || 0,
    y: Number(o.y ?? o.Y ?? 0) || 0,
    z: Number(o.z ?? o.Z ?? 0) || 0
  };
}

function normalizePalette(raw: unknown): PaletteEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((e) => {
    if (!e || typeof e !== "object") return { name: "air" };
    const o = e as Record<string, unknown>;
    const name = String(o.Name ?? o.name ?? "air").replace(/^minecraft:/, "");
    const propsRaw = (o.Properties ?? o.properties) as Record<string, unknown> | undefined;
    let properties: Record<string, string | number | boolean> | undefined;
    if (propsRaw && typeof propsRaw === "object") {
      properties = {};
      for (const [k, v] of Object.entries(propsRaw)) {
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") properties[k] = v;
        else properties[k] = String(v);
      }
    }
    return { name, properties };
  });
}

/**
 * Packed bit stream across longs (Java BitArray style used by Litematica/Minecraft): entry i uses bits
 * [i*bits, (i+1)*bits). `longs` are the raw bytes, big-endian, read here in halves of 32 bits.
 */
function paletteIndex(longs: Buffer, i: number, bits: number): number {
  const bit = i * bits;
  const half = Math.floor(bit / 32);
  const word = (n: number) => {
    const at = (n >> 1) * 8 + (n & 1 ? 0 : 4);
    return at + 4 <= longs.length ? longs.readUInt32BE(at) : 0;
  };
  const off = bit % 32;
  const low = word(half) >>> off;
  return (off + bits > 32 ? low + word(half + 1) * 2 ** (32 - off) : low) % 2 ** bits;
}

/** gzip magic or raw nbt for .litematic sniff */
export function looksLikeLitematic(buf: Buffer, filename?: string): boolean {
  const lower = (filename ?? "").toLowerCase();
  if (lower.endsWith(".litematic")) return true;
  // gzip
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) return true;
  return false;
}
