import { BedDouble, Fish, Footprints, HeartCrack, MessageSquare, Navigation, Package, Plug, Skull, StickyNote, Swords, Sunrise, TreePine, Wheat, type LucideIcon } from "lucide-react";
import type { RuleLike } from "./ruleText";

type T = (key: string) => string;
export interface Starter {
  id: string;
  icon: LucideIcon;
  cooldownMs: number;
  rule: (t: T) => RuleLike;
}
const idle = { type: "task_idle" };

/** Rules to begin with. They are only put into the form: nothing is saved before the reader says so. */
export const STARTERS: Starter[] = [
  {
    id: "come",
    icon: Navigation,
    cooldownMs: 3_000,
    rule: (t) => ({
      trigger: { type: "chat", pattern: t("automations.starters.comeWord"), match: "command", commandPrefix: "!", from: "authorized" },
      actions: [{ type: "send_chat", text: t("automations.starters.comeReply") }, { type: "goto", player: "{player}" }]
    })
  },
  {
    id: "follow",
    icon: Footprints,
    cooldownMs: 3_000,
    rule: (t) => ({
      trigger: { type: "chat", pattern: t("automations.starters.followWord"), match: "command", commandPrefix: "!", from: "authorized" },
      actions: [{ type: "follow", player: "{player}" }]
    })
  },
  {
    id: "store",
    icon: Package,
    cooldownMs: 60_000,
    rule: () => ({ trigger: { type: "inventory_full" }, actions: [{ type: "deposit" }] })
  },
  {
    id: "wood",
    icon: TreePine,
    cooldownMs: 60_000,
    rule: () => ({
      trigger: { type: "item_count", item: "oak_log", comparison: "lt", threshold: 32 },
      conditions: [idle],
      actions: [{ type: "collect", item: "oak_log", block: "oak_log", count: 32, countMode: "target" }]
    })
  },
  {
    id: "farm",
    icon: Wheat,
    cooldownMs: 60_000,
    rule: () => ({ trigger: { type: "interval", everyMs: 60_000 }, conditions: [idle], actions: [{ type: "farm-cycle", crop: "wheat_seeds", radius: 4, maxCycles: 1 }] })
  },
  {
    id: "fish",
    icon: Fish,
    cooldownMs: 30_000,
    rule: () => ({ trigger: { type: "interval", everyMs: 30_000 }, conditions: [idle, { type: "has_item", item: "fishing_rod" }], actions: [{ type: "fish" }] })
  },
  {
    id: "sleep",
    icon: BedDouble,
    cooldownMs: 20_000,
    rule: () => ({ trigger: { type: "interval", everyMs: 20_000 }, conditions: [{ type: "time_night" }, idle], actions: [{ type: "sleep" }] })
  },
  {
    id: "guard",
    icon: Swords,
    cooldownMs: 8_000,
    rule: () => ({ trigger: { type: "interval", everyMs: 8_000 }, conditions: [idle], actions: [{ type: "clear-mobs", radius: 8 }] })
  },
  {
    id: "flee",
    icon: HeartCrack,
    cooldownMs: 10_000,
    rule: () => ({ trigger: { type: "health_below", threshold: 8 }, actions: [{ type: "flee" }] })
  },
  {
    id: "assistant",
    icon: StickyNote,
    cooldownMs: 60_000,
    rule: (t) => ({ trigger: { type: "player_nearby", radius: 16 }, actions: [{ type: "tell_assistant", message: t("automations.starters.assistantNote") }] })
  },
  {
    id: "died",
    icon: Skull,
    cooldownMs: 5_000,
    rule: (t) => ({ trigger: { type: "bot_died" }, actions: [{ type: "discord_notify", message: t("automations.starters.diedNote") }] })
  },
  {
    id: "morning",
    icon: Sunrise,
    cooldownMs: 60_000,
    rule: () => ({ trigger: { type: "clock", at: "08:00" }, actions: [{ type: "start_bot" }] })
  },
  {
    id: "lobby",
    icon: Plug,
    cooldownMs: 10_000,
    rule: () => ({
      trigger: { type: "bot_spawned" },
      actions: [{ type: "wait", seconds: 2 }, { type: "use_held_item", item: "compass", waitSeconds: 3 }, { type: "click_window_slot", item: "Survival", button: "left", waitSeconds: 3 }]
    })
  }
];
export const BLANK_ICON = MessageSquare;
