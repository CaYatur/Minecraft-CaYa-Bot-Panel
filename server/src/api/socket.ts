import type { Server } from "socket.io";
import { EV } from "../constants/events";
import { accounts } from "../modules/auth/accounts";
import type { BotInstance } from "../core/BotInstance";
import type { BotManager } from "../core/BotManager";
import type { AgentService } from "../modules/agent";
import { driveAct, driveInput, dropDriver, isDriveAct, startDrive, stopDrive } from "../modules/drive";
import { runGuiOp, type GuiOpInput } from "../modules/window";
import { createLogger, logHub } from "../utils/logger";

const log = createLogger("socket");

export function setupSocket(io: Server, manager: BotManager, supportedVersions: string[], agents?: AgentService) {
  const broadcastSnapshot = () => io.emit(EV.STATE_SNAPSHOT, manager.snapshot(supportedVersions));

  const wireInstance = (inst: BotInstance) => {
    inst.on("status", (p) => io.emit(EV.BOT_STATUS, p));
    inst.on("vitals", (p) => io.emit(EV.BOT_VITALS, p));
    inst.on("position", (p) => io.emit(EV.BOT_POSITION, p));
    inst.on("chat", (e) => io.emit(EV.BOT_CHAT, e));
    inst.on("chatQueue", (length: number) => io.emit(EV.BOT_CHAT_QUEUE, { botId: inst.config.id, length }));
    inst.on("task", (p) => io.emit(EV.BOT_TASK, p));
    inst.on("inventory", (p) => io.emit(EV.BOT_INVENTORY, p));
    inst.on("combat", (p) => io.emit(EV.BOT_COMBAT, p));
    inst.on("nearby", (p) => io.emit(EV.BOT_NEARBY, p));
    inst.on("build", (p) => io.emit(EV.BOT_BUILD, p));
    inst.on("fallGuard", (p) => io.emit(EV.BOT_FALL_GUARD, p));
    inst.on("window", (p) => io.emit(EV.BOT_WINDOW, p));
    inst.on("serverCommands", (p) => io.emit(EV.BOT_SERVER_COMMANDS, p));
  };

  for (const inst of manager.bots.values()) wireInstance(inst);
  manager.on("botAdded", (inst: BotInstance) => {
    wireInstance(inst);
    broadcastSnapshot();
  });
  manager.on("botRemoved", () => broadcastSnapshot());
  // server profile CRUD + config değişimleri de tüm panellere anında yansır
  manager.on("changed", () => broadcastSnapshot());

  manager.events.on("event", (e: { type: string }) => {
    if (e.type !== "server_message") io.emit(EV.GAME_EVENT, e);
  });
  manager.on("ruleRun", (run) => io.emit(EV.RULE_RUN, run));

  // İ1: tüm loglar canlı olarak panele akar
  logHub.addSink((entry) => io.emit(EV.BOT_LOG, entry));

  // Faz 18 — MCP/agent canlı olayları
  if (agents) {
    agents.on("status", (p) => io.emit(EV.MCP_STATUS, p));
    agents.on("activity", (p) => io.emit(EV.MCP_ACTIVITY, p));
    agents.on("chat", (p) => io.emit(EV.MCP_CHAT, p));
  }

  const emitAuth = (socketId: string | undefined, event: string, payload: unknown) => {
    if (socketId && io.sockets.sockets.get(socketId)) {
      io.to(socketId).emit(event, payload);
      return;
    }
    const sockets = [...io.sockets.sockets.values()];
    if (sockets.length === 1) sockets[0]!.emit(event, payload);
  };
  accounts.on("code", (payload: { socketId?: string; accountId: string; botId?: string; userCode: string; verificationUri: string; expiresAt: number; message: string }) => {
    emitAuth(payload.socketId, EV.AUTH_CODE, {
      accountId: payload.accountId,
      botId: payload.botId ?? null,
      userCode: payload.userCode,
      verificationUri: payload.verificationUri,
      expiresAt: payload.expiresAt,
      message: payload.message
    });
  });
  accounts.on("done", (payload: { socketId?: string; accountId: string; ok: boolean; errorCode?: string }) => {
    emitAuth(payload.socketId, EV.AUTH_DONE, payload);
  });

  io.on("connection", (socket) => {
    log.debug(`Panel connected (${socket.id})`);
    socket.emit(EV.STATE_SNAPSHOT, manager.snapshot(supportedVersions));
    if (agents) socket.emit(EV.MCP_STATUS, agents.getStatus());

    socket.on(EV.SEND_CHAT, (payload: { botId?: string; text?: string }) => {
      const inst = payload?.botId ? manager.get(payload.botId) : undefined;
      const text = String(payload?.text ?? "").trim();
      if (inst && text) inst.sendChat(text);
    });

    socket.on(EV.BOT_ACTION, (payload: { botId?: string; type?: string; [k: string]: unknown }) => {
      // hareket/sohbet aksiyonları (bot yaşam döngüsü start/stop REST üzerinden yürür)
      const inst = payload?.botId ? manager.get(payload.botId) : undefined;
      if (!inst) return;
      try {
        inst.enqueueAction(payload);
      } catch (err) {
        log.warn(`Socket action failed (${payload?.type})`, err instanceof Error ? err.message : String(err));
      }
    });

    // Issue #34 — GUI işlemleri; ack varsa sonucu ya da hatayı geri döndürür
    socket.on(EV.BOT_GUI, (payload: { botId?: string; [k: string]: unknown }, ack?: (reply: unknown) => void) => {
      const inst = payload?.botId ? manager.get(payload.botId) : undefined;
      const reply = typeof ack === "function" ? ack : () => undefined;
      if (!inst) {
        reply({ ok: false, error: "Bot not found." });
        return;
      }
      runGuiOp(inst, payload as GuiOpInput)
        .then((result) => reply({ ok: true, result }))
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          log.warn(`Socket GUI action failed (${String(payload?.op)})`, message);
          reply({ ok: false, error: message });
        });
    });

    // Driving a bot by hand. This page is the driver until it says stop or goes away.
    socket.on(EV.BOT_DRIVE, (payload: { botId?: string; op?: string; act?: unknown; slot?: unknown } | undefined, ack?: (reply: unknown) => void) => {
      const reply = typeof ack === "function" ? ack : () => undefined;
      const fail = (err: unknown) => reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
      const inst = payload?.botId ? manager.get(payload.botId) : undefined;
      if (!payload || !inst) return fail("Bot not found.");
      try {
        if (payload.op === "start") reply({ ok: true, ...startDrive(inst, socket.id) });
        else if (payload.op === "input") reply({ ok: driveInput(inst, socket.id, payload) });
        else if (payload.op === "act" && isDriveAct(payload.act))
          driveAct(inst, socket.id, payload.act, payload.slot === undefined ? undefined : Number(payload.slot)).then((done) => reply({ ok: true, ...done }), fail);
        else if (payload.op === "stop") {
          stopDrive(inst.config.id, socket.id);
          reply({ ok: true });
        } else fail("Unknown action.");
      } catch (err) {
        fail(err);
      }
    });

    socket.on("disconnect", () => {
      dropDriver(socket.id);
      log.debug(`Panel disconnected (${socket.id})`);
    });
  });
}
