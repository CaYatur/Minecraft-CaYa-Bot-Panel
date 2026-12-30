import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import type { ProgressFn, TaskToken } from "../../core/TaskQueue";
import { boundedOp } from "../build/place";
import { runGoto } from "../movement";
import { ensureStorageContainer } from "./autoStorage";

/**
 * Issue #5 — güvenilir sandık transferi. Eski deposit "best-effort" idi: window
 * hataları sessizce yutuluyor, sandık doluyken bile "depozito bitti" deniyordu
 * (kullanıcı: "depolama var ama kaldıramıyoruz"). Bu çekirdek taşımayı envanter
 * sayımıyla DOĞRULAR, taşınamayanı raporlar ve hiçbir şey taşınamadıysa dürüstçe
 * hata fırlatır. Panel deposit/withdraw aksiyonları ve tarım döngüsü bunu paylaşır.
 */

export const CONTAINER_BLOCKS = new Set(["chest", "trapped_chest", "barrel"]);

export interface ChestTargetSpec {
  /** belirli sandık koordinatı; verilmezse en yakın konteyner */
  x?: number;
  y?: number;
  z?: number;
  /** en-yakın araması için yarıçap (default 32) */
  searchRadius?: number;
}

export interface DepositSpec extends ChestTargetSpec {
  /** yalnız bu item adları (tam ad); boş → filter/keep kurallarına göre hepsi */
  items?: string[];
  /** ad-içerir filtresi (panel "filter" alanı) */
  filter?: string;
  /** item başına envanterde bırakılacak adet (ör. tohum sakla) */
  keepCounts?: Record<string, number>;
}

export interface DepositResult {
  chest: { x: number; y: number; z: number };
  moved: Array<{ name: string; count: number }>;
  movedTotal: number;
  /** taşınamayanlar (sandık dolu vb.) */
  left: Array<{ name: string; count: number }>;
  chestFull: boolean;
}

interface ContainerWindow {
  deposit?: (itemType: number, metadata: number | null, count: number) => Promise<void>;
  withdraw?: (itemType: number, metadata: number | null, count: number) => Promise<void>;
  containerItems?: () => Array<{ name: string; count: number }>;
  items?: () => Array<{ name: string; count: number }>;
  slots?: Array<{ name?: string; count?: number } | null>;
  inventoryStart?: number;
  inventoryEnd?: number;
  close: () => void;
}

function requireBot(instance: BotInstance): Bot {
  const bot = instance.bot;
  if (!bot || instance.status !== "online") throw new Error("Bot offline");
  return bot;
}

function countByName(bot: Bot, name: string): number {
  return bot.inventory.items().reduce((s, i) => s + (i.name === name ? i.count : 0), 0);
}

/**
 * Counts an item in the active container window's player-inventory slots.
 * Mineflayer updates open window slots during deposit/withdraw and only copies
 * them back into bot.inventory on closeWindow().
 */
export function countPlayerItemsInWindow(bot: Bot, win: ContainerWindow, name: string): number {
  if (typeof win.items === "function") {
    return win.items().reduce((s, i) => s + (i.name === name ? i.count : 0), 0);
  }
  if (
    Array.isArray(win.slots) &&
    typeof win.inventoryStart === "number" &&
    typeof win.inventoryEnd === "number"
  ) {
    let sum = 0;
    const start = Math.max(0, win.inventoryStart);
    const end = Math.min(win.slots.length, win.inventoryEnd);
    for (let idx = start; idx < end; idx++) {
      const slot = win.slots[idx];
      if (slot && slot.name === name && typeof slot.count === "number") {
        sum += slot.count;
      }
    }
    return sum;
  }
  return countByName(bot, name);
}

