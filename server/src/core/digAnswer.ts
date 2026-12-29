import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";

/**
 * What the server makes of a dig. The library takes a block out of the bot's world as soon as it has sent the end
 * of the dig. The server may see it otherwise: when it or the line stood still, begin and end of several digs
 * arrive together. It breaks the first of those blocks a moment later by itself and drops the others. It says so
 * when the next dig begins, but nothing after the last one, nor about a block too far away. The bot saw air there
 * for good: it counted the block as mined, walked against it and left it in its builds.
 *
 * From 1.19 on a player numbers what he does with blocks and items, all of it with one counter, and the server
 * names the number once it has dealt with it. From 1.14.4 to 1.18.2 it names the block that is there. When
 * the answer to a dig has come and the server has said nothing about the cell, the block still stands and goes
 * back into the bot's world. Older servers give no answer, but say of every block that it is gone or send it
 * again: there the bot only has to wait for that before it calls the work done.
 */

type Params = Record<string | symbol, unknown>;
type Cell = { x: number; y: number; z: number };
type Write = (name: string, params: Params) => void;

/** In the params of a click: is told its number when the packet leaves. */
export const ON_NUMBER = Symbol("caya.onNumber");

interface Dug {
  cell: Vec3;
  /** what stood there */
  was: number;
  /** when the library took it out */
  at: number;
  /** how long the dig took, in ms */
  took: number;
  /** when the end of the dig left, and its number */
  sent: number | null;
  number: number;
  /** when the block goes back, once the server has answered */
  due: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** it went back; kept to see whether that was too early */
  back: boolean;
}

/** On top of the time the server may need to break a block that waits. */
const MARGIN_MS = 150;
/** Digs nobody answers are forgotten. */
const FORGET_MS = 10_000;
/** A server that takes one block after the other back does not want them dug; the bot leaves them alone, as it did before. */
const MAX_IN_ROW = 6;
const MAX_PER_CELL = 2;

interface DigAnswers {
  /** what the bot does gets its number here */
  numbers: boolean;
  /** digs the server has not dealt with yet, or has not said a word about */
  open(): number;
  /** cells dug for nothing, see dugBefore */
  again: Map<string, Again>;
}
/** when it was dug, and when the server broke it after all */
type Again = { at: number; gone: number };
const installed = new WeakMap<Bot, DigAnswers>();
const keyOf = (c: Cell) => `${c.x},${c.y},${c.z}`;

