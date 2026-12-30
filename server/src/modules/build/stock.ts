import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import type { TaskToken } from "../../core/TaskQueue";
import { chestPartner, type BlockProps } from "./attach";
import { standStill } from "./click";
import { sleep } from "./maneuver";
import { namesToday, nameThere } from "./oldNames";
import { boundedOp, pathNear } from "./place";
import type { BuildStorageInfo } from "./types";
import { v3 } from "./vec3util";

/**
 * Chest/shulker stock ledger (issue #3): the bot MARKS nearby containers and
 * tracks their contents live instead of hauling everything into its inventory.
 * Materials in indexed storage count as available; the bot goes and withdraws
 * only what it needs, when it needs it, and the ledger updates instantly.
 * Snapshots are also forwarded to the persistent world memory (chestOpened).
 */

const CHEST = /^(trapped_|(waxed_)?((exposed|weathered|oxidized)_)?copper_)?chest$/;
/** Chests further away are no stock: walking there costs more than it saves. */
const STOCK_RANGE = 256;

export function isStorageBlockName(name: string): boolean {
  const n = name.replace(/^minecraft:/, "");
  return CHEST.test(n) || n === "barrel" || n.endsWith("_shulker_box") || n === "shulker_box";
}

type At = { x: number; y: number; z: number };

/** The other half of a double chest; both halves open the same window. */
export function otherHalf(bot: Pick<Bot, "blockAt">, block: Block): Vec3 | null {
  if (!CHEST.test(block.name)) return null;
  const props = block.getProperties() as BlockProps;
  if (props.type !== undefined) {
    const at = chestPartner(props);
    return at && block.position.offset(...at);
  }
  // before 1.13 the block has no such property, and two chests side by side are always one
  const sides = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).map(([x, z]) => block.position.offset(x, 0, z));
  return sides.find((p) => bot.blockAt(p)?.name === block.name) ?? null;
}

export interface StockContainer {
  x: number;
  y: number;
  z: number;
  dimension: string;
  blockName: string;
  /** item name → count */
  items: Map<string, number>;
  /** when somebody last looked into it */
  updatedAt: number;
  /** from the memory of the program; the bot has not looked into it itself */
  seeded: boolean;
  /** consecutive open failures — skipped after 2 */
  failures: number;
}

interface ContainerItem {
  name: string;
  count: number;
  type: number;
  metadata?: number | null;
}

interface OpenContainer {
  containerItems?: () => ContainerItem[];
  items?: () => ContainerItem[];
  withdraw(type: number, metadata: number | null, count: number): Promise<void>;
  deposit?(type: number, metadata: number | null, count: number): Promise<void>;
  /** free player slots as this window shows them; bot.inventory only catches up on close */
  emptySlotCount?(): number;
  close(): void;
}

