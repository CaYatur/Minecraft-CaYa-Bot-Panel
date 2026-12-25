import type { Bot } from "mineflayer";

/**
 * The bot has one hand, and several things want it at the same time: the build holds a plank, the route finder
 * a block to bridge with, a hungry bot its bread. Each takes the hand for as long as it needs the same item in
 * it, and the next one waits for its turn.
 */
export type HandUser = "build" | "route" | "eat";

/** A meal takes 1.6 s. Nobody waits much longer than that. */
const PATIENCE_MS = 3_000;

interface Hand {
  by: HandUser | null;
  /** the parts of one job may overlap */
  times: number;
  waiting: Array<() => void>;
}

const hands = new WeakMap<Bot, Hand>();

export const handUser = (bot: Bot): HandUser | null => hands.get(bot)?.by ?? null;

/** Takes the hand; call the result to give it back. null = somebody else kept it for the whole time. */
export function takeHand(bot: Bot, who: HandUser, waitMs = PATIENCE_MS): Promise<(() => void) | null> {
  const hand = hands.get(bot) ?? { by: null, times: 0, waiting: [] };
  hands.set(bot, hand);
  const take = () => {
    hand.by = who;
    hand.times++;
    let given = false;
    return () => {
      if (given) return;
      given = true;
      if (--hand.times > 0) return;
      hand.by = null;
      hand.waiting.shift()?.();
    };
  };
  if (hand.by === null || hand.by === who) return Promise.resolve(take());
  return new Promise((resolve) => {
    const turn = () => {
      clearTimeout(timer);
      resolve(take());
    };
    const timer = setTimeout(() => {
      hand.waiting = hand.waiting.filter((t) => t !== turn);
      resolve(null);
    }, waitMs);
    hand.waiting.push(turn);
  });
}

/** Does something that needs the same item in the hand all the time. Without a turn it goes on after the wait. */
export async function withHand<T>(bot: Bot, who: HandUser, run: () => Promise<T>): Promise<T> {
  const done = await takeHand(bot, who);
  try {
    return await run();
  } finally {
    done?.();
  }
}

/** Waits until nobody else uses the hand. */
export async function handFree(bot: Bot, who: HandUser): Promise<void> {
  (await takeHand(bot, who))?.();
}
