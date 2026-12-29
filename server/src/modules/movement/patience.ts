import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";

const FIRST_MS = 1000;
const LONGEST_MS = 8000;
/** While nothing has changed all the searches would find the same again: they are repeated no more often than this. */
const ROUND_MS = 30_000;
/** A step of the player this small gets a quick look, a longer one starts everything anew. */
const PLAYER_MOVED = 3;
/** A resting bot stands still: this far from its place something has moved it. */
const BOT_MOVED = 1.5;
const LOOK_EVERY_MS = 1000;
/** Along its best guess the bot has left its place after this long, or it is stuck there. */
const TRY_MS = 3000;
/** A hop on the spot is over by then. */
const HOP_MS = 700;
/** A block that changes this near ends the pause, one farther off makes the next look a thorough one. */
const NEAR = 8;

const body = (b: Block | null | undefined) => `${b?.boundingBox} ${b?.shapes} ${/water|lava|fire|web|vine|berry|powder/.exec(b?.name ?? "")}`;
const sameCell = (a: Vec3, b: Vec3) => a.floored().equals(b.floored());

/**
 * A bot below a player on a roof searched for a way without a break, and kept the computer busy for
 * all the others too. A round of searches that finds nothing is now followed by a pause, a little
 * longer each time. It ends at once when there may be something new to find: the player or the bot
 * has gone elsewhere, or a block near one of the two has changed. When it just runs out and nothing
 * at all is different, a quick look is enough: the long searches found nothing in the same place before.
 */
export class Patience {
  private pause = 0;
  private until = 0;
  private roundAt = 0;
  private changedAt = 0;
  private aroundAt = 0;
  private lookedAt = 0;
  private bot: Vec3 | null = null;
  private player: Vec3 | null = null;
  /** Where the player stood at the last look. */
  private seen: Vec3 | null = null;
  private heights: Array<{ at: number; y: number }> = [];
  /** The bot went on from here along its best guess, to a player who stood there. */
  private tried: { bot: Vec3; player: Vec3; at: number } | null = null;
  /** What the bot was able to do in the last round, see next(). */
  private able = "";
  /** The last round came to the end of all it can try. */
  private all = false;

  constructor(private readonly now: () => number = Date.now) {}

  get resting(): boolean {
    return this.until > 0;
  }

  /** A search for a player who stands there begins; `round`: the first one of a round. */
  aim(player: Vec3, round: boolean, able = ""): void {
    if (this.resting) return;
    if (round) {
      this.roundAt = this.now();
      this.able = able;
    }
    this.player = this.feet(player);
  }

  /** Something new: no pause, and the next one starts small again. `moved`: the bot was put somewhere else. */
  wake(moved = false): void {
    this.pause = this.until = 0;
    if (moved) this.tried = null;
  }

  /** Is a block walked differently now? `places`: the bot's and the player's. */
  blockChanged(was: Block | null, now: Block | null, places: Array<Vec3 | undefined>): void {
    const at = (now ?? was)?.position;
    if (!at || body(was) === body(now)) return;
    this.aroundAt = this.now();
    if (places.some((p) => p && at.distanceTo(p) < NEAR)) this.changedAt = this.aroundAt;
  }

  /** More of the world has arrived. */
  worldGrew(): void {
    this.aroundAt = this.now();
  }

  /** Has no block changed since then? */
  quietSince(at: number): boolean {
    return this.aroundAt < at;
  }

  /**
   * The round has found no way. `guess`: how far from the player the best way of the last search ends;
   * while it leads nearer than the bot stands, the bot goes on at once, unless it did so from the very
   * same place before and got nowhere. `all`: there was nothing else left to try. Seconds to wait, 0 for none.
   */
  rest(bot: Vec3, player: Vec3, guess: number, all = true): number {
    const { tried } = this;
    const before = tried !== null && tried.bot.distanceTo(bot) < 1 && tried.player.distanceTo(player) < BOT_MOVED;
    const nearer = guess < bot.distanceTo(player) - 1 && !(before && this.now() - tried.at > TRY_MS);
    if (nearer && !before) this.tried = { bot: bot.clone(), player: player.clone(), at: this.now() };
    if (nearer || this.changedAt > this.roundAt) {
      this.wake();
      return 0;
    }
    this.all = all;
    this.bot = bot.clone();
    this.player ??= player.clone();
    this.wait(this.player);
    return this.pause / 1000;
  }

  /**
   * Asked all the time while it rests: a new round, a quick look, or nothing yet? `able`: whatever may
   * open another way to the bot, such as its health (a deeper drop) or blocks to build a bridge with.
   */
  next(bot: Vec3, player: Vec3, able: () => string = () => ""): "round" | "look" | "wait" {
    const now = this.now();
    const moved = bot.distanceTo(this.bot!) > BOT_MOVED;
    if (moved || player.distanceTo(this.player!) > PLAYER_MOVED || this.changedAt > this.roundAt) {
      this.wake(moved);
      return "round";
    }
    const feet = this.feet(player);
    if (now >= this.until) {
      const same = this.all && sameCell(this.player!, feet) && sameCell(this.bot!, bot) && this.aroundAt <= this.roundAt && able() === this.able;
      if (!same || now - this.roundAt >= ROUND_MS) {
        this.until = 0;
        return "round";
      }
      this.wait(feet);
      return "look";
    }
    if (now - this.lookedAt < LOOK_EVERY_MS || sameCell(this.seen!, feet)) return "wait";
    this.seen = feet;
    this.lookedAt = now;
    return "look";
  }

  private wait(player: Vec3): void {
    this.lookedAt = this.now();
    this.seen = player;
    this.pause = Math.min(2 * this.pause || FIRST_MS, LONGEST_MS);
    this.until = this.lookedAt + this.pause;
  }

  /** Where the player stands: the lowest place of the last moments, so that a hop is no new one. */
  private feet(player: Vec3): Vec3 {
    const now = this.now();
    this.heights = this.heights.filter((h) => now - h.at < HOP_MS);
    this.heights.push({ at: now, y: player.y });
    const at = player.clone();
    at.y = Math.min(...this.heights.map((h) => h.y));
    return at;
  }
}
