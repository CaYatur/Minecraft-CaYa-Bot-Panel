import { Hammer, Package, PawPrint, Pickaxe, Shovel, Wheat } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { useAppStore } from "../stores/useAppStore";
import { AreaPanel } from "./AreaPanel";
import { ItemPicker } from "./ItemPicker";
import { RememberedChests } from "./RememberedChests";
import { Sections } from "./ui";
import { VillagePanel } from "./VillagePanel";

export function GatherCraftPanel({ botId }: { botId: string }) {
  const { t } = useI18n();
  const bot = useAppStore((s) => s.bots[botId]);
  const servers = useAppStore((s) => s.servers);
  const toast = useAppStore((s) => s.toast);
  const [gatherN, setGatherN] = useState("16");
  const [gatherItem, setGatherItem] = useState("oak_log");
  const [ore, setOre] = useState("iron_ore");
  const [oreN, setOreN] = useState("8");
  const [mode, setMode] = useState<"legit" | "utility">("legit");
  const [craftItem, setCraftItem] = useState("stick");
  const [craftN, setCraftN] = useState("1");
  const [plan, setPlan] = useState<Array<{ kind: string; item: string; count: number; note?: string }>>([]);
  // Faz 19 tarım (issue #5)
  const [farmCrop, setFarmCrop] = useState("wheat_seeds");
  const [farmR, setFarmR] = useState("6");
  const [farmChest, setFarmChest] = useState("");
  const [farmNearest, setFarmNearest] = useState(true);
  const [farmAt, setFarmAt] = useState<"bot" | "player" | "xyz">("bot");
  const [farmPlayer, setFarmPlayer] = useState("");
  const [farmX, setFarmX] = useState("");
  const [farmY, setFarmY] = useState("");
  const [farmZ, setFarmZ] = useState("");
  const [fishCount, setFishCount] = useState("0");
  const [fishDeposit, setFishDeposit] = useState(true);

  if (!bot) return null;
  const online = bot.status === "online";
  const farmTypes = new Set(["till", "plant", "harvest", "farm-cycle"]);
  const farmBusy = Boolean(
    (bot.tasks.current && farmTypes.has(bot.tasks.current.type)) ||
      bot.tasks.queue.some((t) => farmTypes.has(t.type))
  );

  const farmChestCoords = (): Record<string, number> => {
    const parts = farmChest.trim().split(/[\s,;]+/).map(Number).filter((n) => Number.isFinite(n));
    return parts.length === 3 ? { depositX: parts[0]!, depositY: parts[1]!, depositZ: parts[2]! } : {};
  };

  const farmArea = (): Record<string, unknown> => {
    const radius = Math.max(1, Math.min(32, Number(farmR) || 6));
    const out: Record<string, unknown> = { radius };
    if (farmAt === "player" && farmPlayer.trim()) out.player = farmPlayer.trim();
    if (farmAt === "xyz") {
      const x = Number(farmX);
      const y = Number(farmY);
      const z = Number(farmZ);
      if (Number.isFinite(x) && Number.isFinite(z)) {
        out.x = x;
        out.z = z;
        if (Number.isFinite(y)) out.y = y;
      }
    }
    return out;
  };

  const fillFarmHere = () => {
    const p = bot.runtime.position;
    if (!p) return;
    setFarmAt("xyz");
    setFarmX(String(Math.floor(p.x)));
    setFarmY(String(Math.floor(p.y)));
    setFarmZ(String(Math.floor(p.z)));
  };
  const version = servers.find((s) => s.id === bot.config.serverId)?.version ?? "auto";

  const act = async (action: Record<string, unknown>, msg?: string) => {
    try {
      await api.post(`/api/bots/${botId}/action`, action);
      if (msg) toast("info", msg);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const loadPlan = async () => {
    try {
      const r = await api.get<{ plan: typeof plan }>(
        `/api/bots/${botId}/craft-plan?item=${encodeURIComponent(craftItem)}&count=${craftN}`
      );
      setPlan(r.plan ?? []);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const inputCls =
    "rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500";
  const btnSecondary =
    "rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-700 disabled:opacity-40";
  const btnPrimary =
    "rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-40";
  const btnAccent =
    "rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-emerald-300 hover:bg-zinc-700 disabled:opacity-40";

  return (
    <div className="flex flex-col gap-4">
      {!online && (
        <div className="rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
          {t("gatherCraft.offline")}
        </div>
      )}

      <Sections
        id="work"
        items={[
          {
            id: "gather",
            label: t("gatherCraft.gather"),
            icon: Pickaxe,
            content: (
              <div className="grid items-start gap-4 lg:grid-cols-2">
                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 text-sm font-semibold text-zinc-100">
                    {t("gatherCraft.blocksTitle")}
                  </div>
                  <div className="mb-2">
                    <span className="mb-1 block text-xs text-zinc-400">{t("gatherCraft.woodCatalog")}</span>
                    <ItemPicker version={version} kind="blocks" value={gatherItem} onChange={setGatherItem} placeholder="oak_log, dirt, sand…" />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={gatherN}
                      onChange={(e) => setGatherN(e.target.value)}
                      title={t("gatherCraft.countTitle")}
                      className={`mono w-16 ${inputCls}`}
                    />
                    <button
                      disabled={!online}
                      onClick={() => {
                        const name = gatherItem.replace(/^minecraft:/, "");
                        const count = Number(gatherN) || 16;
                        const wood = name === "log" || name.endsWith("_log") || name.endsWith("_stem");
                        void act(
                          wood
                            ? { type: "collect-wood", count, logType: name === "log" ? undefined : name, countMode: "add" }
                            : { type: "collect-block", item: name, count, countMode: "add" },
                          t("gatherCraft.collectWoodToast", { item: name })
                        );
                      }}
                      className={btnAccent}
                    >
                      {t("gatherCraft.collectWood")}
                    </button>
                    <button
                      disabled={!online}
                      onClick={() => act({ type: "collect-drops", radius: 16 }, t("gatherCraft.collectDropsToast"))}
                      className={btnSecondary}
                    >
                      {t("gatherCraft.collectDrops")}
                    </button>
                  </div>

                  <p className="mt-2 text-xs text-zinc-400">{t("gatherCraft.gatherHint")}</p>
                </div>

                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 text-sm font-semibold text-zinc-100">{t("gatherCraft.oresTitle")}</div>
                  <div className="mb-1 text-xs text-zinc-400">{t("gatherCraft.oreCatalog")}</div>
                  <ItemPicker version={version} kind="ores" value={ore} onChange={setOre} placeholder="iron_ore…" />
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input value={oreN} onChange={(e) => setOreN(e.target.value)} className={`mono w-14 ${inputCls}`} />
                    <select
                      value={mode}
                      onChange={(e) => setMode(e.target.value as "legit" | "utility")}
                      className={`${inputCls} text-zinc-300`}
                    >
                      <option value="legit">legit</option>
                      <option value="utility">utility</option>
                    </select>
                    <button
                      disabled={!online}
                      onClick={() =>
                        act(
                          {
                            type: "mine",
                            ore: ore.replace(/_ore$/, "").replace(/^deepslate_/, ""),
                            count: Number(oreN) || 8,
                            mode,
                            countMode: "add"
                          },
                          t("gatherCraft.mineToast", { ore })
                        )
                      }
                      className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-amber-300 hover:bg-zinc-700 disabled:opacity-40"
                    >
                      {t("gatherCraft.mine")}
                    </button>
                  </div>
                  {mode === "utility" && (
                    <p className="mt-2 text-xs text-amber-300/90">{t("gatherCraft.utilityWarn")}</p>
                  )}
                </div>
              </div>
            )
          },
          {
            id: "craft",
            label: t("gatherCraft.craft"),
            icon: Hammer,
            content: (
              <>
                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 text-sm font-semibold text-zinc-100">
                    {t("gatherCraft.craft")}
                  </div>
                  <div className="mb-2">
                    <span className="mb-1 block text-xs text-zinc-400">{t("gatherCraft.craftItem")}</span>
                    <ItemPicker version={version} kind="items" value={craftItem} onChange={setCraftItem} placeholder="stick…" />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input value={craftN} onChange={(e) => setCraftN(e.target.value)} className={`mono w-14 ${inputCls}`} />
                    <button onClick={() => void loadPlan()} className={btnSecondary}>
                      {t("gatherCraft.planPreview")}
                    </button>
                    <button
                      disabled={!online}
                      onClick={() =>
                        act(
                          { type: "craft", item: craftItem, count: Number(craftN) || 1 },
                          t("gatherCraft.craftToast", { item: craftItem })
                        )
                      }
                      className={btnPrimary}
                    >
                      {t("gatherCraft.craftConfirm")}
                    </button>
                  </div>
                  <div className="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-lg border border-zinc-800/80 bg-zinc-900/40 px-2 py-2">
                    {plan.length === 0 && (
                      <div className="py-2 text-center text-xs text-zinc-400 italic">{t("gatherCraft.planEmpty")}</div>
                    )}
                    {plan.map((p, i) => (
                      <div key={i} className="mono text-xs text-zinc-400">
                        <span className="text-zinc-400">#{i + 1}</span> {p.kind} · {p.item}×{p.count}
                        {p.note ? <span className="text-zinc-400"> ({p.note})</span> : ""}
                      </div>
                    ))}
                  </div>
                  <p className="mono mt-2 text-xs text-zinc-400">{t("gatherCraft.cmdCraft")}</p>
                </div>
              </>
            )
          },
          {
            id: "dig",
            label: t("area.title"),
            icon: Shovel,
            content: (
              <>
                <AreaPanel botId={botId} />
              </>
            )
          },
          {
            id: "storage",
            label: t("gatherCraft.storage"),
            icon: Package,
            content: (
              <>
                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 text-sm font-semibold text-zinc-100">
                    {t("gatherCraft.storage")}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      disabled={!online}
                      onClick={() => act({ type: "deposit" }, t("gatherCraft.depositToast"))}
                      className={btnSecondary}
                    >
                      {t("gatherCraft.deposit")}
                    </button>
                    <button
                      disabled={!online}
                      onClick={() => {
                        const item = prompt(t("gatherCraft.withdrawPrompt"));
                        if (item) void act({ type: "withdraw", item, count: 16 });
                      }}
                      className={btnSecondary}
                    >
                      {t("gatherCraft.withdraw")}
                    </button>
                    <button
                      disabled={!online}
                      onClick={() => {
                        const item = prompt(t("gatherCraft.fetchItemPrompt"));
                        const player = prompt(t("gatherCraft.fetchPlayerPrompt")) || "";
                        if (item) void act({ type: "fetch", item, count: 8, player });
                      }}
                      className={btnSecondary}
                    >
                      {t("gatherCraft.fetch")}
                    </button>
                  </div>
                  <p className="mt-2 text-xs text-zinc-400">{t("gatherCraft.keepItemsHint")}</p>
                  <RememberedChests botId={botId} />
                </div>
              </>
            )
          },
          {
            id: "farm",
            label: t("gatherCraft.farm"),
            icon: Wheat,
            content: (
              <>
                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 text-sm font-semibold text-zinc-100">
                    {t("gatherCraft.farm")}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-xs text-zinc-400">
                      {t("gatherCraft.farmCrop")}
                      <select value={farmCrop} onChange={(e) => setFarmCrop(e.target.value)} className={`ml-1 ${inputCls} text-zinc-300`}>
                        <option value="wheat_seeds">wheat</option>
                        <option value="carrot">carrot</option>
                        <option value="potato">potato</option>
                        <option value="beetroot_seeds">beetroot</option>
                        <option value="melon_seeds">melon</option>
                        <option value="pumpkin_seeds">pumpkin</option>
                      </select>
                    </label>
                    <label className="text-xs text-zinc-400">
                      {t("gatherCraft.farmRadius")}
                      <input
                        value={farmR}
                        onChange={(e) => setFarmR(e.target.value)}
                        min={1}
                        max={32}
                        className={`mono ml-1 w-12 ${inputCls}`}
                        title="1–32"
                      />
                    </label>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-zinc-400">{t("gatherCraft.farmWhere")}</span>
                    {(
                      [
                        ["bot", t("gatherCraft.farmWhereBot")],
                        ["player", t("gatherCraft.farmWherePlayer")],
                        ["xyz", t("gatherCraft.farmWhereXyz")]
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setFarmAt(id)}
                        className={`rounded px-2 py-0.5 text-xs ${
                          farmAt === id ? "bg-indigo-600 text-white" : "bg-zinc-800 text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                    {farmAt === "player" && (
                      <input
                        value={farmPlayer}
                        onChange={(e) => setFarmPlayer(e.target.value)}
                        placeholder={t("gatherCraft.farmPlayerPlaceholder")}
                        className={`w-36 ${inputCls}`}
                      />
                    )}
                    {farmAt === "xyz" && (
                      <>
                        <input value={farmX} onChange={(e) => setFarmX(e.target.value)} placeholder="x" className={`mono w-16 ${inputCls}`} />
                        <input value={farmY} onChange={(e) => setFarmY(e.target.value)} placeholder="y" className={`mono w-16 ${inputCls}`} />
                        <input value={farmZ} onChange={(e) => setFarmZ(e.target.value)} placeholder="z" className={`mono w-16 ${inputCls}`} />
                        <button type="button" disabled={!online} onClick={fillFarmHere} className={btnSecondary}>
                          {t("gatherCraft.farmUseBotPos")}
                        </button>
                      </>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      disabled={!online}
                      onClick={() => act({ type: "till", ...farmArea() }, t("gatherCraft.tillToast"))}
                      className={btnAccent}
                    >
                      {t("gatherCraft.till")}
                    </button>
                    <button
                      disabled={!online}
                      onClick={() => act({ type: "plant", crop: farmCrop, ...farmArea() }, t("gatherCraft.plantToast"))}
                      className={btnAccent}
                    >
                      {t("gatherCraft.plant")}
                    </button>
                    <button
                      disabled={!online}
                      onClick={() =>
                        act(
                          { type: "harvest", ...farmArea(), depositNearest: farmNearest, ...farmChestCoords() },
                          t("gatherCraft.harvestToast")
                        )
                      }
                      className={btnAccent}
                    >
                      {t("gatherCraft.harvest")}
                    </button>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <label className="text-xs text-zinc-400">
                      {t("gatherCraft.farmChest")}
                      <input
                        value={farmChest}
                        onChange={(e) => setFarmChest(e.target.value)}
                        placeholder="120 64 -35"
                        className={`mono ml-1 w-32 ${inputCls}`}
                      />
                    </label>
                    <label className="flex items-center gap-1 text-xs text-zinc-400">
                      <input type="checkbox" checked={farmNearest} onChange={(e) => setFarmNearest(e.target.checked)} />
                      {t("gatherCraft.farmDepositNearest")}
                    </label>
                    <button
                      disabled={!online}
                      onClick={() => {
                        void act(
                          {
                            type: "farm-cycle",
                            crop: farmCrop,
                            depositNearest: farmNearest,
                            ...farmArea(),
                            ...farmChestCoords()
                          },
                          t("gatherCraft.farmLoopToast")
                        );
                      }}
                      className={btnPrimary}
                    >
                      {t("gatherCraft.farmLoop")}
                    </button>
                    <button
                      disabled={!online || !farmBusy}
                      onClick={() => act({ type: "reset-work" }, t("gatherCraft.farmStopToast"))}
                      className={farmBusy ? "rounded-lg bg-red-900/70 px-3 py-1.5 text-sm font-medium text-red-100 hover:bg-red-800" : btnSecondary}
                    >
                      {t("gatherCraft.farmStop")}
                    </button>
                  </div>
                  {farmBusy && bot.tasks.current && (
                    <p className="mt-2 text-xs text-amber-300">
                      {bot.tasks.current.label}
                      {bot.tasks.current.progress?.label ? ` · ${bot.tasks.current.progress.label}` : ""}
                    </p>
                  )}
                  <p className="mt-2 text-xs text-zinc-400">{t("gatherCraft.farmHint")}</p>
                </div>


                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <h3 className="mb-2 text-sm font-semibold text-zinc-200">{t("gatherCraft.fishing")}</h3>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-sm text-zinc-300">
                      {t("gatherCraft.fishCount")}
                      <input type="number" min={0} value={fishCount} onChange={(e) => setFishCount(e.target.value)} className={`mono w-20 ${inputCls}`} />
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-300">
                      <input type="checkbox" checked={fishDeposit} onChange={(e) => setFishDeposit(e.target.checked)} />
                      {t("gatherCraft.fishDeposit")}
                    </label>
                    <button
                      type="button"
                      disabled={!online}
                      onClick={() => act({ type: "fishing", count: Number(fishCount) || 0, deposit: fishDeposit }, t("gatherCraft.fishToast"))}
                      className={btnPrimary}
                    >
                      {t("gatherCraft.fishStart")}
                    </button>
                  </div>
                  <p className="mt-2 text-xs text-zinc-400">{t("gatherCraft.fishHint")}</p>
                </div>
              </>
            )
          },
          {
            id: "village",
            label: t("village.section"),
            icon: PawPrint,
            content: (
              <>
                <VillagePanel botId={botId} />
              </>
            )
          }
        ]}
      />
    </div>
  );
}
