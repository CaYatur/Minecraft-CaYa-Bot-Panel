import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";
import { goals } from "mineflayer-pathfinder";
import type { BotInstance } from "../../core/BotInstance";
import { handFree, handUser, takeHand, withHand } from "./hands";
import { nameOf, planOf, rawOf, setPlan } from "./oldNames";
import { isTokenAborted, type TaskToken } from "../../core/TaskQueue";
import { ensureMovement, resetSearchBudget, SEARCH_BUDGETS, setSearchBudget, type EnsureMovementOpts } from "../movement";
import { holdAgainstCurrent } from "../movement/current";
import { isClickingDoor } from "../movement/doors";
import { isAirborne, isParkourLocked } from "../movement/parkour";
import { cutPathAtDrop } from "../movement/trail";
import {
  dist3,
  holds,
  isFullCube,
  isGravityBlock,
  isLiquid,
  isReplaceableBlock,
  isUnbreakable,
  namesMatch,
  sleep,
  isDeepSnow,
  waitForBlockMatch
} from "./maneuver";
import { bestClick, blindClick, CLICKABLE, clickBy, eyesAt, shapesOf, waysOn, waysTo, type Click, type ClickRules, type Way } from "./aim";
import { attachOffset, clickOffsets, doorSides, hingeBeside, lookFor, needsNeighbor, preferredOffsets, turnedProps, wantedHalf, type BesideDoor, type BlockProps, type Look, type Offset } from "./attach";
import { clickAndHear, clickPause, landed, nextTick, noteStop, noteTakenBack, pour, standStill, turnTo, type Answer } from "./click";
import { creativeEnsureItem, isCreativeMode } from "./creative";
import { ALL_SIDES, finishBlock, looksInto, materialsLeft, materialsOf, nextStep, pourPoint, read, takesMore, type FinishTools } from "./finish";
import { allowedBag, equipBestToolForBlock, pickScaffoldItem } from "./tools";
import type { ScaffoldRecord, ScaffoldTracker } from "./scaffold";
import { cellKey, findStand, isBoxedIn, isShutIn, SHAKY, bears, shutInBy, standsAround, stepsOnto, topOf, towerToward, towerWorld, fallBelow, type Cell, type Sees, type TowerWorld } from "./tower";
import { climbOut, isLadderTop } from "./rungs";
import { v3 } from "./vec3util";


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
  /** called again and again while the bot walks to the block: places what comes into reach on the way */
  onWalk?: () => Promise<void>;
}


