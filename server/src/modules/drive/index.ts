import type { Bot, ControlState } from "mineflayer";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { isTokenAborted, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import { restoreDefaultMovement } from "../movement";
import { dropFrom } from "../inventory/drop";

/**
 * Driving a bot by hand from the panel. It runs as a task, so everything else waits and then goes
 * on; self-defence and survival still come first.
 */
export const DRIVE_PRIORITY = 60;
const KEYS = ["forward", "back", "left", "right", "jump", "sprint", "sneak"] as const satisfies readonly ControlState[];
/** No word from the panel: let go of the keys, later give the bot back. */
const RELEASE_MS = 700;
const END_MS = 20_000;
const REACH = 4.5;

export interface DriveInput {
  keys?: Partial<Record<(typeof KEYS)[number], boolean>>;
  yaw?: number;
  pitch?: number;
}

export function cleanInput(raw: unknown): DriveInput {
  const r = (raw ?? {}) as Record<string, unknown>;
  const k = (r.keys ?? {}) as Record<string, unknown>;
  const keys: DriveInput["keys"] = {};
  for (const name of KEYS) keys[name] = k[name] === true;
  const angle = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const pitch = angle(r.pitch);
  return { keys, yaw: angle(r.yaw), pitch: pitch === undefined ? undefined : Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch)) };
}

interface Session {
  owner: string;
  input: DriveInput;
  heard: number;
  ended: boolean;
}

const sessions = new Map<string, Session>();

/** The session, if its task still runs or waits. A cleared queue or a lost connection ends it. */
function live(inst: BotInstance): Session | null {
  const s = sessions.get(inst.config.id);
  if (!s || s.ended) return null;
  const inQueue = inst.tasks.currentSummary?.type === "drive" || inst.tasks.queueSummaries.some((t) => t.type === "drive");
  return inQueue ? s : null;
}

export function startDrive(inst: BotInstance, owner: string): { yaw: number; pitch: number } {
  const bot = inst.bot;
  if (!bot?.entity || inst.status !== "online") throw new Error("Bot is offline.");
  if (inst.config.combat.hunter?.enabled) throw new Error("Hunter mode is on. Turn it off to drive the bot.");
  const look = { yaw: bot.entity.yaw, pitch: bot.entity.pitch };
  const old = live(inst);
  if (old) {
    if (old.owner !== owner && Date.now() - old.heard < 3000) throw new Error("Someone else is driving this bot.");
    old.owner = owner;
    old.input = {};
    old.heard = Date.now();
    return look;
  }
  const session: Session = { owner, input: {}, heard: Date.now(), ended: false };
  sessions.set(inst.config.id, session);
  try {
    // throws when Anti-AFK refuses new tasks
    inst.tasks.enqueue({ type: "drive", label: "driven by hand", priority: DRIVE_PRIORITY, params: {}, requeueOnPreempt: true }, () => (token, report) => runDrive(inst, session, token, report));
  } catch (err) {
    sessions.delete(inst.config.id);
    throw err;
  }
  return look;
}

/** False: this page no longer drives the bot. */
export function driveInput(inst: BotInstance, owner: string, raw: unknown): boolean {
  const s = live(inst);
  if (!s || s.owner !== owner) return false;
  s.input = cleanInput(raw);
  s.heard = Date.now();
  return true;
}

export function stopDrive(botId: string, owner: string): void {
  const s = sessions.get(botId);
  if (s && s.owner === owner) s.ended = true;
}

/** The panel page that was driving is gone. */
export function dropDriver(owner: string): void {
  for (const s of sessions.values()) if (s.owner === owner) s.ended = true;
}

async function runDrive(inst: BotInstance, s: Session, token: TaskToken, report: ProgressFn): Promise<void> {
  if (s.ended) return;
  const bot = inst.bot;
  if (!bot || inst.status !== "online") {
    s.ended = true;
    throw new Error("Bot is offline.");
  }
  restoreDefaultMovement(inst);
  report({ done: 0, total: 0 });
  try {
    while (!s.ended && !isTokenAborted(token) && inst.bot === bot && inst.status === "online") {
      const quiet = Date.now() - s.heard;
      if (quiet > END_MS) break;
      const keys = quiet > RELEASE_MS ? {} : (s.input.keys ?? {});
      // compared with the bot itself: other code may have let go of the keys meanwhile
      for (const k of KEYS) if (bot.getControlState(k) !== (keys[k] === true)) bot.setControlState(k, keys[k] === true);
      if (quiet <= RELEASE_MS && s.input.yaw !== undefined) void bot.look(s.input.yaw, s.input.pitch ?? 0, true).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 40));
    }
  } finally {
    // only self-defence and survival push it aside and give it back; every other end is final
    if (!isTokenAborted(token) || !/higher-priority/.test(token.reason ?? "")) s.ended = true;
    if (inst.bot === bot && inst.status === "online") {
      bot.clearControlStates();
      if (bot.targetDigBlock) bot.stopDigging();
      if (bot.usingHeldItem) bot.deactivateItem();
    }
    if (s.ended && sessions.get(inst.config.id) === s) sessions.delete(inst.config.id);
  }
}

