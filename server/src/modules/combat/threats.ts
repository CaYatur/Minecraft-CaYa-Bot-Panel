import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import * as nbt from "prismarine-nbt";
import { Vec3 } from "vec3";
import { isHostileMob, isNeutralFighter, isPlayerEntity } from "./mobs";
import { clearRay } from "./realism";
import { isDrawing, isShooter } from "./tactics";

/** Who hit whom. The game tells it from 1.19.4 on; before that it is read from who swung, and where they looked. */

export interface Blow {
  victim: Entity;
  /** null: nobody did it, or nobody can be blamed */
  attacker: Entity | null;
}

const SWING_MS = 600;
const PLAYER_ARM = 4.6;
const MOB_ARM = 2.6;
const SHOT = 40;

export const threatKey = (e: Pick<Entity, "id" | "username">): string => (e.username ? e.username.toLowerCase() : `#${e.id}`);

const eyeOf = (e: Entity) => e.position.offset(0, (e.height ?? 1.8) * 0.85, 0);

/** The angle between where it looks and the middle of the other one, in radians. */
export function offAim(from: Entity, to: Entity): number {
  const d = to.position.offset(0, (to.height ?? 1.8) / 2, 0).minus(eyeOf(from));
  const n = d.norm();
  if (n < 0.01) return 0;
  const look = new Vec3(-Math.sin(from.yaw) * Math.cos(from.pitch), Math.sin(from.pitch), -Math.cos(from.yaw) * Math.cos(from.pitch));
  return Math.acos(Math.max(-1, Math.min(1, look.dot(d) / n)));
}

/** From how far away the archers among the mobs shoot. */
export const ARCHER_RANGE = 16;

/** Does it draw its bow at that one right now? */
export function aimsAt(e: Entity, at: Entity, version: string): boolean {
  return isShooter(e) && isDrawing(e, version) && e.position.distanceTo(at.position) <= ARCHER_RANGE && offAim(e, at) < 0.5;
}

/** Without a word from the game: somebody who can have done it, or nobody. Never simply the nearest one. */
export function guessAttacker(victim: Entity, others: Iterable<Entity>, swungAgo: (e: Entity) => number, sees: (e: Entity) => boolean): Entity | null {
  let best: Entity | null = null;
  let score = Infinity;
  for (const e of others) {
    if (!e?.position || e === victim || e.isValid === false) continue;
    const d = e.position.distanceTo(victim.position);
    const name = String(e.name ?? e.displayName ?? "");
    let s = Infinity;
    if (isPlayerEntity(e)) {
      const near = d < PLAYER_ARM + 0.6 && swungAgo(e) < SWING_MS && offAim(e, victim) < Math.max(0.6, Math.atan2(1, d));
      const shot = /bow$/.test(e.heldItem?.name ?? "") && d < SHOT && offAim(e, victim) < 0.2;
      if (near) s = d;
      else if (shot) s = 10 + d;
    } else if (isHostileMob(name)) {
      if (d < MOB_ARM) s = swungAgo(e) < SWING_MS ? d - 1 : d;
      else if (d < 20) s = 20 + d;
    } else if (isNeutralFighter(name) && d < MOB_ARM && (swungAgo(e) < SWING_MS || offAim(e, victim) < 0.4)) s = 3 + d;
    if (s < score && sees(e)) {
      best = e;
      score = s;
    }
  }
  return best;
}

/** The kinds of damage by number; the server names them once, before the bot is in the world. */
const damageNames = new WeakMap<object, string[]>();

export function rememberDamageTypes(bot: Bot): void {
  const bare = (k: unknown) => String(k).replace(/^minecraft:/, "");
  const fromCodec = (codec: unknown) => {
    const list = (nbt.simplify(codec as never) as Record<string, { value?: Array<{ name: string; id: number }> }>)["minecraft:damage_type"]?.value;
    if (!Array.isArray(list)) return;
    const names: string[] = [];
    for (const t of list) names[t.id] = bare(t.name);
    damageNames.set(bot, names);
  };
  const read = (p: { id?: string; entries?: Array<{ key: string }>; codec?: unknown; dimensionCodec?: unknown }) => {
    try {
      if (p.entries && bare(p.id) === "damage_type") damageNames.set(bot, p.entries.map((e) => bare(e.key)));
      else if (p.codec ?? p.dimensionCodec) fromCodec(p.codec ?? p.dimensionCodec);
    } catch {
      /* then the kinds stay unknown, and who swung decides */
    }
  };
  bot._client.on("registry_data" as never, read as never);
  bot._client.on("login" as never, read as never);
}

