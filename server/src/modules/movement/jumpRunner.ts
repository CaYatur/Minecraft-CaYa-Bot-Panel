import type { Bot } from "mineflayer";
import type { goals, Movements } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { isTokenAborted, type TaskToken } from "../../core/TaskQueue";
import { fallOf, Floors, FREE_FALL, isRefused, JumpRouter, leapKey, refuse, safeFall, type Floor } from "./jumpRoute";
import { canSprint, JumpSolver, rulesOfEngine, slowOnSoftGround, Terrain, type JumpInput, type JumpPlan, type Moving, type Point } from "./jumpSolver";
import { brake, handoffToManualControl, isBraking, lockParkour, parkourFromMovement, unlockParkour, yieldFallToMlg } from "./parkour";

/**
 * Takes the jumps planned by jumpSolver.ts with the real bot: walk to the exact start spot,
 * stand still, fit the plan to where the bot really stands, then press the planned keys
 * tick by tick.
 */

export interface RunnerHooks {
  /** true ends the manoeuvre at the next tick */
  cancelled(): boolean;
}

const KEYS = ["forward", "back", "left", "right", "jump", "sprint", "sneak"] as const;

function press(bot: Bot, k: JumpInput | null): void {
  if (k && Math.abs(k.yaw - bot.entity.yaw) > 1e-9) void bot.look(k.yaw, bot.entity.pitch, true);
  for (const key of KEYS) {
    const want = key === "left" || key === "right" ? false : Boolean(k?.[key]);
    if (bot.getControlState(key) !== want) bot.setControlState(key, want);
  }
  // a press that somebody else let go of again still counts in the next tick
  if (!k?.jump) (bot as unknown as { jumpQueued: boolean }).jumpQueued = false;
}

/** Calls `each` after every physics tick until it says it is done. */
function onTicks(bot: Bot, hooks: RunnerHooks, maxTicks: number, each: (tick: number) => boolean): Promise<"done" | "stopped" | "late"> {
  return new Promise((resolve) => {
    let n = 0;
    const end = (why: "done" | "stopped" | "late") => {
      bot.removeListener("physicsTick", onTick);
      bot.removeListener("end", onEnd);
      clearTimeout(timer);
      resolve(why);
    };
    const onEnd = () => end("stopped");
    const onTick = () => {
      if (!bot.entity || hooks.cancelled()) return end("stopped");
      if (each(n++)) return end("done");
      if (n >= maxTicks) end("late");
    };
    const timer = setTimeout(() => end("late"), maxTicks * 60 + 2000);
    bot.on("physicsTick", onTick);
    bot.once("end", onEnd);
  });
}

/** Soul sand and slime hold a walking player back; where the engine leaves that out it has to be helped. */
function groundHelper(bot: Bot, terrain: Terrain): () => void {
  if (rulesOfEngine(bot).slowsOnSoftGround) return () => {};
  let vy = bot.entity.velocity.y;
  return () => {
    const e = bot.entity;
    slowOnSoftGround(terrain.getBlock, { pos: e.position, vel: e.velocity, onGround: e.onGround, sneak: bot.getControlState("sneak") }, vy);
    vy = e.velocity.y;
  };
}

const now = (bot: Bot) => ({ pos: bot.entity.position, vel: bot.entity.velocity, yaw: bot.entity.yaw });
const slow = (bot: Bot) => Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) < 0.003;

/** Does the bot stand? On slime its feet touch the ground only every other tick. */
function stands(bot: Bot): boolean {
  const { onGround, position, velocity } = bot.entity;
  if (onGround) return true;
  if (Math.abs(velocity.y) > 0.1) return false;
  const body = [-0.3, 0, 0.3];
  return body.some((x) => body.some((z) => bot.blockAt(position.offset(x, -0.2, z), false)?.name === "slime_block"));
}

