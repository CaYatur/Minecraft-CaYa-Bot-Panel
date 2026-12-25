import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";

/**
 * Su hareket asisti.
 *
 * Pathfinder rota/yaw sahibidir. Bu yardımcı yalnızca su fiziğinde eksik remaining
 * dikey yüzme kontrolünü tamamlar ve su fordeyken sprint yüzünden oluşan
 * kararsızlığı engeller. Yön, sağ/sol ve normal ileri hareket kontrollerine
 * dokunmaz.
 */

const installedBots = new WeakSet<Bot>();
const EXIT_GRACE_MS = 320;
const STUCK_RISE_MS = 650;
const MIN_PROGRESS = 0.12;
/** What makes the walker forget its path. */
const PATH_ENDS = ["path_reset", "path_stop", "goal_updated", "goal_reached"];

type GoalLike = {
  x?: number;
  y?: number;
  z?: number;
  entity?: { position?: Vec3 };
};

type PathfinderLike = {
  goal?: GoalLike | null;
  isMoving?(): boolean;
  isMining?(): boolean;
  bestHarvestTool?(block: unknown): { type: number } | null;
};

function blockAt(bot: Bot, x: number, y: number, z: number) {
  try {
    return bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  } catch {
    return null;
  }
}

export function isWaterName(name: string): boolean {
  return (
    name === "water" ||
    name === "bubble_column" ||
    name === "seagrass" ||
    name === "tall_seagrass" ||
    name === "kelp" ||
    name === "kelp_plant"
  );
}

function waterBlockAt(bot: Bot, x: number, y: number, z: number) {
  const block = blockAt(bot, x, y, z);
  return block && isWaterName(block.name) ? block : null;
}

function isInWater(bot: Bot): boolean {
  const entityFlag = Boolean((bot.entity as unknown as { isInWater?: boolean } | undefined)?.isInWater);
  if (entityFlag) return true;
  const p = bot.entity?.position;
  if (!p) return false;
  return Boolean(
    waterBlockAt(bot, p.x, p.y + 0.05, p.z) ||
      waterBlockAt(bot, p.x, p.y + 0.85, p.z) ||
      waterBlockAt(bot, p.x, p.y + 1.5, p.z)
  );
}

function goalTarget(bot: Bot): Vec3 | null {
  try {
    const pf = bot.pathfinder as unknown as PathfinderLike;
    const goal = pf.goal;
    const entityPos = goal?.entity?.position;
    if (entityPos) return entityPos;
    if (
      goal &&
      typeof goal.x === "number" &&
      typeof goal.y === "number" &&
      typeof goal.z === "number" &&
      Number.isFinite(goal.x) &&
      Number.isFinite(goal.y) &&
      Number.isFinite(goal.z)
    ) {
      return new Vec3(Number(goal.x), Number(goal.y), Number(goal.z));
    }
  } catch {
    /* pathfinder henüz hazır olmayabilir */
  }
  return null;
}

function pathfinderActive(bot: Bot): boolean {
  try {
    const pf = bot.pathfinder as unknown as PathfinderLike;
    if (!pf.goal) return false;
    return pf.isMoving?.() ?? true;
  } catch {
    return false;
  }
}

function isFlowingWater(bot: Bot): boolean {
  const p = bot.entity?.position;
  if (!p) return false;
  const block = waterBlockAt(bot, p.x, p.y + 0.1, p.z) ?? waterBlockAt(bot, p.x, p.y + 0.9, p.z);
  if (!block || block.name !== "water") return block?.name === "bubble_column";
  const metadata = Number((block as unknown as { metadata?: number }).metadata ?? 0);
  return Number.isFinite(metadata) && metadata !== 0;
}

function needsBankClimb(bot: Bot): boolean {
  const p = bot.entity?.position;
  if (!p) return false;

  // Pathfinder yaw'ı belirler; yalnızca o yönün önündeki kıyı basamağını test ederiz.
  const dx = -Math.sin(bot.entity.yaw);
  const dz = -Math.cos(bot.entity.yaw);
  const x = p.x + dx * 0.68;
  const z = p.z + dz * 0.68;
  const y = Math.floor(p.y);
  const front = blockAt(bot, x, y, z);
  const above = blockAt(bot, x, y + 1, z);
  const above2 = blockAt(bot, x, y + 2, z);

  const frontSolid = Boolean(front && !isWaterName(front.name) && front.boundingBox !== "empty");
  const clear = (b: ReturnType<typeof blockAt>) => !b || b.boundingBox === "empty" || isWaterName(b.name);
  return frontSolid && clear(above) && clear(above2);
}

interface StepLike {
  x: number;
  y: number;
  z: number;
  toBreak?: unknown[];
  toPlace?: unknown[];
}
type Spot = { x: number; y: number; z: number };
const sameSpot = (a: Spot, b: Spot) => a.x === b.x && a.y === b.y && a.z === b.z;

