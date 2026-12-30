import { useCallback, useEffect, useState } from "react";
import { Boxes, Hammer } from "lucide-react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import type { BuildRuntime } from "../lib/types";
import { useAppStore } from "../stores/useAppStore";
import { BuildAnim } from "./BuildAnim";
import { ItemIcon } from "./ItemIcon";
import { RememberedChests } from "./RememberedChests";
import { btn, Card, Fold } from "./ui";

interface SchematicMeta {
  id: string;
  name: string;
  blockCount?: number;
  width?: number;
  height?: number;
  length?: number;
  format: string;
}

const PHASE_KEYS: Record<BuildRuntime["phase"], string> = {
  idle: "build.phases.idle",
  preparing: "build.phases.preparing",
  acquiring: "build.phases.acquiring",
  building: "build.phases.building",
  verifying: "build.phases.verifying",
  cleanup: "build.phases.cleanup",
  paused: "build.phases.paused",
  done: "build.phases.done",
  failed: "build.phases.failed",
  cancelled: "build.phases.cancelled"
};

const emptyBuild = (): BuildRuntime => ({
  phase: "idle",
  schematicId: null,
  schematicName: null,
  origin: null,
  placed: 0,
  total: 0,
  skipped: 0,
  failed: 0,
  repaired: 0,
  fixedWrong: 0,
  scaffoldsPlaced: 0,
  scaffoldsCleared: 0,
  scaffoldsLeft: 0,
  materials: [],
  label: "",
  startedAt: null,
  lastBlock: null,
  recentBlocks: [],
  transform: { rotateY: 0, mirrorX: false, mirrorZ: false },
  placeOrder: "printer",
  collectMissing: false,
  creative: false,
  stuck: null,
  resumePending: false,
  storage: { containers: 0, lastScanAt: null },
  activity: null,
  activityMaterial: null
});