/** Hedef sandığı çöz: koordinat verildiyse orada konteyner ara, yoksa en yakın. */
export function resolveContainerBlock(instance: BotInstance, spec: ChestTargetSpec, skip: readonly Vec3[] = []): Block {
  const bot = requireBot(instance);
  if (spec.x != null && spec.y != null && spec.z != null) {
    const v = new Vec3(Math.floor(spec.x), Math.floor(spec.y), Math.floor(spec.z));
    const block = bot.blockAt(v);
    if (!block || !CONTAINER_BLOCKS.has(block.name)) {
      throw new Error(
        `No container at ${v.x},${v.y},${v.z} (found: ${block?.name ?? "unloaded chunk"}) — place a chest/barrel there or fix the coordinates.`
      );
    }
    return block;
  }
  const radius = Math.max(4, Math.min(64, spec.searchRadius ?? 32));
  for (const pos of bot.findBlocks({ matching: (b) => CONTAINER_BLOCKS.has(b.name), maxDistance: radius, count: 64 })) {
    const block = bot.blockAt(pos);
    if (block && !alreadyTried(bot, block, skip)) return block;
  }
  throw new Error(skip.length ? `No other chest/barrel within ${radius} blocks.` : `No chest/barrel within ${radius} blocks.`);
}

/** This container, or the other half of the same double chest, is one of those. */
export function alreadyTried(bot: Pick<Bot, "blockAt">, block: Block, tried: readonly Vec3[]): boolean {
  return tried.some((pos) => {
    if (pos.equals(block.position)) return true;
    if (pos.y !== block.position.y || pos.distanceTo(block.position) !== 1) return false;
    const other = bot.blockAt(pos);
    if (!other || other.name !== block.name) return false;
    const [a, b] = [block.getProperties(), other.getProperties()];
    // before 1.13 the block has no such property, and two chests side by side are always one
    if (a.type === undefined) return block.name !== "barrel";
    return a.type !== "single" && b.type !== "single" && a.type !== b.type && a.facing === b.facing;
  });
}

/** How many containers one job goes through at most. */
const MAX_CONTAINERS = 8;

/** Nothing went in or out here; another container may still do. */
class ContainerMiss extends Error {
  constructor(message: string, readonly chest: Vec3) {
    super(message);
  }
}

/** dünya-hafızasına sandık içeriğini bildir (panel storage görünümü) */
function emitChestMemory(instance: BotInstance, pos: Vec3, win: ContainerWindow) {
  try {
    instance.emit("chestOpened", {
      serverId: instance.config.serverId,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      dimension: instance.runtime.dimension,
      items: win.containerItems?.().map((i) => ({ name: i.name, count: i.count })) ?? []
    });
  } catch {
    /* memory best-effort */
  }
}

/**
 * Waits briefly after closing a container so the server's authoritative player
 * inventory sync (window_items / set_slot on window 0) can reconcile any
 * optimistic client-side clicks (e.g. partial or rejected deposits into a full chest).
 */
async function waitForPostCloseSync(bot: Bot, maxWaitMs = 200): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    let quietTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      if (quietTimer) clearTimeout(quietTimer);
      try {
        (bot.inventory as unknown as { removeListener?: (ev: string, fn: () => void) => void })
          .removeListener?.("updateSlot", onSlot);
      } catch {
        /* */
      }
      resolve();
    };
    const onSlot = () => {
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, 40);
    };
    const hardTimer = setTimeout(finish, maxWaitMs);
    try {
      (bot.inventory as unknown as { on?: (ev: string, fn: () => void) => void }).on?.("updateSlot", onSlot);
    } catch {
      /* */
    }
  });
}

async function openContainerSafe(bot: Bot, block: Block, token: TaskToken): Promise<ContainerWindow> {
  const win = await boundedOp(bot.openContainer(block as never), token, 8_000, "openContainer");
  return win as unknown as ContainerWindow;
}

/**
 * Envanterden sandığa doğrulanmış transfer. Yürür, açar, item item yatırır;
 * her adımda gerçek envanter sayımıyla teyit eder.
 */
