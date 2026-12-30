import { create } from "zustand";
import {
  applyDocumentLang,
  loadLocalePreference,
  resolveLocale,
  type AppLocale,
  type LocalePreference
} from "../i18n";
import type { AuthAccount, BotSnapshot, ChatEntry, ChestMemory, DeviceCodePrompt, GameEvent, LogEntry, McpStatusPayload, ServerProfile, StateSnapshot, Waypoint } from "../lib/types";

const CHAT_CAP = 500;
const LOG_CAP = 1000;
const EVENT_CAP = 300;

const initialLocalePref = loadLocalePreference();
const initialLocale = resolveLocale(initialLocalePref);
applyDocumentLang(initialLocale);

export interface Toast {
  id: number;
  level: "info" | "success" | "error";
  message: string;
}

interface AppState {
  connected: boolean;
  snapshotLoaded: boolean;
  servers: ServerProfile[];
  supportedVersions: string[];
  bots: Record<string, BotSnapshot>;
  waypoints: Record<string, Waypoint[]>;
  worldMemory: { chests: ChestMemory[]; ores: unknown[] };
  chat: Record<string, ChatEntry[]>;
  chatQueue: Record<string, number>;
  logs: LogEntry[];
  /** what happened in the game, oldest first */
  events: GameEvent[];
  toasts: Toast[];
  /** Faz 18 — MCP / agent durumu (socket mcp:status ile canlı) */
  mcpStatus: McpStatusPayload | null;
  accounts: AuthAccount[];
  secrets: { encrypted: boolean; reason: string | null } | null;
  msaPrompt: DeviceCodePrompt | null;
  /** auto | en | tr */
  localePreference: LocalePreference;
  /** resolved en | tr */
  locale: AppLocale;

  setConnected(v: boolean): void;
  setMcpStatus(p: McpStatusPayload): void;
  setMsaPrompt(p: DeviceCodePrompt): void;
  setMsaPhase(phase: "joining" | "error", errorCode?: string, accountId?: string): void;
  clearMsaPrompt(): void;
  applySnapshot(s: StateSnapshot): void;
  patchBot(botId: string, patch: Partial<BotSnapshot>): void;
  patchRuntime(botId: string, patch: Partial<BotSnapshot["runtime"]>): void;
  addChat(e: ChatEntry): void;
  setChatHistory(botId: string, entries: ChatEntry[]): void;
  setChatQueue(botId: string, n: number): void;
  addLog(e: LogEntry): void;
  /** what the server kept, on opening the page or after the connection was gone */
  setLogHistory(entries: LogEntry[]): void;
  addEvent(e: GameEvent): void;
  setEventHistory(entries: GameEvent[]): void;
  toast(level: Toast["level"], message: string): void;
  dismissToast(id: number): void;
  setLocalePreference(pref: LocalePreference): void;
}

let toastSeq = 1;

export const useAppStore = create<AppState>((set, get) => ({
  connected: false,
  snapshotLoaded: false,
  servers: [],
  supportedVersions: [],
  bots: {},
  waypoints: {},
  secrets: null,
  worldMemory: { chests: [], ores: [] },
  chat: {},
  chatQueue: {},
  logs: [],
  events: [],
  toasts: [],
  mcpStatus: null,
  accounts: [],
  msaPrompt: null,
  localePreference: initialLocalePref,
  locale: initialLocale,

  setConnected: (v) => set({ connected: v }),

  setMcpStatus: (p) => set({ mcpStatus: p }),
  setMsaPrompt: (p) => set({ msaPrompt: { ...p, phase: p.phase ?? "code" } }),
  setMsaPhase: (phase, errorCode, accountId) =>
    set((st) => {
      if (!st.msaPrompt && phase === "error" && errorCode) {
        return {
          msaPrompt: {
            accountId: accountId || "",
            userCode: "",
            verificationUri: "",
            expiresAt: 0,
            message: "",
            phase: "error",
            errorCode
          }
        };
      }
      if (!st.msaPrompt) return {};
      return { msaPrompt: { ...st.msaPrompt, phase, errorCode: errorCode ?? st.msaPrompt.errorCode } };
    }),
  clearMsaPrompt: () => set({ msaPrompt: null }),

  applySnapshot: (s) =>
    set((st) => {
      const bots: Record<string, BotSnapshot> = {};
      for (const b of s.bots) bots[b.config.id] = b;
      const chat = { ...st.chat };
      for (const id of Object.keys(chat)) if (!bots[id]) delete chat[id];
      return {
        servers: s.servers,
        supportedVersions: s.supportedVersions,
        bots,
        chat,
        waypoints: s.waypoints ?? {},
        worldMemory: {
          chests: s.worldMemory?.chests ?? [],
          ores: s.worldMemory?.ores ?? []
        },
        accounts: s.accounts ?? [],
        secrets: s.secrets ?? null,
        snapshotLoaded: true
      };
    }),

  patchBot: (botId, patch) =>
    set((st) => {
      const cur = st.bots[botId];
      if (!cur) return st;
      return { bots: { ...st.bots, [botId]: { ...cur, ...patch } } };
    }),

  patchRuntime: (botId, patch) =>
    set((st) => {
      const cur = st.bots[botId];
      if (!cur) return st;
      return { bots: { ...st.bots, [botId]: { ...cur, runtime: { ...cur.runtime, ...patch } } } };
    }),

  addChat: (e) =>
    set((st) => {
      const list = [...(st.chat[e.botId] ?? []), e];
      if (list.length > CHAT_CAP) list.splice(0, list.length - CHAT_CAP);
      return { chat: { ...st.chat, [e.botId]: list } };
    }),

  setChatHistory: (botId, entries) => set((st) => ({ chat: { ...st.chat, [botId]: entries.slice(-CHAT_CAP) } })),

  setChatQueue: (botId, n) => set((st) => ({ chatQueue: { ...st.chatQueue, [botId]: n } })),

  addLog: (e) =>
    set((st) => {
      const logs = [...st.logs, e];
      if (logs.length > LOG_CAP) logs.splice(0, logs.length - LOG_CAP);
      return { logs };
    }),

  setLogHistory: (entries) =>
    set((st) => {
      // entries that came in while the answer was on its way are not in it
      const last = entries[entries.length - 1]?.ts ?? 0;
      return { logs: [...entries, ...st.logs.filter((l) => l.ts > last)].slice(-LOG_CAP) };
    }),

  addEvent: (e) => set((st) => ({ events: [...st.events, e].slice(-EVENT_CAP) })),

  setEventHistory: (entries) =>
    set((st) => {
      // the numbers begin again with every start of the panel, so only what came in meanwhile is kept
      const last = entries[entries.length - 1]?.ts ?? 0;
      return { events: [...entries, ...st.events.filter((e) => e.ts > last)].slice(-EVENT_CAP) };
    }),

  toast: (level, message) => {
    const id = toastSeq++;
    set((st) => ({ toasts: [...st.toasts, { id, level, message }] }));
    setTimeout(() => get().dismissToast(id), 5000);
  },

  dismissToast: (id) => set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) })),

  setLocalePreference: (pref) => {
    const locale = resolveLocale(pref);
    applyDocumentLang(locale);
    set({ localePreference: pref, locale });
  }
}));
