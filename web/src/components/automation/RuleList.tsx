import { ChevronDown, Copy, FlaskConical, Pencil, Trash2, Workflow } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { EV } from "../../lib/events";
import { socket } from "../../lib/socket";
import type { RuleRun } from "../../lib/types";
import { btn, Empty, field } from "../ui";
import { RunResult, RunTrace } from "./RunTrace";
import { sayRule, type RuleLike } from "./ruleText";

type T = (key: string, vars?: Record<string, string | number>) => string;
export interface ListedRule extends RuleLike {
  id: string;
  name: string;
  enabled: boolean;
  botIds: string[] | "all";
}

const MANY_RULES = 8;
/** The time since then, coarsely: that is what one wants to know of a rule. */
function ago(ts: number, now: number, t: T): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return t("automations.justNow");
  if (s < 3600) return t("automations.minutesAgo", { n: Math.floor(s / 60) });
  if (s < 86_400) return t("automations.hoursAgo", { n: Math.floor(s / 3600) });
  return t("automations.daysAgo", { n: Math.floor(s / 86_400) });
}

interface Props<R extends ListedRule> {
  rules: R[];
  editing: string | null;
  botName: (id: string) => string | undefined;
  label: (kind: "triggers" | "conditions" | "actions", type: string) => string;
  t: T;
  onNew: () => void;
  onEdit: (rule: R) => void;
  onToggle: (rule: R) => void;
  onCopy: (rule: R) => void;
  onRemove: (rule: R) => void;
  onTry: (rule: R) => Promise<RuleRun | null>;
  /** the panel changed a rule by itself */
  onChanged: () => void;
}