export async function depositToChest(
  instance: BotInstance,
  spec: DepositSpec,
  token: TaskToken,
  report: ProgressFn
): Promise<DepositResult> {
  if (spec.x != null && spec.y != null && spec.z != null) return depositOnce(instance, spec, [], token, report);
  // No chest named: what does not fit in the nearest one goes in the next, then in a new one.
  const tried: Vec3[] = [];
  let sum: DepositResult | null = null;
  let miss: ContainerMiss | null = null;
  while (tried.length < MAX_CONTAINERS) {
    let part: DepositResult;
    try {
      part = await depositOnce(instance, spec, tried, token, report);
    } catch (e) {
      if (token.cancelled) throw e;
      if (e instanceof ContainerMiss) {
        miss ??= e;
        tried.push(e.chest);
        continue;
      }
      if (sum) break; // no further chest: the rest stays with the bot
      throw miss ?? e;
    }
    tried.push(new Vec3(part.chest.x, part.chest.y, part.chest.z));
    if (!sum) sum = part;
    else {
      for (const m of part.moved) {
        const same = sum.moved.find((x) => x.name === m.name);
        if (same) same.count += m.count;
        else sum.moved.push(m);
      }
      sum.movedTotal += part.movedTotal;
      sum.left = part.left;
      sum.chestFull = part.chestFull;
    }
    if (!part.left.length) break;
  }
  if (!sum) throw miss ?? new Error("Deposit failed — no chest took anything.");
  return sum;
}