/** Walk to a spot on this platform and stand there, `close` enough. Returns how far off it ended. */
export async function standAt(bot: Bot, solver: JumpSolver, to: Point, hooks: RunnerHooks, close = 0.004): Promise<number> {
  press(bot, null);
  let quiet = 0;
  let idle = 0;
  let last = bot.entity.position.clone();
  const help = groundHelper(bot, solver.terrain);
  const why = await onTicks(bot, hooks, 200, () => {
    help();
    const moved = bot.entity.position.distanceTo(last);
    last = bot.entity.position.clone();
    if (!bot.entity.onGround) {
      if (hangs(bot, solver.terrain)) press(bot, null), idle++;
      return idle >= 10;
    }
    const crouched = bot.getControlState("sneak");
    // Where vines reach down to the ground, who crouches holds on to them and does not stand any more.
    const upright = [0, 0.25, 0.5, 0.75, 1].some((part) => solver.terrain.hangs(last.x + (to.x - last.x) * part, part < 1 ? last.y : to.y, last.z + (to.z - last.z) * part)) && !slidesOff(bot);
    const k = solver.approach(now(bot), to, close, crouched, upright);
    if (k) {
      quiet = 0;
      // something is in the way that the plan does not know of
      idle = moved < 0.001 ? idle + 1 : 0;
      if (idle >= 10) return true;
      // The game slows a walk down from the tick after the crouch key only: go down in a tick without a step.
      press(bot, k.sneak === crouched ? k : { ...k, forward: false });
      return false;
    }
    press(bot, { yaw: bot.entity.yaw, forward: false, back: false, sprint: false, jump: false, sneak: !upright });
    return slow(bot) && ++quiet >= 2;
  });
  if (why === "stopped") return Infinity;
  // held back at the edge of ice on the way: getting up with that speed would take it over
  if (slidesOff(bot)) {
    cling(bot);
    await onTicks(bot, hooks, 60, () => slow(bot));
  }
  // stand up before the run: getting up and sprinting off in one tick is no player's move
  press(bot, null);
  await onTicks(bot, hooks, 3, (t) => t >= 2);
  const p = bot.entity?.position;
  return p ? Math.hypot(p.x - to.x, p.z - to.z) : Infinity;
}

/** Does the bot stand on something and slide off it when nobody touches the keys? */
export function slidesOff(bot: Bot): boolean {
  const { x, z } = bot.entity.velocity;
  return bot.entity.onGround && Boolean(x || z) && new JumpSolver(bot, bot.entity.position).slidesOff(now(bot));
}

/** Take the keys from pathfinder and come to a stand, crouched where the bot would slide off (out of a run on ice). */
export async function halt(bot: Bot, hooks: RunnerHooks): Promise<void> {
  // (asked before the stop: that lets go of the crouch, and the speed may be gone for a moment)
  const over = slidesOff(bot);
  clearPath(bot);
  if (over) cling(bot);
  await onTicks(bot, hooks, 60, () => {
    if (!bot.entity.onGround) return false;
    if (!slow(bot) && !bot.getControlState("sneak") && slidesOff(bot)) cling(bot);
    return slow(bot) && !bot.usingHeldItem; // eating slows it down
  });
  await handoffToManualControl(bot, 40);
}

/** Nobody can sprint while eating, where the server checks that: a meal under way ends before a jump is planned. */
export async function finishMeal(bot: Bot, cancelled: () => boolean): Promise<void> {
  if (bot.usingHeldItem && !canSprint(bot)) await onTicks(bot, { cancelled }, 45, () => !bot.usingHeldItem || canSprint(bot));
}

/** Crouching stops the slide down a ladder, or over an edge. */
function cling(bot: Bot): void {
  press(bot, { yaw: bot.entity.yaw, forward: false, back: false, sprint: false, jump: false, sneak: true });
}

/** Is the bot hanging on a ladder or in vines? */
const hangs = (bot: Bot, terrain: Terrain) => !bot.entity.onGround && terrain.hangs(bot.entity.position.x, bot.entity.position.y, bot.entity.position.z);