function keyOf(x: number, y: number, z: number, dimension: string): string {
  return `${dimension}:${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}

function countItems(items: Iterable<{ name: string; count: number }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const it of items) {
    const n = it.name.replace(/^minecraft:/, "");
    out.set(n, (out.get(n) ?? 0) + it.count);
  }
  return out;
}

export interface RememberedChest extends At {
  dimension: string;
  items: { name: string; count: number }[];
  updatedAt?: number;
}

/**
 * What the program remembers of chests. It does so under the names of the server, and before 1.13 "planks"
 * were six kinds: which of them are in there shows only when the bot looks into it.
 */
export function remembered(instance: BotInstance): RememberedChest[] {
  const today = (name: string) => {
    const kinds = namesToday(instance.bot, name);
    return kinds.length === 1 ? kinds[0]! : name;
  };
  return (instance.getKnownChests?.() ?? []).map((row) => ({ ...row, items: row.items.map((i) => ({ ...i, name: today(i.name) })) }));
}

export class ChestStockIndex {
  private containers = new Map<string, StockContainer>();

  /** `here` = where the bot is now: only what it can walk to is stock. */
  constructor(private readonly here: () => { dimension: string; position: At | null }) {}

  clear() {
    this.containers.clear();
  }

  /** A new build may try the containers again that could not be reached or opened. */
  tryAllAgain() {
    for (const c of this.containers.values()) c.failures = 0;
  }

  get size(): number {
    return this.containers.size;
  }

  list(): StockContainer[] {
    return [...this.containers.values()];
  }

  /** Containers the bot can use from where it is, nearest first. */
  usable(): StockContainer[] {
    const { dimension, position } = this.here();
    const far = (c: At) => (position ? Math.hypot(c.x - position.x, c.y - position.y, c.z - position.z) : 0);
    return this.list()
      .filter((c) => c.failures < 2 && c.dimension === dimension && far(c) <= STOCK_RANGE)
      .sort((a, b) => far(a) - far(b));
  }

  toInfo(lastScanAt: number | null): BuildStorageInfo {
    return { containers: this.usable().length, lastScanAt };
  }

  /**
   * Takes over what the program remembers of chests, also what other bots have seen in them since, and drops
   * what is gone and every second half of a double chest.
   */
  refresh(rows: RememberedChest[], bot: Pick<Bot, "blockAt"> | null) {
    const { dimension } = this.here();
    for (const row of rows) {
      const k = keyOf(row.x, row.y, row.z, row.dimension || dimension);
      const known = this.containers.get(k);
      if (known && known.updatedAt >= (row.updatedAt ?? 0)) continue;
      this.containers.set(k, {
        x: Math.floor(row.x),
        y: Math.floor(row.y),
        z: Math.floor(row.z),
        dimension: row.dimension || dimension,
        blockName: known?.blockName ?? "chest",
        items: countItems(row.items),
        updatedAt: row.updatedAt ?? 0,
        seeded: true,
        failures: 0
      });
    }
    const same = (a: StockContainer, b: StockContainer) => a.items.size === b.items.size && [...a.items].every(([n, count]) => b.items.get(n) === count);
    for (const c of this.list()) {
      const block = c.dimension === dimension ? bot?.blockAt(v3(c.x, c.y, c.z)) : null;
      if (block && !isStorageBlockName(block.name)) {
        this.remove(c.x, c.y, c.z, c.dimension);
        continue;
      }
      // out of sight: two neighbours with the same things in them are one double chest
      const half = block && bot ? otherHalf(bot, block) : null;
      const beside = block ? (half ? [half] : []) : [v3(c.x + 1, c.y, c.z), v3(c.x, c.y, c.z + 1)];
      for (const p of beside) {
        const other = this.containers.get(keyOf(p.x, p.y, p.z, c.dimension));
        if (other && other.updatedAt <= c.updatedAt && (half || same(c, other))) this.remove(p.x, p.y, p.z, c.dimension);
      }
    }
  }

  /** What is in a container; `half` = the other half of a double chest, which has the same things in it. */
  record(x: number, y: number, z: number, dimension: string, blockName: string, items: Array<{ name: string; count: number }>, half: At | null = null) {
    if (half) this.remove(half.x, half.y, half.z, dimension);
    this.containers.set(keyOf(x, y, z, dimension), {
      x: Math.floor(x),
      y: Math.floor(y),
      z: Math.floor(z),
      dimension,
      blockName: blockName.replace(/^minecraft:/, ""),
      items: countItems(items),
      updatedAt: Date.now(),
      seeded: false,
      failures: 0
    });
  }

  itemsIn(x: number, y: number, z: number, dimension: string): { name: string; count: number }[] {
    return [...(this.containers.get(keyOf(x, y, z, dimension))?.items ?? [])].map(([name, count]) => ({ name, count }));
  }

  remove(x: number, y: number, z: number, dimension: string) {
    this.containers.delete(keyOf(x, y, z, dimension));
  }

  noteFailure(x: number, y: number, z: number, dimension: string) {
    const c = this.containers.get(keyOf(x, y, z, dimension));
    if (c) c.failures += 1;
  }

  applyWithdraw(x: number, y: number, z: number, dimension: string, itemName: string, count: number) {
    const c = this.containers.get(keyOf(x, y, z, dimension));
    if (!c) return;
    const n = itemName.replace(/^minecraft:/, "");
    const left = (c.items.get(n) ?? 0) - count;
    if (left > 0) c.items.set(n, left);
    else c.items.delete(n);
    c.updatedAt = Date.now();
  }

  applyDeposit(x: number, y: number, z: number, dimension: string, itemName: string, count: number) {
    const c = this.containers.get(keyOf(x, y, z, dimension));
    if (!c) return;
    const n = itemName.replace(/^minecraft:/, "");
    c.items.set(n, (c.items.get(n) ?? 0) + count);
    c.updatedAt = Date.now();
  }

  /** Total stock of any of the names in the containers the bot can use. */
  stockOf(names: Iterable<string>): number {
    const set = new Set([...names].map((n) => n.replace(/^minecraft:/, "")));
    let total = 0;
    for (const c of this.usable()) for (const n of set) total += c.items.get(n) ?? 0;
    return total;
  }

  /** Usable containers holding any of the names, nearest first. */
  containersWith(names: Iterable<string>): StockContainer[] {
    const list = [...names].map((n) => n.replace(/^minecraft:/, ""));
    return this.usable().filter((c) => list.some((n) => (c.items.get(n) ?? 0) > 0));
  }
}

function requireBot(instance: BotInstance): Bot {
  const bot = instance.bot;
  if (!bot || instance.status !== "online") throw new Error("Bot offline");
  return bot;
}

function invCount(bot: Bot, names: Set<string>): number {
  return bot.inventory.items().reduce((s, i) => s + (names.has(i.name) ? i.count : 0), 0);
}

async function openContainerAt(bot: Bot, block: unknown): Promise<OpenContainer> {
  const api = bot as unknown as { openContainer(block: unknown): Promise<OpenContainer> };
  if (typeof api.openContainer !== "function") throw new Error("openContainer not supported");
  // yanıtsız pencere isteği runner'ı asmasın (issue #4)
  return boundedOp(api.openContainer(block), null, 8_000, "openContainer");
}

function containerItems(container: OpenContainer): ContainerItem[] {
  try {
    if (typeof container.containerItems === "function") return container.containerItems();
    if (typeof container.items === "function") return container.items();
  } catch {
    /* window closed / server refused */
  }
  return [];
}

/** Walks to a container; null when it is not there any more. */
async function comeToContainer(instance: BotInstance, at: At, token: TaskToken): Promise<Block | null> {
  const bot = requireBot(instance);
  const middle = v3(at.x + 0.5, at.y, at.z + 0.5);
  // a sprinting bot makes five blocks a second, uphill and around things about half of that
  await pathNear(instance, middle.x, middle.y, middle.z, 3.0, token, { clearGoal: true, timeoutMs: 9_000 + bot.entity.position.distanceTo(middle) * 400 });
  const block = bot.blockAt(v3(at.x, at.y, at.z));
  if (block && !isStorageBlockName(block.name)) return null;
  // not loaded is not gone, and nothing opens from far away
  if (!block || bot.entity.position.distanceTo(middle) > 5) throw new Error("no way to it");
  await standStill(bot);
  await sleep(80);
  return block;
}

/** Opens a container, looks at what is in it and does something with it; the others learn how it was left. */
async function visit(
  instance: BotInstance,
  index: ChestStockIndex,
  block: Block,
  work: (container: OpenContainer, items: ContainerItem[]) => Promise<void> = async () => {}
) {
  const bot = requireBot(instance);
  const { x, y, z } = block.position;
  const dimension = instance.runtime.dimension;
  const container = await openContainerAt(bot, block);
  try {
    const items = containerItems(container);
    index.record(x, y, z, dimension, block.name, items, otherHalf(bot, block));
    await work(container, items);
  } finally {
    try {
      container.close();
    } catch {
      /* no-op */
    }
    const items = countItems(index.itemsIn(x, y, z, dimension).map((i) => ({ ...i, name: nameThere(bot, i.name) })));
    instance.emit("chestOpened", { serverId: instance.config.serverId, x, y, z, dimension, items: [...items].map(([name, count]) => ({ name, count })) });
  }
}

/** The containers the bot can see around it, without looking into them. */
export const containersAround = (bot: Bot, radius: number) => bot.findBlocks({ matching: (b) => isStorageBlockName(b.name), maxDistance: radius, count: 128 });

/**
 * Scan nearby containers: walk to each, open, snapshot, close.
 * Marks stock WITHOUT withdrawing anything.
 */
export async function scanNearbyStorage(
  instance: BotInstance,
  index: ChestStockIndex,
  /** `also` = containers seen before, however far away they are by now */
  opts: { radius?: number; maxContainers?: number; budgetMs?: number; also?: readonly Vec3[] },
  token: TaskToken,
  onActivity: (label: string) => void = () => {}
): Promise<{ scanned: number; found: number }> {
  const bot = requireBot(instance);
  const radius = Math.max(4, Math.min(64, opts.radius ?? 32));
  const maxContainers = Math.max(1, Math.min(64, opts.maxContainers ?? 24));
  const deadline = Date.now() + (opts.budgetMs ?? 90_000);
  const dimension = instance.runtime.dimension;

  const positions = containersAround(bot, radius);
  // include seeded (world-memory) containers within radius that findBlocks missed (unloaded)
  const known = index
    .list()
    .filter((c) => c.seeded && c.dimension === dimension)
    .map((c) => v3(c.x, c.y, c.z))
    .filter((p) => bot.entity.position.distanceTo(p) <= radius);
  for (const p of [...known, ...(opts.also ?? [])]) {
    if (!positions.some((q) => q.equals(p))) positions.push(p);
  }
  positions.sort((a, b) => bot.entity.position.distanceTo(a) - bot.entity.position.distanceTo(b));

  let scanned = 0;
  const visited = new Set<string>();
  for (const pos of positions) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    if (scanned >= maxContainers || Date.now() > deadline) break;
    const vkey = `${pos.x},${pos.y},${pos.z}`;
    if (visited.has(vkey)) continue;
    visited.add(vkey);

    onActivity(`Marking storage: @${pos.x},${pos.y},${pos.z}`);
    try {
      const block = await comeToContainer(instance, pos, token);
      if (!block) {
        index.remove(pos.x, pos.y, pos.z, dimension);
        continue;
      }
      await visit(instance, index, block);
      const half = otherHalf(bot, block);
      if (half) visited.add(`${half.x},${half.y},${half.z}`);
      scanned++;
      await sleep(60);
    } catch (e) {
      if (token.cancelled) throw e;
      index.noteFailure(pos.x, pos.y, pos.z, dimension);
      instance
        .getLogger()
        .debug?.(`Storage scan skip @${pos.x},${pos.y},${pos.z}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { scanned, found: positions.length };
}