type Handler = (packet: Record<string, unknown>) => void;

/** These go on with whom they were after, whoever hits them; the others turn on who hit them last. */
const STUBBORN = /creeper|slime|magma_cube|phantom|ghast|vex|shulker|warden|wither|ender_dragon|hoglin|zoglin|piglin_brute/;
const DRAWN_MS = 8_000;

/** Remembers for some seconds who hit the bot or somebody it guards. */
export class ThreatBook {
  private readonly swings = new Map<number, number>();
  private readonly until = new Map<string, number>();
  private readonly lastHit = new Map<string, number>();
  private readonly drawnAt = new Map<string, number>();
  private readonly guesses = new Set<NodeJS.Timeout>();
  private readonly hooks: Array<[string, Handler]> = [];

  constructor(
    private readonly bot: Bot,
    private readonly onBlow: (blow: Blow) => void
  ) {
    const on = (name: string, fn: Handler) => {
      const safe: Handler = (p) => {
        try {
          fn(p);
        } catch {
          /* a packet of a changed server must not end the connection */
        }
      };
      bot._client.on(name as never, safe as never);
      this.hooks.push([name, safe]);
    };
    on("animation", (p) => {
      if (p.animation === 0) this.swings.set(p.entityId as number, Date.now());
      if (this.swings.size > 400) this.swings.clear();
    });
    on("entity_status", (p) => {
      if (p.entityStatus === 2) this.hurt(p.entityId as number, null, false);
    });
    on("damage_event", (p) => {
      const cause = this.bot.entities[(p.sourceCauseId as number) - 1] ?? null;
      const kind = damageNames.get(this.bot)?.[p.sourceTypeId as number];
      // a version bridge knows only "generic"; any other kind without a cause was a fall, fire, hunger …
      this.hurt(p.entityId as number, cause, !cause && Boolean(kind) && kind !== "generic");
    });
  }

  close(): void {
    for (const [name, fn] of this.hooks) this.bot._client.removeListener(name as never, fn as never);
    this.hooks.length = 0;
    for (const timer of this.guesses) clearTimeout(timer);
    this.guesses.clear();
  }

  private hurt(id: number, cause: Entity | null, nobody: boolean): void {
    const victim = this.bot.entities[id];
    if (!victim?.position) return;
    if (cause || nobody) return this.onBlow({ victim, attacker: cause === victim ? null : cause });
    // the arm of a player is seen to swing only after the blow has landed
    const timer = setTimeout(() => {
      this.guesses.delete(timer);
      if (victim.isValid === false || !victim.position) return;
      const attacker = guessAttacker(
        victim,
        Object.values(this.bot.entities),
        (e) => Date.now() - (this.swings.get(e.id) ?? 0),
        (e) => clearRay(this.bot, eyeOf(e), eyeOf(victim))
      );
      this.onBlow({ victim, attacker });
    }, 120);
    this.guesses.add(timer);
  }

  mark(e: Entity, ttlMs = 20_000): void {
    const key = threatKey(e);
    this.until.set(key, Date.now() + ttlMs);
    this.lastHit.set(key, Date.now());
  }

  /** The bot has just hit this one. */
  draw(e: Entity): void {
    if (!isPlayerEntity(e) && !STUBBORN.test(String(e.name ?? ""))) this.drawnAt.set(threatKey(e), Date.now());
    if (this.drawnAt.size > 400) this.drawnAt.clear();
  }

  /** It is after the bot now, and leaves the one it went for before alone. */
  drawn(e: Entity): boolean {
    return Date.now() - (this.drawnAt.get(threatKey(e)) ?? 0) < DRAWN_MS;
  }

  /** It has hit somebody the bot guards: whatever the bot did before, it is not after the bot. */
  astray(e: Entity): void {
    this.drawnAt.delete(threatKey(e));
  }

  forget(e: Entity): void {
    this.until.delete(threatKey(e));
  }

  has(e: Entity): boolean {
    const until = this.until.get(threatKey(e));
    if (until === undefined) return false;
    if (Date.now() <= until) return true;
    this.until.delete(threatKey(e));
    this.lastHit.delete(threatKey(e));
    return false;
  }

  hitAgo(e: Entity): number {
    return this.has(e) ? Date.now() - (this.lastHit.get(threatKey(e)) ?? 0) : Infinity;
  }
}
