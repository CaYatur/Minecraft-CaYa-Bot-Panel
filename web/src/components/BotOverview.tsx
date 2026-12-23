import { Backpack, MessageSquare, Square } from "lucide-react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { useAppStore } from "../stores/useAppStore";
import { NearbyPlayers } from "./NearbyPlayers";
import { TaskLine } from "./TaskLine";

const card = "rounded-xl border border-zinc-800 bg-zinc-900/50 p-4";

/** First tab of a bot: what it does now, who is around, the last messages. */
export function BotOverview({ botId, openTab }: { botId: string; openTab: (tab: string) => void }) {
  const bot = useAppStore((s) => s.bots[botId]);
  const chat = useAppStore((s) => s.chat[botId]);
  const toast = useAppStore((s) => s.toast);
  const { t } = useI18n();
  if (!bot) return null;
  const online = bot.status === "online";
  const slots = bot.inventory?.slots;
  const used = slots ? slots.filter((x, i) => x && i >= 9 && i <= 44).length : null;
  const busy = Boolean(bot.tasks.current) || bot.tasks.queue.length > 0;

  const stopWork = async () => {
    try {
      await api.post(`/api/bots/${botId}/action`, { type: "stop" });
      toast("info", t("tasks.stopped"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const jump = "rounded-lg bg-zinc-800 px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-700";
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className={`${card} lg:col-span-2`}>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-zinc-200">{t("ui.now")}</h2>
          <button
            type="button"
            disabled={!busy}
            onClick={() => void stopWork()}
            className="flex items-center gap-1.5 rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-red-300 hover:bg-red-900/40 disabled:opacity-40"
          >
            <Square className="h-3.5 w-3.5" aria-hidden="true" /> {t("ui.stopWork")}
          </button>
        </div>
        {online ? <TaskLine bot={bot} large /> : <p className="text-sm text-zinc-400">{t("ui.startFirst")}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {(["work", "build", "combat", "tasks", "view"] as const).map((tab) => (
            <button key={tab} type="button" className={jump} onClick={() => openTab(tab)}>
              {t(`ui.go.${tab}`)}
            </button>
          ))}
        </div>
      </section>

      <section className={card}>
        <NearbyPlayers botId={botId} inline />
      </section>

      <section className={`${card} flex flex-col gap-3`}>
        <button type="button" onClick={() => openTab("inventory")} className="flex items-center gap-2 text-left text-sm text-zinc-200 hover:text-indigo-300">
          <Backpack className="h-4 w-4" aria-hidden="true" />
          <span className="font-semibold">{t("botDetail.tabs.inventory")}</span>
          <span className={`mono ml-auto text-xs ${used !== null && used >= 30 ? "text-amber-300" : "text-zinc-400"}`}>{used === null ? "—" : `${used}/36`}</span>
        </button>
        <button type="button" onClick={() => openTab("chat")} className="flex items-center gap-2 border-t border-zinc-800 pt-3 text-left text-sm text-zinc-200 hover:text-indigo-300">
          <MessageSquare className="h-4 w-4" aria-hidden="true" />
          <span className="font-semibold">{t("ui.lastMessages")}</span>
        </button>
        {chat?.length ? (
          <ul className="flex flex-col gap-1 text-sm text-zinc-300">
            {chat.slice(-5).map((m, i) => (
              <li key={`${m.ts}-${i}`} className="truncate" title={m.fullText ?? m.text}>
                {m.username ? <b className="font-medium text-zinc-100">{m.username}: </b> : null}
                {m.text}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-zinc-400">{t("dashboard.allChatEmpty")}</p>
        )}
      </section>
    </div>
  );
}