/** Climb or slide to this cell of the ladder the bot is on and hang there. False when it slipped off. */
async function hangAt(bot: Bot, terrain: Terrain, cell: Floor, hooks: RunnerHooks): Promise<boolean> {
  const want = cell.y + 0.2;
  let quiet = 0;
  const why = await onTicks(bot, hooks, 120, () => {
    const p = bot.entity.position;
    if (!hangs(bot, terrain) && !(bot.entity.onGround && terrain.hangs(p.x, p.y, p.z))) return true;
    const up = p.y < want - 0.1;
    const down = p.y > want + 0.35;
    press(bot, { yaw: bot.entity.yaw, forward: false, back: false, sprint: false, jump: up, sneak: !up && !down });
    quiet = up || down || !slow(bot) || Math.abs(bot.entity.velocity.y) > 0.1 ? 0 : quiet + 1;
    return quiet >= 2;
  });
  return why === "done" && quiet >= 2;
}

export interface PlayResult {
  landed: boolean;
  /** largest distance between the plan and the game, in blocks */
  drift: number;
  tick: number;
}

/** Press the planned keys. Stops as soon as the game goes another way than the plan. `hold`: stay crouched at the end. */
export async function playPlan(bot: Bot, plan: JumpPlan, solver: JumpSolver, hooks: RunnerHooks, hold = false): Promise<PlayResult> {
  let drift = 0;
  let at = 0;
  let off = false;
  const help = groundHelper(bot, solver.terrain);
  // On slime the plan begins with a tick on the ground. The key goes down in that very tick:
  // on a busy computer the game's ticks come in bursts, and after a wait it is the next one.
  let begun = bot.entity.onGround || !stands(bot);
  if (begun) press(bot, plan.inputs[0]!);
  const why = await onTicks(bot, hooks, plan.inputs.length + 4, () => {
    help();
    if (!begun) {
      begun = bot.entity.onGround;
      if (begun) press(bot, plan.inputs[0]!);
      return false;
    }
    const t = at;
    const want = plan.path[t]!;
    const p = bot.entity.position;
    drift = Math.max(drift, Math.hypot(p.x - want.x, p.y - want.y, p.z - want.z));
    if (drift > 0.08) {
      // the server stops a bot that its fall hurt: it stands on the landing all the same
      off = t < plan.landTick || !bot.entity.onGround || Math.abs(p.y - plan.end.y) > 0.01;
      return true;
    }
    const next = plan.inputs[t + 1];
    if (!next) return true;
    press(bot, next);
    at++;
    return false;
  });
  const landed = why === "done" && !off;
  if (landed && hold) cling(bot);
  else press(bot, null);
  return { landed, drift, tick: at };
}

/** Searches of all bots that wait for their next slice of time. */
const waiting: Array<() => void> = [];

function serve(): void {
  waiting.shift()!(); // its slice runs right after this call
  if (waiting.length) setImmediate(serve);
}

/** One slice in each round of the event loop: several bots that think at once must not hold up the steps of the game. */
function nextSlice(): Promise<void> {
  return new Promise((go) => {
    waiting.push(go);
    if (waiting.length === 1) setImmediate(serve);
  });
}

/** Run a search to its end, letting other work in between slices. */
export async function think<T>(work: Generator<void, T | null, void>, cancelled: () => boolean): Promise<T | null> {
  let since = performance.now();
  for (;;) {
    const r = work.next();
    if (r.done) return r.value;
    if (cancelled()) return null;
    if (performance.now() - since < 8) continue;
    await nextSlice();
    since = performance.now();
  }
}

/** Walking between jumps is pathfinder's work; the caller knows how to set it up. */
export interface TravelHooks {
  /** walking moves without jumps, digging or placing, set on pathfinder */
  walkingMoves(): Movements;
  walkTo(cell: Point): Promise<void>;
  report?(label: string): void;
  /** false: the target moved on, stop after the current leg */
  stillWanted?(): boolean;
}

/** A plan with less to spare only works from some of the spots a few millimetres round its start (see JumpSolver.solve). */
const STEADY = 0.015;

/** When a bot last came down from a fall that costs health. */
const lastFall = new WeakMap<Bot, number>();

