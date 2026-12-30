import type { Bot } from "mineflayer";
import { goals } from "mineflayer-pathfinder";
import type { BotInstance } from "../../core/BotInstance";
import { partOfBuild } from "../build/place";
import { lavaBeside } from "../gather/mine";
import { ensureMovement } from "../movement";
import { v3 } from "../build/vec3util";
import { fillBucket, isBurning, pourWaterHere } from "./fluids";

export interface HazardGuardConfig {
  enabled: boolean;
  /** Ateş/lav fleeing yarıçapı */
  escapeRadius: number;
  /** Su bulunca söndür / exit lava */
  seekWater: boolean;
  /** Inventory has insufficient water_bucket varsa acil dök (ateş üstünde) */
  useWaterBucket: boolean;
}

export const DEFAULT_HAZARD_GUARD: HazardGuardConfig = {
  enabled: true,
  escapeRadius: 12,
  seekWater: true,
  useWaterBucket: true
};

export interface HazardGuardState {
  active: boolean;
  onFire: boolean;
  inLava: boolean;
  nearHazard: boolean;
  action: string;
}

/**
 * Ateş / lav / magma koruması (otomatik):
 * - lavdaysa çık (jump + en yakın safe blocks)
 * - on firesa suya koş veya kovayla sön
 * - altta magma/ateş varsa kaç
 */
export class HazardGuardService {
  private bot: Bot | null = null;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastEscape = 0;
  private lastLog = 0;
  private lastBucket = 0;
  private state: HazardGuardState = idleState();

  constructor(private readonly instance: BotInstance) {}

  getState(): HazardGuardState {
    return { ...this.state };
  }

  private cfg(): HazardGuardConfig {
    const s = this.instance.config.survival as { hazardGuard?: Partial<HazardGuardConfig> };
    return { ...DEFAULT_HAZARD_GUARD, ...(s.hazardGuard ?? {}) };
  }

  private log() {
    return this.instance.getLogger();
  }

  attach(bot: Bot) {
    this.detach();
    this.bot = bot;
    this.timer = setInterval(() => void this.tick(), 120);
    setTimeout(() => void this.tick(), 300);
    setTimeout(() => void this.tick(), 1000);
  }

  detach() {
    const bot = this.bot;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (bot) {
      try {
        bot.setControlState("jump", false);
        bot.setControlState("forward", false);
        bot.setControlState("sprint", false);
        bot.pathfinder?.setGoal(null);
      } catch {
        /* */
      }
    }
    this.bot = null;
    this.busy = false;
    this.state = idleState();
  }

  private async tick() {
    const bot = this.bot;
    if (!bot || this.instance.status !== "online" || !bot.entity) return;
    const cfg = this.cfg();
    if (!cfg.enabled) {
      if (this.state.active) this.state = idleState();
      return;
    }

    const onFire = isBurning(bot.entity);
    const inLava = isInLava(bot);
    const feetHazard = isFeetOnHazard(bot);
    const danger = onFire || inLava || feetHazard;

    this.state.onFire = onFire;
    this.state.inLava = inLava;
    this.state.nearHazard = feetHazard;
    this.state.active = danger;

    if (!danger) {
      if (this.state.action && this.state.action !== "safe") {
        this.state.action = "safe";
      }
      return;
    }

    if (inLava && Date.now() - this.lastLog > 3000) {
      this.lastLog = Date.now();
      this.log().warn("Lava guard", "in lava — exiting");
    }
    if (this.busy) return;
    this.busy = true;
    try {
      if (inLava || feetHazard) await this.stepOut(bot, inLava);
      else if (Date.now() - this.lastEscape > 1800) {
        this.lastEscape = Date.now();
        await this.putOut(bot, cfg);
      }
    } catch (e) {
      this.log().debug("Hazard flee", e instanceof Error ? e.message : String(e));
    } finally {
      this.busy = false;
    }
  }

