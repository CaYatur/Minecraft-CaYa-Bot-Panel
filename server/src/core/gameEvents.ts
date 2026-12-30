import { redactGameCommand } from "../modules/alwaysOn/loginPrompt";
import type { BotInstance } from "./BotInstance";
import type { BotManager } from "./BotManager";
import type { NewEvent } from "./eventHub";

/** Below this a bot is in trouble; it is told once, until the bot is well again. */
const LOW_HEALTH = 6;
const WELL = 12;
/** The player list fills up in the first moments: those were there before. */
const LIST_SETTLE_MS = 5_000;

/** Puts what a bot notices into the panel's list of events. */
/** Task labels begin in two languages and rules compare against them; an assistant gets the kind of task instead. */
const LEAD = /^(git|parkur|goto player|fetch|fly|deposit|depodan al|drop item|savun|attack|craft|maden|ground items|hunter search): |^(odun topla|topla|avlan|mob temizle|till soil|plant|harvest|farm|breed|trade|enchant|dig area) /;
export function taskInWords(type: string, label: string): string {
  const rest = LEAD.test(label) ? label.replace(LEAD, "") : "";
  return rest ? `${type} ${rest}` : /^[\x20-\x7e]*$/.test(label) && !/^yemek/.test(label) ? label : type;
}

export function reportEvents(manager: BotManager, inst: BotInstance): void {
  const own = (name: string | undefined) => Boolean(name) && [...manager.bots.values()].some((b) => b.config.username.toLowerCase() === name!.toLowerCase());
  // two profiles may lead to the same server
  const place = () => {
    const server = manager.getServer(inst.config.serverId);
    return server ? `${server.host.toLowerCase()}:${server.port}` : inst.config.serverId;
  };
  const add = (event: Omit<NewEvent, "botId" | "bot" | "serverId">) =>
    manager.events.add({
      ...event,
      ...(own(event.player) ? { ownBot: true } : {}),
      botId: inst.config.id,
      bot: inst.config.username,
      serverId: place()
    });

  let wasOnline = false;
  let low = false;
  let listFrom = 0;
  let present: Map<string, string> | null = null;

  inst.on("spawned", () => {
    if (wasOnline) return; // back from the dead or from another dimension
    wasOnline = true;
    listFrom = Date.now() + LIST_SETTLE_MS;
    present = null;
    add({ type: "bot_online" });
  });
  inst.on("status", (p: { status: string; kickReason?: string; lastError?: string }) => {
    if (p.status === "online" || !wasOnline) return;
    wasOnline = false;
    low = false;
    present = null;
    add({ type: "bot_offline", text: p.kickReason || p.lastError || undefined, data: { status: p.status } });
  });
  inst.on("chatParsed", (e: { kind: string; username?: string; text: string; self?: boolean }) => {
    if (e.self || e.username?.toLowerCase() === inst.config.username.toLowerCase()) return;
    const text = redactGameCommand(e.text);
    if (e.kind === "server") add({ type: "server_message", text });
    else if (e.username) add({ type: e.kind === "whisper" ? "whisper" : "chat", player: e.username, text });
  });
  inst.on("tabPlayers", (p: { names: string[] }) => {
    const now = new Map(p.names.map((n) => [n.toLowerCase(), n]));
    if (present && wasOnline && Date.now() >= listFrom) {
      for (const [key, name] of now) if (!present.has(key)) add({ type: "player_joined", player: name });
      for (const [key, name] of present) if (!now.has(key)) add({ type: "player_left", player: name });
    }
    present = now;
  });
  inst.on("deathAt", (p: { x: number; y: number; z: number; dimension: string }) => add({ type: "bot_died", data: { x: p.x, y: p.y, z: p.z, dimension: p.dimension } }));
  inst.on("attacked", (p: { attacker?: string; source: "mob" | "player" }) => add({ type: "attacked", player: p.attacker, data: { by: p.source } }));
  inst.on("vitals", (p: { health: number; food: number }) => {
    if (low && p.health >= WELL) low = false;
    if (low || !wasOnline || p.health <= 0 || p.health > LOW_HEALTH) return;
    low = true;
    add({ type: "low_health", data: { health: Math.round(p.health * 10) / 10, food: p.food } });
  });
  inst.on("inventoryFull", () => add({ type: "inventory_full" }));
  let menu: number | null = null;
  inst.on("window", (p: { window: { open: boolean; id: number | null; title: string } }) => {
    const id = p.window.open ? p.window.id : null;
    if (id !== null && id !== menu) add({ type: "menu_opened", text: p.window.title || undefined });
    menu = id;
  });
  inst.on("taskEvent", (p: { kind: "done" | "failed"; taskType: string; label: string; error?: string }) =>
    add({
      type: p.kind === "done" ? "task_done" : "task_failed",
      text: `${taskInWords(p.taskType, p.label)}${p.error ? `: ${p.error}` : ""}`,
      data: { task: p.taskType, label: p.label, ...(p.error ? { error: p.error } : {}) }
    })
  );
}