/**
 * Take one jump between two floors. "none": there is no such jump, the bot has not moved.
 * "stuck": the start spot could not be reached. "missed": it jumped and came down elsewhere.
 */
async function leap(
  instance: BotInstance,
  from: Floor,
  to: Floor,
  terrain: Terrain,
  token: TaskToken,
  walkTo: ((cell: Point) => Promise<void>) | null
): Promise<"landed" | "missed" | "stuck" | "none"> {
  const bot = instance.bot!;
  const log = instance.getLogger();
  const epoch = instance.controlEpoch;
  let teleported = false;
  const onTeleport = () => {
    teleported = true;
  };
  let over = false;
  // once called off it stays so: no plan then does not mean that there is none
  const cancelled = () => (over ||= isTokenAborted(token) || teleported || instance.controlEpoch !== epoch || instance.status !== "online" || !bot.entity);
  const owns = lockParkour(bot); // the caller may hold the keys already
  bot.on("caya_teleported" as never, onTeleport as never);
  let moved = false;
  const hanging = from.rungs !== undefined;
  const grab = to.rungs !== undefined;
  const fall = fallOf(from, to);
  try {
    if (hanging) await handoffToManualControl(bot, 40);
    else await halt(bot, { cancelled });
    const a = { x: from.cx, y: from.h, z: from.cz };
    const b = { x: to.cx, y: to.h, z: to.cz };
    for (let attempt = 0; attempt < 3 && !cancelled(); attempt++) {
      const t0 = performance.now();
      if (hanging) {
        if (!(await hangAt(bot, terrain, from, { cancelled }))) return cancelled() ? "missed" : "stuck";
      } else if (attempt) await halt(bot, { cancelled });
      if (cancelled()) return "missed";
      // straight from here when that works well enough, else from the best spot of the platform;
      // after standing on that spot went wrong once, any way from here will do
      let solver = new JumpSolver(bot, a, terrain);
      let gaveUp = false;
      let plan = await think(solver.solve(a, b, { from: { ...bot.entity.position }, yaw: bot.entity.yaw, effort: attempt ? 4 : 1, hanging, grab }), cancelled);
      if (!plan || (plan.margin < 0.08 && !hanging && !attempt)) {
        for (const effort of hanging ? [4] : [1, 4]) {
          const other = new JumpSolver(bot, a, terrain);
          const start = hanging ? { from: { ...bot.entity.position }, hanging } : { near: { ...bot.entity.position } };
          const better = await think(other.solve(a, b, { ...start, yaw: bot.entity.yaw, effort, grab }), cancelled);
          gaveUp = other.gaveUp;
          if (better && (!plan || better.margin > plan.margin + 0.02 || (plan.margin < STEADY && better.margin >= STEADY))) {
            plan = better;
            solver = other;
          }
          if (plan && plan.margin >= STEADY) break;
        }
      }
      if (cancelled()) return "missed";
      if (!plan) {
        log.debug("Planned jump", `no way from ${a.x},${a.y},${a.z} to ${b.x},${b.y},${b.z}`);
        if (moved) return "stuck";
        refuse(bot, terrain, from, to, 4, gaveUp);
        return "none";
      }
      moved = true;
      const t1 = performance.now();
      const p = bot.entity.position;
      const away = Math.hypot(plan.start.x - p.x, plan.start.z - p.z);
      if (away > 1.4) {
        // a run-up far back on the platform: walk there first
        const cell = nearestStand(terrain, plan.start);
        if (cell && walkTo) {
          try {
            await walkTo(cell);
          } catch {
            /* the careful walk below may still get there */
          }
          await halt(bot, { cancelled });
        }
        if (cancelled()) return "missed";
      }
      // an easy jump is fitted to wherever the bot ends up standing, a tight one needs the exact spot
      const close = plan.margin > 0.15 ? 0.06 : plan.margin > 0.08 ? 0.02 : 0.004;
      const off = !hanging && Math.hypot(plan.start.x - bot.entity.position.x, plan.start.z - bot.entity.position.z) > 0.002 ? await standAt(bot, solver, plan.start, { cancelled }, close) : 0;
      if (cancelled()) return "missed";
      if (fall > FREE_FALL) {
        // what the last fall cost is known a moment later, and something may have hurt the bot since the search
        await onTicks(bot, { cancelled }, 20, () => performance.now() - (lastFall.get(bot) ?? -Infinity) > 1000);
        if (cancelled()) return "missed";
        if (fall > safeFall(bot.health)) {
          log.debug("Planned jump", `a fall of ${fall.toFixed(1)} is too much with ${bot.health} health`);
          return "stuck";
        }
      }
      const t2 = performance.now();
      const fitted = off < 0.1 && Math.abs(bot.entity.position.y - plan.start.y) < 0.05 ? solver.refit(plan, { ...bot.entity.position }, bot.entity.yaw) : null;
      if (!fitted) {
        log.debug("Planned jump", `stood ${off.toFixed(3)} off the start, planning again`);
        continue;
      }
      const ran = await playPlan(bot, fitted, solver, { cancelled }, grab);
      if (fall > FREE_FALL) lastFall.set(bot, performance.now());
      const times = `plan ${Math.round(t1 - t0)} ms, start ${Math.round(t2 - t1)} ms, margin ${fitted.margin.toFixed(3)}`;
      if (ran.landed) {
        log.info("Planned jump", `${a.x},${a.y},${a.z} -> ${b.x},${b.y},${b.z} landed (${times})`);
        return "landed";
      }
      if (cancelled()) return "missed";
      const q = bot.entity.position;
      log.info("Planned jump", `${a.x},${a.y},${a.z} -> ${b.x},${b.y},${b.z} went ${ran.drift.toFixed(2)} off the plan in tick ${ran.tick}/${fitted.inputs.length} at ${q.x.toFixed(2)},${q.y.toFixed(2)},${q.z.toFixed(2)}`);
      if (!bot.entity.onGround && !hangs(bot, terrain)) {
        if (owns) unlockParkour(bot); // a fall is the fall guard's
        await yieldFallToMlg(instance, bot, token);
      }
      return "missed";
    }
    return "stuck";
  } finally {
    bot.removeListener("caya_teleported" as never, onTeleport as never);
    if (owns) unlockParkour(bot);
  }
}