async function depositOnce(
  instance: BotInstance,
  spec: DepositSpec,
  tried: readonly Vec3[],
  token: TaskToken,
  report: ProgressFn
): Promise<DepositResult> {
  const bot = requireBot(instance);
  report({ done: 0, total: 1, label: "locating chest" });

  const keep = instance.config.inventory.keepItems;
  const filter = (spec.filter ?? "").trim().toLowerCase();
  const only = spec.items?.length ? new Set(spec.items.map((n) => n.toLowerCase())) : null;
  const keepCounts = spec.keepCounts ?? {};

  /** item adı → yatırılacak toplam adet planı */
  const makePlan = () => {
    const plan = new Map<string, number>();
    for (const it of bot.inventory.items()) {
      if (keep.includes(it.name)) continue;
      if (only && !only.has(it.name)) continue;
      if (!only && filter && !it.name.includes(filter)) continue;
      plan.set(it.name, (plan.get(it.name) ?? 0) + it.count);
    }
    for (const [name, hold] of Object.entries(keepCounts)) {
      if (plan.has(name)) plan.set(name, Math.max(0, plan.get(name)! - Math.max(0, hold)));
    }
    for (const [name, n] of [...plan.entries()]) if (n <= 0) plan.delete(name);
    return plan;
  };

  let chest: Block;
  try {
    chest = resolveContainerBlock(instance, spec, tried);
  } catch (e) {
    // no chest in range: use a remembered one or put one down (issue #19)
    const fixedSpot = spec.x != null && spec.y != null && spec.z != null;
    const own = fixedSpot || makePlan().size === 0 ? null : await ensureStorageContainer(instance, bot, token, report, (b) => alreadyTried(bot, b, tried));
    if (!own) {
      if (fixedSpot || instance.config.inventory.autoPlaceChest === false) throw e;
      throw new Error(`${e instanceof Error ? e.message : String(e)} Give the bot a chest or 3 logs and it will place one.`);
    }
    chest = own;
  }
  const cPos = chest.position;

  await gotoContainer(instance, cPos, token, report);

  // after the chest is settled: crafting one used some of the wood
  const plan = makePlan();

  const result: DepositResult = {
    chest: { x: cPos.x, y: cPos.y, z: cPos.z },
    moved: [],
    movedTotal: 0,
    left: [],
    chestFull: false
  };
  if (plan.size === 0) {
    report({ done: 1, total: 1, label: "nothing to deposit" });
    return result;
  }

  const initialCounts = new Map<string, number>();
  for (const name of plan.keys()) {
    initialCounts.set(name, countByName(bot, name));
  }
  const targets = new Map<string, number>();

  const win = await openOrMiss(bot, chest, token);
  let lastError = "";
  try {
    const total = [...plan.values()].reduce((a, b) => a + b, 0);
    let done = 0;
    for (const [name, wanted] of plan) {
      if (token.cancelled) break;
      const def = bot.registry.itemsByName[name];
      if (!def) continue;
      const before = countPlayerItemsInWindow(bot, win, name);
      const target = Math.min(wanted, before);
      targets.set(name, target);
      // sandık kısmen dolabilir — stack stack dene ki sığan kadarı kesin girsin
      let movedThis = 0;
      while (movedThis < target) {
        if (token.cancelled) break;
        const chunk = Math.min(64, target - movedThis);
        let opFailed = false;
        try {
          if (!win.deposit) throw new Error("Chest deposit API unavailable");
          await boundedOp(win.deposit(def.id, null, chunk), token, 6_000, `deposit ${name}`);
        } catch (e) {
          lastError = e instanceof Error ? e.message : String(e);
          opFailed = true;
        }
        // hata olsa bile kısmi transfer gerçekleşmiş olabilir — açık pencerenin oyuncu slotlarından say
        const now = countPlayerItemsInWindow(bot, win, name);
        const delta = before - movedThis - now;
        if (delta > 0) movedThis += delta;
        if (opFailed) break;
        if (delta <= 0) {
          // sunucu taşımayı reddetti (dolu) — doğrulama farkı yakalar
          if (!lastError) lastError = "chest did not accept items (full?)";
          break;
        }
      }
      done += target;
      report({ done: Math.min(done, total), total, label: `deposit ${name} ${movedThis}/${target}` });
    }
    emitChestMemory(instance, cPos, win);
  } finally {
    try {
      win.close();
    } catch {
      /* */
    }
  }

  // Wait briefly for the server's post-close inventory sync so rejected/partial
  // clicks on full chests are reconciled against authoritative server state.
  if (!token.cancelled) {
    await waitForPostCloseSync(bot, 220);
  }

  for (const [name, target] of targets) {
    const preCount = initialCounts.get(name) ?? 0;
    const postCount = countByName(bot, name);
    const movedThis = Math.max(0, Math.min(target, preCount - postCount));
    if (movedThis > 0) {
      result.moved.push({ name, count: movedThis });
      result.movedTotal += movedThis;
    }
    if (movedThis < target) {
      result.left.push({ name, count: target - movedThis });
      if (movedThis === 0 && !lastError) {
        lastError = "chest did not accept items (full?)";
      }
    }
  }
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");

  result.chestFull = result.left.length > 0;
  if (result.movedTotal === 0) {
    throw new ContainerMiss(
      `Deposit failed — nothing was stored${lastError ? ` (${lastError})` : ""}. Chest may be full; empty it or target another chest.`,
      cPos
    );
  }
  const movedTxt = result.moved.map((m) => `${m.name}×${m.count}`).join(", ");
  const leftTxt = result.left.length ? ` · could NOT fit: ${result.left.map((m) => `${m.name}×${m.count}`).join(", ")}` : "";
  report({ done: 1, total: 1, label: `deposited ${movedTxt}${leftTxt}` });
  return result;
}

async function gotoContainer(instance: BotInstance, at: Vec3, token: TaskToken, report: ProgressFn): Promise<void> {
  try {
    await runGoto(instance, at.x, at.y, at.z, 2, token, report);
  } catch (e) {
    if (token.cancelled) throw e;
    throw new ContainerMiss(e instanceof Error ? e.message : String(e), at);
  }
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
}

async function openOrMiss(bot: Bot, chest: Block, token: TaskToken): Promise<ContainerWindow> {
  try {
    return await openContainerSafe(bot, chest, token);
  } catch (e) {
    if (token.cancelled) throw e;
    throw new ContainerMiss(e instanceof Error ? e.message : String(e), chest.position);
  }
}

