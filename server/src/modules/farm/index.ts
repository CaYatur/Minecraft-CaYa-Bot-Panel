import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { PRIORITY, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import { creativeEnsureItem, isCreativeMode } from "../build/creative";
import { goals } from "mineflayer-pathfinder";
import { boundedOp, digCancelable, pathNear } from "../build/place";
import { runSmartCollectDrops } from "../gather/smartGather";
import { depositToChest } from "../inventory/chestOps";
import { ensureMovement, restoreDefaultMovement, stopCreativeFlight, type EnsureMovementOpts } from "../movement";
import {
  CROPS,
  cropForSeed,
  FARM_PRODUCE,
  HOE_ORDER,
  isMatureCrop,
  seedForCrop,
  TILLABLE
} from "./crops";

/**
 * Issue #5 — tarım (Faz 19). Çapalama, ekim, hasat ve sürekli tarım döngüsü.
 * Tek paylaşılan çekirdek; MCP/Ollama araçları, otomasyon RuleEngine aksiyonları
 * ve panel aynı TaskQueue işlerini kullanır (İ2 gerçekçilik: çapa eldedir,
 * activateBlock/placeBlock ile oynanır — hile yok; İ6: iptal/öncelik uyumlu).
 */

export interface FarmArea {
  /** merkez (verilmezse bot konumu) */
  x?: number;
  y?: number;
  z?: number;
  /** yarıçap 1–32 (default 6) */
  radius?: number;
  /** named player — farm around that player's current position */
  player?: string;
}

export interface TillOpts extends FarmArea {
  maxBlocks?: number;
}

export interface PlantOpts extends FarmArea {
  /** wheat_seeds | carrot | potato | beetroot_seeds | melon_seeds | pumpkin_seeds */
  crop?: string;
  maxBlocks?: number;
}

export interface HarvestOpts extends FarmArea {
  replant?: boolean;
  maxBlocks?: number;
  depositX?: number;
  depositY?: number;
  depositZ?: number;
  depositNearest?: boolean;
}

export interface FarmCycleOpts extends FarmArea {
  crop?: string;
  /** hasat sonrası yeniden ek (default true) */
  replant?: boolean;
  /** gerekiyorsa alandaki toprağı çapala (default true) */
  till?: boolean;
  /** ürünleri bu sandığa bırak (yoksa depolamayı atla) */
  depositX?: number;
  depositY?: number;
  depositZ?: number;
  /** yakındaki HERHANGİ bir sandığa bırak (koordinat verilmediyse) */
  depositNearest?: boolean;
  /** turlar arası bekleme sn (default 45, min 10) */
  intervalSec?: number;
  /** N tur sonra dur; 0/undefined = durdurulana dek sürekli */
  maxCycles?: number;
}

const REACH = 3.2;
const WALK_RANGE = 2.1;
const AREA_MAX_R = 32;

/** No sprint/parkour on farmland — jumping tramples crops (issue #17). */
const FARM_MOVE: EnsureMovementOpts = {
  allowSprintNow: false,
  parkour: false,
  canDig: false,
  allowPlace: false,
  canOpenDoors: true
};

function applyFarmMovement(instance: BotInstance) {
  const bot = ensureMovement(instance, FARM_MOVE);
  stopCreativeFlight(bot);
  try {
    const mov = (bot.pathfinder as unknown as { movements?: { getMoveJumpUp?: unknown; getMoveParkourForward?: unknown; allowParkour?: boolean; allowSprinting?: boolean } }).movements;
    if (mov) {
      mov.getMoveJumpUp = () => {};
      mov.getMoveParkourForward = () => {};
      mov.allowParkour = false;
      mov.allowSprinting = false;
    }
  } catch {
    /* */
  }
  try {
    bot.setControlState("sprint", false);
    bot.setControlState("jump", false);
  } catch {
    /* */
  }
  return bot;
}

function holdNoJump(bot: Bot): () => void {
  const tick = () => {
    try {
      // In a hole / falling, jump must stay available or the bot never climbs out.
      if (bot.entity?.onGround) {
        bot.setControlState("jump", false);
        bot.setControlState("sprint", false);
      }
    } catch {
      /* */
    }
  };
  bot.on("physicTick", tick);
  return () => {
    try {
      bot.removeListener("physicTick", tick);
    } catch {
      /* */
    }
  };
}

function farmPathOpts(extra?: { clearGoal?: boolean; timeoutMs?: number }) {
  return {
    clearGoal: extra?.clearGoal ?? true,
    timeoutMs: extra?.timeoutMs ?? 5_000,
    movement: FARM_MOVE
  };
}

async function farmNear(
  instance: BotInstance,
  x: number,
  y: number,
  z: number,
  range: number,
  token: TaskToken
) {
  const bot = requireBot(instance);
  const d0 = bot.entity.position.distanceTo({ x, y, z } as never);
  if (d0 <= range + 0.45) return;
  await pathNear(instance, x, y, z, range, token, farmPathOpts({ timeoutMs: 5_000 }));
}

function cellDist(bot: Bot, block: Block): number {
  return bot.entity.position.distanceTo(block.position.offset(0.5, 1, 0.5));
}

/** Walk row-by-row so the bot actually moves across the plot instead of spinning in place. */
function sortWalkOrder(bot: Bot, cells: Block[]): Block[] {
  return [...cells].sort((a, b) => {
    const ay = a.position.y;
    const by = b.position.y;
    if (ay !== by) return ay - by;
    const az = a.position.z;
    const bz = b.position.z;
    if (az !== bz) return az - bz;
    return (az & 1) === 0 ? a.position.x - b.position.x : b.position.x - a.position.x;
  });
}

async function walkToCell(instance: BotInstance, cell: Block, token: TaskToken): Promise<boolean> {
  const bot = requireBot(instance);
  try {
    bot.setControlState("jump", false);
    bot.setControlState("sprint", false);
  } catch {
    /* */
  }
  if (cellDist(bot, cell) <= REACH) return true;
  await farmNear(instance, cell.position.x + 0.5, cell.position.y + 1, cell.position.z + 0.5, WALK_RANGE, token);
  try {
    bot.setControlState("jump", false);
  } catch {
    /* */
  }
  return cellDist(bot, cell) <= REACH + 0.4;
}

function isWaterBlockName(name: string): boolean {
  return name === "water" || name === "flowing_water";
}

function isRaining(bot: Bot): boolean {
  const b = bot as Bot & { isRaining?: boolean; rainState?: number };
  return Boolean(b.isRaining) || (b.rainState ?? 0) > 0;
}

/** Vanilla: water within 4 blocks horizontally (square), same Y or one above. */
function isFarmlandHydrated(bot: Bot, pos: Vec3): boolean {
  if (isRaining(bot)) return true;
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      for (const dy of [0, 1]) {
        const b = bot.blockAt(pos.offset(dx, dy, dz));
        if (b && isWaterBlockName(b.name)) return true;
      }
    }
  }
  return false;
}

