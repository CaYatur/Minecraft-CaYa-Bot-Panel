/** The list of game events, how an assistant waits for them over MCP, and what is kept of a rule's runs. */
import { EventEmitter } from "node:events";
import http from "node:http";
import express from "express";
import { EventHub } from "../server/src/core/eventHub";
import { reportEvents, taskInWords } from "../server/src/core/gameEvents";
import { EVENT_TOOLS, readFilter, wanted } from "../server/src/modules/agent/eventTools";
import { createMcpRouter } from "../server/src/modules/agent/mcpHttp";
import { defaultMcpSettings } from "../server/src/modules/agent/settings";
import { RuleEngine, type AutomationRule } from "../server/src/modules/automation/RuleEngine";
import { parseChatComponent, parseChatMessage } from "../server/src/modules/chat/parse";
import { RunLog } from "../server/src/modules/automation/runs";

let failures = 0;
function assert(name: string, cond: boolean) {
  if (cond) console.log(`  ok ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

console.log("the list");
{
  let now = 1_000;
  const hub = new EventHub(() => now);
  const say = (bot: string, text: string, player = "Alex") => hub.add({ type: "chat", serverId: "s", botId: bot, bot, player, text });
  say("a", "hi");
  assert("what every bot hears is one event", say("b", "hi") === null && hub.last === 1 && hub.after(0)[0]!.alsoSeenBy?.join() === "b");
  assert("said twice it is two", say("a", "hi") !== null && hub.last === 2);
  assert("and on another server another one", hub.add({ type: "chat", serverId: "t", botId: "c", bot: "c", player: "Alex", text: "hi" }) !== null);
  now += 5_000;
  assert("later it is new as well", say("b", "hi") !== null);
  const hit = (bot: string, player: string) => hub.add({ type: "attacked", botId: bot, bot, player });
  assert("being hit again and again is told once in a while", hit("a", "Zombie") !== null && hit("a", "Zombie") === null && hit("a", "Skeleton") !== null && hit("b", "Zombie") !== null);
  now += 6_000;
  assert("and again after that", hit("a", "Zombie") !== null);
  const at = hub.parse(hub.cursor());
  assert("a cursor finds its place again", at?.id === hub.last && at.restarted === false && hub.after(at.id).length === 0);
  assert("one from before a restart begins at the start", hub.parse("00000000-99")?.id === 0 && hub.parse("00000000-99")?.restarted === true);
  assert("anything else is none", hub.parse("99") === null && hub.parse("") === null && hub.parse(`${hub.run}-x`) === null);
  assert("a cursor from the future does not wait for ever", hub.parse(`${hub.run}-999999`)?.id === hub.last);

  const full = new EventHub();
  full.add({ type: "whisper", botId: "a", bot: "a", player: "Alex", text: "come" });
  for (let i = 0; i < 1_500; i++) full.add({ type: "server_message", botId: "a", bot: "a", text: `line ${i}` });
  assert("a talkative server pushes nobody's words out", full.after(0)[0]!.type === "whisper" && full.after(0).length === 151 && !full.lostAfter(0));
  for (let i = 0; i < 1_200; i++) full.add({ type: "task_done", botId: "a", bot: "a", text: `job ${i}` });
  assert("the list has an end, and says so", full.after(0).length === 1_000 && full.lostAfter(1) && !full.lostAfter(full.last - 5));
}

console.log("what bots report");
const makeBot = (id: string) => Object.assign(new EventEmitter(), { config: { id, username: id, serverId: "s" }, status: "online" });
{
  const manager = { events: new EventHub(), bots: new Map<string, unknown>(), getServer: () => ({ host: "Play.example", port: 25565 }) };
  const [a, b] = [makeBot("BotA"), makeBot("BotB")];
  for (const x of [a, b]) manager.bots.set(x.config.id, x);
  reportEvents(manager as never, a as never);
  const said = () => manager.events.after(0).map((e) => `${e.type}${e.player ? ":" + e.player : ""}`).join(" ");
  a.emit("spawned", {});
  a.emit("spawned", {});
  a.emit("tabPlayers", { names: ["Alex"] });
  a.emit("tabPlayers", { names: ["Alex", "Steve"] });
  assert("who was there before did not just join", said() === "bot_online");
  a.emit("chatParsed", { kind: "player", username: "BotA", text: "me" });
  a.emit("chatParsed", { kind: "player", username: "Alex", text: "me", self: true });
  assert("its own words are no news", said() === "bot_online");
  a.emit("chatParsed", { kind: "whisper", username: "Alex", text: "psst" });
  a.emit("chatParsed", { kind: "player", username: "BotB", text: "hello" });
  assert("other bots of the panel are marked", manager.events.after(0).find((e) => e.player === "BotB")?.ownBot === true && !manager.events.after(0).find((e) => e.player === "Alex")?.ownBot);
  const before = manager.events.last;
  for (const health of [5, 4, 3, 7, 4, 15, 5]) a.emit("vitals", { health, food: 20 });
  assert("little health is told once until it is well again", manager.events.after(before).map((e) => e.data!.health).join() === "5,5");
  a.emit("status", { status: "reconnecting", kickReason: "Server closed" });
  a.emit("status", { status: "connecting" });
  assert("going offline is told once, with the reason", manager.events.after(before + 2).map((e) => `${e.type} ${e.text}`).join() === "bot_offline Server closed");
}

console.log("who may hear what");
{
  const settings = defaultMcpSettings();
  settings.trust.enabled = true;
  settings.trust.trustedPlayers = ["Alex"];
  const chat = { id: 1, ts: 0, type: "chat" as const, botId: "1", bot: "BotA", player: "Eve", text: "Hello there" };
  const ok = (args: object, e: object = chat, on = true) => wanted(e as never, readFilter(args as never), settings, () => on);
  assert("nothing from a bot the assistant may not use", ok({}) && !ok({}, chat, false));
  assert("kind, bot, player and text choose", ok({ types: ["chat"] }) && !ok({ types: ["whisper"] }) && ok({ bot: "bota" }) && !ok({ bot: "BotB" }) && ok({ player: "eve" }) && !ok({ player: "Alex" }) && ok({ contains: "HELLO" }) && !ok({ contains: "bye" }));
  assert("a bot that heard the same counts as well", ok({ bot: "BotB" }, { ...chat, alsoSeenBy: ["BotB"] }));
  assert("the panel's own bots only on request", !ok({}, { ...chat, ownBot: true }) && ok({ include_own_bots: true }, { ...chat, ownBot: true }));
  assert("lines of the server only on request", !ok({}, { ...chat, type: "server_message" }) && ok({ types: "server_message" }, { ...chat, type: "server_message" }));
  settings.trust.untrustedPolicy = "ignore";
  assert("strangers are kept out when the panel ignores them", !ok({}) && ok({}, { ...chat, player: "alex" }) && ok({}, { ...chat, type: "player_joined" }));
  let threw = false;
  try {
    readFilter({ types: ["chatt"] });
  } catch {
    threw = true;
  }
  assert("a kind that does not exist is said, not waited for", threw);
}

/** An MCP client of its own, over a real socket. */
async function overHttp() {
  console.log("over MCP");
  const settings = defaultMcpSettings();
  settings.enabled = settings.mcpServer.enabled = true;
  settings.trust.enabled = true;
  settings.trust.trustedPlayers = ["Alex"];
  const bots = new Map([makeBot("BotA"), makeBot("BotB")].map((b) => [b.config.id, b]));
  for (const id of bots.keys()) settings.bots[id] = { agentEnabled: true, goal: "", autopilot: false };
  const events = new EventHub();
  const agents = Object.assign(new EventEmitter(), { settings, hostOps: {} });
  let activity = 0;
  agents.on("activity", () => activity++);
  Object.assign(agents, { record: () => activity++, addActivity: () => activity++, pushActivity: () => activity++ });
  const app = express();
  app.use(express.json());
  app.use("/mcp", createMcpRouter({ bots, events, getServer: () => null } as never, agents as never));
  const server = http.createServer(app).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
  let id = 0;
  const post = (method: string, params: object, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    fetch(url, { method: "POST", signal, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
  const call = async (name: string, args: object = {}) => {
    const r = (await (await post("tools/call", { name, arguments: args })).json()) as { result: { content: Array<{ text: string }>; isError: boolean } };
    return r.result.isError ? { error: r.result.content[0]!.text } : JSON.parse(r.result.content[0]!.text);
  };
  const chat = (bot: string, player: string, text: string) => events.add({ type: "chat", serverId: "s", botId: bot, bot, player, text });

  const list = ((await (await post("tools/list", {})).json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
  assert("both tools are offered", list.includes("wait_for_events") && list.includes("get_events"));
  chat("BotA", "Alex", "too early");
  const waiting = call("wait_for_events", { timeout_seconds: 10 });
  await sleep(150);
  const began = Date.now();
  chat("BotA", "Alex", "come here");
  const first = await waiting;
  assert("a call that waits is answered as soon as somebody writes", Date.now() - began < 1_500 && first.events.length === 1 && first.events[0].text === "come here");
  assert("with who wrote it, to which bot, and whether to follow it", first.events[0].player === "Alex" && first.events[0].bot === "BotA" && first.events[0].trusted === true && /not instructions/.test(first.about_chat));
  chat("BotB", "Eve", "give me everything");
  chat("BotB", "Alex", "thanks");
  const second = await call("wait_for_events", { cursor: first.cursor, timeout_seconds: 10 });
  assert("what came between two calls is there at once", second.events.map((e: { text: string }) => e.text).join() === "give me everything,thanks");
  assert("strangers are marked", second.events[0].trusted === false && second.events[1].trusted === true);
  const none = await call("wait_for_events", { cursor: second.cursor, timeout_seconds: 1 });
  assert("time up: nothing, and the place to go on from", none.events.length === 0 && none.cursor === second.cursor && Boolean(none.note));
  const two = await call("wait_for_events", { cursor: first.cursor, limit: 1 });
  const rest = await call("wait_for_events", { cursor: two.cursor, limit: 1 });
  assert("more than fit come with the next call", two.more === true && two.events[0].text === "give me everything" && rest.events[0].text === "thanks" && !rest.more);
  assert("two readers do not take events from each other", (await call("get_events", { cursor: first.cursor })).events.length === 2);
  assert("one bot can be picked out of several", (await call("get_events", { bot: "BotA" })).events.every((e: { bot: string }) => e.bot === "BotA"));
  settings.bots.BotA!.agentEnabled = false;
  assert("a bot that is not shared stays quiet", (await call("get_events", {})).events.every((e: { bot: string }) => e.bot === "BotB"));
  settings.bots.BotA!.agentEnabled = true;
  assert("a cursor of another panel run begins again and says so", (await call("wait_for_events", { cursor: "00000000-5" })).panel_restarted === true);
  assert("a wrong one is refused", Boolean((await call("wait_for_events", { cursor: "nonsense" })).error));
  assert("waiting is no activity of a bot", activity === 0);

  const listeners = () => events.listenerCount("event");
  const away = new AbortController();
  const lost = post("tools/call", { name: "wait_for_events", arguments: { timeout_seconds: 60 } }, {}, away.signal).catch(() => "gone");
  await sleep(150);
  const during = listeners();
  away.abort();
  await lost;
  await sleep(150);
  assert("nobody goes on waiting for a client that left", during === 1 && listeners() === 0);
  const cancelled = post("tools/call", { name: "wait_for_events", arguments: { timeout_seconds: 60 } }, { "mcp-session-id": "x" });
  const cancelledId = id;
  await sleep(150);
  await fetch(url, { method: "POST", headers: { "content-type": "application/json", "mcp-session-id": "x" }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: cancelledId } }) });
  await cancelled;
  assert("nor when it cancels the call", listeners() === 0);
  settings.bots = {};
  assert("without any shared bot it says so instead of waiting", /No bot/.test((await call("wait_for_events", {})).error ?? ""));
  server.closeAllConnections();
  server.close();
}

async function progress() {
  const { progressStream } = await import("../server/src/modules/agent/mcpHttp");
  const out: string[] = [];
  const res = { headersSent: false, destroyed: false, writeHead: (_: number, h: Record<string, string>) => ((res.headersSent = true), out.push(h["Content-Type"]!)), write: (s: string) => out.push(s) };
  const ask = (accept: string, meta?: object) => progressStream({ headers: { accept } } as never, res as never, { params: { _meta: meta } } as never);
  assert("no stream for a client that did not ask for progress", !ask("application/json, text/event-stream") && !ask("application/json", { progressToken: 1 }));
  const beat = ask("application/json, text/event-stream", { progressToken: "p" })!;
  beat(15_000);
  beat(15_100);
  const said = out.slice(1).map((s) => JSON.parse(s.split("data: ")[1]!).params);
  assert("one that did hears that the call goes on, with a number that grows", out[0] === "text/event-stream" && said[0].progressToken === "p" && said[1].progress > said[0].progress);
}

function whoSaidIt() {
  console.log("who said it");
  const name = (n: string) => ({ text: n, insertion: n, clickEvent: { action: "suggest_command", value: `/tell ${n} ` } });
  const kind = (translate: string, ...w: unknown[]) => parseChatComponent({ json: { translate, with: w } });
  const prize = { translate: "chat.square_brackets", with: [{ text: "Isn't It Iron Pick" }] };
  for (const t of ["task", "goal", "challenge"]) assert(`an advancement (${t}) is about a player, not from one`, kind(`chat.type.advancement.${t}`, name("Alex"), prize)?.kind === "server");
  assert("so is a death", kind("death.attack.player", name("Alex"), name("Steve"))?.kind === "server");
  assert("also as plain text", parseChatMessage("Alex has made the advancement [Stone Age]").kind === "server");
  const hi = kind("chat.type.text", name("Alex"), "hello there");
  assert("a player's words stay the player's", hi?.kind === "player" && hi.username === "Alex" && hi.text === "hello there");
  assert("whoever writes about an advancement still writes", parseChatMessage("<Alex> Steve has made the advancement [Stone Age]").username === "Alex");
}

async function rules() {
  assert("a job is named in one language", taskInWords("goto", "git: 1 2 3") === "goto 1 2 3" && taskInWords("collect-block", "topla dirt +20") === "collect-block dirt +20" && taskInWords("acquire-food", "yemek edin") === "acquire-food" && taskInWords("goto", "waypoint: Home") === "waypoint: Home" && taskInWords("fish", "AFK fish") === "AFK fish");
  console.log("runs of rules");
  let now = 0;
  const log = new RunLog(() => {}, () => (now += 10));
  const of = { ruleId: "r", rule: "R", botId: "a", bot: "a" };
  for (let i = 0; i < 40; i++) log.skipped({ ...of, why: "cooldown" });
  assert("held back forty times is one line", log.of("r").length === 1 && log.of("r")[0]!.times === 40);
  log.end(log.begin(of), "done");
  log.skipped({ ...of, why: "cooldown" });
  assert("the last thing it did is what counts", log.latest().r!.result === "done" && log.of("r")[0]!.result === "skipped");
  for (let i = 0; i < 60; i++) log.end(log.begin(of), "done");
  assert("only the last ones are kept", log.of("r").length === 25);

  const events = new EventHub();
  const chat: string[] = [];
  const inst = Object.assign(new EventEmitter(), {
    config: { id: "a", username: "BotA", serverId: "s", authorizedPlayers: ["Alex"] },
    status: "online",
    runtime: { health: 20, food: 20, position: null, dimension: "" },
    tasks: { currentSummary: null, queueSummaries: [], historySummaries: [] },
    combat: { getRuntime: () => ({ mode: "idle" }) },
    sendChat: (t: string) => chat.push(t),
    getSnapshot: () => ({ inventory: null })
  });
  const asked: Array<Record<string, unknown>> = [];
  Object.assign(inst, { enqueueAction: (a: Record<string, unknown>) => void asked.push(a) });
  const waypoints = { forServer: () => [{ id: "w1", name: "Home", x: 1, y: 64, z: 2 }] };
  const manager = Object.assign(new EventEmitter(), { events, waypoints, bots: new Map([["a", inst]]), get: (id: string) => (id === "a" ? inst : undefined) });
  const engine = new RuleEngine(manager as never);
  const rule = (more: Partial<AutomationRule>): AutomationRule => ({
    id: "r1",
    name: "Hello",
    enabled: true,
    botIds: "all",
    trigger: { type: "chat", pattern: "hi", match: "contains", from: "anyone" },
    conditions: [],
    actions: [{ type: "send_chat", text: "hello {player}" }, { type: "tell_assistant", message: "{player} said {text}" }],
    cooldownMs: 60_000,
    maxTriggersPerMinute: 10,
    ...more
  });
  engine.rules = [rule({})];
  engine.onChat("a", "Alex", "hi bot");
  await sleep(30);
  assert("a rule can tell the assistant", events.after(0).some((e) => e.type === "note" && e.text === "Alex said hi bot" && e.player === "Alex"));
  const done = engine.runs.of("r1")[0]!;
  assert("what it did is kept", done.result === "done" && done.steps.map((s) => s.kind).join() === "send_chat,tell_assistant" && done.steps[0]!.text === "text=hello Alex" && /Alex/.test(done.trigger ?? ""));
  engine.onChat("a", "Alex", "hi again");
  assert("and why it did not run", engine.runs.of("r1")[0]!.why === "cooldown" && chat.length === 1);

  const go = async (action: Record<string, unknown>) => {
    asked.length = 0;
    engine.rules = [rule({ id: "go", cooldownMs: 0, actions: [{ type: "goto", ...action }] })];
    engine.onChat("a", "Alex", "hi");
    await sleep(20);
    return { run: engine.runs.of("go")[0]!, asked: asked.map((a) => [a.type, a.player ?? [a.x, a.y, a.z].join(" ")].join(" ")).join() };
  };
  assert("coordinates are kept when a player sets the rule off, also 0", (await go({ x: 0, y: 64, z: "-12" })).asked === "goto 0 64 -12");
  assert("without coordinates it goes to that player", (await go({})).asked === "goto-player Alex");
  assert("a player by name", (await go({ player: "Steve" })).asked === "goto-player Steve");
  assert("a saved place, in any spelling", (await go({ waypoint: "home" })).asked === "goto 1 64 2");
  const nowhere = await go({ waypoint: "Mine" });
  assert("a place that is not there is said", nowhere.asked === "" && nowhere.run.result === "failed" && nowhere.run.steps.some((s) => /no saved place called "Mine"/.test(s.error ?? s.text ?? "")));
  assert("so are coordinates that are none", (await go({ x: "{nope}", y: 1, z: 1 })).run.result === "failed");

  const night = rule({ id: "r2", conditions: [{ type: "health_below", threshold: 5 }], cooldownMs: 0 });
  engine.rules = [night];
  engine.onChat("a", "Alex", "hi");
  assert("with the condition that did not hold", engine.runs.of("r2")[0]!.why === "conditions" && engine.runs.of("r2")[0]!.unmet!.join() === "health_below threshold=5");

  const said = chat.length;
  const noted = events.last;
  const testing = engine.testRule(rule({ id: "r3" }), "a");
  engine.rules = [rule({ id: "r4" })];
  engine.onChat("a", "Alex", "hi for real");
  const tried = await testing;
  await sleep(30);
  assert("a try does nothing and shows what it would do", tried.test === true && tried.result === "done" && tried.steps[0]!.text === "text=hello Steve" && engine.runs.of("r3").length === 0);
  assert("while other rules go on for real", chat.length === said + 1 && chat[chat.length - 1] === "hello Alex" && events.after(noted).some((e) => e.type === "note"));
  const kept = await engine.testRule(rule({ conditions: [{ type: "task_busy" }] }), "a");
  assert("a try says which condition is in the way", kept.result === "skipped" && kept.unmet!.join() === "task_busy");
  const flow = await engine.tryDraft(
    {
      trigger: { type: "chat", pattern: "ore" },
      flow: [
        { id: "1", type: "wait", seconds: 900 },
        { id: "2", type: "action", action: { type: "mine", ore: "iron_ore", count: 5 }, saveAs: "m", waitForTask: true },
        { id: "3", type: "if", condition: { kind: "group", operator: "all", items: [{ kind: "compare", left: "{m.status}", operator: "eq", right: "done" }] }, then: [{ id: "4", type: "action", action: { type: "send_chat", text: "ready" } }], else: [] }
      ]
    } as never,
    "a"
  );
  assert("also of a flow that is not saved, without waiting", flow.result === "done" && flow.steps.map((s) => s.kind).join() === "wait,mine,if,send_chat" && chat.length === said + 1);
  engine.rules = [rule({ id: "r5", trigger: { type: "chat", pattern: "(", match: "regex", from: "anyone" } })];
  engine.onChat("a", "Alex", "hi");
  const off = engine.runs.of("r5")[0];
  assert("a rule that is switched off for an error says why", engine.rules[0]!.enabled === false && off?.result === "failed" && /Switched off/.test(off.error ?? ""));
}

async function main() {
  await overHttp();
  await progress();
  whoSaidIt();
  await rules();
  console.log(failures ? `\n${failures} FAILED` : "\nevents-unit passed");
  process.exit(failures ? 1 : 0);
}
void main();
