import type { Bot } from "mineflayer";
import type { Vec3 } from "vec3";
import { numbersClicks, ON_NUMBER } from "../../core/digAnswer";
import { isTokenAborted, type TaskToken } from "../../core/TaskQueue";
import type { Click } from "./aim";
import { sleep } from "./maneuver";
import { v3 } from "./vec3util";

/** The next movement step of the bot, after its position and look went out. Not every state has steps. */
export function nextTick(bot: Bot): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      bot.removeListener("physicsTick", done);
      // the packets of this step are written right after the event
      setImmediate(resolve);
    };
    const timer = setTimeout(done, 120);
    bot.on("physicsTick", done);
  });
}

/** Waits until the bot is down again after a jump. */
export async function landed(bot: Bot): Promise<void> {
  const inWater = () => Boolean((bot.entity as { isInWater?: boolean }).isInWater);
  for (let i = 0; i < 16 && !bot.entity.onGround && !inWater(); i++) await nextTick(bot);
}

const WALK_KEYS = ["forward", "back", "left", "right", "sprint"] as const;
const stopped = new WeakMap<Bot, number>();

/** Call it right before the walking keys are let go: the server hears of that with the next step only. */
export function noteStop(bot: Bot): void {
  const keys = (bot as unknown as { controlState?: Record<string, boolean> }).controlState;
  if (bot.pathfinder?.goal || WALK_KEYS.some((k) => keys?.[k])) stopped.set(bot, Date.now());
}

/** Lets go of the walking keys and waits until the server knows. Some refuse a click in the inventory before that. */
export async function standStill(bot: Bot): Promise<void> {
  noteStop(bot);
  try {
    bot.pathfinder?.setGoal(null);
    bot.clearControlStates();
  } catch {
    /* */
  }
  if (Date.now() - (stopped.get(bot) ?? 0) < 100) await nextTick(bot);
}

/** Turns to a direction, a wide turn in a few steps. */
export async function turnTo(bot: Bot, yaw: number, pitch: number): Promise<void> {
  const step = 1.2;
  for (let i = 0; i < 4; i++) {
    const left = Math.atan2(Math.sin(yaw - bot.entity.yaw), Math.cos(yaw - bot.entity.yaw));
    if (Math.abs(left) <= step) break;
    await bot.look(bot.entity.yaw + Math.sign(left) * step, bot.entity.pitch + (pitch - bot.entity.pitch) / 2, true);
    await nextTick(bot);
  }
  await bot.look(yaw, pitch, true);
}

/** What the server said to a click: the block is there now, it is as before, or nothing in time. */
export type Answer = "changed" | "refused" | "silent";

/** How long this server takes to answer a click, in ms. */
const answerTime = new WeakMap<Bot, number>();
/** Real clients number what they do; from 1.19 on the server names the number once it has dealt with it. */
const sequences = new WeakMap<Bot, number>();
const lastClick = new WeakMap<Bot, number>();
/** Nobody clicks faster than this. */
const CLICK_GAP_MS = 100;

/**
 * Cells in which the server took back what the bot did, although it did it right, since it last let something
 * stand. Many of them in a row: the bot is not allowed to build there.
 */
const takenBack = new WeakMap<Bot, Set<string>>();
const NONE: ReadonlySet<string> = new Set();
type At = { x: number; y: number; z: number };
export const cellsTakenBack = (bot: Bot): ReadonlySet<string> => takenBack.get(bot) ?? NONE;
export function noteTakenBack(bot: Bot, { x, y, z }: At): void {
  let cells = takenBack.get(bot);
  if (!cells) takenBack.set(bot, (cells = new Set()));
  cells.add(`${x},${y},${z}`);
}
/** A new build, or a click that went through. */
export const forgetTakenBack = (bot: Bot): boolean => takenBack.delete(bot);

/** Waits until the next click is due. While walking or jumping that comes before the aiming. */
export async function clickPause(bot: Bot): Promise<void> {
  // A timer may ring a moment early. What was left of the wait then came after the aiming, and in a hop the bot was lower by then.
  for (let left; (left = CLICK_GAP_MS - (Date.now() - (lastClick.get(bot) ?? 0))) > 0; ) await sleep(left);
}

type Listens = { on(event: string, fn: (...args: never[]) => void): unknown; removeListener(event: string, fn: (...args: never[]) => void): unknown };

/**
 * Clicks and waits for what the server makes of it. It always answers: with the block that is there now, or
 * (from 1.19 on) with the number of the click. So a slow server is not taken for one that refuses.
 */