/** Water every 9 blocks (vanilla 9×9). Never adjacent holes. */
function hydrationLattice(c: { x: number; y: number; z: number; r: number }): Vec3[] {
  const xs = new Set<number>();
  const zs = new Set<number>();
  xs.add(c.x);
  zs.add(c.z);
  for (let d = 9; d <= c.r + 4; d += 9) {
    xs.add(Math.min(c.x + c.r, c.x + d));
    xs.add(Math.max(c.x - c.r, c.x - d));
    zs.add(Math.min(c.z + c.r, c.z + d));
    zs.add(Math.max(c.z - c.r, c.z - d));
  }
  const out: Vec3[] = [];
  for (const x of xs) {
    for (const z of zs) {
      out.push(new Vec3(x, c.y, z));
    }
  }
  out.sort((a, b) => {
    const da = (a.x - c.x) * (a.x - c.x) + (a.z - c.z) * (a.z - c.z);
    const db = (b.x - c.x) * (b.x - c.x) + (b.z - c.z) * (b.z - c.z);
    return da - db;
  });
  return out;
}

function requireBot(instance: BotInstance): Bot {
  const bot = instance.bot;
  if (!bot || instance.status !== "online") throw new Error("Bot offline");
  return bot;
}

function sleepCancellable(ms: number, token: TaskToken): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      if (token.cancelled) return reject(new Error(token.reason ?? "cancelled"));
      if (Date.now() - t0 >= ms) return resolve();
      setTimeout(tick, Math.min(250, ms));
    };
    tick();
  });
}

function sameCell(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

function holeCenterDist(bot: Bot, dest: Vec3): number {
  return Math.hypot(bot.entity.position.x - (dest.x + 0.5), bot.entity.position.z - (dest.z + 0.5));
}

/** Adjacent rim: close enough that the look ray clears the neighbor lip into the hole. */
async function walkToHoleRim(instance: BotInstance, dest: Vec3, token: TaskToken): Promise<boolean> {
  const bot = applyFarmMovement(instance);
  const dirs: [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
  ];
  const p = bot.entity.position;
  dirs.sort((a, b) => {
    const da = Math.hypot(p.x - (dest.x + 0.5 + a[0]), p.z - (dest.z + 0.5 + a[1]));
    const db = Math.hypot(p.x - (dest.x + 0.5 + b[0]), p.z - (dest.z + 0.5 + b[1]));
    return da - db;
  });
  let nx = 1;
  let nz = 0;
  for (const [dx, dz] of dirs) {
    const b = bot.blockAt(dest.offset(dx, 0, dz));
    if (b && b.boundingBox === "block") {
      nx = dx;
      nz = dz;
      break;
    }
  }
  const rimX = dest.x + 0.5 + nx * 0.92;
  const rimZ = dest.z + 0.5 + nz * 0.92;
  const rimY = dest.y + 1;
  const inBand = () => {
    const xz = holeCenterDist(bot, dest);
    return xz >= 0.95 && xz <= 1.48 && Math.abs(bot.entity.position.y - rimY) < 1.3;
  };
  if (inBand()) return true;
  try {
    bot.pathfinder.setGoal(new goals.GoalNear(rimX, rimY, rimZ, 0.2));
  } catch {
    return false;
  }
  const t0 = Date.now();
  while (Date.now() - t0 < 5_000 && !token.cancelled) {
    if (inBand()) break;
    await sleepCancellable(50, token);
  }
  try {
    bot.pathfinder.setGoal(null);
  } catch {
    /* */
  }
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  return inBand();
}

/**
 * Place a water source at an exact air cell.
 *
 * Mineflayer: placeBlock/activateBlock do not work with buckets (Prismarine
 * #3731 / #3740). The server raytraces the look at a SOLID face, then
 * activateItem's use_item packet (with yaw/pitch) places water against that
 * face. Water at dest = floor + (0,1,0). We wait until dest is water.
 *
 * Standing on the neighbor and looking at the floor center often hits the
 * neighbor's TOP (dest.y+1) — water on the adjacent upper block. Aim into
 * the hole, far side of the floor, and refuse to pour unless the cursor is the floor.
 */
async function pourWaterIntoCoord(bot: Bot, dest: Vec3, token: TaskToken): Promise<boolean> {
  const hole = bot.blockAt(dest);
  const floor = bot.blockAt(dest.offset(0, -1, 0));
  if (!floor || floor.boundingBox !== "block") return false;
  if (!hole || (hole.name !== "air" && hole.name !== "cave_air")) return false;
  if (bot.heldItem?.name !== "water_bucket") return false;
  const xz = holeCenterDist(bot, dest);
  if (xz < 0.9 || xz > 1.5) return false;

  const px = bot.entity.position.x;
  const pz = bot.entity.position.z;
  const look = new Vec3(
    dest.x + 0.5 + (px > dest.x + 0.5 ? -0.22 : 0.22),
    dest.y + 0.05,
    dest.z + 0.5 + (pz > dest.z + 0.5 ? -0.22 : 0.22)
  );

  const cursorBot = bot as unknown as { blockAtCursor?: (max?: number) => Block | null };
  let aimedFloor = false;
  for (let i = 0; i < 5; i++) {
    await boundedOp(bot.lookAt(look, true), token, 1_500, "aim hole floor");
    await sleepCancellable(80, token);
    const hit = cursorBot.blockAtCursor?.(5);
    if (hit && sameCell(hit.position, floor.position)) {
      aimedFloor = true;
      break;
    }
    look.y = Math.max(dest.y + 0.01, look.y - 0.04);
  }
  if (!aimedFloor) return false;

  try {
    bot.activateItem(false);
  } catch {
    bot.activateItem();
  }

  const t0 = Date.now();
  while (Date.now() - t0 < 2_000) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    const b = bot.blockAt(dest);
    if (b && isWaterBlockName(b.name)) {
      try {
        bot.deactivateItem();
      } catch {
        /* */
      }
      return true;
    }
    await sleepCancellable(50, token);
  }
  try {
    bot.deactivateItem();
  } catch {
    /* */
  }
  const final = bot.blockAt(dest);
  return Boolean(final && isWaterBlockName(final.name));
}