export interface WithdrawSpec extends ChestTargetSpec {
  item: string;
  count: number;
}

/** Sandıktan doğrulanmış çekim (koordinat destekli). */
export async function withdrawFromChest(
  instance: BotInstance,
  spec: WithdrawSpec,
  token: TaskToken,
  report: ProgressFn
): Promise<number> {
  if (spec.x != null && spec.y != null && spec.z != null) return withdrawOnce(instance, spec, [], token, report);
  // No chest named: go on to the next one until there is enough.
  const tried: Vec3[] = [];
  const wanted = Math.max(1, Math.floor(spec.count));
  let got = 0;
  let miss: ContainerMiss | null = null;
  while (got < wanted && tried.length < MAX_CONTAINERS) {
    try {
      const chest: { at?: Vec3 } = {};
      got += await withdrawOnce(instance, { ...spec, count: wanted - got }, tried, token, report, chest);
      if (chest.at) tried.push(chest.at);
    } catch (e) {
      if (token.cancelled) throw e;
      if (e instanceof ContainerMiss) {
        miss ??= e;
        tried.push(e.chest);
        continue;
      }
      if (got > 0) break; // no further chest: be content with that
      throw miss ?? e;
    }
  }
  if (got <= 0) throw miss ?? new Error(`Withdraw failed: ${spec.item}`);
  return got;
}

async function withdrawOnce(
  instance: BotInstance,
  spec: WithdrawSpec,
  tried: readonly Vec3[],
  token: TaskToken,
  report: ProgressFn,
  used: { at?: Vec3 } = {}
): Promise<number> {
  const bot = requireBot(instance);
  const item = spec.item.replace(/^minecraft:/, "").trim().toLowerCase();
  const def = bot.registry.itemsByName[item];
  if (!def) throw new Error(`Unknown item: ${item}`);

  report({ done: 0, total: 1, label: "locating chest" });
  const chest = resolveContainerBlock(instance, spec, tried);
  used.at = chest.position;
  await gotoContainer(instance, chest.position, token, report);

  const before = countByName(bot, item);
  const win = await openOrMiss(bot, chest, token);
  const beforeInWin = countPlayerItemsInWindow(bot, win, item);
  let lastError = "";
  try {
    const inChest = win.containerItems?.().filter((i) => i.name === item).reduce((s, i) => s + i.count, 0) ?? 0;
    const target = Math.min(Math.max(1, Math.floor(spec.count)), inChest || spec.count);
    let got = 0;
    while (got < target) {
      if (token.cancelled) break;
      const chunk = Math.min(64, target - got);
      let opFailed = false;
      try {
        if (!win.withdraw) throw new Error("Chest withdraw API unavailable");
        await boundedOp(win.withdraw(def.id, null, chunk), token, 6_000, `withdraw ${item}`);
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        opFailed = true;
      }
      // hata sonrası bile kısmi çekim olabilir — açık pencerenin oyuncu slotlarından doğrula
      const now = countPlayerItemsInWindow(bot, win, item);
      const delta = now - beforeInWin - got;
      if (delta > 0) {
        got += delta;
        report({ done: got, total: target, label: `withdraw ${item} ${got}/${target}` });
      }
      if (opFailed) break;
      if (delta <= 0) {
        if (!lastError) lastError = "no items transferred (chest empty or inventory full?)";
        break;
      }
    }
    emitChestMemory(instance, chest.position, win);
  } finally {
    try {
      win.close();
    } catch {
      /* */
    }
  }
  if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  await waitForPostCloseSync(bot, 220);

  const got = countByName(bot, item) - before;
  if (got <= 0) {
    throw new ContainerMiss(`Withdraw failed: ${item} — ${lastError || "not found in chest"}`, chest.position);
  }
  report({ done: 1, total: 1, label: `withdrew ${item}×${got}` });
  return got;
}
