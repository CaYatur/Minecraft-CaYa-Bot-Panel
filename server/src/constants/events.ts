/**
 * All Socket.IO event names live here — both sides must import from a single
 * constants file (web-side mirror: web/src/lib/events.ts, keep in sync).
 */
export const EV = {
  // server -> panel
  STATE_SNAPSHOT: "state:snapshot",
  BOT_STATUS: "bot:status",
  BOT_VITALS: "bot:vitals",
  BOT_POSITION: "bot:position",
  BOT_CHAT: "bot:chat",
  BOT_CHAT_QUEUE: "bot:chatQueue",
  BOT_LOG: "bot:log",
  BOT_INVENTORY: "bot:inventory",
  BOT_TASK: "bot:task",
  BOT_COMBAT: "bot:combat",
  BOT_NEARBY: "bot:nearby",
  BOT_BUILD: "bot:build",
  BOT_FALL_GUARD: "bot:fallGuard",
  /** Issue #34 — açık GUI penceresi (sunucu seçici menüleri) */
  BOT_WINDOW: "bot:window",
  /** Issue #34 — sunucunun declare_commands listesi */
  BOT_SERVER_COMMANDS: "bot:serverCommands",
  PANEL_NOTIFY: "panel:notify",
  /** something happened in the game: a GameEvent */
  GAME_EVENT: "game:event",
  /** a rule ran, or was held back: a RuleRun */
  RULE_RUN: "rule:run",
  // Faz 18 — MCP / AI agent
  MCP_STATUS: "mcp:status",
  MCP_ACTIVITY: "mcp:activity",
  MCP_CHAT: "mcp:chat",
  AUTH_CODE: "auth:code",
  AUTH_DONE: "auth:done",

  // panel -> server
  SEND_CHAT: "bot:sendChat",
  BOT_ACTION: "bot:action",
  /** Issue #34 — GUI: { botId, op: "use" | "hotbar" | "click" | "close", ... } */
  BOT_GUI: "bot:gui",
  /** Driving by hand: { botId, op: "start" | "input" | "act" | "stop", ... } */
  BOT_DRIVE: "bot:drive"
} as const;

export type EventName = (typeof EV)[keyof typeof EV];
