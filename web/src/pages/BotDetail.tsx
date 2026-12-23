import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Axe,
  Backpack,
  Construction,
  Drumstick,
  Eye,
  Heart,
  LayoutDashboard,
  ListChecks,
  MapPin,
  MessageSquare,
  RotateCcw,
  ScrollText,
  Star,
  Swords,
  Wrench
} from "lucide-react";
import { StatBar } from "../components/Bars";
import { ChatPanel } from "../components/ChatPanel";
import { CombatPanel } from "../components/CombatPanel";
import { GatherCraftPanel } from "../components/GatherCraftPanel";
import { LogPanel } from "../components/LogPanel";
import { InventoryPanel } from "../components/InventoryPanel";
import { StatusBadge } from "../components/StatusBadge";
import { BuildPanel } from "../components/BuildPanel";
import { AlwaysOnCard, LoginPluginCard } from "../components/OpsPanels";
import { LiveView } from "../components/LiveView";
import { BotOverview } from "../components/BotOverview";
import { SurvivalPanel } from "../components/SurvivalPanel";
import { TasksPanel } from "../components/TasksPanel";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { dimensionLabel, fmtPos } from "../lib/format";
import type { StateSnapshot } from "../lib/types";
import { useAppStore } from "../stores/useAppStore";

const TAB_IDS = ["overview", "chat", "inventory", "work", "build", "combat", "survival", "tasks", "view", "logs", "settings"] as const;
type Tab = (typeof TAB_IDS)[number];
const isTab = (v: string | null): v is Tab => TAB_IDS.some((x) => x === v);

