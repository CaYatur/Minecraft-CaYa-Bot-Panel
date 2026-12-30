import { useI18n } from "../i18n/useI18n";
import { taskName } from "../lib/taskName";
import type { BotSnapshot } from "../lib/types";

/** What the bot is doing right now, with progress when the task reports it. */
export function TaskLine({ bot, large }: { bot: BotSnapshot; large?: boolean }) {
  const { t } = useI18n();
  const task = bot.tasks.current;
  const waiting = bot.tasks.queue.length;
  const p = task?.progress;
  const pct = p && p.total > 0 ? Math.max(0, Math.min(100, (p.done / p.total) * 100)) : null;
  return (
    <div className="min-w-0">
      <div className={`flex items-center gap-2 ${large ? "text-base" : "text-sm"}`}>
        <span className={`h-2 w-2 shrink-0 rounded-full ${task ? "bg-emerald-400" : "bg-zinc-600"}`} aria-hidden="true" />
        <span className={`min-w-0 flex-1 truncate ${task ? "text-zinc-100" : "text-zinc-400"}`} title={task?.label}>
          {task ? taskName(task, t) : t("ui.idle")}
        </span>
        {p && p.total > 0 && (
          <span className="mono shrink-0 text-xs text-zinc-400">
            {p.done}/{p.total}
          </span>
        )}
        {waiting > 0 && <span className="shrink-0 text-xs text-zinc-400">{t("ui.waiting", { n: waiting })}</span>}
      </div>
      {pct !== null && (
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-zinc-800">
          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}