/** No pathfinder goal may press keys while the bot hangs on. */
function clearPath(bot: Bot): void {
  try {
    bot.pathfinder.setGoal(null);
  } catch {
    /* it had none */
  }
}

/** Pathfinder's cell for the ground under a spot. */
function nearestStand(terrain: Terrain, p: Point): Point | null {
  let best: Point | null = null;
  let least = Infinity;
  for (const s of terrain.platform(p, 1)) {
    if (Math.abs(s.h - p.y) > 0.6) continue;
    const d = Math.hypot(s.cx + 0.5 - p.x, s.cz + 0.5 - p.z);
    if (d < least) {
      least = d;
      best = { x: s.cx, y: Math.ceil(s.h - 0.1), z: s.cz };
    }
  }
  return best;
}

/** After the last jump the bot may stand on the very edge: step back onto the block pathfinder plans from. */
async function stepOntoFloor(bot: Bot, terrain: Terrain, f: Floor, cancelled: () => boolean): Promise<void> {
  const p = bot.entity?.position;
  if (!p) return;
  const inset = (a: number, b: number) => Math.min(0.2, (b - a) / 2);
  const x = Math.min(f.x1 - inset(f.x0, f.x1), Math.max(f.x0 + inset(f.x0, f.x1), p.x));
  const z = Math.min(f.z1 - inset(f.z0, f.z1), Math.max(f.z0 + inset(f.z0, f.z1), p.z));
  if (Math.hypot(x - p.x, z - p.z) < 0.02) return;
  if (terrain.tops(Math.floor(p.x), Math.floor(p.y + 1e-6), Math.floor(p.z)).some((s) => Math.abs(s.h - p.y) < 0.01)) return; // over another block of it
  await standAt(bot, new JumpSolver(bot, p, terrain), { x, y: p.y, z }, { cancelled });
}

