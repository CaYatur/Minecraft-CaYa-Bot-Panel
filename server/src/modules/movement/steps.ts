import { awaitsDoor, isClickingDoor } from "./doors";
import type { Bot } from "mineflayer";
import type { goals } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { handUser } from "../../core/hand";
import { isAirborne, isParkourLocked } from "./parkour";

/**
 * The route finder's walker stands still for three and a half seconds when it cannot make the next
 * step, plans again, and often gets the same step again. Here the known reasons for that are put
 * right, and for the unknown ones a step that does not work is noticed at once and left out of the
 * next plan.
 */

/** `hash` names the cell the route finder means; x, y and z are the point its walker aims at. */
interface Step {
  x: number;
  y: number;
  z: number;
  hash: string;
  toBreak: unknown[];
  toPlace: Placing[];
  parkour?: boolean;
}
/** A block put down against the one at x, y, z; `jump`: under the bot, as it jumps. */
interface Placing {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  jump?: boolean;
  useOne?: boolean;
}
interface Found {
  status?: string;
  path?: Step[];
  /** the path before the walker cut off what it believes to be behind the bot, and the cell it begins at */
  whole?: Step[];
  start?: string;
}
type Look = (x: number, y: number, z: number) => { name: string; boundingBox?: string } | null | undefined;

/** What a jump gains in height. */
const JUMP = 1.25;
/** The bot's own. */
const HEIGHT = 1.8;

const cellOf = (hash: string) => hash.split(",").map(Number) as [number, number, number];

/** A fall in the wrong place that does no harm. */
const SOFT_FALL = 3;

/**
 * The walker begins a new path at the step nearest to the bot, or at the one after it when it takes
 * the bot to be in between. In the middle of a jump onto a block that was the step after the block,
 * two blocks up: the bot fell back and stood there. On top of a cliff it was a step behind the
 * landing, as soon as that one lay higher: the bot fell beside the water it was meant to land in.
 * `ground`: the height the bot stands at or jumped from.
 */
export function putBackSteps(path: Step[], whole: Step[], ground: number, inAir: boolean): void {
  const next = path[0];
  if (!next) return;
  let i = whole.indexOf(next);
  const high = (s: Step) => s.y - ground > JUMP;
  const low = (s: Step) => ground - s.y > (inAir ? SOFT_FALL : 1);
  if (high(next)) {
    const before = whole[i - 1];
    if (before && !high(before) && !before.toBreak.length && !before.toPlace.length) path.unshift(before);
  } else if (low(next)) {
    while (i > 0 && low(whole[i - 1]!)) path.unshift(whole[--i]!);
  }
}

/**
 * It cut off the step back, too, that makes room for a block: the way up a wall puts a block where the
 * bot stands, from the cell behind it. The server refused that block, and the next plan was the same.
 */
export function putBackRoom(path: Step[], whole: Step[], at: Vec3): void {
  const next = path[0];
  const before = next && whole[whole.indexOf(next) - 1];
  if (!before || before.toBreak.length || before.toPlace.length) return;
  const inside = (b: Placing) => {
    const y = b.y + b.dy;
    return !b.jump && !b.useOne && Math.floor(at.x) === b.x + b.dx && Math.floor(at.z) === b.z + b.dz && at.y < y + 1 && at.y + HEIGHT > y;
  };
  if (next.toPlace.some(inside)) path.unshift(before);
}

/**
 * The walker aims at the top of a ladder's cell, but in vines a block or more below it, and let go of
 * them before the bot was as high as the way out.
 */
export function aimInVines(path: Step[], at: Look): void {
  path.forEach((s, i) => {
    const [x, y, z] = cellOf(s.hash);
    if (s.y >= y || at(x, y, z)?.name !== "vine") return;
    const next = path[i + 1];
    s.y = next && cellOf(next.hash)[1] < y ? y : y + 1;
  });
}

/**
 * From the first step with something to dig or to build on, the walker leaves the steps at the corner of their
 * cells. After the block was out of the way the bot walked to that corner, and at an edge it came down beside
 * the ledge it was meant to drop to.
 */
export function aimAtMiddles(path: Step[]): void {
  for (const s of path) {
    if (!Number.isInteger(s.x) || !Number.isInteger(s.z)) continue;
    s.x += 0.5;
    s.z += 0.5;
  }
}

/** Resets that leave the keys as they are. */
const KEYS_STAY: ReadonlySet<string> = new Set(["block_updated", "chunk_loaded", "goal_moved"]);

/** Vines with a block behind them, as far as climbing goes: the ones that hang in the air sway the bot about. */
export function vinesOnWall(at: Look, x: number, y: number, z: number): boolean {
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => at(x + dx!, y, z + dz!)?.boundingBox === "block");
}

/** Steps that did not work, by bot: "from>to" and until when to plan without them. */
const failed = new WeakMap<Bot, Map<string, number>>();
const LEAVE_OUT_MS = 30_000;

