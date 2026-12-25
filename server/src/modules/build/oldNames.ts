import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { BotInstance } from "../../core/BotInstance";
import type { ScaffoldTracker } from "./scaffold";
import { nameToday, oldNumbers, parseState, POTTED, toldBy } from "./schem";

/**
 * Before 1.13 the game knew blocks and items by a number and a data value: "planks 2" is what is called
 * birch_planks today. Schematics and everything the build knows about blocks use the names of today, so on
 * such a server the build sees the bot through a view that does the same. From 1.13 on it gets the bot itself.
 */

type Props = Record<string, string | number | boolean>;
type Item = NonNullable<Bot["heldItem"]>;
interface Def {
  id: number;
  name: string;
  metadata?: number;
}
type Defs = Record<string, Def>;
/** A version's data, or the registry of a bot. */
interface GameData {
  version?: { "<"?(v: string): boolean };
  blocks: Record<number, Def | undefined>;
  items: Record<number, Def | undefined>;
  foodsByName?: Record<string, unknown>;
  blockCollisionShapes?: { blocks: Record<string, number | number[]>; shapes: Record<string, number[][]> };
}
interface OldGame {
  /** "5:2" -> birch_planks */
  blocks: Map<string, string>;
  items: Map<string, string>;
  /** the same data, to be found by the names of today */
  registry: GameData & { blocksByName: Defs; itemsByName: Defs };
}

/** What the number alone calls a bed, a banner, a head or a pot, whatever its colour or content. */
function byNumber(name: string): string {
  const wall = name.includes("_wall_") ? "_wall" : "";
  if (name.endsWith("_bed")) return "red_bed";
  if (name.endsWith("_banner")) return `white${wall}_banner`;
  if (/_(skull|head)$/.test(name) && name !== "piston_head") return `skeleton${wall}_skull`;
  return name.startsWith("potted_") ? "flower_pot" : name;
}

const games = new WeakMap<object, OldGame | null>();

/** The names of a version from before 1.13, null for all others. */
function oldGame(data: GameData | null | undefined): OldGame | null {
  if (!data) return null;
  let game = games.get(data);
  if (game === undefined) games.set(data, (game = data.version?.["<"]?.("1.13") ? readNames(data) : null));
  return game;
}

const like = (def: Def, name: string, metadata: number): Def => Object.assign(Object.create(def) as Def, { name, metadata });
/** What the version itself calls it. */
const ownName = (def: Def) => (Object.getPrototypeOf(def) as Def).name;

function readNames(data: GameData): OldGame {
  const numbers = oldNumbers();
  const blocks = new Map<string, string>();
  const items = new Map<string, string>();
  const blocksByName = Object.create(null) as Defs;
  const itemsByName = Object.create(null) as Defs;
  const shapes = Object.create(null) as Record<string, number[]>;
  const read = (key: string) => key.split(":").map(Number) as [number, number];

  for (const [key, state] of Object.entries(numbers.blocks)) {
    const [id, metadata] = read(key);
    const def = data.blocks[id];
    if (!def) continue;
    const { name, properties } = parseState(state);
    const today = name === "cauldron" && Number(properties?.level) > 0 ? "water_cauldron" : nameToday(name);
    blocks.set(key, today);
    blocksByName[today] ??= like(def, today, metadata);
    const shape = data.blockCollisionShapes?.blocks[def.name];
    if (shape !== undefined) (shapes[today] ??= []).push(Array.isArray(shape) ? (shape[metadata] ?? shape[0]!) : shape);
  }
  // in a pot can be what is a small plant
  for (const id of new Set(Object.values(POTTED)))
    for (let metadata = 0; metadata < 16; metadata++) {
      const plant = numbers.blocks[`${id}:${metadata}`];
      const pot = plant && blocksByName.flower_pot;
      if (pot) blocksByName[`potted_${nameToday(parseState(plant).name)}`] ??= like(data.blocks[pot.id]!, `potted_${nameToday(parseState(plant).name)}`, 0);
    }
  const redBedsOnly = data.version!["<"]!("1.12");
  for (const [key, state] of Object.entries(numbers.items)) {
    const [id, metadata] = read(key);
    const def = data.items[id];
    if (!def) continue;
    const name = nameToday(parseState(state).name);
    const today = redBedsOnly && name.endsWith("_bed") ? "red_bed" : name;
    items.set(key, today);
    if (itemsByName[today]) continue;
    itemsByName[today] = like(def, today, metadata);
    // the number of the block says nothing about the colour of a bed or a banner and whose head it is
    for (const kind of [today, today.replace(/_(banner|skull|head)$/, "_wall_$1")]) {
      const block = blocksByName[byNumber(kind)];
      if (block) blocksByName[kind] ??= like(data.blocks[block.id]!, kind, block.metadata!);
    }
  }
  const foods = Object.values(itemsByName).filter((i) => data.foodsByName?.[ownName(i)]);
  const registry = Object.assign(Object.create(data) as OldGame["registry"], {
    blocksByName,
    itemsByName,
    foodsByName: Object.fromEntries(foods.map((i) => [i.name, i])),
    blockCollisionShapes: data.blockCollisionShapes && { shapes: data.blockCollisionShapes.shapes, blocks: shapes }
  });
  games.set(registry, null); // these are the names of today already
  return { blocks, items, registry };
}