  /**
   * Straight off the burning block, steered by hand: the route finder takes a neighbouring block as
   * good as reached and stayed in the fire. After that a route is a matter of the task again.
   */
  private async stepOut(bot: Bot, inLava: boolean) {
    this.state.action = inLava ? "exit lava" : "leave the fire";
    const at = (x: number, y: number, z: number) => bot.blockAt(v3(x, y, z), false);
    const goal = bot.pathfinder?.goal ?? null;
    let paused = false;
    try {
      for (const until = Date.now() + 4_000; Date.now() < until; ) {
        if (this.bot !== bot || this.instance.status !== "online") return;
        if (!isInLava(bot) && !isFeetOnHazard(bot)) return;
        const way = wayOut(at, bot.entity.position, 7);
        const next = way?.[0];
        if (!next) {
          // walled in, as in a shaft that lava ran into: dig a step to climb out by
          if (!inLava || !(await this.digStep(bot))) return;
          continue;
        }
        if (!paused && goal) bot.pathfinder.setGoal(null);
        paused = true;
        const p = bot.entity.position;
        await bot.look(Math.atan2(-(next.x + 0.5 - p.x), -(next.z + 0.5 - p.z)), 0, true);
        bot.setControlState("forward", true);
        bot.setControlState("sprint", !isInLava(bot));
        bot.setControlState("jump", isInLava(bot) || next.y > Math.floor(p.y + 0.01));
        await sleep(50);
      }
    } finally {
      for (const key of ["forward", "sprint", "jump"] as const) bot.setControlState(key, false);
      if (paused && goal && this.bot === bot && !bot.pathfinder.goal) bot.pathfinder.setGoal(goal, (goal as { dynamic?: boolean }).dynamic);
    }
  }

  /** Opens the wall one block above the feet, two high: a step a bot can climb out of the lava on. */
  private async digStep(bot: Bot): Promise<boolean> {
    const at = (x: number, y: number, z: number) => bot.blockAt(v3(x, y, z), false);
    if (this.instance.config.movement.canDig === false) return false;
    const f = bot.entity.position.floored();
    const ways = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const)
      .map(([dx, dz]) => {
        const cells = [at(f.x, f.y + 2, f.z), at(f.x + dx, f.y + 2, f.z + dz), at(f.x + dx, f.y + 1, f.z + dz)].filter((b) => b && b.boundingBox !== "empty");
        const floor = at(f.x + dx, f.y, f.z + dz)?.boundingBox === "block";
        const ok = floor && cells.every((b) => bot.canDigBlock(b!) && !partOfBuild(bot, b) && !lavaBeside((x, y, z) => (x === f.x && z === f.z ? null : at(x, y, z)), b!.position));
        return { cells, ms: ok ? cells.reduce((sum, b) => sum + bot.digTime(b!), 0) : Infinity };
      })
      .sort((a, b) => a.ms - b.ms);
    const best = ways[0]!;
    if (!Number.isFinite(best.ms) || best.ms > 8_000) return false;
    this.state.action = "dig out of the lava";
    for (const b of best.cells) {
      if (this.bot !== bot) return false;
      if (bot.targetDigBlock) bot.stopDigging();
      const tool = bot.pathfinder?.bestHarvestTool(b!);
      if (tool && bot.heldItem?.type !== tool.type) await bot.equip(tool, "hand").catch(() => {});
      await bot.dig(b!, true);
    }
    return true;
  }

  /** Off the fire but still in flames: water from the bucket, or a run to water that is near enough. */
  private async putOut(bot: Bot, cfg: HazardGuardConfig) {
    if (cfg.useWaterBucket && Date.now() - this.lastBucket > 2500 && (await this.tryWaterBucket(bot))) {
      this.lastBucket = Date.now();
      this.state.action = "extinguish with water bucket";
      this.log().info("Hazard guard", "water_bucket used");
      return;
    }
    // the flames last some eight seconds: farther away it is not worth the way
    const water = cfg.seekWater ? nearestWater(bot, Math.min(cfg.escapeRadius, 12)) : null;
    if (!water) return;
    this.state.action = "run to water/safe";
    ensureMovement(this.instance, { allowSprintNow: true });
    const mine = new goals.GoalBlock(water.x, water.y, water.z);
    const before = bot.pathfinder.goal ?? null;
    bot.pathfinder.setGoal(mine);
    for (const until = Date.now() + 5_000; Date.now() < until; ) {
      await sleep(80);
      if (this.bot !== bot || this.instance.status !== "online") return;
      if (!isBurning(bot.entity) || isInLava(bot) || isFeetOnHazard(bot) || bot.pathfinder.goal !== mine) break;
    }
    if (bot.pathfinder.goal === mine) bot.pathfinder.setGoal(before);
  }

  private async tryWaterBucket(bot: Bot): Promise<boolean> {
    if (this.instance.config.inventory.bannedItems.includes("water_bucket")) return false;
    if (/nether/.test(String(bot.game?.dimension ?? ""))) return false; // it would be gone at once
    const cell = await pourWaterHere(bot);
    if (!cell) return false;
    for (let i = 0; i < 20 && isBurning(bot.entity); i++) await sleep(50);
    await fillBucket(bot, cell, "water");
    return true;
  }
}

