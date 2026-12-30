import type { ReactNode } from "react";
import { useAppStore } from "../../stores/useAppStore";

type T = (key: string, vars?: Record<string, string | number>) => string;
type Action = Record<string, unknown>;
interface Meta {
  type: string;
  label: string;
  category?: string;
}

/** Every action by what it is about, instead of one long list. */
export function ActionTypeSelect({ value, actions, onChange, name, category, className }: { value: string; actions: Meta[]; onChange: (type: string) => void; name: (meta: Meta) => string; category: (cat?: string) => string; className: string }) {
  const groups = new Map<string, Meta[]>();
  for (const a of actions) groups.set(category(a.category), [...(groups.get(category(a.category)) ?? []), a]);
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={className}>
      {!actions.some((a) => a.type === value) && <option value={value}>{value}</option>}
      {[...groups].map(([label, list]) => (
        <optgroup key={label} label={label || "—"}>
          {list.map((a) => (
            <option key={a.type} value={a.type}>
              {name(a)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

const CROPS = ["wheat_seeds", "carrot", "potato", "beetroot_seeds", "melon_seeds", "pumpkin_seeds"];
const PLACE = ["x", "y", "z"];
/** What each action can be told beyond what the two editors already ask. */
const FIELDS: Record<string, string[]> = {
  panel_notify: ["level"],
  follow: ["distance"],
  "social-follow": ["distance"],
  deposit: ["filter", ...PLACE],
  withdraw: PLACE,
  collect_drops: ["filter"],
  set_defend: ["mode"],
  defend_self: ["mode"],
  breed: ["radius"],
  trade: ["radius"],
  till: ["radius", ...PLACE],
  plant: ["crop", "radius", ...PLACE],
  harvest: ["replant", "radius", ...PLACE],
  "farm-cycle": ["crop", "radius", "maxCycles", "intervalSec", "depositNearest", ...PLACE]
};
/** Fields of these actions that this part shows; used when another action is chosen. */
export const MORE_ACTION_FIELDS = new Set([...Object.values(FIELDS).flat(), "waypoint"]);
const CHOICES: Record<string, string[]> = { level: ["info", "success", "warn", "error"], crop: CROPS };
const DEFAULTS: Record<string, string> = { level: "info", crop: "wheat_seeds", mode: "all" };
/** Ticked unless told otherwise. */
const ON_BY_DEFAULT = new Set(["replant"]);
const TEXT = new Set(["filter"]);

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
/** {x} and the like stay as they are; a number becomes one. */
const value = (raw: string) => (raw.trim() === "" ? undefined : Number.isFinite(Number(raw)) ? Number(raw) : raw);

export function MoreActionFields({ action, patch, t, fieldCls }: { action: Action; patch: (p: Action) => void; t: T; fieldCls: string }) {
  const type = str(action.type);
  const waypoints = useAppStore((s) => s.waypoints);
  const label = (name: string, child: ReactNode) => (
    <label key={name} className="flex flex-col gap-0.5 text-xs">
      <span className="text-zinc-400">{t(`automations.fields.${name}`)}</span>
      {child}
    </label>
  );
  const input = (name: string, width = "w-20") => label(name, <input value={str(action[name])} onChange={(e) => patch({ [name]: TEXT.has(name) ? e.target.value || undefined : value(e.target.value) })} className={`${fieldCls} ${TEXT.has(name) ? "w-36" : width}`} />);

  if (type === "goto") {
    const where = action.waypoint !== undefined ? "place" : action.x !== undefined ? "xyz" : "player";
    const names = [...new Set(Object.values(waypoints).flat().map((w) => w.name))];
    return (
      <>
        {label(
          "where",
          <select
            value={where}
            onChange={(e) =>
              patch(
                e.target.value === "place"
                  ? { waypoint: names[0] ?? "", player: undefined, x: undefined, y: undefined, z: undefined }
                  : e.target.value === "xyz"
                    ? { waypoint: undefined, player: undefined, x: 0, y: 64, z: 0 }
                    : { waypoint: undefined, player: "{player}", x: undefined, y: undefined, z: undefined }
              )
            }
            className={fieldCls}
          >
            <option value="player">{t("automations.fields.toPlayer")}</option>
            <option value="place">{t("automations.fields.toPlace")}</option>
            <option value="xyz">{t("automations.fields.toXyz")}</option>
          </select>
        )}
        {where === "player" && label("player", <input value={str(action.player ?? "{player}")} onChange={(e) => patch({ player: e.target.value })} placeholder={t("automations.phPlayerArg")} className={`${fieldCls} w-36`} />)}
        {where === "place" &&
          label(
            "place",
            <>
              <input list="rule-places" value={str(action.waypoint)} onChange={(e) => patch({ waypoint: e.target.value })} className={`${fieldCls} w-40`} />
              <datalist id="rule-places">
                {names.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </>
          )}
        {where === "xyz" && PLACE.map((k) => label(k, <input value={str(action[k])} onChange={(e) => patch({ [k]: value(e.target.value) ?? "" })} className={`${fieldCls} w-20`} />))}
      </>
    );
  }
  return (
    <>
      {(FIELDS[type] ?? []).map((name) => {
        const choices = name === "mode" ? (type === "set_defend" ? ["all", "mob", "player", "off"] : ["all", "mob", "player"]) : CHOICES[name];
        if (choices)
          return label(
            name,
            <select value={str(action[name]) || DEFAULTS[name]} onChange={(e) => patch({ [name]: e.target.value })} className={fieldCls}>
              {choices.map((c) => (
                <option key={c} value={c}>
                  {t(`automations.fields.${name}_${c}`)}
                </option>
              ))}
            </select>
          );
        if (name === "replant" || name === "depositNearest") {
          const on = ON_BY_DEFAULT.has(name) ? action[name] !== false && action[name] !== "false" : action[name] === true || action[name] === "true";
          return (
            <label key={name} className="flex cursor-pointer items-center gap-1.5 self-center text-xs text-zinc-300">
              <input type="checkbox" checked={on} onChange={(e) => patch({ [name]: e.target.checked })} />
              {t(`automations.fields.${name}`)}
            </label>
          );
        }
        return input(name);
      })}
    </>
  );
}
