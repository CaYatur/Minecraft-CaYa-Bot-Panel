# Changelog

All notable changes to Minecraft CaYa Bot Panel. Dates are release dates.

## About the version numbers

The release after **1.0.4** is **3.0.5**. There was never a 2.x release and no 3.0.0–3.0.4.

The work that followed 1.0.4 (Microsoft accounts, 24/7 mode, Discord, automation templates, the bot view and the Windows installer) was first marked 1.0.5. That tag was withdrawn before it was published, and the batch was released as 3.0.5 instead, because it changed how the panel is used far more than a patch release would suggest (sign-in, stored secrets, a desktop installer). Nothing was skipped: every change between 1.0.4 and 3.0.5 is listed under 3.0.5 below. From 3.0.5 on, versions move one step at a time again.

## 3.1.0 — 2026-12-30

A tidier panel that also opens on your phone, several bots on one build, rules in plain words, an assistant that hears the game, and new work for the bots: fishing, breeding, trading, enchanting and digging out areas. Under it, a long round of trying every job in the real game, on a plain server, on one with an anti-cheat and on old versions, and mending what failed.

### Added
- **Several bots share one build.** Choose helpers in the Build tab (bots online on the same server). Each takes a part, helps with the rest when it is done, and takes over when another one leaves, is stopped or has to fight. They use what is in their inventories and in the chests nearby, and clean up their temporary blocks. A 447-block house takes three bots about a minute and one bot about two and a half. *Stop for all bots* ends it for everyone. Agent tools: `build_schematic` with `helpers`, `stop_build` with `team`.
- **Panel password and other devices.** Set a password under *Settings → Password and other devices* and open the panel from your phone or another computer in your network. Without a password nothing changes: the panel only answers on this computer.
- **Docker.** `docker-compose.yml` for a Linux server or NAS, see [docs/docker.md](docs/docker.md).
- **Parkour with a plan.** Where there is no way to walk, the bot works out a whole route of walks and jumps before the first step: gaps up to four blocks (the *Max gap* setting; three unless you change it), jumps round a wall up to three blocks long (neo jumps), under a low ceiling, round corners, up and down, onto fences, ladders and vines, and one jump after the other. It works in *Go to*, in *Follow* and in the parkour action, also on servers with an anti-cheat.
- **Players far away.** *Follow* and *Go to player* work for a player who is out of sight. The bot goes where the server's locator bar, another bot or its own memory says the player is, and looks round from there. Long ways are walked in parts, so 300 blocks are no longer too far.
- **An assistant that hears the game.** A connected MCP client can wait with `wait_for_events` until somebody writes in chat or whispers, joins, a job ends, or a bot dies or is attacked, and gets it within a second. Nothing between two calls is lost. `get_events` returns the latest without waiting. Rules have a new action, *Tell the connected assistant*, for notes in your own words.
- **Rules that explain themselves.** Each rule stands in the list as a sentence, with its last run. *Try* shows what it would do now without doing it, and the history shows every step of the last runs, or why the rule was held back. 13 ready rules to start from.
- **Fishing.** Until a number of catches or until stopped. The bot finds open water, uses up worn rods first without breaking them, and puts the catch in a chest when the inventory is full.
- **Breeding.** Feeds pairs of grown animals with food it carries, up to a herd size you set, and closes the gates it opens.
- **Villager trading.** Lists what the villagers nearby offer and trades one offer, or everything that gives or takes an item, up to a price.
- **Enchanting.** The best offer at a table nearby that experience and lapis lazuli allow, or only from a level you set.
- **Dig out an area.** Everything between two corners, from the top down, or a tunnel of any width and height in front of the bot. Chests, beds and blocks next to lava stay and are named at the end, a full inventory goes to a chest first, and an interrupted job goes on where it stopped. In the Work tab, in rules and as the agent tool `dig_area`.
- **Clay and sand from the bottom of lakes and rivers.** When there is none on land the bot dives for it, minds its air and comes up in time. While it looks round for some it sees what lies in the rivers and lakes it passes.
- **Map.** The loaded area from above with players, mobs and waypoints; press a place to send the bot there.
- **Driving by hand.** Take over a bot with W A S D and the mouse, or with buttons on a phone, over the map or from its eyes. Work in progress waits and goes on afterwards.
- **Rules at a time of day,** on chosen weekdays, also for bots that are offline, with new actions to connect and disconnect a bot. Fishing, breeding, trading and enchanting can be used in rules too.
- Eight more agent tools (102 in all): `wait_for_events`, `get_events`, `dig_area`, `go_fishing`, `breed_animals`, `look_at_trades`, `trade_with_villager`, `enchant_item`.

