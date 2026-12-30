type T = (key: string, vars?: Record<string, string | number>) => string;
type Raw = Record<string, unknown>;
type Label = (kind: "triggers" | "conditions" | "actions", type: string) => string;

export interface RuleLike {
  trigger: Raw;
  conditions?: Raw[];
  actions?: Raw[];
  elseActions?: Raw[];
  flow?: unknown[] | null;
}

const DAYS = [1, 2, 3, 4, 5, 6, 0];
const text = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const nice = (v: unknown) => text(v).replace(/^minecraft:/, "").replace(/_/g, " ");

/** 90000 → "1 min 30 s" */
export function sayDuration(ms: number, t: T): string {
  const s = Math.max(0, Math.round(ms / 100) / 10);
  const [h, m, rest] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), Math.round((s % 60) * 10) / 10];
  const parts = [h ? t("automations.say.hours", { n: h }) : "", m ? t("automations.say.minutes", { n: m }) : "", rest || (!h && !m) ? t("automations.say.seconds", { n: rest }) : ""];
  return parts.filter(Boolean).join(" ");
}

function sayTrigger(tr: Raw, t: T, label: Label): string {
  const type = text(tr.type);
  const say = (key: string, vars?: Record<string, string | number>) => t(`automations.say.${key}`, vars);
  const player = text(tr.player);
  const who = () => {
    if (Array.isArray(tr.from)) return tr.from.join(", ");
    if (player) return player;
    return tr.from === "anyone" ? say("anyone") : say("authorized");
  };
  if (type === "chat") {
    const words = tr.match === "command" ? `${text(tr.commandPrefix) || "!"}${text(tr.pattern)}` : text(tr.pattern);
    return words ? say("chat", { who: who(), what: words }) : say("chatAny", { who: who() });
  }
  if (type === "attacked") return say("attacked", { who: player || t(`automations.source${tr.source === "mob" ? "Mob" : tr.source === "player" ? "Player" : "All"}`) });
  if (type === "player_nearby") return say("near", { who: player || say("anyone"), n: text(tr.radius) || "16" });
  if (type === "health_below" || type === "food_below") return say(type, { n: text(tr.threshold) });
  if (type === "item_count") return say("itemCount", { item: nice(tr.item), op: { lt: "<", lte: "≤", gt: ">", gte: "≥", eq: "=" }[text(tr.comparison)] ?? text(tr.comparison), n: text(tr.threshold) });
  if (type === "item_gained") return say("itemGained", { item: nice(tr.item) || t("automations.summaryAny"), n: text(tr.threshold) || "1" });
  if (type === "interval") return say("every", { time: sayDuration(Number(tr.everyMs) || 60_000, t) });
  if (type === "clock") {
    const days = Array.isArray(tr.days) ? tr.days.map(Number) : [];
    return say("clock", { at: text(tr.at), days: days.length ? DAYS.filter((d) => days.includes(d)).map((d) => t(`automations.day${d}`)).join(" ") : t("automations.everyDay") });
  }
  const detail = nice(tr.taskType) || text(tr.pattern) || player;
  return detail ? `${label("triggers", type)} (${detail})` : label("triggers", type);
}

/** What the action is about, without the names of its fields. */
function sayDetail(a: Raw, t: T): string {
  const said = text(a.text) || text(a.message);
  if (said) return `“${said.length > 60 ? `${said.slice(0, 57)}…` : said}”`;
  if (a.type === "goto" && a.x !== undefined) return [a.x, a.y, a.z].map(text).join(" ");
  if (a.type === "wait") return t("automations.say.seconds", { n: text(a.seconds) || "1" });
  const about = nice(a.item) || nice(a.block) || nice(a.ore) || nice(a.crop) || nice(a.get) || nice(a.animal) || text(a.player) || text(a.waypoint);
  const count = Number(a.count) > 0 && about ? ` ×${text(a.count)}` : "";
  return about + count;
}

const sayActions = (list: Raw[], t: T, label: Label) => list.map((a) => `${label("actions", text(a.type))} ${sayDetail(a, t)}`.trim()).join(" → ");

/** The first steps of a flow: enough to know it again in the list. */
function sayFlow(nodes: Raw[], t: T, label: Label): string {
  const steps = nodes.map((n) => {
    if (n.type === "action") return sayActions([(n.action ?? {}) as Raw], t, label);
    if (n.type === "wait") return `${t("automations.advanced.waitNode")}${n.seconds ? ` ${sayDuration(Number(n.seconds) * 1000, t)}` : ""}`;
    return t(`automations.advanced.${{ if: "ifNode", repeat: "repeatNode", set: "setNode" }[text(n.type)] ?? "stopNode"}`);
  });
  return [...steps.slice(0, 4), ...(steps.length > 4 ? ["…"] : [])].join(" → ") || t("automations.say.flow");
}

function sayCondition(c: Raw, label: Label): string {
  const about = [nice(c.item), text(c.player), text(c.value) || nice(c.taskType), text(c.threshold)].filter(Boolean).join(" ");
  return `${label("conditions", text(c.type))} ${about}`.trim();
}

/** The rule in plain words, for the list and while it is written. */
export function sayRule(rule: RuleLike, t: T, label: Label): { when: string; only: string; then: string; otherwise: string } {
  const when = sayTrigger(rule.trigger, t, label);
  return {
    when: when.charAt(0).toLocaleUpperCase(document.documentElement.lang || undefined) + when.slice(1),
    only: (rule.flow?.length ? [] : (rule.conditions ?? [])).map((c) => sayCondition(c, label)).join(", "),
    then: rule.flow?.length ? sayFlow(rule.flow as Raw[], t, label) : sayActions(rule.actions ?? [], t, label),
    otherwise: rule.flow?.length ? "" : sayActions(rule.elseActions ?? [], t, label)
  };
}