/** Water with ground one block under its surface: a bot stands there with its head out. */
function isShallow(bot: Bot): boolean {
  const { x, z, y: feet } = bot.entity.position;
  let y = Math.floor(feet);
  if (!waterBlockAt(bot, x, y, z)) y--;
  if (!waterBlockAt(bot, x, y, z)) return false;
  while (waterBlockAt(bot, x, y + 1, z)) y++;
  return blockAt(bot, x, y - 1, z)?.boundingBox === "block";
}

/** Digging takes a swimmer five times as long as somebody who stands. */
const AFLOAT = 5;
export function slowDiggingAfloat(
  m: { getBlock: (node: Spot, dx: number, dy: number, dz: number) => { liquid?: boolean; physical?: boolean } },
  node: Spot,
  neighbors: unknown[]
): void {
  let afloat: boolean | null = null;
  for (const n of neighbors as Array<StepLike & { cost: number }>) {
    if (!n.toBreak?.length) continue;
    afloat ??= Boolean(m.getBlock(node, 0, 0, 0)?.liquid) && !m.getBlock(node, 0, -1, 0)?.physical;
    if (!afloat) return;
    n.cost += (n.cost - 1) * (AFLOAT - 1);
  }
}

type Cell = { name: string; boundingBox?: string; metadata?: number } | null | undefined;

/** The highest water above this cell, if it lies open; the foot of a waterfall is not lifted to its top. */
function surfaceOf(at: (y: number) => Cell, from: number): number {
  const still = (c: Cell) => Boolean(c && isWaterName(c.name) && !(c.name === "water" && (c.metadata ?? 0) >= 8));
  if (!still(at(from))) return from;
  let y = from;
  while (y - from < 64 && still(at(y + 1))) y++;
  const over = at(y + 1);
  return over?.name === "lily_pad" || (over?.boundingBox === "empty" && over.name !== "lava") ? y : from;
}

/**
 * The planner walks along the ground, on the bottom of a river too. A bot in water swims at the surface and
 * never came near those steps. Each one that has nothing but water and then air above it moves up there.
 */
export function liftToSurface<T extends StepLike>(path: T[], at: (x: number, y: number, z: number) => Cell): void {
  for (let i = 0; i < path.length; i++) {
    const step = path[i]!;
    if (step.toBreak?.length || step.toPlace?.length) continue;
    const column = (y: number) => at(Math.floor(step.x), y, Math.floor(step.z));
    const from = Math.floor(step.y);
    let y = surfaceOf(column, from);
    // a lily pad carries the bot: it comes up on top of it
    if (isWaterName(column(y)?.name ?? "") && column(y + 1)?.name === "lily_pad") y++;
    if (y === from) continue;
    // a copy: the search goes on with its own nodes
    path[i] = Object.assign(Object.create(Object.getPrototypeOf(step)) as T, step, { y });
  }
}

/**
 * The same for the search itself. It entered water a block under the surface, knew no step up from
 * there, and so found no way out at a steep shore: neither onto a bank level with the water nor onto
 * shallow ground. `isGoal`: a cell under water that is wanted itself stays what it is.
 */
export function swimAtSurface(
  m: { getBlock: (node: Spot, dx: number, dy: number, dz: number) => Cell },
  node: Spot,
  neighbors: unknown[],
  isGoal: (cell: Spot) => boolean = () => false
): void {
  const surface = (dx: number, y: number, dz: number) => surfaceOf((at) => m.getBlock(node, dx, at - node.y, dz), y);
  for (const n of neighbors as Array<StepLike & { hash: string }>) {
    if (n.toBreak?.length || n.toPlace?.length) continue;
    const y = surface(n.x - node.x, n.y, n.z - node.z);
    if (y === n.y || isGoal(n)) continue;
    n.y = y;
    n.hash = `${n.x},${y},${n.z}`;
  }
  const up = surface(0, node.y, 0);
  if (up === node.y) return;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Move = require("mineflayer-pathfinder/lib/move") as new (x: number, y: number, z: number, blocks: number, cost: number) => unknown;
  neighbors.push(new Move(node.x, up, node.z, (node as { remainingBlocks?: number }).remainingBlocks ?? 0, up - node.y));
}