function idleState(): HazardGuardState {
  return { active: false, onFire: false, inLava: false, nearHazard: false, action: "" };
}

function isInLava(bot: Bot): boolean {
  try {
    if ((bot.entity as { isInLava?: boolean }).isInLava) return true;
    const p = bot.entity.position;
    for (const oy of [0, 0.5, 1]) {
      const b = bot.blockAt(v3(Math.floor(p.x), Math.floor(p.y + oy), Math.floor(p.z)));
      if (b && (b.name === "lava" || b.name.includes("lava"))) return true;
    }
  } catch {
    /* */
  }
  return false;
}

function isFeetOnHazard(bot: Bot): boolean {
  try {
    const p = bot.entity.position;
    const below = bot.blockAt(v3(Math.floor(p.x), Math.floor(p.y - 0.2), Math.floor(p.z)));
    const at = bot.blockAt(v3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
    for (const b of [below, at]) {
      if (!b) continue;
      const n = b.name;
      if (n === "fire" || n === "soul_fire" || n === "lava" || n.includes("lava") || n === "magma_block" || n === "campfire" || n === "soul_campfire") {
        return true;
      }
    }
  } catch {
    /* */
  }
  return false;
}

function isHazardBlock(name: string): boolean {
  return (
    name === "lava" ||
    name.includes("lava") ||
    name === "fire" ||
    name === "soul_fire" ||
    name === "magma_block" ||
    name === "campfire" ||
    name === "soul_campfire"
  );
}

type Cell = { x: number; y: number; z: number };
type LookAt = (x: number, y: number, z: number) => { name: string; boundingBox: string } | null | undefined;

/**
 * The shortest way to ground that does not burn, step by step; also through more fire when there is
 * no other. Null when the bot is walled in.
 */
export function wayOut(at: LookAt, from: Cell, radius: number): Cell[] | null {
  const solid = (x: number, y: number, z: number) => at(x, y, z)?.boundingBox !== "empty";
  const burns = (x: number, y: number, z: number) => isHazardBlock(at(x, y, z)?.name ?? "") || (solid(x, y - 1, z) && isHazardBlock(at(x, y - 1, z)?.name ?? ""));
  const start = { x: Math.floor(from.x), y: Math.floor(from.y + 0.01), z: Math.floor(from.z) };
  const open = [{ ...start, cost: 0, way: [] as Cell[] }];
  const seen = new Set<string>();
  while (open.length) {
    open.sort((a, b) => a.cost - b.cost);
    const c = open.shift()!;
    const key = `${c.x},${c.y},${c.z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (c.way.length && !burns(c.x, c.y, c.z) && solid(c.x, c.y - 1, c.z)) return c.way;
    const swims = /lava|water/.test(at(c.x, c.y, c.z)?.name ?? "");
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const [x, z] = [c.x + dx, c.z + dz];
      if (Math.abs(x - start.x) > radius || Math.abs(z - start.z) > radius) continue;
      for (const dy of [0, 1, -1, -2, -3]) {
        const y = c.y + dy;
        if (solid(x, y, z) || solid(x, y + 1, z)) continue;
        if (dy > 0 && solid(c.x, c.y + 2, c.z)) continue; // no room to jump
        if (dy < 0 && solid(x, c.y, z)) continue;
        // a step needs ground, or a fluid to swim in
        const wet = /lava|water/.test(at(x, y, z)?.name ?? "");
        if (!solid(x, y - 1, z) && !wet) continue;
        open.push({ x, y, z, cost: c.cost + 1 + (burns(x, y, z) ? 3 : 0) + (dy ? 0.5 : 0), way: [...c.way, { x, y, z }] });
        break;
      }
    }
    if (swims && !solid(c.x, c.y + 1, c.z)) open.push({ x: c.x, y: c.y + 1, z: c.z, cost: c.cost + 1, way: [...c.way, { x: c.x, y: c.y + 1, z: c.z }] });
  }
  return null;
}

function nearestWater(bot: Bot, radius: number): Cell | null {
  return bot.findBlock({
    matching: (b) => b.name === "water" || b.name === "flowing_water" || b.name === "bubble_column",
    maxDistance: radius,
    // one block of it does; deep water is for the water guard
    useExtraInfo: (b) => Math.abs(b.position.y - bot.entity.position.y) <= 4 && bot.blockAt(b.position.offset(0, 1, 0), false)?.boundingBox === "empty"
  })?.position ?? null;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