/** Force-release pathfinder + movement keys (used on cancel / pathNear finally). */
export function forceStopPath(bot: Bot) {
  noteStop(bot);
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


/** A drop this deep hurts for certain. */
const DEEP = 4;

/** How far down the next floor is below a cell; water counts as one. */
function dropBelow(bot: Bot, x: number, y: number, z: number): number {
  for (let deep = 1; deep <= 24; deep++) {
    const b = bot.blockAt(v3(x, y - deep, z));
    if (!b || bears(b) || b.name === "water") return deep;
  }
  return 25;
}

/**
 * Is it this block alone that keeps the bot from a deep fall? It may stand on it with no more than the edge
 * of its feet, its middle over the air beside it: such a block was cleared away as if nobody stood there.
 */
export function carriesAlone(bot: Bot, block: Cell): boolean {
  const p = bot.entity?.position;
  if (!p || !bot.entity.onGround || isCreativeMode(bot)) return false;
  const y = Math.floor(p.y - 0.01);
  if (block.y !== y) return false;
  const under: Array<[number, number]> = [];
  for (let x = Math.floor(p.x - 0.299); x <= Math.floor(p.x + 0.299); x++) for (let z = Math.floor(p.z - 0.299); z <= Math.floor(p.z + 0.299); z++) under.push([x, z]);
  if (!under.some(([x, z]) => x === block.x && z === block.z)) return false;
  // a wall, a lantern or an open trapdoor in the cell is no help when the feet are beside it
  const holds = (x: number, level: number, z: number) => {
    const b = bot.blockAt(v3(x, level, z)) as (Block & { shapes?: number[][] }) | null;
    if (!b) return level < y; // not known: as before
    if (level < y && b.name === "water") return true;
    return bears(b) && (b.shapes?.length ? b.shapes : [[0, 0, 0, 1, 1, 1]]).some((s) => x + s[0]! < p.x + 0.3 && x + s[3]! > p.x - 0.3 && z + s[2]! < p.z + 0.3 && z + s[5]! > p.z - 0.3);
  };
  if (under.some(([x, z]) => (x !== block.x || z !== block.z) && holds(x, y, z))) return false;
  for (let deep = 1; deep <= DEEP; deep++) if (under.some(([x, z]) => holds(x, y - deep, z))) return false;
  return true;
}

/**
 * Dig that honors cancel: polls token and calls stopDigging so Stop/Reset
 * cannot hang forever inside `await bot.dig()` (Paper 1.21.x hang report).
 */
export async function digCancelable(bot: Bot, block: Block, token: TaskToken): Promise<void> {
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  if (block.position && carriesAlone(bot, block.position)) throw new Error("The bot stands on it, high up");
  let settled = false;
  let digErr: unknown = null;
  const letGo = holdAgainstCurrent(bot);
  const digP = bot
    .dig(block, true)
    .then(
      () => {
        settled = true;
      },
      (e) => {
        settled = true;
        digErr = e;
      }
    )
    .finally(letGo);
  while (!settled) {
    if (token.cancelled) {
      try {
        (bot as unknown as { stopDigging?(): void }).stopDigging?.();
      } catch {
        /* */
      }
      letGo();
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
export const guardStructure = (bot: Bot, scaffolds: ScaffoldTracker | null) => setPlan(bot, scaffolds);

/** A finished block of what the bot is building right now: never a source of material. */
export function partOfBuild(bot: Bot, block: { name?: string; position?: { x: number; y: number; z: number } | null } | null | undefined): boolean {
  const p = block?.position;
  const planned = p && planOf(bot)?.plannedName(p.x, p.y, p.z);
  return Boolean(planned) && planned === nameOf(bot, block as Block);
}

/** How deep a bot jumps down that has all the time in the world: weak it goes the way that costs nothing. */
export const gentleDrop = (health: number): number => 3 + Math.max(0, Math.min(4, Math.floor((health - 12) / 2)));

/** How long the wider search may take for a place that is only a guess. */
const GUESS_MS = 1_500;

/** What a hole in its own wall costs the bot on its way: some temporary blocks to step over it are better. */
const BREACH_COST = 8;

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
    /** nobody knows whether there is a way: without one nearby the next place is tried, not every way round */
    guess?: boolean;
  }
) {
  ensureMovement(rawOf(instance), { ...opts?.movement, gentle: true });
  const bot = instance.bot!;
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  const structure = planOf(bot);
  let digOut = false;
  let widenedAt = 0;
  // no jump down that a weak bot pays for, as long as there is any other way
  const steps = (bot.pathfinder as unknown as { movements?: { maxDropDown: number } }).movements;
  const deepest = steps?.maxDropDown ?? 0;
  const spares = Boolean(steps) && !isCreativeMode(bot) && gentleDrop(bot.health ?? 20) < deepest;
  if (spares) steps!.maxDropDown = gentleDrop(bot.health ?? 20);
  if (structure) {
    const movements = (bot.pathfinder as unknown as { movements?: { exclusionAreasBreak: Array<(b: Block) => number> } }).movements;
    movements?.exclusionAreasBreak.push((b) => (!partOfBuild(bot, b) ? 0 : digOut ? BREACH_COST : 100));
  }
  if (dist3(bot, x, y, z) <= range + 0.5) return;
  if (instance.config.movement.allowPlace !== false && opts?.movement?.allowPlace !== false) await bridgeBlockAtHand(instance, bot);

  // The route finder knows no way onto the top of a ladder: up to its last rung, the rest is climbOut's.
  const onLadder = range < 1 && isLadderTop(bot, { x, y, z });
  const goal = new goals.GoalNear(x, onLadder ? y - 1 : y, z, range);
  // on the way the bot goes on building: the very place it is going to may be taken by then
  const isTaken = () => range < 1 && [0, 1].some((h) => bot.blockAt(v3(Math.floor(x), Math.floor(y) + h, Math.floor(z)))?.boundingBox === "block");
  const wasTaken = isTaken();
  // small detour budget first, widen only when nothing fits (same as goto/follow)
  let budget = 0;
  setSearchBudget(bot, budget);
  bot.pathfinder.setGoal(goal);
  let t0 = Date.now();
  const timeout = opts?.timeoutMs ?? PATH_TIMEOUT_MS;
  let noPath = false;
  let lastBest = dist3(bot, x, y, z);
  let lastProgressAt = Date.now();
  let nearAt = 0;
  // The route finder calls it reached when its feet are in the cell, also on a carpet almost a block lower.
  let reached = false;
  const onReached = (which: unknown) => {
    if (which === goal) reached = true;
  };
  // the steps the walker still has to go: as long as they get fewer the bot is on its way, wherever that leads
  let way: unknown[] | null = null;
  let fewest = Infinity;
  const onPath = (r: { status?: string; path?: Array<{ y: number }> }) => {
    way = r?.status === "success" ? (r.path ?? null) : null;
    if (r?.status !== "success" && r?.path && bot.entity) {
      cutPathAtDrop(r.path, Math.min(bot.entity.position.y, y) - 1.5);
    }
    if (r?.status === "noPath" || r?.status === "timeout") {
      // in a hole with a block of its own over its head: no wider search finds a way out of there
      if (structure && !structure.keepWhole && !digOut && bot.entity && isBoxedIn(towerWorld(instance, structure), bot.entity.position.offset(0, 0.2, 0).floored())) {
        digOut = true;
        if (r.path) r.path.length = 0;
        setImmediate(() => {
          if (!token.cancelled && bot.pathfinder.goal === goal) bot.pathfinder.setGoal(goal);
        });
        return;
      }
      if (budget < SEARCH_BUDGETS.length - 1) {
        if (r.path) r.path.length = 0;
        budget++;
        widenedAt ||= Date.now();
        // On a ledge or in a room without a way out: with every wider search it looked in all directions for ways
        // that are not there, ran out of time and never got to break through.
        if (structure && !structure.keepWhole && !digOut && !opts?.guess && bot.entity && isShutIn(towerWorld(instance, structure), bot.entity.position.offset(0, 0.2, 0).floored())) {
          digOut = true;
          lastProgressAt = Date.now();
        }
        setSearchBudget(bot, budget);
        setImmediate(() => {
          if (!token.cancelled && bot.pathfinder.goal === goal) bot.pathfinder.setGoal(goal);
        });
        return;
      }
      // walled in by its own building: only then may it break through (repaired afterwards)
      if (structure && !structure.keepWhole && !digOut && bot.entity && isShutIn(towerWorld(instance, structure), bot.entity.position.floored())) {
        digOut = true;
        if (r.path) r.path.length = 0;
        setImmediate(() => {
          if (!token.cancelled && bot.pathfinder.goal === goal) bot.pathfinder.setGoal(goal);
        });
        return;
      }
      if (spares && steps!.maxDropDown < deepest) {
        steps!.maxDropDown = deepest;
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
  bot.on("goal_reached", onReached);
  const inTime = () => Date.now() - t0 < timeout || (Date.now() - lastProgressAt < 1_500 && Date.now() - t0 < timeout * 3);
  try {
    while (!token.cancelled && inTime()) {
      if (token.cancelled) break;
      if (noPath || (opts?.guess && widenedAt && !way && Date.now() - Math.max(widenedAt, lastProgressAt) > GUESS_MS)) break;
      if (handUser(bot) === "eat") {
        // nobody runs while eating, and some servers look at that
        const since = Date.now();
        await standStill(bot);
        await handFree(bot, "build");
        t0 += Date.now() - since;
        lastProgressAt = Date.now();
        if (!token.cancelled) bot.pathfinder.setGoal(goal);
      }
      const d = dist3(bot, x, y, z);
      if (d <= range + 0.55 || reached) {
        // in the middle of a jump the keys stay as they are: let go of, it comes down beside the roof
        if (!isAirborne(bot) || Date.now() - (nearAt ||= Date.now()) > 700) break;
      } else nearAt = 0;
      const left = way ? (way as unknown[]).length : Infinity;
      if (left < fewest) {
        fewest = left;
        lastProgressAt = Date.now();
      }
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
      if (!wasTaken && isTaken()) break;
      await sleep(40);
    }
  } finally {
    bot.removeListener("path_update", onPath);
    bot.removeListener("goal_reached", onReached);
    resetSearchBudget(bot);
    if (opts?.clearGoal !== false || token.cancelled) {
      // a jump over a gap is under way: let go of in the run-up or in the air it comes down in the gap
      for (let i = 0; i < 100 && isParkourLocked(bot) && !token.cancelled && instance.status === "online"; i++) await sleep(25);
      forceStopPath(bot);
    }
  }
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  if (range < 1 && opts?.clearGoal !== false) await climbOut(bot, { x, y, z }, token);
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
  const want: Want = { target, name, props: opts?.props };
  const tx = target.x + 0.5;
  const ty = target.y + 0.5;
  const tz = target.z + 0.5;
  const pours = POURED.test(name);

  // --- 1) out of reach: walk FIRST, never force-place from far ---
  let d = placeDist(bot, tx, ty, tz);
  if (d > PLACE_REACH) {
    if (opts?.skipPath) return "outofreach";
    if (pours || !isFree(bot, target)) {
      const stand = standFor(instance, target, scaffolds);
      if (stand !== "none") await walkToward(instance, target, stand, PATH_RANGE, token, { clearGoal: true, timeoutMs: 12_000, onTick: opts?.onWalk });
      if (placeDist(bot, tx, ty, tz) > PLACE_REACH + 1.2) await towerNear(instance, target, token, scaffolds);
      d = placeDist(bot, tx, ty, tz);
      if (d > PLACE_REACH + 1.2) return "outofreach";
    }
  } else if (opts?.skipPath && !canPlaceFromHere(instance, target, name, opts.props, Boolean(opts.softSettle))) {
    return "outofreach";
  }
  if (!opts?.softSettle) await standStill(bot);

  let existing = bot.blockAt(target);
  if (existing && holds(existing, name)) {
    // standing here before, but turned: put it right once (nothing that may hold somebody's things)
    if (HOLDS_THINGS.test(name) || !shouldUndo(bot, target, name, opts?.props, scaffolds, null)) return "skipped";
    if (opts?.skipPath) return "outofreach";
    if (!(await undoTurned(bot, target, name, opts?.props, token, scaffolds, null))) return "skipped";
    existing = bot.blockAt(target);
  }

  if (opts?.softSettle && takesMore(name, opts.props)) return "outofreach";

  // a field dries out while nothing grows on it, and then nothing can be sown there
  const under = v3(target.x, target.y - 1, target.z);
  const field = bot.blockAt(under);
  if (field && scaffolds.plannedName(under.x, under.y, under.z) === "farmland" && nextStep("farmland", undefined, read(field)!)) {
    if (opts?.skipPath) return "outofreach";
    await finishBlock(instance, under, "farmland", undefined, token, finishTools(instance, token, scaffolds));
  }
  // dirt becomes a path, a pot gets its flower: that does not have to go first
  if (existing && !namesMatch(existing.name, name) && nextStep(name, opts?.props, read(existing)!)) {
    if (opts?.skipPath) return "outofreach";
    scaffolds.protectStructure(target.x, target.y, target.z);
    const finished = await finishBlock(instance, target, name, opts?.props, token, finishTools(instance, token, scaffolds));
    existing = bot.blockAt(target);
    // for want of a hoe or a flower it stays as it is until the end
    if (finished || (existing && itemNameForBlock(name).includes(existing.name))) return "placed";
  }

  // wrong block in the cell → break it, then place the right one
  if (existing && (!isReplaceableBlock(existing.name) || isDeepSnow(existing)) && !namesMatch(existing.name, name)) {
    if (opts?.softSettle || (opts?.skipPath && placeDist(bot, tx, ty, tz) > PLACE_REACH)) {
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
  if (opts?.softSettle && !inHotbar(bot, item)) return "outofreach";

  // liquids: bucket pour
  if (item.name.endsWith("_bucket") && pours) {
    if (bodyIn(bot.entity.position, target)) {
      if (opts?.skipPath || !(await stepAside(instance, token, target))) return opts?.skipPath ? "outofreach" : "failed";
    }
    if (!opts?.skipPath && placeDist(bot, tx, ty, tz) > PLACE_REACH) {
      await pathNear(instance, tx, target.y, tz, PATH_RANGE, token, { timeoutMs: 10_000 });
    }
    try {
      if (!bot.entity.onGround) await landed(bot);
      // from the side the rim is in the way: a place that looks into it, or a jump
      const how = !opts?.skipPath ? await comeToClick(instance, want, {}, token, scaffolds, { onTick: opts?.onWalk }) : seesFrom(bot, want, {}) && "here";
      if (how) await press(instance, want, item, {}, how, token);
      else {
        let point = pourPoint(bot, target);
        if (!point) {
          if (opts?.skipPath) return "outofreach";
          await pathNear(instance, tx, target.y + 1, tz, 1.6, token, { clearGoal: true, timeoutMs: 8_000 });
          point = pourPoint(bot, target);
        }
        if (!point) return "failed"; // it would run out over the rim
        const to = point;
        await withHand(bot, "build", async () => {
          await takeInHand(bot, item, token);
          await bot.lookAt(to, true);
          await pour(bot);
        });
      }
      for (const until = Date.now() + 450; ; await sleep(25)) {
        const now = bot.blockAt(target);
        if (now && holds(now, name)) break;
        if (Date.now() >= until) return "failed";
      }
      scaffolds.protectStructure(target.x, target.y, target.z);
      return "placed";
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

  try {
    if (!opts?.skipPath) return await placeCarefully(instance, want, item, token, scaffolds, { onTick: opts?.onWalk });
    const walking = Boolean(opts.softSettle);
    const { answer, click } = await press(instance, want, item, passingRules(instance, walking), walking ? "passing" : "here", token);
    if (walking && click && answer !== "silent") learn(trustIn(instance, "walk"), answer === "changed");
    if (answer === "changed") return await finishPlaced(instance, want, click!, token, scaffolds, walking);
    if (answer !== "refused" || !click) return "outofreach";
    noteRefused(bot, want, click, !walking);
    if (click.kept) learn(trustIn(instance, "look"), false);
    return click.kept ? "outofreach" : "failed";
  } catch (e) {
    if (token.cancelled) throw e instanceof Error ? e : new Error(token.reason ?? "cancelled");
    return "failed";
  }
}

/** Clicks the bot can make without a step or a sneak. */
const passingRules = (instance: BotInstance, walking: boolean): ClickRules => ({
  look: !walking && takes(trustIn(instance, "look")) ? "kept" : "honest",
  // while walking the server learns of the look only after the click
  not: (way) => way.sneak || (walking && way.look !== null)
});

/** The block can be placed from where the bot is, without a step or a sneak. */
export function canPlaceFromHere(instance: BotInstance, cell: Cell, name: string, props: BlockProps | undefined, walking = false): boolean {
  const bot = instance.bot;
  if (!bot?.entity) return false;
  const target = v3(cell.x, cell.y, cell.z);
  if (POURED.test(name) || !isFree(bot, target)) return placeDist(bot, cell.x + 0.5, cell.y + 0.5, cell.z + 0.5) <= PLACE_REACH;
  if (walking && (needsItsHead(bot) || !takes(trustIn(instance, "walk")))) return false;
  return seesFrom(bot, { target, name, props }, passingRules(instance, walking)) !== null;
}

/** What comes out of a bucket. Powder snow is not poured, its bucket is placed like a block. */
const POURED = /^(flowing_)?(water|lava)$/;

const finishTools = (instance: BotInstance, token: TaskToken, scaffolds: ScaffoldTracker, walk: Walk = {}): FinishTools => ({
  equip: (item) => takeInHand(instance.bot!, item, token),
  use: (target, name, step, item) => useBlock(instance, { target, name, on: { sides: step.sides ?? ALL_SIDES, look: step.look ?? null, add: step.how === "add" } }, item, token, scaffolds, walk)
});
const HOLDS_THINGS = /(chest|barrel|shulker_box|furnace|smoker|hopper|dispenser|dropper|crafter|brewing_stand|chiseled_bookshelf|lectern|jukebox|decorated_pot|shelf|_sign|_banner|_head|_skull)$/;

/**
 * What only comes at the end: open doors and trapdoors, levers, and anything a missing item or a
 * passer-by left undone. `clean` = the temporary blocks are gone already, leave no new ones.
 * Returns how many blocks stay unfinished.
 */
export async function finishAll(
  instance: BotInstance,
  jobs: ReadonlyArray<{ wx: number; wy: number; wz: number; name: string; props?: BlockProps }>,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  opts: { skip?: RegExp; clean?: boolean } = {}
): Promise<number> {
  let left = 0;
  let stuck = 0;
  for (const job of jobs) {
    const bot = instance.bot;
    if (token.cancelled || !bot?.entity) return left;
    if (opts.skip?.test(job.name)) continue;
    const pos = v3(job.wx, job.wy, job.wz);
    const now = read(bot.blockAt(pos));
    const step = now && nextStep(job.name, job.props, now);
    if (!step) continue;
    if (stuck >= 5) {
      left++;
      continue;
    }
    try {
      // for a click the bot looks for its place itself
      if (step.how === "pour" && placeDist(bot, job.wx + 0.5, job.wy + 0.5, job.wz + 0.5) > 4) {
        await pathNear(instance, job.wx + 0.5, job.wy, job.wz + 0.5, 2.5, token, { clearGoal: true, timeoutMs: 8_000, movement: NO_TRACES });
      }
      if (await finishBlock(instance, pos, job.name, job.props, token, finishTools(instance, token, scaffolds, { clean: opts.clean }), true)) {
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

/** What goes where. */
interface Want {
  target: Vec3;
  name: string;
  props?: BlockProps;
  /** The block that stands there already is clicked on one of these sides; `add` = the item goes into it. */
  on?: { sides: readonly Offset[]; look: Look | null; add: boolean };
}
type HeldItem = ReturnType<Bot["inventory"]["items"]>[number];

/** All clicks that do it. */
function waysFor(bot: Bot, { target, name, props, on }: Want): Way[] {
  if (!on) return waysTo(bot, target, name, props);
  // clicked on a neighbour the item goes in there as well, but not from a sneaking player
  return [...waysOn(bot, target, on.sides, on.look), ...(on.add ? waysTo(bot, target, name).filter((way) => !way.sneak) : [])];
}

/** How the bot gets to the place for its click. */
interface Walk {
  onTick?: () => Promise<void>;
  /** without temporary blocks, they were cleaned up already */
  clean?: boolean;
}
export const NO_TRACES: EnsureMovementOpts = { allowPlace: false, canDig: false };

/**
 * What a server takes or refuses, learnt while building. Some check that the bot looks at the block it clicks:
 * there a kept look (see LookRule) is given up for a while, and so is a click on a side the bot does not see
 * or one made while walking by.
 */
interface Trust {
  refused: number;
  taken: number;
  until: number;
  pauseMs: number;
}
const trust = new Map<string, Trust>();
const FIRST_PAUSE_MS = 60_000;
const LAST_PAUSE_MS = 600_000;

function trustIn(instance: BotInstance, what: "look" | "blind" | "walk"): Trust {
  const key = `${instance.config.serverId} ${what}`;
  let t = trust.get(key);
  if (!t) trust.set(key, (t = { refused: 0, taken: 0, until: 0, pauseMs: FIRST_PAUSE_MS }));
  return t;
}
/** After two refusals it is tried again now and then: something else may have been in the way. */
const takes = (t: Trust) => t.refused < 2 || Date.now() >= t.until;
function learn(t: Trust, taken: boolean) {
  if (taken) {
    if (++t.taken >= 3) Object.assign(t, { refused: 0, taken: 0, pauseMs: FIRST_PAUSE_MS });
    return;
  }
  t.taken = 0;
  if (++t.refused < 2) return;
  t.until = Date.now() + t.pauseMs;
  t.pauseMs = Math.min(t.pauseMs * 2, LAST_PAUSE_MS);
}

/** Refused clicks: the same side from the same place is not tried again for a while. */
const refusedClicks = new WeakMap<Bot, Map<string, number>>();
const clickKey = (target: Cell, way: Way, feet: Cell) => `${cellKey(target)} ${way.at} ${Math.floor(feet.x)},${Math.floor(feet.z)}`;
function noteRefused(bot: Bot, want: Want, click: Click, honest: boolean) {
  let all = refusedClicks.get(bot);
  if (!all || all.size > 500) refusedClicks.set(bot, (all = new Map()));
  all.set(clickKey(want.target, click.way, bot.entity.position), Date.now() + 20_000);
  if (honest && !click.kept) noteTakenBack(bot, want.target);
}

/** The body of a bot with its feet there reaches into the cell. */
function bodyIn(feet: Cell, cell: Cell): boolean {
  return Math.abs(feet.x - cell.x - 0.5) < 0.799 && Math.abs(feet.z - cell.z - 0.5) < 0.799 && feet.y < cell.y + 0.999 && feet.y + 1.8 > cell.y + 0.001;
}

/** Above the cell, so that whoever opens a hatch in it falls through. */
export function standsOver(feet: Cell, cell: Cell): boolean {
  return Math.abs(feet.x - cell.x - 0.5) < 0.8 && Math.abs(feet.z - cell.z - 0.5) < 0.8 && feet.y >= cell.y && feet.y < cell.y + 3;
}

const opensUnder = (want: Want) => Boolean(want.on) && want.name.endsWith("trapdoor");

/** Nobody can stand in a cell with this block, or wants to. */
const isSolidName = (bot: Bot, name: string) => bot.registry?.blocksByName[name]?.boundingBox !== "empty" || POURED.test(name) || name === "powder_snow";

function isFree(bot: Bot, cell: Cell): boolean {
  const now = bot.blockAt(v3(cell.x, cell.y, cell.z));
  return Boolean(now) && isReplaceableBlock(now!.name) && !isDeepSnow(now!);
}

/** The best click with the feet at that place; null when there is none, or when the bot itself is in the way. */
function seesFrom(bot: Bot, want: Want, rules: ClickRules, feet: Cell = bot.entity.position, ways = waysFor(bot, want), shapes = shapesOf(bot, want.on && want.target)): Click | null {
  if (bodyIn(feet, want.target) && (want.on || isSolidName(bot, want.name))) return null;
  if (opensUnder(want) && standsOver(feet, want.target)) return null;
  const refused = refusedClicks.get(bot);
  const now = Date.now();
  return bestClick(ways, shapes, eyesAt(bot, feet), { ...rules, not: (way) => Boolean(rules.not?.(way)) || (refused?.get(clickKey(want.target, way, feet)) ?? 0) > now });
}

/** How high the feet are in the upper half of a jump. */
const JUMP = 1.1;
const lifted = (feet: Cell): Cell => ({ x: feet.x, y: feet.y + JUMP, z: feet.z });
/** As far off the middle of its cell the bot often stands. */
const OFF = [[0.07, 0], [-0.07, 0], [0, 0.07], [0, -0.07]] as const;

/** The bot can jump where it is without hitting its head. */
function canJump(bot: Bot, world: TowerWorld): boolean {
  const { x, y, z } = bot.entity.position;
  if (!bot.entity.onGround) return false;
  return [x - 0.3, x + 0.3].every((bx) => [z - 0.3, z + 0.3].every((bz) => world.passable(Math.floor(bx), Math.floor(y + 0.2) + 2, Math.floor(bz))));
}

/**
 * Gets the bot to a place from which it can click the block the way `rules` say: here, here with a jump, some
 * steps away, or up on a tower. Null when there is no such place.
 */
async function comeToClick(
  instance: BotInstance,
  want: Want,
  rules: ClickRules,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  walk: Walk = {}
): Promise<"here" | "jump" | null> {
  const bot = instance.bot!;
  const { target } = want;
  const on = walk.clean ? { clearGoal: true, movement: NO_TRACES } : { clearGoal: true, onTick: walk.onTick };
  const tried = new Set<string>();
  const useless = new Set<string>();
  let near = false;
  let tower = false;
  for (let i = 0; i < 8; i++) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    const ways = waysFor(bot, want);
    const far = placeDist(bot, target.x + 0.5, target.y + 0.5, target.z + 0.5);
    // nothing to click on; from far away that part of the world may just not be known yet
    if (far <= 16 && !ways.some((way) => (way.wanted || rules.anySide) && !rules.not?.(way))) return null;
    if (far <= 16 && !want.on && !isFree(bot, target)) return null; // filled on the way here
    const shapes = shapesOf(bot, want.on && target);
    const sees = (feet: Cell) => seesFrom(bot, want, rules, feet, ways, shapes) !== null;
    if (sees(bot.entity.position)) return "here";
    if (!bot.entity.onGround) {
      await landed(bot);
      if (sees(bot.entity.position)) return "here";
    }
    const world = towerWorld(instance, scaffolds);
    if (canJump(bot, world) && sees(lifted(bot.entity.position))) return "jump";
    const from = bot.entity.position.offset(0, 0.2, 0).floored();
    // a hand's breadth off the middle can be enough to lose sight of it: not here again
    if (Math.hypot(bot.entity.position.x - from.x - 0.5, bot.entity.position.z - from.z - 0.5) < 0.3) useless.add(cellKey(from));
    const effort: Sees = (c) => {
      if (useless.has(cellKey(c))) return null;
      // on a carpet, a slab or a shut trapdoor the feet are lower than on a whole block
      const under = bot.blockAt(v3(c.x, c.y - 1, c.z));
      const lower = under?.boundingBox === "block" ? Math.max(0, 1 - topOf(under)) : 0;
      const feet = { x: c.x + 0.5, y: c.y - lower, z: c.z + 0.5 };
      const jump = !sees(feet);
      if (jump && !(world.passable(c.x, c.y + 2, c.z) && sees(lifted(feet)))) return null;
      const at = jump ? lifted(feet) : feet;
      return (jump ? 3 : 0) + (OFF.every(([x, z]) => sees({ x: at.x + x, y: at.y, z: at.z + z })) ? 0 : SHAKY);
    };
    const missed = missedStands.get(instance)?.get(cellKey(target));
    const avoid = new Set([...tried, ...(missed && missed.until > Date.now() ? missed.cells : [])]);
    let stand = far > 16 ? "unknown" : findStand(world, target, from, avoid, effort);
    if (stand === "unknown" && !near) {
      if (far > 12) {
        await pathNear(instance, target.x + 0.5, target.y, target.z + 0.5, 5, token, { ...on, timeoutMs: 14_000 });
        near = placeDist(bot, target.x + 0.5, target.y + 0.5, target.z + 0.5) > far - 4; // no way there
        continue;
      }
      // up a ladder or through water: a way only the route finder knows
      stand = standsAround(world, target, from, avoid, effort)[0] ?? "none";
    }
    if (typeof stand === "string" || tried.size >= 3) {
      if (!walk.clean && (await openUp(instance, token, scaffolds))) {
        tried.clear();
        continue;
      }
      // a roof block that is clicked from above: up beside the roof and one step onto it
      const orOnto: Sees = (c) => effort(c) ?? (c.y === target.y ? stepsOnto(world, c).map(effort).find((e) => e !== null) ?? null : null);
      if (!tower && !walk.clean && (await towerNear(instance, target, token, scaffolds, orOnto, itemNameForBlock(want.name)))) {
        tower = true;
        continue;
      }
      // high up on a tower of its own no place is within a walk
      if (await climbDown(instance, token, scaffolds)) {
        tower = false;
        tried.clear();
        continue;
      }
      // the route finder may know a way all the same
      if (near || far <= PLACE_REACH) return null;
      near = true;
      await pathNear(instance, target.x + 0.5, target.y, target.z + 0.5, PATH_RANGE, token, on);
      continue;
    }
    tried.add(cellKey(stand));
    const [x, z] = [stand.x + 0.5, stand.z + 0.5];
    await pathNear(instance, x, stand.y, z, 0.35, token, { ...on, timeoutMs: 9_000, guess: true });
    if (Math.hypot(bot.entity.position.x - x, bot.entity.position.z - z) < 1.3) await stepInto(bot, x, stand.y, z, token);
    else noteStand(instance, target, stand);
  }
  return null;
}

/** All it takes until the block can be clicked: something to click on and a place that sees it. The best result first. */
async function lineUp(
  instance: BotInstance,
  want: Want,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  walk: Walk
): Promise<{ rules: ClickRules; how: "here" | "jump" | "blind" } | null> {
  const bot = instance.bot!;
  const { target, name, props } = want;
  let ways = waysTo(bot, target, name, props);
  if (!ways.length) {
    await ensureSupport(instance, target, token, scaffolds);
    ways = waysTo(bot, target, name, props);
    // the block below takes it in itself, as a slab does with a slab
    if (!ways.length && (await propUp(instance, target, ALL_SIDES, token, scaffolds))) ways = waysTo(bot, target, name, props);
    if (!ways.length) return null;
  }
  // clicked on any of them it would come out turned
  const prefer = clickOffsets(name, props);
  if (prefer && !ways.some((way) => way.wanted) && !attachOffset(name, props) && (needsNeighbor(name, props) || wantedHalf(name, props))) await propUp(instance, target, prefer, token, scaffolds);
  // whatever any look gets to, a kept look gets to as well
  const looks: ClickRules[] = takes(trustIn(instance, "look")) ? [{ look: "kept" }] : [{ look: "honest" }, { look: "any" }];
  for (const rules of looks) {
    const how = await comeToClick(instance, want, rules, token, scaffolds, walk);
    if (how) return { rules, how };
  }
  ways = waysTo(bot, target, name, props);
  const rules: ClickRules = { look: "any", anySide: true };
  // on a side it does not see it still comes out right, on any other it is turned
  if (ways.some((way) => way.wanted) && (await comeToBlind(instance, target, token, scaffolds, walk))) return { rules, how: "blind" };
  if (ways.every((way) => way.wanted)) return null;
  const how = (await comeToClick(instance, want, rules, token, scaffolds, walk)) ?? ((await comeToBlind(instance, target, token, scaffolds, walk)) ? "blind" : null);
  return how && { rules, how };
}

/** The last resort: a click on a side the bot does not see, but never out of reach. False when that is not possible. */
async function comeToBlind(instance: BotInstance, target: Cell, token: TaskToken, scaffolds: ScaffoldTracker, walk: Walk = {}): Promise<boolean> {
  const bot = instance.bot!;
  if (!takes(trustIn(instance, "blind"))) return false;
  const inReach = () => placeDist(bot, target.x + 0.5, target.y + 0.5, target.z + 0.5) <= PLACE_REACH;
  if (inReach()) return true;
  const stand = findStand(towerWorld(instance, scaffolds), target, bot.entity.position.offset(0, 0.2, 0).floored());
  if (typeof stand === "string") return false;
  await pathNear(instance, stand.x + 0.5, stand.y, stand.z + 0.5, 0.35, token, { clearGoal: true, timeoutMs: 9_000, ...(walk.clean ? { movement: NO_TRACES } : { onTick: walk.onTick }) });
  return inReach();
}

type Keys = { controlState?: Record<string, boolean>; jumpQueued?: boolean };

/** In a jump, a fall or a dig the head has to stay where it is, or the bot comes down somewhere else. */
function needsItsHead(bot: Bot): boolean {
  const { controlState, jumpQueued } = bot as unknown as Keys;
  if (isParkourLocked(bot) || bot.targetDigBlock) return true;
  return !(bot.entity as { isInWater?: boolean }).isInWater && (!bot.entity.onGround || Boolean(controlState?.jump || jumpQueued));
}

/**
 * The legs go where the head looks, and one step is made before the walker turns it back. In that step the bot went
 * towards the block it clicked, beside its way and into a hole. Without keys it goes on the way it was going.
 */
function letLegsBe(bot: Bot, yaw: number): void {
  if (Math.abs(Math.atan2(Math.sin(yaw - bot.entity.yaw), Math.cos(yaw - bot.entity.yaw))) < 0.35) return;
  for (const key of ["forward", "sprint"] as const) bot.setControlState(key, false);
}

const inHotbar = (bot: Bot, item: HeldItem) => bot.heldItem?.name === item.name || item.slot >= (bot.inventory.hotbarStart ?? 36);

/** Fetching something from the inventory while walking is refused by some servers, so the bot stops for that. */
async function takeInHand(bot: Bot, item: HeldItem, token: TaskToken | null): Promise<void> {
  if (bot.heldItem?.name === item.name) return;
  if (!inHotbar(bot, item)) await standStill(bot);
  await equipSafe(bot, item, token);
}

/**
 * Turns to the block and clicks. "passing" = while walking by, "jump" = in the air. Between two steps the server
 * knows exactly where the bot is, so the click is worked out anew right before it is made.
 */
async function press(
  instance: BotInstance,
  want: Want,
  item: HeldItem | null,
  rules: ClickRules,
  how: "passing" | "here" | "jump" | "blind",
  token: TaskToken
): Promise<{ answer: Answer | "unseen"; click: Click | null }> {
  const bot = instance.bot!;
  const see = (feet?: Cell) =>
    how === "blind"
      ? blindClick(waysFor(bot, want), eyesAt(bot, bot.entity.position), takes(trustIn(instance, "look")) ? "kept" : "any")
      : seesFrom(bot, want, rules, feet);
  let click: Click | null = null;
  let sneak = false;
  const pours = POURED.test(want.name) && !want.on;
  if (how === "passing" && !["build", null].includes(handUser(bot))) return { answer: "unseen", click };
  const done = await takeHand(bot, "build");
  try {
    if (item) await takeInHand(bot, item, token);
    if (how === "passing") {
      await clickPause(bot);
      click = needsItsHead(bot) ? null : see();
      if (!click) return { answer: "unseen", click };
      letLegsBe(bot, click.yaw);
      await bot.look(click.yaw, click.pitch, true);
      return { answer: await clickAndHear(bot, click, want.target, token, { atMostMs: 500 }), click };
    }
    click = see(how === "jump" ? lifted(bot.entity.position) : undefined);
    if (click?.way.sneak) {
      // a sneaking player places against a chest or a door instead of opening it
      sneak = true;
      bot.setControlState("sneak", true);
      await nextTick(bot);
      await nextTick(bot);
    }
    for (let i = 0; click && i < 3; i++) {
      const turn = Math.abs(click.yaw - bot.entity.yaw) + Math.abs(click.pitch - bot.entity.pitch);
      await turnTo(bot, click.yaw, click.pitch);
      if (turn < 0.03) break;
      await nextTick(bot); // the look goes out with the next step
      click = see(how === "jump" ? lifted(bot.entity.position) : undefined);
    }
    if (click && how === "jump") {
      await clickPause(bot);
      bot.setControlState("jump", true);
      click = null;
      for (let i = 0; i < 12 && !click; i++) {
        await nextTick(bot);
        if (i > 0) bot.setControlState("jump", false);
        if (bot.entity.velocity.y !== 0 || i > 1) click = see();
        if (!click) continue;
        // a bucket goes by the look the server knows, and in the air that is right for a moment only
        const ready = !pours || looksInto(bot, want.target);
        await bot.look(click.yaw, click.pitch, true);
        if (!ready) click = null;
      }
    }
    if (!click || (pours && !looksInto(bot, want.target))) return { answer: "unseen", click: null };
    const answer = await clickAndHear(bot, click, want.target, token, { pour: pours });
    if (answer !== "changed" && item && bot.registry.foodsByName?.[item.name]) {
      // a carrot that could not be planted is being eaten now, and nobody walks at full speed while eating
      await nextTick(bot);
      bot.deactivateItem();
    }
    return { answer, click };
  } finally {
    done?.();
    if (sneak) bot.setControlState("sneak", false);
    if (how === "jump") bot.setControlState("jump", false);
  }
}

/** Places the block standing still, from another place if it takes one. */
async function placeCarefully(
  instance: BotInstance,
  want: Want,
  item: HeldItem,
  token: TaskToken,
  scaffolds: ScaffoldTracker,
  walk: Walk
): Promise<PlaceResult> {
  const bot = instance.bot!;
  for (let round = 0; round < 3; round++) {
    const plan = await lineUp(instance, want, token, scaffolds, walk);
    // placed on the way here
    if (!isFree(bot, want.target)) return namesMatch(bot.blockAt(want.target)?.name ?? "", want.name) ? "skipped" : "failed";
    if (!plan) return pillarUp(instance, want, item, token, scaffolds);
    const { answer, click } = await press(instance, want, item, plan.rules, plan.how, token);
    if (answer === "unseen" || !click) continue; // it slid a little, look again
    if (plan.how === "blind") learn(trustIn(instance, "blind"), answer === "changed");
    if (click.kept && answer !== "silent") learn(trustIn(instance, "look"), answer === "changed");
    if (answer === "changed") return finishPlaced(instance, want, click, token, scaffolds, false);
    if (answer === "refused") noteRefused(bot, want, click, plan.how !== "blind");
    // refused because of the look: at once the honest way
    if (answer !== "refused" || !click.kept) return "failed";
  }
  return "failed";
}

/** Clicks the block that stands there. True when it changed. */
async function useBlock(instance: BotInstance, want: Want, item: HeldItem | null, token: TaskToken, scaffolds: ScaffoldTracker, walk: Walk): Promise<boolean> {
  const bot = instance.bot!;
  await standStill(bot);
  const how = (await comeToClick(instance, want, {}, token, scaffolds, walk)) ?? ((await comeToBlind(instance, want.target, token, scaffolds, walk)) ? "blind" : null);
  if (!how || (opensUnder(want) && standsOver(bot.entity.position, want.target))) return false;
  const { answer, click } = await press(instance, want, item, {}, how, token);
  if (how === "blind" && click) learn(trustIn(instance, "blind"), answer === "changed");
  if (answer === "refused" && click) noteRefused(bot, want, click, how !== "blind");
  return answer === "changed";
}

/** The click changed the cell: the right block, the right way round? */
async function finishPlaced(instance: BotInstance, want: Want, click: Click, token: TaskToken, scaffolds: ScaffoldTracker, walking: boolean): Promise<PlaceResult> {
  const bot = instance.bot!;
  const { target, name, props } = want;
  const now = bot.blockAt(target)?.name ?? "air";
  if (!namesMatch(now, name) && !itemNameForBlock(name).some((n) => namesMatch(now, n))) return "failed";
  scaffolds.protectStructure(target.x, target.y, target.z);
  if (walking) return "placed";
  if (await undoTurned(bot, target, name, props, token, scaffolds, { lookTaken: Boolean(click.way.look) })) return "failed";
  if (takesMore(name, props)) await finishBlock(instance, target, name, props, token, finishTools(instance, token, scaffolds));
  return "placed";
}

/** The bot stands in the cell and there is nowhere to step: it jumps and puts the block under its feet. */
async function pillarUp(instance: BotInstance, want: Want, item: HeldItem, token: TaskToken, scaffolds: ScaffoldTracker): Promise<PlaceResult> {
  const bot = instance.bot!;
  const p = bot.entity.position;
  if (Math.floor(p.x) !== want.target.x || Math.floor(p.z) !== want.target.z || Math.abs(p.y - want.target.y) > 0.5) return "failed";
  if (!(await placeUnderFeet(bot, want.target, item, token))) return "failed";
  scaffolds.protectStructure(want.target.x, want.target.y, want.target.z);
  return "placed";
}

/** Jumps and puts a block into the cell the feet were in. True when it is there. */
async function placeUnderFeet(bot: Bot, cell: Vec3, item: HeldItem, token: TaskToken | null): Promise<boolean> {
  const below = bot.blockAt(v3(cell.x, cell.y - 1, cell.z));
  if (!below || below.boundingBox !== "block") return false;
  const way: Way = { ref: below, at: [0, -1, 0], wanted: true, sneak: CLICKABLE.test(below.name), part: null, look: null };
  const before = bot.blockAt(cell)?.stateId;
  const done = await takeHand(bot, "build");
  try {
    await takeInHand(bot, item, token);
    if (way.sneak) bot.setControlState("sneak", true);
    await turnTo(bot, bot.entity.yaw, -1.5);
    await nextTick(bot);
    bot.setControlState("jump", true);
    for (let i = 0; i < 12; i++) {
      await nextTick(bot);
      // the block goes in once the feet are clear of its cell
      if (bodyIn(bot.entity.position, cell)) continue;
      if (bot.heldItem?.name !== item.name) return false;
      const click = clickBy(way, shapesOf(bot), eyesAt(bot, bot.entity.position), "any");
      if (!click) return false;
      await bot.look(click.yaw, click.pitch, true);
      await clickAndHear(bot, click, cell, token);
      return bot.blockAt(cell)?.stateId !== before && bot.blockAt(cell)?.boundingBox === "block";
    }
    return false;
  } finally {
    done?.();
    bot.setControlState("jump", false);
    if (way.sneak) bot.setControlState("sneak", false);
  }
}

/** A temporary block in that cell; it stays on the list until it is taken out again. */
async function placeTemporary(instance: BotInstance, cell: Vec3, token: TaskToken, scaffolds: ScaffoldTracker): Promise<boolean> {
  const bot = instance.bot!;
  if (isCreativeMode(bot)) await creativeEnsureItem(bot, instance.config.movement.scaffoldBlocks[0] ?? "dirt", 1);
  const name = pickScaffoldItem(allowedBag(bot, instance.config.inventory?.bannedItems), instance.config.movement.scaffoldBlocks, scaffolds.needs);
  const item = bot.inventory.items().find((i) => i.name === name);
  if (!item) {
    scaffolds.lacked++;
    return false;
  }
  const want: Want = { target: cell, name: item.name };
  for (let tries = 0; tries < 2; tries++) {
    if (!waysTo(bot, cell, item.name).length) return false;
    const how = (await comeToClick(instance, want, {}, token, scaffolds)) ?? ((await comeToBlind(instance, cell, token, scaffolds)) ? "blind" : null);
    if (!how) return false;
    scaffolds.expect(cell.x, cell.y, cell.z, item.name);
    const { answer, click } = await press(instance, want, item, {}, how, token);
    if (how === "blind" && click) learn(trustIn(instance, "blind"), answer === "changed");
    if (answer === "changed") {
      scaffolds.record(cell.x, cell.y, cell.z, bot.blockAt(cell)?.name ?? item.name);
      return true;
    }
    if (answer === "refused" && click) noteRefused(bot, want, click, how !== "blind");
  }
  return false;
}

/** A temporary block beside the target, so a lying log or an upside-down stair has something to be clicked on. */
async function propUp(instance: BotInstance, target: Vec3, prefer: readonly Offset[], token: TaskToken, scaffolds: ScaffoldTracker): Promise<boolean> {
  const bot = instance.bot!;
  for (const [x, y, z] of prefer) {
    const cell = v3(target.x + x, target.y + y, target.z + z);
    if (y > 0 || scaffolds.isPlanned(cell.x, cell.y, cell.z) || !isReplaceableBlock(bot.blockAt(cell)?.name ?? "stone")) continue;
    if (!waysTo(bot, cell, "dirt").length) await ensureSupport(instance, cell, token, scaffolds);
    if (await placeTemporary(instance, cell, token, scaffolds)) return true;
  }
  return false;
}

/** Cells whose block was taken out once because it stood the wrong way round. */
const turnedOnce = new WeakMap<ScaffoldTracker, Set<string>>();

/** What still looks another way at the end of the build gets one more try. */
export function lookAgain(scaffolds: ScaffoldTracker): void {
  turnedOnce.delete(scaffolds);
}

/** Digging it gives the block back: deepslate falls apart into cobbled deepslate, a campfire into charcoal. */
function dropsItself(bot: Bot, block: Block): boolean {
  if (block.name.endsWith("_bed")) return true; // missing in the data
  const items = itemNameForBlock(block.name).map((n) => bot.registry.itemsByName[n]?.id);
  return (block.drops as unknown as Array<number | { drop?: unknown }> | undefined ?? []).some((d) => {
    const id = typeof d === "number" ? d : d?.drop;
    return typeof id === "number" && items.includes(id);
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
  const looks = last ? last.lookTaken : true;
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

/**
 * What stands in a cell of the plan. `right` = nothing to do there but what is added at the end, `items` = what
 * still has to go in, `back` = the block is turned and gives its own item back. null = not loaded.
 */
export function standsThere(bot: Bot, cell: Cell, name: string, props: BlockProps | undefined, scaffolds: ScaffoldTracker): { right: boolean; back: boolean; items: Array<[string, number]> } | null {
  const target = v3(cell.x, cell.y, cell.z);
  const now = bot.blockAt(target, false);
  if (!now) return null;
  if (!holds(now, name)) return { right: false, back: false, items: isLiquid(name) ? materialsOf(name, props) : materialsLeft(name, props, read(now)!) };
  const items = materialsLeft(name, props, read(now)!);
  if (!HOLDS_THINGS.test(name) && shouldUndo(bot, target, name, props, scaffolds, null)) return { right: false, back: true, items: materialsOf(name, props) };
  return { right: true, back: false, items: now.name === name ? items : [] };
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
  const done = await takeHand(bot, "build");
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
  } finally {
    done?.();
  }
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
      if (!step || !isReplaceableBlock(step.name) || isLiquid(step.name) || !bears(floor)) continue;
    }
    const ground = bot.blockAt(v3(nx, fy - 1 - down, nz));
    const atFeet = bot.blockAt(v3(nx, fy, nz));
    const atHead = bot.blockAt(v3(nx, fy + 1, nz));
    if (!ground || isReplaceableBlock(ground.name)) continue;
    if (nx === awayFrom.x && nz === awayFrom.z && fy - 1 - down === awayFrom.y) continue; // that is the one to get off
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
  if (!b || (isReplaceableBlock(b.name) && !isDeepSnow(b))) return true;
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

  if (carriesAlone(bot, target) && (opts?.skipPath || !(await stepAside(instance, token, target)) || carriesAlone(bot, target))) return false;

  const live = bot.blockAt(target);
  if (!live || (isReplaceableBlock(live.name) && !isDeepSnow(live))) return true;
  if (!bot.canDigBlock(live)) return false;

  const done = await takeHand(bot, "build");
  try {
    await equipBestToolForBlock(bot, live);
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    await bot.lookAt(target.offset(0.5, 0.5, 0.5), false);
    await digCancelable(bot, live, token);
    await sleep(30);
    const after = bot.blockAt(target);
    if (!after || isReplaceableBlock(after.name)) return true;
    if (after.name === live.name) noteTakenBack(bot, target);
    return false;
  } catch (e) {
    if (token.cancelled) throw e instanceof Error ? e : new Error(token.reason ?? "cancelled");
    return false;
  } finally {
    done?.();
  }
}

/** A temporary block below the cell (and below that one, down to something solid) for a block with nothing beside it. */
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
  if (!ub || !isReplaceableBlock(ub.name)) return;
  if (!waysTo(bot, under, "dirt").length) await ensureSupport(instance, under, token, scaffolds, depth + 1);
  await placeTemporary(instance, under, token, scaffolds);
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
    const bot = instance.bot!;
    const [x, z] = [stand.x + 0.5, stand.z + 0.5];
    const tooFar = () => !token.cancelled && placeDist(bot, target.x + 0.5, target.y + 0.5, target.z + 0.5) > PLACE_REACH;
    await pathNear(instance, x, stand.y, z, 0.6, token, opts);
    // a step before that place the walk counts as done, and from there the block can still be out of reach
    if (tooFar() && Math.hypot(bot.entity.position.x - x, bot.entity.position.z - z) < 1.3) await stepInto(bot, x, stand.y, z, token);
    // what came into reach on the way is done already
    if (tooFar()) noteStand(instance, target, stand);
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
  token: TaskToken,
  scaffolds: ScaffoldTracker
): Promise<void> {
  for (let pass = 0; pass < 4; pass++) {
    // a door the last walk was going to click may open only now
    for (const until = Date.now() + 1_500; instance.bot && isClickingDoor(instance.bot) && Date.now() < until; ) await sleep(50);
    let open = 0;
    let shut = 0;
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
        if (await useBlock(instance, { target: pos, name: job.name, on: { sides: ALL_SIDES, look: null, add: false } }, null, token, scaffolds, { clean: true })) shut++;
      } catch (e) {
        if (token.cancelled) throw e;
      }
    }
    if (!open || (pass && !shut)) return;
  }
}

/** Is there a floor under the whole way of the last step? The walk to that place may have ended before its bridge did. */
export function firmStep(from: Cell, to: Cell, drop: (x: number, z: number) => number): boolean {
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / 0.2));
  for (let i = 1; i <= steps; i++) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const z = from.z + ((to.z - from.z) * i) / steps;
    if (drop(Math.floor(x), Math.floor(z)) > DEEP) return false;
  }
  return true;
}

/** The last step into a cell next to the bot; the walk ends just short of it. */
async function stepInto(bot: Bot, x: number, y: number, z: number, token: TaskToken): Promise<void> {
  const until = Date.now() + 1_000;
  const level = Math.floor(y + 0.01);
  if (!isCreativeMode(bot) && !firmStep(bot.entity.position, { x, y, z }, (cx, cz) => (bears(bot.blockAt(v3(cx, level, cz))) ? 0 : dropBelow(bot, cx, level, cz)))) return;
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
  scaffolds: ScaffoldTracker,
  sees?: Sees,
  keep?: readonly string[]
): Promise<boolean> {
  return towerToward(
    instance,
    target,
    token,
    scaffolds,
    async (x, y, z) => {
      await pathNear(instance, x, y, z, 0.35, token, { clearGoal: true, timeoutMs: 10_000, guess: true });
      await stepInto(instance.bot!, x, y, z, token);
    },
    (footY) => climbWithScaffold(instance, footY, token, scaffolds),
    sees,
    keep
  );
}

/** Takes one of its temporary blocks away. False when it is still there. */
async function takeAway(instance: BotInstance, rec: ScaffoldRecord, token: TaskToken, scaffolds: ScaffoldTracker): Promise<boolean> {
  const bot = instance.bot!;
  const block = bot.blockAt(v3(rec.x, rec.y, rec.z));
  if (!block) return false;
  await withHand(bot, "build", async () => {
    await equipBestToolForBlock(bot, block);
    await digCancelable(bot, block, token);
  });
  if (!isReplaceableBlock(bot.blockAt(block.position)?.name ?? "stone")) return false;
  scaffolds.remove(rec);
  return true;
}

/** The temporary block the bot stands on. */
function ownTower(bot: Bot, scaffolds: ScaffoldTracker): ScaffoldRecord | undefined {
  const { x, y, z } = bot.entity.position.offset(0, 0.2, 0).floored();
  return scaffolds.records.find((r) => r.x === x && r.y === y - 1 && r.z === z);
}

/** Down from a tower of its own: the bot digs the temporary blocks away under its feet. */
async function climbDown(instance: BotInstance, token: TaskToken, scaffolds: ScaffoldTracker): Promise<boolean> {
  const bot = instance.bot!;
  let down = 0;
  for (;;) {
    await landed(bot);
    const rec = ownTower(bot, scaffolds);
    // what it laid as a bridge high up is no tower: it would come down all the way at once
    if (!rec || fallBelow(towerWorld(instance, scaffolds), rec) > 3 || !(await takeAway(instance, rec, token, scaffolds))) return down > 0;
    down++;
    await nextTick(bot);
  }
}

/** A tower of its own right behind the door shuts the bot in: it takes away what stands in the way out. */
async function openUp(instance: BotInstance, token: TaskToken, scaffolds: ScaffoldTracker): Promise<boolean> {
  const bot = instance.bot!;
  for (let dug = 0; ; dug++) {
    if (!scaffolds.count || dug >= 12 || token.cancelled || ownTower(bot, scaffolds)) return dug > 0;
    const [rec] = shutInBy(towerWorld(instance, scaffolds), bot.entity.position.offset(0, 0.2, 0).floored(), scaffolds.records);
    if (!rec) return dug > 0;
    if (placeDist(bot, rec.x + 0.5, rec.y + 0.5, rec.z + 0.5) > 3) await pathNear(instance, rec.x + 0.5, rec.y, rec.z + 0.5, 2, token, { clearGoal: true, movement: NO_TRACES, timeoutMs: 6_000 });
    if (!(await takeAway(instance, rec, token, scaffolds))) return dug > 0;
  }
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
  if (!bears(bot.blockAt(v3(x, y - 1, z)))) return false;
  const props = slab.getProperties() as BlockProps;
  await withHand(bot, "build", async () => {
    await equipBestToolForBlock(bot, slab);
    if (isCreativeMode(bot) || slab.canHarvest(bot.heldItem?.type ?? null)) await digCancelable(bot, slab, token);
  });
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

const byRouteFinder = () => (new Error().stack ?? "").includes("mineflayer-pathfinder");
const inHotbarNow = (bot: Bot, allowed: (name: string) => boolean) => bot.inventory.items().find((i) => i.slot >= (bot.inventory.hotbarStart ?? 36) && allowed(i.name));

/** The route finder may bridge on the way, and some servers refuse to fetch something from the inventory while walking. */
async function bridgeBlockAtHand(instance: BotInstance, bot: Bot): Promise<void> {
  const allowed = (name: string) => instance.config.movement.scaffoldBlocks.includes(name);
  const item = inHotbarNow(bot, allowed) ? null : bot.inventory.items().find((i) => allowed(i.name));
  if (item) await withHand(bot, "build", () => takeInHand(bot, item, null)).catch(() => {});
}

/**
 * The route finder bridges while the build places what comes into reach, both with the same hand: it turns
 * to its block, the build takes a plank, and the plank hangs in the air on the way. So they take turns, and
 * the route finder never clicks with anything but its own blocks. `clicked` hears which cell it fills with what.
 * Returns how to undo it.
 */
export function guardRoutePlacing(seen: Bot, allowed: (name: string) => boolean, clicked: (cell: Cell, name: string) => void): () => void {
  const bot = rawOf(seen);
  const place = bot.placeBlock;
  const equip = bot.equip;
  const take = async function (...args: Parameters<Bot["equip"]>) {
    const name = typeof args[0] === "object" ? args[0]?.name : undefined;
    if (!name || !allowed(name) || !byRouteFinder()) return equip.apply(bot, args);
    await handFree(bot, "route");
    const near = inHotbarNow(bot, allowed);
    // it has just stopped, and the server hears of that with the next step
    if (!near) await nextTick(bot);
    return equip.call(bot, near ?? args[0], "hand");
  } as Bot["equip"];
  bot.equip = take;
  const guarded = async function (...args: Parameters<Bot["placeBlock"]>) {
    if (!byRouteFinder()) return place.apply(bot, args);
    return withHand(bot, "route", async () => {
      const held = bot.heldItem?.name;
      if (!held || !allowed(held)) throw new Error(`${held ?? "nothing"} is not for bridging`);
      const [ref, face] = args;
      const cell = ref.position.plus(face);
      clicked(cell, held);
      await place.apply(bot, args);
      // The server may still have had the item before in the bot's hand: a ladder hung there in place of the dirt,
      // and the bot stepped onto the thin edge of it.
      const now = bot.blockAt(cell);
      if (!now || allowed(now.name) || isReplaceableBlock(now.name) || now.name === held) return;
      clicked(cell, now.name);
      if (bot.canDigBlock(now)) await bot.dig(now, true).catch(() => {});
      throw new Error(`${now.name} got there`);
    });
  } as Bot["placeBlock"];
  bot.placeBlock = guarded;
  return () => {
    if (bot.placeBlock === guarded) bot.placeBlock = place;
    if (bot.equip === take) bot.equip = equip;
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
  let misses = 0;
  while (!token.cancelled && bot.entity.position.y < targetFootY - 0.5 && guard < 24) {
    guard++;
    const scaffoldName = pickScaffoldItem(allowedBag(bot, instance.config.inventory?.bannedItems), preferred, scaffolds.needs);
    if (!scaffoldName) {
      scaffolds.lacked++;
      break;
    }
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
      const cell = v3(fx, fy, fz);
      // a carpet the bot stands on was here before
      const before = bot.blockAt(cell)?.stateId;
      scaffolds.expect(fx, fy, fz, scaffoldName);
      if (!(await placeUnderFeet(bot, cell, item, token)) && ++misses > 2) break;
      // whatever went in is temporary, unless the build wants exactly that here
      const now = bot.blockAt(cell);
      if (now?.boundingBox === "block" && now.stateId !== before && (now.name === scaffoldName || scaffolds.plannedName(fx, fy, fz) !== now.name)) scaffolds.record(fx, fy, fz, now.name);
      // down on the new block
      for (let i = 0; i < 14 && !bot.entity.onGround; i++) await nextTick(bot);
    } catch (e) {
      if (token.cancelled) throw e;
      break;
    }
  }
}
