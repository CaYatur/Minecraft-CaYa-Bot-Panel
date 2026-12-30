import {
  Backpack,
  CircleCheck,
  CircleX,
  HeartCrack,
  LayoutGrid,
  LogIn,
  LogOut,
  MessageSquare,
  Plug,
  Skull,
  StickyNote,
  Swords,
  Unplug,
  Workflow,
  type LucideIcon
} from "lucide-react";
import { Link } from "react-router-dom";
import { useI18n } from "../i18n/useI18n";
import { fmtTime } from "../lib/format";
import { taskName } from "../lib/taskName";
import type { GameEvent, GameEventType } from "../lib/types";
import { useAppStore } from "../stores/useAppStore";

const LOOK: Record<GameEventType, { icon: LucideIcon; tone: string }> = {
  chat: { icon: MessageSquare, tone: "text-zinc-400" },
  whisper: { icon: MessageSquare, tone: "text-purple-400" },
  server_message: { icon: MessageSquare, tone: "text-zinc-500" },
  player_joined: { icon: LogIn, tone: "text-sky-400" },
  player_left: { icon: LogOut, tone: "text-zinc-500" },
  bot_online: { icon: Plug, tone: "text-emerald-400" },
  bot_offline: { icon: Unplug, tone: "text-amber-400" },
  bot_died: { icon: Skull, tone: "text-red-400" },
  attacked: { icon: Swords, tone: "text-red-400" },
  low_health: { icon: HeartCrack, tone: "text-red-400" },
  task_done: { icon: CircleCheck, tone: "text-emerald-400" },
  task_failed: { icon: CircleX, tone: "text-red-400" },
  inventory_full: { icon: Backpack, tone: "text-amber-400" },
  menu_opened: { icon: LayoutGrid, tone: "text-sky-400" },
  rule_fired: { icon: Workflow, tone: "text-indigo-400" },
  rule_failed: { icon: Workflow, tone: "text-red-400" },
  note: { icon: StickyNote, tone: "text-indigo-300" }
};

/** What happened in the game, newest first. */
export function EventFeed({ botId, limit = 200, types }: { botId?: string; limit?: number; types?: readonly GameEventType[] }) {
  const { t, locale } = useI18n();
  const all = useAppStore((s) => s.events);
  const bots = useAppStore((s) => s.bots);
  const name = botId ? bots[botId]?.config.username : undefined;
  const events = all.filter((e) => (!types || types.includes(e.type)) && (!botId || e.botId === botId || Boolean(name && e.alsoSeenBy?.includes(name))));
  const shown = events.slice(-limit).reverse();
  if (!shown.length) return <p className="py-6 text-center text-sm text-zinc-400">{t("events.empty")}</p>;
  return (
    <ol className="flex flex-col">
      {shown.map((e) => (
        <EventLine key={e.id} event={e} time={fmtTime(e.ts, locale)} showBot={!botId} known={Boolean(bots[e.botId])} t={t} />
      ))}
    </ol>
  );
}

function EventLine({ event: e, time, showBot, known, t }: { event: GameEvent; time: string; showBot: boolean; known: boolean; t: (key: string, vars?: Record<string, string | number>) => string }) {
  const { icon: Icon, tone } = LOOK[e.type] ?? LOOK.note;
  const task = e.data?.task && e.data.label ? `${taskName({ type: String(e.data.task), label: String(e.data.label) }, t)}${e.data.error ? `: ${String(e.data.error)}` : ""}` : null;
  const text = task ?? e.text;
  const said = e.type === "chat" || e.type === "whisper" || e.type === "note";
  return (
    <li className="flex items-start gap-2.5 rounded-md px-1.5 py-1 text-sm hover:bg-zinc-800/40">
      <span className="mono mt-0.5 shrink-0 text-xs text-zinc-400 tabular-nums">{time}</span>
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`} aria-hidden="true" />
      <span className="min-w-0 flex-1 break-words text-zinc-300">
        {!said && <span>{t(`events.${e.type}`, { player: e.player ?? "?" })}</span>}
        {said && e.player && <b className="font-medium text-zinc-100">{e.player}: </b>}
        {e.type === "whisper" && <span className="text-purple-300">({t("events.whisper")}) </span>}
        {text && <span className={said ? "" : "text-zinc-400"}>{said ? text : ` — ${text}`}</span>}
      </span>
      {showBot &&
        (known ? (
          <Link to={`/bots/${e.botId}`} className="max-w-28 shrink-0 truncate rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400 hover:text-indigo-300">
            {e.bot}
          </Link>
        ) : (
          <span className="max-w-28 shrink-0 truncate rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400">{e.bot}</span>
        ))}
    </li>
  );
}
