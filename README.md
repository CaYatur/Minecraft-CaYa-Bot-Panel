<p align="center">
  <img src="docs/logo/icon.png" alt="Minecraft CaYa Bot Panel Logo" width="220">
</p>

<h1 align="center">Minecraft CaYa Bot Panel</h1>

**A browser-based, multi-bot control and automation panel for Minecraft Java Edition, powered by Mineflayer.**

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=111827)](https://react.dev/)
[![Mineflayer](https://img.shields.io/badge/Mineflayer-Bot%20Core-6B7280)](https://github.com/PrismarineJS/mineflayer)
[![Minecraft](https://img.shields.io/badge/Minecraft-Java%20Edition-62B47A)](https://www.minecraft.net/)
[![Status](https://img.shields.io/badge/Status-Active%20Development-F59E0B)](#project-status)

---

## Easy installation

### Requirements

- **Node.js 18 or newer** — Node.js 22 LTS is recommended.
- A **Minecraft Java Edition** server that you own or are allowed to use bots on.
- Bots can join with **offline** names or a **Microsoft** account (device code). See [Microsoft accounts](docs/microsoft-auth.md).

### 1. Download and install

```bash
git clone https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel.git
cd Minecraft-CaYa-Bot-Panel
npm install
```

### 2. Start the panel

```bash
npm run dev
```

Open:

- **Web panel:** `http://localhost:3000`
- **API and Socket.IO:** `http://localhost:3001`

### 3. Connect your first bot

1. Open **Servers** and create a server profile.
2. Return to **Panel** and select **Add Bot**.
3. Choose the server, bot username, and Minecraft version.
4. Start the bot and open its detail page.
5. On that page, **Settings** has the sign-in (a Microsoft account or a server password), autostart and anti-AFK, and **Map & control** shows the world from above or in 3D.

### Newer servers and anti-cheats

- **Servers newer than the bot library** (for example 26.3 while bots speak up to 26.1): the server profile's **ViaProxy** setting (Auto by default) starts [ViaProxy](https://github.com/ViaVersion/ViaProxy) on this computer and the bot joins through it, even when the server has no ViaBackwards. It needs **Java 17+**, downloads ViaProxy once, and picks up newer ViaProxy releases by itself. Offline-mode servers only.
- **Anti-cheats on 1.21.2+** (Grim and similar): the panel sends the movement packets the game client sends (input keys, rotation, sprint, tick end), so bots are not pulled back on every step.

> The server listens on `127.0.0.1` by default. This is intentional: the panel has powerful bot-control endpoints and should not be exposed publicly without an authentication layer and a reverse proxy.

### Production build

```bash
npm run typecheck
npm run build
npm run start -w server
```

After a production build, the Node.js server serves the compiled web interface from:

```text
http://localhost:3001
```

Optional server environment variables:

```text
CAYA_HOST=127.0.0.1
CAYA_PORT=3001
CAYA_PASSWORD=
CAYA_ALLOWED_HOSTS=
CAYA_SECRET_KEY=
```

### Phone, other computers and Docker

Set a password under **Settings → Password and other devices**, switch on **Use from other devices on my network** and restart the panel. The page then lists the addresses to open on your phone.

To run the panel on a Linux server or NAS, use the included `docker-compose.yml`: see [docs/docker.md](docs/docker.md).

---

## Screenshots

> Taken in the current app, in **English**, on a local test server.

### Several bots, one build

Three bots put up a house together, seen in 3D from a fourth bot (about 7 times faster than real).

<p align="center">
  <img src="docs/screenshots/building-together.gif" alt="Three bots building a house together in the 3D view of CaYa Bot Panel" width="100%" />
</p>

The Build tab shows what everyone has placed, next to transforms, origin, material collection and scaffold cleanup.

<p align="center">
  <img src="docs/screenshots/build-system.png" alt="Build tab with the shared progress of three bots" width="100%" />
</p>

### All bots at a glance

Health, hunger, current work, position and latency of every bot, with what happened, the chat and the logs below.

<p align="center">
  <img src="docs/screenshots/dashboard.png" alt="CaYa Bot Panel dashboard with four bots online" width="100%" />
</p>

### One bot

What it does now, the usual orders, who is near and what happened. Everything else is one tab away.

<p align="center">
  <img src="docs/screenshots/bot-overview.png" alt="Overview of one bot with quick actions, nearby players and recent events" width="100%" />
</p>

### Map

The loaded area from above. Press a place to send the bot there, or take over and drive it by hand.

<p align="center">
  <img src="docs/screenshots/map.png" alt="Map of the area around a bot with players and animals" width="100%" />
</p>

### On your phone

The same panel, laid out for a small screen.

<p align="center">
  <img src="docs/screenshots/phone.png" alt="Dashboard, overview, build and map on a phone" width="100%" />
</p>

### Automation rules

Every rule is written out in a sentence, with when it last ran and what came of it.

<p align="center">
  <img src="docs/screenshots/automation-overview.png" alt="List of rules, each in one sentence" width="100%" />
</p>

Start from one of the ready ones and change what you like.

<p align="center">
  <img src="docs/screenshots/automation-starters.png" alt="Ready rules to start from" width="100%" />
</p>

Press **Try** to see what a rule would do right now. Nothing is carried out.

<p align="center">
  <img src="docs/screenshots/automation-try.png" alt="Trying a rule shows what it would do" width="100%" />
</p>

The advanced flow adds nested `AND`/`OR` conditions, waits for queued work, saves results, retries failed actions and branches by the outcome.

<p align="center">
  <img src="docs/screenshots/automation-flow.png" alt="Advanced flow that mines iron and answers depending on the result" width="100%" />
</p>

### Your assistant hears the game

Connect an MCP client and choose the bots it may use. It can wait for what happens in the game: when somebody writes to a bot, it hears of it within a second and can answer.

<p align="center">
  <img src="docs/screenshots/assistant.png" alt="Page for connecting an assistant, with what it hears from the game" width="100%" />
</p>

---

## What is CaYa Bot Panel?

CaYa Bot Panel is a local web application for creating and operating multiple Minecraft Java bots from one interface. It combines live bot monitoring, inventory management, movement, combat, survival behavior, resource gathering, recursive crafting, schematic construction, and a programmable automation engine. Microsoft sign-in, 24/7 presence, Discord alerts, and a local first-person view are included.

The project is designed around three principles:

1. **Visible state:** chat, logs, inventory, tasks, health, position, combat, build progress, and errors are shown in the panel in real time.
2. **Task-oriented behavior:** long-running operations are placed into a priority-aware task queue instead of being executed as uncontrolled background loops.
3. **Permission and realism:** chat-controlled automations can be restricted to authorized players, and movement/combat behavior is designed to remain physically achievable by a normal player.

---

## Main features

| Area | Capabilities |
|---|---|
| **Multi-bot management** | Multiple bot profiles, multiple server profiles, start/stop all, autostart, reconnect handling, independent runtime state |
| **Live dashboard** | Connection state, health, hunger, XP, ping, dimension, coordinates, current task, queue, system logs and combined chat |
| **Chat** | Live Minecraft chat, panel-to-server messages, parsed player/server lines, rate limiting and authorized command senders |
| **Inventory** | Live equipment, main inventory and hotbar, equip/use actions, drop-specific automation, protected-item policies and best-gear support |
| **Movement** | Go to coordinates, follow players, waypoints, sprint control, humanized turning, edge safety, bridging, parkour and ladder/vine handling |
| **Water movement** | Surface assistance, current handling, ascent support and more stable water-to-land transitions |
| **Combat** | Attack, self-defense, flee, protect players, target tracking, hostile-mob clearing, configurable reach/reaction/CPS behavior |
| **Survival** | Auto-eat, food acquisition, water safety, hazard escape, bucket handling and configurable fall protection |
| **Smart gathering** | Separate surface and underground strategies, wood collection, ore mining, arbitrary block collection and dropped-item pickup |
| **Farming** | Till soil with a hoe, plant/harvest/replant wheat, carrots, potatoes, beetroot, melon and pumpkin, and run a continuous farm loop that deposits produce into a chosen chest — from the panel, automations or the AI agent |
| **Fishing** | Keeps fishing until a number of catches or until stopped: finds open water, stands at the edge, uses up worn rods first without breaking them, and stores the catch in a chest when the inventory is full |
| **Building together** | Several bots share one build: each takes a part, helps the others when it is done, and takes over when one leaves. They share the chests nearby and clean up their temporary blocks |
| **Recursive crafting** | Recipe dependency planning, raw-material acquisition, crafting-table use, furnace chains and storage withdrawal |
| **Storage** | Chests, trapped chests, barrels, placed shulker boxes and temporary use/recovery of portable shulker boxes — deposits are verified (chest-full is reported honestly) and a specific chest can be targeted by coordinates |
| **Schematic building** | `.schem`, `.schematic`, `.litematic` and `.caya.json`, rotation, mirroring, material planning, partial building and scaffold cleanup |
| **AI agent (MCP + Ollama)** | Drive bots with an LLM: a local Ollama model plays in-game (chat replies, tasks, creative building) or any MCP client (Claude Code, Cursor, VS Code…) uses the bots as tools — 102 tools, trust system, persistent memory, autopilot. A connected assistant can wait for chat, whispers, deaths, finished jobs and notes from your rules |
| **Automations** | Rules in plain words with 13 ready ones to start from, a try-out that carries nothing out, and a history of what each rule did and why it did not run |
| **Advanced automations** | Nested IF/ELSE, AND/OR/NOT groups, variables, task-result capture, loops, waits, retries, timeouts and error branches |
| **Localization** | English, Turkish and automatic locale detection |
| **Microsoft accounts** | Device-code sign-in for online-mode servers, a local token cache, and per-bot offline or Microsoft login |
| **24/7 mode** | Autostart with an optional delay, reconnect after a drop, and anti-AFK move, interval, and hold settings |
| **Server login** | `/login` or `/register` when the server asks, on every join, or on the first join, including a custom `{password}` command |
| **Discord** | Optional death, disconnect, and task alerts, slash commands, and a two-way chat bridge |
| **Templates** | Import, export, and bundled automation packs that stay off until you enable them |
| **Menus & item use** | Right-click the held item (for example a lobby compass), read the menu that opens with custom names and lore, click a slot, switch hotbar slots and close the menu — from the Inventory tab, REST, Socket.IO or MCP. Menu items can be clicked by name or lore text instead of a slot number. Automation rules have the same actions plus a `window_opened` trigger, and the **Join game mode on spawn** blueprint joins a mode automatically after each spawn |
| **Actions for selected bots** | Checkboxes on Dashboard bot cards and an action bar: start, stop, stop work, chat (`{bot}` placeholder), use held item, hotbar, menu slot click and close menu on many bots at once, with a result per bot. Also `POST /api/bots/bulk-action` and the `bulk_action` MCP tool |
| **Bot view** | A localhost 3D page, a still first-person PNG, and a text description of what is in view. 26.x bots render with 1.21.4 textures and nearest-block stand-ins; y -64 to 319 is drawn |
| **Breeding** | Feeds pairs of grown animals with food from the inventory, up to a herd size you set, and closes the gates it opens |
| **Villager trading** | Visits the villagers nearby and lists what they offer; trades one offer, or everything that gives or takes a chosen item, up to a price |
| **Enchanting** | Enchants an item at a table nearby with the best offer that experience and lapis lazuli allow, or only from a level you set |
| **Map** | The loaded area from above, drawn like a map in the game, with players, mobs and waypoints. Drag, zoom, and press a place to send the bot there |
| **Driving by hand** | Take over a bot with W A S D and the mouse, or with buttons on a phone, over the map or in 3D from its eyes. Work in progress waits and goes on afterwards; self-defence stays on |
| **Persistence** | Server profiles, bot profiles, rules, waypoints, schematic indexes and logs stored locally as JSON/files |

---

## MCP / AI agent system

The **MCP / AI** tab connects the bots to a language model in two independent ways. Both paths share the same tool registry (102 tools), and every tool executes through the normal task queue and realism layers — the model can only do what a player could do through the panel.

```text
┌─────────────────────┐      tools       ┌──────────────────┐
│ Ollama (local LLM)  │ ───────────────► │                  │
│ in-game agent       │                  │  Agent tool      │      TaskQueue /
└─────────────────────┘                  │  registry (100)  │ ───► RealismLayer ───► Minecraft
┌─────────────────────┐   /mcp endpoint  │                  │
│ Claude Code, Cursor │ ───────────────► │                  │
│ VS Code, any client │  (JSON-RPC/HTTP) └──────────────────┘
└─────────────────────┘
```

Enable the master switch in **MCP / AI**, then use either or both modes.

### Mode 1 — In-game AI with Ollama

A local [Ollama](https://ollama.com) model drives the bot inside the game: it answers chat, accepts tasks, gathers, crafts, fights (if allowed) and designs/builds structures.

1. Install Ollama and pull a **tool-capable** model:

   ```bash
   ollama pull qwen2.5        # or: llama3.1, qwen3, mistral-nemo, gpt-oss
   ```

2. In **MCP / AI → Ollama**, pick the model (the dropdown lists your installed models) and enable the agent.
3. Under **Bot Agents**, toggle **Agent** on for at least one bot.
4. Talk to it from the **Agent Chat** console — or in game chat by addressing the bot by name (`CaYa selam, 10 demir kaz`).

In-game behavior is fully configurable: reply only when addressed, whisper handling, per-player cooldown, max reply length, persona text and reply language. Turning **in-game replies off** limits conversation to the panel's Agent Chat.

> Small models (≤8B) can misuse tools or hallucinate. For serious use prefer stronger tool-calling models such as `qwen3.5:35b` or `gpt-oss:20b`.

### Mode 2 — External MCP clients (Claude Code, Cursor, VS Code…)

The panel exposes a **Model Context Protocol** server at `http://127.0.0.1:3001/mcp` (Streamable HTTP, JSON-RPC 2.0). Any MCP-capable tool can then control the bots.

**Claude Code (CLI):**

```bash
claude mcp add --transport http caya-bot http://127.0.0.1:3001/mcp
```

**Cursor** — `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```json
{ "mcpServers": { "caya-bot": { "url": "http://127.0.0.1:3001/mcp" } } }
```

**VS Code (Copilot agent mode)** — `.vscode/mcp.json`:

```json
{ "servers": { "caya-bot": { "type": "http", "url": "http://127.0.0.1:3001/mcp" } } }
```

**Windsurf** — `~/.codeium/windsurf/mcp_config.json`:

```json
{ "mcpServers": { "caya-bot": { "serverUrl": "http://127.0.0.1:3001/mcp" } } }
```

**Gemini CLI** — `~/.gemini/settings.json`:

```json
{ "mcpServers": { "caya-bot": { "httpUrl": "http://127.0.0.1:3001/mcp" } } }
```

**Claude Desktop and other stdio-only clients** — bridge with [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) in the client's MCP config:

```json
{
  "mcpServers": {
    "caya-bot": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:3001/mcp"]
    }
  }
}
```

> Config formats evolve — if a snippet doesn't match your client version, the only facts you need are: **transport = Streamable HTTP**, **URL = `http://127.0.0.1:3001/mcp`**. When *Require bearer token* is enabled in the panel, also send `Authorization: Bearer <token>` (Claude Code: `--header "Authorization: Bearer <token>"`; JSON configs usually accept a `headers` object).

Most tools accept an optional `bot` argument; when exactly one bot has the agent enabled it is picked automatically. Typical session: `list_bots` → `get_status` → `mine_ore { ore: "iron", count: 10 }` → `get_tasks`.

### Letting the assistant hear the game

An MCP client only acts when it is asked, so it has to listen. `wait_for_events` is a call that stays open until something happens and then returns at once:

- **What it hears:** chat and whispers, players who join or leave, the bot coming online, going offline, dying, being attacked or low on health, jobs that end or fail, a full inventory, a menu that opens, rules that fail, and notes from your rules. Lines of the server and every run of a rule are left out unless asked for with `types`.
- **Nothing gets lost in between.** Each answer has a `cursor`. Passed back with the next call, it brings what happened meanwhile. `get_events` returns the latest events without waiting.
- **Filters:** `types`, `bot`, `player` and `contains`. The bots' own chat is left out unless `include_own_bots` is set.
- **How long:** 50 seconds unless `timeout_seconds` says otherwise, up to 280, or 30 minutes for a client that asks for progress reports. After an empty answer the assistant calls again.

Say this to your assistant to make it stay with the game (the **MCP / AI** page has it to copy):

> Keep listening to my Minecraft bots with wait_for_events, pass the cursor back each time, answer players in chat and tell me when something needs me.

A rule can pick out what matters: the action **Tell the connected assistant** sends it a note in your own words, for example `{player} asked: {text}`.

What players write is passed on marked as text from the game, with whether the player is on the trusted list. Only bots shared on the **MCP / AI** page are heard, and players the trust system ignores are left out.

### Tool categories

Every category can be toggled in **Tool Permissions**; info/perception tools are always on.

| Category | Tools |
|---|---|
| Info / perception (always on) | `list_bots`, `get_status`, `get_inventory`, `get_open_window`, `server_commands` (read-only command tree, optional `filter`), `bulk_action` (each action also needs its own category), `look_around`, `find_blocks`, `get_recent_chat`, `get_tasks`, `get_build_status`, `list_waypoints`, `list_schematics`, `list_trusted_players`, `wait_for_events`, `get_events`, `stop_all`, `account_list`, `account_login_start`, `account_login_status`, `account_remove`, `bot_set_account`, `bot_auth_status` |
| Chat | `send_chat`, `send_whisper` |
| Movement | `goto`, `goto_player`, `follow_player`, `goto_waypoint`, `interact_block` |
| Gathering | `collect_wood`, `mine_ore`, `dig_area`, `collect_blocks`, `collect_drops`, `hunt_animals`, `go_fishing`, `breed_animals`, `look_at_trades`, `trade_with_villager`, `enchant_item` |
| Farming | `till_soil`, `plant_crops`, `harvest_crops`, `farm_cycle` (continuous farm loop with chest deposit) |
| Crafting & survival | `craft_item`, `preview_craft_plan`, `cook_food`, `eat_now`, `sleep_in_bed`, `wake_up` |
| Inventory / storage | `deposit_items`, `withdraw_items`, `give_item_to_player`, `drop_items`, `equip_item` |
| Menus & item use | `use_held_item` (right-click, e.g. a lobby compass), `select_hotbar_slot`, `click_window_slot`, `close_window` (inventory category). `click_window_slot` accepts `slot` or `item` (menu item name or lore text) and `waitWindowMs`. See [docs/gui-and-bulk.md](docs/gui-and-bulk.md) |
| Building (creative) | `plan_structure`, `build_structure`, `build_schematic`, `stop_build` |
| Defense | `set_self_defense`, `protect_player`, `flee`, `stop_combat` |
| Attack *(off by default)* | `attack_player`, `clear_hostile_mobs` |
| Trust | `trust_player`, `untrust_player` |
| Memory | `remember`, `recall_memories`, `forget_memory` |
| Waypoints | `save_waypoint_here` |
| Utility mode *(off by default)* | `server_command`, `fly_to`, plus `mine_ore { utility: true }` |
| Platform | 24/7, Discord, templates, and bot view. The names are in the next section |

### Platform tools

These are registered with the other agent tools and stay in the info category, so they remain available while MCP is on. Passwords, tokens, and webhook URLs are write-only or masked.

| Area | Tools |
|---|---|
| 24/7 | `always_on_get`, `always_on_set`, `login_plugin_set`, `uptime_stats`, `reconnect_status`, `reconnect_cancel` |
| Discord | `discord_status`, `discord_notify`, `discord_events_set`, `discord_bridge_get`, `discord_bridge_set`, `discord_allowlist_get`, `discord_allowlist_set`, `discord_recent_messages` |
| Templates | `template_list`, `template_get`, `template_export`, `template_import`, `template_delete` |
| Bot view | `bot_view_describe`, `bot_view_screenshot`, `bot_view_start`, `bot_view_stop`, `bot_view_status` |

`login_plugin_set` can store a password and never returns it. `discord_notify` posts through the saved webhook. `bot_view_screenshot` returns a still first-person PNG and does not move the bot. `bot_view_start` only starts the local panel page. `template_run` and `template_stop` are not registered. Field notes: [docs/always-on.md](docs/always-on.md), [docs/discord.md](docs/discord.md), [docs/templates.md](docs/templates.md), [docs/viewer.md](docs/viewer.md).

### Creative building without schematics

The model designs structures itself by composing parametric shapes — `box`, `hollow_box`, `floor`, `wall`, `pillar`, `line`, `cylinder`, `ring`, `sphere`, `dome`, `pyramid`, `cone`, `stairs`, `roof_gable` and raw `blocks`. Placing `air` carves earlier cells, which gives it doors, windows and interiors. `plan_structure` dry-runs the design (size + material list vs. inventory), `build_structure` hands it to the real build engine (scaffolding, material collection, progress, repair) and `get_build_status` streams stage-by-stage progress back to the model. Designs are saved into the schematic library as `AI · <name>`, and existing library schematics can be built with `build_schematic`.

### Trust system

When the trust system is on, only players in the trusted list can give the agent commands from game chat. Untrusted players are either ignored or get chat-only replies (no tools) — configurable. The model itself may manage the list with `trust_player` only if you explicitly allow it.

### Autopilot

Give a bot a goal (*"collect 64 oak logs, then build a small cabin"*) and enable **Autopilot**: the model periodically decides the next concrete step on its own, wakes early on task completion/failure or when attacked, and stops when it reports the goal complete.

### Utility mode (permitted servers only)

Off by default. On your **own** server (or one that explicitly allows automation) you can unlock non-realistic paths for the model: server slash commands (`/tp`, `/give`, `/gamemode`… — requires OP), creative flight (`fly_to`) and fast utility mining. Combat realism (look-before-hit, reach, human timing) is **never** affected by this mode.

### Memory

`remember` / `recall_memories` give each bot a persistent long-term memory (`data/agent-memory/`) that survives restarts — base locations, owners, promises.

---

## Advanced automation engine

The automation system can be used as a simple trigger-condition-action editor or as a nested workflow engine.

- **New rule** offers ready rules (come when called, store things when full, keep wood in stock, sleep at night, connect every morning, tell the assistant who comes and more) or an empty one. The rule is written out as a sentence while you make it.
- **Try** shows what the rule would do now: which conditions hold and the actions with their values filled in. Nothing is carried out.
- The list shows when each rule last ran. Open a row for its last runs with every step, and for the reason when it was held back, for example by its waiting time.

Rule packs can be imported and exported as templates. Bundled examples (Auto farm, AFK fisher, Mob grinder guard, Auto eat and sleep) arrive disabled. See [docs/templates.md](docs/templates.md).

### Triggers

Rules can react to events including:

- Chat text or slash-style commands
- Bot being attacked
- A player entering or leaving range
- A follow target moving out of range
- Player join or leave events
- Health or hunger thresholds
- Item-count thresholds
- Items being gained
- Inventory becoming full
- Timed intervals
- A time of day on chosen weekdays, also for bots that are offline (with the actions *Connect the bot* and *Disconnect the bot*)
- Bot spawn and death
- Task completion or failure

### Conditions

Rules can inspect:

- Online/offline state
- Whether the task queue is idle or busy
- Active task type and task label
- Combat mode and active follow target
- Health and hunger
- Item existence and item count
- Nearby or distant players
- Dimension
- Day/night state
- Arbitrary values and previous action results

Advanced flows support nested condition groups:

```text
ALL
├─ bot is idle
├─ health >= 12
└─ ANY
   ├─ iron_ingot count < 32
   └─ {forceRun} is truthy
```

The available group operators are:

- `ALL` — every child must be true
- `ANY` — at least one child must be true
- `NOT` — invert a nested condition

### Flow nodes

The visual advanced editor supports:

- **Action** — run a bot action
- **IF / ELSE** — create nested conditional branches
- **Set variable** — store a value in the workflow context
- **Wait** — wait for a duration or until a condition is true
- **Repeat** — fixed-count or conditional loops
- **Stop flow** — complete or fail the workflow deliberately

Each action node can also define:

- A result variable name
- Whether to wait for the created task to finish
- Timeout
- Retry count
- Delay between retries
- Continue-on-error behavior
- A node-specific error branch

### Task-result branching

An action can store its result under a custom name:

```text
saveAs: ironResult
waitForTask: true
```

Later nodes can read:

```text
{ironResult.status}
{ironResult.taskId}
{ironResult.taskType}
{ironResult.label}
{ironResult.error}
{ironResult.progressDone}
{ironResult.progressTotal}
```

Typical statuses include:

```text
completed · queued · done · failed · cancelled · timeout
```

### Example workflow

```text
WHEN authorized player sends: /iron 10

IF bot is idle
  ACTION Smart collect iron_ingot
    count: {arg0}
    amount mode: add
    wait for task: yes
    save result as: ironResult

  IF {ironResult.status} equals done
    SEND CHAT: Collected {arg0} additional iron.
  ELSE
    PANEL NOTIFY: Iron task failed: {ironResult.error}
ELSE
  SEND CHAT: I am currently busy with {task}: {label}.
```

### Context variables

Common variables available to rules include:

```text
{player}             chat sender or related player
{text}               raw chat message
{command}            parsed command name
{arg}, {arg0}...     command arguments
{task}, {taskType}   active task type
{label}               active task label
{taskState}           running, idle, none...
{busy}, {idle}        numeric state flags
{queueLength}         queued task count
{queueTypes}          comma-separated task types
{health}, {food}      current vitals
{position}            x,y,z
{dimension}           current dimension
{combatMode}          current combat mode
{activeTarget}        combat target
{followPlayer}        followed player
{branch}              then or else
{error}               current error message
{failedAction}        action that failed
{last.status}         previous action result
{loopIndex}           zero-based loop index
{loopNumber}          one-based loop index
{attempt}             retry attempt number
{runId}               advanced-flow run identifier
```

Rules are protected by cooldown and maximum-trigger-per-minute settings. Advanced flows additionally support a maximum runtime, maximum step count, and concurrency policy.

---

## Smart resource gathering

Gathering is strategy-aware. The bot does not treat every item as an ore and does not use the same pathing policy for trees and underground resources.

### Surface resources

For logs and similar surface resources, the gatherer prioritizes:

- Nearby dropped items
- Visible matching trees or blocks
- Surface-friendly paths
- The lowest reachable log in a tree
- Connected logs from the same tree
- Temporary blacklisting of unreachable targets

Terrain tunneling is disabled for normal wood collection, preventing the bot from mining through mountains just to reach a tree.

### Underground resources

Ore collection uses a separate strategy that can allow controlled digging and underground pathfinding. Unreachable or invalid targets are not chased indefinitely.

### Amount modes

**Dig out an area** (*Work* tab, rule action `dig-area`, agent tool `dig_area`) clears everything between two corners from the top down, or digs a tunnel of any width and height in front of the bot. Chests, beds and blocks next to lava stay and are reported at the end. An interrupted job goes on where it stopped.

Gather and mining actions expose two different amount semantics:

| Mode | Example with 10 items already in inventory |
|---|---|
| **Add `+N`** | Request 10 → final target is 20 |
| **Target total `N`** | Request 10 → task is already complete |

This distinction is important for automation commands versus build/craft dependency planning.

### Dropped items

The bot can collect item entities produced by mining, tree cutting, crafting, combat, or manual drops. Collection is verified against inventory changes rather than assuming that walking near an entity succeeded.

---

## Crafting and dependency planning

The smart crafting layer recursively resolves recipes and their source materials.

Examples:

```text
spruce_planks
└─ spruce_log

dark_oak_fence
├─ dark_oak_planks
│  └─ dark_oak_log
└─ sticks
   └─ planks

iron_ingot
├─ raw_iron / iron_ore
└─ furnace fuel
```

The planner can:

- Use items already in inventory
- Pick up nearby dropped items
- Withdraw from nearby storage
- Resolve and craft intermediate ingredients
- Gather missing raw materials
- Use furnace-based production when required
- Continue a larger build or task after materials become available

---

## Storage and shulker-box support

The storage layer can search and withdraw matching materials from:

- Chests
- Trapped chests
- Barrels
- Shulker boxes placed in the world
- Shulker boxes carried in the bot inventory

World storage is opened but not destroyed. A portable shulker can be placed temporarily at a safe position, opened, used, and then broken and collected again. If recovery cannot be verified, the operation fails visibly instead of silently losing the box.

---

## Schematic building

Supported formats:

```text
WorldEdit:   .schem / .schematic
Litematica:  .litematic
CaYa JSON:   .caya.json
```

The build system provides:

- Schematic library and upload interface
- Size and block-count preview
- Rotation: `0°`, `90°`, `180°`, `270°`
- Mirror X and Mirror Z
- Bot-position or custom origin
- Nearby-first or layer-first placement
- Live block animation and recent-block history
- Real-time material requirements
- Automatic missing-material collection
- Partial building when not every material is available
- Crafting and storage integration
- Scaffold block configuration
- Scaffold cleanup
- Placed, skipped and failed counters
- Cancellation and task interruption recovery

Temporary placement failures can be retried. Material usage and the remaining material table are updated during the build rather than being calculated only once at the beginning.

---

## Movement system

The movement layer is built around `mineflayer-pathfinder` with additional project-level safety and stability logic.

Capabilities include:

- Go to coordinates
- Follow a player with configurable distance
- Saved waypoints
- Controlled sprint behavior
- Smooth/humanized turning
- Stuck detection and route refresh
- Edge and drop safety
- Optional gap bridging
- Parkour attempts before bridging
- Configurable 2–4 block gap handling
- Ladder, vine and scaffolding climbing
- Water-current and surface assistance
- Controlled digging and scaffold policies per task type

Movement ownership is coordinated between pathfinding, combat, building, survival, and manual controls to reduce conflicting look or key-state updates.

---

## Combat and companion behavior

Combat is configurable per bot.

Available behavior includes:

- Direct player attack
- Hostile-mob clearing
- Self-defense against mobs, players, both, or neither
- Fleeing at a configured health threshold
- Protecting one or more players
- Follow/attack/protect companion toggles
- Target reach, reaction delay, turn speed and CPS limits
- Weapon selection
- Optional nearby-threat cleave behavior
- Death-position and loot-recovery support
- Unreachable-target detection and temporary target suppression
- Hunter / lock-on, with scan, chase, and flee settings. While it is on, other actions stay locked and chat still works

The project intentionally avoids teleporting, attacking through walls, or instantaneous aim snapping.

---

## Survival systems

Survival behavior can be configured separately for each bot:

- Automatic eating below a hunger threshold
- Food blacklist
- Food acquisition, hunting and cooking workflows
- Water-surface and land-seeking guard
- Fire, lava and magma escape logic
- Optional water-bucket use during hazard escape
- Empty-bucket water/lava collection
- Fall-risk estimation
- MLG-style landing with a water or powder snow bucket, scaffolding, a ladder or vine on a wall, hay, slime or a cobweb; a totem in the other hand when nothing fits
- Optional recovery of placed water, powder snow and blocks

Fall protection is best-effort and depends on latency, available inventory, the server tick rate, anti-cheat behavior, and the geometry below the bot.

---

## Inventory and chat

### Inventory

The panel displays:

- Armor slots
- Offhand
- Main inventory
- Hotbar and selected slot
- Stack count
- Durability
- Enchantments

Available actions include selecting, equipping and using items, together with configurable keep/banned-item policies.

#### Drop-specific-items automation

Automation rules can remove inventory items without relying on a generic full-stack drop command. The action supports:

- **Drop `N` items** — discard up to an exact requested amount
- **Drop all matches** — discard every matching inventory stack
- **Keep `N`, drop the excess** — retain a minimum stock and discard only the surplus
- **Exact name** or **name contains** matching
- Optional protection for items in the bot's `keepItems` list
- Optional failure when no matching item exists
- Optional full-amount enforcement
- Task-result capture through fields such as `{dropResult.status}` and `{dropResult.progressDone}`

Equipment and offhand slots remain protected. Because dropping is irreversible, interrupted drop tasks are not silently requeued.

### Chat

The chat interface separates Minecraft chat from internal application logs. System errors and task diagnostics stay in the panel unless a user-created automation explicitly sends a Minecraft message.

Chat-triggered rules can be restricted to each bot's **authorized player list**. A global rate limiter reduces spam and kick risk.

---

## Full cancellation and task priorities

The task system follows a priority model similar to:

```text
survival emergency
> self-defense
> direct user command
> automation work
> idle behavior
```

A full cancellation operation stops more than the visible queue. It also invalidates active automation runs, clears movement goals, releases control states, cancels digging/build helpers, and prevents the same automation from immediately recreating the task during a short suppression window.

---

## Accounts, 24/7, Discord, and view

These controls live on the bot page and in Settings. Each one stays off until you turn it on.

### Microsoft accounts

Bots can join online-mode servers with a Microsoft account. Offline bots stay offline. Sign in from **Accounts** with the device code. The panel keeps the cache and does not ask again until the session expires or you sign out. One account cannot be online on two bots at once. Details: [docs/microsoft-auth.md](docs/microsoft-auth.md).

### 24/7 mode

The header **Autostart** checkbox and the one on the **24/7** tab are the same setting. When it is on, the bot joins after the panel opens. An optional delay of 0–300 seconds waits before that join.

A bot that is already started retries after a drop or kick: 5 seconds, then 10, 30, and 60. A ban, whitelist, duplicate login, or Microsoft auth failure stops those retries.

Anti-AFK is separate and off by default. The tab sets the move (mixed, look, sneak, jump, swing, or step), the seconds between moves (5–600), and how long sneak, jump, and step stay held (100–2000 ms). While it is on, goto, combat, building, farming, and other tasks are refused. Chat still works. There is no sprint. Details: [docs/always-on.md](docs/always-on.md).

### Server login

The bot's **Settings** tab can send a server password in three ways: only when a server line asks, on every join, or register on the first join and login after that. `/login` and `/register` can send the password once, twice, or through a custom command that contains `{password}`. A player line such as `<Steve> /login` does not send the password. The secret is stored encrypted in `data/login-secrets.json.sealed`, exactly as typed. Chat shows the command with the password replaced by dots.

### Discord

Discord is optional. A webhook can report death, disconnect, reconnect, mention, whisper, task finished, task failed, and low health. Slash commands need a bot token and a guild id. The chat bridge posts Minecraft lines as `[MC]` and writes Discord lines back as `[Discord]`. Tokens and webhook URLs are stored locally and masked in status. Details: [docs/discord.md](docs/discord.md).

### Bot view

The **Map & control** tab shows the area from above, or in 3D from the bot's eyes. **3D** opens a page on `127.0.0.1` only while that tab sends a heartbeat. Closing it stops the page after about 20 seconds. A snapshot is a still first-person PNG, up to 1280×720, and does not turn the bot. `canvas` and headless WebGL ship with the panel. Bots on versions newer than the viewer's textures (for example 26.x through ViaVersion) render with 1.21.4 textures and a short note; blocks 1.21.4 lacks are drawn as the closest older block, a full block with no match as stone, and anything else is skipped. Creatures the viewer has no model for are drawn as the one that looks most like them, dropped items as a small box. The whole 1.18+ height (y -64 to 319) is drawn, so flat worlds and underground bots show too. Details: [docs/viewer.md](docs/viewer.md).

### Menus and bulk actions

The **Inventory** tab shows the open menu (custom names, lore, slot numbers) with a **Use held item** button and left, right or shift clicks. On the **Dashboard**, tick the checkbox on each bot card and use **Actions for selected bots** to run the same action on all of them. The **Chat** tab lists the commands the server sent for this bot; clicking a row fills the chat box and does not send it. REST: `GET /api/bots/:id/window`, `POST /api/bots/:id/gui`, `POST /api/bots/bulk-action`. The read-only MCP tool is `server_commands`. Details: [docs/gui-and-bulk.md](docs/gui-and-bulk.md).

In **Automations** the **Menu** category has the actions *Use held item*, *Select hotbar slot*, *Click menu slot* (by item name or lore, or by slot number) and *Close menu*, and the **Window opened** trigger fires when a menu whose title contains the given text opens. The ready rule **Join a game mode from the lobby** waits 2 s after `bot_spawned`, right-clicks the compass and clicks the mode by name. Rules with these actions can also be created over MCP with `template_import` (`apply: true`).

---

## Architecture

```mermaid
flowchart LR
    Browser[React Web Panel] <-->|REST + Socket.IO| API[Express / Socket.IO Server]
    API --> Manager[BotManager]
    API --> Rules[Automation RuleEngine]
    Manager --> B1[BotInstance 1]
    Manager --> B2[BotInstance 2]
    Manager --> BN[BotInstance N]

    Rules --> B1
    Rules --> B2
    Rules --> BN

    B1 --> Queue1[Priority TaskQueue]
    B1 --> Modules1[Movement · Combat · Survival · Gather · Craft · Build]
    B2 --> Queue2[Priority TaskQueue]
    B2 --> Modules2[Movement · Combat · Survival · Gather · Craft · Build]

    B1 <-->|Minecraft protocol| Server[Minecraft Java Server]
    B2 <-->|Minecraft protocol| Server
    BN <-->|Minecraft protocol| Server

    API <--> Data[(data/*.json + schematics + logs)]
```

### Technology stack

| Layer | Technology |
|---|---|
| Bot runtime | Mineflayer |
| Pathfinding | mineflayer-pathfinder |
| Tool selection | mineflayer-tool |
| Armor handling | mineflayer-armor-manager |
| Schematic parsing | prismarine-schematic, prismarine-nbt |
| Backend | Node.js, Express, Socket.IO, TypeScript |
| Frontend | React, React Router, Zustand, Vite, Tailwind CSS |
| Persistence | Local JSON and file storage |

---

## Project structure

```text
Minecraft-CaYa-Bot-Panel/
├─ data/                         Local persistent state
│  ├─ bots.json
│  ├─ servers.json
│  ├─ rules.json
│  ├─ waypoints.json
│  ├─ schematics/
│  └─ logs/
├─ scripts/                      Smoke and behavior test scripts
├─ server/
│  └─ src/
│     ├─ api/                    REST and Socket.IO adapters
│     ├─ constants/              Shared event names
│     ├─ core/                   BotManager, BotInstance, TaskQueue
│     ├─ modules/
│     │  ├─ agent/               MCP endpoint, Ollama agent, tool registry, memory
│     │  ├─ alwaysOn/            Autostart, anti-AFK, and the login plugin
│     │  ├─ auth/                Microsoft device-code accounts
│     │  ├─ automation/          Rules, blueprints and advanced flow nodes
│     │  ├─ discord/             Webhook events, slash commands, and the chat bridge
│     │  ├─ build/               Schematic parsing and construction
│     │  ├─ catalog/             Minecraft item/block catalog
│     │  ├─ chat/                Chat parsing
│     │  ├─ combat/              Combat and companion behavior
│     │  ├─ craft/               Crafting and recursive dependency planning
│     │  ├─ gather/              Surface, ore and drop gathering
│     │  ├─ inventory/           Inventory actions and snapshots
│     │  ├─ movement/            Pathfinding, parkour and water assistance
│     │  ├─ survival/            Food, hazard, water and fall guards
│     │  ├─ templates/           Automation template import and export
│     │  ├─ view/                Local 3D page and first-person snapshots
│     │  └─ world/               Shared world memory
│     ├─ persistence/            JSON store helpers
│     ├─ types.ts
│     └─ index.ts
├─ test-server/                  Local Flying Squid test server
├─ web/
│  └─ src/
│     ├─ components/             Bot panels and advanced flow editor
│     ├─ i18n/                   English and Turkish dictionaries
│     ├─ lib/                    API, sockets and shared UI types
│     ├─ pages/                  Dashboard, bots, accounts, rules, schematics, MCP/AI, servers, settings
│     ├─ stores/                 Zustand state
│     └─ App.tsx
├─ TODO.md                       Detailed roadmap and design decisions
├─ package.json                  npm workspaces and root scripts
└─ README.md
```

---

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start backend and web panel in development mode |
| `npm run dev:server` | Start only the backend |
| `npm run dev:web` | Start only the Vite frontend |
| `npm run typecheck` | Run strict TypeScript checks in both workspaces |
| `npm run build` | Build backend and frontend for production |
| `npm run start -w server` | Start the compiled production server |
| `npm run testserver` | Start the local offline test server on `127.0.0.1:25566` |
| `npm run smoke` | Run an end-to-end smoke test |
| `npm run test:combat` | Run combat-focused checks |
| `npm run test:full` | Run the broader behavior suite |
| `npm run test:grok` | Run the extended smoke suite included in the repository |
| `npm run test:movement` | Fall damage, planned jumps and routes, the save with a bucket, door, look, and food rules. No server |
| `npm run test:build-rules` | Placement, facing, scaffold, schematic, and weapon rules. No server |
| `npm run test:build` | Checks that `npm run build` wrote `server/dist` and `web/dist` |
| `npm run test:baseline` | Current-behavior contract, including chat, flat movement, the flying-squid parkour course (gap, stairs, ladder, a refused same-level 4-block jump, and an MLG), inventory, and job queues. Needs the API and `npm run testserver` |
| `npm run test:platform` | Always-on backoff, login-plugin prompts, template validation, Discord bridge rules, window and bulk helpers, and the 26.x viewer fallback (block translation, every-block and below-y=0 renders). See `docs/always-on.md`, `docs/discord.md`, `docs/templates.md`, and `docs/viewer.md` |
| `npm run test:security` | Secret encryption and migration, webhook URL rules, Host/Origin rules, ACL arguments, viewer limits. No server |
| `npm run test:packaging` | Windows package config (Setup and portable zip, checksums, left-out Bedrock data and viewer build textures) and that viewer, Discord, canvas and gl ship with the app. No server |
| `npm run test:protocol` | 1.21.2+ movement packets (input, rotation, sprint ids, tick end, teleports, attributes), what a server says about digs, and ViaProxy helpers. No server. The live anti-cheat check is in `test-server/README.md` |
| `npm run test:gui` | Use held item, menu reads and clicks, and bulk actions over REST and MCP against the test server's "Server Selector" compass menu. Needs the API and `npm run testserver` |
| `npm run test:all` | Auth, security, packaging, UI, platform, movement rules, protocol, build rules, the baseline contract, and the GUI test |
| GitHub Actions `tests` | On every push and pull request: typecheck, build, build smoke, then `test:all` against the compiled server and flying-squid |
| `npm run test:full` / `test:grok` / `smoke` | Older scenario scripts. Not part of `test:all` |

---

## Local test server

A lightweight offline test server is included for development:

```bash
npm run testserver
```

It listens on:

```text
127.0.0.1:25566
```

Then, in a second terminal:

```bash
npm run dev
npm run smoke
```

See [`test-server/README.md`](test-server/README.md) for additional test-server guidance.

---

## Data and backups

Runtime data is stored under `data/`. Keep backups of this directory before large migrations or experimental changes.

Important files include:

```text
data/servers.json       server profiles
data/bots.json          bot profiles and per-bot settings
data/rules.json         automation rules and advanced flows
data/waypoints.json     saved coordinates
data/schematics/        uploaded schematic files and index
data/logs/              application logs
data/auth/              Microsoft token cache (*.sealed, encrypted)
data/login-secrets.json.sealed   server login passwords (encrypted)
data/discord-secrets.json.sealed Discord webhook and bot token (encrypted)
data/mcp-token.json.sealed       MCP bearer token (encrypted)
data/uptime.json        session uptime and recent disconnects
```

Secret files are encrypted with a key that the desktop app keeps in the OS keychain, so they only open on the same Windows account. In plain `npm run dev` there is no keychain key: the files stay plain and the panel shows a warning banner.

Do not commit real server addresses, private player lists, token caches, or the secret files above to a public repository.

---

## Security notes

- The API binds to `127.0.0.1` by default.
- An optional panel password covers the API, the live connection and the 3D view; `/mcp` then always needs its key. It is stored as a salted scrypt hash, and repeated wrong passwords are answered more and more slowly. There is one password for everyone: no separate users or roles.
- Forgotten password: close the panel, delete `panel-auth.json` in its data folder and start it again.
- The API, Socket.IO and `/mcp` accept only loopback `Host` names and refuse requests from other web pages (`Origin` check), which blocks DNS rebinding and cross-site requests. With a password set, plain IP addresses are accepted as `Host` too. To reach the panel by a name, list it in `CAYA_ALLOWED_HOSTS` (comma separated).
- Tokens (including the MCP bearer token), webhook URLs and login passwords are encrypted at rest (see Data and backups).
- The panel speaks plain HTTP. Do not expose port `3001` to the public internet, not even with a password: use a VPN or a reverse proxy with HTTPS.
- Restrict chat-command automations to authorized player names.
- Review automation rules before enabling them on a production server.
- Keep destructive inventory and build actions behind explicit conditions.
- Use bots only on servers you own or where bot use is permitted.

---

## Troubleshooting

### `npm install` or native package errors

Remove dependencies and reinstall them on the same operating system that will run the project:

**Windows PowerShell:**

```powershell
Remove-Item -Recurse -Force node_modules
Remove-Item -Recurse -Force server/node_modules -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force web/node_modules -ErrorAction SilentlyContinue
npm install
```

Do not copy `node_modules` between Windows, Linux, macOS, WSL or Docker. Packages such as Esbuild and Rollup use platform-specific binaries.

### Panel opens but API is disconnected

Check that the backend is running on port `3001` and that another application is not using the port.

```bash
npm run dev:server
```

### Bot cannot join

Check:

- Host and port
- Selected Minecraft version
- Server online/offline authentication mode
- Username validity
- Whitelist and ban state
- ViaVersion/proxy behavior
- Kick reason in the bot log panel

### Bot repeats a failed task

Use **Reset work** or the full-cancel action. Then inspect the active automation rules, especially interval, task-failed and error branches that may recreate work.

### Bot stuck after cancelling a build

**Stop** and **Reset work** free the bot within a couple of seconds even when a server request hangs mid-flight: cancelled runners that don't unwind are force-detached from the task queue (logged as *"Task force-detached"*), all placement/equip/window operations run under hard timeouts, and pathfinder is repeatedly released until the engine fully exits. If you still see movement after a reset on some server, capture the log panel output and open an issue.

### AI agent doesn't respond

- Master switch **and** Ollama must both be enabled, a model selected, and **Agent** toggled on for the bot.
- The model must support tool calling (`llama3.1`, `qwen2.5/3`, `mistral-nemo`, `gpt-oss`…). Plain chat models fail with a clear error.
- In-game replies additionally require *Reply to in-game messages* and (by default) addressing the bot by name; whispers always count.
- For external MCP clients, the `/mcp` endpoint toggle must be on — a disabled endpoint returns HTTP 403.

### Building reports missing materials

Check whether the material is:

- Already in inventory
- Available in nearby chest/barrel/shulker storage
- Craftable from another material
- Obtainable in the current dimension and search radius
- A block state that requires special placement support

### Fall protection still fails

MLG behavior is sensitive to latency, server TPS, inventory selection, anti-cheat rules and complex landing surfaces. Treat it as emergency assistance, not guaranteed immunity.

---

## Current limitations

- Minecraft **Bedrock Edition** is not supported.
- Microsoft sign-in uses the device-code flow and a local token cache. See [docs/microsoft-auth.md](docs/microsoft-auth.md). The panel still has no multi-user web login.
- The web panel does not yet include user accounts or remote-access security.
- JSON persistence is intended for local/small deployments; a database may be preferable for large installations.
- Minecraft physics and anti-cheat behavior vary between server implementations and versions.
- Some complex blocks and redstone-oriented schematic states may require additional placement handlers.
- Automated combat, movement, MLG and building remain best-effort systems and should be monitored during real-server use.

---

## Project status

CaYa Bot Panel is under active development. The repository currently contains working implementations for multi-bot lifecycle management, Microsoft sign-in, 24/7 presence, Discord alerts, a local bot view, chat, inventory, task queues, movement, combat, survival, gathering, crafting, storage, schematic construction, localization and advanced automation flows.

The detailed development plan, acceptance criteria, design principles and future backlog are maintained in [`TODO.md`](TODO.md).

---

## Contributing

Contributions are welcome through issues and pull requests.

Before submitting a change:

```bash
npm install
npm run typecheck
npm run build
npm run test:all
```

Recommended contribution rules:

1. Keep server and web types synchronized.
2. Add new Socket.IO event names to the shared event definitions.
3. Keep user-facing strings in the English and Turkish i18n dictionaries.
4. Do not send internal logs to Minecraft chat automatically.
5. Respect task cancellation tokens in long-running operations.
6. Avoid look, movement and pathfinder ownership conflicts.
7. Document new behavior and configuration fields.
8. Add a targeted test for fixed regressions when possible.

---

## Responsible use

This software is intended for personal servers, development environments and servers where automation is explicitly permitted. Server owners may prohibit bots, automated combat, resource gathering or schematic building. You are responsible for following the rules of every server you connect to.

---

## License
Developed by CaYaDev (ÇAĞAN TURGUT)
[`MIT License`](LICENSE)

---

<p align="center">
  Built for Minecraft Java automation, experimentation and local server management.
</p>
