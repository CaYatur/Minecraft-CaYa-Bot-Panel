import { performance } from "perf_hooks";

/** Steps a pause may be made up for at once: what an anti-cheat allows for a hiccup of the line. */
const MOST = 3;
const STEP_MS = 50;

/**
 * After a pause (a busy computer, a slow answer) the library made up for every missed step, four at a
 * time. The server saw a player who lives four times too fast, and an anti-cheat threw the bot out.
 * The game itself drops what it missed. The library asks this object after each step whether it has
 * done enough for now (`steps >= limit`), and the answer follows the clock.
 */
export class TickPacer {
  private credit = 0;
  private last: number;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.last = now();
  }

  valueOf(): number {
    const now = this.now();
    this.credit = Math.min(MOST, this.credit + (now - this.last) / STEP_MS) - 1;
    this.last = now;
    return this.credit >= 1 ? Infinity : 0;
  }
}