export function BotDetail() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const bot = useAppStore((s) => s.bots[id]);
  const servers = useAppStore((s) => s.servers);
  const accounts = useAppStore((s) => s.accounts);
  const applySnapshot = useAppStore((s) => s.applySnapshot);
  const toast = useAppStore((s) => s.toast);
  const { t, locale } = useI18n();
  // kept in the address, so a reload or a shared link opens the same tab
  const [params, setParams] = useSearchParams();
  const tabParam = params.get("tab");
  const tab: Tab = isTab(tabParam) ? tabParam : "overview";
  const setTab = (next: string) => setParams(next === "overview" ? {} : { tab: next }, { replace: true });
  const strip = useRef<HTMLDivElement>(null);
  // the open tab may be outside the strip on narrow screens
  useEffect(() => {
    const box = strip.current;
    const open = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!box || !open) return;
    const left = open.offsetLeft - box.offsetLeft;
    if (left < box.scrollLeft || left + open.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = left - (box.clientWidth - open.offsetWidth) / 2;
  }, [tab, Boolean(bot)]);
  /** yetkili oyuncular — virgülle ayrılmış metin */
  const [authText, setAuthText] = useState("");
  const [authSaving, setAuthSaving] = useState(false);
  const [loginMode, setLoginMode] = useState<"offline" | "microsoft">("offline");
  const [accountId, setAccountId] = useState("");

  const TABS: { id: Tab; label: string; icon: typeof MessageSquare }[] = [
    { id: "overview", label: t("ui.overview"), icon: LayoutDashboard },
    { id: "chat", label: t("botDetail.tabs.chat"), icon: MessageSquare },
    { id: "inventory", label: t("botDetail.tabs.inventory"), icon: Backpack },
    { id: "work", label: t("botDetail.tabs.work"), icon: Axe },
    { id: "build", label: t("botDetail.tabs.build"), icon: Construction },
    { id: "combat", label: t("botDetail.tabs.combat"), icon: Swords },
    { id: "survival", label: t("botDetail.tabs.survival"), icon: Drumstick },
    { id: "tasks", label: t("botDetail.tabs.tasks"), icon: ListChecks },
    { id: "view", label: t("live.tab"), icon: Eye },
    { id: "logs", label: t("botDetail.tabs.logs"), icon: ScrollText },
    { id: "settings", label: t("nav.settings"), icon: Wrench }
  ];

  // bot değişince yetkili listesini senkronla
  useEffect(() => {
    if (!bot) return;
    setAuthText((bot.config.authorizedPlayers ?? []).join(", "));
    setLoginMode(bot.config.auth === "microsoft" ? "microsoft" : "offline");
    setAccountId(bot.config.accountId ?? "");
  }, [id, bot?.config.authorizedPlayers?.join(","), bot?.config.auth, bot?.config.accountId]);

  if (!bot) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-zinc-400">
        <p>{t("botDetail.notFound")}</p>
        <Link to="/" className="text-indigo-400 hover:underline">
          {t("botDetail.backToPanel")}
        </Link>
      </div>
    );
  }

  const server = servers.find((s) => s.id === bot.config.serverId);
  const running = bot.status !== "stopped";

  const refresh = async () => applySnapshot(await api.get<StateSnapshot>("/api/state"));

  const saveAuthorized = async () => {
    const list = authText
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setAuthSaving(true);
    try {
      await api.patch(`/api/bots/${id}`, { authorizedPlayers: list });
      await refresh();
      toast("success", t("botDetail.authorizedSaved", { n: list.length }));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setAuthSaving(false);
    }
  };

  const toggle = async () => {
    try {
      await api.post(`/api/bots/${id}/${running ? "stop" : "start"}`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const toggleAutostart = async () => {
    try {
      await api.patch(`/api/bots/${id}`, { autostart: !bot.config.autostart });
      await refresh();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const remove = async () => {
    if (!confirm(t("botDetail.deleteConfirm", { name: bot.config.username }))) return;
    try {
      await api.del(`/api/bots/${id}`);
      toast("info", t("botDetail.deleted", { name: bot.config.username }));
      navigate("/");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const resetWork = async () => {
    if (!confirm(t("botDetail.resetWorkConfirm", { name: bot.config.username }))) return;
    try {
      await api.post(`/api/bots/${id}/action`, { type: "reset-work" });
      toast("info", t("botDetail.resetWorkDone"));
      await refresh();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const problem = bot.runtime.errorCode
    ? t(bot.runtime.errorCode)
    : bot.runtime.kickReason || bot.runtime.lastError;
  const linked = accounts.find((row) => row.id === bot.config.accountId);
  const head = linked?.uuid ? `https://mc-heads.net/avatar/${linked.uuid}/32` : null;

  const saveLogin = async () => {
    try {
      await api.patch(`/api/bots/${id}`, {
        auth: loginMode,
        accountId: loginMode === "microsoft" ? accountId : null
      });
      await refresh();
      toast("success", t("common.save"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex min-h-full flex-col gap-3 p-4 md:p-6">
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <Link to="/" aria-label={t("botDetail.backToPanel")} className="rounded p-1 text-zinc-400 hover:text-zinc-200">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        {head && <img src={head} alt="" width={28} height={28} className="h-7 w-7 rounded bg-zinc-800" />}
        <h1 className="text-xl font-bold text-zinc-100">{linked?.username || bot.config.username}</h1>
        {bot.config.auth === "microsoft" && (
          <span className="rounded bg-indigo-950 px-1.5 py-0.5 text-xs text-indigo-300">{t("accounts.premium")}</span>
        )}
        <StatusBadge status={bot.status} />
        <span className="text-xs text-zinc-400">
          {server
            ? `${server.name} · ${server.host}:${server.port} · ${server.version}`
            : t("settings.serverProfiles")}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void resetWork()}
            title={t("botDetail.resetWorkTitle")}
            className="flex items-center gap-1.5 rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-amber-200 hover:bg-zinc-700"
          >
            <RotateCcw className="h-3.5 w-3.5" /> {t("botDetail.resetWork")}
          </button>
          <button
            onClick={toggle}
            className={`rounded-lg px-4 py-1.5 text-sm font-medium ${
              running ? "bg-zinc-800 text-red-300 hover:bg-red-900/40" : "bg-emerald-600 text-white hover:bg-emerald-500"
            }`}
          >
            {running ? t("botDetail.stop") : t("botDetail.start")}
          </button>
        </div>
      </div>

      {problem && bot.status !== "online" && (
        <div className="rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-sm text-red-300">{problem}</div>
      )}
      {bot.config.alwaysOn?.antiAfk?.enabled && (
        <div className="rounded-lg border border-amber-900/60 bg-amber-950/40 px-3 py-2 text-sm text-amber-200">{t("ops.antiAfkHelp")}</div>
      )}

      <div className="grid shrink-0 grid-cols-2 gap-x-8 gap-y-2 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 sm:grid-cols-4">
        <StatBar
          value={bot.runtime.health}
          max={20}
          color="bg-red-500"
          label={t("botDetail.health")}
          icon={<Heart className="h-3.5 w-3.5 text-red-400" />}
        />
        <StatBar
          value={bot.runtime.food}
          max={20}
          color="bg-amber-500"
          label={t("botDetail.food")}
          icon={<Drumstick className="h-3.5 w-3.5 text-amber-400" />}
        />
        <div className="mono flex items-center gap-2 text-xs text-zinc-400">
          <span className="flex items-center gap-1">
            <Star className="h-3.5 w-3.5" /> {t("botDetail.level", { n: bot.runtime.xpLevel })}
          </span>
          <span className="text-zinc-400">·</span>
          <span>{bot.runtime.ping} ms</span>
        </div>
        <div className="mono flex flex-wrap items-center gap-x-1 text-xs text-zinc-400">
          <span className="flex items-center gap-1 whitespace-nowrap">
            <MapPin className="h-3.5 w-3.5 shrink-0" /> {fmtPos(bot.runtime.position)}
          </span>
          <span className="text-zinc-400">({dimensionLabel(bot.runtime.dimension, locale)})</span>
        </div>
      </div>

      <div ref={strip} className="flex shrink-0 gap-1 overflow-x-auto overflow-y-hidden border-b border-zinc-800" role="tablist">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={`flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm transition-colors ${
              tab === item.id ? "border-indigo-400 text-zinc-100" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <item.icon className="h-4 w-4" aria-hidden="true" /> {item.label}
          </button>
        ))}
      </div>

      {/* the page scrolls, not a box inside it; chat and logs keep their own height */}
      <div className={tab === "overview" ? "" : "flex min-h-[28rem] shrink-0 grow flex-col rounded-xl border border-zinc-800 bg-zinc-900/50 p-3"}>
        <div className={tab === "chat" || tab === "logs" ? "h-[calc(100dvh-20rem)] min-h-96" : "min-w-0"}>
          {tab === "chat" || tab === "logs" ? (
            <div className="h-full">
              {tab === "chat" && <ChatPanel botId={id} />}
              {tab === "logs" && <LogPanel botId={id} />}
            </div>
          ) : (
            <>
              {tab === "inventory" && <InventoryPanel botId={id} />}
              {tab === "tasks" && <TasksPanel botId={id} />}
              {tab === "combat" && <CombatPanel botId={id} />}
              {tab === "survival" && <SurvivalPanel botId={id} />}
              {tab === "work" && <GatherCraftPanel botId={id} />}
              {tab === "build" && <BuildPanel botId={id} />}
              {tab === "overview" && <BotOverview botId={id} openTab={setTab} />}
              {tab === "settings" && (
                <div className="flex flex-col gap-6">
                  <section>
                    <h2 className="mb-2 text-sm font-semibold text-zinc-200">{t("accounts.authMode")}</h2>
                <div className="flex flex-col gap-4">
                  <p className="text-sm leading-relaxed text-zinc-400">{t("ops.loginHelp")}</p>
                  <div className="flex flex-wrap items-end gap-2">
                  <label className="flex flex-col gap-1 text-xs text-zinc-400">
                    {t("accounts.authMode")}
                    <select
                      value={loginMode}
                      onChange={(e) => setLoginMode(e.target.value === "microsoft" ? "microsoft" : "offline")}
                      className="rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-sm text-zinc-100"
                    >
                      <option value="offline">{t("accounts.offline")}</option>
                      <option value="microsoft">{t("accounts.microsoft")}</option>
                    </select>
                  </label>
                  {loginMode === "microsoft" && (
                    <label className="flex min-w-[12rem] flex-col gap-1 text-xs text-zinc-400">
                      {t("accounts.pickAccount")}
                      <select
                        value={accountId}
                        onChange={(e) => setAccountId(e.target.value)}
                        className="rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-sm text-zinc-100"
                      >
                        <option value="">{t("accounts.pickAccount")}</option>
                        {accounts.map((account) => (
                          <option key={account.id} value={account.id}>
                            {account.username || account.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button type="button" onClick={() => void saveLogin()} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-1.5 text-sm text-white hover:bg-indigo-500 active:bg-indigo-800">
                    {t("common.save")}
                  </button>
                  <Link to="/accounts" className="rounded-lg px-2 py-1.5 text-sm text-indigo-300 hover:bg-indigo-950 hover:text-white">
                    {t("accounts.title")}
                  </Link>
                  </div>
                  <LoginPluginCard botId={id} />
                </div>
                  </section>
                  <section>
                    <h2 className="mb-2 text-sm font-semibold text-zinc-200">{t("ops.alwaysOn")}</h2>
                    <AlwaysOnCard botId={id} />
                  </section>

      <div
        className="shrink-0 rounded-xl border border-indigo-900/40 bg-indigo-950/15 px-3 py-2"
        title={t("botDetail.authorizedHelp")}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="text-xs font-semibold tracking-wide text-indigo-300/90 uppercase">
            {t("botDetail.authorized")}
          </div>
          <span className="text-xs text-zinc-400">{t("botDetail.authorizedHint")}</span>
          <input
            value={authText}
            onChange={(e) => setAuthText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void saveAuthorized();
            }}
            placeholder={t("botDetail.authorizedPlaceholder")}
            className="min-w-[12rem] flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1 text-sm text-zinc-100 outline-none focus:border-indigo-500"
          />
          <button
            type="button"
            disabled={authSaving}
            onClick={() => void saveAuthorized()}
            className="rounded-lg bg-indigo-600 px-3 py-1 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            {authSaving ? "…" : t("botDetail.authorizedSave")}
          </button>
        </div>
        {(bot.config.authorizedPlayers ?? []).length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {(bot.config.authorizedPlayers ?? []).map((p) => (
              <span
                key={p}
                className="rounded-full bg-indigo-950/60 px-2 py-0.5 text-xs text-indigo-200"
              >
                {p}
              </span>
            ))}
          </div>
        ) : (
          <p className="mt-1 text-xs text-amber-500/90">{t("botDetail.authorizedEmpty")}</p>
        )}
      </div>


                  <section className="flex flex-wrap items-center gap-3 rounded-xl border border-red-900/50 p-3">
                    <p className="min-w-48 flex-1 text-sm text-zinc-400">{t("ui.deleteHint")}</p>
                    <button type="button" onClick={remove} className="rounded-lg bg-red-900/50 px-3 py-1.5 text-sm text-red-200 hover:bg-red-800/60">
                      {t("botDetail.delete")}
                    </button>
                  </section>
                </div>
              )}
              {tab === "view" && <LiveView botId={id} />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
