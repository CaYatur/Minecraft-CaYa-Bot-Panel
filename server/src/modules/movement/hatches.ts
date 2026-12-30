import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { clickOnTheWay, isDoorOnCooldown, isWoodenOpenableBlock } from "./doors";

/**
 * Hatches: trapdoors over a ladder shaft or a drop. The route finder takes a shut one for free to pass, up or
 * down, but nobody opened it, and the bot stood on it or hung below it for good.
 */

type Cell = readonly [x: number, y: number, z: number];
type Block = NonNullable<ReturnType<Bot["blockAt"]>>;

/** What a step straight up or down passes with the whole body: every cell a shut trapdoor in it would bar. */
export function passedCells(way: Cell[]): Cell[] {
  const cells: Cell[] = [];
  for (let i = 1; i < way.length; i++) {
    const [x, y, z] = way[i - 1]!;
    const [nx, ny, nz] = way[i]!;
    if (x !== nx || z !== nz || y === ny) continue;
    // up: from under the head to over it; down: from the floor of the first cell to that of the last
    const [low, high] = ny > y ? [y + 1, ny + 1] : [ny, y];
    for (let cy = low; cy <= high; cy++) cells.push([x, cy, z]);
  }
  return cells;
}

/** How far above and below the feet the bot reaches for a hatch: not before it is its turn. */
const UNDER = 1.2;
const OVER = 2.6;
const COOLDOWN_MS = 450;

const cellOf = (hash: string) => hash.split(",").map(Number) as unknown as Cell;
const installed = new WeakSet<Bot>();

export function installHatchAssist(bot: Bot): void {
  if (installed.has(bot)) return;
  installed.add(bot);
  let cells: Cell[] = [];
  let clickedAt = 0;

  bot.on("path_update" as never, ((r: { path?: { hash?: string }[]; whole?: { hash?: string }[]; start?: string }) => {
    const steps = (r.whole ?? r.path ?? []).flatMap((s) => (s.hash ? [cellOf(s.hash)] : []));
    cells = passedCells(r.start ? [cellOf(r.start), ...steps] : steps);
  }) as never);

  bot.on("physicsTick", () => {
    const p = bot.entity?.position;
    if (!p || !cells.length || !bot.pathfinder?.goal) return;
    const now = Date.now();
    if (now - clickedAt < COOLDOWN_MS) return;
    for (const [x, y, z] of cells) {
      if (Math.abs(x + 0.5 - p.x) > 0.8 || Math.abs(z + 0.5 - p.z) > 0.8 || y < p.y - UNDER || y > p.y + OVER) continue;
      const hatch = bot.blockAt(new Vec3(x, y, z));
      if (!hatch || !isShutHatch(hatch) || isDoorOnCooldown(bot, hatch.position, now)) continue;
      clickedAt = now;
      void clickOnTheWay(bot, hatch.position, hatch);
      return;
    }
  });
}

function isShutHatch(block: Block): boolean {
  return block.name.endsWith("trapdoor") && isWoodenOpenableBlock(block) && String((block.getProperties() as { open?: unknown }).open) !== "true";
}
