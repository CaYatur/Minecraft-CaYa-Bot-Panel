import { Router, type NextFunction, type Request, type Response } from "express";
import { BotManager, PanelError } from "../core/BotManager";
import {
  ACTION_META,
  CONDITION_META,
  CONTEXT_VARS_ALL,
  CONTEXT_VARS_BY_TRIGGER,
  CONTEXT_VARS_COMMON,
  findBlueprint,
  RULE_BLUEPRINTS,
  RULE_TEMPLATES,
  TRIGGER_META
} from "../modules/automation/RuleEngine";
import {
  addCayaJsonSchematic,
  addSchematicFromBase64,
  deleteSchematic,
  getSchematicMeta,
  listSchematics,
  loadParsedSchematic
} from "../modules/build";
import { viewPagePath } from "../modules/view/proxy";
import { itemIcon } from "../modules/view/icons";
import { getCatalog } from "../modules/catalog/minecraftCatalog";
import {
  accounts,
  assertMicrosoftUrl,
  openExternalUrl
} from "../modules/auth/accounts";
import { getVersionSyncStatus, installPublishedMineflayer } from "../modules/versions/sync";
import { writeLoginSecret } from "../modules/alwaysOn/secrets";
import { discordPublicState, testWebhook, updateDiscordSettings } from "../modules/discord/hub";
import { validateTemplate, templateFromRules } from "../modules/templates/schema";
import { deleteUserTemplate, getTemplate, listTemplates, saveUserTemplate } from "../modules/templates/store";
import { knownVillagers } from "../modules/village/trade";
import { readMap } from "../modules/map";
import { describeBot, renderSnapshot, startView, stopView, touchView, viewStatus } from "../modules/view/session";
import type { AgentService } from "../modules/agent";
import { runInventoryOp } from "../modules/inventory";
import { runGuiOp } from "../modules/window";
import { BULK_ACTIONS, runBulkAction } from "../modules/bulk";
import { logHub } from "../utils/logger";

type Handler = (req: Request, res: Response) => void | Promise<void>;

/** express 4 async hatalarını yakalamaz — tüm handler'lar bu sarmalayıcıdan geçer */
const h =
  (fn: Handler) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };

export function createRestRouter(manager: BotManager, supportedVersions: string[], agents?: AgentService): Router {
  const r = Router();

  // ---- state ----------------------------------------------------------------
  r.get(
    "/state",
    h((_req, res) => {
      res.json(manager.snapshot(supportedVersions));
    })
  );

  // ---- protocol versions (issue #21) ------------------------------------------
  r.get(
    "/versions",
    h(async (req, res) => {
      res.json(await getVersionSyncStatus(req.query.refresh === "1"));
    })
  );
  r.post(
    "/versions/install",
    h(async (_req, res) => {
      const anyOnline = [...manager.bots.values()].some((b) => b.status === "online" || b.status === "connecting");
      res.json(await installPublishedMineflayer(anyOnline));
    })
  );

  // ---- Microsoft accounts (issue #27) ------------------------------------------
  r.get(
    "/accounts",
    h((_req, res) => {
      res.json(manager.snapshot([]).accounts ?? []);
    })
  );
  r.post(
    "/accounts/login",
    h(async (req, res) => {
      const label = String(req.body?.label ?? "").trim();
      const view = await accounts.startLogin(label, socketId(req));
      res.json(view);
    })
  );
  r.post(
    "/accounts/:id/login",
    h(async (req, res) => {
      const view = await accounts.startRelogin(req.params.id!, socketId(req));
      res.json(view);
    })
  );
  r.get(
    "/accounts/:id/login",
    h((req, res) => {
      res.json(accounts.loginStatus(req.params.id!, socketId(req)));
    })
  );
  r.post(
    "/accounts/:id/cancel",
    h((req, res) => {
      accounts.cancel(req.params.id!);
      res.json({ ok: true });
    })
  );
  r.patch(
    "/accounts/:id",
    h((req, res) => {
      res.json(accounts.rename(req.params.id!, String(req.body?.label ?? "")));
    })
  );
  r.post(
    "/accounts/:id/sign-out",
    h((req, res) => {
      accounts.signOut(req.params.id!);
      res.json({ ok: true });
    })
  );
  r.delete(
    "/accounts/:id",
    h((req, res) => {
      const id = req.params.id!;
      for (const bot of manager.bots.values()) {
        if (bot.config.accountId === id && bot.status !== "stopped") bot.stop();
      }
      accounts.remove(id);
      res.json({ ok: true });
    })
  );
  r.post(
    "/system/open-url",
    h((req, res) => {
      const url = assertMicrosoftUrl(String(req.body?.url ?? ""));
      openExternalUrl(url.toString());
      res.json({ ok: true });
    })
  );

  // ---- servers ----------------------------------------------------------------
  r.post(
    "/servers",
    h((req, res) => {
      res.json(manager.createServer(req.body ?? {}));
    })
  );
  r.patch(
    "/servers/:id",
    h((req, res) => {
      res.json(manager.updateServer(req.params.id!, req.body ?? {}));
    })
  );
  r.delete(
    "/servers/:id",
    h((req, res) => {
      manager.deleteServer(req.params.id!);
      res.json({ ok: true });
    })
  );

  // ---- bots -------------------------------------------------------------------
  r.post(
    "/bots",
    h((req, res) => {
      const { username, serverId, autostart, startNow, auth, accountId } = req.body ?? {};
      const inst = manager.createBot({ username, serverId, autostart, auth, accountId });
      if (startNow) manager.startBot(inst.config.id, socketId(req));
      res.json(inst.getSnapshot());
    })
  );

  r.post(
    "/bots/bulk",
    h((req, res) => {
      const { template, count, serverId, autostart, startNow } = req.body ?? {};
      const n = Math.max(1, Math.min(50, Math.floor(Number(count) || 1)));
      const created = manager.bulkCreate(String(template || "CaYa_{n}"), n, String(serverId || ""), Boolean(autostart));
      if (startNow) manager.startStaggered(created.map((b) => b.config.id));
      res.json({ created: created.map((b) => b.getSnapshot()) });
    })
  );

  r.patch(
    "/bots/:id",
    h((req, res) => {
      res.json(manager.updateBotConfig(req.params.id!, req.body ?? {}).getSnapshot());
    })
  );

  r.delete(
    "/bots/:id",
    h((req, res) => {
      manager.removeBot(req.params.id!);
      res.json({ ok: true });
    })
  );

  r.post(
    "/bots/:id/start",
    h((req, res) => {
      manager.startBot(req.params.id!, socketId(req));
      res.json({ ok: true });
    })
  );

  r.post(
    "/bots/:id/stop",
    h((req, res) => {
      manager.stopBot(req.params.id!);
      res.json({ ok: true });
    })
  );

  r.get(
    "/bots/:id/always-on",
    h((req, res) => {
      res.json(manager.mustGet(req.params.id!).alwaysOnStatus());
    })
  );
  r.put(
    "/bots/:id/login-plugin",
    h((req, res) => {
      const password = String(req.body?.password ?? "");
      if (password.length > 64) throw new PanelError("Password is too long");
      writeLoginSecret(req.params.id!, password);
      const status = manager.mustGet(req.params.id!).alwaysOnStatus();
      res.json({ ok: true, hasPassword: status.hasPassword });
    })
  );
  r.post(
    "/bots/:id/view/start",
    h(async (req, res) => {
      const inst = manager.mustGet(req.params.id!);
      if (!inst.bot || inst.status !== "online") throw new PanelError("Bot is not online");
      const version = manager.getServer(inst.config.serverId)?.version ?? inst.bot.version;
      const started = await startView(inst.config.id, inst.bot, version, req.body?.eyes === true);
      if (!started.ok) throw new PanelError(started.message, 409);
      // `page` works from every device; `url` only on this computer
      res.json({ ...started, page: viewPagePath(inst.config.id) });
    })
  );
  r.get(
    "/bots/:id/trades",
    h((req, res) => {
      const bot = manager.mustGet(req.params.id!).bot;
      res.json({ villagers: bot ? knownVillagers(bot) : [] });
    })
  );
  r.get(
    "/bots/:id/map",
    h((req, res) => {
      const inst = manager.mustGet(req.params.id!);
      if (!inst.bot?.entity || inst.status !== "online") throw new PanelError("Bot is not online");
      res.json(readMap(inst.bot, req.query));
    })
  );
  r.post(
    "/bots/:id/view/stop",
    h(async (req, res) => {
      await stopView(req.params.id!);
      res.json({ ok: true });
    })
  );
  r.post(
    "/bots/:id/view/heartbeat",
    h((req, res) => {
      touchView(req.params.id!);
      res.json(viewStatus(req.params.id!));
    })
  );
  r.post(
    "/bots/:id/view/describe",
    h((req, res) => {
      const inst = manager.mustGet(req.params.id!);
      if (!inst.bot || inst.status !== "online") throw new PanelError("Bot is not online");
      res.json(describeBot(inst.bot, req.body ?? {}));
    })
  );
  r.post(
    "/bots/:id/view/snapshot",
    h(async (req, res) => {
      const inst = manager.mustGet(req.params.id!);
      if (!inst.bot || inst.status !== "online") throw new PanelError("Bot is not online");
      const shot = await renderSnapshot(inst.bot, req.body ?? {});
      if (!shot.ok) throw new PanelError(shot.message, 409);
      res.json(shot);
    })
  );

  r.get(
    "/discord",
    h((_req, res) => {
      res.json(discordPublicState());
    })
  );
  r.patch(
    "/discord",
    h((req, res) => {
      res.json(updateDiscordSettings(req.body ?? {}));
    })
  );
  r.post(
    "/discord/test",
    h(async (req, res) => {
      const result = await testWebhook(typeof req.body?.url === "string" ? req.body.url : undefined);
      if (!result.ok) throw new PanelError(result.error || "Webhook test failed", 400);
      res.json({ ok: true });
    })
  );

  r.post(
    "/bots/start-all",
    h((req, res) => {
      const count = manager.startStaggered(req.body?.ids);
      res.json({ ok: true, count });
    })
  );

  r.post(
    "/bots/stop-all",
    h((req, res) => {
      const count = manager.stopAll(req.body?.ids);
      res.json({ ok: true, count });
    })
  );

  // ---- seçili botlara toplu işlem (issue #34) ---------------------------------------
  r.get(
    "/bots/bulk-action",
    h((_req, res) => {
      res.json({ actions: BULK_ACTIONS });
    })
  );
  r.post(
    "/bots/bulk-action",
    h(async (req, res) => {
      const { ids, action } = req.body ?? {};
      const input = action && typeof action === "object" ? action : req.body ?? {};
      res.json(await runBulkAction(manager, ids, input));
    })
  );

  r.post(
    "/bots/:id/chat",
    h((req, res) => {
      const text = String(req.body?.text ?? "").trim();
      if (!text) throw new PanelError("Cannot send an empty message.");
      manager.mustGet(req.params.id!).sendChat(text);
      res.json({ ok: true, queued: manager.mustGet(req.params.id!).chatQueueLength });
    })
  );

  // ---- actions & tasks (Faz 4) --------------------------------------------------
  r.post(
    "/bots/:id/action",
    h((req, res) => {
      const inst = manager.mustGet(req.params.id!);
      let action: Record<string, unknown> = req.body ?? {};

      // waypoint targeti burada çözülür (görev etiketi waypoint adını taşır)
      if (action.type === "goto-waypoint") {
        const wp = manager.waypoints.get(String(action.waypointId ?? ""));
        if (wp.serverId !== inst.config.serverId) throw new PanelError("This waypoint belongs to a different server profile.");
        if (inst.status === "online" && inst.runtime.dimension !== wp.dimension) {
          throw new PanelError(`Waypoint is in ${wp.dimension}, bot is in ${inst.runtime.dimension} — change dimension first.`);
        }
        action = { type: "goto", x: wp.x, y: wp.y, z: wp.z, range: action.range ?? 2, label: `goto waypoint: ${wp.name}` };
      }

      try {
        const actionType = String(action.type ?? "");
        if (["reset-work", "reset-all", "işleri-sıfırla", "soft-reset"].includes(actionType)) {
          manager.cancelAllWork(req.params.id!, String(action.reason ?? "all work reset from panel"));
          res.json({ ok: true, task: null });
          return;
        }
        const task = inst.enqueueAction(action);
        res.json({ ok: true, task });
      } catch (err) {
        throw new PanelError(err instanceof Error ? err.message : String(err));
      }
    })
  );

  r.post(
    "/bots/:id/tasks/:taskId/cancel",
    h((req, res) => {
      const inst = manager.mustGet(req.params.id!);
      if (!inst.tasks.cancel(req.params.taskId!, "cancelled from panel")) {
        throw new PanelError("Task not found (it may have finished).", 404);
      }
      res.json({ ok: true });
    })
  );

  r.post(
    "/bots/:id/tasks/cancel-all",
    h((req, res) => {
      manager.cancelAllWork(req.params.id!, "all cancelled from panel");
      res.json({ ok: true });
    })
  );

  // ---- inventory (Faz 5) -----------------------------------------------------------
  r.post(
    "/bots/:id/inventory",
    h(async (req, res) => {
      const inst = manager.mustGet(req.params.id!);
      try {
        await runInventoryOp(inst, req.body ?? {});
      } catch (err) {
        if (err instanceof PanelError) throw err;
        // mineflayer'ın ham hataları (equip timeout vb.) panele anlaşılır dönsün
        throw new PanelError(`Inventory action failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      res.json({ ok: true });
    })
  );

  // ---- GUI pencereleri + eldeki eşyayı kullanma (issue #34) -------------------------
  r.get(
    "/bots/:id/window",
    h((req, res) => {
      res.json(manager.mustGet(req.params.id!).windowSnapshot());
    })
  );
  r.post(
    "/bots/:id/gui",
    h(async (req, res) => {
      const inst = manager.mustGet(req.params.id!);
      try {
        res.json(await runGuiOp(inst, req.body ?? {}));
      } catch (err) {
        if (err instanceof PanelError) throw err;
        throw new PanelError(`GUI action failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    })
  );

  // ---- waypoints (Faz 4) ---------------------------------------------------------
  r.get(
    "/waypoints",
    h((req, res) => {
      const serverId = String(req.query.serverId ?? "");
      if (!serverId) throw new PanelError("serverId query parameter is required.");
      res.json(manager.waypoints.forServer(serverId));
    })
  );

  r.post(
    "/waypoints",
    h((req, res) => {
      const { serverId, name, x, y, z, dimension, note } = req.body ?? {};
      res.json(manager.createWaypoint(String(serverId ?? ""), { name, x, y, z, dimension, note }));
    })
  );

  r.delete(
    "/waypoints/:id",
    h((req, res) => {
      manager.deleteWaypoint(req.params.id!);
      res.json({ ok: true });
    })
  );

  r.post(
    "/bots/:id/waypoint-here",
    h((req, res) => {
      const inst = manager.mustGet(req.params.id!);
      if (inst.status !== "online") throw new PanelError("Bot offline — cannot read current position.");
      const wp = manager.createWaypoint(inst.config.serverId, {
        name: String(req.body?.name ?? ""),
        x: inst.runtime.position.x,
        y: inst.runtime.position.y,
        z: inst.runtime.position.z,
        dimension: inst.runtime.dimension,
        note: req.body?.note
      });
      res.json(wp);
    })
  );

  r.get(
    "/bots/:id/chat-history",
    h((req, res) => {
      const inst = manager.mustGet(req.params.id!);
      const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 200));
      res.json(inst.chatHistory.slice(-limit));
    })
  );

  // ---- logs ---------------------------------------------------------------------
  r.get(
    "/logs",
    h((req, res) => {
      const botId = req.query.botId ? String(req.query.botId) : undefined;
      const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 300));
      res.json(logHub.recent(botId, limit));
    })
  );

  // ---- tasks pause/resume (Faz 10) -----------------------------------------------
  r.post(
    "/bots/:id/tasks/pause",
    h((req, res) => {
      const ok = manager.mustGet(req.params.id!).tasks.pause("paused from panel");
      res.json({ ok });
    })
  );
  r.post(
    "/bots/:id/tasks/resume",
    h((req, res) => {
      const ok = manager.mustGet(req.params.id!).tasks.resume();
      res.json({ ok });
    })
  );
  r.get(
    "/bots/:id/tasks/history",
    h((req, res) => {
      res.json(manager.mustGet(req.params.id!).tasks.historySummaries);
    })
  );

  // ---- craft plan (Faz 9) --------------------------------------------------------
  r.get(
    "/bots/:id/craft-plan",
    h((req, res) => {
      const item = String(req.query.item ?? "");
      const count = Math.max(1, Number(req.query.count) || 1);
      if (!item) throw new PanelError("item query parameter is required");
      res.json({ plan: manager.mustGet(req.params.id!).craft.previewPlan(item, count) });
    })
  );

  // ---- rules (Faz 11) ------------------------------------------------------------
  r.get(
    "/rules",
    h((_req, res) => {
      res.json(manager.rules.list());
    })
  );
  r.post(
    "/rules",
    h((req, res) => {
      res.json(manager.rules.create(req.body ?? {}));
    })
  );
  r.patch(
    "/rules/:id",
    h((req, res) => {
      try {
        res.json(manager.rules.update(req.params.id!, req.body ?? {}));
      } catch (e) {
        throw new PanelError(e instanceof Error ? e.message : String(e), 404);
      }
    })
  );
  r.delete(
    "/rules/:id",
    h((req, res) => {
      manager.rules.remove(req.params.id!);
      res.json({ ok: true });
    })
  );
  r.post(
    "/rules/:id/test",
    h(async (req, res) => {
      const botId = String(req.body?.botId ?? "");
      if (!botId) throw new PanelError("botId is required");
      const rule = manager.rules.list().find((x) => x.id === req.params.id);
      if (!rule) throw new PanelError("Rule not found.", 404);
      res.json({ ok: true, run: await manager.rules.testRule(rule, botId) });
    })
  );
  // the same for one that is still being written
  r.post(
    "/rules/try",
    h(async (req, res) => {
      const botId = String(req.body?.botId ?? "");
      if (!botId) throw new PanelError("botId is required");
      const rule = req.body?.rule;
      if (!rule || typeof rule !== "object" || typeof rule.trigger?.type !== "string") throw new PanelError("rule is required");
      res.json({ ok: true, run: await manager.rules.tryDraft(rule, botId) });
    })
  );
  r.get(
    "/rules/runs",
    h((req, res) => {
      const id = String(req.query.rule ?? "");
      res.json(id ? { runs: manager.rules.runs.of(id) } : { latest: manager.rules.runs.latest() });
    })
  );
  r.get(
    "/events",
    h((req, res) => {
      const limit = Math.max(1, Math.min(300, Number(req.query.limit) || 100));
      res.json({ events: manager.events.after(0).filter((e) => e.type !== "server_message").slice(-limit) });
    })
  );
  r.get(
    "/rules/templates",
    h((_req, res) => {
      res.json({ templates: listTemplates() });
    })
  );
  r.get(
    "/rules/export",
    h((req, res) => {
      const botId = String(req.query.botId ?? "");
      const rules = manager.rules.list().filter((rule) => !botId || rule.botIds === "all" || (Array.isArray(rule.botIds) && rule.botIds.includes(botId)));
      res.json(templateFromRules(botId ? `Bot ${botId}` : "Panel rules", "Exported automation rules", rules));
    })
  );
  r.post(
    "/rules/import",
    h((req, res) => {
      const allowed = new Set(ACTION_META.map((row) => row.type));
      const checked = validateTemplate(req.body?.template ?? req.body, allowed);
      if (!checked.ok || !checked.template) throw new PanelError(checked.errors.join(" "), 400);
      const apply = req.body?.apply === true;
      const created = apply
        ? checked.template.rules.map((rule) => manager.rules.create({ ...rule, botIds: req.body?.botIds ?? rule.botIds ?? "all" } as never))
        : [];
      if (req.body?.save === true) saveUserTemplate(checked.template);
      res.json({ ok: true, preview: checked.template, warnings: checked.warnings, created });
    })
  );
  r.delete(
    "/rules/user-templates/:id",
    h((req, res) => {
      if (!deleteUserTemplate(req.params.id!)) throw new PanelError("Template not found", 404);
      res.json({ ok: true });
    })
  );
  r.get(
    "/rules/templates/:name",
    h((req, res) => {
      const found = getTemplate(decodeURIComponent(String(req.params.name ?? "")));
      if (!found) throw new PanelError("Template not found", 404);
      res.json(found);
    })
  );
  r.post(
    "/rules/templates/:name",
    h((req, res) => {
      const name = decodeURIComponent(String(req.params.name ?? ""));
      const bp = findBlueprint(name);
      const tpl = bp?.rule ?? RULE_TEMPLATES.find((t) => t.name === name);
      if (!tpl) throw new PanelError("Template/blueprint not found", 404);
      res.json(
        manager.rules.create({
          ...tpl,
          name: bp?.name ?? tpl.name,
          botIds: req.body?.botIds ?? "all"
        })
      );
    })
  );

  // ---- world memory (Faz 10) -----------------------------------------------------
  r.get(
    "/world-memory",
    h((req, res) => {
      const serverId = String(req.query.serverId ?? "");
      if (!serverId) throw new PanelError("serverId is required");
      res.json({
        chests: manager.worldMemory.chestsFor(serverId),
        ores: manager.worldMemory.oresFor(serverId)
      });
    })
  );
  r.delete(
    "/world-memory/chests/:chestId",
    h((req, res) => {
      const row = manager.forgetChest(String(req.params.chestId ?? ""));
      res.json({ ok: true, chest: row });
    })
  );
  r.delete(
    "/bots/:id/chests/:chestId",
    h((req, res) => {
      const row = manager.forgetChest(String(req.params.chestId ?? ""), req.params.id);
      res.json({ ok: true, chest: row });
    })
  );

  // ---- catalog (Faz 13) — sürüme göre item/ore listesi ---------------------------
  // item picture; 204 = none, the panel shows the name
  r.get("/icon/:name", (req, res) => {
    const png = itemIcon(String(req.params.name));
    res.setHeader("Cache-Control", "private, max-age=86400");
    if (!png) return void res.status(204).end();
    res.type("png").send(png);
  });

  r.get(
    "/catalog",
    h((req, res) => {
      const version = String(req.query.version ?? "auto");
      const cat = getCatalog(version);
      res.json(cat);
    })
  );

  r.get(
    "/rules/meta",
    h((_req, res) => {
      res.json({
        triggers: TRIGGER_META,
        // minutes east of UTC here; "at a time of day" rules follow this clock
        utcOffset: -new Date().getTimezoneOffset(),
        actions: ACTION_META,
        conditions: CONDITION_META,
        templates: RULE_BLUEPRINTS.map((row) => row.name),
        blueprints: RULE_BLUEPRINTS.map((row) => ({ id: row.id, name: row.name, category: row.category, description: row.description })),
        vars: CONTEXT_VARS_ALL,
        varsByTrigger: CONTEXT_VARS_BY_TRIGGER,
        varsCommon: CONTEXT_VARS_COMMON,
        flow: {
          version: 2,
          nodeTypes: ["action", "if", "set", "wait", "repeat", "stop_flow"],
          conditionGroups: ["all", "any", "not"],
          compareOperators: [
            "eq", "neq", "contains", "not_contains", "starts_with", "ends_with", "regex",
            "gt", "gte", "lt", "lte", "exists", "not_exists", "truthy", "falsy"
          ],
          taskResultFields: [
            "status", "taskId", "taskType", "label", "error", "progressDone", "progressTotal"
          ]
        }
      });
    })
  );

  // ---- nearby players (Faz 13) ---------------------------------------------------
  r.get(
    "/bots/:id/nearby",
    h((req, res) => {
      const inst = manager.mustGet(req.params.id!);
      const maxDist = Math.max(4, Math.min(128, Number(req.query.radius) || 48));
      res.json({ players: inst.getNearbyPlayers(maxDist) });
    })
  );

  // ---- schematics / yapı (Faz 14) ------------------------------------------------
  r.get(
    "/schematics",
    h((_req, res) => {
      res.json({ items: listSchematics() });
    })
  );

  r.get(
    "/schematics/:id",
    h(async (req, res) => {
      const meta = getSchematicMeta(req.params.id!);
      if (!meta) throw new PanelError("Schematic not found", 404);
      const parsed = await loadParsedSchematic(meta.id, req.query.version ? String(req.query.version) : undefined);
      res.json({
        meta: parsed.meta,
        blockCount: parsed.blocks.length,
        size: { w: parsed.width, h: parsed.height, l: parsed.length },
        materials: Object.entries(
          parsed.blocks.reduce<Record<string, number>>((acc, b) => {
            acc[b.name] = (acc[b.name] ?? 0) + 1;
            return acc;
          }, {})
        )
          .map(([name, need]) => ({ name, need }))
          .sort((a, b) => b.need - a.need)
      });
    })
  );

  r.post(
    "/schematics",
    h(async (req, res) => {
      const body = req.body ?? {};
      if (Array.isArray(body.blocks)) {
        if (body.blocks.length > 150_000) throw new PanelError("Maximum 150000 blocks");
        res.json(addCayaJsonSchematic({ name: String(body.name || "Schematic"), blocks: body.blocks, note: body.note }));
        return;
      }
      if (!body.dataBase64) throw new PanelError("dataBase64 or blocks required");
      // base64 boyutu kaba kontrol (≈ 25MB binary)
      if (String(body.dataBase64).length > 36 * 1024 * 1024) throw new PanelError("File too large (max ~25MB)");
      res.json(
        await addSchematicFromBase64({
          name: String(body.name || "Schematic"),
          filename: body.filename ? String(body.filename) : undefined,
          dataBase64: String(body.dataBase64),
          note: body.note ? String(body.note) : undefined
        })
      );
    })
  );

  r.delete(
    "/schematics/:id",
    h((req, res) => {
      try {
        if (!deleteSchematic(req.params.id!)) throw new PanelError("Schematic not found", 404);
        res.json({ ok: true });
      } catch (e) {
        if (e instanceof PanelError) throw e;
        throw new PanelError(e instanceof Error ? e.message : String(e));
      }
    })
  );

  r.get(
    "/bots/:id/build",
    h((req, res) => {
      res.json(manager.mustGet(req.params.id!).build.getRuntime());
    })
  );

  // ---- MCP / AI agent (Faz 18) -----------------------------------------------------
  if (agents) {
    r.get(
      "/mcp",
      h((_req, res) => {
        res.json(agents.getStatus());
      })
    );

    r.patch(
      "/mcp/settings",
      h((req, res) => {
        agents.updateSettings(req.body ?? {});
        res.json(agents.getStatus());
      })
    );

    r.post(
      "/mcp/token/regenerate",
      h((_req, res) => {
        res.json({ token: agents.regenerateToken() });
      })
    );

    r.get(
      "/mcp/ollama/models",
      h(async (req, res) => {
        try {
          const models = await agents.listModels(req.query.host ? String(req.query.host) : undefined);
          res.json({ models });
        } catch (err) {
          throw new PanelError(err instanceof Error ? err.message : String(err), 502);
        }
      })
    );

    r.post(
      "/mcp/ollama/test",
      h(async (req, res) => {
        try {
          res.json(await agents.testOllama(req.body?.host ? String(req.body.host) : undefined));
        } catch (err) {
          throw new PanelError(err instanceof Error ? err.message : String(err), 502);
        }
      })
    );

    r.patch(
      "/mcp/bots/:id",
      h((req, res) => {
        res.json(agents.setBotAgent(req.params.id!, req.body ?? {}));
      })
    );

    r.post(
      "/mcp/agent/:id/message",
      h(async (req, res) => {
        const text = String(req.body?.text ?? "").trim();
        if (!text) throw new PanelError("Message cannot be empty.");
        const reply = await agents.panelMessage(req.params.id!, text.slice(0, 4000));
        res.json({ reply });
      })
    );

    r.get(
      "/mcp/agent/:id/history",
      h((req, res) => {
        res.json({ messages: agents.getTranscript(req.params.id!) });
      })
    );

    r.post(
      "/mcp/agent/:id/reset",
      h((req, res) => {
        agents.resetConversation(req.params.id!);
        res.json({ ok: true });
      })
    );

    r.post(
      "/mcp/agent/:id/stop",
      h((req, res) => {
        agents.stopRun(req.params.id!);
        res.json({ ok: true });
      })
    );
  }

  r.get(
    "/bots/:id/build/preview",
    h(async (req, res) => {
      const inst = manager.mustGet(req.params.id!);
      const schematicId = String(req.query.schematicId ?? "");
      if (!schematicId) throw new PanelError("schematicId is required");
      const version = String(req.query.version ?? "1.20.4");
      const rotateY = req.query.rotateY != null ? Number(req.query.rotateY) : 0;
      const mirrorX = req.query.mirrorX === "1" || req.query.mirrorX === "true";
      const mirrorZ = req.query.mirrorZ === "1" || req.query.mirrorZ === "true";
      res.json(
        await inst.build.previewMaterials(schematicId, version, {
          rotateY: (rotateY as 0 | 90 | 180 | 270) || 0,
          mirrorX,
          mirrorZ
        })
      );
    })
  );

  return r;
}

/** PanelError → anlamlı HTTP durumu; diğerleri 500 */
function socketId(req: Request): string | undefined {
  const header = req.get("x-caya-socket");
  return header?.trim() || undefined;
}

export function restErrorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof PanelError) {
    res.status(err.httpStatus).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : "Unknown server error" });
}
