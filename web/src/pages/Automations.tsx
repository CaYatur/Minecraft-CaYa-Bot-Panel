import { Fragment, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Download, FlaskConical, Plus, Upload, X } from "lucide-react";
import { Advanced } from "../components/Advanced";
import { ANIMALS } from "../components/VillagePanel";
import { ItemPicker } from "../components/ItemPicker";
import { GuiActionFields } from "../components/automation/GuiActionFields";
import { ActionTypeSelect, MORE_ACTION_FIELDS, MoreActionFields } from "../components/automation/MoreActionFields";
import { RuleList } from "../components/automation/RuleList";
import { sayRule } from "../components/automation/ruleText";
import { RunTrace } from "../components/automation/RunTrace";
import { BLANK_ICON, STARTERS } from "../components/automation/starters";
import { btn, cardClass, field, PageHead } from "../components/ui";
import {
  AdvancedFlowBuilder,
  legacyRuleToFlow,
  type FlowNode
} from "../components/automation/AdvancedFlowBuilder";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import type { RuleRun } from "../lib/types";
import { useAppStore } from "../stores/useAppStore";

interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  botIds: string[] | "all";
  trigger: Record<string, unknown>;
  conditions: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  elseActions?: Array<Record<string, unknown>>;
  onErrorActions?: Array<Record<string, unknown>>;
  flow?: FlowNode[] | null;
  variables?: Record<string, string | number | boolean | null>;
  runPolicy?: { concurrency?: "skip" | "parallel"; maxRuntimeMs?: number; maxSteps?: number };
  cooldownMs: number;
  maxTriggersPerMinute: number;
}

interface MetaField {
  type: string;
  label: string;
  fields: string[];
  hint?: string;
  category?: string;
}

interface ContextVarDoc {
  name: string;
  desc: string;
}

interface Meta {
  utcOffset?: number;
  triggers: MetaField[];
  actions: MetaField[];
  conditions?: MetaField[];
  templates?: string[];
  vars?: string[];
  varsByTrigger?: Record<string, ContextVarDoc[]>;
  varsCommon?: ContextVarDoc[];
}

const fieldCls = field;

type CondRow = {
  type: string;
  item?: string;
  threshold?: number;
  player?: string;
  radius?: number;
  comparison?: string;
  dimension?: string;
  /** task_is vb. */
  taskType?: string;
  /** task_label_is / combat_mode_is / status_is */
  value?: string;
  /** eq | neq | contains | startsWith | regex */
  match?: string;
};
type ActRow = {
  type: string;
  player?: string;
  text?: string;
  message?: string;
  level?: string;
  item?: string;
  block?: string;
  ore?: string;
  count?: number | string;
  /** add = mevcut envantere ekle, target = toplam envanter hedefi */
  countMode?: "add" | "target";
  dropMode?: "count" | "all" | "keep";
  match?: "exact" | "contains";
  respectKeepItems?: boolean;
  failIfMissing?: boolean;
  requireCount?: boolean;
  radius?: number;
  distance?: number;
  mode?: string;
  filter?: string;
  seconds?: number;
  waypoint?: string;
  /** report_status: panel | chat | both */
  to?: string;
  /** menü aksiyonları (issue #34) */
  hotbar?: number | string;
  slot?: number | string;
  button?: string;
  waitSeconds?: number | string;
  deposit?: boolean;
  animal?: string;
  limit?: number | string;
  get?: string;
  give?: string;
  maxPrice?: number | string;
  minLevel?: number | string;
  x?: number | string;
  y?: number | string;
  z?: number | string;
  crop?: string;
  replant?: boolean;
  maxCycles?: number | string;
  intervalSec?: number | string;
  depositNearest?: boolean;
  x1?: number | string;
  y1?: number | string;
  z1?: number | string;
  x2?: number | string;
  y2?: number | string;
  z2?: number | string;
};

const DAYS = [1, 2, 3, 4, 5, 6, 0];
/** Fields this form shows. Everything else in an action (coordinates, crop …) is kept as it was. */
const ACT_FIELDS = new Set([
  "type", "player", "text", "message", "level", "item", "block", "ore", "count", "countMode", "dropMode", "match", "respectKeepItems", "failIfMissing",
  "requireCount", "radius", "distance", "mode", "filter", "seconds", "waypoint", "to", "hotbar", "slot", "button", "waitSeconds", "deposit",
  "animal", "limit", "get", "give", "maxPrice", "minLevel",
  "x1", "y1", "z1", "x2", "y2", "z2", ...MORE_ACTION_FIELDS
]);
/** Actions whose count means something else than an amount of items. */
const OWN_COUNT: Record<string, number> = { fishing: 0, breed: 0, trade: 1 };
const emptyCond = (): CondRow => ({ type: "task_idle" });

function StepTitle({ n, title, hint }: { n: number; title: string; hint: string }) {
  return (
    <div className="mb-2 flex min-w-0 flex-1 items-center gap-2">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600/40 text-xs font-semibold text-indigo-100">{n}</span>
      <h3 className="text-sm font-semibold text-zinc-100">{title}</h3>
      <span className="hidden min-w-0 truncate text-xs text-zinc-400 sm:inline">{hint}</span>
    </div>
  );
}

