import * as fs from "fs";
import * as path from "path";

/** Item and block pictures that come with the 3D view. Newest set only: icons do not depend on the server version. */
const SET = "1.21.4";

/** Shapes without a flat picture of their own look like the block they are cut from. */
const SHAPES = /_(slab|stairs|wall|fence|fence_gate|button|pressure_plate|carpet|pane|wood|hyphae)$/;
const OTHER: Record<string, string[]> = {
  snow_block: ["snow"],
  magma_block: ["magma"],
  smooth_quartz: ["quartz_block_bottom"],
  smooth_sandstone: ["sandstone_top"],
  smooth_red_sandstone: ["red_sandstone_top"],
  petrified_oak: ["oak_planks"],
  dried_ghast: [],
  iron_chain: ["chain"],
  iron: ["iron_block"],
  gold: ["gold_block"],
  light_weighted: ["gold_block"],
  heavy_weighted: ["iron_block"],
  glass: ["glass"]
};

/** File names to try, best match first. Pure, so it can be tested without the picture files. */
export function iconCandidates(name: string): string[] {
  if (!/^[a-z0-9_]{1,64}$/.test(name)) return [];
  const out: string[] = [];
  const add = (n: string) => {
    for (const s of ["", "_front", "_side", "_top", "_0", "_00", "_stage0"]) out.push(n + s);
  };
  const plain = name.replace(/^(waxed|infested)_/, "");
  for (const n of new Set([name, plain])) {
    for (const o of OTHER[n] ?? []) out.push(o);
    add(n);
  }
  const base = plain.replace(SHAPES, "");
  if (base !== plain) {
    for (const o of OTHER[base] ?? []) out.push(o);
    if (/_(wood|hyphae)$/.test(plain)) out.push(`${base}_log`, `${base}_stem`);
    if (/_carpet$/.test(plain)) out.push(`${base}_wool`, `${base}_block`);
    add(base);
    out.push(`${base}_planks`, `${base}s`, `${base}_block`, `${base}_block_side`);
  }
  return [...new Set(out)];
}

let root: string | null | undefined;
function textureRoot(): string | null {
  if (root !== undefined) return root;
  try {
    const dir = path.join(path.dirname(require.resolve("prismarine-viewer/package.json")), "public", "textures", SET);
    root = fs.existsSync(path.join(dir, "items")) ? dir : null;
  } catch {
    root = null;
  }
  return root;
}

const cache = new Map<string, Buffer | null>();

/** PNG of an item, or null when there is no picture and the panel should show the name. */
export function itemIcon(name: string): Buffer | null {
  const hit = cache.get(name);
  if (hit !== undefined) return hit;
  const dir = textureRoot();
  let png: Buffer | null = null;
  if (dir) {
    search: for (const file of iconCandidates(name)) {
      for (const sub of ["items", "blocks"]) {
        const full = path.join(dir, sub, `${file}.png`);
        if (fs.existsSync(full)) {
          png = fs.readFileSync(full);
          break search;
        }
      }
    }
  }
  if (cache.size < 4000) cache.set(name, png);
  return png;
}
