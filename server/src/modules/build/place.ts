import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";
import { goals } from "mineflayer-pathfinder";
import type { BotInstance } from "../../core/BotInstance";
import { isTokenAborted, type TaskToken } from "../../core/TaskQueue";
import { ensureMovement, resetSearchBudget, SEARCH_BUDGETS, setSearchBudget, type EnsureMovementOpts } from "../movement";
import { cutPathAtDrop } from "../movement/trail";
import {
  dist3,
  isFullCube,
  isGravityBlock,
  isLiquid,
  isReplaceableBlock,
  isUnbreakable,
  namesMatch,
  sleep,
  waitForBlockMatch
} from "./maneuver";
import { attachOffset, doorSides, hingeBeside, hingeCursor, lookFor, needsNeighbor, preferredOffsets, turnedProps, wantedHalf, type BesideDoor, type BlockProps, type Offset } from "./attach";
import { creativeEnsureItem, isCreativeMode } from "./creative";
import { finishBlock, nextStep, pourPoint, takesMore } from "./finish";
import { equipBestToolForBlock, pickScaffoldItem } from "./tools";
import type { ScaffoldTracker } from "./scaffold";
import { cellKey, findStand, isShutIn, towerToward, towerWorld, type Cell } from "./tower";
import { v3 } from "./vec3util";

const FACES: [number, number, number][] = [
  [0, -1, 0],
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1]
];

/** Placement reach — NEVER call the pathfinder inside this radius */
export const PLACE_REACH = 4.5;
/** Path approach radius */
const PATH_RANGE = 2.8;
/** Path timeout (ms) */
const PATH_TIMEOUT_MS = 8_000;

export type PlaceResult = "placed" | "skipped" | "failed" | "outofreach" | "noitem";

export interface PlaceOptions {
  retries?: number;
  /** walking-by placement: no pathfinding, return "outofreach" instead */
  skipPath?: boolean;
  /** do not disturb pathfinder goal/controls (used while walking) */
  softSettle?: boolean;
  /** schematic block state — used for best-effort orientation */
  props?: Record<string, string | number | boolean>;
  /** called after a wrong existing block got broken (drop pickup is caller's job) */
  onFixedWrongBlock?: (pos: { x: number; y: number; z: number }, name: string) => void;
}

/**
 * soft=true: do NOT break pathfinder goal (placing while walking).
 * soft=false: stop, clear controls, settle for a stable look-and-place.
 */
async function settleForPlacement(bot: Bot, soft = false) {
  if (!soft) {
    try {
      bot.pathfinder?.setGoal(null);
    } catch {
      /* */
    }
    try {
      bot.clearControlStates();
    } catch {
      /* */
    }
    try {
      bot.setControlState("jump", false);
    } catch {
      /* */
    }
  }
  const v = bot.entity?.velocity;
  const moving = Boolean(v) && (Math.abs(v!.x) > 0.04 || Math.abs(v!.z) > 0.04 || Math.abs(v!.y) > 0.12);
  if (soft) {
    await sleep(moving ? 25 : 10);
    return;
  }
  await sleep(moving ? 140 : 50);
}

/** Force-release pathfinder + movement keys (used on cancel / pathNear finally). */
export function forceStopPath(bot: Bot) {
  try {
    const pf = bot.pathfinder as unknown as { setGoal?(g: null): void; stop?(): void };
    pf.stop?.();
    pf.setGoal?.(null);
  } catch {
    /* */
  }
  try {
    bot.clearControlStates();
  } catch {
    /* */
  }
}

/**
 * Race a mineflayer promise against the cancel token and a hard timeout.
 * Paper 1.21.x'te yanıtsız kalan placeBlock/equip await'leri runner'ı sonsuza
 * dek asıyordu (issue #4) — hiçbir sunucu işlemi sınırsız beklenemez.
 */
