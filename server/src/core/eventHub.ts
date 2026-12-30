import * as crypto from "crypto";
import { EventEmitter } from "events";

/**
 * What happens in the game, in one numbered list: the panel shows it, and an assistant connected over MCP waits
 * for it. Nobody takes anything out of the list by reading it; each reader keeps the place it has read up to.
 */

export const EVENT_TYPES = [
  "chat",
  "whisper",
  "server_message",
  "player_joined",
  "player_left",
  "bot_online",
  "bot_offline",
  "bot_died",
  "attacked",
  "low_health",
  "task_done",
  "task_failed",
  "inventory_full",
  "menu_opened",
  "rule_fired",
  "rule_failed",
  "note"
] as const;
export type GameEventType = (typeof EVENT_TYPES)[number];

export interface GameEvent {
  id: number;
  ts: number;
  type: GameEventType;
  /** the bot that noticed it, and every other one that noticed the same */
  botId: string;
  bot: string;
  alsoSeenBy?: string[];
  /** who did it: the writer, the attacker, whoever joined */
  player?: string;
  /** that player is one of this panel's own bots */
  ownBot?: boolean;
  text?: string;
  data?: Record<string, string | number | boolean>;
}

export type NewEvent = Omit<GameEvent, "id" | "ts" | "alsoSeenBy"> & { serverId?: string };

const KEEP = 1_000;
/** Kinds that come in crowds must not push out the ones somebody waits for. */
const CROWDS: ReadonlySet<GameEventType> = new Set(["server_message", "rule_fired"]);
const KEEP_OF_CROWD = 150;
/** All bots on a server hear the same message; it is one event. */
const SAME_MS = 2_500;
const SEEN_BY_ALL: ReadonlySet<GameEventType> = new Set(["chat", "server_message", "player_joined", "player_left"]);
/** Being hit goes on and on. */
const HIT_EVERY_MS = 5_000;

export class EventHub extends EventEmitter {
  /** a new list with every start of the panel */
  readonly run = crypto.randomBytes(4).toString("hex");
  private list: GameEvent[] = [];
  private nextId = 1;
  /** the newest event that fell out at the old end */
  private lost = 0;
  private readonly recent = new Map<string, GameEvent>();
  private readonly hits = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {
    super();
    this.setMaxListeners(200);
  }

  /** The number of the newest event; 0 before the first one. */
  get last(): number {
    return this.nextId - 1;
  }

  add({ serverId, ...event }: NewEvent): GameEvent | null {
    const ts = this.now();
    const who = event.player?.toLowerCase() ?? "";
    if (event.type === "attacked") {
      const key = `${event.botId}:${who}`;
      if (ts - (this.hits.get(key) ?? -Infinity) < HIT_EVERY_MS) return null;
      if (this.hits.size > 500) this.hits.clear();
      this.hits.set(key, ts);
    }
    if (serverId && SEEN_BY_ALL.has(event.type)) {
      const key = [event.type, serverId, who, event.text ?? ""].join("\n");
      for (const [k, e] of this.recent) if (ts - e.ts > SAME_MS) this.recent.delete(k);
      const same = this.recent.get(key);
      // the same bot hearing it twice is somebody saying it twice
      if (same && same.botId !== event.botId && !same.alsoSeenBy?.includes(event.bot)) {
        (same.alsoSeenBy ??= []).push(event.bot);
        return null;
      }
      const made = this.push({ ...event, id: 0, ts });
      this.recent.set(key, made);
      return made;
    }
    return this.push({ ...event, id: 0, ts });
  }

  private push(event: GameEvent): GameEvent {
    event.id = this.nextId++;
    this.list.push(event);
    if (CROWDS.has(event.type)) {
      let seen = 0;
      for (let i = this.list.length - 1; i >= 0; i--) {
        if (this.list[i]!.type === event.type && ++seen > KEEP_OF_CROWD) {
          this.list.splice(i, 1);
          break;
        }
      }
    }
    while (this.list.length > KEEP) this.lost = this.list.shift()!.id;
    this.emit("event", event);
    return event;
  }

  /** Everything after this number. */
  after(id: number): GameEvent[] {
    let from = this.list.length;
    while (from > 0 && this.list[from - 1]!.id > id) from--;
    return this.list.slice(from);
  }

  /** Has the list lost events after this number (the crowds aside, which nobody counts)? */
  lostAfter(id: number): boolean {
    return this.lost > id;
  }

  /** The bot is gone, and what was said about it goes with it. */
  forgetBot(botId: string): void {
    this.list = this.list.filter((e) => e.botId !== botId || e.alsoSeenBy?.length);
  }

  cursor(id: number = this.last): string {
    return `${this.run}-${id}`;
  }

  /** Where a reader stopped. One from before the last start of the panel begins at the start of this list. */
  parse(cursor: string): { id: number; restarted: boolean } | null {
    const m = /^([0-9a-f]{8})-(\d{1,15})$/.exec(cursor.trim());
    if (!m) return null;
    return m[1] === this.run ? { id: Math.min(Number(m[2]), this.last), restarted: false } : { id: 0, restarted: true };
  }
}
