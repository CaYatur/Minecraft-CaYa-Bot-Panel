/** Average colour of every block seen from above, for the map. Run by hand when Minecraft adds blocks. */
require("tsx/cjs");
const fs = require("node:fs");
const path = require("node:path");
const { loadImage, createCanvas } = require("canvas");
const { iconCandidates } = require("../server/src/modules/view/icons.ts");
const root = path.join(__dirname, "..");
const dir = path.join(root, "node_modules/prismarine-viewer/public/textures/1.21.4/blocks");
const TINT = [
  [/^(grass_block|grass|short_grass|tall_grass|tallgrass|fern|large_fern|sugar_cane|vine|lily_pad|waterlily|double_plant)$/, [0.52, 0.73, 0.32]],
  [/^(birch_leaves)$/, [0.5, 0.65, 0.33]],
  [/^(spruce_leaves)$/, [0.38, 0.6, 0.38]],
  [/^(cherry|azalea|flowering_azalea|pale_oak)_leaves$/, [1, 1, 1]],
  [/leaves2?$/, [0.38, 0.68, 0.22]]
];
const FIXED = { water: [58, 98, 190], flowing_water: [58, 98, 190], lava: [214, 98, 20], flowing_lava: [214, 98, 20], chest: [160, 112, 40], trapped_chest: [160, 112, 40], ender_chest: [40, 58, 60], snow: [240, 250, 250], snow_layer: [240, 250, 250], stone: [125, 125, 125], concrete: [130, 130, 130], wool: [220, 220, 220], planks: [162, 130, 78], log: [109, 85, 50], log2: [80, 65, 45], stonebrick: [122, 121, 122], brick_block: [150, 97, 83], hardened_clay: [152, 94, 67], stained_hardened_clay: [140, 100, 80] };
(async () => {
  const md = require("minecraft-data");
  const names = new Set();
  for (const v of md.supportedVersions.pc) for (const b of md(v)?.blocksArray ?? []) names.add(b.name);
  const out = {};
  for (const name of [...names].sort()) {
    if (FIXED[name]) { out[name] = FIXED[name]; continue; }
    const file = [`${name}_top`, `${name.replace(/^waxed_/, "")}_top`, ...iconCandidates(name)].map((n) => path.join(dir, `${n}.png`)).find((f) => fs.existsSync(f));
    if (!file) continue;
    const img = await loadImage(file);
    const c = createCanvas(img.width, img.width);
    c.getContext("2d").drawImage(img, 0, 0);
    const px = c.getContext("2d").getImageData(0, 0, img.width, img.width).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 40) { r += px[i]; g += px[i + 1]; b += px[i + 2]; n++; }
    if (!n) continue;
    const t = TINT.find(([re]) => re.test(name))?.[1] ?? [1, 1, 1];
    out[name] = [r / n * t[0], g / n * t[1], b / n * t[2]].map(Math.round);
  }
  const lines = Object.entries(out).map(([k, [r, g, b]]) => `${k}:${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`);
  fs.writeFileSync(path.join(root, "server/src/modules/map/colors.ts"), `/** Made by scripts/make-map-colors.cjs: block name and its average colour from above. */\nconst DATA =\n${lines.reduce((rows, l) => { const last = rows[rows.length - 1]; if (last && last.length + l.length < 150) rows[rows.length - 1] = last + " " + l; else rows.push(l); return rows; }, []).map((l) => `  ${JSON.stringify(l + " ")}`).join(" +\n")};\n\nexport const BLOCK_COLORS = new Map<string, number>(\n  DATA.trim()\n    .split(" ")\n    .map((row) => {\n      const i = row.indexOf(":");\n      return [row.slice(0, i), parseInt(row.slice(i + 1), 16)] as [string, number];\n    })\n);\n`);
  console.log(names.size, "blocks,", lines.length, "with a colour");
})();