### Changed
- **Simpler panel.** A bot's page opens with an overview: where to go, what to get, what to say, who is near and what happened. The dashboard has a list of what happened to all bots. The MCP page is in three parts, starting with how to connect. The Build and Tasks tabs and the forms of rules show first what is needed most, advanced settings are folded away, items show their icons, and everything fits on a phone screen.
- **Fights.** The bot keeps its distance between blows, times them to the cooldown of its weapon, raises a shield against arrows and creepers, uses a bow or crossbow when the enemy is far, eats and drinks away from the enemy, holds a totem when it is weak, and flees when it is losing. Against players it hits at a run. Against a group it backs out of the ring, hits the nearest one and steps aside from arrows. An archer is met from as far as it shoots and followed on foot while it backs away, so it gets fewer shots. Critical hits, which never landed before, now do.
- **Protecting a player.** The bot knows who hit whom and goes for the attacker that is the greatest danger, player, monster or angered animal, also round a corner, and moves on to the next one without a pause. When the player has run ahead it catches up first instead of standing there for an enemy it could not reach. It leaves alone who did nothing: a friend standing by when you fall, a calm enderman, a monster in a cave below.
- **The game's own movement rules** from 1.13 on: water, soul sand, honey, slime, bushes, vines, ladders and sneaking move the bot exactly as they move a player.

