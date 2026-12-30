import { io } from "socket.io-client";
import { api, setApiSocketId } from "./api";
import { refreshAuth, useAuth } from "./auth";
import { useAppStore } from "../stores/useAppStore";
import { EV } from "./events";
import type {
  BotSnapshot,
  BuildRuntime,
  ServerCommandList,
  ChatEntry,
  CombatRuntime,
  GameEvent,
  InventorySnapshot,
  LogEntry,
  McpStatusPayload,
  StateSnapshot,
  TaskSummary
} from "./types";

// Same origin (vite proxies to 3001). One socket; App connects it once the panel may be used.
export const socket = io({ transports: ["websocket", "polling"], autoConnect: false });

const store = () => useAppStore.getState();

socket.on("connect", () => {
  if (socket.id) setApiSocketId(socket.id);
  store().setConnected(true);
  void api
    .get<LogEntry[]>("/api/logs?limit=1000")
    .then((entries) => store().setLogHistory(entries))
    .catch(() => {});
  void api
    .get<{ events: GameEvent[] }>("/api/events?limit=300")
    .then((r) => store().setEventHistory(r.events))
    .catch(() => {});
});
socket.on("disconnect", (reason) => {
  store().setConnected(false);
  // The server closed it on purpose (password changed, logged out elsewhere): this client does not retry by itself.
  if (reason === "io server disconnect")
    void refreshAuth().then(() => {
      if (useAuth.getState().status?.authed) socket.connect();
    });
});
// Refused or unreachable: find out whether a login is missing.
socket.on("connect_error", () => void refreshAuth());

socket.on(EV.STATE_SNAPSHOT, (s: StateSnapshot) => store().applySnapshot(s));

socket.on(
  EV.BOT_STATUS,
  (p: { botId: string; status: BotSnapshot["status"]; kickReason?: string; lastError?: string; errorCode?: string }) => {
    store().patchBot(p.botId, { status: p.status });
    store().patchRuntime(p.botId, { kickReason: p.kickReason, lastError: p.lastError, errorCode: p.errorCode });
  }
);

socket.on(
  EV.BOT_VITALS,
  (p: { botId: string; health: number; food: number; foodSaturation: number; xpLevel: number; ping: number }) => {
    const { botId, ...rest } = p;
    store().patchRuntime(botId, rest);
  }
);

socket.on(
  EV.BOT_POSITION,
  (p: { botId: string; position: { x: number; y: number; z: number }; dimension: string }) => {
    store().patchRuntime(p.botId, { position: p.position, dimension: p.dimension });
  }
);

socket.on(EV.BOT_CHAT, (e: ChatEntry) => store().addChat(e));
socket.on(EV.BOT_TASK, (p: { botId: string; current: TaskSummary | null; queue: TaskSummary[] }) =>
  store().patchBot(p.botId, { tasks: { current: p.current, queue: p.queue } })
);
socket.on(EV.BOT_INVENTORY, (p: { botId: string; inventory: InventorySnapshot }) =>
  store().patchBot(p.botId, { inventory: p.inventory })
);
socket.on(EV.BOT_COMBAT, (p: { botId: string; combat: CombatRuntime }) => store().patchBot(p.botId, { combat: p.combat }));
socket.on(EV.BOT_BUILD, (p: { botId: string; build: BuildRuntime }) => store().patchBot(p.botId, { build: p.build }));
// nearby: NearbyPlayers kendi dinleyicisi kullanır (store şişmesin)
socket.on(EV.BOT_CHAT_QUEUE, (p: { botId: string; length: number }) => store().setChatQueue(p.botId, p.length));
socket.on(EV.BOT_SERVER_COMMANDS, (p: { botId: string; commands: ServerCommandList | null }) =>
  store().patchBot(p.botId, { serverCommands: p.commands })
);
socket.on(EV.GAME_EVENT, (e: GameEvent) => store().addEvent(e));
socket.on(EV.BOT_LOG, (e: LogEntry) => store().addLog(e));
socket.on(EV.PANEL_NOTIFY, (p: { level?: "info" | "success" | "error"; message: string }) =>
  store().toast(p.level ?? "info", p.message)
);
// Faz 18 — MCP durum (transcript/aktivite akışını Mcp sayfası kendi dinler)
socket.on(EV.MCP_STATUS, (p: McpStatusPayload) => store().setMcpStatus(p));
socket.on(EV.AUTH_CODE, (p: { accountId: string; botId?: string | null; userCode: string; verificationUri: string; expiresAt: number; message: string }) => {
  store().setMsaPrompt(p);
});
socket.on(EV.AUTH_DONE, (p: { ok?: boolean; phase?: string; errorCode?: string; accountId?: string }) => {
  if (p?.phase === "joining") {
    store().setMsaPhase("joining");
    return;
  }
  if (p?.phase === "error" && p.errorCode) {
    store().setMsaPhase("error", p.errorCode, p.accountId);
    return;
  }
  if (p?.ok) store().clearMsaPrompt();
});

export function sendChat(botId: string, text: string) {
  socket.emit(EV.SEND_CHAT, { botId, text });
}