/**
 * One planned jump to a landing the straight sprint jump does not reach, also from a ladder
 * the bot hangs on. "none" when there is no such jump from here, null when it was not looked for
 * (nothing was done then), else whether the bot landed. On a ladder it stays crouched afterwards,
 * holding on.
 */
export async function takePlannedJump(instance: BotInstance, landing: Point, token: TaskToken): Promise<boolean | "none" | null> {
  const bot = instance.bot;
  if (!bot?.entity || instance.status !== "online") return null;
  const cfg = jumpSettings(instance);
  if (!cfg || !canSprint(bot)) return null;
  const floors = new Floors(bot);
  const from = stands(bot) ? floors.floorUnder(bot.entity.position) : hangs(bot, floors.terrain) ? floors.placeUnder(bot.entity.position) : null;
  const cell = [Math.floor(landing.x), Math.floor(landing.y), Math.floor(landing.z)] as const;
  // (the older jump names a slab by the cell it is in)
  const half = floors.floorAt(cell[0], cell[1] + 1, cell[2]);
  // from a ladder also onto the next one; pathfinder means the cell above its top rung at times
  const to = floors.floorAt(...cell) ?? (half && half.h < cell[1] + 1 ? half : null) ?? (from?.rungs ? (floors.rungAt(...cell) ?? floors.rungAt(cell[0], cell[1] - 1, cell[2])) : null);
  if (!from || !to || fallOf(from, to) > safeFall(bot.health)) return null;
  if (isRefused(bot, floors.terrain, from, to, 4)) return "none";
  const r = await leap(instance, from, to, floors.terrain, token, null);
  if (r === "none") return r;
  if (r === "landed" && !to.rungs) await stepOntoFloor(bot, floors.terrain, to, () => isTokenAborted(token) || instance.status !== "online" || !bot.entity);
  return r === "landed";
}

/** Is this landing farther away than any player can jump? */
export function outOfReach(bot: Bot, landing: Point): boolean {
  if (!bot.entity || !stands(bot)) return false;
  const p = bot.entity.position;
  return new JumpSolver(bot, p).outOfReach({ x: p.x, y: p.y + 1e-3, z: p.z }, { x: Math.floor(landing.x), y: Math.floor(landing.y), z: Math.floor(landing.z) });
}

/**
 * Pathfinder counts a cell as reached while still flying over it, so a jump out of a fast run may
 * carry past a narrow landing. Called in the tick it presses jump, or lets go of the keys in the
 * air: when that would miss the landing, take over from this very tick with a flight that hits it.
 * `over`: there is no way on from the landing any more, so it is not enough to touch it in passing.
 * `stays`: it has to stop there, and nothing takes its speed away.
 * Null when its own jump is fine or there is no better one; nothing was done then.
 */
