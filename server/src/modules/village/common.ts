import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import type { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { isTokenAborted, type TaskToken } from "../../core/TaskQueue";
import { runGoto } from "../movement";

export type Say = (label: string) => void;
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function stopIfCancelled(token: TaskToken): void {
  if (isTokenAborted(token)) throw new Error(token.reason ?? "Task cancelled.");
}

export function online(inst: BotInstance): Bot {
  const bot = inst.bot;
  if (!bot || inst.status !== "online") throw new Error("Bot is offline.");
  return bot;
}

/** The library waits for the server without a limit in places; this ends the wait on time-out and on cancel. */
export async function bounded<T>(work: Promise<T>, token: TaskToken, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const signal = token.abort?.signal;
  let stop: (() => void) | undefined;
  work.catch(() => undefined);
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what}: no answer from the server.`)), ms);
        stop = () => reject(new Error(token.reason ?? "Task cancelled."));
        if (signal?.aborted) stop();
        else signal?.addEventListener("abort", stop, { once: true });
      })
    ]);
  } finally {
    clearTimeout(timer);
    if (stop) signal?.removeEventListener("abort", stop);
  }
}

export const countOf = (bot: Bot, name: string) => bot.inventory.items().reduce((n, i) => n + (i.name === name ? i.count : 0), 0);

/** Walks up to something that may move meanwhile. Never digs or places: pens and houses stay whole. */
export async function approach(inst: BotInstance, target: () => Vec3 | null, reach: number, token: TaskToken, say: Say): Promise<boolean> {
  for (let tries = 0; tries < 4; tries++) {
    const bot = online(inst);
    const at = target();
    if (!at) return false;
    if (bot.entity.position.distanceTo(at) <= reach) return true;
    try {
      await runGoto(inst, Math.floor(at.x), Math.floor(at.y), Math.floor(at.z), 2, token, (p) => p.label && say(p.label), { canDig: false, allowPlace: false, timeoutMs: 30_000 });
    } catch {
      stopIfCancelled(token);
      return false;
    }
  }
  const at = target();
  return Boolean(at) && online(inst).entity.position.distanceTo(at!) <= reach;
}

/** Where versions without names for the entity data (up to 1.18) keep the age of animals and villagers. */
function ageIndex(bot: Bot): number {
  const from = (v: string) => (bot.registry as { version?: { ">="?: (v: string) => boolean } }).version?.[">="]?.(v) ?? false;
  if (from("1.19")) return -1;
  if (from("1.17")) return 16;
  if (from("1.15")) return 15;
  if (from("1.14")) return 14;
  if (from("1.10")) return 12;
  if (from("1.9")) return 11;
  return from("1.8") ? 12 : -1;
}

export function isBaby(bot: Bot, e: Entity): boolean {
  const keys = (bot.registry.entitiesByName[e.name ?? ""] as { metadataKeys?: string[] } | undefined)?.metadataKeys;
  const at = keys ? keys.indexOf("baby") : ageIndex(bot);
  const value = (e.metadata as unknown[] | undefined)?.[at];
  // 1.8 counts the age: below zero until it is grown up
  if (!keys && at >= 0) return value === true || (typeof value === "number" && value < 0);
  return at >= 0 ? value === true : e.height > 0 && e.height < 0.6 * (bot.registry.entitiesByName[e.name ?? ""]?.height ?? 0);
}

/** Closes the gates and doors the bot opened on its way, so animals stay in. */
export class GateKeeper {
  private open = new Map<string, Vec3>();
  private readonly watch = (_old: unknown, now: { name: string; position: Vec3; getProperties(): Record<string, unknown> } | null) => {
    if (!now || !/_(fence_gate|door)$/.test(now.name) || now.name === "iron_door") return;
    const key = String(now.position);
    if (String(now.getProperties().open) !== "true") this.open.delete(key);
    else if (now.position.offset(0.5, 0, 0.5).distanceTo(this.bot.entity.position) < 4) this.open.set(key, now.position);
  };

  constructor(private readonly bot: Bot) {
    (bot as unknown as { on(e: string, f: unknown): void }).on("blockUpdate", this.watch);
  }

  async close(inst: BotInstance, token: TaskToken): Promise<void> {
    for (const [key, pos] of [...this.open]) {
      const mid = pos.offset(0.5, 0.5, 0.5);
      if (isTokenAborted(token) || inst.bot !== this.bot) return;
      if (!(await approach(inst, () => mid, 4, token, () => undefined).catch(() => false))) continue;
      const block = this.bot.blockAt(pos);
      const me = this.bot.entity.position;
      const inside = Math.abs(me.x - mid.x) < 0.8 && Math.abs(me.z - mid.z) < 0.8;
      if (block && !inside && String(block.getProperties().open) === "true") {
        await this.bot.activateBlock(block).catch(() => undefined);
        await sleep(250);
      }
      if (!inside) this.open.delete(key);
    }
  }

  /** Walks up to a target and shuts what was opened on the way, then goes back to the target. */
  async arrive(inst: BotInstance, target: () => Vec3 | null, reach: number, token: TaskToken, say: Say): Promise<boolean> {
    if (!(await approach(inst, target, reach, token, say))) return false;
    for (let i = 0; i < 2 && this.open.size; i++) {
      await this.close(inst, token);
      if (!(await approach(inst, target, reach, token, say))) return false;
    }
    return true;
  }

  dispose(): void {
    (this.bot as unknown as { removeListener(e: string, f: unknown): void }).removeListener("blockUpdate", this.watch);
  }
}
