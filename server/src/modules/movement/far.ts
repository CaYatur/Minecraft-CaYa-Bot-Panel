import type { Bot } from "mineflayer";
import { goals } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { whereabouts, type Report } from "./locator";

/**
 * A long way is walked in legs. The route finder looks at everything between the bot and its goal:
 * over 300 blocks of hills and lakes it ran out of time, stood still, searched again and gave up.
 * The end of the next leg it finds in a moment, and the one after that is planned before the bot is
 * there, so it does not stop in between.
 */

/** Up to this far the route finder is asked for the whole way. */
export const NEAR = 64;
const LEG = 48;
/** Where less of the world has arrived, the leg ends on this side of it. */
const SHORT_LEGS = [32, 20, 12];
const AHEAD = 12;

type Node = { x: number; y: number; z: number };
type Target = goals.Goal & Partial<Node> & { entity?: { position: Vec3 } };

export class LegGoal extends goals.Goal {
  /** What may be left of the way at the end of this leg; 0: this leg ends at the goal itself. */
  private left = 0;
  legs = 0;
  /** Called when the next leg begins. */
  onLeg?: () => void;

  /** `ready`: false while a new search would turn the bot round, in the middle of a jump. */
  constructor(
    readonly target: goals.Goal,
    private readonly bot: Bot,
    private readonly ready: () => boolean = () => true
  ) {
    super();
    this.left = this.next();
  }

  private get to(): Target {
    return this.target as Target;
  }
  get x(): number | undefined {
    return this.to.x;
  }
  get y(): number | undefined {
    return this.to.y;
  }
  get z(): number | undefined {
    return this.to.z;
  }
  get entity(): { position: Vec3 } | undefined {
    return this.to.entity;
  }
  /** Is this leg the one that ends at the goal? */
  get last(): boolean {
    return this.left === 0;
  }

  heuristic(node: Node): number {
    return Math.max(0, this.target.heuristic(node as never) - this.left);
  }

  isEnd(node: Node): boolean {
    return this.target.isEnd(node as never) || (this.left > 0 && this.target.heuristic(node as never) <= this.left);
  }

  isValid(): boolean {
    return this.target.isValid();
  }

  hasChanged(): boolean {
    if (!this.ready()) return false;
    const rest = this.rest();
    // somebody far away who walks on: a few blocks do not change the way there
    const moved = this.left > 0 && this.movedLittle(rest) ? false : this.target.hasChanged();
    const due = this.left > 0 ? rest - this.left < AHEAD : rest > NEAR + LEG / 2;
    if (!moved && !due) return false;
    const left = this.next();
    if (left === this.left) return moved;
    this.left = left;
    this.legs++;
    this.onLeg?.();
    return true;
  }

  private rest(): number {
    const p = this.bot.entity?.position;
    return p ? this.target.heuristic(p.floored() as never) : 0;
  }

  private movedLittle(rest: number): boolean {
    const now = this.to.entity?.position;
    const { x, z } = this.to;
    return now !== undefined && x !== undefined && z !== undefined && Math.hypot(now.x - x, now.z - z) < rest / 8;
  }

  private next(): number {
    const rest = this.rest();
    if (rest <= NEAR) return 0;
    const known = (blocks: number): boolean => {
      const p = this.bot.entity.position;
      const dx = (this.to.x ?? p.x) - p.x;
      const dz = (this.to.z ?? p.z) - p.z;
      const far = Math.hypot(dx, dz) || 1;
      return this.bot.blockAt(new Vec3(p.x + (dx / far) * blocks, p.y, p.z + (dz / far) * blocks), false) !== null;
    };
    const leg = [LEG, ...SHORT_LEGS].find((l) => known(l + 6)) ?? SHORT_LEGS.at(-1)!;
    return rest - leg;
  }
}

/** Towards a player out of sight, as far as anybody knows where they are. */
export class ReportGoal extends goals.Goal {
  x = 0;
  z = 0;
  private near = 0;

  constructor(private readonly where: () => Report | null) {
    super();
    this.hasChanged();
  }

  heuristic(node: Node): number {
    const dx = Math.abs(this.x - node.x);
    const dz = Math.abs(this.z - node.z);
    return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
  }

  isEnd(node: Node): boolean {
    return Math.hypot(this.x - node.x, this.z - node.z) <= this.near;
  }

  hasChanged(): boolean {
    const r = this.where();
    if (!r || Math.hypot(r.x - this.x, r.z - this.z) < 4) return false;
    this.x = r.x;
    this.z = r.z;
    this.near = r.near;
    return true;
  }
}

/** The way to a player who cannot be seen. Null: nobody knows where they are. */
export function towardsUnseen(bot: Bot, player: string): ReportGoal | null {
  let aim: Report | null = null;
  const where = (): Report | null => {
    const r = whereabouts(bot, player);
    if (!r) return aim;
    if (r.direction && aim) {
      // the same direction still: no new way for every step
      const p = bot.entity.position;
      const old = Math.hypot(aim.x - p.x, aim.z - p.z);
      const off = Math.hypot(r.x - p.x, r.z - p.z);
      if (old > off / 2 && ((aim.x - p.x) * (r.x - p.x) + (aim.z - p.z) * (r.z - p.z)) / (old * off) > 0.97) return aim;
    }
    return (aim = r);
  };
  return where() && new ReportGoal(where);
}

/** The goal itself when it is near, else the same goal reached in legs. */
export function inLegs(bot: Bot, target: goals.Goal, ready?: () => boolean): goals.Goal | LegGoal {
  const p = bot.entity?.position;
  return p && target.heuristic(p.floored() as never) > NEAR ? new LegGoal(target, bot, ready) : target;
}