export function saveJump(instance: BotInstance, landing: Point, next: Point | undefined, over = false, stays = false): Promise<boolean> | null {
  const bot = instance.bot;
  if (!bot?.entity || instance.status !== "online" || instance.config.movement.allowSprint === false || !canSprint(bot)) return null;
  const e = bot.entity;
  const flying = !e.onGround;
  const from: Moving = { pos: { ...e.position }, vel: { ...e.velocity }, yaw: e.yaw, onGround: e.onGround };
  const solver = new JumpSolver(bot, e.position);
  const pads = solver.terrain.platform({ x: landing.x, y: landing.y + 1e-3, z: landing.z }, 2);
  if (!pads.length) return null;
  const good = (p: Point | null) => p !== null && p.y > landing.y - 0.6 && Math.hypot(p.x - landing.x, p.z - landing.z) < 3 && (!stays || solver.terrain.carries(p.x, p.y, p.z, 0.02));
  const keys = { jump: !flying, sprint: bot.getControlState("sprint") };
  // in the air pathfinder has already let go of the keys; on the ground either may happen
  if (!over && good(solver.comesDown(from, landing, keys, true, next))) return null;
  if (!over && !flying && good(solver.comesDown(from, landing, keys, false, next))) return null;
  const t0 = performance.now();
  const plan = solver.solveMoving(from, landing);
  const name = `${Math.floor(landing.x)},${landing.y.toFixed(1)},${Math.floor(landing.z)}`;
  const log = instance.getLogger();
  if (!plan) {
    log.debug("Running jump", `to ${name} will miss, no better one (${Math.round(performance.now() - t0)} ms)`);
    return null;
  }
  if (!lockParkour(bot)) return null;
  const epoch = instance.controlEpoch;
  let teleported = false;
  const onTeleport = () => {
    teleported = true;
  };
  const cancelled = () => teleported || instance.controlEpoch !== epoch || instance.status !== "online" || !bot.entity;
  bot.on("caya_teleported" as never, onTeleport as never);
  const work = performance.now() - t0;
  clearPath(bot);
  // the press of the jump key is remembered until the next tick, also after it was let go
  (bot as unknown as { jumpQueued: boolean }).jumpQueued = false;
  return (async () => {
    try {
      const ran = await playPlan(bot, plan, solver, { cancelled });
      log.info("Running jump", `to ${name} ${flying ? "from the air" : "at the lip"} ${ran.landed ? "landed" : `went ${ran.drift.toFixed(2)} off the plan in tick ${ran.tick}/${plan.inputs.length}`} (plan ${Math.round(work)} ms, margin ${plan.margin.toFixed(3)})`);
      return ran.landed;
    } finally {
      bot.removeListener("caya_teleported" as never, onTeleport as never);
      unlockParkour(bot);
    }
  })();
}

/** The parkour settings, or null where no way with planned jumps is to be taken. */
function jumpSettings(instance: BotInstance) {
  const cfg = parkourFromMovement(instance.config.movement);
  return cfg.enabled && cfg.sprintJumps && instance.config.movement.allowSprint !== false ? cfg : null;
}

/** How long the digging on a way takes with the tools the bot has, ms. */
export function digMs(bot: Bot, way: ReadonlyArray<{ toBreak?: Point[] }>): number {
  if (bot.game?.gameMode === "creative") return 0;
  let ms = 0;
  for (const p of way.flatMap((step) => step.toBreak ?? [])) {
    const block = bot.blockAt(new Vec3(p.x, p.y, p.z), false);
    if (!block) continue;
    const tool = bot.pathfinder.bestHarvestTool(block) as { type: number; enchants?: never[] } | null | undefined;
    ms += block.digTime(tool?.type ?? null, false, false, false, tool?.enchants ?? [], bot.entity.effects as never);
  }
  return ms;
}

/** Does a way with jumps lead on from a place further along? Nothing but the answer: the bot goes on meanwhile. */
export async function jumpsLeadOn(instance: BotInstance, goal: goals.Goal, walk: Movements, from: Point, detour: number, cancelled: () => boolean): Promise<boolean> {
  const bot = instance.bot;
  const cfg = jumpSettings(instance);
  if (!bot?.entity || !cfg || !canSprint(bot)) return false;
  const maxFall = safeFall(bot.health);
  walk.maxDropDown = Math.min(walk.maxDropDown, maxFall);
  const router = new JumpRouter(bot, { walk, goal, from, detour, budgetMs: 1000, maxGap: cfg.maxGap, maxDrop: walk.maxDropDown, maxFall, cancelled });
  const t0 = performance.now();
  const route = await think(router.search(), cancelled);
  instance.getLogger().debug("Jumps instead of digging", `${route ? route.cells : "none"} (${Math.round(performance.now() - t0)} ms)`);
  return route?.legs.some((l) => l.kind === "leap") === true;
}

/**
 * Get to a goal by walking and planned jumps. False when there is no such way; the caller
 * then goes on with what it did before.
 */