### Fixes
- **Bots that stood still for a while and then went on.** Four causes. After any hiccup of the computer the bot made up for the missed steps at four times the speed, and a server with an anti-cheat pulled it back until it had caught up, or threw it out. A search for blocks could hold up every bot of the panel for half a second, many times a minute. And a bot waited up to ten seconds in front of a tree or a stone it had no way to. And one bot that worked out a hard jump held up all the others for up to half a second at a time, also in a fight.
- **Servers with an anti-cheat.** Movement, digging, placing, clicks and blows are sent in the order and at the moment the game sends them, blocks are dug from a side the bot can see, and there is the game's pause between two blocks. The bot notices when a server pulls it back or puts a dug block back, and is more careful from then on; other servers keep the full speed. Before, gathering and building on such a server mostly failed.
- **Gathering** left many drops lying, went to farther blocks first and gave up early. It takes the nearest block, digs up to five from one place before it picks them up, makes a tool when it needs one, empties a full inventory into a chest, and gets out of the hole it dug.
- **Drops in narrow holes.** The bot dug blocks whose drop fell into a hole it cannot step down into, and left it there. It prefers blocks whose drop it can get.
- **Mining** brought too little home: raw ore, ore next to lava, ore in the wall of a cave and drops in low holes are all dealt with.
- **Jobs survive a lost connection.** Gathering, mining, farming, hunting, crafting and storing go on where they stopped after the bot is back. After a death the bot does not gather again what it already had.
- **Rivers and lakes.** A bot that had to cross deep water floated on the spot for ever; it now swims across at the surface.
- **Under ice** the bot drowned. It now swims to the hole, or digs one.
- **A job given while the bot swam ashore** lost its way when the bot reached land. It goes on now.
- **Out of deep water.** The way out of a pool or lake with steep sides was found by luck only. The bot swims up, along the surface and out, and digs a step into the bank when there is none.
- **Jungles.** The bot hopped at the foot of a tree with vines without end, and hung in the air on bamboo it did not see where it was.
- **Fire, lava, falling.** Collecting stone or dirt no longer digs open a lava pocket or the ground above one, a bot does not slip into lava at a corner, and digs itself out of a shaft that lava ran into. A burning bot goes into water or pours some, gets out of lava, and puts out a bucket under itself when it falls.
- **Banned items** were still used for digging and could be put on as armour. They now stay unused in every job.
- **The best tool** was not chosen on 1.20.5 and newer when it was enchanted.
- **Builds.** Double doors, turned and mirrored schematics, neighbouring chests, flat log roofs, pools, fountains and old `.schem` files come out as planned. *Pause* really pauses, an interrupted build goes on with what is left, a hungry bot eats in between, few temporary blocks are enough, a build in a protected area stops and says why, and in creative mode blocks in the air are placed too.
- **Old versions.** Up to 1.12 builds find birch planks, red wool and oak doors, bots go through doors, and up to 1.11 they climb ladders and stairs in every direction. Fishing, trading, breeding, fights and digging were tried on 1.8.8, 1.12.2 and 1.15.2 and work there.
- **Log.** The Logs tab was empty after the page was loaded again; it shows the last 1000 entries.
- **Shut doors and gates one block above the ground.** The bot stood in front of such a door for about 12 seconds or did not get in at all. It now opens it and steps in, in about 2 seconds.
- **Trees that were none.** When material ran out in the middle of a build, the bot could cut the log posts of the house it was building. Blocks of its own build are no longer gathered.
- **A plank left under a roof corner.** While the bot climbed a tower of temporary blocks, the block for the roof could slip into its hand and end up at the foot of the tower, where it stayed; sometimes the corner was then reported as not placed.
- **Following a player who cannot be reached** kept a processor core busy and made the other bots late. The bot rests a little between its searches now, repeats the long ones only when something has changed, and starts again at once when the player or a block near them moves. On a slow computer the searches right below such a player never came to an end.
- **A build starts at once** when everything it needs is in the bag. Until now the bot first looked into every chest within 32 blocks. It does that when something is missing or runs out on the way, and then also fetches blocks to climb with; without any the build used to fail.
- **Bridging on servers with an anti-cheat**: on the edge of a bridge the bot moved on while it turned its head and clicked past the block, so blocks were refused and it lost seconds each time. It aims again right before it clicks, and clicks when the server knows where it looks.
- **A block that the server takes back** while the bot bridges a gap made it fall. It waits on the last block that holds and tries again.
- **Jumps with blocks in the bag.** A bot that carried blocks dug or built its way through a parkour. The parkour action jumps now, and *Go to* takes the jump where digging or building would take longer.
- **Adventure mode.** Ways led through blocks the bot is not allowed to break there, and it stood in front of them. They go round now.
- **One bot builds faster.** It finishes one end of a layer before it goes to the other and walks on until a temporary block is in reach. The 447-block house takes one bot about two and a half minutes, also on a server with an anti-cheat, where most of its blocks used to be missing.
- **Several mobs around a guarded player**: the bot beat one to death while the others went on hitting the player. It gives each of them one blow first, which turns them on the bot, and then finishes them. Three zombies do less than half the damage they did.
- **Guarding against players.** An attacker who ran eight blocks between two blows was taken for one who had been teleported, and the bot stood next to them for eight seconds without a blow. It goes on now, and stays with an attacker who is after the guarded player.
- **Running after a player.** The bot stopped for a moment at the end of each short way and never caught up. Over open ground it runs straight after them now, and hits somebody who runs to and fro about ten times in 20 seconds instead of once at most.
- **Over the edge after somebody else.** When the player it followed or fought fell off an edge, the bot kept running and fell after them. It stops at the edge now.
- **Jumps off ice, soul sand and honey** from the last bit of the block's edge (1.20 and later) fell short or were taken back by the server.
- **Digging on a server that lags.** When the server or the line stood still for a moment, it dropped digs without a word, and the bot saw air where a block still stood. It hears what became of its digs now, and digs those blocks again.
- **Protected land and refused blocks.** Where the server takes every block back, *Go to* clicked on for a minute and more in front of a jump it can make, or fell. After three refusals in a row it looks for a way without blocks.
- **The parkour action** could end in the middle of a jump when its time ran out. It lands first. Over open ground a few blocks below, it stepped off the course while it was still looking for a way, and none led up again. It stays on the course now, and no longer turns back in the middle of a jump on a slow computer. Closed doors and gates, hatches, cobwebs, vines and magma no longer stop it either: it walks by the same rules as *Go to* now.
- **Scaffolding** is climbed and gone down, in every walk. It was a wall for the bot.
- **Building from a hop.** Now and then the bot clicked a moment after it had taken aim and missed the block, mostly on Linux and in Docker. It aims last now.
- **A temporary block** that landed just when a build was interrupted stayed behind.
- **Falling with a bucket.** Out of some heights the ground is in reach of the bucket for a single step, and the bot missed it, or scooped the water up again at once. It pours in the right step and gets its water back, from 12 to 100 blocks up. Powder snow catches a falling bot as it does a player.
- **Falling with something else.** Powder snow buckets, scaffolding, ladders, vines, cobwebs, slime and hay never saved a bot, though they were on the list. They do now, also in the Nether, where water does not help, and the bot takes them back afterwards (cobwebs and vines with shears). A boat is off the list: who lands on one is hurt like on stone.
- **Soul sand, honey and ice next to other blocks.** Which block the bot stands on at an edge is now decided as the game does it. A server with an anti-cheat no longer pulls it back at every block of such a floor.
- **Digging beside water**: the current carried the bot away while it dug, so blocks came back and it swam up to them again. It holds its place now, sinks to the ground before it digs, and gathers up what drifts about in one go. An area that fills with water is done in about two thirds of the time.
- **Items handed to a player** could fly past them on servers with an anti-cheat: it had not taken notice of the bot looking down. The bot tilts its head step by step now.
- **Corners from inside.** A bot inside a house walked out and round the wall for each corner, and a closed room could end without a corner of its roof. Corners go in while they can still be seen from inside; a log cabin takes 36 seconds instead of 46.
- **Waiting at the start of a jump.** In vines that reach down to the ground, and on the low half of a stair, the bot stood for up to 20 seconds before it went on.
- **A temporary block stayed behind** when a player who does not take part in the build stood near it.
- **Falls at the edge of a hole.** In high grass or on a slope a following bot took a run-up where there was nothing to jump over, and could fly past the edge behind it. It walks there now.
- **Turned blocks at the end of a build.** A block that got turned while the build went on, like a gate somebody walked through from the other side, is put right before the build ends. Until now that took a second order.
- **A builder in a hole of its own.** It stood in a hole one block deep, put a block over its own head and could not jump out any more, for minutes, and its search for a way slowed down the other bots. It leaves that block for later, and when it is closed in all the same it breaks its way out at once.
- **Frozen after a teleport on 1.8.** A plain 1.8 server can lose a player it teleports far away soon after the login, and then sends no world any more. The bot stood there for good; it notices that and connects again.
- **Blocks that vanished into a decorated pot.** Put against a pot, a chiseled bookshelf or a shelf, a block went into it instead of beside it, and the build ended for want of material. The bot sneaks for those now, as it does for chests.
- **Falls while building.** An open trapdoor counted as a floor: the bot stepped onto it, or took away the block it stood on because of it. And a jump over a gap was cut short when the time for the walk ran out. None of the three happens any more.
- **Up in a tower with a hatch in the floor** the bot did not think of going down again to reach the outside, and left those blocks out.
- **Falls while building.** The bot turned to a block beside its way in the middle of a jump and came down in the hole next to it.
- **Picking up items** could end a step short of them: the bot stood beside an item until it gave up, and its own furnace or crafting table stayed behind. It steps onto them now.
- **Dropping and handing over items.** Of 20 items one could stay behind, what the bot threw to a player often flew past, and standing right beside the player it picked its own things up again. The exact number is dropped now, it lands at the player's feet and out of the bot's reach, and the bot waits a moment for somebody who is walking.
- **Jobs right after joining, a death or a teleport** looked round before the world had come in and ended with nothing done. They wait for it now. Tilling, planting and harvesting that got nothing done count as failed and say why.
- **Digging out a long area** ended at the edge of what was loaded at the start. The bot goes on to the rest.
- **Digging under water.** The bot swam up between two blocks and dug the next one afloat, which takes five times as long, or gave it up. It stays at work while it has air.
- **Shut hatches.** The bot stood on a trapdoor over a ladder or a drop, or hung below one, and never opened it. It opens wooden ones on its way up and down now, on old versions too. While building it could open the one it stood on and fall to the ground; it steps aside first.
- **Falls while building.** Down from a roof the bot jumped seven blocks although there was a ladder, until it died of it. It takes the way that does not hurt. It also dug away the block that carried it by the edge of its feet, stepped onto a bridge that was not finished, let go of the keys in the middle of a jump, and walked round a corner with no floor. High up it now goes back to the building before it takes its own bridge away.
- **Building on top of a ladder.** The bot let go one block below its place, slid all the way down and climbed up again, for every block.
- **Building goes on sooner** where a place cannot be reached: the bot tries the next one instead of searching for ten seconds.
- **Decorated pots** that stand wrong are taken up whole. Broken with a tool they fell into bricks, and the build ran out of pots.
- **Slow servers.** With a long delay the bot opened a hatch and shut it again.
- **Down a ladder in a narrow shaft** the bot sometimes bobbed on the spot for seconds.
- **Air.** The bot took the air of any animal or player under water nearby for its own.
- **Ladders.** From beside a ladder the bot ran against its edge, and where the way out lies a block above the top it let go and slid all the way down, again and again. It gets on from the side and climbs out over the top now.
- **Long searches for a way** moved steps on ladders and slabs up or down by a block each time the bot looked again, so it walked to places that were not there.
- **Waiting beside the block.** A building bot that stood on a carpet or a slab waited seven seconds before it went on, and it gave up long walks up a tower halfway.
- **Doorways.** Bots pass beside the open leaf instead of brushing it, get out again when they are stuck in a door, and open a shut door that a jump leads into.
- **Enchantments of items** show again on 1.20.5 and newer, also those in books.
- **Rules with an advanced flow** were listed with nothing after THEN, and two hints in the English panel were in Turkish.
- **Stopped bots** kept their memory, about 20 MB each, and their movement timer went on running until the panel was closed. Both end with the bot now.
- **Rules on a timer or on an item count** started their wait again each time any rule was saved, so an hourly rule could be put off for a whole evening.
- **Rules for low health or hunger ran with every join**, because the bot took both for 0 until the server had sent them.
- **Go to in a rule** went to a saved place even when coordinates were given, and refused the coordinate 0.
- **The 3D view** drew no stairs at all, and dropped items and newer creatures as bright pink boxes.
- **Advancements and deaths** were taken for chat of the player, so a rule or the agent could answer to them.
- **A builder on a roof without a way down** searched for a way all around for minutes. It opens the roof for a moment, goes in and repairs it.
- **Errors and progress in Turkish** turned up in the English panel, in Discord messages and in what an assistant was told. They are in English everywhere now.
- **Materials** of a build are listed by the item you need: *torch*, not *wall_torch*.
- **Editing a rule** kept only the fields the form shows; the others are now kept.

