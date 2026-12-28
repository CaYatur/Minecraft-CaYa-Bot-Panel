import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";

const FIRST_MS = 1000;
const LONGEST_MS = 8000;
/** A step of the player this small gets a quick look, a longer one starts everything anew. */
const PLAYER_MOVED = 3;
/** A resting bot stands still: this far from its place something has moved it. */
const BOT_MOVED = 1.5;
const LOOK_EVERY_MS = 1000;
const NEAR = 8;

const body = (b: Block | null | undefined) => `${b?.boundingBox} ${b?.shapes} ${/water|lava/.exec(b?.name ?? "")}`;

/**
 * A bot below a player on a roof searched for a way without a break, and kept the computer busy for
 * all the others too. A round of searches that finds nothing is now followed by a pause, a little
 * longer each time. It ends at once when there may be something new to find: the player or the bot
 * has gone elsewhere, or a block near one of the two has changed.
 */
export class Patience {
  private pause = 0;
  private until = 0;
  private roundAt = 0;
  private changedAt = 0;
  private lookedAt = 0;
  private bot: Vec3 | null = null;
  private player: Vec3 | null = null;
  private seen: Vec3 | null = null;
  /** From here the bot went on along its best guess. */
  private tried: Vec3 | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  get resting(): boolean {
    return this.until > 0;
  }

  /** A search for a player who stands there begins; `round`: the first one of a round. */
  aim(player: Vec3, round: boolean): void {
    if (round) this.roundAt = this.now();
    if (!this.resting) this.player = player.clone();
  }

  /** Something new: no pause, and the next one starts small again. */
  wake(): void {
    this.pause = this.until = 0;
  }

  /** Is a block walked differently now, near one of these? */
  blockChanged(was: Block | null, now: Block | null, places: Array<Vec3 | undefined>): void {
    const at = (now ?? was)?.position;
    if (at && places.some((p) => p && at.distanceTo(p) < NEAR) && body(was) !== body(now)) this.changedAt = this.now();
  }

  /**
   * The round has found no way. `guess`: how far from the player the best way of the last search ends;
   * while it leads nearer than the bot stands, the bot goes on at once, unless it did so from the very
   * same place before and got nowhere. Seconds to wait, 0 for none.
   */
  rest(bot: Vec3, player: Vec3, guess: number): number {
    const nearer = guess < bot.distanceTo(player) - 1 && !(this.tried && this.tried.distanceTo(bot) < 1);
    if (nearer) this.tried = bot.clone();
    if (nearer || this.changedAt > this.roundAt) {
      this.wake();
      return 0;
    }
    const now = this.now();
    this.pause = Math.min(2 * this.pause || FIRST_MS, LONGEST_MS);
    this.until = now + this.pause;
    this.bot = bot.clone();
    this.player ??= player.clone();
    this.seen = this.player.floored();
    this.lookedAt = now;
    return this.pause / 1000;
  }

  /** Asked all the time while it rests: a new round, a quick look because the player took a step, or nothing yet? */
  next(bot: Vec3, player: Vec3): "round" | "look" | "wait" {
    const now = this.now();
    if (player.distanceTo(this.player!) > PLAYER_MOVED || bot.distanceTo(this.bot!) > BOT_MOVED || this.changedAt > this.roundAt) {
      this.wake();
      return "round";
    }
    if (now >= this.until) {
      this.until = 0;
      return "round";
    }
    const cell = player.floored();
    if (now - this.lookedAt < LOOK_EVERY_MS || cell.equals(this.seen!)) return "wait";
    this.seen = cell;
    this.lookedAt = now;
    return "look";
  }
}