/** Bot başına yalnızca bir kez kurulur. */
export function installWaterMovementAssist(bot: Bot): void {
  if (installedBots.has(bot)) return;
  installedBots.add(bot);

  let lastPos: Vec3 | null = null;
  let lastProgressAt = Date.now();
  let forcedJump = false;
  let wasInWater = false;
  let exitGraceUntil = 0;
  let path: StepLike[] = [];
  let sinking = false;
  /** the block that is dug while swimming */
  let afloat: Spot | null = null;
  let digAgainAt = 0;

  const digAfloat = async (cell: Spot) => {
    const block = blockAt(bot, cell.x, cell.y, cell.z);
    if (!block || Date.now() < digAgainAt || bot.entity.position.offset(0, 1.62, 0).distanceTo(block.position.offset(0.5, 0.5, 0.5)) > 4.5) return;
    afloat = cell;
    try {
      const tool = (bot.pathfinder as unknown as PathfinderLike).bestHarvestTool?.(block);
      if (tool) await bot.equip(tool.type, "hand");
      await bot.dig(block, true);
      const left = path[0]?.toBreak;
      if (left?.[0] && sameSpot(left[0] as Spot, cell)) left.shift();
    } catch {
      digAgainAt = Date.now() + 2_000;
    } finally {
      afloat = null;
    }
  };

  /**
   * The walker begins to dig only with ground under its feet, and in water the jump key kept it from
   * ever touching any: it hung in front of the bank for good. In shallow water it goes down to stand,
   * in deep water the block is dug from here. True while the bot has to stay down.
   */
  const digInWater = (inWater: boolean): boolean => {
    const pf = bot.pathfinder as unknown as PathfinderLike;
    const cell = path[0]?.toBreak?.[0] as Spot | undefined;
    if (afloat) {
      // called off, or a new plan does without this block
      if (!pf.goal || (path.length > 0 && !(cell && sameSpot(cell, afloat)))) bot.stopDigging();
      return false;
    }
    const mining = pf.isMining?.() === true;
    if (!inWater || !pf.goal || !(cell || mining)) return false;
    if (isShallow(bot)) return true;
    if (cell && !mining && !bot.entity.onGround) void digAfloat(cell);
    return false;
  };

  const releaseJump = () => {
    if (!forcedJump) return;
    forcedJump = false;
    try {
      bot.setControlState("jump", false);
    } catch {
      /* bağlantı kapanmış olabilir */
    }
  };

  const onPhysicsTick = () => {
    const entity = bot.entity;
    if (!entity) return;

    const now = Date.now();
    const active = pathfinderActive(bot);
    const inWater = isInWater(bot);

    const down = digInWater(inWater);
    if (down || sinking) {
      sinking = down && !entity.onGround;
      bot.setControlState("sneak", sinking);
    }
    if (down) {
      forcedJump = false;
      bot.setControlState("jump", false);
      return;
    }

    if (lastPos && entity.position.distanceTo(lastPos) >= MIN_PROGRESS) {
      lastPos = entity.position.clone();
      lastProgressAt = now;
    } else if (!lastPos) {
      lastPos = entity.position.clone();
      lastProgressAt = now;
    }

    if (inWater) {
      wasInWater = true;
      exitGraceUntil = now + EXIT_GRACE_MS;
    }

    if (!active) {
      releaseJump();
      wasInWater = inWater;
      lastPos = entity.position.clone();
      lastProgressAt = now;
      return;
    }

    if (!inWater && now > exitGraceUntil) {
      if (wasInWater) releaseJump();
      wasInWater = false;
      return;
    }

    // Su forde sprint, yüzeyde titreme ve blok kenarında takılmayı artırır.
    try {
      bot.setControlState("sprint", false);
    } catch {
      /* */
    }

    const target = goalTarget(bot);
    const dy = target ? target.y - entity.position.y : 0;
    const targetBelow = Boolean(target && dy < -1.15);
    const headInWater = Boolean(waterBlockAt(bot, entity.position.x, entity.position.y + 1.5, entity.position.z));
    const surface = inWater && !headInWater;
    const flowing = inWater && isFlowingWater(bot);
    const bankClimb = inWater && needsBankClimb(bot);
    const stalled = now - lastProgressAt >= STUCK_RISE_MS;

    // Hedef açıkça aşağıdaysa dalışı bozma. Diğer durumlarda sürekli jump,
    // akıntıda yükselmeyi ve kıyı basamağına çıkışı kararlı hale getirir.
    const shouldRise =
      now <= exitGraceUntil &&
      (!targetBelow || surface || bankClimb || stalled) &&
      (headInWater || surface || flowing || bankClimb || dy > 0.25 || stalled);

    if (shouldRise) {
      forcedJump = true;
      try {
        bot.setControlState("jump", true);
      } catch {
        /* */
      }
    }
  };

  const cleanup = () => {
    releaseJump();
    try {
      bot.removeListener("physicsTick", onPhysicsTick);
      bot.removeListener("path_update" as never, onPathUpdate as never);
      for (const ev of PATH_ENDS) bot.removeListener(ev as never, onPathEnd as never);
      bot.removeListener("end", cleanup);
      bot.removeListener("kicked", cleanup);
    } catch {
      /* */
    }
  };

  const onPathUpdate = (result: { path?: StepLike[] }) => {
    if (result.path) liftToSurface(result.path, (x, y, z) => blockAt(bot, x, y, z));
    path = result.path ?? [];
  };
  const onPathEnd = () => {
    path = [];
  };

  bot.on("physicsTick", onPhysicsTick);
  bot.on("path_update" as never, onPathUpdate as never);
  for (const ev of PATH_ENDS) bot.on(ev as never, onPathEnd as never);
  bot.once("end", cleanup);
  bot.once("kicked", cleanup);
}
