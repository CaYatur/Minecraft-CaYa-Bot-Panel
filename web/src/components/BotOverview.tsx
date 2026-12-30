import { Axe, Backpack, Construction, Eye, ListChecks, MessageSquare, Navigation, Pickaxe, Swords, Zap } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { sendChat } from "../lib/socket";
import { readGather, readPlace } from "../lib/where";
import { useAppStore } from "../stores/useAppStore";
import { EventFeed } from "./EventFeed";
import { ItemPicker } from "./ItemPicker";
import { NearbyPlayers } from "./NearbyPlayers";
import { btn, Card, field } from "./ui";

const GO = { work: Axe, build: Construction, combat: Swords, tasks: ListChecks, view: Eye } as const;

/** First tab of a bot: the orders one gives most, who is around, and what happened. */
export function BotOverview({ botId, openTab }: { botId: string; openTab: (tab: string) => void }) {
  const bot = useAppStore((s) => s.bots[botId]);
  const chat = useAppStore((s) => s.chat[botId]);
  const servers = useAppStore((s) => s.servers);
  const places = useAppStore((s) => (bot ? s.waypoints[bot.config.serverId] : undefined)) ?? [];
  const toast = useAppStore((s) => s.toast);
  const { t } = useI18n();
  const [where, setWhere] = useState("");
  const [item, setItem] = useState("oak_log");
  const [count, setCount] = useState("16");
  const [say, setSay] = useState("");
  if (!bot) return null;
  const online = bot.status === "online";
  const slots = bot.inventory?.slots;
  const used = slots ? slots.filter((x, i) => x && i >= 9 && i <= 44).length : null;
  const version = servers.find((s) => s.id === bot.config.serverId)?.version ?? "auto";

  const act = async (action: Record<string, unknown>, done: string) => {
    try {
      await api.post(`/api/bots/${botId}/action`, action);
      toast("info", done);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };
  const go = (follow: boolean) => {
    const place = readPlace(where, places);
    if (!place || (follow && place.type !== "goto-player")) return toast("error", t("ui.whereWrong"));
    if (follow) void act({ type: "follow", player: place.player, distance: 3 }, t("tasks.followingToast", { name: String(place.player) }));
    else void act(place, place.type === "goto-player" ? t("tasks.gotoPlayerToast", { name: String(place.player) }) : t("tasks.gotoTarget"));
  };
  const submit = (run: () => void) => (e: FormEvent) => {
    e.preventDefault();
    run();
  };

  const row = "flex flex-col gap-1.5";
  const label = "flex items-center gap-1.5 text-xs text-zinc-400";
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title={t("ui.quick")} icon={Zap} className="lg:col-span-2">
        <div className="grid gap-4 lg:grid-cols-3">
          <form className={row} onSubmit={submit(() => go(false))}>
            <label className={label} htmlFor="quick-where">
              <Navigation className="h-3.5 w-3.5" aria-hidden="true" /> {t("ui.where")}
            </label>
            <input id="quick-where" list="quick-places" value={where} onChange={(e) => setWhere(e.target.value)} placeholder={t("ui.wherePlaceholder")} className={field} />
            <datalist id="quick-places">
              {places.map((p) => (
                <option key={p.id} value={p.name} />
              ))}
            </datalist>
            <div className="flex gap-2">
              <button type="submit" disabled={!online || !where.trim()} className={btn.primary}>
                {t("ui.goThere")}
              </button>
              <button type="button" disabled={!online || !where.trim()} onClick={() => go(true)} className={btn.plain}>
                {t("ui.followThem")}
              </button>
            </div>
          </form>
          <form className={row} onSubmit={submit(() => void act(readGather(item, Number(count) || 16), t("gatherCraft.collectWoodToast", { item })))}>
            <span className={label}>
              <Pickaxe className="h-3.5 w-3.5" aria-hidden="true" /> {t("ui.getSome")}
            </span>
            <ItemPicker version={version} kind="blocks" value={item} onChange={setItem} placeholder="oak_log, iron_ore, sand…" />
            <div className="flex gap-2">
              <input type="number" min={1} value={count} onChange={(e) => setCount(e.target.value)} aria-label={t("gatherCraft.countTitle")} className={`mono w-20 ${field}`} />
              <button type="submit" disabled={!online || !item.trim()} className={btn.primary}>
                {t("ui.collect")}
              </button>
            </div>
          </form>
          <form
            className={row}
            onSubmit={submit(() => {
              if (!say.trim()) return;
              sendChat(botId, say.trim());
              setSay("");
            })}
          >
            <label className={label} htmlFor="quick-say">
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" /> {t("ui.saySomething")}
            </label>
            <input id="quick-say" value={say} onChange={(e) => setSay(e.target.value)} maxLength={256} placeholder={t("ui.sayPlaceholder")} className={field} />
            <div>
              <button type="submit" disabled={!online || !say.trim()} className={btn.primary}>
                {t("ui.send")}
              </button>
            </div>
          </form>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-3">
          <span className="text-xs text-zinc-400">{t("ui.moreActions")}</span>
          {(Object.keys(GO) as Array<keyof typeof GO>).map((tab) => {
            const Icon = GO[tab];
            return (
              <button key={tab} type="button" className={btn.plain} onClick={() => openTab(tab)}>
                <Icon className="h-4 w-4 text-zinc-400" aria-hidden="true" /> {t(`ui.go.${tab}`)}
              </button>
            );
          })}
        </div>
      </Card>

      <Card>
        <NearbyPlayers botId={botId} inline />
      </Card>

      <Card
        title={t("ui.recent")}
        actions={
          <button type="button" onClick={() => openTab("inventory")} className={btn.small}>
            <Backpack className="h-3.5 w-3.5" aria-hidden="true" />
            <span className={used !== null && used >= 30 ? "text-amber-300" : ""}>{used === null ? "—" : `${used}/36`}</span>
          </button>
        }
      >
        <div className="max-h-72 overflow-y-auto">
          <EventFeed botId={botId} limit={60} />
        </div>
        {chat?.length ? (
          <button type="button" onClick={() => openTab("chat")} className="mt-3 flex w-full items-center gap-2 border-t border-zinc-800 pt-3 text-left text-sm text-zinc-300 hover:text-indigo-300">
            <MessageSquare className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">
              {chat[chat.length - 1]!.username ? `${chat[chat.length - 1]!.username}: ` : ""}
              {chat[chat.length - 1]!.text}
            </span>
          </button>
        ) : null}
      </Card>
    </div>
  );
}