/** For the route finder's list of steps from a cell. */
export function leaveOutFailed(bot: Bot, from: unknown, steps: unknown[]): void {
  const out = failed.get(bot);
  if (!out?.size) return;
  const now = Date.now();
  for (let i = steps.length - 1; i >= 0; i--) {
    if ((out.get(`${(from as Step).hash}>${(steps[i] as Step).hash}`) ?? 0) > now) steps.splice(i, 1);
  }
}

/** Nobody falls through the slab he stands on: the finder looks only at the block under its cell. */
export function pruneThroughFloor(m: { getBlock(n: Vec3, dx: number, dy: number, dz: number): { physical?: boolean; climbable?: boolean; openable?: boolean } }, from: unknown, steps: unknown[]): void {
  const { x, y, z } = from as Vec3;
  if (!(steps as Step[]).some((s) => s.x === x && s.z === z && s.y < y)) return;
  const own = m.getBlock(from as Vec3, 0, 0, 0);
  if (!own.physical || own.climbable || own.openable) return;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i] as Step;
    if (s.x === x && s.z === z && s.y < y) steps.splice(i, 1);
  }
}

interface Node {
  data: Step;
  parent: Node | null;
}
let keeping = false;
function keepWholePaths(): void {
  if (keeping) return;
  keeping = true;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const AStar = require("mineflayer-pathfinder/lib/astar") as { prototype: { makeResult(status: string, node: Node): Found } };
  const make = AStar.prototype.makeResult;
  AStar.prototype.makeResult = function (status, node) {
    const found = make.call(this, status, node);
    // The walker moves the steps to the point it aims at. A search that takes several turns handed out the
    // same ones each time, and the cells on ladders went up by one, others down by one, with every turn.
    found.path = found.path?.map((s) => Object.assign(Object.create(Object.getPrototypeOf(s) as object) as Step, s));
    found.whole = found.path?.slice();
    let first = node;
    while (first.parent) first = first.parent;
    found.start = first.data.hash;
    return found;
  };
}

/** Steps of the game without any movement, or without getting away from a place, until a step counts as failed. */
const STILL = 10;
const STILL_AT_JUMP = 24; // the jump assist has its turn first
const NOWHERE = 30;
/** The same for a step with something to dig or to build first, while nobody does either: the walker waits without end. */
const NOT_DIGGING = 30;
const NOT_BUILDING = 80;
/** At a door or in a web it may take longer, but not for ever. */
const AT_DOOR = 120;
/** Blocks refused in a row for the same step until it is left out, too. */
const REFUSALS = 6;
/** What counts as the same place: hopping, or bobbing in vines, is getting nowhere too. */
const samePlace = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z) < 0.4 && Math.abs(a.y - b.y) < 0.9;

const guarded = new WeakSet<Bot>();

