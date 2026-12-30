import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Axe,
  Backpack,
  Construction,
  Drumstick,
  Eye,
  Grid3x3,
  Heart,
  LayoutDashboard,
  ListChecks,
  MapPin,
  MessageSquare,
  Play,
  RotateCcw,
  ScrollText,
  Square,
  Star,
  Swords,
  Wrench,
  type LucideIcon
} from "lucide-react";
import { StatBar } from "../components/Bars";
import { BotOverview } from "../components/BotOverview";
import { BotSettings } from "../components/BotSettings";
import { BuildPanel } from "../components/BuildPanel";
import { ChatPanel } from "../components/ChatPanel";
import { CombatPanel } from "../components/CombatPanel";
import { GatherCraftPanel } from "../components/GatherCraftPanel";
import { InventoryPanel } from "../components/InventoryPanel";
import { LiveView } from "../components/LiveView";
import { LogPanel } from "../components/LogPanel";
import { StatusBadge } from "../components/StatusBadge";
import { SurvivalPanel } from "../components/SurvivalPanel";
import { TaskLine } from "../components/TaskLine";
import { TasksPanel } from "../components/TasksPanel";
import { btn } from "../components/ui";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { dimensionLabel, fmtPos } from "../lib/format";
import { useAppStore } from "../stores/useAppStore";

/** What it is and has, what it does, what is around it, the rest. */
const GROUPS = [
  ["overview", "chat", "inventory"],
  ["work", "build", "combat", "survival"],
  ["tasks", "view"],
  ["logs", "settings"]
] as const;
type Tab = (typeof GROUPS)[number][number];
const isTab = (v: string | null): v is Tab => GROUPS.some((g) => (g as readonly string[]).includes(v ?? ""));