export async function clickAndHear(
  bot: Bot,
  click: Click,
  cell: Vec3,
  token: TaskToken | null,
  opts: { atMostMs?: number; swing?: boolean; pour?: boolean } = {}
): Promise<Answer> {
  await clickPause(bot);
  if (token?.cancelled) throw new Error(token.reason ?? "cancelled");
  const usual = answerTime.get(bot);
  const patience = Math.min(opts.atMostMs ?? Infinity, usual === undefined ? 5_000 : Math.min(8_000, Math.max(1_200, usual * 5)));
  const ref = click.way.ref.position as Vec3;
  const before = bot.blockAt(cell)?.stateId;
  const changed = () => bot.blockAt(cell)?.stateId !== before;
  const client = (bot as unknown as { _client?: Listens })._client;
  const clickedAt = Date.now();
  lastClick.set(bot, clickedAt);

  return new Promise<Answer>((resolve, reject) => {
    /** the number of the click, once it has left */
    let sequence: number | null = null;
    let dealtWith = false;
    const end = (answer: Answer | null) => {
      clearTimeout(timer);
      clearInterval(poll);
      (bot as unknown as Listens).removeListener(`blockUpdate:${ref}`, onRef);
      (bot as unknown as Listens).removeListener(`blockUpdate:${cell}`, onCell);
      client?.removeListener("acknowledge_player_digging", onNumber);
      if (answer === null) return reject(new Error(token?.reason ?? "cancelled"));
      if (answer !== "silent") {
        const took = Date.now() - clickedAt;
        answerTime.set(bot, usual === undefined ? took : usual * 0.8 + took * 0.2);
      }
      if (answer === "changed") forgetTakenBack(bot);
      resolve(answer);
    };
    // the server sends the clicked block first, then the cell beside it; what comes earlier is about something else
    const onRef = () => {
      dealtWith = true;
    };
    const onCell = () => {
      if (changed()) end("changed");
      else if (dealtWith) end("refused");
    };
    const onNumber = (packet: { sequenceId?: number }) => {
      if (sequence !== null && typeof packet?.sequenceId === "number" && packet.sequenceId >= sequence) end(changed() ? "changed" : "refused");
    };
    const timer = setTimeout(() => end(changed() ? "changed" : "silent"), patience);
    const poll = setInterval(() => {
      if (token && isTokenAborted(token)) end(null);
    }, 100);
    (bot as unknown as Listens).on(`blockUpdate:${ref}`, onRef);
    (bot as unknown as Listens).on(`blockUpdate:${cell}`, onCell);
    client?.on("acknowledge_player_digging", onNumber);
    (opts.pour ? pour(bot) : send(bot, click, opts.swing !== false, (n) => (sequence = n))).catch(() => end("silent"));
  });
}

/** Empties the bucket in the hand where the bot looks. Nobody holds the button for that, so nothing is let go. */
export async function pour(bot: Bot): Promise<void> {
  bot.activateItem(false);
  bot.usingHeldItem = false;
}

type Placing = { _genericPlace(block: unknown, face: Vec3, options: Record<string, unknown>): Promise<unknown> };

/** Sends the click, and tells its number where the version has numbers. The look was made before. */
async function send(bot: Bot, { way, point }: Click, swing: boolean, onNumber: (n: number) => void): Promise<void> {
  const ref = way.ref.position as Vec3;
  const face = v3(0 - way.at[0], 0 - way.at[1], 0 - way.at[2]);
  const spot = v3(point.x - ref.x, point.y - ref.y, point.z - ref.z);
  const client = (bot as unknown as { _client?: { write(name: string, params: unknown): void } })._client;
  if (!client || !hasNumbers(bot)) {
    // mineflayer places with an item only
    if (bot.heldItem) await (bot as unknown as Placing)._genericPlace(way.ref, face, { delta: spot, forceLook: "ignore", swingArm: swing ? "right" : undefined });
    else await bot.activateBlock(way.ref, face, spot);
    return;
  }
  let sequence = 0;
  if (!numbersClicks(bot)) {
    sequence = (sequences.get(bot) ?? 0) + 1;
    sequences.set(bot, sequence);
    onNumber(sequence);
  }
  client.write("block_place", {
    location: ref,
    direction: face.y < 0 ? 0 : face.y > 0 ? 1 : face.z < 0 ? 2 : face.z > 0 ? 3 : face.x < 0 ? 4 : 5,
    hand: 0,
    cursorX: spot.x,
    cursorY: spot.y,
    cursorZ: spot.z,
    insideBlock: false,
    sequence,
    worldBorderHit: false,
    [ON_NUMBER]: onNumber
  });
  if (swing) bot.swingArm("right");
}

function hasNumbers(bot: Bot): boolean {
  const version = (bot.registry as unknown as { version?: { ">="?(v: string): boolean } } | undefined)?.version;
  return Boolean(version?.[">="]?.("1.19"));
}