export async function boundedOp<T>(
  p: Promise<T>,
  token: TaskToken | null,
  ms: number,
  what: string,
  onKill?: () => void
): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  let poll: NodeJS.Timeout | null = null;
  const runKill = () => {
    try {
      onKill?.();
    } catch {
      /* */
    }
  };
  try {
    return await new Promise<T>((resolve, reject) => {
      p.then(resolve, reject);
      timer = setTimeout(() => {
        runKill();
        reject(new Error(`${what} timed out (${ms}ms)`));
      }, ms);
      if (token) {
        poll = setInterval(() => {
          if (isTokenAborted(token)) {
            runKill();
            reject(new Error(token.reason ?? "cancelled"));
          }
        }, 100);
      }
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (poll) clearInterval(poll);
    // asılı promise geç reject ederse proses düşmesin
    void p.catch(() => {});
  }
}

const EQUIP_TIMEOUT_MS = 6_000;
const PLACE_TIMEOUT_MS = 6_500;

function equipSafe(bot: Bot, item: Parameters<Bot["equip"]>[0], token: TaskToken | null): Promise<void> {
  return boundedOp(bot.equip(item, "hand"), token, EQUIP_TIMEOUT_MS, "equip");
}

function placeSafe(bot: Bot, refBlock: Block, face: Vec3, token: TaskToken | null): Promise<void> {
  return boundedOp(bot.placeBlock(refBlock, face), token, PLACE_TIMEOUT_MS, "placeBlock", () => {
    try {
      bot.pathfinder?.setGoal(null);
    } catch {
      /* */
    }
    try {
      bot.clearControlStates();
    } catch {
      /* */
    }
  });
}

/**
 * Dig that honors cancel: polls token and calls stopDigging so Stop/Reset
 * cannot hang forever inside `await bot.dig()` (Paper 1.21.x hang report).
 */
export async function digCancelable(bot: Bot, block: Block, token: TaskToken): Promise<void> {
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  let settled = false;
  let digErr: unknown = null;
  const digP = bot.dig(block, true).then(
    () => {
      settled = true;
    },
    (e) => {
      settled = true;
      digErr = e;
    }
  );
  while (!settled) {
    if (token.cancelled) {
      try {
        (bot as unknown as { stopDigging?(): void }).stopDigging?.();
      } catch {
        /* */
      }
      forceStopPath(bot);
      // don't wait forever for dig promise after stopDigging
      await Promise.race([digP, sleep(400)]);
      throw new Error(token.reason ?? "cancelled");
    }
    await sleep(60);
  }
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  if (digErr) throw digErr;
}

/**
 * Pathfind only when needed; no-op when already close.
 * clearGoal=false keeps the goal (placing while walking).
 * onTick lets the caller place blocks that come into reach en route.
 * Cancel aborts immediately (does not wait for long onTick/dig).
 */
/** Structure being built per bot: its finished blocks are no way through for the pathfinder. */
const structures = new WeakMap<Bot, ScaffoldTracker>();

export function guardStructure(bot: Bot, scaffolds: ScaffoldTracker | null) {
  if (scaffolds) structures.set(bot, scaffolds);
  else structures.delete(bot);
}

/** A finished block of what the bot is building right now: never a source of material. */
export function partOfBuild(bot: Bot, block: { name?: string; position?: { x: number; y: number; z: number } | null } | null | undefined): boolean {
  const p = block?.position;
  return Boolean(p) && structures.get(bot)?.plannedName(p!.x, p!.y, p!.z) === block!.name;
}

export async function pathNear(
  instance: BotInstance,
  x: number,
  y: number,
  z: number,
  range: number,
  token: TaskToken,
  opts?: {
    clearGoal?: boolean;
    timeoutMs?: number;
    onTick?: () => void | Promise<void>;
    movement?: EnsureMovementOpts;
  }
) {
  const bot = ensureMovement(instance, opts?.movement);
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  const structure = structures.get(bot);
  let digOut = false;
  if (structure) {
    const movements = (bot.pathfinder as unknown as { movements?: { exclusionAreasBreak: Array<(b: Block) => number> } }).movements;
    movements?.exclusionAreasBreak.push((b) =>
      !digOut && b?.position && structure.plannedName(b.position.x, b.position.y, b.position.z) === b.name ? 100 : 0
    );
  }
  if (dist3(bot, x, y, z) <= range + 0.5) return;

  const goal = new goals.GoalNear(x, y, z, range);
  // small detour budget first, widen only when nothing fits (same as goto/follow)
  let budget = 0;
  setSearchBudget(bot, budget);
  bot.pathfinder.setGoal(goal);
  const t0 = Date.now();
  const timeout = opts?.timeoutMs ?? PATH_TIMEOUT_MS;
  let noPath = false;
  let lastBest = dist3(bot, x, y, z);
  let lastProgressAt = Date.now();
  const onPath = (r: { status?: string; path?: Array<{ y: number }> }) => {
    if (r?.status !== "success" && r?.path && bot.entity) {
      cutPathAtDrop(r.path, Math.min(bot.entity.position.y, y) - 1.5);
    }
    if (r?.status === "noPath" || r?.status === "timeout") {
      if (budget < SEARCH_BUDGETS.length - 1) {
        if (r.path) r.path.length = 0;
        budget++;
        setSearchBudget(bot, budget);
        setImmediate(() => {
          if (!token.cancelled && bot.pathfinder.goal === goal) bot.pathfinder.setGoal(goal);
        });
        return;
      }
      // walled in by its own building: only then may it break through (repaired afterwards)
      if (structure && !digOut && bot.entity && isShutIn(towerWorld(instance, structure), bot.entity.position.floored())) {
        digOut = true;
        if (r.path) r.path.length = 0;
        setImmediate(() => {
          if (!token.cancelled && bot.pathfinder.goal === goal) bot.pathfinder.setGoal(goal);
        });
        return;
      }
      noPath = true;
    }
  };
  bot.on("path_update", onPath);
  try {
    while (!token.cancelled && Date.now() - t0 < timeout) {
      if (token.cancelled) break;
      if (noPath) break;
      const d = dist3(bot, x, y, z);
      if (d <= range + 0.55) break;
      // patience while progressing; bail when stuck (do not force-wait far away)
      if (d < lastBest - 0.25) {
        lastBest = d;
        lastProgressAt = Date.now();
      } else if (Date.now() - lastProgressAt > 7_000) {
        break;
      }
      if (opts?.onTick && !token.cancelled) {
        try {
          // onTick uses digCancelable — cancel aborts dig; do not fire-and-forget
          await opts.onTick();
        } catch (e) {
          if (token.cancelled) break;
          /* cluster place errors must not break the walk */
        }
      }
      if (token.cancelled) {
        forceStopPath(bot);
        break;
      }
      await sleep(40);
    }
  } finally {
    bot.removeListener("path_update", onPath);
    resetSearchBudget(bot);
    if (opts?.clearGoal !== false || token.cancelled) {
      forceStopPath(bot);
    }
  }
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
}

/**
 * Distance for reaching a block. Players reach from the eyes, so for a block overhead that is what
 * counts; measured from the feet the bot thought it was 1.6 blocks too low.
 */
export function placeDist(bot: Bot, x: number, y: number, z: number): number {
  const p = bot.entity.position;
  const eyeH = (bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62;
  const dy = Math.min(Math.abs(y - p.y), Math.abs(y - p.y - eyeH));
  return Math.hypot(x - p.x, dy, z - p.z);
}

export function distToBlock(instance: BotInstance, x: number, y: number, z: number): number {
  const bot = instance.bot;
  if (!bot?.entity) return 999;
  return placeDist(bot, x + 0.5, y + 0.5, z + 0.5);
}

/** Schematic block name → inventory item name(s) (liquids / special cases) */
export function itemNameForBlock(blockName: string): string[] {
  const n = blockName.replace(/^minecraft:/, "");
  if (n === "water" || n === "flowing_water") return ["water_bucket"];
  if (n === "lava" || n === "flowing_lava") return ["lava_bucket"];
  if (n === "powder_snow") return ["powder_snow_bucket"];
  if (n === "redstone_wire") return ["redstone"];
  if (n === "tripwire") return ["string"];
  if (n === "cocoa") return ["cocoa_beans"];
  if (n === "carrots") return ["carrot"];
  if (n === "potatoes") return ["potato"];
  if (n === "beetroots") return ["beetroot_seeds"];
  if (n === "wheat") return ["wheat_seeds"];
  if (n === "torchflower_crop") return ["torchflower_seeds"];
  if (n === "pitcher_crop") return ["pitcher_pod"];
  if (n === "bamboo_sapling") return ["bamboo"];
  if (n === "big_dripleaf_stem") return ["big_dripleaf"];
  if (n === "cave_vines" || n === "cave_vines_plant") return ["glow_berries"];
  if (/^(kelp|weeping_vines|twisting_vines)_plant$/.test(n)) return [n.replace("_plant", "")];
  if (n === "tall_seagrass") return ["seagrass"];
  if (n.startsWith("potted_")) return ["flower_pot"];
  if (n.endsWith("candle_cake")) return ["cake"];
  if (n.endsWith("_cauldron")) return ["cauldron"];
  if (n === "frosted_ice") return ["ice"];
  // the ground is worked with a hoe or a shovel afterwards
  if (n === "farmland") return ["dirt"];
  if (n === "dirt_path" || n === "grass_path") return [n, "dirt"];
  if (n === "melon_stem" || n === "attached_melon_stem") return ["melon_seeds"];
  if (n === "pumpkin_stem" || n === "attached_pumpkin_stem") return ["pumpkin_seeds"];
  if (n === "sweet_berry_bush") return ["sweet_berries"];
  if (n.endsWith("_wall_torch")) return [n.replace("_wall_torch", "_torch")];
  if (n === "wall_torch") return ["torch"];
  if (n.endsWith("_wall_head")) return [n.replace("_wall_head", "_head")];
  if (n.endsWith("_wall_skull")) return [n.replace("_wall_skull", "_skull")];
  if (n.endsWith("_wall_banner")) return [n.replace("_wall_banner", "_banner")];
  if (n.endsWith("_wall_fan")) return [n.replace("_wall_fan", "_fan")];
  if (n.endsWith("_wall_sign") || n.endsWith("_hanging_sign") || n.endsWith("_sign")) {
    const base = n
      .replace(/_wall_hanging_sign$/, "_hanging_sign")
      .replace(/_wall_sign$/, "_sign");
    return [base, n];
  }
  return [n];
}

/**
 * Place the named block at absolute (x,y,z).
 * opts.skipPath: while-walking placement — no pathfinding, "outofreach" when far.
 */
export async function placeBlockAt(
  instance: BotInstance,
  x: number,
  y: number,
  z: number,
  blockName: string,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  opts?: PlaceOptions
): Promise<PlaceResult> {
  const retries = Math.max(1, opts?.retries ?? 1);
  let last: PlaceResult = "failed";
  for (let attempt = 0; attempt < retries; attempt++) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    last = await placeBlockAtOnce(instance, x, y, z, blockName, token, scaffolds, opts);
    if (last === "placed" || last === "skipped" || last === "outofreach" || last === "noitem") return last;
    if (attempt + 1 < retries) await sleep(60 + attempt * 50);
  }
  return last;
}

async function placeBlockAtOnce(
  instance: BotInstance,
  x: number,
  y: number,
  z: number,
  blockName: string,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  opts?: PlaceOptions
): Promise<PlaceResult> {
  const bot = instance.bot;
  if (!bot || instance.status !== "online") throw new Error("Bot offline");
  const target = v3(Math.floor(x), Math.floor(y), Math.floor(z));
  const name = String(blockName).replace(/^minecraft:/, "");
  const tx = target.x + 0.5;
  const ty = target.y + 0.5;
  const tz = target.z + 0.5;
  const soft = Boolean(opts?.softSettle || opts?.skipPath);

  // --- 1) out of reach: walk FIRST, never force-place from far ---
  let d = placeDist(bot, tx, ty, tz);
  if (d > PLACE_REACH) {
    if (opts?.skipPath) return "outofreach";
    const stand = standFor(instance, target, scaffolds);
    if (stand !== "none") {
      await walkToward(instance, target, stand, PATH_RANGE, token, { clearGoal: true, timeoutMs: 12_000 });
      d = placeDist(bot, tx, ty, tz);
    }
    if (d > PLACE_REACH + 1.2 && (await towerNear(instance, target, token, scaffolds))) {
      d = placeDist(bot, tx, ty, tz);
    }
    if (d > PLACE_REACH + 1.2) return "outofreach";
  }

  await settleForPlacement(bot, soft);

  let existing = bot.blockAt(target);
  if (existing && (existing.name === name || namesMatch(existing.name, name))) {
    // standing here before, but turned: put it right once (nothing that may hold somebody's things)
    if (HOLDS_THINGS.test(name) || !shouldUndo(bot, target, name, opts?.props, scaffolds, null)) return "skipped";
    if (opts?.skipPath) return "outofreach";
    if (!(await undoTurned(bot, target, name, opts?.props, token, scaffolds, null))) return "skipped";
    existing = bot.blockAt(target);
  }

  // while walking the pathfinder steers the look, so a block that takes its direction from it waits
  if (opts?.softSettle && takesMore(name, opts.props)) return "outofreach";
  if (opts?.softSettle && lookFor(name, opts.props) && (lookRefusals.get(bot) ?? 0) < MAX_LOOK_REFUSALS) return "outofreach";

  // wrong block in the cell → break it, then place the right one
  if (existing && !isReplaceableBlock(existing.name) && !namesMatch(existing.name, name)) {
    if (opts?.skipPath && placeDist(bot, tx, ty, tz) > PLACE_REACH) {
      return "outofreach";
    }
    const wrongName = existing.name;
    const cleared = await clearBlockAt(instance, target, token, { skipPath: opts?.skipPath });
    if (!cleared) return opts?.skipPath ? "outofreach" : "failed";
    opts?.onFixedWrongBlock?.({ x: target.x, y: target.y, z: target.z }, wrongName);
    existing = bot.blockAt(target);
    if (existing && !isReplaceableBlock(existing.name) && !namesMatch(existing.name, name)) {
      return "failed";
    }
  }

  const itemNames = itemNameForBlock(name);
  const item = bot.inventory.items().find((i) => itemNames.includes(i.name));
  if (!item) return "noitem";

  d = placeDist(bot, tx, ty, tz);
  if (opts?.skipPath && d > PLACE_REACH) return "outofreach";

  // --- standing inside / on top of the target cell: step aside; tower-jump only for pillars ---
  const occ = occupancyRelation(bot, target);
  if (occ === "feet" || occ === "head") {
    if (opts?.skipPath) return "outofreach";
    const moved = await stepAside(instance, token, target);
    if (!moved) {
      if (occ === "feet") {
        const jumped = await jumpPlaceOnBelow(instance, target, item, name, scaffolds, token);
        if (jumped) return "placed";
      }
      return "failed";
    }
    d = placeDist(bot, tx, ty, tz);
  } else if (occ === "under") {
    if (opts?.skipPath) return "outofreach";
    const moved = await stepAside(instance, token, target);
    if (moved) {
      d = placeDist(bot, tx, ty, tz);
    } else {
      const jumped = await jumpPlaceOnBelow(instance, target, item, name, scaffolds, token);
      if (jumped) return "placed";
      return "failed";
    }
  }

  // liquids: bucket pour
  if (
    item.name.endsWith("_bucket") &&
    (name === "water" || name === "lava" || name === "powder_snow" || name.includes("water") || name.includes("lava"))
  ) {
    if (!opts?.skipPath && d > PLACE_REACH) {
      await pathNear(instance, tx, target.y, tz, PATH_RANGE, token, { timeoutMs: 10_000 });
    }
    try {
      let point = pourPoint(bot, target);
      if (!point) {
        if (opts?.skipPath) return "outofreach";
        // from the side the rim is in the way: look into it from close by
        await pathNear(instance, tx, target.y + 1, tz, 1.6, token, { clearGoal: true, timeoutMs: 8_000 });
        point = pourPoint(bot, target);
      }
      await bot.lookAt(point ?? target.offset(0.5, 0.25, 0.5), true);
      if (bot.heldItem?.name !== item.name) await equipSafe(bot, item as never, token);
      bot.activateItem(false);
      await sleep(40);
      try {
        bot.deactivateItem();
      } catch {
        /* */
      }
      const matched = await waitForBlockMatch(
        bot,
        target,
        (n) => n.includes(name.split("_")[0]!) || n === name || n.includes("water") || n.includes("lava"),
        450
      );
      if (matched) {
        scaffolds.protectStructure(target.x, target.y, target.z);
        return "placed";
      }
      return "failed";
    } catch {
      return "failed";
    }
  }

  // gravity blocks (sand/gravel/…): make sure something below holds them
  if (isGravityBlock(name)) {
    const below = bot.blockAt(v3(target.x, target.y - 1, target.z));
    if (!below || isReplaceableBlock(below.name) || isLiquid(below.name)) {
      if (opts?.skipPath) return "outofreach";
      await ensureSupport(instance, target, token, scaffolds);
      const below2 = bot.blockAt(v3(target.x, target.y - 1, target.z));
      if (!below2 || isReplaceableBlock(below2.name)) return "failed";
    }
  }

  // still out of reach (partial path) → approach once more
  d = placeDist(bot, tx, ty, tz);
  if (!opts?.skipPath && d > PLACE_REACH) {
    await pathNear(instance, tx, target.y, tz, PATH_RANGE, token, { timeoutMs: 10_000 });
    d = placeDist(bot, tx, ty, tz);
    if (d > PLACE_REACH + 0.8) return "outofreach";
    await settleForPlacement(bot);
  }

  // still overlapping → one more sidestep
  if (occupancyRelation(bot, target) === "feet" || occupancyRelation(bot, target) === "head") {
    if (opts?.skipPath) return "outofreach";
    await stepAside(instance, token, target);
  }

  const axis = typeof opts?.props?.axis === "string" ? (opts.props.axis as string) : null;
  const prefer = preferredOffsets(name, opts?.props);
  let ref = findReference(bot, target, axis, prefer);
  if (!ref) {
    if (opts?.skipPath) return "outofreach";
    await ensureSupport(instance, target, token, scaffolds);
    ref = findReference(bot, target, axis, prefer);
  }
  if (!ref) return "failed";
  if (prefer && needsNeighbor(name, opts?.props) && !isWanted(ref, prefer)) {
    // clicked here it would come out turned
    if (opts?.skipPath) return "outofreach";
    if (!attachOffset(name, opts?.props) && (await propUp(instance, target, prefer, token, scaffolds))) ref = findReference(bot, target, axis, prefer) ?? ref;
  }
  // needs a sneak-click, which would break the stride: placed when standing
  if (opts?.skipPath && CLICKABLE.test(ref.block.name)) return "outofreach";

  const eyeH = (bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62;
  const eyeY = bot.entity.position.y + eyeH;
  if (target.y - eyeY > 2.8) {
    if (opts?.skipPath) return "outofreach";
    await climbWithScaffold(instance, target.y - 1, token, scaffolds);
  }

  // the route finder is just clicking with a bridge block of its own
  if (!(await handFree(bot, "route", opts?.skipPath ? 0 : 1_000)) && opts?.skipPath) return "outofreach";
  const hand = handOf(bot);
  hand.build++;
  try {
    return await placeFromHand(instance, bot, target, name, item, ref, axis, prefer, token, scaffolds, opts);
  } finally {
    hand.build--;
  }
}

const FINISH_TOOLS = {
  equip: (bot: Bot, item: Parameters<typeof equipSafe>[1], token: TaskToken) => equipSafe(bot, item, token),
  bounded: <T>(p: Promise<T>, token: TaskToken, what: string) => boundedOp(p, token, PLACE_TIMEOUT_MS, what)
};
const HOLDS_THINGS = /(chest|barrel|shulker_box|furnace|smoker|hopper|dispenser|dropper|crafter|brewing_stand|chiseled_bookshelf|lectern|jukebox|decorated_pot|shelf|_sign|_banner|_head|_skull)$/;

/**
 * What only comes at the end: open doors and trapdoors, levers, and anything a missing item or a
 * passer-by left undone. Returns how many blocks stay unfinished.
 */
export async function finishAll(
  instance: BotInstance,
  jobs: ReadonlyArray<{ wx: number; wy: number; wz: number; name: string; props?: BlockProps }>,
  token: TaskToken,
  skip: RegExp | null = null
): Promise<number> {
  let left = 0;
  let stuck = 0;
  for (const job of jobs) {
    const bot = instance.bot;
    if (token.cancelled || !bot?.entity) return left;
    if (skip?.test(job.name)) continue;
    const pos = v3(job.wx, job.wy, job.wz);
    const now = bot.blockAt(pos);
    if (!now || !nextStep(job.name, job.props, { name: now.name, props: (now.getProperties?.() ?? {}) as BlockProps })) continue;
    if (stuck >= 5) {
      left++;
      continue;
    }
    try {
      if (placeDist(bot, job.wx + 0.5, job.wy + 0.5, job.wz + 0.5) > 4) {
        await pathNear(instance, job.wx + 0.5, job.wy, job.wz + 0.5, 2.5, token, { clearGoal: true, timeoutMs: 8_000, movement: { allowPlace: false, canDig: false } });
      }
      const near = placeDist(bot, job.wx + 0.5, job.wy + 0.5, job.wz + 0.5) <= PLACE_REACH;
      if (near && (await finishBlock(instance, pos, job.name, job.props, token, FINISH_TOOLS, true))) {
        stuck = 0;
        continue;
      }
    } catch (e) {
      if (token.cancelled) throw e;
    }
    left++;
    stuck++;
  }
  return left;
}

async function placeFromHand(
  instance: BotInstance,
  bot: Bot,
  target: Vec3,
  name: string,
  item: ReturnType<Bot["inventory"]["items"]>[number],
  ref: NonNullable<ReturnType<typeof findReference>>,
  axis: string | null,
  prefer: ReturnType<typeof preferredOffsets>,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  opts?: PlaceOptions
): Promise<PlaceResult> {
  try {
    if (bot.heldItem?.name !== item.name) await equipSafe(bot, item as never, token);
  } catch (e) {
    if (token.cancelled) throw e instanceof Error ? e : new Error(token.reason ?? "cancelled");
    return "failed";
  }

  ref = findReference(bot, target, axis, prefer) ?? ref;
  // a sneaking player places against a chest or a door instead of opening it
  const sneak = CLICKABLE.test(ref.block.name);
  try {
    if (sneak) {
      bot.setControlState("sneak", true);
      await sleep(60);
    }
    const placed = async (lookTaken = false): Promise<PlaceResult> => {
      scaffolds.protectStructure(target.x, target.y, target.z);
      if (opts?.softSettle) return "placed";
      if (await undoTurned(bot, target, name, opts?.props, token, scaffolds, { lookTaken })) return "failed";
      if (takesMore(name, opts?.props)) {
        if (sneak) bot.setControlState("sneak", false);
        await finishBlock(instance, target, name, opts?.props, token, FINISH_TOOLS);
      }
      return "placed";
    };
    const okName = (n: string) => n === name || n === item.name || namesMatch(n, name) || namesMatch(n, item.name);
    // blocks that take their direction from the player: look that way while clicking
    let refused = false;
    if (await placeFacing(bot, ref.block, ref.face, name, opts?.props, token)) {
      if (await waitForBlockMatch(bot, target, okName, 500)) {
        lookRefusals.delete(bot);
        return await placed(true);
      }
      // refused (an anti-cheat may want the bot to look at the block): place it the plain way
      refused = true;
    }
    await bot.lookAt(ref.block.position.offset(0.5, 0.5, 0.5), false);
    await boundedOp(genericPlace(bot, ref.block, ref.face, name, opts?.props), token, PLACE_TIMEOUT_MS, "placeBlock");
    const matched = await waitForBlockMatch(bot, target, okName, 500);
    if (matched) {
      if (refused) lookRefusals.set(bot, (lookRefusals.get(bot) ?? 0) + 1);
      return await placed();
    }
    return "failed";
  } catch (e) {
    if (token.cancelled) throw e instanceof Error ? e : new Error(token.reason ?? "cancelled");
    return "failed";
  } finally {
    if (sneak) bot.setControlState("sneak", false);
  }
}

/** Placements in a row this server took only when the bot looked at the block; reset by a reconnect. */
const lookRefusals = new WeakMap<Bot, number>();
const MAX_LOOK_REFUSALS = 2;

/** The clicked neighbour is one of the wanted ones. */
const isWanted = (ref: { face: Vec3 }, prefer: Offset[]) => prefer.some(([x, y, z]) => x === 0 - ref.face.x && y === 0 - ref.face.y && z === 0 - ref.face.z);

/** A temporary block beside the target, so a lying log or an upside-down stair has something to be clicked on. */
async function propUp(instance: BotInstance, target: Vec3, prefer: Offset[], token: TaskToken, scaffolds: ScaffoldTracker): Promise<boolean> {
  const bot = instance.bot!;
  if (isCreativeMode(bot)) await creativeEnsureItem(bot, instance.config.movement.scaffoldBlocks[0] ?? "dirt", 1);
  for (const [x, y, z] of prefer) {
    const cell = v3(target.x + x, target.y + y, target.z + z);
    if (y > 0 || scaffolds.isPlanned(cell.x, cell.y, cell.z) || !isReplaceableBlock(bot.blockAt(cell)?.name ?? "stone")) continue;
    if (occupancyRelation(bot, cell) !== "none" && !(await stepAside(instance, token, cell))) continue;
    await ensureSupport(instance, v3(cell.x, cell.y + 1, cell.z), token, scaffolds);
    if (bot.blockAt(cell)?.boundingBox === "block") return true;
  }
  return false;
}

/** Cells whose block was taken out once because it stood the wrong way round. */
const turnedOnce = new WeakMap<ScaffoldTracker, Set<string>>();

/** Digging it gives the block back: deepslate falls apart into cobbled deepslate, a campfire into charcoal. */
function dropsItself(bot: Bot, block: Block): boolean {
  if (block.name.endsWith("_bed")) return true; // missing in the data
  const items = itemNameForBlock(block.name);
  return (block.drops as unknown as Array<number | { drop?: unknown }> | undefined ?? []).some((d) => {
    const id = typeof d === "number" ? d : d?.drop;
    return typeof id === "number" && items.includes(bot.registry.items[id]?.name ?? "");
  });
}

/** Full blocks and doors beside a door as they stand now. */
function besideDoor(bot: Bot, target: Vec3, name: string, props: BlockProps): BesideDoor | null {
  const sides = doorSides(name, props);
  if (!sides) return null;
  const at = ([x, , z]: Offset, y: number) => bot.blockAt(v3(target.x + x, target.y + y, target.z + z));
  const walls = (side: Offset) => [0, 1].filter((y) => isFullCube(bot, at(side, y)?.name ?? "air", at(side, y)?.getProperties() as BlockProps)).length;
  const door = (side: Offset) => Boolean(at(side, 0)?.name.endsWith("_door")) && at(side, 0)!.getProperties().half === "lower";
  return { walls: { left: walls(sides.left), right: walls(sides.right) }, doors: { left: door(sides.left), right: door(sides.right) } };
}

/**
 * Placed anew it can come out right. The clicked neighbour decides axis and half, the look a facing, the cells
 * beside it the hinge of a door. `last` = it was placed a moment ago: the same click would give the same again.
 */
function comesOutBetter(bot: Bot, target: Vec3, name: string, props: BlockProps, wrong: string[], last: { lookTaken: boolean } | null): boolean {
  const looks = last ? last.lookTaken : (lookRefusals.get(bot) ?? 0) < MAX_LOOK_REFUSALS;
  const prefer = preferredOffsets(name, props);
  const clicked = prefer?.find(([x, y, z]) => bot.blockAt(v3(target.x + x, target.y + y, target.z + z))?.boundingBox === "block");
  if (prefer && !clicked) return false;
  return wrong.every((k) => {
    if (k === "hinge") {
      const beside = besideDoor(bot, target, name, props);
      const forced = beside && hingeBeside(beside);
      return forced === null ? looks : forced === props.hinge;
    }
    if (k === "axis" || k === "half" || k === "type" || !lookFor(name, props, clicked)) return !last;
    return looks;
  });
}

/** The block came out turned, a second try can help, and digging it up costs nothing. Once per cell. */
function shouldUndo(bot: Bot, target: Vec3, name: string, props: BlockProps | undefined, scaffolds: ScaffoldTracker, last: { lookTaken: boolean } | null): boolean {
  const now = bot.blockAt(target);
  const wrong = props && now ? turnedProps(name, props, (now.getProperties?.() ?? {}) as BlockProps) : [];
  if (!now || !wrong.length || turnedOnce.get(scaffolds)?.has(cellKey(target))) return false;
  return (isCreativeMode(bot) || dropsItself(bot, now)) && comesOutBetter(bot, target, name, props!, wrong, last);
}

/** Takes a turned block out again; true when it is gone and should be placed anew. */
async function undoTurned(
  bot: Bot,
  target: Vec3,
  name: string,
  props: BlockProps | undefined,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  last: { lookTaken: boolean } | null
): Promise<boolean> {
  if (!shouldUndo(bot, target, name, props, scaffolds, last)) return false;
  const now = bot.blockAt(target)!;
  try {
    await equipBestToolForBlock(bot, now);
    if (!isCreativeMode(bot) && !now.canHarvest(bot.heldItem?.type ?? null)) return false;
    const seen = turnedOnce.get(scaffolds) ?? new Set<string>();
    turnedOnce.set(scaffolds, seen.add(cellKey(target)));
    await digCancelable(bot, now, token);
    return isReplaceableBlock(bot.blockAt(target)?.name ?? "stone");
  } catch (e) {
    if (token.cancelled) throw e;
    return false;
  }
}

/**
 * Place a block whose `facing` comes from where the player looks (stairs, chests, doors, …).
 * Looking at the block afterwards would turn it again, so the click goes out with the look kept.
 * Returns false when the block has no such facing and nothing was done.
 */
async function placeFacing(
  bot: Bot,
  refBlock: Block,
  face: Vec3,
  name: string,
  props: BlockProps | undefined,
  token: TaskToken
): Promise<boolean> {
  const look = lookFor(name, props, [-face.x, -face.y, -face.z]);
  const place = (
    bot as unknown as {
      _genericPlace?: (block: Block, face: Vec3, options: Record<string, unknown>) => Promise<unknown>;
    }
  )._genericPlace;
  if (!look || typeof place !== "function") return false;
  if ((lookRefusals.get(bot) ?? 0) >= MAX_LOOK_REFUSALS) return false;
  try {
    const eyeH = (bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62;
    const eye = bot.entity.position.offset(0, eyeH, 0);
    const point = refBlock.position.offset(0.5 + face.x * 0.5, 0.5 + face.y * 0.5, 0.5 + face.z * 0.5);
    const d = point.minus(eye);
    const natural = Math.atan2(-d.x, -d.z);
    const naturalPitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    const off = Math.abs(Math.atan2(Math.sin(natural - look.yaw), Math.cos(natural - look.yaw)));
    // already looking roughly that way at the block: keep the honest look
    const honest = look.pitch === null || (look.pitch === 0 ? Math.abs(naturalPitch) < 0.6 : naturalPitch * Math.sign(look.pitch) > 0.95);
    await bot.look(off < look.tolerance ? natural : look.yaw, honest ? naturalPitch : look.pitch!, true);
    const cursor = face.y !== 0 ? hingeCursor(name, props) : null;
    await sleep(110); // the look goes out with the next movement tick
    await boundedOp(
      place(refBlock, face, { half: wantedHalf(name, props) ?? undefined, delta: cursor ? v3(cursor.x, 0.5 + face.y * 0.5, cursor.z) : undefined, forceLook: "ignore", swingArm: "right" }),
      token,
      PLACE_TIMEOUT_MS,
      "placeBlock"
    );
    return true;
  } catch (e) {
    if (token.cancelled) throw e;
    return false;
  }
}

/**
 * placeBlock with cursor options when available (slab half, stairs top half).
 * Falls back to the plain API.
 */
async function genericPlace(
  bot: Bot,
  refBlock: Block,
  face: Vec3,
  name: string,
  props?: BlockProps
): Promise<void> {
  const wantTop = wantedHalf(name, props) === "top";
  const anyBot = bot as unknown as {
    _genericPlace?: (block: Block, face: Vec3, options?: { half?: "top" | "bottom" }) => Promise<void>;
  };
  if (wantTop && typeof anyBot._genericPlace === "function") {
    try {
      await anyBot._genericPlace(refBlock, face, { half: "top" });
      return;
    } catch {
      /* fall through to plain place */
    }
  }
  await bot.placeBlock(refBlock, face);
}

/** How does the bot's body overlap the target cell? */
function occupancyRelation(bot: Bot, target: Vec3): "none" | "under" | "feet" | "head" {
  if (!bot.entity) return "none";
  const p = bot.entity.position;
  const fx = Math.floor(p.x);
  const fy = Math.floor(p.y);
  const fz = Math.floor(p.z);
  if (target.x !== fx || target.z !== fz) return "none";
  if (target.y === fy - 1) return "under";
  if (target.y === fy) return "feet";
  if (target.y === fy + 1) return "head";
  return "none";
}

/** Step out of the target cell onto a solid neighbor. */
export async function stepAside(
  instance: BotInstance,
  token: TaskToken,
  awayFrom: Vec3
): Promise<boolean> {
  const bot = instance.bot;
  if (!bot?.entity) return false;

  try {
    bot.pathfinder?.setGoal(null);
  } catch {
    /* */
  }

  const p = bot.entity.position;
  const fx = Math.floor(p.x);
  const fy = Math.floor(p.y);
  const fz = Math.floor(p.z);

  const dirs: [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1]
  ];
  // try directions that increase distance to the target first
  dirs.sort((a, b) => {
    const da = Math.abs(fx + a[0] - awayFrom.x) + Math.abs(fz + a[1] - awayFrom.z);
    const db = Math.abs(fx + b[0] - awayFrom.x) + Math.abs(fz + b[1] - awayFrom.z);
    return db - da;
  });

  // same height first, then one step down
  for (const [dx, dz, down] of [0, 1].flatMap((d) => dirs.map(([x, z]) => [x, z, d] as const))) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    const nx = fx + dx;
    const nz = fz + dz;
    if (down) {
      const step = bot.blockAt(v3(nx, fy - 1, nz));
      const floor = bot.blockAt(v3(nx, fy - 2, nz));
      if (!step || !isReplaceableBlock(step.name) || isLiquid(step.name) || !floor || floor.boundingBox !== "block") continue;
    }
    const ground = bot.blockAt(v3(nx, fy - 1 - down, nz));
    const atFeet = bot.blockAt(v3(nx, fy, nz));
    const atHead = bot.blockAt(v3(nx, fy + 1, nz));
    if (!ground || isReplaceableBlock(ground.name)) continue;
    if (atFeet && !isReplaceableBlock(atFeet.name)) continue;
    if (atHead && !isReplaceableBlock(atHead.name)) continue;

    try {
      await pathNear(instance, nx + 0.5, fy - down, nz + 0.5, 0.35, token, { timeoutMs: 2500, clearGoal: true });
    } catch {
      /* */
    }

    const p2 = bot.entity.position;
    if (Math.floor(p2.x) === nx && Math.floor(p2.z) === nz) return true;

    // control-state nudge
    try {
      await bot.lookAt(v3(nx + 0.5, fy + 0.5, nz + 0.5), false);
      bot.setControlState("forward", true);
      await sleep(280);
      bot.setControlState("forward", false);
      await sleep(40);
    } catch {
      try {
        bot.setControlState("forward", false);
      } catch {
        /* */
      }
    }

    const p3 = bot.entity.position;
    if (Math.floor(p3.x) !== fx || Math.floor(p3.z) !== fz) {
      if (Math.floor(p3.x) !== awayFrom.x || Math.floor(p3.z) !== awayFrom.z || Math.floor(p3.y) !== awayFrom.y) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Under-feet / pillar: jump and place on the top face of the block below.
 * target = cell under feet OR at feet level (tower one up).
 */
async function jumpPlaceOnBelow(
  instance: BotInstance,
  target: Vec3,
  item: { name: string },
  wantName: string,
  scaffolds: ScaffoldTracker,
  token: TaskToken | null = null
): Promise<boolean> {
  const bot = instance.bot;
  if (!bot?.entity) return false;

  const p = bot.entity.position;
  const fx = Math.floor(p.x);
  const fy = Math.floor(p.y);
  const fz = Math.floor(p.z);

  if (target.x !== fx || target.z !== fz) return false;

  let support = bot.blockAt(v3(target.x, target.y - 1, target.z));

  if (target.y === fy - 1) {
    support = bot.blockAt(v3(target.x, target.y - 1, target.z));
    if (!support || isReplaceableBlock(support.name)) {
      return false; // hole below — needs a side reference, jump-place won't work
    }
  } else if (target.y === fy) {
    support = bot.blockAt(v3(fx, fy - 1, fz));
    if (!support || isReplaceableBlock(support.name)) return false;
  } else {
    return false;
  }

  const existing = bot.blockAt(target);
  if (existing && !isReplaceableBlock(existing.name) && !namesMatch(existing.name, wantName)) {
    return false;
  }
  if (existing && namesMatch(existing.name, wantName)) {
    scaffolds.protectStructure(target.x, target.y, target.z);
    return true;
  }

  try {
    try {
      bot.pathfinder?.setGoal(null);
    } catch {
      /* */
    }
    if (bot.heldItem?.name !== item.name) {
      const inv = bot.inventory.items().find((i) => i.name === item.name);
      if (!inv) return false;
      await equipSafe(bot, inv, token);
    }

    // one controlled jump-place (no spam)
    await bot.look(bot.entity.yaw, 1.35, false);
    bot.setControlState("jump", true);
    await sleep(90);
    try {
      await placeSafe(bot, support, v3(0, 1, 0), token);
      scaffolds.record(target.x, target.y, target.z, item.name);
    } catch {
      const ref = findReference(bot, target, null);
      if (ref) {
        try {
          await bot.lookAt(ref.block.position.offset(0.5, 0.5, 0.5), false);
          await placeSafe(bot, ref.block, ref.face, token);
        } catch {
          /* */
        }
      }
    } finally {
      try {
        bot.setControlState("jump", false);
      } catch {
        /* */
      }
    }

    const matched = await waitForBlockMatch(
      bot,
      target,
      (n) => namesMatch(n, wantName) || n === item.name || namesMatch(n, item.name),
      450
    );
    if (matched) {
      scaffolds.protectStructure(target.x, target.y, target.z);
      return true;
    }
    return false;
  } catch {
    try {
      bot.setControlState("jump", false);
    } catch {
      /* */
    }
    return false;
  }
}

/**
 * Break the wrong block at target (with the right tool).
 * Player-placed / stale / mis-pathed blocks.
 */
export async function clearBlockAt(
  instance: BotInstance,
  target: Vec3,
  token: TaskToken,
  opts?: { skipPath?: boolean }
): Promise<boolean> {
  const bot = instance.bot;
  if (!bot) return false;
  const b = bot.blockAt(target);
  if (!b || isReplaceableBlock(b.name)) return true;
  if (isUnbreakable(b.name)) return false;

  const feet = bot.entity.position;
  const onFeet =
    Math.floor(feet.x) === target.x && Math.floor(feet.y) === target.y && Math.floor(feet.z) === target.z;
  if (onFeet) {
    try {
      bot.setControlState("back", true);
      await sleep(160);
      bot.setControlState("back", false);
      await sleep(40);
    } catch {
      /* */
    }
    const feet2 = bot.entity.position;
    if (Math.floor(feet2.x) === target.x && Math.floor(feet2.y) === target.y && Math.floor(feet2.z) === target.z) {
      return false;
    }
  }

  const tx = target.x + 0.5;
  const ty = target.y + 0.5;
  const tz = target.z + 0.5;
  if (placeDist(bot, tx, ty, tz) > PLACE_REACH) {
    if (opts?.skipPath) return false;
    await pathNear(instance, tx, target.y, tz, PATH_RANGE, token);
  }
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");

  const live = bot.blockAt(target);
  if (!live || isReplaceableBlock(live.name)) return true;
  if (!bot.canDigBlock(live)) return false;

  try {
    await equipBestToolForBlock(bot, live);
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    await bot.lookAt(target.offset(0.5, 0.5, 0.5), false);
    await digCancelable(bot, live, token);
    await sleep(30);
    const after = bot.blockAt(target);
    return !after || isReplaceableBlock(after.name);
  } catch (e) {
    if (token.cancelled) throw e instanceof Error ? e : new Error(token.reason ?? "cancelled");
    return false;
  }
}

/** Blocks that open or switch when clicked instead of taking the new block. */
const CLICKABLE =
  /(chest|barrel|shulker_box|crafting_table|furnace|smoker|_door|_trapdoor|_fence_gate|_button|lever|_bed|_table|loom|stonecutter|grindstone|anvil|hopper|dispenser|dropper|crafter|beacon|lectern|bell|repeater|comparator|note_block|jukebox|composter|_sign|cake|flower_pot|enchanting_table|brewing_stand|respawn_anchor)$/;

/**
 * Find a solid neighbor to click against. When `axis` is given (logs/pillars),
 * prefer faces along that axis so the placed block gets the right orientation;
 * `prefer` lists the neighbours the schematic state asks for (see attach.ts).
 */
function findReference(
  bot: Bot,
  target: Vec3,
  axis: string | null,
  prefer: Offset[] | null = null
): { block: Block; face: Vec3 } | null {
  let faces = FACES;
  if (axis === "x") {
    faces = [[1, 0, 0], [-1, 0, 0], ...FACES.filter(([fx]) => fx === 0)] as [number, number, number][];
  } else if (axis === "z") {
    faces = [[0, 0, 1], [0, 0, -1], ...FACES.filter(([, , fz]) => fz === 0)] as [number, number, number][];
  } else if (axis === "y") {
    faces = [[0, -1, 0], [0, 1, 0], ...FACES.filter(([, fy]) => fy === 0)] as [number, number, number][];
  }
  if (prefer) {
    const listed = (f: Offset) => prefer.some((p) => p[0] === f[0] && p[1] === f[1] && p[2] === f[2]);
    faces = [...prefer, ...faces.filter((f) => !listed(f))];
  }
  let clickable: { block: Block; face: Vec3 } | null = null;
  let wantedClickable: { block: Block; face: Vec3 } | null = null;
  for (const [fx, fy, fz] of faces) {
    const rp = v3(target.x + fx, target.y + fy, target.z + fz);
    const b = bot.blockAt(rp);
    if (!b || b.name === "air" || b.name === "cave_air" || b.name === "void_air" || b.name === "water" || b.name === "lava") {
      continue;
    }
    if (b.boundingBox === "empty") continue;
    const face = v3(-fx, -fy, -fz);
    const wanted = prefer?.some((p) => p[0] === fx && p[1] === fy && p[2] === fz) ?? false;
    if (CLICKABLE.test(b.name)) {
      if (wanted) wantedClickable ??= { block: b, face };
      else clickable ??= { block: b, face };
      continue;
    }
    // a neighbour that gives the wanted result beats one that does not, even if it has to be sneak-clicked
    if (!wanted && wantedClickable) return wantedClickable;
    return { block: b, face };
  }
  return wantedClickable ?? clickable;
}

async function ensureSupport(
  instance: BotInstance,
  target: Vec3,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  depth = 0
) {
  const bot = instance.bot!;
  if (depth > 3) return;
  const under = v3(target.x, target.y - 1, target.z);
  const ub = bot.blockAt(under);
  if (ub && ub.name !== "air" && ub.name !== "cave_air") return;

  if (isCreativeMode(bot)) await creativeEnsureItem(bot, instance.config.movement.scaffoldBlocks[0] ?? "dirt", 1);
  const scaffoldName = pickScaffoldItem(bot, instance.config.movement.scaffoldBlocks);
  if (!scaffoldName) return;

  if (dist3(bot, under.x + 0.5, under.y, under.z + 0.5) > PLACE_REACH) {
    await pathNear(instance, under.x + 0.5, under.y, under.z + 0.5, PATH_RANGE, token);
  }
  const item = bot.inventory.items().find((i) => i.name === scaffoldName);
  if (!item) return;

  let ref = findReference(bot, under, null);
  if (!ref && under.y > -64) {
    await ensureSupport(instance, under, token, scaffolds, depth + 1);
    ref = findReference(bot, under, null);
  }
  if (!ref) return;
  try {
    if (bot.heldItem?.name !== item.name) await equipSafe(bot, item, token);
    await placeSafe(bot, ref.block, ref.face, token);
    scaffolds.record(under.x, under.y, under.z, scaffoldName);
    await sleep(40);
  } catch (e) {
    if (token.cancelled) throw e instanceof Error ? e : new Error(token.reason ?? "cancelled");
  }
}

/**
 * Where to stand for a block above the bot's head: walking just "near" it ends below it, a little
 * out of reach. "none" means no walk helps and it needs a tower; lower blocks are always "unknown".
 */
export function standFor(instance: BotInstance, target: Cell, scaffolds: ScaffoldTracker): Cell | "none" | "unknown" {
  const bot = instance.bot;
  if (!bot?.entity || !bot.entity.onGround) return "unknown";
  const from = bot.entity.position.offset(0, 0.2, 0).floored();
  if (target.y - from.y < 3) return "unknown";
  const missed = missedStands.get(instance)?.get(cellKey(target));
  return findStand(towerWorld(instance, scaffolds), target, from, missed && missed.until > Date.now() ? missed.cells : undefined);
}

/** Places to stand the bot did not get to, by target: next time it tries another one, or a tower. */
const missedStands = new WeakMap<BotInstance, Map<string, { cells: Set<string>; until: number }>>();
function noteStand(instance: BotInstance, target: Cell, stand: Cell) {
  const p = instance.bot?.entity?.position;
  if (!p || (Math.hypot(p.x - stand.x - 0.5, p.z - stand.z - 0.5) < 1.3 && Math.abs(p.y - stand.y) < 1.1)) return;
  let all = missedStands.get(instance);
  if (!all) missedStands.set(instance, (all = new Map()));
  if (all.size > 200) all.clear();
  const had = all.get(cellKey(target));
  const cells = had && had.until > Date.now() ? had.cells : new Set<string>();
  // its neighbours are in the same room
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) cells.add(cellKey({ x: stand.x + x, y: stand.y, z: stand.z + z }));
  all.set(cellKey(target), { cells, until: Date.now() + 60_000 });
}

/** Walk to the standing place found by standFor, or just near the block when there is none known. */
export async function walkToward(
  instance: BotInstance,
  target: Cell,
  stand: Cell | "unknown",
  range: number,
  token: TaskToken,
  opts: { clearGoal?: boolean; timeoutMs?: number; onTick?: () => void | Promise<void>; movement?: EnsureMovementOpts }
): Promise<void> {
  if (stand === "unknown") await pathNear(instance, target.x + 0.5, target.y, target.z + 0.5, range, token, opts);
  else {
    await pathNear(instance, stand.x + 0.5, stand.y, stand.z + 0.5, 0.6, token, opts);
    // what came into reach on the way is done already
    if (!token.cancelled && placeDist(instance.bot!, target.x + 0.5, target.y + 0.5, target.z + 0.5) > PLACE_REACH) noteStand(instance, target, stand);
  }
}

/** Get within reach of a temporary block: on foot, then with a tower, last by any way there is. */
export async function reachForCleanup(
  instance: BotInstance,
  target: Cell,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  attempt: number
): Promise<void> {
  const stand = standFor(instance, target, scaffolds);
  if (attempt < 3 && stand !== "none") {
    await walkToward(instance, target, stand, 2.6, token, { clearGoal: true, timeoutMs: 9_000, movement: { allowPlace: false } });
    return;
  }
  if (attempt < 3 && (await towerNear(instance, v3(target.x, target.y, target.z), token, scaffolds))) return;
  await pathNear(instance, target.x + 0.5, target.y, target.z + 0.5, 2.8, token, { clearGoal: true, timeoutMs: 9_000 });
}

/** The schematic wants this door, gate or trapdoor closed and it stands open. */
export function leftOpen(
  wanted: { name: string; props?: Record<string, string | number | boolean> },
  now: { name: string; open: unknown } | null
): boolean {
  if (!/_(door|fence_gate|trapdoor)$/.test(wanted.name) || wanted.name.startsWith("iron_")) return false;
  if (wanted.props?.half === "upper" && wanted.name.endsWith("_door")) return false;
  if (String(wanted.props?.open ?? "false") !== "false") return false;
  return Boolean(now) && namesMatch(now!.name, wanted.name) && String(now!.open) === "true";
}

/** The bot walks through the doors and gates it builds; close the ones it left open. */
export async function closeOpened(
  instance: BotInstance,
  jobs: ReadonlyArray<{ wx: number; wy: number; wz: number; name: string; props?: Record<string, string | number | boolean> }>,
  token: TaskToken
): Promise<void> {
  for (let pass = 0; pass < 2; pass++) {
    let open = 0;
    for (const job of jobs) {
      const bot = instance.bot;
      if (token.cancelled || !bot?.entity) return;
      const pos = v3(job.wx, job.wy, job.wz);
      const state = () => {
        const b = bot.blockAt(pos);
        return b ? { name: b.name, open: (b.getProperties() as { open?: unknown }).open } : null;
      };
      if (!/_(door|fence_gate|trapdoor)$/.test(job.name) || !leftOpen(job, state())) continue;
      open++;
      try {
        if (placeDist(bot, job.wx + 0.5, job.wy + 0.5, job.wz + 0.5) > 4) {
          await pathNear(instance, job.wx + 0.5, job.wy, job.wz + 0.5, 2.5, token, {
            clearGoal: true,
            timeoutMs: 8_000,
            // temporary blocks are already cleaned up: leave no new ones
            movement: { allowPlace: false, canDig: false }
          });
        }
        if (occupancyRelation(bot, pos) !== "none") await stepAside(instance, token, pos);
        const block = bot.blockAt(pos);
        if (!block || !leftOpen(job, state())) continue;
        await boundedOp(bot.activateBlock(block), token, PLACE_TIMEOUT_MS, "close door");
        await sleep(200);
      } catch (e) {
        if (token.cancelled) throw e;
      }
    }
    if (!open) return;
  }
}

/** The last step into a cell next to the bot; the walk ends just short of it. */
async function stepInto(bot: Bot, x: number, y: number, z: number, token: TaskToken): Promise<void> {
  const until = Date.now() + 1_000;
  try {
    bot.setControlState("sprint", false);
    while (!token.cancelled && Date.now() < until) {
      const p = bot.entity.position;
      const flat = Math.hypot(x - p.x, z - p.z);
      if (flat < 0.2 || flat > 1.7 || Math.abs(p.y - y) > 0.6) break;
      await bot.lookAt(v3(x, p.y + 1.62, z), true);
      bot.setControlState("forward", true);
      await sleep(30);
    }
  } finally {
    bot.setControlState("forward", false);
  }
  await sleep(120);
}

async function towerNear(
  instance: BotInstance,
  target: Vec3,
  token: TaskToken,
  scaffolds: ScaffoldTracker
): Promise<boolean> {
  return towerToward(
    instance,
    target,
    token,
    scaffolds,
    async (x, y, z) => {
      await pathNear(instance, x, y, z, 0.35, token, { clearGoal: true, timeoutMs: 10_000 });
      await stepInto(instance.bot!, x, y, z, token);
    },
    (footY) => climbWithScaffold(instance, footY, token, scaffolds)
  );
}

/**
 * A tower cannot start on a slab, so the slab makes room for the first temporary block and is put back
 * after the cleanup. Only when digging is allowed and the bot gets the slab back.
 */
async function takeOutSlab(instance: BotInstance, x: number, y: number, z: number, token: TaskToken, scaffolds: ScaffoldTracker): Promise<boolean> {
  const bot = instance.bot!;
  const pos = v3(x, y, z);
  const slab = bot.blockAt(pos);
  if (!slab || !slab.name.endsWith("_slab") || instance.config.movement.canDig === false || scaffolds.isPlanned(x, y, z)) return false;
  if (bot.blockAt(v3(x, y - 1, z))?.boundingBox !== "block") return false;
  await equipBestToolForBlock(bot, slab);
  if (!isCreativeMode(bot) && !slab.canHarvest(bot.heldItem?.type ?? null)) return false;
  const props = slab.getProperties() as BlockProps;
  await digCancelable(bot, slab, token);
  if (bot.blockAt(pos)?.name === slab.name) return false;
  scaffolds.putBack.push({ x, y, z, name: slab.name, props });
  for (let i = 0; i < 40 && !bot.entity.onGround; i++) await sleep(25);
  await sleep(300); // the drop lands in the inventory
  return true;
}

/** The slabs a tower stood on go back in. Returns how many are missing. */
export async function putSlabsBack(instance: BotInstance, token: TaskToken, scaffolds: ScaffoldTracker): Promise<number> {
  let missing = 0;
  for (const s of scaffolds.putBack.splice(0)) {
    if (token.cancelled) return missing;
    try {
      if (instance.bot && isCreativeMode(instance.bot)) await creativeEnsureItem(instance.bot, s.name, 1);
      const res = await placeBlockAt(instance, s.x, s.y, s.z, s.name, token, scaffolds, { props: s.props, retries: 3 });
      if (res !== "placed" && res !== "skipped") missing++;
    } catch (e) {
      if (token.cancelled) throw e;
      missing++;
    }
  }
  return missing;
}

/** Who is using the hand between taking a block and clicking with it. */
const hands = new WeakMap<Bot, { build: number; route: number }>();
function handOf(bot: Bot) {
  let h = hands.get(bot);
  if (!h) hands.set(bot, (h = { build: 0, route: 0 }));
  return h;
}
async function handFree(bot: Bot, by: "build" | "route", ms: number): Promise<boolean> {
  const h = handOf(bot);
  for (const until = Date.now() + ms; h[by] > 0; await sleep(15)) if (Date.now() > until) return false;
  return true;
}

/**
 * The route finder bridges while the build places what comes into reach, both with the same hand: it turns
 * to its block, the build takes a plank, and the plank hangs in the air on the way. So they take turns, and
 * the route finder never clicks with anything but its own blocks. Returns how to undo it.
 */
export function guardRoutePlacing(bot: Bot, allowed: (name: string) => boolean): () => void {
  const place = bot.placeBlock;
  const guarded = async function (...args: Parameters<Bot["placeBlock"]>) {
    if (!(new Error().stack ?? "").includes("mineflayer-pathfinder")) return place.apply(bot, args);
    await handFree(bot, "build", 1_000);
    const held = bot.heldItem?.name;
    if (!held || !allowed(held)) throw new Error(`${held ?? "nothing"} is not for bridging`);
    const h = handOf(bot);
    h.route++;
    try {
      return await place.apply(bot, args);
    } finally {
      h.route--;
    }
  } as Bot["placeBlock"];
  bot.placeBlock = guarded;
  return () => {
    if (bot.placeBlock === guarded) bot.placeBlock = place;
  };
}

/** Tower up on scaffold blocks until feet reach targetFootY (temporary blocks tracked). */
export async function climbWithScaffold(
  instance: BotInstance,
  targetFootY: number,
  token: TaskToken,
  scaffolds: ScaffoldTracker
) {
  const bot = instance.bot!;
  const preferred = instance.config.movement.scaffoldBlocks;
  let guard = 0;
  while (!token.cancelled && bot.entity.position.y < targetFootY - 0.5 && guard < 24) {
    guard++;
    const scaffoldName = pickScaffoldItem(bot, preferred);
    if (!scaffoldName) break;
    const item = bot.inventory.items().find((i) => i.name === scaffoldName);
    if (!item) break;

    const fx = Math.floor(bot.entity.position.x);
    const fz = Math.floor(bot.entity.position.z);
    // on a path the feet are a little below the top of its cell; the block goes on top of it
    const fy = Math.floor(bot.entity.position.y + 0.2);
    try {
      // from the top of a slab no jump clears a whole block
      if (bot.entity.position.y - fy > 0.2 && bot.blockAt(v3(fx, fy, fz))?.boundingBox === "block") {
        if (!(await takeOutSlab(instance, fx, fy, fz, token, scaffolds))) break;
        continue;
      }
      if (bot.heldItem?.name !== item.name) await equipSafe(bot, item, token);
      const below = bot.blockAt(v3(fx, fy - 1, fz));
      // standing on a path or slab the feet are inside a block that was here before
      const before = bot.blockAt(v3(fx, fy, fz))?.stateId;
      if (below && below.name !== "air") {
        await bot.look(bot.entity.yaw, -1.5, true);
        bot.setControlState("jump", true);
        // the block goes in once the feet are clear of its cell
        for (let i = 0; i < 25 && bot.entity.position.y < fy + 1.02; i++) await sleep(20);
        try {
          // a block placed on the way here may have changed the hand meanwhile
          if (bot.heldItem?.name !== item.name) await equipSafe(bot, item, token);
          await placeSafe(bot, below, v3(0, 1, 0), token);
        } catch {
          /* it may be there all the same */
        }
        // whatever went in is temporary, unless the build wants exactly that here
        const now = bot.blockAt(v3(fx, fy, fz));
        if (now?.boundingBox === "block" && now.stateId !== before && (now.name === scaffoldName || scaffolds.plannedName(fx, fy, fz) !== now.name)) scaffolds.record(fx, fy, fz, now.name);
        bot.setControlState("jump", false);
        await sleep(140);
      } else {
        break;
      }
    } catch {
      bot.setControlState("jump", false);
      break;
    }
  }
}