export async function travelByJumps(instance: BotInstance, goal: goals.Goal, token: TaskToken, hooks: TravelHooks, budgetMs = 2000): Promise<boolean> {
  const bot = instance.bot;
  if (!bot?.entity || instance.status !== "online") return false;
  const cfg = jumpSettings(instance);
  if (!cfg) return false;
  const log = instance.getLogger();
  const epoch = instance.controlEpoch;
  const cancelled = () => isTokenAborted(token) || instance.controlEpoch !== epoch || instance.status !== "online" || !bot.entity;
  /** On a ladder: hold on while thinking, let go before pathfinder climbs. */
  const letGo = () => {
    // (one that is still coming to a stand on ice lets go by itself, in time)
    if (bot.entity && !isBraking(bot) && bot.getControlState("sneak")) bot.setControlState("sneak", false);
  };
  let moved = false;
  // a jump that cannot be started, or that went wrong twice, is not planned into the next route
  const misses = new Map<string, number>();
  const avoid = new Set<string>();
  try {
    for (let round = 0; round < 5; round++) {
      const ground = new Floors(bot).terrain;
      // Pathfinder goes on along its best guess after it said there is no way, and jumps. It is stopped
      // in the very step the bot stands: on a busy computer the next steps come before this goes on.
      const stop = () => {
        clearPath(bot);
        if (hangs(bot, ground)) cling(bot);
        else brake(bot);
      };
      const stood = await onTicks(bot, { cancelled }, 30, () => {
        if (!bot.entity.onGround && !hangs(bot, ground)) return false;
        stop();
        return true;
      });
      if (cancelled()) return false;
      if (stood !== "done") stop();
      await finishMeal(bot, cancelled);
      if (cancelled() || !canSprint(bot)) return false;
      const walk = hooks.walkingMoves();
      const maxFall = safeFall(bot.health);
      walk.maxDropDown = Math.min(walk.maxDropDown, maxFall);
      const router = new JumpRouter(bot, { walk, goal, budgetMs, maxGap: cfg.maxGap, maxDrop: walk.maxDropDown, maxFall, avoid, cancelled });
      const t0 = performance.now();
      // Usually the search is over before that matters. The longer one of a busy computer is not worth
      // it any more when the target has moved on meanwhile.
      const gone = () => performance.now() - t0 > 3 * budgetMs && hooks.stillWanted?.() === false;
      const route = await think(router.search(), () => cancelled() || gone());
      log.debug("Jump route", `${route ? route.cells : "none"} (${Math.round(performance.now() - t0)} ms)`);
      if (cancelled()) return false;
      if (gone()) return moved;
      if (!route) return false;
      const leaps = route.legs.filter((l) => l.kind === "leap").length;
      if (!leaps && !moved) return false; // walking alone does it: not our work
      let done = 0;
      let good = true;
      for (let i = 0; i < route.legs.length && good; i++) {
        const leg = route.legs[i]!;
        if (cancelled()) return false;
        if (moved && hooks.stillWanted?.() === false) return true;
        if (leg.kind === "walk") {
          const next = route.legs[i + 1];
          const p = bot.entity.position;
          // the run-up is chosen on the whole platform: no need to walk to its edge first
          if (next?.kind === "leap" && !next.from.rungs && Math.hypot(leg.to.x + 0.5 - p.x, leg.to.z + 0.5 - p.z) < 4 && Math.abs(leg.to.y - p.y) < 0.6) continue;
          letGo();
          walk.maxDropDown = Math.min(walk.maxDropDown, safeFall(bot.health));
          try {
            await hooks.walkTo(leg.to);
          } catch {
            good = false;
          }
          continue;
        }
        hooks.report?.(`parkour jump ${++done}/${leaps}`);
        moved = true;
        const result = await leap(instance, leg.from, leg.to, router.terrain, token, hooks.walkTo);
        good = result === "landed";
        if (!good) {
          const key = leapKey(leg.from, leg.to);
          const n = (misses.get(key) ?? 0) + (result === "missed" ? 1 : 2);
          misses.set(key, n);
          if (n >= 2) avoid.add(key);
        }
        if (good && !leg.to.rungs && route.legs[i + 1]?.kind !== "leap") await stepOntoFloor(bot, router.terrain, leg.to, cancelled);
      }
      if (cancelled()) return false;
      if (good) return true;
    }
    return false;
  } finally {
    letGo();
  }
}