/** Bot detay — Yapı sekmesi (şema + transform + animasyonlu ilerleme) */
export function BuildPanel({ botId }: { botId: string }) {
  const bot = useAppStore((s) => s.bots[botId]);
  const toast = useAppStore((s) => s.toast);
  const servers = useAppStore((s) => s.servers);
  const { t } = useI18n();
  const [schematics, setSchematics] = useState<SchematicMeta[]>([]);
  const [schematicId, setSchematicId] = useState("");
  const [originMode, setOriginMode] = useState<"here" | "coords" | "player">("here");
  const [x, setX] = useState(0);
  const [y, setY] = useState(64);
  const [z, setZ] = useState(0);
  const [player, setPlayer] = useState("");
  const [allowPartial, setAllowPartial] = useState(false);
  const [collectMissing, setCollectMissing] = useState(true);
  const [placeOrder, setPlaceOrder] = useState<"printer" | "nearby-first">("printer");
  const [resumeOnReconnect, setResumeOnReconnect] = useState(true);
  const [rotateY, setRotateY] = useState<0 | 90 | 180 | 270>(0);
  const [mirrorX, setMirrorX] = useState(false);
  const [mirrorZ, setMirrorZ] = useState(false);
  const [helpers, setHelpers] = useState<string[]>([]);
  const bots = useAppStore((s) => s.bots);
  const [preview, setPreview] = useState<{
    materials: Array<{ name: string; item?: string; need: number; have: number; stored?: number; missing: number }>;
    blockCount: number;
    size: { w: number; h: number; l: number };
    unknown?: Array<{ name: string; count: number }>;
  } | null>(null);

  /** other bots that can build along: connected to the same server */
  const mates = Object.values(bots).filter((b) => b.config.id !== botId && b.config.serverId === bot?.config.serverId && b.status === "online");
  const chosen = helpers.filter((h) => mates.some((m) => m.config.id === h));
  const build = bot?.build ?? emptyBuild();
  const online = bot?.status === "online";
  const busy =
    build.phase === "preparing" ||
    build.phase === "acquiring" ||
    build.phase === "building" ||
    build.phase === "verifying" ||
    build.phase === "cleanup";
  /** Stop/clear also useful after fail/cancel/stuck residual (free bot + clear UI) */
  const canStop =
    busy ||
    build.resumePending === true ||
    build.phase === "failed" ||
    build.phase === "cancelled" ||
    build.phase === "paused" ||
    Boolean(build.stuck);

  useEffect(() => {
    api
      .get<{ items: SchematicMeta[] }>("/api/schematics")
      .then((r) => {
        setSchematics(r.items ?? []);
        if (!schematicId && r.items?.[0]) setSchematicId(r.items[0].id);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId]);

  // origin "here" — sadece boştayken bot konumunu yansıt (inşaatta yürüyünce form kaymasın)
  useEffect(() => {
    if (originMode !== "here" || !bot?.runtime.position) return;
    if (busy) return;
    setX(Math.floor(bot.runtime.position.x));
    setY(Math.floor(bot.runtime.position.y));
    setZ(Math.floor(bot.runtime.position.z));
  }, [bot?.runtime.position?.x, bot?.runtime.position?.y, bot?.runtime.position?.z, originMode, busy]);

  const loadPreview = useCallback(async () => {
    if (!schematicId || !online) {
      setPreview(null);
      return;
    }
    try {
      const server = servers.find((s) => s.id === bot?.config.serverId);
      const version = server?.version && server.version !== "auto" ? server.version : "1.20.4";
      const q = new URLSearchParams({
        schematicId,
        version,
        rotateY: String(rotateY),
        mirrorX: mirrorX ? "1" : "0",
        mirrorZ: mirrorZ ? "1" : "0"
      });
      const r = await api.get<{
        materials: Array<{ name: string; item?: string; need: number; have: number; stored?: number; missing: number }>;
        blockCount: number;
        size: { w: number; h: number; l: number };
        unknown?: Array<{ name: string; count: number }>;
      }>(`/api/bots/${botId}/build/preview?${q}`);
      setPreview(r);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [schematicId, online, botId, bot?.config.serverId, servers, toast, rotateY, mirrorX, mirrorZ]);

  // the bot has other things in its bag after a build
  useEffect(() => {
    if (!busy) void loadPreview();
  }, [loadPreview, busy]);

  const start = async () => {
    if (!schematicId) {
      toast("error", t("build.selectSchematicError"));
      return;
    }
    try {
      await api.post(`/api/bots/${botId}/action`, {
        type: "build-schematic",
        schematicId,
        originMode,
        x,
        y,
        z,
        player: player.trim() || undefined,
        allowPartial,
        collectMissing,
        placeOrder,
        resumeOnReconnect,
        rotateY,
        mirrorX,
        mirrorZ,
        helpers: chosen
      });
      toast("info", collectMissing ? t("build.queuedCollectAndBuild") : t("build.queuedBuild"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const collectOnly = async () => {
    if (!schematicId) {
      toast("error", t("build.selectSchematicError"));
      return;
    }
    try {
      await api.post(`/api/bots/${botId}/action`, {
        type: "collect-build-materials",
        schematicId,
        rotateY,
        mirrorX,
        mirrorZ
      });
      toast("info", t("build.queuedCollect"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const stop = async (team = false) => {
    try {
      await api.post(`/api/bots/${botId}/action`, { type: "stop-build", team });
      toast("info", t("build.stopped"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const scanStorage = async () => {
    try {
      await api.post(`/api/bots/${botId}/action`, { type: "scan-storage", radius: 32 });
      toast("info", t("build.scanQueued"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  if (!bot) return null;

  // what a stopped build still lacks, but not once another schematic is chosen
  const materials = busy || (build.materials.length && build.schematicId === schematicId) ? build.materials : preview?.materials ?? [];
  const missingCount = materials.filter((m) => m.missing > 0).length;
  const selectedMeta = schematics.find((s) => s.id === schematicId);

  const phase = (
    <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
            busy
              ? "bg-amber-950/60 text-amber-300"
              : build.phase === "done"
                ? "bg-emerald-950/60 text-emerald-300"
                : build.phase === "failed"
                  ? "bg-red-950/60 text-red-300"
                  : "bg-zinc-800 text-zinc-400"
          }`}
        >
          {t(PHASE_KEYS[build.phase])}
        </span>
  );

  return (
    <div className="flex flex-col gap-4">
      {(busy || build.phase !== "idle" || Boolean(build.team?.members.length)) && (
        <Card title={build.schematicName || t("build.title")} actions={phase}>
          <div className="space-y-3">
            <BuildAnim build={build} />
            {/* Anlık iş + malzeme listesi — butonların altında, scroll ile taşmaz */}
            {build.activity && !build.activity.startsWith("Placed: ") && (
              <div className="rounded-lg border border-amber-900/40 bg-amber-950/25 px-3 py-2">
                <div className="text-xs font-semibold tracking-wide text-amber-500/90 uppercase">{t("build.now")}</div>
                <p className="mt-0.5 break-words text-sm text-amber-100">
                  {build.activity || build.label || t(PHASE_KEYS[build.phase])}
                </p>
                {build.activityMaterial && (
                  <p className="mono mt-0.5 text-xs text-amber-600/90">{t("build.materialLabel", { name: build.activityMaterial })}</p>
                )}
              </div>
            )}
            {build.team && build.team.members.length > 0 && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2 text-sm text-zinc-300">
                <div className="font-semibold">{t("build.teamProgress", { done: build.team.done, total: build.team.total })}</div>
                <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                  {build.team.members.map((m) => (
                    <li key={m.id} className="flex items-center gap-1.5">
                      <span className={`inline-block h-2 w-2 rounded-full ${m.working ? "bg-emerald-400" : "bg-zinc-600"}`} aria-hidden />
                      {t("build.teamMember", { name: m.name, n: m.placed })}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {/* status badges: creative / resume / stuck / repair stats */}
            {(build.creative || build.resumePending || build.stuck || (build.repaired ?? 0) > 0 || (build.fixedWrong ?? 0) > 0 || (build.scaffoldsLeft ?? 0) > 0) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {build.creative && (
                  <span className="rounded-full bg-fuchsia-950/60 px-2 py-0.5 text-xs text-fuchsia-300">
                    {t("build.creativeBadge")}
                  </span>
                )}
                {build.resumePending && (
                  <span className="rounded-full bg-sky-950/60 px-2 py-0.5 text-xs text-sky-300">
                    {t("build.resumeBadge")}
                  </span>
                )}
                {build.stuck && (
                  <span className="rounded-full bg-amber-950/60 px-2 py-0.5 text-xs text-amber-300" title={build.stuck}>
                    {t("build.stuckBadge")}
                  </span>
                )}
                {(build.repaired ?? 0) > 0 && (
                  <span className="rounded-full bg-sky-950/40 px-2 py-0.5 text-xs text-sky-200">
                    {t("build.repairedBadge", { n: build.repaired ?? 0 })}
                  </span>
                )}
                {(build.fixedWrong ?? 0) > 0 && (
                  <span className="rounded-full bg-indigo-950/50 px-2 py-0.5 text-xs text-indigo-300">
                    {t("build.fixedBadge", { n: build.fixedWrong ?? 0 })}
                  </span>
                )}
                {(build.scaffoldsLeft ?? 0) > 0 && (
                  <span className="rounded-full bg-orange-950/50 px-2 py-0.5 text-xs text-orange-300">
                    {t("build.scaffoldLeft", { n: build.scaffoldsLeft ?? 0 })}
                  </span>
                )}
              </div>
            )}
            {build.error && <p className="text-xs text-red-400">{build.error}</p>}
            {build.origin && (
              <p className="mono text-xs text-zinc-400">
                origin {build.origin.x}, {build.origin.y}, {build.origin.z}
                {build.schematicName ? ` · ${build.schematicName}` : ""}
                {build.transform
                  ? ` · R${build.transform.rotateY}${build.transform.mirrorX ? " mX" : ""}${build.transform.mirrorZ ? " mZ" : ""}`
                  : ""}
              </p>
            )}
         </div>
        </Card>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card title={t("build.whatWhere")} icon={Hammer} hint={schematics.length ? undefined : t("build.noSchematics")}>
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs text-zinc-400">
                {t("build.schematicLabel")}
                <select
                  value={schematicId}
                  onChange={(e) => setSchematicId(e.target.value)}
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-sm text-zinc-200 outline-none focus:border-indigo-500"
                >
                  <option value="">{t("build.selectPlaceholder")}</option>
                  {schematics.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.blockCount != null ? ` (${s.blockCount})` : ""} · {s.format}
                    </option>
                  ))}
                </select>
                {selectedMeta && (
                  <span className="mono text-xs text-zinc-400">
                    {selectedMeta.width}×{selectedMeta.height}×{selectedMeta.length} · {selectedMeta.format}
                  </span>
                )}
              </label>

              <label className="flex flex-col gap-1 text-xs text-zinc-400">
                {t("build.originLabel")}
                <select
                  value={originMode}
                  onChange={(e) => setOriginMode(e.target.value as typeof originMode)}
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-sm text-zinc-200 outline-none focus:border-indigo-500"
                >
                  <option value="here">{t("build.originHere")}</option>
                  <option value="coords">{t("build.originCoords")}</option>
                  <option value="player">{t("build.originPlayer")}</option>
                </select>
              </label>
            </div>
            {originMode === "coords" && (
              <div className="flex flex-wrap gap-2">
                {(["x", "y", "z"] as const).map((k) => (
                  <label key={k} className="flex items-center gap-1 text-xs text-zinc-400">
                    {k.toUpperCase()}
                    <input
                      type="number"
                      value={k === "x" ? x : k === "y" ? y : z}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        if (k === "x") setX(n);
                        else if (k === "y") setY(n);
                        else setZ(n);
                      }}
                      className="mono w-20 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-1 text-zinc-200"
                    />
                  </label>
                ))}
              </div>
            )}

            {originMode === "player" && (
              <label className="flex flex-col gap-1 text-xs text-zinc-400">
                {t("build.playerNameHint")}
                <input
                  value={player}
                  onChange={(e) => setPlayer(e.target.value)}
                  placeholder="Steve"
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-sm text-zinc-200 outline-none focus:border-indigo-500"
                />
              </label>
            )}
            {/* transform */}
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
              <span className="text-xs font-semibold tracking-wide text-zinc-400 uppercase">{t("build.transformLabel")}</span>
              <label className="flex items-center gap-1.5 text-xs text-zinc-400">
                Y°
                <select
                  value={rotateY}
                  onChange={(e) => setRotateY(Number(e.target.value) as 0 | 90 | 180 | 270)}
                  className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-1 text-zinc-200"
                >
                  <option value={0}>0°</option>
                  <option value={90}>90°</option>
                  <option value={180}>180°</option>
                  <option value={270}>270°</option>
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-sm text-zinc-300">
                <input type="checkbox" checked={mirrorX} onChange={(e) => setMirrorX(e.target.checked)} />
                {t("build.mirrorX")}
              </label>
              <label className="flex items-center gap-1.5 text-sm text-zinc-300">
                <input type="checkbox" checked={mirrorZ} onChange={(e) => setMirrorZ(e.target.checked)} />
                {t("build.mirrorZ")}
              </label>
              {preview && (
                <span className="mono ml-auto text-xs text-zinc-400">
                  {t("build.previewLabel", { w: preview.size.w, h: preview.size.h, l: preview.size.l, count: preview.blockCount })}
                </span>
              )}
            </div>
            {(preview?.unknown?.length ?? 0) > 0 && (
              <p className="text-xs text-amber-500">
                {t("build.unknownBlocks", {
                  list: preview!.unknown!.slice(0, 8).map((u) => `${u.name} ×${u.count}`).join(", ") + (preview!.unknown!.length > 8 ? " …" : "")
                })}
              </p>
            )}
            <label className="flex items-center gap-2 text-sm text-zinc-300">
              <input type="checkbox" checked={collectMissing} onChange={(e) => setCollectMissing(e.target.checked)} />
              {t("build.collectFirstOption")}
            </label>
            {mates.length > 0 && !busy && (
              <fieldset className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
                <legend className="px-1 text-xs font-semibold text-zinc-300">{t("build.helpers")}</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {mates.map((m) => (
                    <label key={m.config.id} className="flex cursor-pointer items-center gap-2 text-sm text-zinc-300">
                      <input
                        type="checkbox"
                        checked={chosen.includes(m.config.id)}
                        onChange={(e) => setHelpers(e.target.checked ? [...chosen, m.config.id] : chosen.filter((h) => h !== m.config.id))}
                      />
                      {m.config.username}
                    </label>
                  ))}
                </div>
                <p className="mt-1.5 text-xs text-zinc-400">{t("build.helpersHint")}</p>
              </fieldset>
            )}
           <Fold title={t("build.moreOptions")}>
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-sm text-zinc-300">
                  <input type="checkbox" checked={allowPartial} onChange={(e) => setAllowPartial(e.target.checked)} />
                  {t("build.partialOption")}
                </label>
                <label className="flex items-center gap-2 text-sm text-zinc-300">
                  <input
                    type="checkbox"
                    checked={resumeOnReconnect}
                    onChange={(e) => setResumeOnReconnect(e.target.checked)}
                  />
                  {t("build.resumeOption")}
                </label>
                <label className="flex flex-col gap-1 text-xs text-zinc-400">
                  {t("build.placeOrderLabel")}
                  <select
                    value={placeOrder}
                    onChange={(e) => setPlaceOrder(e.target.value as "printer" | "nearby-first")}
                    className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-sm text-zinc-200 outline-none focus:border-indigo-500"
                  >
                    <option value="printer">{t("build.placeOrderPrinter")}</option>
                    <option value="nearby-first">{t("build.placeOrderNearby")}</option>
                  </select>
                </label>
               <p className="text-xs text-zinc-400">{t("build.scaffoldLabel", { list: bot.config.movement.scaffoldBlocks.join(", ") || "—" })}</p>
              </div>
            </Fold>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!online || busy || !schematicId}
                onClick={() => void start()}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                {t("build.start")}
              </button>
              {build.phase === "paused" && !build.resumePending && (
                <button
                  type="button"
                  disabled={!online}
                  onClick={() => void api.post(`/api/bots/${botId}/tasks/resume`).catch(() => {})}
                  className="rounded-lg bg-emerald-900/50 px-4 py-1.5 text-sm font-medium text-emerald-200 hover:bg-emerald-900/70 disabled:opacity-40"
                >
                  {t("tasks.resumeButton")}
                </button>
              )}
              <button
                type="button"
                disabled={!online || busy || !schematicId || missingCount === 0}
                onClick={() => void collectOnly()}
                className="rounded-lg bg-emerald-900/50 px-3 py-1.5 text-sm font-medium text-emerald-200 hover:bg-emerald-900/70 disabled:opacity-40"
              >
                {t("build.collectMissingButton")}
              </button>
              <button
                type="button"
                disabled={!canStop}
                onClick={() => void stop()}
                className="rounded-lg bg-red-900/50 px-4 py-1.5 text-sm font-medium text-red-200 hover:bg-red-900/70 disabled:opacity-40"
              >
                {t("build.stop")}
              </button>
              {busy && (build.team?.members.length ?? 0) > 1 && (
                <button
                  type="button"
                  onClick={() => void stop(true)}
                  className="rounded-lg bg-red-900/50 px-4 py-1.5 text-sm font-medium text-red-200 hover:bg-red-900/70"
                >
                  {t("build.stopAll")}
                </button>
              )}
            </div>
         </div>
        </Card>

        <Card
          title={t("build.materials")}
          icon={Boxes}
          actions={
            <>
              {missingCount > 0 && (
                <span className="rounded-full bg-red-950/50 px-2 py-0.5 text-xs font-normal normal-case text-red-300">
                  {t("build.missing", { n: missingCount })}
                </span>
              )}
             <button type="button" onClick={() => void loadPreview()} className={btn.small}>
                {t("build.refreshButton")}
              </button>
            </>
          }
        >
          <div className="min-w-0 space-y-3">
            <div className="max-h-52 min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border border-zinc-800">
              {materials.length === 0 ? (
                <p className="p-2 text-xs text-zinc-400 italic">{t("build.previewRequiredHint")}</p>
              ) : (
                <table className="w-full table-fixed text-left text-xs">
                  <thead className="sticky top-0 z-10 bg-zinc-900 text-zinc-400">
                    <tr>
                      <th className="w-[40%] px-2 py-1">{t("build.blockColumn")}</th>
                      <th className="w-[15%] px-2 py-1 text-right">{t("build.neededColumn")}</th>
                      <th className="w-[15%] px-2 py-1 text-right">{t("build.haveColumn")}</th>
                      <th className="w-[15%] px-2 py-1 text-right">{t("build.storedColumn")}</th>
                      <th className="w-[15%] px-2 py-1 text-right">{t("build.missingColumn")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {materials.map((m) => {
                      const active = build.activityMaterial === m.name;
                      const stored = m.stored ?? 0;
                      return (
                        <tr
                          key={m.name}
                          className={`border-t border-zinc-800/80 ${
                            active
                              ? "bg-amber-950/40 ring-1 ring-inset ring-amber-700/50"
                              : m.missing > 0
                                ? "bg-red-950/20"
                                : m.have + stored >= m.need
                                  ? "bg-emerald-950/15"
                                  : ""
                          }`}
                        >
                          <td className="mono truncate px-2 py-0.5 text-zinc-300" title={m.item ?? m.name}>
                            <span className="flex items-center gap-1.5">
                              {active ? "▸" : <ItemIcon name={m.item ?? m.name} size={16} />}
                              <span className="truncate">{m.item ?? m.name}</span>
                            </span>
                          </td>
                          <td className="mono px-2 py-0.5 text-right text-zinc-400 tabular-nums">{m.need}</td>
                          <td className="mono px-2 py-0.5 text-right text-zinc-200 tabular-nums">{m.have}</td>
                          <td
                            className={`mono px-2 py-0.5 text-right tabular-nums ${
                              stored > 0 ? "text-sky-300" : "text-zinc-400"
                            }`}
                            title={stored > 0 ? t("build.storedHint") : undefined}
                          >
                            {stored}
                          </td>
                          <td
                            className={`mono px-2 py-0.5 text-right tabular-nums ${
                              m.missing > 0 ? "text-red-400" : "text-emerald-500"
                            }`}
                          >
                            {m.missing}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
           <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!online || busy}
                onClick={() => void scanStorage()}
                title={t("build.scanStorageHint")}
                className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
              >
                {t("build.scanStorage")}
              </button>
             <span className="text-xs text-zinc-400">{t("build.storageInfo", { n: build.storage?.containers ?? 0 })}</span>
            </div>
            <RememberedChests botId={botId} />
          </div>
        </Card>
      </div>
    </div>
  );
}