export function RuleList<R extends ListedRule>({ rules, editing, botName, label, t, onNew, onEdit, onToggle, onCopy, onRemove, onTry, onChanged }: Props<R>) {
  const [find, setFind] = useState("");
  const [latest, setLatest] = useState<Record<string, RuleRun>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [runs, setRuns] = useState<RuleRun[]>([]);
  const [tried, setTried] = useState<Record<string, RuleRun>>({});
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    void api
      .get<{ latest: Record<string, RuleRun> }>("/api/rules/runs")
      .then((r) => setLatest(r.latest))
      .catch(() => {});
    const onRun = (run: RuleRun) => {
      setNow(Date.now());
      // that it was held back a moment later says less than what it did
      if (run.result !== "skipped") setLatest((cur) => ({ ...cur, [run.ruleId]: run }));
      else setLatest((cur) => (cur[run.ruleId] && cur[run.ruleId]!.result !== "skipped" ? cur : { ...cur, [run.ruleId]: run }));
      setRuns((cur) => (cur[0]?.ruleId === run.ruleId ? [run, ...cur.filter((r) => r.id !== run.id)].slice(0, 25) : cur));
      if (/^Switched off/.test(run.error ?? "")) onChanged();
    };
    socket.on(EV.RULE_RUN, onRun);
    return () => {
      socket.off(EV.RULE_RUN, onRun);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    setRuns([]);
    void api
      .get<{ runs: RuleRun[] }>(`/api/rules/runs?rule=${encodeURIComponent(open)}`)
      .then((r) => setRuns(r.runs))
      .catch(() => {});
  }, [open]);

  if (!rules.length)
    return (
      <Empty
        icon={Workflow}
        action={
          <button type="button" onClick={onNew} className={btn.primary}>
            {t("automations.newRule")}
          </button>
        }
      >
        {t("automations.empty")}
      </Empty>
    );

  const wanted = find.trim().toLowerCase();
  const say = (rule: R) => sayRule(rule, t, label);
  const shown = rules.filter((r) => !wanted || `${r.name} ${Object.values(say(r)).join(" ")}`.toLowerCase().includes(wanted));
  return (
    <div className="flex flex-col gap-2">
      {rules.length > MANY_RULES && (
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={t("automations.find")} aria-label={t("automations.find")} className={`w-full sm:w-72 ${field}`} />
      )}
      {shown.map((r) => {
        const { when, only, then, otherwise } = say(r);
        const last = latest[r.id];
        const isOpen = open === r.id;
        const bots = r.botIds === "all" ? t("automations.botAll") : r.botIds.map((id) => botName(id) ?? "?").join(", ");
        return (
          <article key={r.id} className={`min-w-0 rounded-xl border ${editing === r.id ? "border-indigo-500/60 bg-indigo-950/15" : "border-zinc-800 bg-zinc-900/50"}`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <button
                type="button"
                role="switch"
                aria-checked={r.enabled}
                aria-label={r.name}
                title={r.enabled ? t("automations.toggleOn") : t("automations.toggleOff")}
                onClick={() => onToggle(r)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${r.enabled ? "bg-emerald-600" : "bg-zinc-700"}`}
              >
                <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${r.enabled ? "translate-x-[18px]" : "translate-x-[3px]"}`} />
              </button>
              <div className="min-w-0 flex-1 basis-56">
                <div className="flex flex-wrap items-center gap-x-2">
                  <h3 className={`text-sm font-medium ${r.enabled ? "text-zinc-100" : "text-zinc-400"}`}>{r.name}</h3>
                  <span className="text-xs text-zinc-400">{bots}</span>
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">
                  {when}
                  {only && ` · ${t("automations.say.onlyIf", { what: only })}`}
                  <span className="text-zinc-300">
                    {" → "}
                    {then}
                  </span>
                  {otherwise && ` · ${t("automations.say.otherwise", { what: otherwise })}`}
                </p>
                {last && (
                  <div className="mt-1 flex min-w-0">
                    <RunResult run={last} t={t} when={ago(last.ts, now, t)} />
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" onClick={() => onEdit(r)} className={btn.small}>
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> {t("automations.edit")}
                </button>
                <button
                  type="button"
                  title={t("automations.tryHint")}
                  onClick={() =>
                    void onTry(r).then((run) => {
                      if (!run) return;
                      setTried((cur) => ({ ...cur, [r.id]: run }));
                      setOpen(r.id);
                    })
                  }
                  className={btn.small}
                >
                  <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" /> {t("automations.try")}
                </button>
                <button type="button" onClick={() => onCopy(r)} title={t("automations.copy")} aria-label={t("automations.copy")} className={btn.small}>
                  <Copy className="h-4 w-4" aria-hidden="true" />
                </button>
                <button type="button" onClick={() => onRemove(r)} title={t("automations.delete")} aria-label={t("automations.delete")} className={`${btn.small} hover:text-red-300`}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
                <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.id)} title={t("automations.history")} aria-label={t("automations.history")} className={btn.small}>
                  <ChevronDown className={`h-4 w-4 transition-transform ${isOpen ? "rotate-180" : ""}`} aria-hidden="true" />
                </button>
              </div>
            </div>
            {isOpen && (
              <div className="flex flex-col gap-3 border-t border-zinc-800 px-4 py-3">
                {tried[r.id] && (
                  <div className="rounded-lg border border-indigo-900/60 bg-indigo-950/20 p-3">
                    <p className="mb-2 text-xs font-medium text-indigo-200">{t("automations.tried")}</p>
                    <RunTrace run={tried[r.id]!} t={t} action={(x) => label("actions", x)} condition={(x) => label("conditions", x)} />
                  </div>
                )}
                <p className="text-xs font-medium text-zinc-300">{t("automations.history")}</p>
                {runs.length === 0 && <p className="text-xs text-zinc-400">{t("automations.noRuns")}</p>}
                <div className="flex max-h-80 flex-col gap-3 overflow-y-auto">
                  {runs.map((run) => (
                    <RunTrace key={run.id} run={run} t={t} when={ago(run.ts, now, t)} action={(x) => label("actions", x)} condition={(x) => label("conditions", x)} />
                  ))}
                </div>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
