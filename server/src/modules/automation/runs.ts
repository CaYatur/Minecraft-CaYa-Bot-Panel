import { newId } from "../../types";

/**
 * What rules did, and why they did nothing: shown beside the rule. Kept in memory only.
 */

export type RunResult = "running" | "done" | "failed" | "stopped" | "skipped";
/** Why a rule that was triggered did not run. */
export type SkipReason = "cooldown" | "minute-limit" | "conditions" | "still-running";

export interface RunStep {
  /** action type, or if / wait / repeat / set / stop */
  kind: string;
  text?: string;
  ok: boolean;
  error?: string;
}

export interface RuleRun {
  id: string;
  ruleId: string;
  rule: string;
  botId: string;
  bot: string;
  ts: number;
  /** how long it took, once it is over */
  ms?: number;
  result: RunResult;
  why?: SkipReason;
  /** the conditions that did not hold */
  unmet?: string[];
  branch?: "then" | "else";
  /** who or what set it off */
  trigger?: string;
  steps: RunStep[];
  error?: string;
  /** a try: nothing of it was carried out */
  test?: boolean;
  /** the same again, this often in a row */
  times?: number;
}

const PER_RULE = 25;
const MAX_STEPS = 60;
const MAX_TEXT = 200;

export class RunLog {
  private readonly byRule = new Map<string, RuleRun[]>();

  constructor(
    private readonly changed: (run: RuleRun) => void = () => {},
    private readonly now: () => number = Date.now
  ) {}

  begin(of: Pick<RuleRun, "ruleId" | "rule" | "botId" | "bot"> & Partial<RuleRun>): RuleRun {
    const run: RuleRun = { result: "running", steps: [], ...of, id: newId(), ts: this.now() };
    if (!run.test) this.keep(run);
    return run;
  }

  /** Rules that look every few seconds are held back just as often: the same reason again is one line. */
  skipped(of: Pick<RuleRun, "ruleId" | "rule" | "botId" | "bot" | "why"> & Partial<RuleRun>): void {
    const last = this.byRule.get(of.ruleId)?.find((r) => r.botId === of.botId);
    if (last?.result === "skipped" && last.why === of.why) {
      last.times = (last.times ?? 1) + 1;
      last.ts = this.now();
      last.trigger = of.trigger;
      last.unmet = of.unmet;
      return;
    }
    this.keep({ result: "skipped", steps: [], ...of, id: newId(), ts: this.now() });
  }

  step(run: RuleRun | undefined, step: RunStep): void {
    if (!run || run.steps.length >= MAX_STEPS) return;
    run.steps.push({ ...step, text: step.text?.slice(0, MAX_TEXT), error: step.error?.slice(0, MAX_TEXT) });
  }

  end(run: RuleRun, result: RunResult, error?: string): void {
    run.result = result;
    run.ms = this.now() - run.ts;
    if (error) run.error = error.slice(0, MAX_TEXT);
    if (!run.test) this.changed(run);
  }

  of(ruleId: string): RuleRun[] {
    return this.byRule.get(ruleId) ?? [];
  }

  /** The newest of each rule. */
  latest(): Record<string, RuleRun> {
    const out: Record<string, RuleRun> = {};
    for (const [id, runs] of this.byRule) {
      // what it did says more than that it was held back a moment ago
      const run = runs.find((r) => r.result !== "skipped") ?? runs[0];
      if (run) out[id] = run;
    }
    return out;
  }

  forget(ruleId: string): void {
    this.byRule.delete(ruleId);
  }

  private keep(run: RuleRun): void {
    const runs = this.byRule.get(run.ruleId) ?? [];
    runs.unshift(run);
    runs.length = Math.min(runs.length, PER_RULE);
    this.byRule.set(run.ruleId, runs);
    this.changed(run);
  }
}

/** The values of an action as one line: "goto player=Steve". */
export function sayAction(action: Record<string, unknown>): string {
  return Object.entries(action)
    .filter(([key, value]) => key !== "type" && value !== "" && value !== undefined && value !== null && typeof value !== "object")
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(" ")
    .slice(0, MAX_TEXT);
}
