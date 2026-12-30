import { useEffect, useState } from "react";
import { AddBotModal } from "../components/AddBotModal";
import { Advanced } from "../components/Advanced";
import { AllChatPanel } from "../components/AllChatPanel";
import { BotCard } from "../components/BotCard";
import { BotLogo } from "../components/BotLogo";
import { EventFeed } from "../components/EventFeed";
import { LogPanel } from "../components/LogPanel";
import { btn, field } from "../components/ui";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import type { BotSnapshot, BulkResult } from "../lib/types";
import { useAppStore } from "../stores/useAppStore";

/** From this many bots on there is a field to find one. */
const MANY_BOTS = 8;
/** Bots that need somebody come first, the others keep their order. */
const needsHelp = (b: BotSnapshot) => (b.status === "error" || b.status === "kicked" ? 0 : 1);

export function Dashboard() {
  const bots = useAppStore((s) => s.bots);
  const snapshotLoaded = useAppStore((s) => s.snapshotLoaded);
  const servers = useAppStore((s) => s.servers);
  const toast = useAppStore((s) => s.toast);
  const { t } = useI18n();
  const [showAdd, setShowAdd] = useState(false);
  const [bottomTab, setBottomTab] = useState<"events" | "chat" | "logs">("events");

  const [find, setFind] = useState("");
  const list = Object.values(bots);
  const wanted = find.trim().toLowerCase();
  const shown = list
    .filter((b) => !wanted || `${b.config.username} ${servers.find((s) => s.id === b.config.serverId)?.name ?? ""}`.toLowerCase().includes(wanted))
    .sort((a, b) => needsHelp(a) - needsHelp(b));
  const onlineCount = list.filter((b) => b.status === "online").length;

  // issue #34 — seçili botlara toplu işlem
  const [selected, setSelected] = useState<string[]>([]);
  const [chatText, setChatText] = useState("");
  const [hotbar, setHotbar] = useState(1);
  const [slot, setSlot] = useState(0);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [lastResult, setLastResult] = useState<BulkResult | null>(null);
  const botIds = list.map((b) => b.config.id).join(",");
  useEffect(() => {
    setSelected((cur) => cur.filter((id) => bots[id]));
  }, [botIds]);
  const toggleSelect = (id: string) => setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const runBulk = async (action: Record<string, unknown>) => {
    if (!selected.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      const res = await api.post<BulkResult>("/api/bots/bulk-action", { ids: selected, action });
      setLastResult(res);
      toast(res.failCount ? "error" : "success", t("dashboard.bulkDone", { action: res.action, ok: res.okCount, fail: res.failCount }));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBulkBusy(false);
    }
  };
  const bulkBtn = "rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50";

  const bulk = async (op: "start-all" | "stop-all") => {
    try {
      await api.post(`/api/bots/${op}`);
      toast("info", op === "start-all" ? t("dashboard.startingAll") : t("dashboard.stoppingAll"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex min-h-full flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold text-zinc-100">{t("dashboard.title")}</h1>
        <span className="rounded-full bg-zinc-800 px-2.5 py-0.5 text-xs text-zinc-400">
          {t("dashboard.onlineCount", { online: onlineCount, total: list.length })}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {list.length > MANY_BOTS && (
            <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={t("ui.findBot")} aria-label={t("ui.findBot")} className={`w-40 ${field}`} />
          )}
          {list.length > 1 && !selected.length && (
            <button type="button" onClick={() => setSelected(shown.map((b) => b.config.id))} className={btn.quiet}>
              {t("dashboard.selectAll")}
            </button>
          )}
          {list.length > 1 && (
            <>
              <button type="button" onClick={() => bulk("start-all")} className={`${btn.plain} text-emerald-300`}>
                {t("dashboard.startAll")}
              </button>
              <button type="button" onClick={() => bulk("stop-all")} className={btn.danger}>
                {t("dashboard.stopAll")}
              </button>
            </>
          )}
          <button type="button" onClick={() => setShowAdd(true)} className={btn.primary}>
            {t("dashboard.addBot")}
          </button>
        </div>
      </div>

      {selected.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl border border-indigo-800/70 bg-indigo-950/20 p-3" aria-busy={bulkBusy}>
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <span className={`rounded-full px-2 py-0.5 font-semibold ${selected.length ? "bg-indigo-600 text-white" : "bg-zinc-800 text-zinc-400"}`}>
              {t("dashboard.selectedCount", { count: selected.length })}
            </span>
            <button type="button" className={bulkBtn} onClick={() => setSelected(list.map((b) => b.config.id))}>
              {t("dashboard.selectAll")}
            </button>
            <button type="button" className={bulkBtn} disabled={!selected.length} onClick={() => setSelected([])}>
              {t("dashboard.clearSelection")}
            </button>
            <span className="mx-1 h-4 w-px bg-zinc-700" />
            <button type="button" className={`${bulkBtn} text-emerald-300`} disabled={!selected.length || bulkBusy} onClick={() => void runBulk({ type: "start" })}>
              {t("dashboard.bulkStart")}
            </button>
            <button type="button" className={`${bulkBtn} text-red-300`} disabled={!selected.length || bulkBusy} onClick={() => void runBulk({ type: "stop" })}>
              {t("dashboard.bulkStop")}
            </button>
            <button type="button" className={bulkBtn} disabled={!selected.length || bulkBusy} onClick={() => void runBulk({ type: "stop-work" })}>
              {t("dashboard.bulkStopWork")}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <form
              className="flex min-w-64 flex-1 items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const text = chatText.trim();
                if (!text) return;
                void runBulk({ type: "chat", text }).then(() => setChatText(""));
              }}
            >
              <input
                value={chatText}
                onChange={(e) => setChatText(e.target.value)}
                maxLength={256}
                placeholder={t("dashboard.bulkChatPlaceholder")}
                className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200"
              />
              <button type="submit" className={bulkBtn} disabled={!selected.length || bulkBusy || !chatText.trim()}>
                {t("dashboard.bulkChat")}
              </button>
            </form>
          </div>
          <Advanced id="bulk" title={t("dashboard.bulkMore")}>
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <button type="button" className={bulkBtn} disabled={!selected.length || bulkBusy} onClick={() => void runBulk({ type: "use-item" })}>
              {t("dashboard.bulkUse")}
            </button>
            <label className="flex items-center gap-1">
              {t("dashboard.bulkHotbar")}
              <input
                type="number"
                min={1}
                max={9}
                value={hotbar}
                onChange={(e) => setHotbar(Math.max(1, Math.min(9, Number(e.target.value) || 1)))}
                className="w-12 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-1 text-xs text-zinc-200"
              />
            </label>
            <button type="button" className={bulkBtn} disabled={!selected.length || bulkBusy} onClick={() => void runBulk({ type: "hotbar", hotbar: hotbar - 1 })}>
              {t("dashboard.bulkHotbarSet")}
            </button>
            <label className="flex items-center gap-1">
              {t("dashboard.bulkSlot")}
              <input
                type="number"
                min={0}
                max={89}
                value={slot}
                onChange={(e) => setSlot(Math.max(0, Math.min(89, Number(e.target.value) || 0)))}
                className="w-14 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-1 text-xs text-zinc-200"
              />
            </label>
            <button type="button" className={bulkBtn} disabled={!selected.length || bulkBusy} onClick={() => void runBulk({ type: "click-slot", slot })}>
              {t("dashboard.bulkClick")}
            </button>
            <button type="button" className={bulkBtn} disabled={!selected.length || bulkBusy} onClick={() => void runBulk({ type: "close-window" })}>
              {t("dashboard.bulkClose")}
            </button>
          </div>
          </Advanced>
          {lastResult && lastResult.results.length > 0 && (
            <details className="text-xs text-zinc-400">
              <summary className="cursor-pointer">
                {t("dashboard.bulkResults")}: {t("dashboard.bulkDone", { action: lastResult.action, ok: lastResult.okCount, fail: lastResult.failCount })}
              </summary>
              <ul className="mt-1 flex flex-col gap-0.5">
                {lastResult.results.map((r) => (
                  <li key={r.botId} className={r.ok ? "text-zinc-400" : "text-red-300"}>
                    {r.username}: {r.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {!snapshotLoaded ? (
        <p className="text-sm text-zinc-400" aria-busy="true">{t("common.loading")}</p>
      ) : list.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-zinc-800 text-zinc-400">
          <BotLogo className="h-12 w-12 opacity-70" />
          <p className="px-4 text-center text-sm">{t("dashboard.empty")}</p>
          <button type="button" onClick={() => setShowAdd(true)} className={btn.primary}>
            {t("dashboard.addBot")}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[repeat(auto-fill,minmax(16.5rem,1fr))]">
          {shown.map((b) => (
            <BotCard
              key={b.config.id}
              bot={b}
              server={servers.find((s) => s.id === b.config.serverId)}
              selected={selected.includes(b.config.id)}
              onToggleSelect={() => toggleSelect(b.config.id)}
            />
          ))}
        </div>
      )}

      {/* takes what is left of the page, and scrolls inside */}
      <section className="relative min-h-80 flex-1 rounded-xl border border-zinc-800 bg-zinc-900/50">
        <div className="absolute inset-0 flex flex-col p-3">
          <div className="mb-2 flex shrink-0 gap-1" role="tablist">
            {(["events", "chat", "logs"] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={bottomTab === id}
                onClick={() => setBottomTab(id)}
                className={`rounded-lg px-3 py-1 text-sm ${bottomTab === id ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}
              >
                {t(id === "events" ? "events.title" : id === "chat" ? "dashboard.allChat" : "dashboard.systemLogs")}
              </button>
            ))}
          </div>
          <div className={`min-h-0 flex-1 ${bottomTab === "events" ? "overflow-y-auto" : ""}`} role="tabpanel">
            {bottomTab === "events" ? <EventFeed /> : bottomTab === "logs" ? <LogPanel /> : <AllChatPanel />}
          </div>
        </div>
      </section>

      {showAdd && <AddBotModal onClose={() => setShowAdd(false)} />}
    </div>
  );
}
