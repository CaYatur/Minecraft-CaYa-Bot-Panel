import { CircleCheck, CircleDashed, CircleX, LoaderCircle } from "lucide-react";
import type { RuleRun } from "../../lib/types";

type T = (key: string, vars?: Record<string, string | number>) => string;

const LOOK = {
  done: { icon: CircleCheck, tone: "text-emerald-300" },
  failed: { icon: CircleX, tone: "text-red-300" },
  stopped: { icon: CircleX, tone: "text-amber-300" },
  skipped: { icon: CircleDashed, tone: "text-zinc-400" },
  running: { icon: LoaderCircle, tone: "text-indigo-300" }
} as const;

/** One line: what became of it. */
export function RunResult({ run, t, when }: { run: RuleRun; t: T; when?: string }) {
  const { icon: Icon, tone } = LOOK[run.result];
  const words = run.result === "skipped" ? t(`automations.why.${run.why ?? "conditions"}`) : t(`automations.result.${run.test && run.result === "done" ? "tried" : run.result}`);
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-xs ${tone}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate" title={run.error}>
        {words}
        {run.times && run.times > 1 ? ` ×${run.times}` : ""}
        {run.error ? `: ${run.error}` : ""}
        {when && <span className="text-zinc-400"> · {when}</span>}
      </span>
    </span>
  );
}

/** A run step by step; for a try, what would have been done. */
export function RunTrace({ run, t, when, action, condition }: { run: RuleRun; t: T; when?: string; action: (type: string) => string; condition: (type: string) => string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <RunResult run={run} t={t} when={when} />
        {run.bot && <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">{run.bot}</span>}
        {run.trigger && <span className="mono min-w-0 truncate text-zinc-400">{run.trigger}</span>}
      </div>
      {Boolean(run.unmet?.length) && (
        <ul className="ml-5 list-disc text-amber-300">
          {run.unmet!.map((c) => {
            const [type = "", ...rest] = c.split(" ");
            return (
              <li key={c}>
                {t("automations.unmet", { what: condition(type) })} {rest.length > 0 && <span className="mono text-zinc-400">{rest.join(" ")}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {run.steps.length > 0 && (
        <ol className="ml-1 flex flex-col gap-1 border-l border-zinc-800 pl-3">
          {run.steps.map((s, i) => (
            <li key={i} className="min-w-0 break-words text-zinc-300">
              <span className={s.ok ? "" : "text-red-300"}>{["if", "wait", "repeat", "set", "stop"].includes(s.kind) ? t(`automations.step.${s.kind}`) : action(s.kind)}</span>
              {s.text && <span className="mono text-zinc-400"> {s.text}</span>}
              {s.error && <span className="text-red-300"> — {s.error}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