function resolveFarmAnchor(instance: BotInstance, area: FarmArea): { x: number; y: number; z: number } {
  const bot = requireBot(instance);
  if (area.player && area.player.trim()) {
    const want = area.player.trim().toLowerCase();
    const hit = Object.entries(bot.players ?? {}).find(([n]) => n.toLowerCase() === want);
    const pos = hit?.[1]?.entity?.position;
    if (!pos) {
      throw new Error(`Player "${area.player}" is not in range (no entity). Stand nearby or use coordinates.`);
    }
    return { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
  }
  if (area.x != null && area.z != null) {
    return {
      x: Math.floor(area.x),
      y: Math.floor(area.y ?? bot.entity.position.y),
      z: Math.floor(area.z)
    };
  }
  const p = bot.entity.position;
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
}

/** If the bot is flying (creative) or standing on a slab, snap to the dirt/farmland layer. */
function snapFarmY(bot: Bot, x: number, y: number, z: number): number {
  const start = Math.floor(y);
  for (let dy = 0; dy <= 32; dy++) {
    for (const y2 of dy === 0 ? [start] : [start - dy, start + dy]) {
      const b = bot.blockAt(new Vec3(x, y2, z));
      if (!b) continue;
      if (TILLABLE.has(b.name) || b.name === "farmland" || CROPS[b.name]) return y2;
    }
  }
  for (let y2 = start; y2 >= start - 48; y2--) {
    const b = bot.blockAt(new Vec3(x, y2, z));
    if (!b) continue;
    if (b.name === "air" || b.name === "cave_air" || isWaterBlockName(b.name)) continue;
    if (b.boundingBox === "block") return y2;
  }
  return start;
}

function areaCenter(instance: BotInstance, area: FarmArea): { x: number; y: number; z: number; r: number } {
  const bot = requireBot(instance);
  const a = resolveFarmAnchor(instance, area);
  return {
    x: a.x,
    y: snapFarmY(bot, a.x, a.y, a.z),
    z: a.z,
    r: Math.max(1, Math.min(AREA_MAX_R, Math.floor(area.radius ?? 6)))
  };
}

/** alan tarama — merkez etrafında r yarıçap, y ±6 katman (creative uçuş payı) */
function scanArea(
  bot: Bot,
  c: { x: number; y: number; z: number; r: number },
  match: (block: Block, above: Block | null) => boolean,
  max: number
): Block[] {
  const out: Block[] = [];
  for (let dy = 6; dy >= -6; dy--) {
    for (let dx = -c.r; dx <= c.r; dx++) {
      for (let dz = -c.r; dz <= c.r; dz++) {
        if (dx * dx + dz * dz > c.r * c.r + 1) continue;
        const v = new Vec3(c.x + dx, c.y + dy, c.z + dz);
        const b = bot.blockAt(v);
        if (!b) continue;
        const above = bot.blockAt(v.offset(0, 1, 0));
        if (match(b, above)) {
          out.push(b);
          if (out.length >= max * 3) return out; // yeterli aday
        }
      }
    }
  }
  const p = bot.entity.position;
  out.sort((a, b) => a.position.distanceTo(p) - b.position.distanceTo(p));
  return out.slice(0, max);
}

function isAirLike(b: Block | null): boolean {
  if (!b) return false;
  return b.name === "air" || b.name === "cave_air" || b.name === "short_grass" || b.name === "grass" || b.name === "tall_grass" || b.name === "snow";
}

/** ekime uygun ıslak/kuru farmland üstü boş hücre */
function isPlantableFarmland(b: Block, above: Block | null): boolean {
  return b.name === "farmland" && (above?.name === "air" || above?.name === "cave_air");
}

export class FarmService {
  constructor(private readonly instance: BotInstance) {}

  private log() {
    return this.instance.getLogger();
  }

  // ---------------------------------------------------------------- hoe / seeds

  /** eldeki en iyi çapa; yoksa craft zinciri (survival) veya conjure (creative) */
  private async ensureHoe(token: TaskToken, report: ProgressFn): Promise<string> {
    const bot = requireBot(this.instance);
    const find = () => {
      for (const h of HOE_ORDER) {
        const it = bot.inventory.items().find((i) => i.name === h);
        if (it) return it;
      }
      return null;
    };
    let hoe = find();
    if (!hoe && isCreativeMode(bot)) {
      await creativeEnsureItem(bot, "iron_hoe", 1);
      hoe = find();
    }
    if (!hoe) {
      // survival: tahta/taş çapa craft zinciri (malzeme varsa)
      for (const target of ["stone_hoe", "wooden_hoe"]) {
        if (token.cancelled) throw new Error(token.reason ?? "cancelled");
        if (!this.instance.craft.canCraft(target)) continue;
        try {
          report({ done: 0, total: 1, label: `crafting ${target}` });
          await this.instance.craft.runCraftInline(target, 1, token, report);
        } catch (e) {
          if (token.cancelled) throw e;
        }
        hoe = find();
        if (hoe) break;
      }
    }
    if (!hoe) {
      throw new Error("No hoe and none craftable (need planks/sticks or stone). Craft a hoe first, e.g. wooden_hoe.");
    }
    await boundedOp(bot.equip(hoe, "hand"), token, 5_000, "equip hoe");
    return hoe.name;
  }

  /** tohumu güvence altına al: envanter → creative conjure; yoksa dürüst hata */
  private async ensureSeeds(seed: string, token: TaskToken): Promise<number> {
    const bot = requireBot(this.instance);
    const count = () => bot.inventory.items().reduce((s, i) => s + (i.name === seed ? i.count : 0), 0);
    if (count() > 0) return count();
    if (isCreativeMode(bot)) {
      await creativeEnsureItem(bot, seed, 16);
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    }
    return count();
  }

  // ---------------------------------------------------------------- primitives

  /** tek hücreyi çapala (coarse/rooted dirt 2 kez right-click ister) */
  private async tillCell(block: Block, token: TaskToken): Promise<"tilled" | "failed"> {
    const bot = requireBot(this.instance);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      const cur = bot.blockAt(block.position);
      if (!cur) return "failed";
      if (cur.name === "farmland") return "tilled";
      if (!TILLABLE.has(cur.name)) return "failed";
      // üstü kapalıysa çapalanamaz (çim gibi kırılabilirler placeBlock ile değil dig ile temizlenir)
      const above = bot.blockAt(block.position.offset(0, 1, 0));
      if (above && !isAirLike(above)) {
        if (above.name === "short_grass" || above.name === "grass" || above.name === "tall_grass" || above.name === "snow") {
          try {
            await digCancelable(bot, above, token);
          } catch (e) {
            if (token.cancelled) throw e;
            return "failed";
          }
        } else {
          return "failed";
        }
      }
      try {
        const live = bot.blockAt(block.position);
        if (!live || live.name === "farmland") return live?.name === "farmland" ? "tilled" : "failed";
        await boundedOp(bot.lookAt(live.position.offset(0.5, 1, 0.5), true), token, 1_500, "look");
        await boundedOp(bot.activateBlock(live), token, 2_000, "till (use hoe)");
        const afterUse = bot.blockAt(block.position);
        if (afterUse?.name !== "farmland") {
          try {
            bot.activateItem();
          } catch {
            /* */
          }
          await sleepCancellable(120, token);
        }
      } catch (e) {
        if (token.cancelled) throw e;
        return "failed";
      }
      await sleepCancellable(150, token);
    }
    const after = bot.blockAt(block.position);
    return after?.name === "farmland" ? "tilled" : "failed";
  }

  /** farmland üstüne tohum ek */
  private async plantCell(farmland: Block, seed: string, token: TaskToken): Promise<"planted" | "failed"> {
    const bot = requireBot(this.instance);
    const live = bot.blockAt(farmland.position);
    const above0 = live ? bot.blockAt(live.position.offset(0, 1, 0)) : null;
    if (above0 && CROPS[above0.name]) return "planted";
    if (!live || live.name !== "farmland") return "failed";
    if (!isAirLike(above0) && above0) return "failed";
    const item = bot.inventory.items().find((i) => i.name === seed);
    if (!item) return "failed";
    try {
      await boundedOp(bot.equip(item, "hand"), token, 3_000, "equip seeds");
      await boundedOp(bot.lookAt(live.position.offset(0.5, 1, 0.5), true), token, 1_200, "look");
      await boundedOp(bot.placeBlock(live, new Vec3(0, 1, 0)), token, 2_000, `plant ${seed}`);
    } catch (e) {
      if (token.cancelled) throw e;
    }
    await sleepCancellable(80, token);
    const above = bot.blockAt(farmland.position.offset(0, 1, 0));
    return above && CROPS[above.name] ? "planted" : "failed";
  }

  /**
   * Vanilla irrigation: stand beside a dirt cell, dig THAT cell (not the block
   * under it), pour the bucket into the hole so water sits at farmland Y.
   * Looking at y+1 dumps water on top of the dirt (floating source).
   */
  private async tryPlaceWaterSource(
    c: { x: number; y: number; z: number; r: number },
    token: TaskToken,
    destHint?: Block
  ): Promise<boolean> {
    const bot = requireBot(this.instance);
    if (this.instance.config.inventory.bannedItems.includes("water_bucket")) return false;
    if (isCreativeMode(bot)) {
      await creativeEnsureItem(bot, "water_bucket", 1);
    }
    const bucket = bot.inventory.items().find((i) => i.name === "water_bucket");
    if (!bucket) return false;

    const isGood = (b: Block | null): b is Block => {
      if (!b) return false;
      if (isWaterBlockName(b.name)) return false;
      if (!TILLABLE.has(b.name) && b.name !== "farmland") return false;
      const above = bot.blockAt(b.position.offset(0, 1, 0));
      if (above && CROPS[above.name]) return false;
      return true;
    };

    let dest: Block | null = null;
    if (destHint) {
      dest = bot.blockAt(destHint.position);
      if (dest && isWaterBlockName(dest.name)) return true;
      if (!isGood(dest)) return false;
    } else {
      dest = bot.blockAt(new Vec3(c.x, c.y, c.z));
      if (!isGood(dest)) dest = scanArea(bot, c, (b) => isGood(b), 4)[0] ?? null;
      if (!dest) return false;
    }
    if (isWaterBlockName(dest.name)) return true;

    try {
      const atRim = await walkToHoleRim(this.instance, dest.position, token);
      if (!atRim) {
        this.log().warn("Farm water", `could not reach hole rim at ${dest.position.x},${dest.position.z}`);
        return false;
      }
    } catch (e) {
      if (token.cancelled) throw e;
      return false;
    }

    const live = bot.blockAt(dest.position);
    if (!live) return false;
    if (isWaterBlockName(live.name)) return true;

    const grass = bot.blockAt(live.position.offset(0, 1, 0));
    if (
      grass &&
      (grass.name === "short_grass" || grass.name === "grass" || grass.name === "tall_grass" || grass.name === "snow")
    ) {
      try {
        await digCancelable(bot, grass, token);
      } catch (e) {
        if (token.cancelled) throw e;
      }
    }

    const toDig = bot.blockAt(dest.position);
    if (toDig && (TILLABLE.has(toDig.name) || toDig.name === "farmland")) {
      try {
        await digCancelable(bot, toDig, token);
      } catch (e) {
        if (token.cancelled) throw e;
        return false;
      }
    }

    await sleepCancellable(200, token);
    const hole = bot.blockAt(dest.position);
    if (hole && isWaterBlockName(hole.name)) return true;
    if (!hole || (hole.name !== "air" && hole.name !== "cave_air")) return false;
    try {
      await walkToHoleRim(this.instance, dest.position, token);
    } catch (e) {
      if (token.cancelled) throw e;
    }

    const floor = bot.blockAt(dest.position.offset(0, -1, 0));
    if (!floor || floor.boundingBox !== "block") return false;

    // Dig puts dirt in the hotbar and often auto-selects it. Equip the bucket
    // AFTER the hole exists, then click once — never placeBlock dirt here.
    if (isCreativeMode(bot)) await creativeEnsureItem(bot, "water_bucket", 1);
    const pourBucket = bot.inventory.items().find((i) => i.name === "water_bucket");
    if (!pourBucket) return false;
    try {
      await boundedOp(bot.equip(pourBucket, "hand"), token, 4_000, "equip water_bucket after dig");
    } catch (e) {
      if (token.cancelled) throw e;
      return false;
    }
    if (bot.heldItem?.name !== "water_bucket") return false;

    const ok = await pourWaterIntoCoord(bot, dest.position, token);
    if (ok) return true;
    const scoopOffsets: [number, number, number][] = [
      [0, 1, 0],
      [1, 1, 0],
      [-1, 1, 0],
      [0, 1, 1],
      [0, 1, -1]
    ];
    for (const [dx, dy, dz] of scoopOffsets) {
      const w = bot.blockAt(dest.position.offset(dx, dy, dz));
      if (!w || !isWaterBlockName(w.name)) continue;
      this.log().warn("Farm water", `misplaced at ${w.position.x},${w.position.y},${w.position.z} — scooping`);
      const empty = bot.inventory.items().find((i) => i.name === "bucket" || i.name === "water_bucket");
      if (!empty) break;
      try {
        await boundedOp(bot.equip(empty, "hand"), token, 3_000, "scoop misplaced");
        await boundedOp(bot.lookAt(w.position.offset(0.5, 0.4, 0.5), true), token, 1_200, "look misplaced");
        try {
          bot.activateItem(false);
        } catch {
          bot.activateItem();
        }
        await sleepCancellable(200, token);
      } catch (e) {
        if (token.cancelled) throw e;
      }
    }
    const filled = bot.blockAt(dest.position);
    if (filled && isWaterBlockName(filled.name)) return true;
    this.log().warn(
      "Farm water",
      `no water at ${dest.position.x},${dest.position.y},${dest.position.z} (still ${filled?.name ?? "?"})`
    );
    return false;
  }

  /** One water source hydrates a 9×9. Place at lattice points ~9 apart, never a row of holes. */
  private async ensurePlotHydration(
    c: { x: number; y: number; z: number; r: number },
    cells: Block[],
    token: TaskToken,
    report: ProgressFn
  ): Promise<number> {
    const bot = requireBot(this.instance);
    if (isRaining(bot)) return 0;
    const spots = hydrationLattice(c);
    let placed = 0;
    for (let i = 0; i < spots.length; i++) {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      const spot = spots[i]!;
      const here = bot.blockAt(spot);
      if (here && isWaterBlockName(here.name)) continue;
      if (isFarmlandHydrated(bot, spot)) continue;
      const coversDry = cells.some((cell) => {
        const dx = Math.abs(cell.position.x - spot.x);
        const dz = Math.abs(cell.position.z - spot.z);
        if (dx > 4 || dz > 4) return false;
        const live = bot.blockAt(cell.position);
        if (!live) return false;
        if (!TILLABLE.has(live.name) && live.name !== "farmland") return false;
        return !isFarmlandHydrated(bot, live.position);
      });
      if (!coversDry) continue;
      report({ done: i + 1, total: spots.length, label: `water @${spot.x},${spot.z}` });
      const hint = here ?? ({ position: spot } as Block);
      const ok = await this.tryPlaceWaterSource(c, token, hint).catch((e) => {
        if (token.cancelled) throw e;
        return false;
      });
      if (ok) placed++;
    }
    return placed;
  }

  // ---------------------------------------------------------------- runs

  /** çapalama koşusu: alandaki tüm uygun toprakları farmland yap */
  async runTill(opts: TillOpts, token: TaskToken, report: ProgressFn): Promise<string> {
    try {
      const bot = applyFarmMovement(this.instance);
      const c = areaCenter(this.instance, opts);
      const max = Math.max(1, Math.min(1024, opts.maxBlocks ?? (2 * c.r + 1) ** 2));
      const cells = sortWalkOrder(
        bot,
        scanArea(bot, c, (b, above) => TILLABLE.has(b.name) && (isAirLike(above) || above == null), max)
      );
      if (!cells.length) {
        return `No tillable soil (dirt/grass/dirt_path) within r=${c.r} of ${c.x},${c.y},${c.z}.`;
      }

      const releaseJump = holdNoJump(bot);
      let hydroNote = "";
      try {
      const waters = await this.ensurePlotHydration(c, cells, token, report);
      hydroNote = waters ? ` Placed ${waters} water source(s).` : "";

      const hoeName = await this.ensureHoe(token, report);
      let tilled = 0;
      let dry = 0;
      let failed = 0;
      for (let i = 0; i < cells.length; i++) {
        if (token.cancelled) throw new Error(token.reason ?? "cancelled");
        const cell = cells[i]!;
        const live = bot.blockAt(cell.position);
        if (!live || live.name === "air" || live.name === "cave_air" || isWaterBlockName(live.name)) {
          failed++;
          continue;
        }
        if (!isFarmlandHydrated(bot, live.position) && !isRaining(bot)) {
          failed++;
          dry++;
          continue;
        }
        report({ done: i + 1, total: cells.length, label: `till ${cell.position.x},${cell.position.z}  (${tilled} ok)` });
        try {
          const reached = await walkToCell(this.instance, cell, token);
          if (!reached) {
            failed++;
            continue;
          }
        } catch (e) {
          if (token.cancelled) throw e;
          failed++;
          continue;
        }
        const held = bot.heldItem?.name ?? "";
        if (!held.endsWith("_hoe")) await this.ensureHoe(token, report);
        const res = await this.tillCell(cell, token);
        if (res === "tilled") tilled++;
        else failed++;
      }
      const msg = `Tilled ${tilled}/${cells.length} block(s) with ${hoeName}${failed ? ` · ${failed} failed/skipped` : ""}.${hydroNote}`;
      if (!tilled) return dry ? `No soil tilled: there is no water within 4 blocks of it, and the bot has no water bucket.` : `No soil tilled: none of ${cells.length} block(s) could be reached.`;
      this.log().info("Till finished", msg);
      report({ done: cells.length, total: cells.length, label: `tilled ${tilled}` });
      return msg;
      } finally {
        releaseJump();
      }
    } finally {
      restoreDefaultMovement(this.instance);
    }
  }

  /** ekim koşusu */
  async runPlant(opts: PlantOpts, token: TaskToken, report: ProgressFn): Promise<string> {
    try {
    const bot = applyFarmMovement(this.instance);
    const c = areaCenter(this.instance, opts);
    const seed = seedForCrop(opts.crop ?? "wheat_seeds");
    const max = Math.max(1, Math.min(1024, opts.maxBlocks ?? (2 * c.r + 1) ** 2));
    const cells = sortWalkOrder(
      bot,
      scanArea(bot, c, (b, above) => isPlantableFarmland(b, above), max)
    );
    if (!cells.length) return `No empty farmland within r=${c.r} — till first (till_soil).`;

    const have = await this.ensureSeeds(seed, token);
    if (have <= 0) {
      if (isCreativeMode(bot)) {
        await creativeEnsureItem(bot, seed, 16);
      }
    }
    if (bot.inventory.items().reduce((s, i) => s + (i.name === seed ? i.count : 0), 0) <= 0) {
      return `No ${seed} in inventory — harvest/collect some first (grass drops wheat_seeds; crops drop their own seeds).`;
    }
    const releaseJump = holdNoJump(bot);
    let planted = 0;
    let failed = 0;
    let consecutiveFail = 0;
    try {
    for (let i = 0; i < cells.length; i++) {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      if (!bot.inventory.items().some((it) => it.name === seed)) break;
      const cell = cells[i]!;
      const live = bot.blockAt(cell.position);
      const above = live ? bot.blockAt(live.position.offset(0, 1, 0)) : null;
      if (!live || !isPlantableFarmland(live, above)) continue;
      report({ done: planted + failed, total: cells.length, label: `plant ${seed} @${cell.position.x},${cell.position.z}` });
      try {
        const reached = await walkToCell(this.instance, cell, token);
        if (!reached) {
          failed++;
          consecutiveFail++;
          if (consecutiveFail >= 5) break;
          continue;
        }
      } catch (e) {
        if (token.cancelled) throw e;
        failed++;
        consecutiveFail++;
        if (consecutiveFail >= 5) break;
        continue;
      }
      const res = await this.plantCell(cell, seed, token);
      if (res === "planted") {
        planted++;
        consecutiveFail = 0;
      } else {
        failed++;
        consecutiveFail++;
        const still = scanArea(bot, c, (b, a) => isPlantableFarmland(b, a), 8);
        if (!still.length || consecutiveFail >= 5) break;
      }
    }
    } finally {
      releaseJump();
    }
    const msg = `Planted ${planted} ${seed}${failed ? ` · ${failed} failed` : ""}${planted < cells.length && !bot.inventory.items().some((it) => it.name === seed) ? " · ran out of seeds" : ""}.`;
    if (!planted && failed) return `No ${seed} planted: none of ${cells.length} place(s) could be reached.`;
    this.log().info("Plant finished", msg);
    report({ done: cells.length, total: cells.length, label: `planted ${planted}` });
    return msg;
    } finally {
      restoreDefaultMovement(this.instance);
    }
  }

  /** hasat koşusu (olgun ekinler; opsiyonel yeniden ekim) */
  async runHarvest(opts: HarvestOpts, token: TaskToken, report: ProgressFn): Promise<string> {
    try {
    const bot = applyFarmMovement(this.instance);
    const releaseJump = holdNoJump(bot);
    try {
    const c = areaCenter(this.instance, opts);
    const replant = opts.replant !== false;
    const max = Math.max(1, Math.min(1024, opts.maxBlocks ?? (2 * c.r + 1) ** 2));
    const cells = scanArea(bot, c, (b) => isMatureCrop(b), max);
    if (!cells.length) return `No mature crops within r=${c.r} of ${c.x},${c.y},${c.z} — they may still be growing.`;

    let harvested = 0;
    let replanted = 0;
    let failed = 0;
    const again = new Set<number>();
    for (let i = 0; i < cells.length; i++) {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      const cell = cells[i]!;
      const cropName = cell.name;
      report({ done: i + 1, total: cells.length, label: `harvest ${cropName} @${cell.position.x},${cell.position.z}` });
      try {
        const reached = await walkToCell(this.instance, cell, token);
        if (!reached) {
          failed++;
          continue;
        }
      } catch (e) {
        if (token.cancelled) throw e;
        failed++;
        continue;
      }
      const live = bot.blockAt(cell.position);
      if (!live || !isMatureCrop(live)) continue; // biri önce kırdı
      try {
        await digCancelable(bot, live, token);
        harvested++;
      } catch (e) {
        if (token.cancelled) throw e;
        failed++;
        continue;
      }
      // Drops land on the crop cell; harvest reach is ~3m so the bot is often
      // too far for the vanilla pickup magnet (~1.3m). Step onto the cell first.
      if (!isCreativeMode(bot)) {
        try {
          await farmNear(
            this.instance,
            cell.position.x + 0.5,
            cell.position.y,
            cell.position.z + 0.5,
            0.7,
            token
          );
          await sleepCancellable(400, token);
        } catch (e) {
          if (token.cancelled) throw e;
        }
      }
      // the server can put a crop back that it did not see dug the way it wants
      const back = bot.blockAt(cell.position);
      if (back && isMatureCrop(back) && !again.has(i)) {
        again.add(i--);
        harvested--;
        continue;
      }
      // yeniden ekim (drop'lar yerdeyken bile tohum envanterde olabilir)
      if (replant) {
        let under = bot.blockAt(cell.position.offset(0, -1, 0));
        const seed = cropForSeed(cropName);
        if (under && TILLABLE.has(under.name)) {
          await this.ensureHoe(token, report);
          await this.tillCell(under, token);
          under = bot.blockAt(under.position);
        }
        if (under && under.name === "farmland" && seed) {
          await this.ensureSeeds(seed, token);
          const res = await this.plantCell(under, seed, token).catch((e) => {
            if (token.cancelled) throw e;
            return "failed" as const;
          });
          if (res === "planted") replanted++;
        }
      }
      if (!isCreativeMode(bot) && harvested % 4 === 0) {
        try {
          await runSmartCollectDrops(this.instance, undefined, Math.max(8, c.r + 2), token, () => {}, 6_000);
        } catch (e) {
          if (token.cancelled) throw e;
        }
      }
    }
    if (!isCreativeMode(bot)) {
      restoreDefaultMovement(this.instance);
      try {
        await runSmartCollectDrops(this.instance, undefined, Math.max(12, c.r + 6), token, () => {}, 20_000);
      } catch (e) {
        if (token.cancelled) throw e;
      }
    }
    const hasChest = opts.depositX != null && opts.depositY != null && opts.depositZ != null;
    const wantChest = hasChest || opts.depositNearest !== false;
    let depositNote = "";
    if (wantChest) {
      restoreDefaultMovement(this.instance);
      try {
        await this.depositFarmProduce(opts, c.r, token, report);
        depositNote = " Deposited to chest.";
      } catch (e) {
        if (token.cancelled) throw e;
        depositNote = ` Chest: ${e instanceof Error ? e.message : String(e)}`;
        this.log().warn("Harvest deposit failed", e instanceof Error ? e.message : String(e));
      }
    }
    const msg = `Harvested ${harvested} crop(s)${replant ? `, replanted ${replanted}` : ""}${failed ? ` · ${failed} failed` : ""}.${depositNote}`;
    if (!harvested && failed) return `No crop harvested: none of ${cells.length} could be reached or dug.`;
    this.log().info("Harvest finished", msg);
    report({ done: cells.length, total: cells.length, label: `harvested ${harvested}` });
    return msg;
    } finally {
      releaseJump();
    }
    } finally {
      restoreDefaultMovement(this.instance);
    }
  }

  /** Deposit produce; keep a plot's worth of each seed for replant. Default: nearest chest. */
  private async depositFarmProduce(
    opts: { depositX?: number; depositY?: number; depositZ?: number; depositNearest?: boolean },
    radius: number,
    token: TaskToken,
    report: ProgressFn
  ): Promise<void> {
    const hasChest = opts.depositX != null && opts.depositY != null && opts.depositZ != null;
    const keepCounts: Record<string, number> = {};
    const keep = Math.min(64, (radius * 2 + 1) ** 2);
    for (const def of Object.values(CROPS)) keepCounts[def.seed] = keep;
    const items = [...FARM_PRODUCE];
    if (hasChest) {
      await depositToChest(
        this.instance,
        { x: opts.depositX, y: opts.depositY, z: opts.depositZ, items, keepCounts, searchRadius: 64 },
        token,
        report
      );
      return;
    }
    // the nearest chests one after the other, then a remembered or a new one (issue #19)
    await depositToChest(this.instance, { items, keepCounts, searchRadius: 64 }, token, report);
  }

  /**
   * Loop the existing plot: harvest + replant + deposit. Till/water only on cycle 1.
   * Does not convert new grass into farmland every lap.
   */
  async runFarmCycle(opts: FarmCycleOpts, token: TaskToken, report: ProgressFn): Promise<void> {
    try {
    const seed = seedForCrop(opts.crop ?? "wheat_seeds");
    const interval = Math.max(10, Math.min(3600, opts.intervalSec ?? 45)) * 1000;
    const maxCycles = Math.max(0, Math.floor(opts.maxCycles ?? 0));
    const doTill = opts.till !== false;
    const hasChest = opts.depositX != null && opts.depositY != null && opts.depositZ != null;
    const totals = new Map<string, number>();

    let cycle = 0;
    for (;;) {
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      applyFarmMovement(this.instance);
      const c = areaCenter(this.instance, opts);
      cycle++;
      const cycLabel = maxCycles ? `${cycle}/${maxCycles}` : `${cycle}`;
      report({ done: cycle - 1, total: maxCycles || cycle, label: `farm cycle ${cycLabel}` });

      const bot = requireBot(this.instance);
      const countProduce = () => {
        const m = new Map<string, number>();
        for (const it of bot.inventory.items()) {
          if (FARM_PRODUCE.has(it.name)) m.set(it.name, (m.get(it.name) ?? 0) + it.count);
        }
        return m;
      };
      const before = countProduce();

      try {
        await this.runHarvest(
          {
            ...opts,
            x: c.x,
            y: c.y,
            z: c.z,
            radius: c.r,
            replant: opts.replant !== false,
            depositX: opts.depositX,
            depositY: opts.depositY,
            depositZ: opts.depositZ,
            depositNearest: hasChest ? false : opts.depositNearest !== false
          },
          token,
          report
        );
      } catch (e) {
        if (token.cancelled) throw e;
        this.log().warn("Farm cycle: harvest step failed", e instanceof Error ? e.message : String(e));
      }

      // Setup once: water + till, after what is ripe is in. A field that is already there is not
      // worth going off for the wood of a hoe.
      const noHoeNeeded = () =>
        !isCreativeMode(bot) &&
        !bot.inventory.items().some((i) => i.name.endsWith("_hoe")) &&
        scanArea(bot, c, (b) => b.name === "farmland", 1).length > 0;
      if (doTill && cycle === 1 && !noHoeNeeded()) {
        try {
          await this.runTill({ ...opts, x: c.x, y: c.y, z: c.z, radius: c.r, maxBlocks: 96 }, token, report);
        } catch (e) {
          if (token.cancelled) throw e;
          this.log().warn("Farm cycle: till step failed", e instanceof Error ? e.message : String(e));
        }
      }

      // 3) boş farmland kalan yerlere ekim
      try {
        await this.runPlant({ ...opts, x: c.x, y: c.y, z: c.z, radius: c.r, crop: seed }, token, report);
      } catch (e) {
        if (token.cancelled) throw e;
        this.log().warn("Farm cycle: plant step failed", e instanceof Error ? e.message : String(e));
      }

      const after = countProduce();
      for (const [name, n] of after) {
        const gained = n - (before.get(name) ?? 0);
        if (gained > 0) totals.set(name, (totals.get(name) ?? 0) + gained);
      }

      // 4) depola: belirli sandık (veya depositNearest) — tohumları ekim için sakla
      const shouldDeposit = hasChest || opts.depositNearest;
      const produceNow = [...after.entries()].reduce((s, [, n]) => s + n, 0);
      if (shouldDeposit && produceNow > 0) {
        const keepCounts: Record<string, number> = {};
        // yeniden ekim stoğu: alan kadar tohum elde kalsın
        keepCounts[seed] = Math.min(64, (c.r * 2 + 1) ** 2);
        try {
          await depositToChest(
            this.instance,
            {
              x: hasChest ? opts.depositX : undefined,
              y: hasChest ? opts.depositY : undefined,
              z: hasChest ? opts.depositZ : undefined,
              items: [...FARM_PRODUCE],
              keepCounts
            },
            token,
            report
          );
          // sandık başından tarlaya dön
          await farmNear(this.instance, c.x + 0.5, c.y, c.z + 0.5, 3, token).catch((e) => {
            if (token.cancelled) throw e;
          });
        } catch (e) {
          if (token.cancelled) throw e;
          this.log().warn("Farm cycle: deposit failed", e instanceof Error ? e.message : String(e));
        }
      }

      const totalTxt = [...totals.entries()].map(([n, v]) => `${n}×${v}`).join(", ") || "none yet";
      this.instance.getLogger().info(`Farm cycle ${cycLabel} done`, `yield so far: ${totalTxt}`);
      report({ done: cycle, total: maxCycles || cycle + 1, label: `cycle ${cycLabel} · yield: ${totalTxt.slice(0, 60)}` });

      if (maxCycles && cycle >= maxCycles) break;
      // Empty first pass (water/till failed) — do not sit 45s looking stuck.
      const wait = totalTxt === "none yet" ? Math.min(interval, 8_000) : interval;
      await sleepCancellable(wait, token);
    }
    } finally {
      restoreDefaultMovement(this.instance);
    }
  }

  // ---------------------------------------------------------------- enqueue facades

  enqueueTill(opts: TillOpts, priority: number = PRIORITY.USER) {
    const r = Math.max(1, Math.min(AREA_MAX_R, Math.floor(opts.radius ?? 6)));
    return this.instance.tasks.enqueue(
      {
        type: "till",
        label: `till soil r=${r}${opts.x != null ? ` @${Math.floor(opts.x)},${Math.floor(opts.z ?? 0)}` : ""}`,
        priority,
        params: { ...opts },
        requeueOnPreempt: true
      },
      () => async (token, report) => {
        const msg = await this.runTill(opts, token, report);
        if (msg.startsWith("No ")) throw new Error(msg);
      }
    );
  }

  enqueuePlant(opts: PlantOpts, priority: number = PRIORITY.USER) {
    const seed = seedForCrop(opts.crop ?? "wheat_seeds");
    return this.instance.tasks.enqueue(
      {
        type: "plant",
        label: `plant ${seed} r=${Math.floor(opts.radius ?? 6)}`,
        priority,
        params: { ...opts },
        requeueOnPreempt: true
      },
      () => async (token, report) => {
        const msg = await this.runPlant(opts, token, report);
        if (msg.startsWith("No ")) throw new Error(msg);
      }
    );
  }

  enqueueHarvest(opts: HarvestOpts, priority: number = PRIORITY.USER) {
    return this.instance.tasks.enqueue(
      {
        type: "harvest",
        label: `harvest r=${Math.floor(opts.radius ?? 6)}${opts.replant === false ? "" : " +replant"}`,
        priority,
        params: { ...opts },
        requeueOnPreempt: true
      },
      () => async (token, report) => {
        const msg = await this.runHarvest(opts, token, report);
        if (msg.startsWith("No crop")) throw new Error(msg);
      }
    );
  }

  enqueueFarmCycle(opts: FarmCycleOpts, priority: number = PRIORITY.USER) {
    const seed = seedForCrop(opts.crop ?? "wheat_seeds");
    const chest =
      opts.depositX != null && opts.depositY != null && opts.depositZ != null
        ? ` → chest ${Math.floor(opts.depositX)},${Math.floor(opts.depositY)},${Math.floor(opts.depositZ)}`
        : opts.depositNearest
          ? " → nearest chest"
          : "";
    return this.instance.tasks.enqueue(
      {
        type: "farm-cycle",
        label: `farm ${seed} r=${Math.floor(opts.radius ?? 6)}${chest}${opts.maxCycles ? ` ×${opts.maxCycles}` : " (loop)"}`,
        priority,
        params: { ...opts },
        requeueOnPreempt: true
      },
      () => (token, report) => this.runFarmCycle(opts, token, report)
    );
  }
}

export { CROPS, FARM_PRODUCE, seedForCrop } from "./crops";
