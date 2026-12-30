/**
 * Panel helpers that do not need a browser: secret masking, form rules,
 * dialog focus trap / topmost logic, and the /mcp browser-navigation split.
 */
import { maskSecret } from "../web/src/lib/secrets";
import { looksLikeDiscordWebhook, templateValid } from "../web/src/lib/validate";
import { isTopmost, nextTrapIndex, pickReturnTarget } from "../web/src/lib/dialog";
import { taskName } from "../web/src/lib/taskName";
import { readGather, readPlace } from "../web/src/lib/where";
import { sayDuration, sayRule } from "../web/src/components/automation/ruleText";
import { translate } from "../web/src/i18n";
import { en } from "../web/src/i18n/dict/en";
import { tr } from "../web/src/i18n/dict/tr";
import { iconCandidates, itemIcon } from "../server/src/modules/view/icons";
import { isBrowserNavigation } from "../server/src/modules/agent/mcpHttp";

let failures = 0;
function assert(name: string, cond: boolean) {
  if (cond) console.log(`  ok ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}

const token = "0123456789abcdef0123456789abcdef";
const command = `client mcp add --transport http caya-bot http://127.0.0.1:3001/mcp --header "Authorization: Bearer ${token}"`;
const masked = maskSecret(command, token);
assert("install command hides the token", !masked.includes(token) && masked.endsWith(`${"•".repeat(12)}cdef"`));
assert("rest of the command stays readable", masked.startsWith("client mcp add --transport http caya-bot http://127.0.0.1:3001/mcp"));
assert("empty secret leaves text unchanged", maskSecret("abc", "") === "abc");

assert("template without {password} is invalid", !templateValid("/login"));
assert("template with {password} is valid", templateValid("/l {password}"));
assert("empty template means default command", templateValid(""));
assert("webhook rule matches the server", looksLikeDiscordWebhook("https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123") && !looksLikeDiscordWebhook("https://evil.test/api/webhooks/1/2"));

assert("Tab wraps to the first element", nextTrapIndex(3, 2, false) === 0);
assert("Shift+Tab wraps to the last element", nextTrapIndex(3, 0, true) === 2);
assert("focus outside the trap enters at the start", nextTrapIndex(3, -1, false) === 0);
assert("only the topmost dialog handles keys", isTopmost([1, 2], 2) && !isTopmost([1, 2], 1) && !isTopmost([], 1));

const el = (name: string, isConnected = true, disabled = false) => ({ name, isConnected, disabled });
assert("focus returns to an enabled opener", pickReturnTarget([el("opener"), el("label")])?.name === "opener");
assert("disabled opener falls back to the given field", pickReturnTarget([el("opener", true, true), el("label")])?.name === "label");
assert("removed opener falls back to the given field", pickReturnTarget([el("opener", false), el("label")])?.name === "label");
assert("missing fallback uses the nearest focusable", pickReturnTarget([el("opener", true, true), null, el("nearest")])?.name === "nearest");
assert("nothing usable returns null", pickReturnTarget([null, el("x", false)]) === null);

const nav = (headers: Record<string, string>) => isBrowserNavigation({ headers });
assert("browser reload of /mcp is a navigation", nav({ accept: "text/html,application/xhtml+xml,*/*;q=0.8" }));
assert("MCP SSE probe is not a navigation", !nav({ accept: "text/event-stream" }));
assert("MCP client with both types is not a navigation", !nav({ accept: "text/html, text/event-stream" }));
assert("MCP session header is not a navigation", !nav({ accept: "text/html", "mcp-session-id": "x" }));
assert("JSON client is not a navigation", !nav({ accept: "application/json" }));

const enT = (k: string) => translate("en", k);
assert("task name is translated and keeps the item", taskName({ type: "collect-block", label: "topla dirt +20" }, enT) === "Collecting dirt +20");
assert("a task without details has a plain name", taskName({ type: "fish", label: "AFK fish" }, enT) === "Fishing");
assert("no colon is left when the detail is missing", !taskName({ type: "craft", label: "?" }, (k) => translate("tr", k)).endsWith(":"));
assert("a walk says where to", taskName({ type: "goto", label: "git: 10 64 -5" }, enT) === "Going to 10 64 -5" && taskName({ type: "goto-player", label: "goto player: Alex" }, enT) === "Going to Alex");
assert("a walk to a saved place keeps its name", taskName({ type: "goto", label: "waypoint: Home" }, enT) === "waypoint: Home");

const places = [{ id: "w1", name: "Iron farm" }] as never;
const place = (s: string) => JSON.stringify(readPlace(s, places));
assert("place: three numbers, however they are written", ["10 64 -5", "10, 64, -5", " 10;64;-5 ", "10/64/-5"].every((s) => place(s) === '{"type":"goto","x":10,"y":64,"z":-5}'));
assert("place: a saved one in any case, else a player", place("iron FARM") === '{"type":"goto-waypoint","waypointId":"w1"}' && place("Alex_1") === '{"type":"goto-player","player":"Alex_1"}');
assert("place: nothing to go to", [""," ","10","10 64","two words"].every((s) => readPlace(s, places) === null));
assert("gather: trees, ore and blocks each their own way", [readGather("Oak Log", 5).type, readGather("minecraft:deepslate_iron_ore", 5).ore, readGather("ancient_debris", 1).ore, readGather("dirt", 5).type].join() === "collect-wood,iron,ancient_debris,collect-block");

Object.assign(globalThis, { document: { documentElement: { lang: "en" } } });
const sayT = (k: string, vars?: Record<string, string | number>) => translate("en", k, vars);
const said = sayRule({ trigger: { type: "chat", pattern: "come", match: "command", commandPrefix: "!", from: ["Alex"] }, conditions: [], actions: [{ type: "goto", x: 0, y: 64, z: -3 }, { type: "send_chat", text: "here" }] }, sayT, (_k, type) => type);
assert("rule in words: who, what and where", /Alex/.test(said.when) && said.when.includes("!come") && said.then === "goto 0 64 -3 → send_chat “here”" && !said.only && !said.otherwise);
const flowSaid = sayRule({ trigger: { type: "interval", everyMs: 60_000 }, flow: [{ type: "action", action: { type: "send_chat", text: "hi" } }, { type: "wait", seconds: 5 }, { type: "if" }, { type: "set" }, { type: "stop_flow" }] }, sayT, (_k, type) => type).then;
assert("a flow in words: its first steps", flowSaid.startsWith("send_chat “hi” → ") && flowSaid.endsWith("→ …") && !flowSaid.includes("automations."));
assert("time in words", sayDuration(90_000, sayT) === "1 min 30 s" && sayDuration(0, sayT).startsWith("0") && !/automations\./.test(sayDuration(3_661_000, sayT)));
assert("an unknown task keeps its own label", taskName({ type: "custom", label: "abc" }, enT) === "abc");

// both languages carry the same texts, so nothing shows up as a raw key
const keys = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v as object, `${p}${k}.`) : [p + k]));
const [a, b] = [new Set(keys(en)), new Set(keys(tr))];
const odd = [...a].filter((k) => !b.has(k)).concat([...b].filter((k) => !a.has(k)));
assert(`English and Turkish have the same keys${odd.length ? ` (${odd.slice(0, 5).join(", ")})` : ""}`, odd.length === 0);

assert("icon: an item's own picture comes first", iconCandidates("diamond_pickaxe")[0] === "diamond_pickaxe");
assert("icon: a slab looks like its planks", iconCandidates("oak_slab").includes("oak_planks"));
assert("icon: no path can be smuggled in", iconCandidates("../../package").length === 0 && itemIcon("..%2f") === null);
assert("icon: common items have a picture", ["dirt", "oak_log", "iron_ingot", "crafting_table", "oak_stairs", "bread"].every((n) => itemIcon(n)?.subarray(1, 4).toString() === "PNG"));

if (failures) {
  console.log(`\n${failures} ui check(s) failed`);
  process.exit(1);
}
console.log("\nui checks passed");
