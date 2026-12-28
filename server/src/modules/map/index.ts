import { randomUUID } from "node:crypto";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { BLOCK_COLORS } from "./colors";

/**
 * The world from above, as far as the bot has seen it. Drawn chunk by chunk when a panel asks, a
 * few milliseconds at a time so bots keep moving, and kept until a block in it changes.
 */
const BYTES = 256 * 5; // per block: red, green, blue, height (16 bit)
const MAX_TILES = 4096;
const BUDGET_MS = 25;
export const MAX_RADIUS = 160;
const UNKNOWN = 0x7a7a7a;

interface Column {
  getBlockStateId(p: { x: number; y: number; z: number }): number;
  minY?: number;
  worldHeight?: number;
  sections?: Array<{ data?: { value?: number } } | null | undefined>;
}
interface World {
  getColumn(x: number, z: number): Column | null | undefined;
  on(e: string, f: (...a: any[]) => void): void;
}
interface Tile {
  v: number;
  data: Buffer;
}

/** Plants and other things without a body are looked through, except what covers the ground. */
export function isSeen(name: string, boundingBox: string | undefined): boolean {
  if (/air$/.test(name) || name === "barrier" || name === "light" || name === "structure_void") return false;
  if (/water|lava|snow|carpet|lily|kelp|seagrass|^fire$|portal/.test(name)) return true;
  return boundingBox !== "empty";
}

class WorldMap {
  private tiles = new Map<string, Tile>();
  private dirty = new Set<string>();
  private version = 0;
  /** Changes when the tiles belong to another world; the page then forgets what it has. */
  private epoch = randomUUID();
  private world: World | null = null;
  private dimension = "";
  private roof = 0;
  /** by state id: colour, or -1 to look through */
  private readonly paint = new Map<number, number>();

  constructor(private readonly bot: Bot) {}

  private watch(): void {
    const dim = String(this.bot.game?.dimension ?? "");
    const world = this.bot.world as unknown as World;
    if (world !== this.world || dim !== this.dimension) {
      this.tiles.clear();
      this.dirty.clear();
      this.dimension = dim;
      this.epoch = randomUUID();
    }
    if (world !== this.world) {
      this.world = world;
      world.on("blockUpdate", (_old: unknown, now: { position?: { x: number; z: number } } | null) => {
        if (now?.position && this.world === world) this.dirty.add(`${Math.floor(now.position.x / 16)},${Math.floor(now.position.z / 16)}`);
      });
      world.on("chunkColumnLoad", (p: { x: number; z: number }) => {
        if (this.world === world) this.dirty.add(`${Math.floor(p.x / 16)},${Math.floor(p.z / 16)}`);
      });
    }
    // under a roof the map shows the level the bot is on
    if (this.roofed) {
      const y = Math.floor(this.bot.entity.position.y) + 3;
      if (Math.abs(y - this.roof) > 5) {
        this.roof = y;
        for (const key of this.tiles.keys()) this.dirty.add(key);
      }
    }
  }

  private get roofed(): boolean {
    return this.dimension.includes("nether");
  }

  private colorOf(state: number): number {
    let c = this.paint.get(state);
    if (c === undefined) {
      const block = (this.bot.registry.blocksByStateId as Record<number, { name: string; boundingBox?: string }>)[state];
      c = !block || !isSeen(block.name, block.boundingBox) ? -1 : (BLOCK_COLORS.get(block.name) ?? UNKNOWN);
      this.paint.set(state, c);
    }
    return c;
  }

  private draw(column: Column): Buffer {
    const out = Buffer.alloc(BYTES);
    const minY = column.minY ?? 0;
    const top = minY + (column.worldHeight ?? 256) - 1;
    const from = this.roofed ? Math.min(top, Math.max(minY, this.roof)) : top;
    // skip the empty sky once for all 256 blocks
    let start = from;
    const sections = column.sections;
    if (sections && column.worldHeight) {
      while (start > minY) {
        const s = sections[(start - minY) >> 4];
        if (s && s.data?.value !== 0) break;
        start = minY + (((start - minY) >> 4) << 4) - 1;
      }
    }
    const p = new Vec3(0, 0, 0); // the chunks of 1.8 want a real one
    for (p.z = 0; p.z < 16; p.z++) {
      for (p.x = 0; p.x < 16; p.x++) {
        const at = (p.z * 16 + p.x) * 5;
        out.writeInt16LE(-32768, at + 3);
        for (p.y = start; p.y >= minY; p.y--) {
          const c = this.colorOf(column.getBlockStateId(p));
          if (c < 0) continue;
          out[at] = c >> 16;
          out[at + 1] = (c >> 8) & 255;
          out[at + 2] = c & 255;
          out.writeInt16LE(p.y, at + 3);
          break;
        }
      }
    }
    return out;
  }

  read(x: number, z: number, radius: number, known: number, epoch: string) {
    this.watch();
    const since = epoch === this.epoch ? known : 0;
    const cx = Math.floor(x / 16);
    const cz = Math.floor(z / 16);
    const r = Math.ceil(radius / 16);
    const near: Array<[number, number]> = [];
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) near.push([cx + dx, cz + dz]);
    near.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cz) - Math.hypot(b[0] - cx, b[1] - cz));
    const end = performance.now() + BUDGET_MS;
    let pending = 0;
    const tiles: Array<{ x: number; z: number; d: string }> = [];
    for (const [tx, tz] of near) {
      const key = `${tx},${tz}`;
      let tile = this.tiles.get(key);
      if (!tile || this.dirty.has(key)) {
        const column = this.world!.getColumn(tx, tz);
        if (column) {
          if (performance.now() > end) {
            pending++;
            continue;
          }
          const data = this.draw(column);
          this.dirty.delete(key);
          if (!tile || !tile.data.equals(data)) {
            tile = { v: ++this.version, data };
            this.tiles.delete(key);
            this.tiles.set(key, tile);
            if (this.tiles.size > MAX_TILES) this.tiles.delete(this.tiles.keys().next().value!);
          }
        }
      }
      if (tile && tile.v > since) tiles.push({ x: tx, z: tz, d: tile.data.toString("base64") });
    }
    return { epoch: this.epoch, dimension: this.dimension, version: this.version, pending, tiles };
  }
}

const maps = new WeakMap<Bot, WorldMap>();

export function readMap(bot: Bot, input: { x?: unknown; z?: unknown; radius?: unknown; since?: unknown; epoch?: unknown }) {
  let map = maps.get(bot);
  if (!map) maps.set(bot, (map = new WorldMap(bot)));
  const me = bot.entity.position;
  const num = (v: unknown, or: number) => (Number.isFinite(Number(v)) && v !== undefined ? Number(v) : or);
  const radius = Math.min(MAX_RADIUS, Math.max(16, num(input.radius, 64)));
  const view = map.read(num(input.x, me.x), num(input.z, me.z), radius, num(input.since, 0), String(input.epoch ?? ""));
  const entities = Object.values(bot.entities)
    .filter((e) => e !== bot.entity && e?.position && (e.type === "player" || (e as { kind?: string }).kind === "Hostile mobs" || (e as { kind?: string }).kind === "Passive mobs"))
    .slice(0, 200)
    .map((e) => ({
      x: Math.round(e.position.x * 10) / 10,
      z: Math.round(e.position.z * 10) / 10,
      kind: e.type === "player" ? "player" : (e as { kind?: string }).kind === "Hostile mobs" ? "hostile" : "animal",
      name: e.username ?? e.displayName ?? e.name ?? ""
    }));
  return { ...view, me: { x: me.x, y: me.y, z: me.z, yaw: bot.entity.yaw }, entities };
}