const ACTS = ["attack", "stop-attack", "use", "stop-use", "hotbar", "drop"] as const;
export type DriveAct = (typeof ACTS)[number];
export const isDriveAct = (v: unknown): v is DriveAct => ACTS.some((a) => a === v);

const FACES = [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(0, 0, -1), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(1, 0, 0)];

export interface ActResult {
  /** What it touched, for the line over the view. */
  name: string;
  /** A block broke; with the button still down the next one follows. */
  again?: boolean;
}

/** One mouse click or number key. */
export async function driveAct(inst: BotInstance, owner: string, act: DriveAct, slot?: number): Promise<ActResult> {
  return { name: "", ...(await runAct(inst, owner, act, slot)) };
}

async function runAct(inst: BotInstance, owner: string, act: DriveAct, slot?: number): Promise<Partial<ActResult>> {
  const s = live(inst);
  const bot = inst.bot;
  if (!s || s.owner !== owner || !bot || inst.status !== "online") throw new Error("You are not driving this bot.");
  if (inst.tasks.currentSummary?.type !== "drive") throw new Error("The bot is defending itself.");
  const nameOf = (e: NonNullable<ReturnType<typeof entityAhead>>) => e.username ?? e.displayName ?? e.name ?? "";
  switch (act) {
    case "hotbar":
      if (slot === undefined || !Number.isInteger(slot) || slot < 0 || slot > 8) throw new Error("Hotbar slot is 0 to 8.");
      bot.setQuickBarSlot(slot);
      return { name: bot.heldItem?.displayName ?? "" };
    case "drop":
      if (!bot.heldItem) return {};
      if (inst.config.inventory.keepItems.includes(bot.heldItem.name)) throw new Error("This item is protected.");
      await dropFrom(bot, bot.heldItem, 1);
      return {};
    case "stop-attack":
      if (bot.targetDigBlock) bot.stopDigging();
      return {};
    case "attack": {
      const target = entityAhead(bot);
      if (target) {
        bot.attack(target);
        return { name: nameOf(target) };
      }
      const block = bot.blockAtCursor(REACH);
      if (!block || !bot.canDigBlock(block)) {
        bot.swingArm("right");
        return {};
      }
      try {
        await bot.dig(block, true);
      } catch (err) {
        if (!/abort/i.test(err instanceof Error ? err.message : "")) throw err; // the button was let go
        return {};
      }
      return { name: block.displayName, again: true };
    }
    case "use": {
      const target = entityAhead(bot);
      if (target) {
        await bot.activateEntity(target);
        return { name: nameOf(target) };
      }
      const block = bot.blockAtCursor(REACH) as (NonNullable<ReturnType<Bot["blockAtCursor"]>> & { face?: number }) | null;
      const item = bot.heldItem;
      if (block && (isInteractive(block.name) || !item)) {
        await bot.activateBlock(block);
        return { name: block.displayName };
      }
      const face = block && typeof block.face === "number" ? FACES[block.face] : undefined;
      if (block && item && face && bot.registry.blocksByName[item.name]) {
        await bot.placeBlock(block, face);
        return { name: item.displayName };
      }
      if (block && item) await bot.activateBlock(block); // hoe, bone meal, bucket on a block
      if (item) bot.activateItem();
      return { name: item?.displayName ?? "" };
    }
    case "stop-use":
      if (bot.usingHeldItem) bot.deactivateItem();
      return {};
  }
}

export function isInteractive(name: string): boolean {
  if (/^iron_(door|trapdoor)$/.test(name)) return false;
  return /(_door|_trapdoor|_fence_gate|_button|_bed|_sign|chest|barrel|shulker_box|furnace|smoker|crafting_table|enchanting_table|anvil|lever|bell|hopper|dispenser|dropper|loom|lectern|stonecutter|grindstone|cartography_table|smithing_table|brewing_stand|beacon|repeater|comparator|note_block|jukebox|composter|cake|crafter)$/.test(name);
}

function entityAhead(bot: Bot) {
  const e = bot.entityAtCursor(3.5);
  return e && e !== bot.entity ? e : null;
}
