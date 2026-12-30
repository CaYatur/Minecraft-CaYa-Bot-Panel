import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import { Vec3 } from "vec3";
import type { CombatConfig } from "../../types";
import type { TaskToken } from "../../core/TaskQueue";
import { payForRunningBlow } from "../../core/protocolCompat";
import { bestAim, isShooter, isSwelling, keysFor, offAim, rayToBody, safeStep, standOff, wayOut } from "./tactics";
import { isPlayerEntity } from "./mobs";
import { cooldownMsForWeapon } from "./weapons";

/**
 * RealismLayer (§9 D1–D7): every melee hit MUST go through tryRealisticAttack.
 * No mineflayer-pvp; no snap aimbot; no wall hits; no infinite CPS.
 */

export function eyePos(bot: Bot): Vec3 {
  const eyeH = (bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62;
  return bot.entity.position.offset(0, eyeH, 0);
}

export function aimPoint(entity: Entity): Vec3 {
  const h = entity.height ?? 1.8;
  return entity.position.offset(0, h * 0.85, 0);
}

/** The game counts to the body, not to its middle; a little is left for what moved meanwhile. */
const REACH_MARGIN = 0.12;
/** players run and are thrown about */
const REACH_MARGIN_PLAYER = 0.22;

function reachTo(bot: Bot, entity: Entity): number {
  const eye = eyePos(bot);
  return rayToBody(eye, bestAim(eye, entity), entity);
}

export function distanceEyeToEntity(bot: Bot, entity: Entity): number {
  return eyePos(bot).distanceTo(aimPoint(entity));
}

/** D2: reach from config (default 3.0) */
export function inMeleeRange(bot: Bot, entity: Entity, reach: number): boolean {
  return reachTo(bot, entity) <= Math.max(1, reach) - (isPlayerEntity(entity) ? REACH_MARGIN_PLAYER : REACH_MARGIN);
}

/**
 * D3: voxel raycast (prismarine-world Amanatides–Woo + block.shapes).
 * Point sampling misses 0.125-thick panes (issue #8). A hit before the
 * entity means the swing is blocked.
 */
export function clearRay(bot: Bot, from: Vec3, to: Vec3): boolean {
  const dist = from.distanceTo(to);
  if (!Number.isFinite(dist)) return false; // NaN direction never ends the raycast (#44)
  if (dist < 0.12) return true;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const dir = new Vec3(dx / dist, dy / dist, dz / dist);
  const world = bot.world as unknown as {
    raycast?: (origin: Vec3, direction: Vec3, maxDistance: number) => { position?: Vec3 } | null;
  };
  if (typeof world.raycast !== "function") return true;
  try {
    const hit = world.raycast(from, dir, Math.max(0.05, dist - 0.2));
    if (!hit) return true;
    const hitPos = hit.position;
    if (!hitPos) return true;
    return from.distanceTo(hitPos) + 0.25 >= dist;
  } catch {
    return true;
  }
}

export function hasLineOfSightFrom(bot: Bot, from: Vec3, entity: Entity): boolean {
  const h = Math.max(0.6, entity.height ?? 1.8);
  const upper = entity.position.offset(0, h * 0.82, 0);
  const chest = entity.position.offset(0, h * 0.58, 0);
  // Both rays must be clear — one grazing a pane edge is not a legal swing.
  return clearRay(bot, from, upper) && clearRay(bot, from, chest);
}

export function hasLineOfSight(bot: Bot, entity: Entity): boolean {
  return clearRay(bot, eyePos(bot), aimPoint(entity));
}

function normalizeAngle(a: number): number {
  if (!Number.isFinite(a)) return 0;
  a = ((a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return a === -Math.PI ? Math.PI : a;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** D5: step yaw/pitch toward target — no instantaneous 180° snap */
export async function smoothLookAt(
  bot: Bot,
  point: Vec3,
  turnSpeedDegPerTick: number,
  token?: TaskToken
): Promise<void> {
  const maxRad = ((turnSpeedDegPerTick || 30) * Math.PI) / 180;
  const deadline = Date.now() + 2500;

  while (Date.now() < deadline) {
    if (token?.cancelled) throw new Error(token.reason ?? "Look cancelled");

    const from = eyePos(bot);
    const dx = point.x - from.x;
    const dy = point.y - from.y;
    const dz = point.z - from.z;
    const ground = Math.sqrt(dx * dx + dz * dz);
    const targetYaw = Math.atan2(-dx, -dz);
    const targetPitch = Math.atan2(dy, ground || 0.001);

    const dyaw = normalizeAngle(targetYaw - bot.entity.yaw);
    const dpitch = targetPitch - bot.entity.pitch;

    if (Math.abs(dyaw) < 0.03 && Math.abs(dpitch) < 0.03) {
      await bot.look(targetYaw, targetPitch, false);
      return;
    }

    const stepYaw = clamp(dyaw, -maxRad, maxRad);
    const stepPitch = clamp(dpitch, -maxRad, maxRad);
    await bot.look(bot.entity.yaw + stepYaw, bot.entity.pitch + stepPitch, false);
    await sleep(50);
  }

  // final settle
  const from = eyePos(bot);
  const dx = point.x - from.x;
  const dy = point.y - from.y;
  const dz = point.z - from.z;
  const ground = Math.sqrt(dx * dx + dz * dz);
  await bot.look(Math.atan2(-dx, -dz), Math.atan2(dy, ground || 0.001), false);
}

export function randomReactionMs(cfg: CombatConfig): number {
  const lo = Math.max(0, cfg.reactionMsMin ?? 150);
  const hi = Math.max(lo, cfg.reactionMsMax ?? 300);
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

export function isModernCombat(bot: Bot): boolean {
  const v = String(bot.version ?? "");
  // 1.8.x classic; 1.9+ attack cooldown
  if (/^1\.8(\.|$)/.test(v)) return false;
  const m = /^(\d+)\.(\d+)/.exec(v);
  if (!m) return true; // auto / unknown → modern rules
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major > 1) return true;
  return minor >= 9;
}

export type AttackResult =
  | { ok: true }
  | { ok: false; reason: "range" | "los" | "cancelled" | "offline" | "error"; detail?: string };

const TICK_MS = 50;
/** A jump rises for six ticks; a blow after that, on the way down, is a critical one: half as much again. */
const CRIT_LEAD_MS = 390;
/** Past the end of the cooldown, how long the bot waits for the enemy to come within reach. */
const PATIENCE_MS = 450;

function turnStep(bot: Bot, to: Vec3, degPerTick: number): number {
  const eye = eyePos(bot);
  const d = to.minus(eye);
  const yaw = Math.atan2(-d.x, -d.z);
  const pitch = Math.atan2(d.y, Math.hypot(d.x, d.z) || 0.001);
  const max = (degPerTick * Math.PI) / 180;
  const dyaw = normalizeAngle(yaw - bot.entity.yaw);
  const dpitch = pitch - bot.entity.pitch;
  void bot.look(bot.entity.yaw + clamp(dyaw, -max, max), bot.entity.pitch + clamp(dpitch, -max, max), true);
  return Math.max(Math.abs(dyaw), Math.abs(dpitch));
}

/** A blow at a run throws the enemy back and costs the attacker speed, which the library leaves out. */
export function strike(bot: Bot, entity: Entity): void {
  if (bot.getControlState("sprint")) payForRunningBlow(bot);
  bot.attack(entity);
}

/** An archer walks backwards while it shoots and is thrown back by every blow: near ones are followed on foot, without a new way each time. */
const FOLLOW_ARCHER = 5;
export function canPress(bot: Bot, entity: Entity): boolean {
  const me = bot.entity.position;
  const e = entity.position;
  return isShooter(entity) && Math.abs(e.y - me.y) < 0.6 && Math.hypot(e.x - me.x, e.z - me.z) < FOLLOW_ARCHER && hasLineOfSight(bot, entity);
}

/**
 * One blow (D1–D7). While the weapon recovers the bot keeps facing the enemy and keeps it at arm's
 * length, so that most mobs do not get to strike at all; then it hits, on the way down from a jump
 * when there was time for one. The caller handles the approach.
 */
export async function tryRealisticAttack(
  bot: Bot,
  entity: Entity,
  cfg: CombatConfig,
  lastSwingAt: { t: number },
  token?: TaskToken,
  crowd?: () => Vec3[]
): Promise<AttackResult> {
  if (!bot.entity || token?.cancelled) return { ok: false, reason: "cancelled" };
  const reach = cfg.reach ?? 3;
  const press = canPress(bot, entity);
  if (!press && !inMeleeRange(bot, entity, reach)) return { ok: false, reason: "range" };
  if (!hasLineOfSight(bot, entity)) return { ok: false, reason: "los", detail: "Line of sight blocked (wall/blocks)" };

  const modern = isModernCombat(bot);
  const cooldown = cooldownMsForWeapon(bot.heldItem?.name, modern, cfg.cpsCap ?? 8);
  const ready = Math.max(Date.now(), lastSwingAt.t + cooldown);
  const turn = cfg.turnSpeedDegPerTick ?? 30;
  // a player reaches as far as the bot: a blow at a run throws them back, and the weapon is ready again when they return
  const duel = isPlayerEntity(entity);
  const hold = standOff(entity);
  const patience = duel || press ? 2 * PATIENCE_MS : PATIENCE_MS;
  // with a slow weapon there is time for a jump between two blows against a player too, and it counts for more than the push
  const slow = cooldown > 800;
  const wantCrit = (!duel || slow) && Boolean(cfg.jumpCrit) && modern && Math.random() < 0.85;
  const running = duel && !wantCrit;
  const at = (x: number, y: number, z: number) => bot.blockAt(new Vec3(x, y, z), false);
  let jumpedAt = 0;
  let lastY = bot.entity.position.y;
  let ranAt = 0;
  let sprintedAt = 0;
  let haltedAt = 0;

  try {
    for (;;) {
      if (token?.cancelled) return { ok: false, reason: "cancelled" };
      if (!bot.entity) return { ok: false, reason: "offline" };
      if (entity.isValid === false || (entity.health !== undefined && entity.health <= 0)) return { ok: false, reason: "range" };
      const now = Date.now();
      const left = ready - now;
      const me = bot.entity.position;
      const dx = entity.position.x - me.x;
      const dz = entity.position.z - me.z;
      const apart = Math.hypot(dx, dz);
      const [ux, uz] = apart > 0.01 ? [dx / apart, dz / apart] : [0, 0];

      if (isSwelling(entity, bot.version) && apart < 6) return { ok: false, reason: "range", detail: "fuse" };

      const off = turnStep(bot, bestAim(eyePos(bot), entity), turn);
      const inReach = inMeleeRange(bot, entity, reach);
      const grounded = bot.entity.onGround;

      // feet: back while the weapon recovers, up to the enemy when it is ready
      const facing = off < 0.9;
      const charge = duel && left <= 120;
      // one with their back to the bot is after somebody else, or on the run: stay with them, a step back only lets them get away
      const away = duel && offAim(entity, bot.entity) > 1.2;
      const close = press || away ? false : duel ? !charge && apart < 3.3 : apart < hold - 0.15 && (left > 60 || apart < hold - 0.7);
      const back = facing && close && (!grounded || safeStep(at, me, -ux, -uz));
      const forward = facing && !back && (press ? apart > 1.3 : charge ? apart > 1 : duel ? apart > (away ? 2.2 : 4) : left < 250 ? !inReach : apart > hold + 0.6) && (!grounded || safeStep(at, me, ux, uz, 0.6));
      const others = duel ? [] : (crowd?.() ?? []);
      if (others.length) {
        // between several of them: out of their arms while the weapon recovers, whichever way that is
        let way = wayOut(me, others, back ? { x: -ux, z: -uz } : forward ? { x: ux, z: uz } : { x: 0, z: 0 });
        if (way && grounded && !safeStep(at, me, way.x, way.z)) {
          const turned = [{ x: -way.z, z: way.x }, { x: way.z, z: -way.x }];
          way = turned.find((w) => safeStep(at, me, w.x, w.z)) ?? null;
        }
        const keys = keysFor(bot.entity.yaw, way);
        for (const key of ["forward", "back", "left", "right"] as const) bot.setControlState(key, keys[key]);
      } else {
        bot.setControlState("back", back);
        bot.setControlState("forward", forward);
        bot.setControlState("left", false);
        bot.setControlState("right", false);
      }
      const sprint = press ? forward && !others.length && apart > 3.2 : duel && forward && !(wantCrit && (jumpedAt > 0 || apart < 4));
      bot.setControlState("sprint", sprint);
      if (sprint) sprintedAt = now;
      // a wall or a hole in between: that needs a way round
      if (!press || inReach || forward || !facing || !grounded || others.length) haltedAt = 0;
      else if (now - (haltedAt ||= now) > 150) return { ok: false, reason: "range" };

      if (wantCrit && !jumpedAt && grounded && left <= CRIT_LEAD_MS && (left > 0 || !inReach) && apart < hold + 1 && (!press || !sprint) && !at(Math.floor(me.x), Math.floor(me.y) + 2, Math.floor(me.z))?.boundingBox?.startsWith("block")) {
        jumpedAt = now;
        bot.setControlState("jump", true);
      } else if (jumpedAt && now - jumpedAt >= TICK_MS) bot.setControlState("jump", false);

      if (forward && running) ranAt ||= now;
      else ranAt = 0;
      const windup = running && grounded && (!ranAt || now - ranAt < 2 * TICK_MS) && left > -200;
      // the game counts the way down it has been told of, not the one that is about to begin
      const falling = !grounded && me.y < lastY - 0.02;
      lastY = me.y;
      const rising = jumpedAt > 0 && !falling && now - jumpedAt < (grounded ? 150 : 550);
      // a blow at a run would throw the archer out of reach again
      const settled = !press || now - sprintedAt > TICK_MS * 1.5;
      if (left <= 0 && !rising && !windup && settled && inReach && off < 0.25 && hasLineOfSight(bot, entity)) {
        bot.setControlState("back", false);
        strike(bot, entity);
        lastSwingAt.t = Date.now();
        return { ok: true };
      }
      if (-left > patience || (left <= 0 && !inReach && apart > hold + (duel || press ? 3 : 1.5))) return { ok: false, reason: hasLineOfSight(bot, entity) ? "range" : "los" };
      await sleep(TICK_MS);
    }
  } catch (e) {
    return { ok: false, reason: "error", detail: e instanceof Error ? e.message : String(e) };
  } finally {
    for (const key of ["back", "forward", "left", "right", "sprint", "jump"] as const) bot.setControlState(key, false);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