/** Clicks get their number when they leave, see ON_NUMBER. */
export const numbersClicks = (bot: Bot): boolean => installed.get(bot)?.numbers ?? false;
/** Digs the server has not dealt with yet; none when it does not say. */
export const digsOpen = (bot: Bot): number => installed.get(bot)?.open() ?? 0;
/** Waits for what the server makes of the last digs, 3 s at most; false when it has dealt with all of them already. */
export async function digsSettled(bot: Bot, token: { cancelled: boolean }): Promise<boolean> {
  if (!digsOpen(bot)) return false;
  for (const until = Date.now() + 3_000; digsOpen(bot) && !token.cancelled && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
  return true;
}
/** For whoever counts dug blocks, since when: this one had been dug before, for nothing, and is counted already. */
export function dugBefore(bot: Bot, cell: Cell, since: number): boolean {
  const again = installed.get(bot)?.again;
  const mark = again?.get(keyOf(cell));
  again?.delete(keyOf(cell));
  // broken by the server while the bot was turning to it is still the same block, a second later it is another one
  return mark !== undefined && mark.at >= since && Date.now() - mark.gone < 1_000;
}

/** Call it before the packets are put in order for the tick: a number is given to a packet when it really leaves. */
export function installDigAnswer(bot: Bot, tell: (text: string) => void = () => {}): void {
  const raw = bot as unknown as {
    _client?: { write: Write; on(name: string, fn: (packet: Params) => void): unknown };
    _updateBlockState?: (cell: Vec3, state: number) => void;
    registry?: { protocol?: { play?: Record<string, { types?: Record<string, unknown> }> } };
  };
  const client = raw._client;
  if (typeof client?.write !== "function") return;
  const leave: Write = client.write.bind(client);

  const digs = new Map<string, Dug>();
  /** how often a cell got its block back */
  const returned = new Map<string, number>();
  const again = new Map<string, Again>();
  let numbers = false;
  let count = 0;
  let begun: { key: string; at: number } | null = null;
  /** the end of a dig that has left before the library took the block out */
  let ended: { key: string; number: number } | null = null;
  let own = false;
  let inRow = 0;
  /** how long the server takes to say that a block is gone, in ms */
  let usual: number | null = null;

  const drop = (key: string) => {
    const dug = digs.get(key);
    if (dug?.timer) clearTimeout(dug.timer);
    digs.delete(key);
  };
  const forget = () => {
    for (const key of [...digs.keys()]) drop(key);
    returned.clear();
    again.clear();
    begun = ended = null;
    inRow = 0;
  };

  const numbered = (params: Params): Params => {
    count++;
    (params[ON_NUMBER] as ((n: number) => void) | undefined)?.(count);
    return { ...params, sequence: count };
  };
  const digLeaves = (params: Params): Params => {
    const what = Number(params.status);
    // a dig that is broken off and an item that is dropped or let go have no number
    if (what !== 0 && what !== 2) return numbers ? { ...params, sequence: 0 } : params;
    const out = numbers ? numbered(params) : params;
    const key = keyOf(params.location as Cell);
    if (what === 0) begun = { key, at: Date.now() };
    else {
      const dug = digs.get(key);
      if (dug && dug.sent === null) Object.assign(dug, { sent: Date.now(), number: count });
      else {
        ended = { key, number: count };
        queueMicrotask(() => (ended = null));
      }
    }
    return out;
  };

  /** The library takes a block out of the bot's world. */
  const takenOut = (cell: Vec3, was: number) => {
    const key = keyOf(cell);
    const now = Date.now();
    drop(key);
    for (const [k, d] of digs) if (now - d.at > FORGET_MS && !d.timer) drop(k);
    for (const [k, m] of again) if (now - m.gone > FORGET_MS) again.delete(k);
    const left = ended?.key === key ? ended : null;
    digs.set(key, { cell, was, at: now, took: begun?.key === key ? now - begun.at : 0, sent: left ? now : null, number: left?.number ?? 0, due: null, timer: null, back: false });
    begun = ended = null;
  };

  const answered = (dug: Dug, refused = false) => {
    if (dug.sent === null || dug.due !== null) return;
    const now = Date.now();
    const after = now - dug.sent;
    // a bridge between two versions answers by itself, before the server has even seen the dig
    const early = usual !== null && after < usual / 2;
    // the server may still break it by itself, that takes as long as the dig; what answers late may be late again
    dug.due = refused ? now : (early ? dug.sent + usual! * 3 : now) + dug.took + MARGIN_MS + after / 2;
    wait(dug);
  };
  const wait = (dug: Dug) => {
    dug.timer = setTimeout(() => putBack(dug), Math.max(0, dug.due! - Date.now()));
  };
  const putBack = (dug: Dug) => {
    const key = keyOf(dug.cell);
    // the bot itself was held up: first comes what the server has said meanwhile
    if (Date.now() - dug.due! > 40) {
      dug.due = Date.now() + 50;
      return wait(dug);
    }
    dug.timer = null;
    dug.back = true;
    const times = returned.get(key) ?? 0;
    if (times >= MAX_PER_CELL || inRow >= MAX_IN_ROW || bot.blockAt(dug.cell, false)?.stateId !== 0) {
      returned.delete(key);
      return;
    }
    if (returned.size > 500) returned.clear();
    returned.set(key, times + 1);
    again.set(key, { at: dug.at, gone: Infinity });
    inRow++;
    setState(dug.cell, dug.was);
    tell(`the block at ${key} still stands: the server did not take the dig (${Date.now() - dug.sent!} ms ago)`);
  };
  let setState = (_cell: Vec3, _state: number) => {};
  let ready = false;

  /** The server took the dig. */
  const gone = (dug: Dug) => {
    const key = keyOf(dug.cell);
    inRow = 0;
    returned.delete(key);
    const took = dug.sent === null ? null : Date.now() - dug.sent;
    // a block the server broke later by itself says nothing about how fast it answers
    if (took !== null && (dug.due === null || dug.took < 50 || took < dug.took / 2)) usual = usual === null ? took : usual * 0.8 + Math.min(took, usual * 3) * 0.2;
    drop(key);
  };
  /** Anything the server says about a cell counts more than what the bot remembers of it. */
  const heard = (old: Block | null, now: Block | null) => {
    if (own || !(digs.size || again.size || returned.size)) return;
    const at = now?.position ?? old?.position;
    if (!at) return;
    const key = keyOf(at);
    const dug = digs.get(key);
    if (now?.type === 0) {
      returned.delete(key);
      // it stood again and is broken after all: the first dig is the one that counts, unless the bot is at it again
      const digging = bot.targetDigBlock?.position;
      const mark = again.get(key);
      if (mark?.gone === Infinity && !(dug && !dug.back) && !(digging && keyOf(digging) === key)) {
        mark.gone = Date.now();
        tell(`the block at ${key} is gone after all`);
      }
      if (dug) gone(dug);
    } else if (dug) {
      // the server says itself that it still stands
      if (now?.stateId === dug.was) again.set(key, { at: dug.at, gone: Infinity });
      drop(key);
    }
  };
  const chunk = (corner: { x: number; z: number }) => {
    for (const [key, d] of digs) if (d.cell.x >> 4 === corner.x >> 4 && d.cell.z >> 4 === corner.z >> 4) drop(key);
  };

  client.write = (name, params) => {
    if (ready && params) {
      if (name === "block_dig") params = digLeaves(params);
      else if (numbers && (name === "block_place" || name === "use_item")) params = numbered(params);
    }
    return leave(name, params);
  };

  bot.once("login", () => {
    const fields = (way: string, name: string): string[] => {
      const packet = raw.registry?.protocol?.play?.[way]?.types?.[`packet_${name}`] as [string, Array<{ name: string }>] | undefined;
      return Array.isArray(packet?.[1]) ? packet[1].map((f) => f.name) : [];
    };
    const answer = fields("toClient", "acknowledge_player_digging");
    numbers = fields("toServer", "block_dig").includes("sequence") && answer.includes("sequenceId");
    const names = ["location", "block", "status", "successful"].every((f) => answer.includes(f));
    const silent = !answer.length && fields("toServer", "block_dig").length > 0;
    const update = raw._updateBlockState?.bind(bot);
    if ((!numbers && !names && !silent) || !update) return;

    ready = true;
    installed.set(bot, { numbers, open: () => [...digs.values()].filter((d) => !d.back && Date.now() - d.at < FORGET_MS).length, again });
    setState = (cell, state) => {
      own = true;
      try {
        update(cell, state);
      } finally {
        own = false;
      }
    };
    // only a finished dig goes this way, what the server says does not
    raw._updateBlockState = (cell, state) => {
      const was = state === 0 ? bot.blockAt(cell, false)?.stateId : undefined;
      setState(cell, state);
      if (was) takenOut(cell.floored(), was);
    };
    if (!silent) client.on("acknowledge_player_digging", (packet) => {
      if (numbers) {
        const upTo = Number(packet.sequenceId);
        for (const dug of digs.values()) if (dug.number && dug.number <= upTo) answered(dug);
        return;
      }
      const dug = packet.status === 2 ? digs.get(keyOf(packet.location as Cell)) : undefined;
      if (!dug) return;
      if (packet.block === 0) return gone(dug);
      dug.was = Number(packet.block);
      answered(dug, packet.successful === false);
    });
    bot.on("blockUpdate", heard);
    bot.on("chunkColumnLoad" as never, chunk as never);
    bot.on("chunkColumnUnload" as never, chunk as never);
    // another life or dimension, another server behind the same proxy
    client.on("respawn", forget);
    client.on("login", forget);
  });
  bot.once("end", forget);
}