## 3.0.10 — 2026-12-22

Building, storage and gathering ([#16](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/16), [#19](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/19)), and fixes for the MCP tools ([#46](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/46)–[#49](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/49)).

### Added
- **The bot makes its own storage** ([#19](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/19)). When it deposits and no chest or barrel is in range, it first walks to a chest it remembers (up to 96 blocks). If there is none it places a chest next to itself, crafted from the wood it carries (3 logs are enough, table included). It does not go out to cut trees for it, and leaves farmland alone. Can be turned off in the bot's Inventory tab ("Place a chest when none is near").
- **Builds fetch materials in stages** ([#19](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/19)). A trip to storage now brings everything the next blocks need, as far as the inventory goes, and opens each chest once. A 96-block build with 8 materials opened the chest 2 times instead of 9.
- **Builds high in the air** ([#16](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/16)). Blocks the bot could not reach from the ground (a roof on a pillar, the top of a tower) made it walk to and fro below them until the build failed. It now puts up a one-wide tower of temporary blocks next to them, outside the cells the build still needs, and takes it down again. It needs dirt or another scaffold block with it (in creative it takes its own), and *Allow placing blocks* has to be on. Two test builds that 3.0.9 did not finish, a 7x7 roof on a pillar 9 up and a 12 high tower, now come out complete.

### Fixes
- **Temporary blocks left behind.** Blocks the bot placed on its way during a build were not all remembered, and ones out of reach stayed. They are now taken down from the top, looked at once more at the end, and what really could not be removed is reported.
- **Digging through its own building.** The route finder broke finished blocks as a shortcut, which then had to be repaired. It now goes round them, and only breaks out when the bot is walled in. Doors and gates it walked through while building are closed at the end.
- **Stuck after bridging.** When a route changed right after the bot had placed a bridge block, it kept pushing toward the old spot and no new target got it moving again.
- **Gathering on slopes** was slow, because the bot kept trying to get drops that had rolled out of reach. It steps straight onto a drop that is close and safe to step to, leaves one it cannot get to and digs somewhere else, and digs itself out of a pit it is stuck in (through natural ground only).
- **Two parkours** ([#41](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/41)). Following a player off the side of a ladder top, the bot jumped from the ladder and slid down; it now steps onto the block first. Goto hopped diagonally onto the thin edge of a closed iron door and slipped off; it now goes straight over the wall.
- **Hanging, wall-mounted and turned blocks in builds** ([#16](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/16)). Upside-down stairs, top slabs, hanging lanterns, ladders, wall torches, buttons and levers are now clicked against the block they belong to, and wait for it when it is still to be built. Stairs, chests, furnaces, doors, gates and beds keep the direction the schematic asks for. Next to a chest, furnace or door the bot sneaks to place instead of opening it. In a test house with 162 blocks, 3.0.9 got 6 to 9 of them wrong; now all of them match.
- **Gathering dug buried blocks** right under the bot, where the drop could not be picked up. It now takes blocks it can walk up to first, instead of ones buried or in a cave below, and looks around for them before it gives up.
- **collect_blocks** crashed on a block without a position ([#46](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/46)).
- **mine_ore** did not pick up raw iron, copper and gold ([#47](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/47)).
- **craft_item** chose recipes it could not read ([#48](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/48)).
- **deposit_items** reported a failure although the items were stored ([#49](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/49)).
- **Crafting with shared raw materials.** A wooden pickaxe from 3 planks and some logs failed with "Recipe not applicable", because the sticks used up the planks of the head. The bot now checks all ingredients again before it crafts, makes the crafting table first, uses the wood it holds or the trees nearby instead of a random wood type, and no longer gathers more smelting input than it needs. The craft preview counts the same way.
- **Crafting several at once** lost some of the crafts on 1.21.x (5 logs gave 12 planks instead of 16), and the chain then stopped. Crafts now go one at a time with a short pause.
- **Making room during a build** put every unprotected item into the chest instead of just enough to free a few slots.
- **Entity teleports on 1.21.2+** with relative coordinates or rotation were read as absolute, so an entity could end up near 0,0 or face the wrong way.

## 3.0.9 — 2026-12-09

Bug-fix release for [#44](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/44).

### Fixes
- **Backend froze a few seconds after a bot joined some servers** ([#44](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/44)). The panel showed "Connection to the panel backend was lost" about 30 seconds later, and the server kicked the bot with "Invalid move player packet received". When an entity near the bot, or the bot itself, ended up with a position, velocity or yaw that is not a number (NaN or infinite), the line-of-sight check used by self-defense looped forever and the whole backend stopped. A NaN velocity also hung the physics while sneaking, and a NaN yaw was sent to the server. These values are now ignored: such raycasts hit nothing, such look targets are skipped, the bot's own velocity, yaw and pitch are checked before each physics step, and such entities are dropped. The first time this happens on a connection the bot log shows a warning with the bad value and the last packets received, so the source can be found.
- **Server command list on servers with many plugins.** Reading the command list (`declare_commands`) had a work limit per top-level command, so on a server with hundreds of plugin commands one packet could keep the backend busy for about 10 seconds. The limit now covers the whole list: 300 commands over a shared subtree went from 9.3 s to under 50 ms, and every command still gets a line.
- **Panel stuck on "Connection to the panel backend was lost".** When the backend process stopped while the window was open (a crash, an antivirus, out of memory), the desktop app never started it again and the panel kept reconnecting forever ([#44](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/44)). It is now restarted on the same port within a few seconds and the page reconnects by itself. After 5 stops in 5 minutes the app stops retrying and shows where the log is. `server-console.log` keeps the lines from before a restart, so the cause can be found.
- **Iron doors with a button, lever or pressure plate.** 3.0.8 made every closed iron door a wall for route finding, so the bot no longer walked up to one and never pressed the button or lever beside it (3.0.7 passed 16 of 16 such doors, 3.0.8 8 of 16). A closed iron door is now a wall only when no button, lever or pressure plate is within reach; otherwise the bot presses it and walks through (16 of 16).

## 3.0.8 — 2026-11-24

Bug-fix and feature release for [#34](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/34).

### Fixes
- **Bots can walk on 1.21.2+ servers with an anti-cheat.** A bot joining as 26.x (or 1.21.2+) could use items and place blocks but was pulled back on every step, so follow, goto and building never moved it. mineflayer never sent `tick_end`, sent `player_input` only for sneaking, sent a yaw that lagged the direction it walked, and on 1.21.6+ sent "start sprinting" with an old id that the server reads as "start riding jump". The panel now sends the input, rotation, sprint and tick packets the way the game client does. On a Paper + ViaVersion + GrimAC test server the bot went from hundreds of Grim flags and no movement to walking, following and jumping with none. Older versions keep mineflayer's packets. Set `CAYA_PROTOCOL_COMPAT=off` to turn this off. See [#34](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/34).
- **4-block gaps.** The sprint jump takes off on the last tick the bot still stands on the edge. Where that last tick falls depended on where the run started (0.01 to 0.25 blocks past the support edge), and from the near end a 4-block jump fell short about half the time. Before the run the bot now simulates it and, if needed, sneaks back a few hundredths of a block so it leaves from the far end. Once across it stops instead of running on. Goto and follow jump a 4-block gap when there is no walking path, also when the player is already across and off to the side (with Parkour max gap set to 4; the default is 3).
- **Following across 2–3 block gaps.** When the bot already stood on the edge, pathfinder would not jump without a run-up and the bot waited about 10 seconds. It now takes that jump with a run-up, and the follow goal is refreshed when the bot is idle short of a player who stopped: following a player who jumped a gap went from 12 s to under 2 s.
- **Finding the way to the player inside builds.** In a build with floors, beams and ladders, follow searched for 4 seconds, timed out every time, and parked the bot under the player. Searches now start with a small detour budget and widen only when nothing fits, so the search no longer floods the terrain below (the shortest route within the budget is still found). When no route is found, the bot walks the route the player took, in short legs, and copies the player's jumps. It no longer follows a best-effort path down into a place it cannot leave, and no 3+ block jump (or 2 up) is planned where there is no room for a run-up (for example sideways off a 1-wide beam); a standing 2-block jump from beam to beam still works.
- **Spiral ladders.** On ladders that wrap around a pillar (each rung on the next face, one block up), the bot let go between two rungs and fell, then tried the same thing again. Diagonal rung-to-rung moves are now planned, and the bot only pushes toward the next rung when a short physics look-ahead says it will catch it. On the reporter-style test world the spiral was climbed in one go in 18 of 18 runs, from near and far, with the player standing still or walking.
- **Leaving a ladder at the top.** A bot following a player who stood on the only block next to the top of a ladder kept climbing and sliding on the last rung. Goals no longer end while the bot hangs on a ladder, and no long jump is planned from a ladder, so the bot steps off onto the block (a 1-block hop from a ladder onto a wall top is still used).
- **Teleported bots.** After a `/tp` (or any server teleport) the bot kept walking the route it had planned from the old spot, and a jump planned there could send it off toward a block 9 blocks away. The route, the walk along the player's trail and the search are now re-planned from where the bot is, and the parkour helper only takes a jump pathfinder could have planned from here, never longer than Parkour max gap. A jump under way ends on a stop or a teleport.
- **Jumps are rehearsed before they are taken.** Before a jump the bot runs it in the physics engine: a jump under a low ceiling, or one that would fly past a 1x1 pillar or the end of a beam, is not attempted (the bot stays put instead of falling). Over a narrow or lower landing it lets go of forward and brakes in the air, onto a 1x1 pillar it uses a walking jump, and a 1-block gap with a drop is a short hop instead of a sprint jump that flew over the beam below. A jump pathfinder has already started is never cut into, and follow and goto re-plan only once the bot stands again (a re-plan let go of every key in mid-air and the jump fell short). Pathfinder no longer plans a 3-across, 1-up jump itself; the rehearsed jump takes it when it is the only way.
- **More jumps are found.** Landings one or two blocks to the side (diagonal and corner jumps) are found, a gap is measured to the first block past it (a 3-block gap was taken as a 4 to a farther block), and goto tries a jump toward the target before an unbounded search (that search could time out in a large build and the jump was never tried).
- **Swimming out of deep water.** Pathfinder never plans a jump out of water, so a pool two blocks deep with a ledge on the far side had no way across: the bot swam back to where it came in. It now swims up against the ledge and climbs out.
- **GrimAC setbacks.** After a server setback mineflayer marked the bot as airborne; with air speed its next step missed again and GrimAC set it back every tick for as long as it kept moving, so it stood at a jump lip. On 1.21.2+ the bot now keeps its ground state across a setback like the game does, stands up for a few ticks after sneaking before it sprints, restarts a run-up that was set back, and lets go of all keys for a moment when several setbacks come in a row. On the GrimAC test server 4-block, up and down gap jumps now pass with no flags.
- **Following a moving player across gaps.** When the player moved while the bot was in the air, pathfinder re-planned from the block behind the bot and turned it round mid-jump, so it fell short (on a test maze of floating platforms, following a leader bot failed 7 of 18 routes, against 2 for 3.0.7). The follow goal now waits until the bot stands again: 17–18 of 18 over five runs. The parkour helper also takes a jump on pathfinder's best guess only when it gets nearer the goal, never jumps back to a block the bot has already passed, and takes over a jump onto a narrow landing only from a standstill or at the end of the route (while running, pathfinder's own jump carries it on along pillars, strips and stairs; the braked run-up took about 5 seconds a jump). After braking on a landing it steps back onto the landing block.
- **Vines and cobwebs.** Pathfinder climbed ladders only; vines are now climbed the same way. A cobweb is no longer a wall: the bot wades through it when there is no other way (never jumps through one hanging in a gap).
- **Closed iron doors** were planned through like wooden doors, and the bot pushed against one forever. A closed iron door is now a wall for route finding (an open one is still walked through).
- **Magma.** Goto planned straight across magma blocks; the fire guard then pulled the bot off its route and the goto reported "completed" where the bot stood. Routes now go round magma when a short detour does, and goto only finishes at its own target (after the fire guard moves the bot, it carries on).
- **Building walks** use the same bounded search and do not step down into pits on a best-effort path.
- **Food watch** no longer queues a failing "get food" task every 15 seconds when there is nothing to hunt: the retry interval doubles up to 10 minutes and resets once the bot has food.
- **Smaller, faster install.** The installed app was 1.2 GB in about 44,000 files, which made Setup slow. Bedrock Edition data (never used by the panel) and the 3D viewer's build-time texture files are no longer shipped; the viewer still has its texture atlases, block states and mob textures.

### Features
- **Join newer servers through ViaProxy.** When a server runs a Minecraft version the bot library does not support yet (26.3 today), the panel starts [ViaProxy](https://github.com/ViaVersion/ViaProxy) on this computer and the bot joins through it, even if the server has no ViaBackwards. Each server profile has a ViaProxy setting: Auto (default), Always or Off. It needs Java 17 or newer, downloads ViaProxy once (~47 MB, checked against its published SHA-256), and checks for a newer ViaProxy every 12 hours, so new Minecraft versions work once ViaProxy supports them, without a new panel release. Offline-mode servers only: ViaProxy cannot sign in with a Microsoft account. `CAYA_VIAPROXY_AUTO_UPDATE=off` keeps the built-in 3.4.14.
- The Minecraft version notice now says that bots join newer servers through ViaProxy, instead of saying they cannot join.
- **Portable zip.** Besides the Setup exe, the release has a portable zip: unzip it once and run the exe inside, nothing is unpacked again on each start.
- **Server command list.** The Chat tab shows the commands the connected server sent for that bot, grouped by command, with search. Clicking a row fills the chat box and does not send it. The list is replaced whenever a new command tree arrives. Every top-level command keeps at least one line when the list is cut (2,000 lines), and copies such as `minecraft:give` are hidden when `give` exists. The read-only MCP tool `server_commands` returns the same list, with an optional filter. See [#34](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/34).

### Tests
- New `npm run test:protocol` (movement packet order, sprint ids, attributes, teleports and setbacks) in `test:all`, command-list cases in `test:platform`, and player-trail, gap-landing, mid-jump follow and iron-door cases in `test:movement`. `test-server/README.md` describes the Paper + ViaVersion + GrimAC check.

### Known limitations
- On a server with GrimAC, a few moves can still be set back in mid-air (no flags are raised) and fail: step-up jumps from 1x1 block to 1x1 block, a jump up from the wall beside a ladder top, and jumps between floating platforms (on the test maze of platforms, goto reached 10–12 of 18 and following a leader bot 3–5 of about 16 across runs; walking, following and building on the ground are not affected). The spiral-ladder climb was tested on vanilla Paper only.
- Not attempted: neo jumps (around a wall), head-hitter jumps under a 2-block ceiling, spirals with one rung per side around a 2x2 core, and jumps onto fence or wall tops (pathfinder cannot stand on them). Climbing scaffolding, opening a closed trapdoor overhead, and goto over a wall beside a closed iron door (following does it) are not supported either.

## 3.0.7 — 2026-11-21

Bug-fix and feature release for [#34](https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel/issues/34).

### Fixes
- **3D view on newer Minecraft versions.** A bot that joins as 26.x (for example through ViaVersion) no longer shows "null is not supported" and a blank blue screen. The viewer only has textures up to 1.21.4, so the panel now uses those textures and shows a short note. Blocks are translated by name and properties. Blocks that 1.21.4 does not have are drawn as the closest older block, a full block with no match is drawn as stone, and anything else is skipped. Versions the viewer cannot show at all get a clear message.
- **3D view below y=0.** Blocks below y=0 and above y=255 are drawn, and the camera is placed for bots at any height, so flat worlds and underground bots no longer show an empty view.
- POV snapshots wait for all chunks to finish drawing before the frame is taken.

### Features
- **Use the held item and click menus.** A bot can right-click its held item (for example a lobby compass), read the menu that opens (titles, custom names and lore), click a slot (left, right, shift and more), switch hotbar slots and close the menu. Available in the Inventory tab, over REST and Socket.IO, and as MCP tools: `get_open_window`, `use_held_item`, `select_hotbar_slot`, `click_window_slot`, `close_window`.
- **Bulk actions on selected bots.** Every bot card on the Dashboard has a checkbox, and the "Actions for selected bots" bar runs start, stop, stop work, chat (`{bot}` becomes each bot's name), use held item, hotbar, menu slot click and close menu on all of them, with a result per bot. Also available as `POST /api/bots/bulk-action` and the `bulk_action` MCP tool.
- **Menu actions in automations.** Rules can use the held item, select a hotbar slot, click a menu slot and close the menu. A slot can be clicked by item name or lore text instead of a number, and the click waits for the menu to open. The REST, Socket.IO and MCP `click_window_slot` accept the same `item` and `waitWindowMs` options.
- **Window opened trigger** that fires when a menu whose title contains a given text opens, and a **Join game mode on spawn** blueprint (spawn, wait, use compass, click the mode by name). Rules with menu actions can be imported over MCP with `template_import`.

### Tests
- New `npm run test:gui` against a lobby "Server Selector" menu on the test server, including a spawn automation that joins a mode, plus 26.1 viewer tests in `npm run test:platform` and unit tests for the menu actions.

## 3.0.6 — 2026-10-18

Stabilization and bug-fix release.

### Security
- **Secrets are encrypted at rest.** Microsoft token caches, the Discord bot token and webhook URL, and login-plugin passwords are sealed with AES-256-GCM. The data key is kept by the desktop app's main process, protected by the OS keychain (Windows DPAPI through Electron `safeStorage`), and handed to the backend over the existing process channel.
- Microsoft sign-in uses an in-memory token cache that persists only the sealed form, so token JSON is no longer written to disk in clear text.
- Existing plaintext files (`*_live-cache.json`, `*_mca-cache.json`, `*_xbl-cache.json`, `discord-secrets.json`, `login-secrets.json`) are encrypted on first start and the plaintext copies are overwritten and deleted.
- When encryption is not available (plain `npm run dev`, or no OS keychain), the panel shows a warning banner instead of failing silently.
- The MCP bearer token is sealed the same way in `mcp-token.json.sealed` and no longer stored in `mcp.json`. An existing token is moved on first start (the old `mcp.json` is wiped and rewritten without it), so connected MCP clients keep working.
- The data folder is restricted to the current user (by SID) and SYSTEM on Windows. The ACL is set on the folder itself and inherited by everything inside, not applied file by file. It no longer skips this when `USERNAME` is empty.
- Recovery for files locked by the earlier per-file (`/T`) ACL run: on every start the panel first resets the ACLs inside the data folder to inherit from it (`icacls /reset /T`), taking ownership first if the reset is refused, and only then hardens the folder. Manual recovery, run as the same Windows user with the panel closed:

  ```bat
  icacls "%APPDATA%\caya-bot-panel\data" /reset /T /C /Q
  ```

  If that reports "Access is denied", take ownership first, then repeat the reset:

  ```bat
  takeown /F "%APPDATA%\caya-bot-panel\data" /R /D Y
  ```
- The REST API, Socket.IO and `/mcp` check the `Host` and `Origin` headers. Requests from other web pages (CSRF) and DNS-rebinding hosts are refused with 403. MCP clients and scripts that send no `Origin` keep working. Extra host names can be allowed with `CAYA_ALLOWED_HOSTS`.
- Discord webhook calls, including **Test webhook**, only go to `https://discord.com/api/webhooks/…` (or `discordapp.com`). Other URLs are rejected before any request and redirects are not followed.

### Fixes
- Login-plugin passwords are stored exactly as typed. Leading and trailing spaces are no longer trimmed.
- Closing the Microsoft sign-in dialog, or letting the device code expire, now moves the bot to **stopped** with a clear message instead of leaving it in an error or connecting state.
- The 3D bot view checks free memory first and limits how many views run at once (1–3, by CPU count). A second tab on the same bot reuses the running view instead of restarting it. The view closes when the bot disconnects or reconnects, instead of staying attached to the old connection.
- Web panel review: see the 3.0.6 UI notes in the pull request (states, validation, secret fields, translations, layout, accessibility).

### Packaging
- The Windows release ships only the **Setup (NSIS)** installer plus `SHA256SUMS.txt`. The portable exe is no longer built.
- `npm run test:packaging` checks the build config and that the viewer, Discord, canvas and headless GL modules are production dependencies, so they are copied into the installed app.

### Tests
- New `npm run test:security`: crypto round trip, tamper detection, migration of plaintext files, the encrypted token cache, untrimmed passwords, webhook URL rules, Host/Origin rules, the Windows ACL arguments and the viewer limits.

## 3.0.5 — 2026-10-18

- Microsoft (premium) device-code sign-in with several cached accounts.
- 24/7 mode: autostart with delay, reconnect after a drop, anti-AFK settings, login-plugin auto `/login` and `/register`, uptime statistics.
- Discord: webhook notices, a guild slash-command bot and a two-way chat bridge.
- Automation templates with bundled examples.
- Bot view: local 3D page and a first-person PNG for MCP.
- Windows installer (NSIS).
- Baseline, movement, build and platform test suites in CI.

## 1.0.4 — 2026-09-30

Movement, farming, gathering, MLG and protocol-update fixes.

## 1.0.0 – 1.0.3 — 2026-07 to 2026-08

First public releases.