export function installStepGuard(instance: BotInstance): void {
  const bot = instance.bot;
  if (!bot || guarded.has(bot)) return;
  guarded.add(bot);
  keepWholePaths();
  const at: Look = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
  const leftOut = new Map<string, number>();
  failed.set(bot, leftOut);
  /** steps the bot did not make although it was not where the step begins */
  const missed = new Map<string, number>();
  let path: Step[] = [];
  let whole: Step[] = [];
  let start = "";
  let ground = 0;
  let next = "";
  let last = new Vec3(0, 0, 0);
  let place = last;
  let still = 0;
  let ticks = 0;
  let work = "";
  let idle = 0;
  let door = 0;

  bot.on("path_update" as never, ((r: Found) => {
    path = r.path ?? [];
    whole = r.whole ?? [];
    start = r.start ?? "";
    if (bot.entity) {
      putBackSteps(path, whole, ground, isAirborne(bot));
      putBackRoom(path, whole, bot.entity.position);
    }
    aimInVines(path, at);
    aimAtMiddles(path);
    // no way without the steps that did not work: better try them again
    if (r.status === "noPath" || r.status === "timeout") leftOut.clear();
  }) as never);
  // A block that is refused for reasons the walker does not know: it tried again twenty times a second.
  let refused = { edge: "", times: 0 };
  bot.on("path_reset" as never, ((why: string) => {
    // It creeps out backwards to build a bridge. With a new plan that builds nothing there, the key stayed down
    // and the bot walked off the end.
    if (KEYS_STAY.has(why) && bot.getControlState("back") && !isParkourLocked(bot)) bot.setControlState("back", false);
    const step = path[0];
    if (why !== "place_error" || !step) return;
    const i = whole.indexOf(step);
    const edge = `${i > 0 ? whole[i - 1]!.hash : start}>${step.hash}`;
    refused = { edge, times: refused.edge === edge ? refused.times + 1 : 1 };
    if (refused.times < REFUSALS) return;
    refused = { edge: "", times: 0 };
    leftOut.set(edge, Date.now() + LEAVE_OUT_MS);
  }) as never);
  const over = () => {
    path = [];
  };
  for (const ev of ["path_reset", "path_stop", "goal_updated", "goal_reached"]) bot.on(ev as never, over as never);

  const cannot = (step: Step) => {
    const i = whole.indexOf(step);
    const from = i > 0 ? whole[i - 1]!.hash : start;
    const [x, , z] = from ? cellOf(from) : [NaN, 0, NaN];
    const p = bot.entity.position;
    const edge = `${from}>${step.hash}`;
    const now = Date.now();
    // Somewhere else than the step begins (it slipped off, or was pushed): a new plan from there.
    // Only when that happens again is the step itself to blame.
    const here = Math.abs(p.x - x - 0.5) < 0.8 && Math.abs(p.z - z - 0.5) < 0.8;
    if (here || now - (missed.get(edge) ?? 0) < 60_000) leftOut.set(edge, now + LEAVE_OUT_MS);
    else missed.set(edge, now);
    instance.getLogger().debug("Step", `cannot get from ${from} to ${step.hash} — ${leftOut.has(edge) ? "planning without it" : "planning again"}`);
    const goal = bot.pathfinder.goal as (goals.Goal & { entity?: unknown }) | null;
    if (goal) bot.pathfinder.setGoal(goal, goal.entity !== undefined);
  };

  bot.on("physicsTick", () => {
    const e = bot.entity as (typeof bot.entity & { isInWater?: boolean }) | undefined;
    if (!e) return;
    const p = e.position;
    if (!isAirborne(bot)) ground = p.y;
    const step = path[0];
    const pf = bot.pathfinder as unknown as { goal: unknown; isMining(): boolean; isBuilding(): boolean };
    const moved = p.distanceTo(last);
    last = p.clone();
    if (moved >= 0.01) still = 0;
    if (!samePlace(last, place)) {
      place = last;
      ticks = 0;
    }
    // it stands there to place a block of its build, the way is all right
    if (handUser(bot) === "build") {
      still = ticks = idle = 0;
      return;
    }
    const busy = pf.isMining() || pf.isBuilding();
    if (!pf.goal || step?.toBreak.length || step?.toPlace.length || busy || isParkourLocked(bot)) {
      still = 0;
      ticks = 0;
      const now = `${step?.hash} ${step?.toBreak.length} ${step?.toPlace.length}`;
      if (now !== work || !pf.goal || bot.targetDigBlock || isParkourLocked(bot)) idle = 0;
      else if (busy || !isAirborne(bot)) idle++;
      work = now;
      if (!step || idle < (busy ? NOT_BUILDING : NOT_DIGGING)) return;
      idle = 0;
      cannot(step);
      return;
    }
    // Still searching. Whoever follows somebody has a new plan every second and is no further for that.
    if (!step) return;
    if (step.hash !== next) still = door = 0;
    next = step.hash;
    // a hatch or door was clicked and the server has not answered: the step begins when it is open
    if (door < AT_DOOR && (isClickingDoor(bot) || awaitsDoor(bot).length)) {
      door++;
      still = ticks = 0;
      return;
    }
    if (moved < 0.01) still++;
    if (!step.parkour) ticks++;
    if (still < (step.parkour ? STILL_AT_JUMP : STILL) && ticks < NOWHERE) return;
    if (isAirborne(bot) || (Math.max(still, ticks) < AT_DOOR && slowOrShut(at, p, step))) return;
    still = 0;
    ticks = 0;
    cannot(step);
  });
}

/** Steps of the game without a goal and without a hand on the bot, until its task sets the goal again. */
const LEFT_ALONE = 10;
const STEERING = ["forward", "back", "left", "right", "sneak"] as const;

/**
 * Whoever saves the bot from drowning, fire or a fall takes the goal away when it is done, and that
 * may be the goal of a task begun meanwhile. The bot stood there for ten seconds, until the watch of
 * the task noticed. `again` sets the goal; `busy`: somebody has a reason to hold the bot.
 * Returns what ends it.
 */
export function keepGoal(bot: Bot, again: () => void, busy: () => boolean): () => void {
  let alone = 0;
  const tick = () => {
    const held = bot.pathfinder.goal || isParkourLocked(bot) || isAirborne(bot) || STEERING.some((key) => bot.getControlState(key)) || busy();
    alone = held ? 0 : alone + 1;
    if (alone < LEFT_ALONE) return;
    alone = 0;
    again();
  };
  bot.on("physicsTick", tick);
  return () => bot.removeListener("physicsTick", tick);
}

/** A door that is being opened, or a web to wade through: waiting there is no fault of the step. */
function slowOrShut(at: Look, p: Vec3, step: Step): boolean {
  for (const [x, y, z] of [[p.x, p.y, p.z], [step.x, step.y, step.z]] as const) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = 0; dy <= 1; dy++) {
          const name = at(Math.floor(x) + dx, Math.floor(y) + dy, Math.floor(z) + dz)?.name ?? "";
          if (name.endsWith("_door") || name.endsWith("fence_gate") || name === "cobweb") return true;
        }
      }
    }
  }
  return false;
}
