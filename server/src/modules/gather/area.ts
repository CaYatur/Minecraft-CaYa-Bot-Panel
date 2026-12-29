import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { digsSettled, dugBefore } from "../../core/digAnswer";
import { PRIORITY, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import { boundedOp, digCancelable, partOfBuild } from "../build/place";
import { makeRoomFor } from "../inventory/makeRoom";
import { runGoto } from "../movement";
import { holdAgainstCurrent } from "../movement/current";
import { canGetDrop, ensureToolFor, hasOpenSide, lavaBeside, safeUnder, toolToMake } from "./mine";
import { isNaturalGround, runSmartCollectDrops } from "./smartGather";

/**
 * Digs out everything between two corners, or a tunnel. From the top down in bands the bot can reach
 * from where it stands. What is left to do is read from the world each time, so a job that was
 * interrupted goes on where it stopped.
 */

export interface Box {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}
type Cell = { x: number; y: number; z: number };

export const MAX_SIDE = 128;
export const MAX_CELLS = 32_768;
const BAND = 3;
const REACH = 4.3;
/** so many blocks are dug in the water before the bot gathers up what came of them */
const AFLOAT = 20;
/** things in them would lie about, or a trap would go off */
const KEEP = /chest|barrel|shulker_box|hopper|furnace|smoker|dispenser|dropper|crafter|brewing_stand|spawner|vault|^tnt$|^bedrock$|portal|_bed$|decorated_pot/;

const DIRECTIONS: Record<string, [number, number]> = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };

const num = (v: unknown): number | null => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? null : Math.floor(Number(v)));

/** The box of a request: two corners, or a tunnel that starts in front of the bot. */
export function boxFrom(input: Record<string, unknown>, bot?: { position: Cell; yaw: number }): Box {
  const length = num(input.length);
  let a: Cell;
  let b: Cell;
  if (length !== null) {
    if (!bot) throw new Error("The bot has to be online to start a tunnel.");
    if (length < 1) throw new Error("How long should the tunnel be?");
    const width = Math.max(1, num(input.width) ?? 1);
    const height = Math.max(2, num(input.height) ?? 2);
    const asked = String(input.direction ?? "").toLowerCase();
    // yaw 0 looks north and grows to the left
    const turned = ((Math.round(bot.yaw / (Math.PI / 2)) % 4) + 4) % 4;
    const [dx, dz] = DIRECTIONS[asked] ?? DIRECTIONS[["north", "west", "south", "east"][turned]!]!;
    const [x, y, z] = [Math.floor(bot.position.x), Math.floor(bot.position.y + 0.01), Math.floor(bot.position.z)];
    const left = Math.floor((width - 1) / 2);
    const right = width - 1 - left;
    // the side is a quarter turn to the right
    const [sx, sz] = [-dz, dx];
    a = { x: x + dx - sx * left, y, z: z + dz - sz * left };
    b = { x: x + dx * length + sx * right, y: y + height - 1, z: z + dz * length + sz * right };
  } else {
    const all = ["x1", "y1", "z1", "x2", "y2", "z2"].map((k) => num(input[k]));
    if (all.some((v) => v === null)) throw new Error("Two corners are needed: x1 y1 z1 and x2 y2 z2.");
    a = { x: all[0]!, y: all[1]!, z: all[2]! };
    b = { x: all[3]!, y: all[4]!, z: all[5]! };
  }
  const box = {
    min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) },
    max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) }
  };
  const size = [box.max.x - box.min.x + 1, box.max.y - box.min.y + 1, box.max.z - box.min.z + 1];
  if (size.some((n) => n > MAX_SIDE)) throw new Error(`An area can be ${MAX_SIDE} blocks long at most.`);
  if (size[0]! * size[1]! * size[2]! > MAX_CELLS) throw new Error(`That is ${size[0]! * size[1]! * size[2]!} blocks, ${MAX_CELLS} are the most for one job.`);
  return box;
}

/** From the top down, so nothing is left over the bot and it does not have to climb. */
export function bandsOf(box: Box): Array<[lo: number, hi: number]> {
  const out: Array<[number, number]> = [];
  for (let hi = box.max.y; hi >= box.min.y; hi -= BAND) out.push([Math.max(box.min.y, hi - BAND + 1), hi]);
  return out;
}

type Why = "lava" | "keep" | "tool" | "hard" | "away" | "build";
const REASON: Record<Why, string> = {
  lava: "next to lava",
  keep: "containers, beds and the like",
  tool: "need a better tool",
  hard: "cannot be broken",
  away: "could not be reached",
  build: "belong to a build"
};

const keyOf = (p: Cell) => `${p.x},${p.y},${p.z}`;
const empty = (b: { name: string } | null | undefined) => !b || /^(cave_|void_)?air$|water$|lava$|bubble_column/.test(b.name);

