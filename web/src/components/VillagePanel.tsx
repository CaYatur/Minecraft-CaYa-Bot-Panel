import { useEffect, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { useAppStore } from "../stores/useAppStore";
import { ItemIcon } from "./ItemIcon";

export const ANIMALS = ["cow", "sheep", "pig", "chicken", "goat", "rabbit", "mooshroom", "turtle", "camel", "armadillo", "hoglin", "strider"];

interface Villager {
  id: number;
  profession: string;
  x: number;
  y: number;
  z: number;
  offers: Array<{ index: number; give: Array<{ name: string; count: number }>; get: { name: string; count: number; detail?: string }; left: number }>;
}

const nice = (name: string) => name.replace(/_/g, " ");

function Stack({ name, count, detail }: { name: string; count: number; detail?: string }) {
  return (
    <span className="inline-flex items-center gap-1" title={nice(name)}>
      <ItemIcon name={name} size={20} />
      <span className="text-xs text-zinc-200">
        {count} {nice(name)}
        {detail && <span className="text-indigo-300"> ({detail.replace(/_/g, " ")})</span>}
      </span>
    </span>
  );
}

/** Breeding animals, trading with villagers and enchanting. */
export function VillagePanel({ botId }: { botId: string }) {
  const { t } = useI18n();
  const bot = useAppStore((s) => s.bots[botId]);
  const toast = useAppStore((s) => s.toast);
  const [animal, setAnimal] = useState("");
  const [pairs, setPairs] = useState("0");
  const [limit, setLimit] = useState("24");
  const [times, setTimes] = useState("1");
  const [villagers, setVillagers] = useState<Villager[]>([]);
  const [item, setItem] = useState("");
  const [minLevel, setMinLevel] = useState("0");
  const online = bot?.status === "online";
  const busyWith = bot?.tasks.current?.type;

  // read again when a visit ends: new offers, fewer left
  useEffect(() => {
    if (!online) return setVillagers([]);
    let gone = false;
    api
      .get<{ villagers: Villager[] }>(`/api/bots/${botId}/trades`)
      .then((r) => !gone && setVillagers(r.villagers))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [botId, online, busyWith]);

  if (!bot) return null;
  const act = async (action: Record<string, unknown>, msg: string) => {
    try {
      await api.post(`/api/bots/${botId}/action`, action);
      toast("info", msg);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const enchantable = [
    ...new Set((bot.inventory?.slots ?? []).flatMap((s) => (s && !s.enchants?.length && (s.durability || s.name === "book") ? [s.name] : [])))
  ].sort();
  const chosen = enchantable.includes(item) ? item : (enchantable[0] ?? "");

  const card = "min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4";
  const title = "mb-2 text-sm font-semibold text-zinc-200";
  const label = "flex items-center gap-2 text-sm text-zinc-300";
  const field = "rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500";
  const primary = "rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-40";
  const hint = "mt-2 text-xs text-zinc-400";

  return (
    <>
      <div className={card}>
        <h3 className={title}>{t("village.breed")}</h3>
        <div className="flex flex-wrap items-center gap-3">
          <select value={animal} onChange={(e) => setAnimal(e.target.value)} aria-label={t("village.animal")} className={field}>
            <option value="">{t("village.anyAnimal")}</option>
            {ANIMALS.map((a) => (
              <option key={a} value={a}>
                {t(`village.animals.${a}`)}
              </option>
            ))}
          </select>
          <label className={label}>
            {t("village.pairs")}
            <input type="number" min={0} value={pairs} onChange={(e) => setPairs(e.target.value)} className={`mono w-20 ${field}`} />
          </label>
          <label className={label}>
            {t("village.limit")}
            <input type="number" min={2} value={limit} onChange={(e) => setLimit(e.target.value)} className={`mono w-20 ${field}`} />
          </label>
          <button
            type="button"
            disabled={!online}
            onClick={() => act({ type: "breed", animal, count: Number(pairs) || 0, limit: Number(limit) || 24 }, t("village.breedToast"))}
            className={primary}
          >
            {t("village.breedStart")}
          </button>
        </div>
        <p className={hint}>{t("village.breedHint")}</p>
      </div>

      <div className={card}>
        <h3 className={title}>{t("village.trade")}</h3>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" disabled={!online} onClick={() => act({ type: "look-trades" }, t("village.lookToast"))} className={primary}>
            {t("village.look")}
          </button>
          {villagers.length > 0 && (
            <label className={label}>
              {t("village.times")}
              <input type="number" min={0} value={times} onChange={(e) => setTimes(e.target.value)} className={`mono w-20 ${field}`} />
            </label>
          )}
        </div>
        {villagers.map((v) => (
          <div key={v.id} className="mt-3">
            <div className="text-xs font-medium text-zinc-300">
              {t(`village.jobs.${v.profession}`)} <span className="mono text-zinc-400">{`${v.x} ${v.y} ${v.z}`}</span>
            </div>
            <ul className="mt-1 divide-y divide-zinc-800">
              {v.offers.map((o) => (
                <li key={o.index} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                  {o.give.map((g, i) => (
                    <Stack key={i} {...g} />
                  ))}
                  <span className="text-zinc-400" aria-hidden>
                    →
                  </span>
                  <Stack {...o.get} />
                  <span className="ml-auto text-xs text-zinc-400">{o.left ? t("village.left", { n: o.left }) : t("village.soldOut")}</span>
                  <button
                    type="button"
                    disabled={!online || !o.left}
                    onClick={() =>
                      act({ type: "trade", villager: v.id, offer: o.index, count: times.trim() === "" ? 1 : Number(times) || 0 }, t("village.tradeToast"))
                    }
                    className="rounded-lg bg-zinc-800 px-3 py-1 text-sm text-emerald-300 hover:bg-zinc-700 disabled:opacity-40"
                  >
                    {t("village.tradeStart")}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <p className={hint}>{t("village.tradeHint")}</p>
      </div>

      <div className={card}>
        <h3 className={title}>{t("village.enchant")}</h3>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={chosen}
            onChange={(e) => setItem(e.target.value)}
            disabled={!enchantable.length}
            aria-label={t("village.enchantItem")}
            className={field}
          >
            {!enchantable.length && <option value="">{t("village.nothingToEnchant")}</option>}
            {enchantable.map((n) => (
              <option key={n} value={n}>
                {nice(n)}
              </option>
            ))}
          </select>
          <label className={label}>
            {t("village.minLevel")}
            <input type="number" min={0} max={30} value={minLevel} onChange={(e) => setMinLevel(e.target.value)} className={`mono w-20 ${field}`} />
          </label>
          <button
            type="button"
            disabled={!online || !chosen}
            onClick={() => act({ type: "enchant", item: chosen, minLevel: Number(minLevel) || 0 }, t("village.enchantToast"))}
            className={primary}
          >
            {t("village.enchantStart")}
          </button>
        </div>
        <p className={hint}>{t("village.enchantHint")}</p>
      </div>
    </>
  );
}