/** Rough free capacity for an item in the bot inventory (empty slots × stack + partial stacks). */
export function inventorySpaceFor(bot: Bot, itemName: string): number {
  const n = itemName.replace(/^minecraft:/, "");
  const def = bot.registry.itemsByName[n];
  const stackSize = def?.stackSize ?? 64;
  const empty = bot.inventory.emptySlotCount();
  let partial = 0;
  for (const it of bot.inventory.items()) {
    if (it.name === n && it.count < stackSize) partial += stackSize - it.count;
  }
  return empty * stackSize + partial;
}

export interface StorageWant {
  /** any of these item names will do */
  names: string[];
  count: number;
}

/**
 * Withdraw up to `count` of any of `itemNames` from indexed containers,
 * walking to each and updating the ledger live.
 */
export async function fetchFromStorage(
  instance: BotInstance,
  index: ChestStockIndex,
  itemNames: string[],
  count: number,
  token: TaskToken,
  onActivity: (label: string) => void = () => {}
): Promise<number> {
  return fetchManyFromStorage(instance, index, [{ names: itemNames, count }], token, onActivity);
}

/**
 * Withdraw several materials in one round: every container is opened once and gives
 * everything on the list it holds. Returns how many items were gained in total.
 */
export async function fetchManyFromStorage(
  instance: BotInstance,
  index: ChestStockIndex,
  wants: StorageWant[],
  token: TaskToken,
  onActivity: (label: string) => void = () => {}
): Promise<number> {
  const bot = requireBot(instance);
  const list = wants
    .map((w) => ({ names: new Set(w.names.map((n) => n.replace(/^minecraft:/, ""))), count: Math.max(0, Math.floor(w.count)) }))
    .filter((w) => w.count > 0 && w.names.size > 0)
    .map((w) => ({ ...w, before: invCount(bot, w.names) }));
  if (!list.length) return 0;
  const dimension = instance.runtime.dimension;
  const stillNeeded = (w: (typeof list)[number]) => w.count - (invCount(bot, w.names) - w.before);

  let guard = 0;
  while (guard++ < 12) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    const open = list.filter((w) => stillNeeded(w) > 0);
    if (!open.length) break;
    const allNames = open.flatMap((w) => [...w.names]);
    const target = index.containersWith(allNames)[0];
    if (!target) break;

    const space = Math.max(...allNames.map((n) => inventorySpaceFor(bot, n)));
    if (space <= 0) {
      onActivity("Inventory full — cannot withdraw from storage");
      break;
    }

    onActivity(`Fetching from storage: @${target.x},${target.y},${target.z}`);
    try {
      const block = await comeToContainer(instance, target, token);
      if (!block) {
        index.remove(target.x, target.y, target.z, dimension);
        continue;
      }
      await visit(instance, index, block, async (container, live) => {
        for (const w of open) {
          let need = stillNeeded(w);
          for (const it of live) {
            if (need <= 0) break;
            const n = it.name.replace(/^minecraft:/, "");
            if (!w.names.has(n)) continue;
            const amount = Math.min(need, it.count, spaceInWindow(bot, container, n));
            if (amount <= 0) continue;
            await boundedOp(container.withdraw(it.type, it.metadata ?? null, amount), token, 8_000, "withdraw");
            index.applyWithdraw(target.x, target.y, target.z, dimension, n, amount);
            need -= amount;
            onActivity(`Withdrawn: ${n} ×${amount}`);
            await sleep(60);
          }
        }
      });
    } catch (e) {
      if (token.cancelled) throw e;
      index.noteFailure(target.x, target.y, target.z, dimension);
      instance
        .getLogger()
        .warn("Storage fetch failed", `${target.x},${target.y},${target.z}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return list.reduce((sum, w) => sum + Math.max(0, invCount(bot, w.names) - w.before), 0);
}

/** Room for an item while a container is open (bot.inventory only catches up on close). */
function spaceInWindow(bot: Bot, container: OpenContainer, itemName: string): number {
  if (typeof container.emptySlotCount !== "function" || typeof container.items !== "function") {
    return inventorySpaceFor(bot, itemName);
  }
  const stackSize = bot.registry.itemsByName[itemName]?.stackSize ?? 64;
  const partial = container.items().reduce((sum, it) => sum + (it.name === itemName ? Math.max(0, stackSize - it.count) : 0), 0);
  return container.emptySlotCount() * stackSize + partial;
}

/**
 * Free inventory slots by depositing non-essential items into the nearest
 * indexed container. Protects tools, food, scaffold blocks and `protect` names.
 */
export async function makeInventoryRoom(
  instance: BotInstance,
  index: ChestStockIndex,
  protect: Set<string>,
  slotsWanted: number,
  token: TaskToken,
  onActivity: (label: string) => void = () => {}
): Promise<boolean> {
  const bot = requireBot(instance);
  if (bot.inventory.emptySlotCount() >= slotsWanted) return true;
  const dimension = instance.runtime.dimension;

  const isProtected = (name: string): boolean => {
    if (protect.has(name)) return true;
    if (instance.config.inventory.keepItems.includes(name)) return true;
    if (instance.config.movement.scaffoldBlocks.includes(name)) return true;
    if (/_pickaxe$|_axe$|_shovel$|_sword$|_hoe$|shears$|bucket$/.test(name)) return true;
    if (/_helmet$|_chestplate$|_leggings$|_boots$|shield$/.test(name)) return true;
    if (name.endsWith("_shulker_box") || name === "shulker_box") return true;
    const def = bot.registry.foodsByName?.[name];
    if (def) return true;
    return false;
  };

  for (const target of index.usable()) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    if (bot.inventory.emptySlotCount() >= slotsWanted) return true;
    onActivity(`Depositing extras: @${target.x},${target.y},${target.z}`);
    try {
      const block = await comeToContainer(instance, target, token);
      if (!block) {
        index.remove(target.x, target.y, target.z, dimension);
        continue;
      }
      await visit(instance, index, block, async (container) => {
        for (const it of bot.inventory.items()) {
          if ((container.emptySlotCount?.() ?? bot.inventory.emptySlotCount()) >= slotsWanted) break;
          if (isProtected(it.name)) continue;
          if (!container.deposit) break;
          try {
            await boundedOp(container.deposit(it.type, it.metadata ?? null, it.count), null, 8_000, "deposit");
            index.applyDeposit(target.x, target.y, target.z, dimension, it.name, it.count);
            onActivity(`Deposited: ${it.name} ×${it.count}`);
            await sleep(60);
          } catch {
            break; // container full
          }
        }
      });
    } catch (e) {
      if (token.cancelled) throw e;
      index.noteFailure(target.x, target.y, target.z, dimension);
    }
  }
  return bot.inventory.emptySlotCount() >= slotsWanted;
}
