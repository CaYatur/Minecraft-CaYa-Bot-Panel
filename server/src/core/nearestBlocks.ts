import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";

/**
 * The block search of the library stops as soon as the 16-block section the bot is in holds enough
 * blocks. What lies in the section next to it is then missed, even one step away: the bot walked to
 * a chest at the other end of the room, or dug the far side of a hill. This search returns the
 * nearest blocks, and takes no longer: it looks at farther sections only while they can hold a
 * nearer block, and compares numbers before it reads a block.
 */

type BlockLike = { type: number };
type Match = (block: BlockLike | null) => boolean;
interface Options {
  matching: number | number[] | Match;
  point?: Vec3;
  maxDistance?: number;
  count?: number;
  useExtraInfo?: boolean | Match;
  /** Asked about every matching place before its block is read; see quickLook. */
  cell?: (x: number, y: number, z: number) => boolean;
}
interface Column {
  sections: ({ palette?: number[] | null } | null | undefined)[];
  getBlockStateId(pos: { x: number; y: number; z: number }): number;
}
interface BotLike {
  registry: unknown;
  entity: { position: Vec3 };
  game: { minY?: number; height?: number };
  world: { getColumn(x: number, z: number): Column | null | undefined };
  blockAt(pos: Vec3, extraInfos?: boolean): BlockLike | null;
  findBlocks(options: Options): Vec3[];
}

type Seen = { name: string; boundingBox: string };
const kindsOf = new WeakMap<object, Map<number, Seen>>();

/**
 * Name and shape of a place, and nothing else. A search through solid rock asks some hundred
 * thousand times what lies beside a stone; with whole blocks that held up every bot for half a second.
 */
export function quickLook(target: Bot): (x: number, y: number, z: number) => Seen | null {
  const bot = target as unknown as BotLike;
  let kinds = kindsOf.get(bot);
  if (!kinds) kindsOf.set(bot, (kinds = new Map()));
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Block = require("prismarine-block")(bot.registry) as { fromStateId(state: number, biome: number): BlockLike & Seen };
  const cell = new Vec3(0, 0, 0); // the chunks of 1.8 want a real one
  let [cx, cz] = [NaN, NaN];
  let column: Column | null | undefined;
  return (x, y, z) => {
    if (x >> 4 !== cx || z >> 4 !== cz) column = bot.world.getColumn((cx = x >> 4), (cz = z >> 4));
    if (!column) return null;
    [cell.x, cell.y, cell.z] = [x & 15, y, z & 15];
    const state = column.getBlockStateId(cell);
    let seen = kinds!.get(state);
    if (!seen) {
      const { name, boundingBox } = Block.fromStateId(state, 0);
      kinds!.set(state, (seen = { name, boundingBox }));
    }
    return seen;
  };
}

/** How far the nearest cell of a section is along one axis. */
const gap = (at: number, from: number) => (at < from ? from - at : at > from + 15 ? at - from - 15 : 0);

export function installNearestBlocks(target: Bot): void {
  const bot = target as unknown as BotLike;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Block = require("prismarine-block")(bot.registry) as { fromStateId(state: number, biome: number): BlockLike };

  bot.findBlocks = (options) => {
    const { matching } = options;
    const types = typeof matching === "function" ? null : Array.isArray(matching) ? matching : [matching];
    const matches: Match = types ? (b) => b !== null && types.includes(b.type) : (matching as Match);
    const extra = options.useExtraInfo ?? false;
    const point = (options.point ?? bot.entity.position).floored();
    const maxDistance = options.maxDistance || 16;
    const count = options.count || 1;
    const full: (p: Vec3) => boolean =
      typeof extra === "function"
        ? (p) => {
            const b = bot.blockAt(p, true);
            return matches(b) && extra(b);
          }
        : (p) => matches(bot.blockAt(p, extra));

    // Kinds of blocks that cannot match are left out by their number, except when the caller wants
    // to look at signs and the like, which the number does not tell.
    const kinds = new Map<number, boolean>();
    const possible = (state: number) => {
      let known = kinds.get(state);
      if (known === undefined) kinds.set(state, (known = Boolean(matches(Block.fromStateId(state, 0)))));
      return known;
    };

    const minY = bot.game.minY ?? 0;
    const height = bot.game.height ?? 256;
    const limit = maxDistance * maxDistance;
    const sections: { x: number; y: number; z: number; index: number; column: Column; near: number }[] = [];
    for (let x = (point.x - maxDistance) >> 4; x <= (point.x + maxDistance) >> 4; x++)
      for (let z = (point.z - maxDistance) >> 4; z <= (point.z + maxDistance) >> 4; z++) {
        const flat = gap(point.x, x * 16) ** 2 + gap(point.z, z * 16) ** 2;
        if (flat > limit) continue;
        const column = bot.world.getColumn(x, z);
        if (!column) continue;
        for (let index = 0; index < height >> 4; index++) {
          const y = minY + index * 16;
          const near = flat + gap(point.y, y) ** 2;
          if (near > limit) continue;
          const section = column.sections[index];
          if (extra !== true && (!section || (section.palette && !section.palette.some(possible)))) continue;
          sections.push({ x: x * 16, y, z: z * 16, index, column, near });
        }
      }
    sections.sort((a, b) => a.near - b.near);

    let found: { p: Vec3; d: number }[] = [];
    let worst = Infinity; // of the wanted number of blocks
    for (const s of sections) {
      if (s.near >= worst) break;
      const cell = new Vec3(0, 0, 0);
      for (let x = 0; x < 16; x++)
        for (let y = 0; y < 16; y++)
          for (let z = 0; z < 16; z++) {
            const d = (s.x + x - point.x) ** 2 + (s.y + y - point.y) ** 2 + (s.z + z - point.z) ** 2;
            if (d > limit || d >= worst) continue;
            if (extra !== true) {
              cell.x = x;
              cell.y = s.y + y;
              cell.z = z;
              if (!possible(s.column.getBlockStateId(cell))) continue;
            }
            if (options.cell && !options.cell(s.x + x, s.y + y, s.z + z)) continue;
            const p = new Vec3(s.x + x, s.y + y, s.z + z);
            if (full(p)) found.push({ p, d });
          }
      if (found.length >= count) {
        found.sort((a, b) => a.d - b.d);
        found = found.slice(0, count);
        worst = found[count - 1]!.d;
      }
    }
    return found.sort((a, b) => a.d - b.d).map((f) => f.p);
  };
}