export function BotDetail() {
  const { id = "" } = useParams();
  const bot = useAppStore((s) => s.bots[id]);
  const servers = useAppStore((s) => s.servers);
  const accounts = useAppStore((s) => s.accounts);
  const toast = useAppStore((s) => s.toast);
  const { t, locale } = useI18n();
  // kept in the address, so a reload or a shared link opens the same tab
  const [params, setParams] = useSearchParams();
  const tabParam = params.get("tab");
  const tab: Tab = isTab(tabParam) ? tabParam : "overview";
  const [allTabs, setAllTabs] = useState(false);
  const setTab = (next: string) => {
    setAllTabs(false);
    setParams(next === "overview" ? {} : { tab: next }, { replace: true });
  };
  const strip = useRef<HTMLDivElement>(null);
  // the open tab may be outside the strip on narrow screens
  useEffect(() => {
    const box = strip.current;
    const open = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!box || !open) return;
    const left = open.offsetLeft - box.offsetLeft;
    if (left < box.scrollLeft || left + open.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = left - (box.clientWidth - open.offsetWidth) / 2;
  }, [tab, Boolean(bot), allTabs]);

  const TABS: Record<Tab, { label: string; icon: LucideIcon }> = {
    overview: { label: t("ui.overview"), icon: LayoutDashboard },
    chat: { label: t("botDetail.tabs.chat"), icon: MessageSquare },
    inventory: { label: t("botDetail.tabs.inventory"), icon: Backpack },
    work: { label: t("botDetail.tabs.work"), icon: Axe },
    build: { label: t("botDetail.tabs.build"), icon: Construction },
    combat: { label: t("botDetail.tabs.combat"), icon: Swords },
    survival: { label: t("botDetail.tabs.survival"), icon: Drumstick },
    tasks: { label: t("botDetail.tabs.tasks"), icon: ListChecks },
    view: { label: t("live.tab"), icon: Eye },
    logs: { label: t("botDetail.tabs.logs"), icon: ScrollText },
    settings: { label: t("nav.settings"), icon: Wrench }
  };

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
  const online = bot.status === "online";
  const busy = Boolean(bot.tasks.current) || bot.tasks.queue.length > 0;
  const problem = bot.runtime.errorCode ? t(bot.runtime.errorCode) : bot.runtime.kickReason || bot.runtime.lastError;
  const linked = accounts.find((row) => row.id === bot.config.accountId);
  const head = linked?.uuid ? `https://mc-heads.net/avatar/${linked.uuid}/32` : null;

  const post = async (path: string, body?: unknown, done?: string) => {
    try {
      await api.post(`/api/bots/${id}/${path}`, body);
      if (done) toast("info", done);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };
  const resetWork = () => {
    if (confirm(t("botDetail.resetWorkConfirm", { name: bot.config.username }))) void post("action", { type: "reset-work" }, t("botDetail.resetWorkDone"));
  };

  const tabButton = (tabId: Tab, look: (on: boolean) => string) => {
    const { label, icon: Icon } = TABS[tabId];
    return (
      <button key={tabId} type="button" role="tab" aria-selected={tab === tabId} onClick={() => setTab(tabId)} className={look(tab === tabId)}>
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" /> <span className="truncate">{label}</span>
      </button>
    );
  };

  return (
    <div className="flex min-h-full flex-col gap-3 p-4 md:p-6">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2">
        <Link to="/" aria-label={t("botDetail.backToPanel")} className="rounded p-1 text-zinc-400 hover:text-zinc-200 md:hidden">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        {head && <img src={head} alt="" width={28} height={28} className="h-7 w-7 rounded bg-zinc-800" />}
        <h1 className="text-xl font-bold text-zinc-100">{linked?.username || bot.config.username}</h1>
        {bot.config.auth === "microsoft" && <span className="rounded bg-indigo-950 px-1.5 py-0.5 text-xs text-indigo-300">{t("accounts.premium")}</span>}
        <StatusBadge status={bot.status} />
        <span className="order-last min-w-0 basis-full truncate text-xs text-zinc-400 sm:order-none sm:basis-auto">
          {server ? `${server.name} · ${server.host}:${server.port} · ${server.version}` : t("botCard.noServer")}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={resetWork} title={t("botDetail.resetWorkTitle")} aria-label={t("botDetail.resetWork")} className={btn.quiet}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> <span className="hidden sm:inline">{t("botDetail.resetWork")}</span>
          </button>
          <button type="button" onClick={() => void post(running ? "stop" : "start")} className={running ? btn.danger : btn.go}>
            {running ? <Square className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
            {t(running ? "ui.stopBot" : "ui.startBot")}
          </button>
        </div>
      </div>

      {problem && !online && <div className="rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-sm text-red-300">{problem}</div>}
      {bot.config.alwaysOn?.antiAfk?.enabled && (
        <div className="rounded-lg border border-amber-900/60 bg-amber-950/40 px-3 py-2 text-sm text-amber-200">{t("ops.antiAfkHelp")}</div>
      )}

      <div className="shrink-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
        <div className="grid grid-cols-2 gap-x-8 gap-y-2 lg:grid-cols-4">
          <StatBar value={bot.runtime.health} max={20} color="bg-red-500" label={t("botDetail.health")} icon={<Heart className="h-3.5 w-3.5 text-red-400" />} />
          <StatBar value={bot.runtime.food} max={20} color="bg-amber-500" label={t("botDetail.food")} icon={<Drumstick className="h-3.5 w-3.5 text-amber-400" />} />
          <div className="mono flex items-center gap-1.5 text-xs whitespace-nowrap text-zinc-400">
            <Star className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {t("botDetail.level", { n: bot.runtime.xpLevel })} · {bot.runtime.ping} ms
          </div>
          <div className="mono flex min-w-0 items-center gap-1.5 text-xs text-zinc-400" title={dimensionLabel(bot.runtime.dimension, locale)}>
            <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {fmtPos(bot.runtime.position)} · {dimensionLabel(bot.runtime.dimension, locale)}
            </span>
          </div>
        </div>
        {/* what it is doing, and the way to end it, on every tab */}
        <div className="mt-3 flex items-center gap-3 border-t border-zinc-800 pt-3">
          <div className="min-w-0 flex-1">{online ? <TaskLine bot={bot} /> : <p className="text-sm text-zinc-400">{t(running ? "ui.notOnline" : "ui.startFirst")}</p>}</div>
          <button type="button" disabled={!busy} onClick={() => void post("action", { type: "stop" }, t("tasks.stopped"))} className={btn.danger}>
            <Square className="h-3.5 w-3.5" aria-hidden="true" /> {t("ui.stopWork")}
          </button>
        </div>
      </div>

      <div className="shrink-0 border-b border-zinc-800">
        <div className="flex items-stretch">
          <div ref={strip} className="flex min-w-0 flex-1 overflow-x-auto overflow-y-hidden" role="tablist">
            {GROUPS.map((group, i) => (
              <Fragment key={group[0]}>
                {i > 0 && <span className="mx-1 my-3 w-px shrink-0 bg-zinc-800" aria-hidden="true" />}
                {group.map((x) =>
                  tabButton(
                    x,
                    (on) =>
                      `flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2.5 text-sm transition-colors ${on ? "border-indigo-400 text-zinc-100" : "border-transparent text-zinc-400 hover:text-zinc-200"}`
                  )
                )}
              </Fragment>
            ))}
          </div>
          <button
            type="button"
            aria-expanded={allTabs}
            aria-label={t("ui.allTabs")}
            title={t("ui.allTabs")}
            onClick={() => setAllTabs((v) => !v)}
            className={`shrink-0 border-l border-zinc-800 px-3 lg:hidden ${allTabs ? "text-indigo-300" : "text-zinc-400"}`}
          >
            <Grid3x3 className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {allTabs && (
          <div className="grid grid-cols-3 gap-1.5 py-2 lg:hidden">
            {GROUPS.flat().map((x) =>
              tabButton(x, (on) => `flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-2.5 text-sm ${on ? "bg-indigo-600/25 text-indigo-200" : "bg-zinc-900 text-zinc-300"}`)
            )}
          </div>
        )}
      </div>

      {/* the page scrolls, not a box inside it; chat and logs keep their own height */}
      {tab === "chat" || tab === "logs" ? (
        <div className="h-[calc(100dvh-20rem)] min-h-96 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">{tab === "chat" ? <ChatPanel botId={id} /> : <LogPanel botId={id} />}</div>
      ) : (
        <div className="min-w-0">
          {tab === "overview" && <BotOverview botId={id} openTab={setTab} />}
          {tab === "inventory" && <InventoryPanel botId={id} />}
          {tab === "work" && <GatherCraftPanel botId={id} />}
          {tab === "build" && <BuildPanel botId={id} />}
          {tab === "combat" && <CombatPanel botId={id} />}
          {tab === "survival" && <SurvivalPanel botId={id} />}
          {tab === "tasks" && <TasksPanel botId={id} />}
          {tab === "view" && <LiveView botId={id} />}
          {tab === "settings" && <BotSettings botId={id} />}
        </div>
      )}
    </div>
  );
}
