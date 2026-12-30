import { Drumstick, Footprints, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { EV } from "../lib/events";
import { socket } from "../lib/socket";
import type { StateSnapshot } from "../lib/types";
import { useAppStore } from "../stores/useAppStore";
import { Advanced } from "./Advanced";
import { Sections } from "./ui";

interface FallGuardLive {
  active: boolean;
  falling: boolean;
  method: string | null;
  fallDistance: number;
  remainingBlocks: number;
  predictedDamage: number;
  lethal: boolean;
  lastAction: string;
  inventoryOptions: string[];
}

const defaultFg = {
  enabled: true,
  minDamageHp: 4,
  lethalHealthMargin: 2,
  mlgTriggerBlocks: 5.5,
  onlyWhenDangerous: true,
  autoReclaim: true,
  reclaimWater: true,
  reclaimBlocks: true
};

const defaultWg = {
  enabled: true,
  surfaceOxygenBelow: 14,
  seekLand: true,
  landSearchRadius: 16
};

const defaultHg = {
  enabled: true,
  escapeRadius: 12,
  seekWater: true,
  useWaterBucket: true
};

const defaultScoop = {
  enabled: false,
  scoopWater: true,
  scoopLava: false,
  radius: 3,
  cooldownMs: 2500
};

/** Faz 7 — Hayatta kalma + düşüş kurtarma (MLG). */
export function SurvivalPanel({ botId }: { botId: string }) {
  const bot = useAppStore((s) => s.bots[botId]);
  const toast = useAppStore((s) => s.toast);
  const applySnapshot = useAppStore((s) => s.applySnapshot);
  const { t } = useI18n();
  const [radius, setRadius] = useState("32");
  const [fgLive, setFgLive] = useState<FallGuardLive | null>(null);

  useEffect(() => {
    const onFg = (p: { botId: string; fallGuard: FallGuardLive }) => {
      if (p.botId === botId) setFgLive(p.fallGuard);
    };
    socket.on(EV.BOT_FALL_GUARD, onFg);
    return () => {
      socket.off(EV.BOT_FALL_GUARD, onFg);
    };
  }, [botId]);

  if (!bot) return null;
  const s = bot.config.survival;
  const fg = { ...defaultFg, ...(s.fallGuard ?? {}) };
  const wg = { ...defaultWg, ...(s.waterGuard ?? {}) };
  const hg = { ...defaultHg, ...(s.hazardGuard ?? {}) };
  const scoop = { ...defaultScoop, ...(s.bucketScoop ?? {}) };
  const mov = bot.config.movement;
  const online = bot.status === "online";

  const refresh = async () => applySnapshot(await api.get<StateSnapshot>("/api/state"));
  const patch = async (survival: Record<string, unknown>) => {
    try {
      await api.patch(`/api/bots/${botId}`, { survival });
      await refresh();
      toast("success", t("survival.settingsSaved"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };
  const patchMove = async (movement: Record<string, unknown>) => {
    try {
      await api.patch(`/api/bots/${botId}`, { movement });
      await refresh();
      toast("success", t("survival.movementSettingsSaved"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };
  const act = async (action: Record<string, unknown>, msg?: string) => {
    try {
      await api.post(`/api/bots/${botId}/action`, action);
      if (msg) toast("info", msg);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const foods =
    bot.inventory?.slots.filter(
      (x) =>
        x &&
        (x.name.includes("cooked") ||
          x.name.includes("bread") ||
          x.name.includes("apple") ||
          x.name.includes("beef") ||
          x.name.includes("pork") ||
          x.name.includes("chicken") ||
          x.name.includes("carrot") ||
          x.name.includes("potato") ||
          x.name.includes("berry"))
    ) ?? [];

  return (
    <div className="flex flex-col gap-4">
      {!online && (
        <div className="rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
          {t("survival.offlineHint")}
        </div>
      )}

      <Sections
        id="survival"
        items={[
          {
            id: "food",
            label: t("survival.nutritionTitle"),
            icon: Drumstick,
            content: (
              <>
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                    <div className="mb-2 text-sm font-semibold text-zinc-100">{t("survival.nutritionTitle")}</div>
                    <div className="mono mb-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-400">
                      <span>
                        {t("survival.hunger")} <b className="text-zinc-200">{bot.runtime.food}</b>/20
                      </span>
                      <span className="text-zinc-400">·</span>
                      <span>
                        {t("survival.saturation")} <b className="text-zinc-200">{bot.runtime.foodSaturation.toFixed(1)}</b>
                      </span>
                      <span className="text-zinc-400">·</span>
                      <span>
                        {t("survival.health")} <b className="text-zinc-200">{bot.runtime.health}</b>
                      </span>
                    </div>

                    <label className="mb-3 flex items-center gap-2 text-sm text-zinc-300">
                      <input type="checkbox" checked={s.autoEat} onChange={(e) => void patch({ autoEat: e.target.checked })} />
                      {t("survival.autoEatLabel")}
                    </label>

                    <label className="mb-3 flex flex-col gap-1 text-xs text-zinc-400">
                      {t("survival.eatThreshold")}
                      <input
                        type="number"
                        min={1}
                        max={20}
                        defaultValue={s.eatAtFood}
                        onBlur={(e) => void patch({ eatAtFood: Number(e.target.value) || 14 })}
                        className="mono w-24 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
                      />
                    </label>

                    <div className="flex flex-wrap gap-2">
                      <button
                        disabled={!online}
                        onClick={() => act({ type: "eat" }, t("survival.eatQueuedToast"))}
                        className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-amber-300 hover:bg-zinc-700 disabled:opacity-40"
                      >
                        {t("survival.eatNowButton")}
                      </button>
                      <button
                        disabled={!online}
                        onClick={() => act({ type: "hunt", radius: Number(radius) || 32 }, t("survival.huntStartedToast"))}
                        className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
                      >
                        {t("survival.huntButton")}
                      </button>
                      <button
                        disabled={!online}
                        onClick={() => act({ type: "cook" }, t("survival.cookQueuedToast"))}
                        className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
                      >
                        {t("survival.cookButton")}
                      </button>
                      <button
                        disabled={!online}
                        onClick={() => act({ type: "acquire-food" }, t("survival.acquireFoodToast"))}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                      >
                        {t("survival.acquireFoodButton")}
                      </button>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span className="text-xs text-zinc-400">{t("survival.huntRadius")}</span>
                      <input
                        value={radius}
                        onChange={(e) => setRadius(e.target.value)}
                        className="mono w-16 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>

                  <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                    <div className="mb-2 text-sm font-semibold text-zinc-100">{t("survival.foodOnHandTitle")}</div>
                    <div className="flex flex-wrap gap-1">
                      {foods.length === 0 && <span className="text-xs text-zinc-400 italic">{t("survival.noFoodOrUnknown")}</span>}
                      {foods.map(
                        (f) =>
                          f && (
                            <span key={f.slot} className="mono rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-300">
                              {f.displayName}×{f.count}
                            </span>
                          )
                      )}
                    </div>
                    <div className="mt-3 mb-1 text-sm font-semibold text-zinc-100">{t("survival.blacklistTitle")}</div>
                    <div className="flex flex-wrap gap-1">
                      {(s.foodBlacklist ?? []).length === 0 && <span className="text-xs text-zinc-400 italic">{t("survival.noneLabel")}</span>}
                      {(s.foodBlacklist ?? []).map((n) => (
                        <span key={n} className="mono rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400">
                          {n}
                        </span>
                      ))}
                    </div>
                    <p className="mt-3 text-xs leading-relaxed text-zinc-400">{t("survival.foodHint")}</p>
                  </div>
                </div>
              </>
            )
          },
          {
            id: "dangers",
            label: t("survival.dangers"),
            icon: ShieldCheck,
            content: (
              <div className="grid items-start gap-4 lg:grid-cols-2">
                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-100">{t("survival.fallGuardTitle")}</span>
                    {fgLive?.falling && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          fgLive.lethal ? "bg-red-950/70 text-red-300" : "bg-amber-950/60 text-amber-300"
                        }`}
                      >
                        {fgLive.lethal ? t("survival.lethalFall") : t("survival.falling")} · ≈{fgLive.predictedDamage} HP · {fgLive.remainingBlocks}m
                      </span>
                    )}
                    {fgLive?.active && (
                      <span className="rounded-full bg-indigo-950/60 px-2 py-0.5 text-xs text-indigo-300">
                        {fgLive.method ?? "MLG"}…
                      </span>
                    )}
                  </div>

                  <label className="mb-3 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={fg.enabled}
                      onChange={(e) => void patch({ fallGuard: { ...fg, enabled: e.target.checked } })}
                    />
                    {t("survival.autoFallGuardLabel")}
                  </label>

                  <Advanced id="fall">
                  <div className="mb-3 grid gap-2 sm:grid-cols-3">
                    <label className="flex flex-col gap-1 text-xs text-zinc-400">
                      {t("survival.minDamageHp")}
                      <input
                        type="number"
                        min={1}
                        max={20}
                        defaultValue={fg.minDamageHp}
                        onBlur={(e) =>
                          void patch({ fallGuard: { ...fg, minDamageHp: Math.max(1, Number(e.target.value) || 4) } })
                        }
                        className="mono w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs text-zinc-400">
                      {t("survival.lethalMargin")}
                      <input
                        type="number"
                        min={0}
                        max={10}
                        defaultValue={fg.lethalHealthMargin}
                        onBlur={(e) =>
                          void patch({
                            fallGuard: { ...fg, lethalHealthMargin: Math.max(0, Number(e.target.value) || 2) }
                          })
                        }
                        className="mono w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs text-zinc-400">
                      {t("survival.mlgDistance")}
                      <input
                        type="number"
                        min={1}
                        max={8}
                        step={0.1}
                        defaultValue={fg.mlgTriggerBlocks}
                        onBlur={(e) =>
                          void patch({
                            fallGuard: { ...fg, mlgTriggerBlocks: Math.max(1, Number(e.target.value) || 5.5) }
                          })
                        }
                        className="mono w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
                      />
                    </label>
                  </div>

                  <label className="mb-3 flex items-center gap-2 text-xs text-zinc-400">
                    <input
                      type="checkbox"
                      checked={fg.onlyWhenDangerous}
                      onChange={(e) => void patch({ fallGuard: { ...fg, onlyWhenDangerous: e.target.checked } })}
                    />
                    {t("survival.onlyDangerousLabel")}
                  </label>

                  <div className="mb-3 rounded-lg border border-emerald-900/30 bg-emerald-950/10 px-2 py-2">
                    <div className="mb-1.5 text-xs font-semibold tracking-wide text-emerald-400/90 uppercase">
                      {t("survival.mlgReclaimTitle")}
                    </div>
                    <label className="mb-1.5 flex items-center gap-2 text-xs text-zinc-300">
                      <input
                        type="checkbox"
                        checked={fg.autoReclaim !== false}
                        onChange={(e) => void patch({ fallGuard: { ...fg, autoReclaim: e.target.checked } })}
                      />
                      {t("survival.autoReclaimLabel")}
                    </label>
                    <div className="flex flex-wrap gap-3 text-xs text-zinc-400">
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={fg.reclaimWater !== false}
                          disabled={fg.autoReclaim === false}
                          onChange={(e) => void patch({ fallGuard: { ...fg, reclaimWater: e.target.checked } })}
                        />
                        {t("survival.waterPowderSnow")} <span className="text-emerald-500/80">{t("survival.priorityLabel")}</span>
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={fg.reclaimBlocks !== false}
                          disabled={fg.autoReclaim === false}
                          onChange={(e) => void patch({ fallGuard: { ...fg, reclaimBlocks: e.target.checked } })}
                        />
                        {t("survival.blockCushionLabel")}
                      </label>
                    </div>
                    <p className="mt-1.5 text-xs text-zinc-400">{t("survival.reclaimHint")}</p>
                  </div>

                  <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-2 py-2 text-xs leading-relaxed text-zinc-400">
                    <p className="mb-1 text-zinc-400">{t("survival.materialOrderHint")}</p>
                    <ul className="list-inside list-disc space-y-0.5">
                      <li>
                        <b className="text-zinc-300">{t("survival.waterBucketItem")}</b> — {t("survival.waterBucketDesc")}
                      </li>
                      <li>
                        <b className="text-zinc-300">{t("survival.powderSnowItem")}</b> — {t("survival.powderSnowDesc")}
                      </li>
                      <li>
                        <b className="text-zinc-300">{t("survival.climbItem")}</b> — {t("survival.climbDesc")}
                      </li>
                      <li>
                        <b className="text-zinc-300">{t("survival.hayItem")}</b> — {t("survival.hayDesc")}
                      </li>
                    </ul>
                    <p className="mt-2">{t("survival.featherFallingNote")}</p>
                    {fgLive?.inventoryOptions?.length ? (
                      <p className="mono mt-2 text-emerald-500/80">{t("survival.readyMaterials", { list: fgLive.inventoryOptions.join(", ") })}</p>
                    ) : online ? (
                      <p className="mt-2 text-zinc-400 italic">{t("survival.noRecoveryMaterial")}</p>
                    ) : null}
                    {fgLive?.lastAction ? <p className="mono mt-1 text-zinc-400">{t("survival.lastAction", { action: fgLive.lastAction })}</p> : null}
                  </div>
                  </Advanced>
                </div>

                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 text-sm font-semibold text-zinc-100">
                    {t("survival.waterGuardTitle")}
                  </div>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={wg.enabled}
                      onChange={(e) => void patch({ waterGuard: { ...wg, enabled: e.target.checked } })}
                    />
                    {t("survival.drownProtection")}
                  </label>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={wg.seekLand}
                      onChange={(e) => void patch({ waterGuard: { ...wg, seekLand: e.target.checked } })}
                    />
                    {t("survival.seekNearbyLand")}
                  </label>
                  <Advanced id="water">
                  <label className="mb-2 flex max-w-xs flex-col gap-1 text-xs text-zinc-400">
                    {t("survival.oxygenThreshold")}
                    <input
                      type="number"
                      min={1}
                      max={20}
                      defaultValue={wg.surfaceOxygenBelow}
                      onBlur={(e) =>
                        void patch({
                          waterGuard: { ...wg, surfaceOxygenBelow: Math.max(1, Math.min(20, Number(e.target.value) || 14)) }
                        })
                      }
                      className="mono w-20 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
                    />
                  </label>
                  <p className="text-xs leading-relaxed text-zinc-400">{t("survival.waterGuardHint")}</p>
                  </Advanced>
                </div>

                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 text-sm font-semibold text-zinc-100">
                    {t("survival.fireGuardTitle")}
                  </div>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={hg.enabled}
                      onChange={(e) => void patch({ hazardGuard: { ...hg, enabled: e.target.checked } })}
                    />
                    {t("survival.autoFireEscape")}
                  </label>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={hg.seekWater}
                      onChange={(e) => void patch({ hazardGuard: { ...hg, seekWater: e.target.checked } })}
                    />
                    {t("survival.runToWaterOnFire")}
                  </label>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={hg.useWaterBucket}
                      onChange={(e) => void patch({ hazardGuard: { ...hg, useWaterBucket: e.target.checked } })}
                    />
                    {t("survival.extinguishWithBucket")}
                  </label>
                  <p className="text-xs leading-relaxed text-zinc-400">{t("survival.fireGuardHint")}</p>
                </div>

                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 text-sm font-semibold text-zinc-100">
                    {t("survival.bucketFillTitle")}
                  </div>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={scoop.enabled}
                      onChange={(e) => void patch({ bucketScoop: { ...scoop, enabled: e.target.checked } })}
                    />
                    {t("survival.bucketFillLabel")}
                  </label>
                  <div className="mb-2 flex flex-wrap gap-4 text-xs text-zinc-400">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={scoop.scoopWater}
                        disabled={!scoop.enabled}
                        onChange={(e) => void patch({ bucketScoop: { ...scoop, scoopWater: e.target.checked } })}
                      />
                      {t("survival.water")}
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={scoop.scoopLava}
                        disabled={!scoop.enabled}
                        onChange={(e) => void patch({ bucketScoop: { ...scoop, scoopLava: e.target.checked } })}
                      />
                      {t("survival.lava")}
                    </label>
                  </div>
                  <label className="mb-2 flex max-w-[8rem] flex-col gap-1 text-xs text-zinc-400">
                    {t("survival.scanRadius")}
                    <input
                      type="number"
                      min={1}
                      max={6}
                      defaultValue={scoop.radius}
                      disabled={!scoop.enabled}
                      onBlur={(e) =>
                        void patch({
                          bucketScoop: { ...scoop, radius: Math.max(1, Math.min(6, Number(e.target.value) || 3)) }
                        })
                      }
                      className="mono w-16 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500 disabled:opacity-40"
                    />
                  </label>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    <b className="font-medium text-zinc-400">{t("survival.mlgIndependentNote")}</b>{" "}
                    {t("survival.mlgIndependentDesc")}
                  </p>
                </div>
              </div>
            )
          },
          {
            id: "movement",
            label: t("survival.parkourTitle"),
            icon: Footprints,
            content: (
              <>
                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="mb-2 text-sm font-semibold text-zinc-100">
                    {t("survival.parkourTitle")}
                  </div>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={mov.canDig !== false}
                      onChange={(e) => void patchMove({ canDig: e.target.checked })}
                    />
                    {t("survival.pathBreakBlocks")}
                  </label>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={mov.allowPlace !== false}
                      onChange={(e) => void patchMove({ allowPlace: e.target.checked })}
                    />
                    {t("survival.pathPlaceBlocks")}
                  </label>
                  <p className="mb-2 text-xs leading-relaxed text-zinc-400">{t("survival.pathBreakPlaceHint")}</p>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={mov.allowParkour !== false}
                      onChange={(e) => void patchMove({ allowParkour: e.target.checked })}
                    />
                    {t("survival.pathfinderParkour")}
                  </label>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={mov.ladderParkour !== false}
                      onChange={(e) => void patchMove({ ladderParkour: e.target.checked })}
                    />
                    {t("survival.ladderParkour")}
                  </label>
                  <label className="mb-2 flex items-center gap-2 text-sm text-zinc-300">
                    <input
                      type="checkbox"
                      checked={mov.parkourSprint !== false}
                      onChange={(e) => void patchMove({ parkourSprint: e.target.checked })}
                    />
                    {t("survival.sprintJump")}
                  </label>
                  <Advanced id="parkour">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-zinc-400 uppercase">{t("survival.maxGap")}</span>
                    {([2, 3, 4] as const).map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => void patchMove({ parkourMaxGap: g })}
                        className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                          (mov.parkourMaxGap ?? 3) === g
                            ? "bg-indigo-600 text-white"
                            : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700"
                        }`}
                      >
                        {t("survival.blocksUnit", { n: g })}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    {t("survival.parkourHint", { task: "parkour-goto" })}
                  </p>

                  <div className="mt-3 border-t border-zinc-800 pt-2">
                    <div className="mb-1.5 text-sm font-semibold text-zinc-100">
                      {t("survival.edgeSafetyTitle")}
                    </div>
                    <label className="mb-1.5 flex items-center gap-2 text-sm text-zinc-300">
                      <input
                        type="checkbox"
                        checked={mov.edgeSafety === true}
                        onChange={(e) => void patchMove({ edgeSafety: e.target.checked })}
                      />
                      {t("survival.edgeScanLabel")}
                    </label>
                    <p className="text-xs leading-relaxed text-zinc-400">{t("survival.edgeSafetyHint")}</p>
                  </div>
                  </Advanced>
                </div>
              </>
            )
          }
        ]}
      />
    </div>
  );
}
