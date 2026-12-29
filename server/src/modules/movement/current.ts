import type { Bot } from "mineflayer";

const KEYS = ["forward", "back", "left", "right"] as const;
type Key = (typeof KEYS)[number];
/** closer than this the bot counts as standing where it stood */
const NEAR = 0.06;
/** what the water still does to the bot while the keys take hold, in ticks */
const AHEAD = 4;

/** The keys that lead towards dx, dz for someone who looks along yaw. */
export function keysTowards(yaw: number, dx: number, dz: number): Key[] {
  const far = Math.hypot(dx, dz);
  if (far < 1e-6) return [];
  const ahead = (-Math.sin(yaw) * dx - Math.cos(yaw) * dz) / far;
  const left = (-Math.cos(yaw) * dx + Math.sin(yaw) * dz) / far;
  const keys: Key[] = [];
  if (Math.abs(ahead) > 0.383) keys.push(ahead > 0 ? "forward" : "back");
  if (Math.abs(left) > 0.383) keys.push(left > 0 ? "left" : "right");
  return keys;
}

/**
 * Holds the bot where it is while it works in water. Flowing water carries it three blocks in two seconds:
 * the block was out of reach by the time it broke, the server put it back, and the bot swam up to it again.
 * Whoever else steers the bot keeps the keys. Returns what lets go.
 */
export function holdAgainstCurrent(bot: Bot): () => void {
  const wet = () => Boolean((bot.entity as unknown as { isInWater?: boolean } | undefined)?.isInWater);
  const steered = () => KEYS.some((k) => bot.getControlState(k));
  if (!bot.entity?.position || typeof bot.getControlState !== "function" || steered()) return () => undefined;
  const { x, z } = bot.entity.position;
  let mine: Key[] = [];
  const press = (keys: Key[]) => {
    for (const k of mine) if (!keys.includes(k)) bot.setControlState(k, false);
    for (const k of keys) if (!bot.getControlState(k)) bot.setControlState(k, true);
    mine = keys;
  };
  const onTick = () => {
    if (KEYS.some((k) => bot.getControlState(k) && !mine.includes(k))) return letGo();
    if (!wet()) return press([]);
    const { position: p, velocity: v } = bot.entity;
    const [dx, dz] = [x - p.x - v.x * AHEAD, z - p.z - v.z * AHEAD];
    press(Math.hypot(dx, dz) > NEAR ? keysTowards(bot.entity.yaw, dx, dz) : []);
  };
  const letGo = () => {
    bot.removeListener("physicsTick", onTick);
    press([]);
  };
  bot.on("physicsTick", onTick);
  return letGo;
}
