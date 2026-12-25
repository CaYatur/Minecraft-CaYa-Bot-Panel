import { useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { useAppStore } from "../stores/useAppStore";

type Corner = [x: string, y: string, z: string];
const EMPTY: Corner = ["", "", ""];
const filled = (c: Corner) => c.every((v) => v.trim() !== "" && Number.isFinite(Number(v)));

/** Digging out everything between two corners, or a tunnel. */
export function AreaPanel({ botId }: { botId: string }) {
  const { t } = useI18n();
  const bot = useAppStore((s) => s.bots[botId]);
  const toast = useAppStore((s) => s.toast);
  const [a, setA] = useState<Corner>(EMPTY);
  const [b, setB] = useState<Corner>(EMPTY);
  const [length, setLength] = useState("16");
  const [width, setWidth] = useState("1");
  const [height, setHeight] = useState("2");
  const [direction, setDirection] = useState("");
  if (!bot) return null;
  const online = bot.status === "online";

  const act = async (action: Record<string, unknown>, msg: string) => {
    try {
      await api.post(`/api/bots/${botId}/action`, action);
      toast("info", msg);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const inputCls = "rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500";
  const btn = "rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-700 disabled:opacity-40";
  const accent = "rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-amber-300 hover:bg-zinc-700 disabled:opacity-40";
  const sides = [0, 1, 2].map((i) => Math.abs(Math.floor(Number(a[i])) - Math.floor(Number(b[i]))) + 1);

  const corner = (label: string, value: Corner, set: (c: Corner) => void) => (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-16 text-xs text-zinc-400">{label}</span>
      {["X", "Y", "Z"].map((axis, i) => (
        <input
          key={axis}
          value={value[i]}
          placeholder={axis}
          aria-label={`${label} ${axis}`}
          onChange={(e) => set(value.map((v, k) => (k === i ? e.target.value : v)) as Corner)}
          className={`mono w-20 ${inputCls}`}
        />
      ))}
      <button
        disabled={!bot.runtime.position}
        onClick={() => {
          const p = bot.runtime.position!;
          set([p.x, p.y, p.z].map((v) => String(Math.floor(v))) as Corner);
        }}
        className={btn}
      >
        {t("area.here")}
      </button>
    </div>
  );
  const size = (label: string, value: string, set: (v: string) => void) => (
    <label className="flex items-center gap-1.5 text-xs text-zinc-400">
      {label}
      <input value={value} onChange={(e) => set(e.target.value)} className={`mono w-14 ${inputCls}`} />
    </label>
  );

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3">
      <div className="mb-2 text-xs font-semibold tracking-wide text-zinc-400 uppercase">{t("area.title")}</div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-2">
          {corner(t("area.from"), a, setA)}
          {corner(t("area.to"), b, setB)}
          <div className="flex flex-wrap items-center gap-2">
            <button
              disabled={!online || !filled(a) || !filled(b)}
              onClick={() =>
                act({ type: "dig-area", x1: +a[0], y1: +a[1], z1: +a[2], x2: +b[0], y2: +b[1], z2: +b[2] }, t("area.toast"))
              }
              className={accent}
            >
              {t("area.start")}
            </button>
            {filled(a) && filled(b) && <span className="mono text-xs text-zinc-400">{`${sides.join(" × ")} = ${sides[0]! * sides[1]! * sides[2]!}`}</span>}
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            {size(t("area.length"), length, setLength)}
            {size(t("area.width"), width, setWidth)}
            {size(t("area.height"), height, setHeight)}
            <select value={direction} onChange={(e) => setDirection(e.target.value)} aria-label={t("area.direction")} className={inputCls}>
              <option value="">{t("area.ahead")}</option>
              {["north", "east", "south", "west"].map((d) => (
                <option key={d} value={d}>
                  {t(`area.${d}`)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <button
              disabled={!online || !(Number(length) > 0)}
              onClick={() =>
                act({ type: "dig-area", length: Number(length), width: Number(width) || 1, height: Number(height) || 2, direction }, t("area.toast"))
              }
              className={accent}
            >
              {t("area.tunnel")}
            </button>
          </div>
        </div>
      </div>
      <p className="mt-2 text-xs text-zinc-400">{t("area.hint")}</p>
    </div>
  );
}
