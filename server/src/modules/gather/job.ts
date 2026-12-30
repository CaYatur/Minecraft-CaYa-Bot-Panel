/**
 * A gathering job of its own, not a step of a craft: it makes room when the inventory is full. It
 * keeps the number to reach, so one that is interrupted goes on instead of gathering all of it
 * once more.
 */
export class GatherJob {
  private goal: number | null = null;

  /** @param add how many more than the bot has; undefined when the total itself was asked for */
  constructor(private readonly add?: number) {}

  /**
   * The number to have, given what is there now. A bot that died has lost what it had before; that
   * is not to be gathered as well.
   */
  target(have: number, asked: number): number {
    this.goal ??= asked;
    if (this.add !== undefined) this.goal = Math.min(this.goal, have + this.add);
    return this.goal;
  }
}