/** The names of today a version has, for versions from before 1.13; null for all others. */
export function knownBefore113(data: object): ((name: string) => boolean) | null {
  const game = oldGame(data as GameData);
  return game && ((name) => name in game.registry.blocksByName || name in game.registry.itemsByName);
}

/** The thing itself behind a view. */
const originals = new WeakMap<object, object>();
export const rawOf = <T>(x: T): T => (typeof x === "object" && x !== null ? ((originals.get(x) as T | undefined) ?? x) : x);

const gameOf = (bot: Bot): OldGame | null => oldGame(rawOf(bot).registry as unknown as GameData | undefined);

/** What each bot is building right now. */
const plans = new WeakMap<Bot, ScaffoldTracker>();
export const planOf = (bot: Bot): ScaffoldTracker | undefined => plans.get(rawOf(bot));
export function setPlan(bot: Bot, plan: ScaffoldTracker | null): void {
  if (plan) plans.set(rawOf(bot), plan);
  else plans.delete(rawOf(bot));
}

/** The data beside a block, without the types. */
function extraOf(block: Block): Record<string, unknown> | null {
  const { value } = (block as unknown as { entity?: { value?: Record<string, { value: unknown } | undefined> } }).entity ?? {};
  return value ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, v?.value])) : null;
}

/** What a block is called today, and its state as far as the old block has one. */
function todayOf(bot: Bot, game: OldGame, block: Block): { name: string; properties: Props } {
  const { waterlogged: _, ...properties } = block.getProperties() as Props;
  const plain = (b: Block) => game.blocks.get(`${b.type}:${b.metadata}`) ?? game.blocks.get(`${b.type}:0`) ?? b.name;
  const beside = (dy: number) => {
    const b = bot.blockAt(block.position.offset(0, dy, 0));
    return b?.type === block.type ? b : null;
  };
  const name = plain(block);
  if (name.endsWith("_door")) {
    // the lower half knows facing and open, the upper one hinge and powered
    const lower = properties.half === "lower";
    const other = beside(lower ? 1 : -1)?.getProperties() as Props | undefined;
    for (const k of lower ? ["hinge", "powered"] : ["facing", "open"]) {
      if (other && other.half !== properties.half) properties[k] = other[k]!;
      else delete properties[k];
    }
  } else if (properties.half === "upper") {
    // only the lower half of a tall flower knows which one it is
    const below = beside(-1);
    if (below) return { name: plain(below), properties };
  } else if (/(^|_)chest$/.test(name)) {
    delete properties.type; // two side by side are always one
  } else if (properties.face === "floor" || properties.face === "ceiling") {
    delete properties.facing; // a lever there only knows two directions, a button none
  } else if (/^(red_bed|white_(wall_)?banner|skeleton_(wall_)?skull|flower_pot)$/.test(name)) {
    const extra = extraOf(block);
    if (extra) {
      const told = toldBy(extra, name, properties);
      return { name: nameToday(told.name), properties: told.properties! };
    }
    // the server said nothing more: it is taken for the right one, else it would be dug out and placed for ever
    if (name.endsWith("skull")) delete properties.rotation;
    const { x, y, z } = block.position;
    const planned = planOf(bot)?.plannedName(x, y, z);
    if (planned && name !== "flower_pot" && byNumber(planned) === name) return { name: planned, properties };
  }
  return { name, properties };
}

