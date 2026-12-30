import { Link } from "react-router-dom";
import { Backpack, Drumstick, Heart, MapPin } from "lucide-react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { dimensionLabel, fmtPos } from "../lib/format";
import type { BotSnapshot, ServerProfile } from "../lib/types";
import { useAppStore } from "../stores/useAppStore";
import { StatBar } from "./Bars";
import { StatusBadge } from "./StatusBadge";
import { TaskLine } from "./TaskLine";

export function BotCard({
  bot,
  server,
  selected,
  onToggleSelect
}: {
  bot: BotSnapshot;
  server?: ServerProfile;
  /** issue #34 — dashboard çoklu seçim */
  selected?: boolean;
  onToggleSelect?: () => void;
}) {
  const toast = useAppStore((s) => s.toast);
  const accounts = useAppStore((s) => s.accounts);
  const { t, locale } = useI18n();
  const account = accounts.find((row) => row.id === bot.config.accountId);
  const head = account?.uuid ? `https://mc-heads.net/avatar/${account.uuid}/32` : null;
  const running = bot.status !== "stopped";
  const problem = bot.runtime.errorCode
    ? t(bot.runtime.errorCode)
    : bot.runtime.kickReason || bot.runtime.lastError;
  // ana envanter + hotbar doluluk (36 slot) — 30+ olunca kartta uyarı rozeti
  let invUsed: number | null = null;
  if (bot.inventory) {
    invUsed = 0;
    for (let s = 9; s <= 44; s++) if (bot.inventory.slots[s]) invUsed++;
  }

  const toggle = async () => {
    try {
      await api.post(`/api/bots/${bot.config.id}/${running ? "stop" : "start"}`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div
      className={`flex flex-col gap-3 rounded-xl border bg-zinc-900/70 p-4 transition-colors ${
        selected ? "border-indigo-500 ring-1 ring-indigo-500/60" : "border-zinc-800 hover:border-zinc-700"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        {onToggleSelect && (
          <input
            type="checkbox"
            checked={Boolean(selected)}
            onChange={onToggleSelect}
            aria-label={t("dashboard.select")}
            title={t("dashboard.select")}
            className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-indigo-500"
          />
        )}
        <Link to={`/bots/${bot.config.id}`} className="group min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {head && <img src={head} alt="" width={20} height={20} className="h-5 w-5 rounded bg-zinc-800" />}
            <div className="truncate font-semibold text-zinc-100 group-hover:text-indigo-300">
              {account?.username || bot.config.username}
            </div>
            {bot.config.auth === "microsoft" && (
              <span className="rounded bg-indigo-950 px-1.5 py-0.5 text-xs text-indigo-300">{t("accounts.premium")}</span>
            )}
          </div>
          <div className="truncate text-xs text-zinc-400">
            {server ? `${server.name} · ${server.host}:${server.port}` : t("botCard.noServer")}
          </div>
        </Link>
        <StatusBadge status={bot.status} />
      </div>

      {bot.status === "online" ? (
        <div className="flex flex-col gap-1.5">
          <StatBar
            value={bot.runtime.health}
            max={20}
            color="bg-red-500"
            label={t("botDetail.health")}
            icon={<Heart className="h-3 w-3 text-red-400" />}
          />
          <StatBar
            value={bot.runtime.food}
            max={20}
            color="bg-amber-500"
            label={t("botDetail.food")}
            icon={<Drumstick className="h-3 w-3 text-amber-400" />}
          />
          <TaskLine bot={bot} />
          <div className="mono flex items-center justify-between gap-x-2 text-xs text-zinc-400">
            <span className="flex min-w-0 items-center gap-1" title={`${fmtPos(bot.runtime.position)} · ${dimensionLabel(bot.runtime.dimension, locale)}`}>
              <MapPin className="h-3 w-3 shrink-0" />
              <span className="truncate">
                {fmtPos(bot.runtime.position)} · {dimensionLabel(bot.runtime.dimension, locale)}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {invUsed !== null && invUsed >= 30 && (
                <span
                  className={`flex items-center gap-1 ${invUsed >= 36 ? "text-red-400" : "text-amber-400"}`}
                  title={t("botCard.inventoryFull")}
                >
                  <Backpack className="h-3 w-3" /> {invUsed}/36
                </span>
              )}
              {bot.runtime.ping} ms
            </span>
          </div>
        </div>
      ) : problem ? (
        <div className="rounded-lg border border-red-900/60 bg-red-950/40 px-2.5 py-1.5 text-xs leading-snug text-red-300">
          {problem}
        </div>
      ) : (
        <div className="text-xs text-zinc-400 italic">{t("botCard.offline")}</div>
      )}

      <div className="mt-auto flex items-center gap-2">
        <button
          onClick={toggle}
          className={`flex-1 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
            running
              ? "bg-zinc-800 text-zinc-300 hover:bg-red-900/50 hover:text-red-200"
              : "bg-emerald-600 text-white hover:bg-emerald-500"
          }`}
        >
          {running ? t("botDetail.stop") : t("botDetail.start")}
        </button>
        <Link
          to={`/bots/${bot.config.id}`}
          className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-700"
        >
          {t("botCard.detail")}
        </Link>
      </div>
    </div>
  );
}