/** The nearest part of the area the server has not sent yet; to `scan` it looks like air. */
export function unloadedPart(box: Box, from: { x: number; z: number }, loaded: (x: number, z: number) => boolean): { x: number; z: number } | null {
  let best: { x: number; z: number } | null = null;
  let far = Infinity;
  for (let cx = box.min.x >> 4; cx <= box.max.x >> 4; cx++)
    for (let cz = box.min.z >> 4; cz <= box.max.z >> 4; cz++) {
      const x = Math.min(box.max.x, cx * 16 + 15, Math.max(box.min.x, cx * 16, Math.floor(from.x)));
      const z = Math.min(box.max.z, cz * 16 + 15, Math.max(box.min.z, cz * 16, Math.floor(from.z)));
      const d = Math.hypot(x + 0.5 - from.x, z + 0.5 - from.z);
      if (d < far && !loaded(x, z)) [best, far] = [{ x, z }, d];
    }
  return best;
}

export async function runDigArea(instance: BotInstance, box: Box, token: TaskToken, report: ProgressFn): Promise<void> {
  const bot = instance.bot as Bot | null;
  if (!bot?.entity || instance.status !== "online") throw new Error("Bot is not online.");
  const log = instance.getLogger();
  const at = (x: number, y: number, z: number) => bot.blockAt(new Vec3(x, y, z), false);
  const stop = () => {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    if (instance.bot !== bot || instance.status !== "online") throw new Error("Bot is not online.");
  };
  const inside = (p: Cell) => p.x >= box.min.x && p.x <= box.max.x && p.y >= box.min.y && p.y <= box.max.y && p.z >= box.min.z && p.z <= box.max.z;
  const middle = { x: (box.min.x + box.max.x) / 2, z: (box.min.z + box.max.z) / 2 };
  const nearest = {
    x: Math.min(box.max.x, Math.max(box.min.x, Math.floor(bot.entity.position.x))),
    z: Math.min(box.max.z, Math.max(box.min.z, Math.floor(bot.entity.position.z)))
  };

  // the area has to be loaded to know what is in it
  if (!at(nearest.x, box.max.y, nearest.z) || Math.hypot(bot.entity.position.x - nearest.x, bot.entity.position.z - nearest.z) > 48) {
    report({ done: 0, total: 1, label: "walking to the area" });
    await runGoto(instance, nearest.x, box.max.y, nearest.z, 6, token, () => {}, { timeoutMs: 180_000 });
    stop();
  }

  const left = new Map<string, Why>();
  const tries = new Map<string, number>();
  const hopeless = new Set<number>();
  const begun = Date.now();
  let dug = 0;
  let full = false;
  let noTool = false;

  /** Why a block stays, null when it is to be dug. */
  const keeps = (b: Block): Why | null => {
    if (KEEP.test(b.name)) return "keep";
    if (!b.diggable || b.hardness === null || b.hardness === undefined || b.hardness < 0) return "hard";
    if (partOfBuild(bot, b)) return "build";
    if (lavaBeside(at, b.position)) return "lava";
    return null;
  };
  const scan = (lo: number, hi: number): Map<string, Cell> => {
    const out = new Map<string, Cell>();
    for (let y = hi; y >= lo; y--)
      for (let x = box.min.x; x <= box.max.x; x++)
        for (let z = box.min.z; z <= box.max.z; z++) if (!empty(at(x, y, z))) out.set(`${x},${y},${z}`, { x, y, z });
    return out;
  };
  const bands = bandsOf(box);
  const beyond = () => unloadedPart(box, bot.entity.position, (x, z) => at(x, box.max.y, z) !== null);
  let inVain = 0;
  /** Goes to the part that is not loaded; false when it stays dark. */
  const toBeyond = async (): Promise<boolean> => {
    for (let to = beyond(); to && inVain < 3; to = beyond()) {
      report({ done: Math.min(dug, total), total: Math.max(total, dug, 1), label: "walking to the rest of the area" });
      await runGoto(instance, to.x, box.max.y, to.z, 8, token, () => {}, { timeoutMs: 60_000 }).catch(stop);
      stop();
      if (at(to.x, box.max.y, to.z)) return true;
      inVain++;
    }
    return false;
  };
  let total = 0;
  for (const [lo, hi] of bands) total += scan(lo, hi).size;
  if (!total && (await toBeyond())) for (const [lo, hi] of bands) total += scan(lo, hi).size;
  if (!total && !beyond()) {
    report({ done: 1, total: 1, label: "the area is already clear" });
    return;
  }
  const tell = () => report({ done: Math.min(dug, total), total: Math.max(total, dug), label: `area: ${dug} dug` });
  tell();

  const wet = () => Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater);
  const digOne = async (b: Block): Promise<boolean> => {
    const key = keyOf(b.position);
    if (bot.game?.gameMode !== "creative" && !canGetDrop(bot, b)) {
      const can = !noTool && toolToMake(bot, b, instance.config.inventory.bannedItems);
      if (!can) {
        left.set(key, "tool");
        return false;
      }
      try {
        await ensureToolFor(instance, bot, b, token, report);
      } catch (e) {
        stop();
        noTool = true;
        log.warn(e instanceof Error ? e.message : String(e));
        left.set(key, "tool");
      }
      return false; // the bot may stand somewhere else now
    }
    try {
      const tools = bot as unknown as { tool?: { equipForBlock(block: unknown, o?: object): Promise<void> } };
      await boundedOp(tools.tool?.equipForBlock(b, {}) ?? Promise.resolve(), token, 3_000, "equip tool");
      // afloat a block takes five times as long: let the bot sink to the ground first
      if (wet() && !bot.entity.onGround) {
        const letGo = holdAgainstCurrent(bot);
        let y = Infinity;
        for (let i = 0; i < 60 && wet() && !bot.entity.onGround && !token.cancelled; i++) {
          if (i >= 16 && bot.entity.position.y > y - 0.01) break; // it does not sink any more
          y = bot.entity.position.y;
          await bot.waitForTicks(1);
        }
        letGo();
        stop();
        const eye = bot.entity.position.offset(0, 1.62, 0);
        if (eye.distanceTo(b.position.offset(0.5, 0.5, 0.5)) > REACH + 0.3) return false; // down here something else is nearer
      }
      // gone by now: somebody else took it, or the server was late to say so
      if (empty(at(b.position.x, b.position.y, b.position.z))) return false;
      const wait = bot.digTime(b) * (wet() && bot.entity.onGround ? 5 : 1);
      await boundedOp(digCancelable(bot, b, token), token, Math.max(3_000, (Number.isFinite(wait) ? wait : 1_000) * 1.3 + 2_500), `dig ${b.name}`, () => bot.stopDigging());
      if (!dugBefore(bot, b.position, begun)) dug++;
      tell();
      return true;
    } catch (e) {
      stop();
      const n = (tries.get(key) ?? 0) + 1;
      tries.set(key, n);
      if (n >= 3) left.set(key, "away");
      log.debug("Gather", `area: ${b.name} ${key} not dug: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  };

  /** What the bot can dig from here: high ones first, the ground under its feet last. */
  const inReach = (lo: number, hi: number): Block | null => {
    const feet = bot.entity.position;
    const eye = feet.offset(0, 1.62, 0);
    const found: Array<{ b: Block; rank: number }> = [];
    for (let x = Math.floor(eye.x - REACH); x <= eye.x + REACH; x++)
      for (let y = Math.max(lo, Math.floor(eye.y - REACH)); y <= Math.min(hi, eye.y + REACH); y++)
        for (let z = Math.floor(eye.z - REACH); z <= eye.z + REACH; z++) {
          const p = { x, y, z };
          if (!inside(p) || left.has(keyOf(p))) continue;
          const d = Math.hypot(x + 0.5 - eye.x, y + 0.5 - eye.y, z + 0.5 - eye.z);
          if (d > REACH) continue;
          const b = at(x, y, z);
          if (!b || empty(b) || !hasOpenSide(at, p)) continue;
          // the body rests on up to four blocks
          const under = y < feet.y && y >= feet.y - 1.01 && Math.abs(x + 0.5 - feet.x) < 0.8 && Math.abs(z + 0.5 - feet.z) < 0.8;
          if (under && !safeUnder(at, p)) continue;
          found.push({ b, rank: (under ? 1_000 : 0) - (y - lo) * 10 + d });
        }
    found.sort((a, c) => a.rank - c.rank);
    for (const { b } of found) {
      const why = keeps(b);
      if (why) left.set(keyOf(b.position), why);
      else if (bot.canSeeBlock(b)) return b;
    }
    return null;
  };

  const makeRoom = async () => {
    if (full || bot.inventory.emptySlotCount() > 0) return;
    try {
      await makeRoomFor(instance, () => false, token, report);
    } catch (e) {
      stop();
      full = true;
      log.warn(`${e instanceof Error ? e.message : String(e)} — digging on, the rest stays on the ground`);
    }
  };

  // in the water things drift about: going after each one takes longer than the digging, so they wait for the others
  let owed = 0;
  const pickUp = async (last: boolean) => {
    if (!owed || full || (!last && wet() && owed < AFLOAT)) return;
    // the current spreads them, and the more there are the longer it takes
    const many = wet() || owed >= AFLOAT;
    const ms = many ? Math.min(20_000, 5_000 + owed * 700) : 5_000;
    owed = 0;
    await runSmartCollectDrops(instance, undefined, many ? 9 : 5, token, () => {}, ms, true, many ? new Set() : hopeless);
  };

  const [lowest, highest] = [box.min.y, box.max.y];
  for (let round = 0; round < 3; round++) {
    const before = dug;
    for (const [lo, hi] of bands) {
      // sand that slid down and blocks the bot stood on are above the band: look at those too
      let open = scan(lo, highest);
      let scannedAt = Date.now();
      for (;;) {
        stop();
        await makeRoom();
        stop();
        let here = 0;
        for (let next = inReach(lo, highest); next; next = inReach(lo, highest)) {
          stop();
          const key = keyOf(next.position);
          if (await digOne(next)) {
            open.delete(key);
            here++;
          }
          if (bot.inventory.emptySlotCount() === 0 && !full) break;
        }
        stop();
        owed += here;
        await pickUp(false);
        if (here) continue;

        if (Date.now() - scannedAt > 10_000) {
          open = scan(lo, highest);
          scannedAt = Date.now();
        }
        const me = bot.entity.position;
        let target: Cell | null = null;
        let best = Infinity;
        for (const [key, p] of open) {
          if (left.has(key)) continue;
          const b = at(p.x, p.y, p.z);
          if (empty(b)) {
            open.delete(key);
            continue;
          }
          const why = keeps(b!);
          if (why) {
            left.set(key, why);
            continue;
          }
          const far = Math.hypot(p.x + 0.5 - me.x, (p.y - me.y) * 2, p.z + 0.5 - me.z) + (hasOpenSide(at, p) ? 0 : 1_000);
          if (far < best) [best, target] = [far, p];
        }
        if (!target) {
          await pickUp(true);
          stop();
          // a server that lags may still say that the last ones stand
          if (await digsSettled(bot, token)) {
            stop();
            open = scan(lo, highest);
            scannedAt = Date.now();
            if ([...open.keys()].some((k) => !left.has(k))) continue;
          }
          if (!beyond() || !(await toBeyond())) break;
          open = scan(lo, highest);
          scannedAt = Date.now();
          continue;
        }
        const key = keyOf(target);
        const n = (tries.get(key) ?? 0) + 1;
        tries.set(key, n);
        try {
          await runGoto(instance, target.x, target.y, target.z, n > 1 ? 2 : 3, token, () => {}, {
            canDig: n > 1 && instance.config.movement.canDig !== false,
            allowPlace: n > 1,
            breakOnly: n > 1 ? isNaturalGround : undefined,
            parkour: n > 1,
            nearOnly: n === 1,
            timeoutMs: n > 1 ? 45_000 : 15_000
          });
        } catch (e) {
          stop();
          log.debug("Gather", `area: no way to ${key} (${n}): ${e instanceof Error ? e.message : String(e)}`);
        }
        if (n >= 3) left.set(key, "away");
      }
    }
    // what fell in from above, and what was out of reach while something else stood in the way
    for (const [key, why] of left) if (why === "away" || why === "lava") left.delete(key);
    tries.clear();
    const rest = [...scan(lowest, highest).keys()].filter((k) => !left.has(k));
    if (!rest.length || (round > 0 && dug === before)) break;
  }

  const rest = scan(lowest, highest);
  const counts = new Map<string, number>();
  for (const [key, p] of rest) {
    const why = left.get(key) ?? keeps(at(p.x, p.y, p.z)!) ?? "away";
    counts.set(why, (counts.get(why) ?? 0) + 1);
  }
  if (beyond()) counts.set("away", (counts.get("away") ?? 0) + 1);
  const text = [...counts].map(([why, n]) => `${n} ${REASON[why as Why]}`).join(", ");
  if (!dug && counts.size) throw new Error(`Nothing could be dug: ${text}`);
  report({ done: dug, total: rest.size ? dug + rest.size : dug, label: text ? `area: ${dug} dug, left: ${text}` : `area: ${dug} dug` });
  if (counts.size) log.warn(`Area around ${Math.round(middle.x)}, ${Math.round(middle.z)}: ${dug} blocks dug, left: ${text}`);
  else log.success(`Area dug out: ${dug} blocks`);
}

export function enqueueDigArea(inst: BotInstance, input: Record<string, unknown>, priority: number = PRIORITY.USER) {
  const box = boxFrom(input, inst.bot?.entity);
  const size = `${box.max.x - box.min.x + 1}×${box.max.y - box.min.y + 1}×${box.max.z - box.min.z + 1}`;
  return inst.tasks.enqueue({ type: "dig-area", label: `dig area ${size}`, priority, params: { ...box }, requeueOnPreempt: true }, () => (token, report) => runDigArea(inst, box, token, report));
}