/** The name of today for a block from any part of the program. */
export function nameOf(bot: Bot, block: Block): string {
  const game = originals.has(block) ? null : gameOf(bot);
  return game ? todayOf(rawOf(bot), game, block).name : block.name;
}

/** The name an item has on this server, and the names of today for one from there: "planks" are six kinds. */
export function nameThere(bot: Bot | null, name: string): string {
  const def = bot && gameOf(bot)?.registry.itemsByName[name];
  return def ? ownName(def) : name;
}
export function namesToday(bot: Bot | null, name: string): string[] {
  const kinds = Object.values((bot && gameOf(bot)?.registry.itemsByName) || {}).filter((i) => ownName(i) === name);
  return kinds.length ? kinds.map((i) => i.name) : [name];
}

/** The same object, with some members of its own. Everything else goes to the original, and never with a view in its place. */
function viewOn<T extends object>(target: T, members: Partial<Record<keyof T, () => unknown>>): T {
  const bound = new WeakMap<object, unknown>();
  const view = new Proxy(target, {
    get(_, key) {
      const own = Object.prototype.hasOwnProperty.call(members, key) ? members[key as keyof T] : undefined;
      if (own) return own();
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      let fn = bound.get(value);
      if (!fn) bound.set(value, (fn = (...args: unknown[]) => value.apply(target, args.map(rawOf))));
      return fn;
    },
    set: (_, key, value) => Reflect.set(target, key, value, target)
  });
  originals.set(view, target);
  return view;
}

function blockView(bot: Bot, game: OldGame, block: Block | null): Block | null {
  if (!block) return null;
  let today: ReturnType<typeof todayOf> | undefined;
  const told = () => (today ??= todayOf(bot, game, block));
  const view = Object.create(block, { name: { get: () => told().name, enumerable: true }, getProperties: { value: () => ({ ...told().properties }) } }) as Block;
  originals.set(view, block);
  return view;
}

function itemView<T extends Item | null | undefined>(game: OldGame, item: T): T {
  if (!item) return item;
  // the data value of a tool is how much it was used
  const name = game.items.get(`${item.type}:${item.metadata}`) ?? game.items.get(`${item.type}:0`) ?? item.name;
  const view = Object.create(item, { name: { value: name, enumerable: true } }) as object;
  originals.set(view, item);
  return view as T;
}

type Window = { slots: Array<Item | null>; items(): Item[]; containerItems?(): Item[] };
function windowView<T extends object>(game: OldGame, window: T): T {
  const w = window as unknown as Window;
  const list = (items: Item[]) => items.map((i) => itemView(game, i));
  const items = () => list(w.items());
  const containerItems = () => list(w.containerItems!());
  return viewOn(w, { slots: () => w.slots.map((i) => itemView(game, i)), items: () => items, containerItems: w.containerItems && (() => containerItems) }) as unknown as T;
}

/** One view for each thing, so that it can be told apart and remembered like the thing itself. */
const views = new WeakMap<object, object>();
function viewed<T extends object>(target: T, make: () => T): T {
  let view = views.get(target) as T | undefined;
  if (!view) views.set(target, (view = make()));
  return view;
}

function botView(bot: Bot): Bot {
  const game = gameOf(bot);
  if (!game) return bot;
  return viewed(bot, () => {
    const blockAt = (...args: Parameters<Bot["blockAt"]>) => blockView(bot, game, bot.blockAt(...args));
    const opener = bot as unknown as { openContainer(...args: unknown[]): Promise<object> };
    const openContainer = async (...args: unknown[]) => windowView(game, await opener.openContainer(...args.map(rawOf)));
    return viewOn(bot, {
      registry: () => game.registry,
      heldItem: () => itemView(game, bot.heldItem),
      inventory: () => viewed(bot.inventory, () => windowView(game, bot.inventory)),
      blockAt: () => blockAt,
      openContainer: () => openContainer
    });
  });
}

/** The bot instance as the build sees it: itself, or on a server before 1.13 a view with the names of today. */
export function viewOf(instance: BotInstance): BotInstance {
  if (originals.has(instance) || !instance.bot || !gameOf(instance.bot)) return instance;
  return viewed(instance, () => viewOn(instance, { bot: () => instance.bot && botView(instance.bot) }));
}
