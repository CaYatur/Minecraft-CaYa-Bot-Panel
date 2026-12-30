import type { Bot } from "mineflayer";
import { installBlockCache } from "./blockCache";
import { installShiftedBlocks } from "./shiftedBlocks";
import { installNearestBlocks } from "./nearestBlocks";
import { installSearchBudget } from "./searchBudget";
import { CLICKABLE } from "../modules/build/aim";

/**
 * Repairs of the bot library that have nothing to do with a certain server: recipes that bots of
 * different versions took from each other, dropped items that could not be read on 1.8, and the
 * entity names of 1.8-1.10.
 */

/** 1.8-1.10 name entities after their class; the rest of the panel knows the names used since 1.11. */
const OLD_NAMES: Record<string, string> = {
  PigZombie: "zombie_pigman",
  LavaSlime: "magma_cube",
  WitherBoss: "wither",
  MushroomCow: "mooshroom",
  SnowMan: "snow_golem",
  Ozelot: "ocelot",
  VillagerGolem: "iron_golem",
  EntityHorse: "horse",
  MinecartRideable: "minecart",
  PrimedTnt: "tnt",
  EnderCrystal: "end_crystal",
  ThrownEgg: "egg",
  ThrownEnderpearl: "ender_pearl",
  FallingSand: "falling_block",
  EyeOfEnderSignal: "eye_of_ender_signal",
  ThrownPotion: "potion",
  ThrownExpBottle: "xp_bottle",
  FireworksRocketEntity: "fireworks_rocket",
  XPOrb: "experience_orb",
  "Fishing Float": "fishing_bobber",
  "Fishing Hook": "fishing_bobber",
  "Dragon Fireball": "dragon_fireball"
};

export function modernEntityName(name: string): string {
  if (!/[A-Z]/.test(name)) return name;
  return OLD_NAMES[name] ?? name.replace(/([a-z])([A-Z])/g, "$1_$2").replace(/ /g, "_").toLowerCase();
}

type RawItem = { blockId?: number; itemId?: number; itemCount?: number };
type EntityLike = { name?: string; metadata?: unknown };
type EntityProto = { getDroppedItem?: (this: EntityLike) => unknown };

/** The item in the data of a dropped item, wherever this version keeps it; null while it has not arrived. */
export function readDroppedItem(entity: EntityLike, parse: (raw: unknown) => unknown): unknown {
  if (!/^(item|item_stack)$/i.test(entity.name ?? "")) return null;
  const data = Object.values((entity.metadata as Record<string, unknown> | undefined) ?? {});
  const raw = data.find((v) => {
    const i = v as RawItem | null;
    return i && typeof i === "object" && typeof i.itemCount === "number" && (i.blockId ?? i.itemId ?? -1) >= 0;
  });
  if (!raw) return null;
  try {
    return parse(raw);
  } catch {
    return null;
  }
}

type AirBot = {
  entity?: { id?: number };
  oxygenLevel?: number;
  _client?: { prependListener?(e: string, f: (p: { entityId: number }) => void): unknown; on(e: string, f: () => void): unknown };
};

/** The library takes the air of every creature in sight for the bot's own: a squid on land, a friend under water. */
export function installOwnAir(bot: AirBot): void {
  const client = bot._client;
  if (!client?.prependListener) return;
  let own = true;
  let air = bot.oxygenLevel;
  Object.defineProperty(bot, "oxygenLevel", {
    configurable: true,
    enumerable: true,
    get: () => air,
    set: (level: number) => {
      if (own) air = level;
    }
  });
  client.prependListener("entity_metadata", (p) => (own = p.entityId === bot.entity?.id));
  // a new body has all its air, and the server does not mention it
  client.on("respawn", () => (air = air === undefined ? air : 20));
}

/** Seconds without the ground under its feet before the bot gives that connection up. */
const LOST_SECONDS = 10;

/**
 * A server before 1.9 can lose a player whom it teleports far away soon after the login: it answers commands, but
 * sends no part of the world any more, and nothing but a new connection helps. True for a second in which that is so.
 */
export function lostGround(): { sent(): void; second(grounded: boolean): boolean } {
  let any = false;
  let without = 0;
  return {
    sent: () => {
      any = true;
    },
    second: (grounded) => {
      without = grounded || !any ? 0 : without + 1;
      return without === LOST_SECONDS;
    }
  };
}

export function installLostGround(bot: Bot, lost: () => void): void {
  const old = () => (bot.registry as unknown as { version?: { "<"?(v: string): boolean } } | undefined)?.version?.["<"]?.("1.9");
  let look = lostGround();
  // another world, or another server behind a proxy: nothing is known of what it sends
  bot.on("respawn", () => {
    look = lostGround();
  });
  bot.on("chunkColumnLoad", () => look.sent());
  const timer = setInterval(() => {
    if (!bot.entity?.position || !old()) return;
    if (look.second(bot.blockAt(bot.entity.position) !== null)) lost();
  }, 1_000);
  timer.unref?.();
  bot.once("end", () => clearInterval(timer));
}

/**
 * The route finder sneaks before it puts a block against one that reacts to a click. Its list is older than decorated
 * pots, shelves and most trapdoors: a pot took the block in. Gates are left out, it takes those from the list to be opened.
 */
export function sneakAtClickable(names: readonly string[]): void {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const list = require("mineflayer-pathfinder/lib/interactable.json") as string[];
  for (const name of names) if (CLICKABLE.test(name) && !name.includes("gate") && !list.includes(name)) list.push(name);
}

export function installLibraryFixes(bot: Bot): void {
  installSearchBudget();
  const known = bot.registry?.blocksByName;
  if (known) sneakAtClickable(Object.keys(known));
  installOwnAir(bot as unknown as AirBot);
  const b = bot as unknown as {
    registry: unknown;
    entity?: object;
    recipesFor?: (...a: unknown[]) => unknown;
    recipesAll?: (...a: unknown[]) => unknown;
    once(e: string, f: () => void): void;
    on(e: string, f: (x: EntityLike) => void): void;
  };

  const fixEntities = () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Item = require("prismarine-item")(b.registry) as { fromNotch(raw: unknown): unknown };
    const proto = b.entity && (Object.getPrototypeOf(b.entity) as EntityProto);
    if (!proto?.getDroppedItem) return;
    // thrown while the library handles a packet, an error here ends the connection
    proto.getDroppedItem = function () {
      return readDroppedItem(this, (raw) => Item.fromNotch(raw));
    };
  };

  const install = () => {
    installShiftedBlocks(bot);
    installBlockCache(bot);
    installNearestBlocks(bot);
    // The library keeps the recipes of the version loaded last for all bots of the process.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const load = require("prismarine-recipe") as (registry: unknown) => unknown;
    for (const name of ["recipesFor", "recipesAll"] as const) {
      const original = b[name];
      if (typeof original !== "function") continue;
      b[name] = (...args: unknown[]) => {
        load(b.registry);
        return original(...args);
      };
    }
  };

  b.on("entitySpawn", (e) => {
    if (e.name) e.name = modernEntityName(e.name);
  });
  if (b.recipesFor) install();
  else b.once("inject_allowed", install); // the library's own listener came first
  b.once("login", fixEntities);
}