export function Automations() {
  const bots = useAppStore((s) => s.bots);
  const servers = useAppStore((s) => s.servers);
  const toast = useAppStore((s) => s.toast);
  const { t } = useI18n();

  const emptyAct = (): ActRow => ({
    type: "panel_notify",
    message: t("automations.defaultNotify"),
    level: "info"
  });

  const [rules, setRules] = useState<Rule[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  /** the list, what a new rule begins with, or the form */
  const [view, setView] = useState<"list" | "start" | "edit">("list");
  /** the form as it was opened, to notice changes that are not saved */
  const [opened, setOpened] = useState<string | null>(null);
  const [tried, setTried] = useState<RuleRun | null>(null);
  const [trying, setTrying] = useState(false);
  /** null = yeni kural; string = düzenlenen kural id */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [ruleEnabled, setRuleEnabled] = useState(true);

  // ── Form state ──
  const [name, setName] = useState(() => "New rule");
  const [botIds, setBotIds] = useState<string>("all");
  const [cooldownMs, setCooldownMs] = useState(3000);
  const [maxPerMin, setMaxPerMin] = useState(10);

  const [triggerType, setTriggerType] = useState("chat");
  const [pattern, setPattern] = useState("");
  const [match, setMatch] = useState("command");
  const [from, setFrom] = useState("authorized");
  const [player, setPlayer] = useState("");
  const [commandPrefix, setCommandPrefix] = useState("!");
  const [threshold, setThreshold] = useState(10);
  const [everyMs, setEveryMs] = useState(60_000);
  const [at, setAt] = useState("08:00");
  const [days, setDays] = useState<number[]>([]);
  const [radius, setRadius] = useState(16);
  const [source, setSource] = useState("all");
  const [item, setItem] = useState("oak_log");
  const [comparison, setComparison] = useState("lt");
  const [taskType, setTaskType] = useState("");

  const [conditions, setConditions] = useState<CondRow[]>([]);
  const [actions, setActions] = useState<ActRow[]>([
    { type: "panel_notify", message: "rule", level: "info" }
  ]);
  /** ELSE: IF tutmazsa (tek blok) */
  const [elseActions, setElseActions] = useState<ActRow[]>([]);
  /** ON ERROR: THEN hata verirse (tek blok) */
  const [onErrorActions, setOnErrorActions] = useState<ActRow[]>([]);
  const [editorMode, setEditorMode] = useState<"simple" | "advanced">("simple");
  const [flow, setFlow] = useState<FlowNode[]>([]);
  const [variablesJson, setVariablesJson] = useState("{}");
  const [concurrency, setConcurrency] = useState<"skip" | "parallel">("skip");
  const [maxRuntimeMs, setMaxRuntimeMs] = useState(600_000);
  const [maxSteps, setMaxSteps] = useState(500);

  // dil değişince varsayılan isim/bildirim (form boşken)
  useEffect(() => {
    if (!editingId) {
      setName((n) =>
        n === "Yeni kural" || n === "New rule" || n === "rule" || !n ? t("automations.defaultName") : n
      );
      setActions((acts) =>
        acts.length === 1 && acts[0]?.type === "panel_notify" && (acts[0].message === "kural tetiklendi" || acts[0].message === "Rule triggered" || acts[0].message === "rule" || acts[0].message === "kural")
          ? [emptyAct()]
          : acts
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);

  const botList = Object.values(bots);
  const catalogVersion = useMemo(() => {
    if (botIds !== "all" && botIds) {
      const b = bots[botIds];
      const srv = servers.find((s) => s.id === b?.config.serverId);
      return srv?.version ?? "auto";
    }
    return servers[0]?.version ?? "auto";
  }, [botIds, bots, servers]);

  const load = async () => {
    const [list, m] = await Promise.all([
      api.get<Rule[]>("/api/rules"),
      api.get<Meta>("/api/rules/meta").catch(() => null)
    ]);
    setRules(list);
    if (m) setMeta(m);
  };

  useEffect(() => {
    void load().catch(() => {});
  }, []);

  const triggers = meta?.triggers ?? [
    { type: "chat", label: "chat", fields: [] },
    { type: "item_gained", label: "item_gained", fields: [] },
    { type: "item_count", label: "item_count", fields: [] },
    { type: "attacked", label: "attacked", fields: [] }
  ];
  const actionMeta = meta?.actions ?? [{ type: "goto", label: "goto", fields: [] }];
  const conditionMeta = meta?.conditions ?? [
    { type: "task_idle", label: "task_idle", fields: [] },
    { type: "online", label: "online", fields: [] }
  ];

  /** Sunucu meta etiketini dil dosyasından çöz (yoksa fallback) */
  const metaLabel = (kind: "triggers" | "conditions" | "actions", type: string, fallback?: string) => {
    const key = `automations.${kind}.${type}`;
    const translated = t(key);
    return translated === key ? fallback || type : translated;
  };
  const metaHint = (type: string, fallback?: string) => {
    const key = `automations.triggerHints.${type}`;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };
  const catLabel = (cat?: string) => {
    if (!cat) return "";
    const key = `automations.actionCategories.${cat}`;
    const translated = t(key);
    return translated === key ? cat : translated;
  };

  const varsForTrigger: ContextVarDoc[] = meta?.varsByTrigger?.[triggerType] ?? [];
  const varsCommon: ContextVarDoc[] = meta?.varsCommon ?? [
    { name: "error", desc: "ON ERROR message" },
    { name: "failedAction", desc: "failed action type" },
    { name: "branch", desc: "then | else" }
  ];

  const copyVar = (name: string) => {
    const token = `{${name}}`;
    void navigator.clipboard?.writeText(token).then(
      () => toast("info", t("automations.varsCopied", { name: token })),
      () => toast("info", token)
    );
  };

  /** Değişken açıklaması — önce i18n, yoksa sunucu desc */
  const varDesc = (name: string, fallback?: string) => {
    const key = `automations.varDesc.${name}`;
    const translated = t(key);
    return translated === key ? fallback || name : translated;
  };

  const buildPayload = (): Partial<Rule> => {
    const trigger: Record<string, unknown> = { type: triggerType };
    if (triggerType === "chat") {
      trigger.pattern = pattern;
      trigger.match = match;
      trigger.from = from === "list" && player ? [player] : from;
      if (player && from !== "list") trigger.player = player;
      if (match === "command") trigger.commandPrefix = commandPrefix || "!";
    }
    if (triggerType === "attacked") {
      trigger.source = source;
      if (player) trigger.player = player;
    }
    if (triggerType === "player_nearby") {
      trigger.radius = radius;
      if (player) trigger.player = player;
      if (from === "authorized") trigger.from = "authorized";
    }
    if (triggerType === "player_far" || triggerType === "follow_out_of_range") {
      trigger.radius = radius;
      if (player) trigger.player = player;
    }
    if (triggerType === "health_below" || triggerType === "food_below") {
      trigger.threshold = threshold;
    }
    if (triggerType === "interval") trigger.everyMs = everyMs;
    if (triggerType === "clock") {
      trigger.at = at;
      if (days.length) trigger.days = days;
    }
    if (triggerType === "item_count") {
      trigger.item = item;
      trigger.comparison = comparison;
      trigger.threshold = threshold;
    }
    if (triggerType === "item_gained") {
      if (item) trigger.item = item;
      trigger.threshold = threshold || 1;
    }
    if (triggerType === "window_opened" && pattern.trim()) trigger.pattern = pattern.trim();
    if (triggerType === "task_done" || triggerType === "task_failed") {
      if (taskType) trigger.taskType = taskType;
    }

    const conds = conditions.map((c) => {
      const o: Record<string, unknown> = { type: c.type };
      if (c.item) o.item = c.item;
      if (c.threshold != null) o.threshold = c.threshold;
      if (c.player) o.player = c.player;
      if (c.radius != null) o.radius = c.radius;
      if (c.comparison) o.comparison = c.comparison;
      if (c.dimension) o.dimension = c.dimension;
      if (c.taskType) o.taskType = c.taskType;
      if (c.value) o.value = c.value;
      if (c.match) o.match = c.match;
      // task_is: value alanından da taskType doldur (kullanıcı hangisini yazarsa)
      if (c.type === "task_is") {
        const v = (c.taskType || c.value || "").trim();
        if (v) {
          o.taskType = v;
          o.value = v;
        }
        if (!o.match) o.match = "eq";
      }
      if (c.type === "task_label_is" || c.type === "combat_mode_is" || c.type === "status_is") {
        const v = (c.value || c.taskType || "").trim();
        if (v) o.value = v;
        if (!o.match) o.match = c.type === "task_label_is" ? "contains" : "eq";
      }
      if (c.type === "follow_player_is") {
        const v = (c.player || c.value || "").trim();
        if (v) {
          o.player = v;
          o.value = v;
        }
        if (!o.match) o.match = "eq";
      }
      return o;
    });

    const mapActs = (list: ActRow[]) =>
      list.map((a) => {
        const o: Record<string, unknown> = Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined && v !== ""));
        if (a.player != null && a.player !== "") o.player = a.player;
        if (a.text != null) o.text = a.text;
        if (a.message != null) o.message = a.message;
        if (a.level != null) o.level = a.level;
        if (a.item != null && a.item !== "") o.item = a.item;
        if (a.block != null && a.block !== "") o.block = a.block;
        if (a.ore != null) o.ore = a.ore;
        if (a.count != null && a.count !== "") o.count = a.count;
        if (a.countMode != null) o.countMode = a.countMode;
        if (a.radius != null) o.radius = a.radius;
        if (a.distance != null) o.distance = a.distance;
        if (a.mode != null) o.mode = a.mode;
        if (a.filter != null) o.filter = a.filter;
        if (a.seconds != null) o.seconds = a.seconds;
        if (a.waypoint != null) o.waypoint = a.waypoint;
        if (a.to != null && a.to !== "") o.to = a.to;
        return o;
      });

    const acts = mapActs(actions);
    let variables: Record<string, string | number | boolean | null> = {};
    if (editorMode === "advanced") {
      const parsed = JSON.parse(variablesJson || "{}");
      if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
        throw new Error(t("automations.advanced.variablesObjectError"));
      }
      variables = parsed as Record<string, string | number | boolean | null>;
    }

    return {
      name,
      enabled: ruleEnabled,
      botIds: botIds === "all" ? "all" : [botIds],
      trigger,
      conditions: conds,
      actions: acts.length ? acts : [{ type: "panel_notify", message: t("automations.defaultNotify"), level: "info" }],
      elseActions: mapActs(elseActions),
      onErrorActions: mapActs(onErrorActions),
      flow: editorMode === "advanced" ? flow : null,
      variables: editorMode === "advanced" ? variables : {},
      runPolicy:
        editorMode === "advanced"
          ? { concurrency, maxRuntimeMs, maxSteps }
          : { concurrency: "skip", maxRuntimeMs: 600_000, maxSteps: 500 },
      cooldownMs,
      maxTriggersPerMinute: maxPerMin
    };
  };

  const resetForm = () => {
    setEditingId(null);
    setTried(null);
    setOpened(null);
    setRuleEnabled(true);
    setName(t("automations.defaultName"));
    setBotIds("all");
    setCooldownMs(3000);
    setMaxPerMin(10);
    setTriggerType("chat");
    setPattern(t("automations.starters.comeWord"));
    setMatch("command");
    setFrom("authorized");
    setPlayer("");
    setCommandPrefix("!");
    setThreshold(10);
    setEveryMs(60_000);
    setRadius(16);
    setSource("all");
    setItem("oak_log");
    setComparison("lt");
    setTaskType("");
    setConditions([]);
    setActions([emptyAct()]);
    setElseActions([]);
    setOnErrorActions([]);
    setEditorMode("simple");
    setFlow([]);
    setVariablesJson("{}");
    setConcurrency("skip");
    setMaxRuntimeMs(600_000);
    setMaxSteps(500);
  };

  const parseActs = (raw: Array<Record<string, unknown>> | undefined): ActRow[] =>
    (raw ?? []).map((a) => ({
      ...a,
      type: String(a.type ?? "panel_notify"),
      player: a.player != null ? String(a.player) : undefined,
      text: a.text != null ? String(a.text) : undefined,
      message: a.message != null ? String(a.message) : undefined,
      level: a.level != null ? String(a.level) : undefined,
      item: a.item != null ? String(a.item) : undefined,
      block: a.block != null ? String(a.block) : undefined,
      ore: a.ore != null ? String(a.ore) : undefined,
      count: a.count as number | string | undefined,
      countMode: a.countMode === "target" ? "target" : a.countMode === "add" ? "add" : undefined,
      radius: a.radius != null ? Number(a.radius) : undefined,
      distance: a.distance != null ? Number(a.distance) : undefined,
      mode: a.mode != null ? String(a.mode) : undefined,
      filter: a.filter != null ? String(a.filter) : undefined,
      seconds: a.seconds != null ? Number(a.seconds) : undefined,
      waypoint: a.waypoint != null ? String(a.waypoint) : undefined,
      to: a.to != null ? String(a.to) : undefined
    }));

  /** Mevcut kuralı forma yükle — düzenle */
  const loadRuleIntoForm = (r: Partial<Rule>) => {
    setEditingId(r.id ?? null);
    setTried(null);
    setOpened(null);
    setView("edit");
    setName(r.name || t("automations.defaultNameShort"));
    setRuleEnabled(r.enabled !== false);
    setBotIds(r.botIds === "all" || !r.botIds?.length ? "all" : Array.isArray(r.botIds) ? r.botIds[0]! : "all");
    setCooldownMs(r.cooldownMs ?? 3000);
    setMaxPerMin(r.maxTriggersPerMinute ?? 10);

    const tr = (r.trigger ?? {}) as Record<string, unknown>;
    setTriggerType(String(tr.type ?? "chat"));
    setPattern(String(tr.pattern ?? ""));
    setMatch(String(tr.match ?? "contains"));
    const fr = tr.from;
    if (Array.isArray(fr)) {
      setFrom("list");
      setPlayer(String(fr[0] ?? tr.player ?? ""));
    } else {
      setFrom(String(fr ?? "authorized"));
      setPlayer(String(tr.player ?? ""));
    }
    setCommandPrefix(String(tr.commandPrefix ?? "!"));
    setThreshold(Number(tr.threshold ?? 10));
    setEveryMs(Number(tr.everyMs ?? 60_000));
    setAt(String(tr.at ?? "08:00"));
    setDays(Array.isArray(tr.days) ? tr.days.map(Number) : []);
    setRadius(Number(tr.radius ?? 16));
    setSource(String(tr.source ?? "all"));
    setItem(String(tr.item ?? "oak_log"));
    setComparison(String(tr.comparison ?? "lt"));
    setTaskType(String(tr.taskType ?? ""));

    setConditions(
      (r.conditions ?? []).map((c) => ({
        type: String(c.type ?? "task_idle"),
        item: c.item != null ? String(c.item) : undefined,
        threshold: c.threshold != null ? Number(c.threshold) : undefined,
        player: c.player != null ? String(c.player) : undefined,
        radius: c.radius != null ? Number(c.radius) : undefined,
        comparison: c.comparison != null ? String(c.comparison) : undefined,
        dimension: c.dimension != null ? String(c.dimension) : undefined,
        taskType: c.taskType != null ? String(c.taskType) : undefined,
        value: c.value != null ? String(c.value) : c.taskType != null ? String(c.taskType) : undefined,
        match: c.match != null ? String(c.match) : undefined
      }))
    );

    const acts = parseActs(r.actions as Array<Record<string, unknown>>);
    setActions(acts.length ? acts : [emptyAct()]);
    setElseActions(parseActs(r.elseActions as Array<Record<string, unknown>> | undefined));
    setOnErrorActions(parseActs(r.onErrorActions as Array<Record<string, unknown>> | undefined));
    const advancedFlow = Array.isArray(r.flow) ? r.flow : [];
    setEditorMode(advancedFlow.length > 0 ? "advanced" : "simple");
    setFlow(advancedFlow);
    setVariablesJson(JSON.stringify(r.variables ?? {}, null, 2));
    setConcurrency(r.runPolicy?.concurrency ?? "skip");
    setMaxRuntimeMs(r.runPolicy?.maxRuntimeMs ?? 600_000);
    setMaxSteps(r.runPolicy?.maxSteps ?? 500);
  };

  const save = async () => {
    try {
      const payload = buildPayload();
      if (editingId) {
        await api.patch(`/api/rules/${editingId}`, payload);
        toast("success", t("automations.ruleUpdated"));
      } else {
        await api.post("/api/rules", payload);
        toast("success", t("automations.ruleCreated"));
      }
      await load();
      resetForm();
      setView("list");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const toggle = async (r: Rule) => {
    await api.patch(`/api/rules/${r.id}`, { enabled: !r.enabled });
    await load();
  };

  const remove = async (r: Rule) => {
    if (!confirm(t("automations.deleteConfirm", { name: r.name }))) return;
    await api.del(`/api/rules/${r.id}`);
    await load();
  };

  /** The payload, or null while something in the form cannot be read (JSON of the variables). */
  const draft = (() => {
    try {
      return buildPayload();
    } catch {
      return null;
    }
  })();
  const written = JSON.stringify(draft);
  // the first look at a freshly opened form is what it is compared with
  useEffect(() => {
    if (view === "edit" && opened === null) setOpened(written);
  }, [view, opened, written]);
  const leave = () => {
    if (opened !== null && opened !== written && !confirm(t("automations.leaveConfirm"))) return;
    resetForm();
    setView("list");
  };
  const newFrom = (rule: Partial<Rule>) => loadRuleIntoForm({ ...rule, id: undefined });

  /** The bot a try looks at: one the rule is for, better one that is in the game. */
  const tryBot = (ids: string[] | "all") => {
    const list = ids === "all" ? Object.keys(bots) : ids.filter((id) => bots[id]);
    return list.find((id) => bots[id]?.status === "online") ?? list[0];
  };
  const tryOut = async (path: string, ids: string[] | "all", rule?: Partial<Rule>): Promise<RuleRun | null> => {
    const botId = tryBot(ids);
    if (!botId) {
      toast("error", t("automations.testNeedBot"));
      return null;
    }
    try {
      return (await api.post<{ run: RuleRun }>(path, { botId, rule })).run;
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      return null;
    }
  };
  const label = (kind: "triggers" | "conditions" | "actions", type: string) => metaLabel(kind, type);

  const updateCond = (i: number, patch: Partial<CondRow>) =>
    setConditions((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const updateAct = (i: number, patch: Partial<ActRow>) =>
    setActions((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const updateElse = (i: number, patch: Partial<ActRow>) =>
    setElseActions((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const updateOnError = (i: number, patch: Partial<ActRow>) =>
    setOnErrorActions((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const enableAdvancedMode = () => {
    if (flow.length === 0) {
      setFlow(
        legacyRuleToFlow(
          conditions.map((condition) => ({ ...condition })) as Array<Record<string, unknown> & { type: string }>,
          actions.map((action) => ({ ...action })) as Array<Record<string, unknown> & { type: string }>,
          elseActions.map((action) => ({ ...action })) as Array<Record<string, unknown> & { type: string }>
        )
      );
    }
    setEditorMode("advanced");
  };

  const numField = (text: string, value: number | string, onValue: (v: string) => void) => (
    <label className="flex flex-col gap-0.5 text-xs">
      <span className="text-zinc-400">{text}</span>
      <input value={value} onChange={(e) => onValue(e.target.value)} className={`${fieldCls} w-24`} />
    </label>
  );
  /** Tek satır aksiyon editörü (THEN / ELSE / ON ERROR) */
  const renderActRow = (
    a: ActRow,
    i: number,
    onPatch: (i: number, p: Partial<ActRow>) => void,
    onRemove: () => void
  ) => (
    <div key={i} className="flex flex-wrap items-end gap-2 rounded border border-zinc-800/80 bg-zinc-950/40 p-2">
      <span className="self-center text-xs text-zinc-400">{i + 1}.</span>
      <label className="flex min-w-[11rem] flex-col gap-0.5 text-xs">
        <span className="text-zinc-400">{t("automations.actionLabel")}</span>
        <ActionTypeSelect
          value={a.type}
          actions={actionMeta}
          name={(m) => metaLabel("actions", m.type, m.label)}
          category={catLabel}
          onChange={(nextType) => {
            onPatch(i, {
              ...Object.fromEntries(Object.keys(a).filter((k) => !ACT_FIELDS.has(k)).map((k) => [k, undefined])),
              type: nextType,
              count: OWN_COUNT[nextType] ?? (a.type in OWN_COUNT ? undefined : a.count),
              countMode: ["collect", "collect_item", "mine"].includes(nextType) ? "add" : a.countMode,
              dropMode: nextType === "drop_items" ? "count" : a.dropMode,
              match: nextType === "drop_items" ? "exact" : a.match,
              respectKeepItems: nextType === "drop_items" ? true : a.respectKeepItems,
              failIfMissing: nextType === "drop_items" ? false : a.failIfMissing,
              requireCount: nextType === "drop_items" ? false : a.requireCount
            });
          }}
          className={fieldCls}
        />
      </label>
      {["follow", "attack", "protect", "social-follow", "social-attack", "unfollow"].includes(a.type) && (
        <input
          value={a.player ?? (a.type === "unfollow" ? "" : "{player}")}
          onChange={(e) => onPatch(i, { player: e.target.value })}
          placeholder={a.type === "unfollow" ? t("automations.phUnfollow") : t("automations.phPlayerArg")}
          className={`${fieldCls} w-36`}
        />
      )}
      {a.type === "send_chat" && (
        <input
          value={a.text ?? ""}
          onChange={(e) => onPatch(i, { text: e.target.value })}
          placeholder={t("automations.phMessageError")}
          className={`${fieldCls} min-w-[12rem] flex-1`}
        />
      )}
      {["panel_notify", "discord_notify", "tell_assistant"].includes(a.type) && (
        <input
          value={a.message ?? ""}
          onChange={(e) => onPatch(i, { message: e.target.value })}
          placeholder={t("automations.phNotifyError")}
          className={`${fieldCls} min-w-[12rem] flex-1`}
        />
      )}
      {(a.type === "report_status" || a.type === "bot_status" || a.type === "durum-raporu") && (
        <>
          <input
            value={a.message ?? ""}
            onChange={(e) => onPatch(i, { message: e.target.value })}
            placeholder={t("automations.phReportStatus")}
            className={`${fieldCls} min-w-[14rem] flex-1`}
          />
          <select
            value={a.to ?? "panel"}
            onChange={(e) => onPatch(i, { to: e.target.value })}
            className={`${fieldCls} w-28`}
            title={t("automations.reportStatusTo")}
          >
            <option value="panel">{t("automations.reportToPanel")}</option>
            <option value="chat">{t("automations.reportToChat")}</option>
            <option value="both">{t("automations.reportToBoth")}</option>
          </select>
        </>
      )}
      {["collect", "collect_item", "craft", "withdraw", "mine"].includes(a.type) && (
        <>
          {a.type === "mine" ? (
            <ItemPicker
              version={catalogVersion}
              kind="ores"
              value={String(a.ore ?? "iron")}
              onChange={(n) => onPatch(i, { ore: n.replace(/_ore$/, "") })}
            />
          ) : (
            <ItemPicker
              version={catalogVersion}
              kind="items"
              value={String(a.item ?? a.block ?? "oak_log")}
              onChange={(n) => onPatch(i, { item: n, block: n })}
            />
          )}
          <input
            value={a.count ?? 16}
            onChange={(e) => onPatch(i, { count: e.target.value })}
            placeholder={t("automations.phCount")}
            className={`${fieldCls} w-24`}
          />
          {["collect", "collect_item", "mine"].includes(a.type) && (
            <label className="flex min-w-[11rem] flex-col gap-0.5 text-xs">
              <span className="text-zinc-400">{t("automations.countModeLabel")}</span>
              <select
                value={a.countMode ?? "add"}
                onChange={(e) => onPatch(i, { countMode: e.target.value as "add" | "target" })}
                className={fieldCls}
              >
                <option value="add">{t("automations.countModeAdd")}</option>
                <option value="target">{t("automations.countModeTarget")}</option>
              </select>
            </label>
          )}
        </>
      )}
      {["clear-mobs", "hunt", "collect_drops"].includes(a.type) && (
        <input
          type="number"
          value={a.radius ?? 16}
          onChange={(e) => onPatch(i, { radius: Number(e.target.value) })}
          className={`${fieldCls} w-20`}
        />
      )}
      {a.type === "fishing" && (
        <>
          <label className="flex flex-col gap-0.5 text-xs">
            <span className="text-zinc-400">{t("gatherCraft.fishCount")}</span>
            <input value={a.count ?? 0} onChange={(e) => onPatch(i, { count: e.target.value })} className={`${fieldCls} w-24`} />
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 self-center text-xs text-zinc-300">
            <input type="checkbox" checked={a.deposit !== false} onChange={(e) => onPatch(i, { deposit: e.target.checked })} />
            {t("gatherCraft.fishDeposit")}
          </label>
        </>
      )}
      {a.type === "breed" && (
        <>
          <select value={a.animal ?? ""} onChange={(e) => onPatch(i, { animal: e.target.value })} aria-label={t("village.animal")} className={fieldCls}>
            <option value="">{t("village.anyAnimal")}</option>
            {ANIMALS.map((n) => (
              <option key={n} value={n}>
                {t(`village.animals.${n}`)}
              </option>
            ))}
          </select>
          {numField(t("village.pairs"), a.count ?? 0, (v) => onPatch(i, { count: v }))}
          {numField(t("village.limit"), a.limit ?? 24, (v) => onPatch(i, { limit: v }))}
        </>
      )}
      {a.type === "trade" && (
        <>
          <div className="flex min-w-[10rem] flex-col gap-0.5 text-xs">
            <span className="text-zinc-400">{t("village.get")}</span>
            <ItemPicker version={catalogVersion} kind="items" clearable value={a.get ?? ""} onChange={(n) => onPatch(i, { get: n })} />
          </div>
          <div className="flex min-w-[10rem] flex-col gap-0.5 text-xs">
            <span className="text-zinc-400">{t("village.give")}</span>
            <ItemPicker version={catalogVersion} kind="items" clearable value={a.give ?? ""} onChange={(n) => onPatch(i, { give: n })} />
          </div>
          {numField(t("village.times"), a.count ?? 1, (v) => onPatch(i, { count: v }))}
          {numField(t("village.maxPrice"), a.maxPrice ?? 0, (v) => onPatch(i, { maxPrice: v }))}
        </>
      )}
      {a.type === "enchant" && (
        <>
          <div className="flex min-w-[10rem] flex-col gap-0.5 text-xs">
            <span className="text-zinc-400">{t("village.enchantItem")}</span>
            <ItemPicker version={catalogVersion} kind="items" value={a.item ?? ""} onChange={(n) => onPatch(i, { item: n })} />
          </div>
          {numField(t("village.minLevel"), a.minLevel ?? 0, (v) => onPatch(i, { minLevel: v }))}
        </>
      )}
      {a.type === "dig-area" &&
        (["x1", "y1", "z1", "x2", "y2", "z2"] as const).map((k) => (
          <Fragment key={k}>{numField(`${t(k.endsWith("1") ? "area.from" : "area.to")} ${k[0]!.toUpperCase()}`, a[k] ?? "", (v) => onPatch(i, { [k]: v }))}</Fragment>
        ))}
      {a.type === "wait" && (
        <input
          type="number"
          value={a.seconds ?? 1}
          onChange={(e) => onPatch(i, { seconds: Number(e.target.value) })}
          className={`${fieldCls} w-20`}
        />
      )}
      {a.type === "drop_items" && (
        <>
          <ItemPicker
            version={catalogVersion}
            kind="items"
            value={String(a.item ?? "cobblestone")}
            onChange={(n) => onPatch(i, { item: n })}
          />
          <label className="flex min-w-[9rem] flex-col gap-0.5 text-xs">
            <span className="text-zinc-400">{t("automations.dropModeLabel")}</span>
            <select
              value={a.dropMode ?? "count"}
              onChange={(e) => onPatch(i, { dropMode: e.target.value as "count" | "all" | "keep" })}
              className={fieldCls}
            >
              <option value="count">{t("automations.dropModeCount")}</option>
              <option value="all">{t("automations.dropModeAll")}</option>
              <option value="keep">{t("automations.dropModeKeep")}</option>
            </select>
          </label>
          {(a.dropMode ?? "count") !== "all" && (
            <input
              min={0}
              type="number"
              value={a.count ?? 1}
              onChange={(e) => onPatch(i, { count: e.target.value })}
              placeholder={t("automations.phCountArg")}
              className={`${fieldCls} w-24`}
            />
          )}
          <label className="flex min-w-[9rem] flex-col gap-0.5 text-xs">
            <span className="text-zinc-400">{t("automations.dropMatchLabel")}</span>
            <select
              value={a.match ?? "exact"}
              onChange={(e) => onPatch(i, { match: e.target.value as "exact" | "contains" })}
              className={fieldCls}
            >
              <option value="exact">{t("automations.dropMatchExact")}</option>
              <option value="contains">{t("automations.dropMatchContains")}</option>
            </select>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/60 px-2 py-2 text-xs text-zinc-400">
            <input
              type="checkbox"
              checked={a.respectKeepItems !== false}
              onChange={(e) => onPatch(i, { respectKeepItems: e.target.checked })}
            />
            {t("automations.dropRespectKeep")}
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/60 px-2 py-2 text-xs text-zinc-400">
            <input
              type="checkbox"
              checked={a.failIfMissing === true}
              onChange={(e) => onPatch(i, { failIfMissing: e.target.checked })}
            />
            {t("automations.dropFailIfMissing")}
          </label>
          {(a.dropMode ?? "count") === "count" && (
            <label className="flex cursor-pointer items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/60 px-2 py-2 text-xs text-zinc-400">
              <input
                type="checkbox"
                checked={a.requireCount === true}
                onChange={(e) => onPatch(i, { requireCount: e.target.checked })}
              />
              {t("automations.dropRequireCount")}
            </label>
          )}
        </>
      )}
      <MoreActionFields action={a} patch={(p) => onPatch(i, p as Partial<ActRow>)} t={t} fieldCls={fieldCls} />
      <GuiActionFields action={a} patch={(p) => onPatch(i, p as Partial<ActRow>)} t={t} fieldCls={fieldCls} />
      <button type="button" onClick={onRemove} aria-label={t("automations.delete")} className="ml-auto self-center rounded p-1.5 text-zinc-400 hover:bg-red-950/40 hover:text-red-300">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  const chip = (v: ContextVarDoc) => (
    <button
      key={v.name}
      type="button"
      title={`${varDesc(v.name, v.desc)} · ${t("automations.varsClick")}`}
      onClick={() => copyVar(v.name)}
      className="mono rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-xs text-zinc-200 hover:border-indigo-500"
    >{`{${v.name}}`}</button>
  );
  const summary = draft && sayRule(draft as Rule, t, label);
  const exportRules = async () => {
    const template = await api.get("/api/rules/export");
    const blob = new Blob([JSON.stringify(template, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "caya-rules.json";
    link.click();
  };
  const importRules = async (file: File) => {
    if (file.size > 256_000) return toast("error", t("ops.templateTooBig"));
    try {
      const template = JSON.parse(await file.text());
      const preview = await api.post<{ warnings?: string[] }>("/api/rules/import", { template, apply: false });
      const warning = preview.warnings?.length ? `\n${preview.warnings.join("\n")}` : "";
      if (!confirm(`${t("ops.importConfirm")}${warning}`)) return;
      await api.post("/api/rules/import", { template, apply: true });
      await load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <PageHead title={t("automations.title")} badge={t("automations.rulesCount", { n: rules.length })} hint={view === "list" ? t("automations.hint") : undefined}>
        {view === "list" ? (
          <>
            <button type="button" onClick={() => void exportRules()} className={btn.plain}>
              <Download className="h-4 w-4" aria-hidden="true" /> {t("ops.exportRules")}
            </button>
            <label className={`cursor-pointer ${btn.plain}`}>
              <Upload className="h-4 w-4" aria-hidden="true" /> {t("ops.importRules")}
              <input
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void importRules(file);
                }}
              />
            </label>
            <button
              type="button"
              onClick={() => {
                resetForm();
                setView("start");
              }}
              className={btn.primary}
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> {t("automations.newRule")}
            </button>
          </>
        ) : (
          <button type="button" onClick={leave} className={btn.plain}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t("automations.allRules")}
          </button>
        )}
      </PageHead>

      {view === "start" && (
        <section className="flex flex-col gap-3">
          <p className="text-sm text-zinc-300">{t("automations.startWith")}</p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <button
              type="button"
              onClick={() => {
                resetForm();
                setView("edit");
              }}
              className="flex min-w-0 items-start gap-3 rounded-xl border border-dashed border-zinc-700 p-4 text-left hover:border-indigo-500 hover:bg-zinc-900"
            >
              <BLANK_ICON className="mt-0.5 h-5 w-5 shrink-0 text-indigo-300" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-zinc-100">{t("automations.starters.blank")}</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-zinc-400">{t("automations.starters.blankHint")}</span>
              </span>
            </button>
            {STARTERS.map((s) => {
              const rule = s.rule(t);
              const said = sayRule(rule, t, label);
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => newFrom({ ...rule, name: t(`automations.starters.${s.id}`), cooldownMs: s.cooldownMs, botIds: "all" } as Partial<Rule>)}
                  className="flex min-w-0 items-start gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-left hover:border-indigo-500 hover:bg-zinc-900"
                >
                  <s.icon className="mt-0.5 h-5 w-5 shrink-0 text-indigo-300" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-zinc-100">{t(`automations.starters.${s.id}`)}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-zinc-400">
                      {said.when}
                      {said.only && ` · ${t("automations.say.onlyIf", { what: said.only })}`}
                      {" → "}
                      <span className="text-zinc-300">{said.then}</span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* ── WHEN → IF → THEN builder (oluştur / düzenle) ── */}
      {view === "edit" && (
        <section
          className="flex min-w-0 flex-col gap-3"
        >
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-zinc-100">{editingId ? t("automations.editRule") : t("automations.createRule")}</h2>
            <div className="flex rounded-lg bg-zinc-900 p-0.5" role="group" aria-label={t("automations.advanced.editorMode")} title={t("automations.advanced.modeHint")}>
              {(["simple", "advanced"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={editorMode === mode}
                  onClick={() => (mode === "advanced" ? enableAdvancedMode() : setEditorMode("simple"))}
                  className={`rounded-md px-2.5 py-1 text-xs ${editorMode === mode ? "bg-indigo-600/40 text-indigo-100" : "text-zinc-400 hover:text-zinc-200"}`}
                >
                  {t(`automations.advanced.${mode}Mode`)}
                </button>
              ))}
            </div>
            <label
              className={`ml-auto flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1 select-none ${
                ruleEnabled
                  ? "border-emerald-800/50 bg-emerald-950/30 text-emerald-200"
                  : "border-zinc-700 bg-zinc-900 text-zinc-400"
              }`}
            >
              <input
                type="checkbox"
                checked={ruleEnabled}
                onChange={(e) => setRuleEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-600 text-emerald-500 focus:ring-emerald-600"
              />
              <span className="text-xs font-medium">
                {ruleEnabled ? t("automations.enabledActive") : t("automations.disabled")}
              </span>
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-sm">
              <span className="text-zinc-400">{t("automations.ruleName")}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} className={fieldCls} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-zinc-400">{t("automations.bot")}</span>
              <select value={botIds} onChange={(e) => setBotIds(e.target.value)} className={fieldCls}>
                <option value="all">{t("automations.botAll")}</option>
                {botList.map((b) => (
                  <option key={b.config.id} value={b.config.id}>
                    {b.config.username}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* the rule in words, as it stands */}
          <p className="rounded-lg border border-indigo-900/60 bg-indigo-950/20 px-3 py-2.5 text-sm leading-relaxed text-zinc-200" aria-live="polite">
            {summary ? (
              <>
                {summary.when}
                {summary.only && <span className="text-zinc-400">, {t("automations.say.onlyIf", { what: summary.only })}</span>}
                <span className="text-indigo-300"> → </span>
                {summary.then}
                {summary.otherwise && <span className="text-zinc-400"> · {t("automations.say.otherwise", { what: summary.otherwise })}</span>}
              </>
            ) : (
              t("automations.advanced.variablesObjectError")
            )}
          </p>

          {/* WHEN */}
          <div className={cardClass}>
            <StepTitle n={1} title={t("automations.when")} hint={t("automations.whenHint")} />
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-zinc-400">{t("automations.triggerType")}</span>
                <select value={triggerType} onChange={(e) => setTriggerType(e.target.value)} className={fieldCls}>
                  {triggers.map((tr) => (
                    <option key={tr.type} value={tr.type} title={metaHint(tr.type, tr.hint)}>
                      {metaLabel("triggers", tr.type, tr.label)}
                    </option>
                  ))}
                </select>
              </label>

              {triggerType === "chat" && (
                <>
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-zinc-400">{t("automations.pattern")}</span>
                    <input
                      value={pattern}
                      onChange={(e) => setPattern(e.target.value)}
                      placeholder={t("automations.phPattern")}
                      className={fieldCls}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-zinc-400">{t("automations.match")}</span>
                    <select value={match} onChange={(e) => setMatch(e.target.value)} className={fieldCls}>
                      <option value="command">{t("automations.matchCommand")}</option>
                      <option value="startsWith">{t("automations.matchStartsWith")}</option>
                      <option value="contains">{t("automations.matchContains")}</option>
                      <option value="exact">{t("automations.matchExact")}</option>
                      <option value="regex">{t("automations.matchRegex")}</option>
                    </select>
                  </label>
                  {match === "command" && (
                    <label className="flex flex-col gap-1 text-sm sm:col-span-2 lg:col-span-1">
                      <span className="text-zinc-400">{t("automations.commandPrefix")}</span>
                      <input
                        value={commandPrefix}
                        onChange={(e) => setCommandPrefix(e.target.value)}
                        placeholder="!"
                        className={fieldCls}
                      />
                      <span className="text-xs leading-relaxed text-zinc-400">
                        {t("automations.commandPrefixHint")}
                      </span>
                      {commandPrefix.trim() === "/" && (
                        <span className="text-xs leading-relaxed text-amber-400/90">
                          {t("automations.commandSlashWarning")}
                        </span>
                      )}
                    </label>
                  )}
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-zinc-400">{t("automations.from")}</span>
                    <select value={from} onChange={(e) => setFrom(e.target.value)} className={fieldCls}>
                      <option value="authorized">{t("automations.fromAuthorized")}</option>
                      <option value="anyone">{t("automations.fromAnyone")}</option>
                      <option value="list">{t("automations.fromList")}</option>
                    </select>
                  </label>
                </>
              )}

              {(triggerType === "chat" ||
                triggerType === "attacked" ||
                triggerType === "player_nearby" ||
                triggerType === "player_far" ||
                from === "list") && (
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-zinc-400">
                    {triggerType === "player_far"
                      ? t("automations.playerFarHint")
                      : t("automations.specificPlayer")}
                  </span>
                  <input
                    value={player}
                    onChange={(e) => setPlayer(e.target.value)}
                    placeholder={
                      triggerType === "player_far"
                        ? t("automations.playerFarPlaceholder")
                        : t("automations.phOptionalName")
                    }
                    className={fieldCls}
                  />
                </label>
              )}

              {triggerType === "attacked" && (
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-zinc-400">{t("automations.source")}</span>
                  <select value={source} onChange={(e) => setSource(e.target.value)} className={fieldCls}>
                    <option value="all">{t("automations.sourceAll")}</option>
                    <option value="player">{t("automations.sourcePlayer")}</option>
                    <option value="mob">{t("automations.sourceMob")}</option>
                  </select>
                </label>
              )}

              {(triggerType === "item_count" || triggerType === "item_gained") && (
                <>
                  <div className="flex flex-col gap-1 text-sm">
                    <span className="text-zinc-400">
                      {triggerType === "item_gained" ? t("automations.itemAny") : t("automations.item")}
                    </span>
                    <ItemPicker version={catalogVersion} kind="items" value={item} onChange={setItem} />
                  </div>
                  {triggerType === "item_count" && (
                    <label className="flex flex-col gap-1 text-sm">
                      <span className="text-zinc-400">{t("automations.comparison")}</span>
                      <select value={comparison} onChange={(e) => setComparison(e.target.value)} className={fieldCls}>
                        <option value="lt">&lt;</option>
                        <option value="lte">≤</option>
                        <option value="gt">&gt;</option>
                        <option value="gte">≥</option>
                        <option value="eq">=</option>
                      </select>
                    </label>
                  )}
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-zinc-400">
                      {triggerType === "item_gained" ? t("automations.minGain") : t("automations.threshold")}
                    </span>
                    <input
                      type="number"
                      value={threshold}
                      onChange={(e) => setThreshold(Number(e.target.value))}
                      className={fieldCls}
                    />
                  </label>
                </>
              )}

              {(triggerType === "health_below" || triggerType === "food_below") && (
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-zinc-400">{t("automations.threshold")}</span>
                  <input
                    type="number"
                    value={threshold}
                    onChange={(e) => setThreshold(Number(e.target.value))}
                    className={fieldCls}
                  />
                </label>
              )}

              {triggerType === "clock" && (
                <div className="flex flex-col gap-2 text-sm sm:col-span-2">
                  <label className="flex flex-wrap items-center gap-2">
                    <span className="text-zinc-400">{t("automations.clockAt")}</span>
                    <input type="time" required value={at} onChange={(e) => setAt(e.target.value)} className={fieldCls} />
                    {meta?.utcOffset !== undefined && (
                      <span className="text-xs text-zinc-400">
                        {t("automations.serverTime", { time: new Date(Date.now() + meta.utcOffset * 60_000).toISOString().slice(11, 16) })}
                      </span>
                    )}
                  </label>
                  <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("automations.clockDays")}>
                    {DAYS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={days.includes(d)}
                        onClick={() => setDays((list) => (list.includes(d) ? list.filter((x) => x !== d) : [...list, d]))}
                        className={`rounded-lg px-2.5 py-1.5 text-xs ${days.includes(d) ? "bg-indigo-600 text-white" : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"}`}
                      >
                        {t(`automations.day${d}`)}
                      </button>
                    ))}
                    {days.length === 0 && <span className="ml-1 text-xs text-zinc-400">{t("automations.everyDay")}</span>}
                  </div>
                  <p className="text-xs text-zinc-400">{t("automations.clockHint")}</p>
                </div>
              )}
              {triggerType === "interval" && (
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-zinc-400">{t("automations.everyMs")}</span>
                  <input
                    type="number"
                    min={1}
                    value={everyMs / 1000}
                    onChange={(e) => setEveryMs(Math.max(1, Number(e.target.value) || 0) * 1000)}
                    className={fieldCls}
                  />
                </label>
              )}

              {(triggerType === "player_nearby" ||
                triggerType === "player_far" ||
                triggerType === "follow_out_of_range") && (
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-zinc-400">
                    {triggerType === "player_far" || triggerType === "follow_out_of_range"
                      ? t("automations.farDistance")
                      : t("automations.radius")}
                  </span>
                  <input
                    type="number"
                    value={radius}
                    onChange={(e) => setRadius(Number(e.target.value))}
                    className={fieldCls}
                  />
                </label>
              )}
              {triggerType === "follow_out_of_range" && (
                <p className="sm:col-span-2 text-xs text-zinc-400">{t("automations.followOutHint")}</p>
              )}

              {triggerType === "window_opened" && (
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-zinc-400">{t("automations.gui.windowTitle")}</span>
                  <input
                    value={pattern}
                    onChange={(e) => setPattern(e.target.value)}
                    placeholder={t("automations.gui.phWindowTitle")}
                    className={fieldCls}
                  />
                </label>
              )}

              {(triggerType === "task_done" || triggerType === "task_failed") && (
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-zinc-400">{t("automations.taskType")}</span>
                  <input
                    value={taskType}
                    onChange={(e) => setTaskType(e.target.value)}
                    placeholder={t("automations.phTaskType")}
                    className={fieldCls}
                  />
                </label>
              )}
            </div>
            {match === "command" && triggerType === "chat" && (
              <p className="mt-2 text-xs text-amber-600/90">{t("automations.varsExample")}</p>
            )}

          </div>

          {editorMode === "simple" ? (
            <>
          {/* IF */}
          <div className={cardClass}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <StepTitle n={2} title={t("automations.if")} hint={t("automations.ifHint")} />
              <button
                type="button"
                onClick={() => setConditions((c) => [...c, emptyCond()])}
                className="ml-auto shrink-0 rounded-md bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
              >
                {t("automations.addCondition")}
              </button>
            </div>
            {conditions.length === 0 && (
              <p className="text-xs text-zinc-400 italic">{t("automations.noCondition")}</p>
            )}
            <div className="space-y-2">
              {conditions.map((c, i) => (
                <div key={i} className="flex flex-wrap items-end gap-2 rounded border border-zinc-800/80 bg-zinc-950/40 p-2">
                  <label className="flex min-w-[10rem] flex-col gap-0.5 text-xs">
                    <span className="text-zinc-400">{t("automations.typeLabel")}</span>
                    <select
                      value={c.type}
                      onChange={(e) => updateCond(i, { type: e.target.value })}
                      className={fieldCls}
                    >
                      {conditionMeta.map((m) => (
                        <option key={m.type} value={m.type}>
                          {metaLabel("conditions", m.type, m.label)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(c.type === "has_item" ||
                    c.type === "not_has_item" ||
                    c.type === "item_count") && (
                    <div className="min-w-[10rem] flex-1">
                      <ItemPicker
                        version={catalogVersion}
                        kind="items"
                        value={c.item ?? "stick"}
                        onChange={(n) => updateCond(i, { item: n })}
                      />
                    </div>
                  )}
                  {c.type === "item_count" && (
                    <label className="flex w-24 flex-col gap-0.5 text-xs">
                      <span className="text-zinc-400">{t("automations.comparison")}</span>
                      <select
                        value={c.comparison ?? "gte"}
                        onChange={(e) => updateCond(i, { comparison: e.target.value })}
                        className={fieldCls}
                      >
                        <option value="lt">&lt;</option>
                        <option value="lte">≤</option>
                        <option value="eq">=</option>
                        <option value="gte">≥</option>
                        <option value="gt">&gt;</option>
                      </select>
                    </label>
                  )}
                  {(c.type === "health_below" ||
                    c.type === "health_above" ||
                    c.type === "food_below" ||
                    c.type === "food_above" ||
                    c.type === "item_count") && (
                    <label className="flex w-20 flex-col gap-0.5 text-xs">
                      <span className="text-zinc-400">{t("automations.threshold")}</span>
                      <input
                        type="number"
                        value={c.threshold ?? 10}
                        onChange={(e) => updateCond(i, { threshold: Number(e.target.value) })}
                        className={fieldCls}
                      />
                    </label>
                  )}
                  {(c.type === "player_near" || c.type === "player_far") && (
                    <>
                      <input
                        value={c.player ?? ""}
                        onChange={(e) => updateCond(i, { player: e.target.value })}
                        placeholder={t("automations.phPlayerNear")}
                        className={`${fieldCls} w-32`}
                      />
                      <input
                        type="number"
                        value={c.radius ?? 16}
                        onChange={(e) => updateCond(i, { radius: Number(e.target.value) })}
                        className={`${fieldCls} w-20`}
                        title={t("automations.radius")}
                      />
                    </>
                  )}
                  {c.type === "in_dimension" && (
                    <input
                      value={c.dimension ?? "overworld"}
                      onChange={(e) => updateCond(i, { dimension: e.target.value })}
                      className={`${fieldCls} w-32`}
                    />
                  )}
                  {/* Görev tipi / etiket / mod / status string eşleşmeleri */}
                  {(c.type === "task_is" ||
                    c.type === "task_label_is" ||
                    c.type === "combat_mode_is" ||
                    c.type === "status_is" ||
                    c.type === "follow_player_is") && (
                    <>
                      <label className="flex min-w-[9rem] flex-1 flex-col gap-0.5 text-xs">
                        <span className="text-zinc-400">
                          {c.type === "task_is"
                            ? t("automations.condTaskType")
                            : c.type === "task_label_is"
                              ? t("automations.condTaskLabel")
                              : c.type === "combat_mode_is"
                                ? t("automations.condCombatMode")
                                : c.type === "status_is"
                                  ? t("automations.condBotStatus")
                                  : t("automations.condFollowPlayer")}
                        </span>
                        <input
                          value={
                            c.type === "task_is"
                              ? (c.taskType ?? c.value ?? "")
                              : c.type === "follow_player_is"
                                ? (c.player ?? c.value ?? "")
                                : (c.value ?? c.taskType ?? "")
                          }
                          onChange={(e) => {
                            const v = e.target.value;
                            if (c.type === "task_is") updateCond(i, { taskType: v, value: v });
                            else if (c.type === "follow_player_is") updateCond(i, { player: v, value: v });
                            else updateCond(i, { value: v });
                          }}
                          placeholder={
                            c.type === "task_is"
                              ? t("automations.phCondTaskType")
                              : c.type === "task_label_is"
                                ? t("automations.phCondTaskLabel")
                                : c.type === "combat_mode_is"
                                  ? t("automations.phCondCombatMode")
                                  : c.type === "status_is"
                                    ? t("automations.phCondBotStatus")
                                    : t("automations.phCondFollowPlayer")
                          }
                          className={fieldCls}
                        />
                      </label>
                      <label className="flex w-28 flex-col gap-0.5 text-xs">
                        <span className="text-zinc-400">{t("automations.stringMatch")}</span>
                        <select
                          value={
                            c.match ??
                            (c.type === "task_label_is" ? "contains" : "eq")
                          }
                          onChange={(e) => updateCond(i, { match: e.target.value })}
                          className={fieldCls}
                        >
                          <option value="eq">{t("automations.matchEq")}</option>
                          <option value="neq">{t("automations.matchNeq")}</option>
                          <option value="contains">{t("automations.matchContainsCond")}</option>
                          <option value="startsWith">{t("automations.matchStartsWithCond")}</option>
                          <option value="regex">{t("automations.matchRegexCond")}</option>
                        </select>
                      </label>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setConditions((rows) => rows.filter((_, j) => j !== i))}
                    className="rounded px-2 py-1 text-xs text-red-400 hover:bg-red-950/40"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* THEN */}
          <div className={cardClass}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <StepTitle n={3} title={t("automations.then")} hint={t("automations.thenHint")} />
              <button
                type="button"
                onClick={() => setActions((a) => [...a, emptyAct()])}
                className="ml-auto shrink-0 rounded-md bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
              >
                {t("automations.addAction")}
              </button>
            </div>
            <div className="space-y-2">
              {actions.map((a, i) =>
                renderActRow(a, i, updateAct, () => setActions((rows) => rows.filter((_, j) => j !== i)))
              )}
            </div>
          </div>

          {/* ELSE — only where a condition can fail */}
          {(conditions.length > 0 || elseActions.length > 0) && (
          <div className={cardClass}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <StepTitle n={4} title={t("automations.else")} hint={t("automations.elseHint")} />
              {elseActions.length === 0 ? (
                <button
                  type="button"
                  onClick={() => setElseActions([emptyAct()])}
                  className="ml-auto shrink-0 rounded-md bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                >
                  {t("automations.addElse")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setElseActions([])}
                  className="ml-auto rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400 hover:text-zinc-200"
                >
                  {t("automations.removeElse")}
                </button>
              )}
            </div>
            {elseActions.length === 0 ? (
              <p className="text-xs text-zinc-400 italic">{t("automations.noElse")}</p>
            ) : (
              <div className="space-y-2">
                {elseActions.map((a, i) =>
                  renderActRow(a, i, updateElse, () => setElseActions((rows) => rows.filter((_, j) => j !== i)))
                )}
                {elseActions.length < 3 && (
                  <button
                    type="button"
                    onClick={() => setElseActions((a) => [...a, emptyAct()])}
                    className="text-xs text-violet-400 hover:underline"
                  >
                    {t("automations.addElseAction")}
                  </button>
                )}
              </div>
            )}
          </div>
          )}

            </>
          ) : (
            <AdvancedFlowBuilder
              value={flow}
              onChange={setFlow}
              actionMeta={actionMeta}
              conditionMeta={conditionMeta}
              catalogVersion={catalogVersion}
              t={t}
              metaLabel={(kind, type, fallback) => metaLabel(kind, type, fallback)}
              catLabel={catLabel}
            />
          )}

          {/* what the texts and fields of the steps can name */}
          <div className={cardClass}>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-zinc-400">{t("automations.varsUse")}</span>
              {varsForTrigger.map(chip)}
              {["bot", "task", "health", "position"].filter((n) => varsCommon.some((v) => v.name === n) && !varsForTrigger.some((v) => v.name === n)).map((n) => chip(varsCommon.find((v) => v.name === n)!))}
            </div>
            <Advanced id="rule-help" title={t("automations.varsAll")}>
              <p className="mb-2 max-w-3xl text-xs leading-relaxed text-zinc-400">{t("automations.varsHow")}</p>
              <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2 xl:grid-cols-3">
                {[...varsForTrigger, ...varsCommon.filter((v) => !varsForTrigger.some((o) => o.name === v.name))].map((v) => (
                  <div key={v.name} className="flex min-w-0 items-baseline gap-2">
                    <dt className="shrink-0">{chip(v)}</dt>
                    <dd className="min-w-0 text-zinc-400">{varDesc(v.name, v.desc)}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-3 text-xs text-zinc-300">{t("automations.chainExamplesTitle")}</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-zinc-400">
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <li key={n}>{t(`automations.chainEx${n}`)}</li>
                ))}
                <li>{t("automations.statusRecipe")}</li>
                <li>{t("automations.taskEqualsRecipe")}</li>
              </ul>
            </Advanced>
          </div>

          {/* ON ERROR — tek blok */}
          <div className={cardClass}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <StepTitle n={editorMode === "advanced" ? 2 : conditions.length || elseActions.length ? 5 : 4} title={t("automations.onError")} hint={t("automations.onErrorHint")} />
              {onErrorActions.length === 0 ? (
                <button
                  type="button"
                  onClick={() =>
                    setOnErrorActions([
                      {
                        type: "panel_notify",
                        message: t("automations.errorNotify"),
                        level: "error"
                      }
                    ])
                  }
                  className="ml-auto shrink-0 rounded-md bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                >
                  {t("automations.addOnError")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setOnErrorActions([])}
                  className="ml-auto rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400 hover:text-zinc-200"
                >
                  {t("automations.removeOnError")}
                </button>
              )}
            </div>
            {onErrorActions.length === 0 ? (
              <p className="text-xs text-zinc-400 italic">{t("automations.noOnError")}</p>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-red-400/80">{t("automations.onErrorHint")}</p>
                {onErrorActions.map((a, i) =>
                  renderActRow(a, i, updateOnError, () =>
                    setOnErrorActions((rows) => rows.filter((_, j) => j !== i))
                  )
                )}
                {onErrorActions.length < 3 && (
                  <button
                    type="button"
                    onClick={() => setOnErrorActions((a) => [...a, emptyAct()])}
                    className="text-xs text-red-400 hover:underline"
                  >
                    {t("automations.addErrorAction")}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className={cardClass}>
            <Advanced plain id="rule-limits" title={t("automations.limits")}>
              <div className="flex flex-wrap items-end gap-3">
            <label className="flex w-44 flex-col gap-1 text-sm">
              <span className="text-zinc-400">{t("automations.cooldownMs")}</span>
              <input
                type="number"
                min={0}
                value={cooldownMs / 1000}
                onChange={(e) => setCooldownMs(Math.round((Number(e.target.value) || 0) * 1000))}
                className={fieldCls}
              />
            </label>
            <label className="flex w-44 flex-col gap-1 text-sm">
              <span className="text-zinc-400">{t("automations.maxPerMin")}</span>
              <input
                type="number"
                value={maxPerMin}
                onChange={(e) => setMaxPerMin(Number(e.target.value) || 1)}
                className={fieldCls}
              />
            </label>
              </div>
              {editorMode === "advanced" && (
                <div className="mt-3 grid gap-2 md:grid-cols-3">
                  <label className="flex flex-col gap-1 text-xs text-zinc-400">
                    {t("automations.advanced.concurrency")}
                    <select value={concurrency} onChange={(e) => setConcurrency(e.target.value as "skip" | "parallel")} className={fieldCls}>
                      <option value="skip">{t("automations.advanced.concurrencySkip")}</option>
                      <option value="parallel">{t("automations.advanced.concurrencyParallel")}</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-zinc-400">
                    {t("automations.advanced.maxRuntime")}
                    <input type="number" min={1} value={maxRuntimeMs / 1000} onChange={(e) => setMaxRuntimeMs(Number(e.target.value) * 1000)} className={fieldCls} />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-zinc-400">
                    {t("automations.advanced.maxSteps")}
                    <input type="number" value={maxSteps} onChange={(e) => setMaxSteps(Number(e.target.value))} className={fieldCls} />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-zinc-400 md:col-span-3">
                    {t("automations.advanced.initialVariables")}
                    <textarea
                      value={variablesJson}
                      onChange={(e) => setVariablesJson(e.target.value)}
                      className={`${fieldCls} mono min-h-20`}
                      placeholder={'{"targetCount": 16, "ore": "iron"}'}
                    />
                  </label>
                </div>
              )}
            </Advanced>
          </div>

          {tried && (
            <div ref={(el) => el?.scrollIntoView({ block: "nearest" })} className="scroll-mb-20 rounded-lg border border-indigo-900/60 bg-indigo-950/20 p-3">
              <p className="mb-2 text-xs font-medium text-indigo-200">{t("automations.tried")}</p>
              <RunTrace run={tried} t={t} action={(x) => label("actions", x)} condition={(x) => label("conditions", x)} />
            </div>
          )}

          <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-2 border-t border-zinc-800 bg-zinc-950 px-1 py-3">
            <button type="button" disabled={!draft} onClick={() => void save()} className={btn.primary}>
              {editingId ? t("automations.saveChanges") : t("automations.createRule")}
            </button>
            <button
              type="button"
              disabled={!draft || trying}
              title={t("automations.tryHint")}
              onClick={() => {
                setTrying(true);
                void tryOut("/api/rules/try", draft!.botIds!, draft!)
                  .then((run) => run && setTried(run))
                  .finally(() => setTrying(false));
              }}
              className={btn.plain}
            >
              <FlaskConical className="h-4 w-4" aria-hidden="true" /> {t("automations.try")}
            </button>
            <button type="button" onClick={leave} className={btn.quiet}>
              {t("automations.cancelEdit")}
            </button>
            <span className="hidden text-xs text-zinc-400 lg:inline">{t("automations.tryHint")}</span>
          </div>
        </section>
      )}

      {view === "list" && (
        <RuleList
          rules={rules}
          editing={editingId}
          botName={(id) => bots[id]?.config.username}
          label={label}
          t={t}
          onNew={() => setView("start")}
          onEdit={loadRuleIntoForm}
          onToggle={(r) => void toggle(r)}
          onCopy={(r) => newFrom({ ...r, name: t("automations.copyOf", { name: r.name }) })}
          onRemove={(r) => void remove(r)}
          onTry={(r) => tryOut(`/api/rules/${r.id}/test`, r.botIds)}
          onChanged={() => void load().catch(() => {})}
        />
      )}
    </div>
  );
}
