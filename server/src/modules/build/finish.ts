import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import type { TaskToken } from "../../core/TaskQueue";
import { yawOfCardinal, type BlockProps } from "./attach";
import { creativeEnsureItem, isCreativeMode } from "./creative";
import { sleep } from "./maneuver";
import { v3 } from "./vec3util";

/**
 * Blocks one click does not finish: three candles in one block, a double slab, a flower in its pot,
 * a full cauldron, a repeater with a longer delay, an open trapdoor.
 */
export interface FinishStep {
  /** items that do it, best first; null = an empty-handed click */
  items: string[] | null;
  /** click = use on the block, add = put one more of the same into it, pour = bucket at the block */
  how: "click" | "add" | "pour";
  /** only at the very end: the bots still walk through here, or it starts a machine */
  late?: boolean;
}

/** Blocks that hold several of the same item, with the property that counts them. */
const COUNTED: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(.*_)?candle$/, "candles"],
  [/^sea_pickle$/, "pickles"],
  [/^turtle_egg$/, "eggs"],
  [/^snow$/, "layers"],
  [/^(pink_petals|wildflowers)$/, "flower_amount"],
  [/^leaf_litter$/, "segment_amount"]
];

const isTrue = (v: unknown) => v === true || v === "true";
const num = (v: unknown, or: number) => (v === undefined || !Number.isFinite(Number(v)) ? or : Number(v));

function countKey(name: string): string | null {
  return COUNTED.find(([re]) => re.test(name))?.[1] ?? null;
}

/** How many of its item the finished block holds. */
export function unitsOf(name: string, props?: BlockProps): number {
  if (name.endsWith("_slab") && props?.type === "double") return 2;
  const key = countKey(name);
  return key ? Math.max(1, num(props?.[key], 1)) : 1;
}

/** Plant and flower names inside a pot do not always match the item. */
function pottedItem(name: string): string {
  const plant = name.slice("potted_".length);
  return plant === "azalea_bush" ? "azalea" : plant === "flowering_azalea_bush" ? "flowering_azalea" : plant;
}

/** Items besides the block itself that end up in it (a hoe or shovel is only used, so it is not listed). */
export function extraItems(name: string, props?: BlockProps): string[] {
  const out: string[] = [];
  if (name.startsWith("potted_")) out.push(pottedItem(name));
  if (name.endsWith("candle_cake")) out.push(name.replace("_cake", ""));
  if (name === "water_cauldron" && num(props?.level, 3) >= 3) out.push("water_bucket");
  if (name === "lava_cauldron") out.push("lava_bucket");
  if (name === "powder_snow_cauldron" && num(props?.level, 3) >= 3) out.push("powder_snow_bucket");
  if (isTrue(props?.waterlogged)) out.push("water_bucket");
  return out;
}

/** Every item a block takes: itself as often as it holds it, and what goes into it. Water is optional, one bucket serves many. */
export function materialsOf(name: string, props?: BlockProps): Array<[string, number]> {
  return [[name, unitsOf(name, props)], ...extraItems(name, props).filter((n) => !n.endsWith("_bucket")).map((n): [string, number] => [n, 1])];
}

/** The next thing to do so `now` becomes the wanted block, or null when nothing (more) can be done. */
export function nextStep(name: string, props: BlockProps | undefined, now: { name: string; props: BlockProps }): FinishStep | null {
  if (now.name !== name) {
    if (name.startsWith("potted_") && now.name === "flower_pot") return { items: [pottedItem(name)], how: "click" };
    if (name.endsWith("candle_cake") && now.name === "cake") return { items: [name.replace("_cake", "")], how: "click" };
    if (name.endsWith("_cauldron") && now.name === "cauldron") {
      const bucket = extraItems(name, props)[0];
      return bucket ? { items: [bucket], how: "click" } : null;
    }
    if (name === "farmland" && /^(dirt|grass_block|dirt_path)$/.test(now.name)) return { items: ["netherite_hoe", "diamond_hoe", "iron_hoe", "golden_hoe", "copper_hoe", "stone_hoe", "wooden_hoe"], how: "click" };
    if (/^(dirt_path|grass_path)$/.test(name) && /^(dirt|grass_block)$/.test(now.name)) return { items: SHOVELS, how: "click" };
    return null;
  }
  if (!props) return null;
  if (name.endsWith("_slab") && props.type === "double" && now.props.type !== "double") return { items: [name], how: "add" };
  const key = countKey(name);
  if (key && num(now.props[key], 1) < num(props[key], 1)) return { items: [name], how: "add" };
  if (isTrue(props.waterlogged) && now.props.waterlogged !== undefined && !isTrue(now.props.waterlogged)) return { items: ["water_bucket"], how: "pour" };
  const differs = (k: string) => props[k] !== undefined && now.props[k] !== undefined && String(props[k]) !== String(now.props[k]);
  if (name === "repeater" && differs("delay")) return { items: null, how: "click" };
  if (name === "comparator" && differs("mode")) return { items: null, how: "click" };
  if (name === "note_block" && differs("note")) return { items: null, how: "click" };
  if (name === "daylight_detector" && differs("inverted")) return { items: null, how: "click" };
  if (/(^|_)campfire$/.test(name) && String(props.lit) === "false" && isTrue(now.props.lit)) return { items: SHOVELS, how: "click" };
  if (/(^|_)candle(_cake)?$/.test(name) && isTrue(props.lit) && !isTrue(now.props.lit)) return { items: ["flint_and_steel", "fire_charge"], how: "click" };
  if (/_(door|fence_gate|trapdoor)$/.test(name) && !name.startsWith("iron_") && differs("open")) return props.half === "upper" && name.endsWith("_door") ? null : { items: null, how: "click", late: true };
  if (name === "lever" && differs("powered")) return { items: null, how: "click", late: true };
  return null;
}

/** What a block looks like right after it was placed. */
const FRESH: BlockProps = { candles: 1, pickles: 1, eggs: 1, layers: 1, flower_amount: 1, segment_amount: 1, waterlogged: false, delay: 1, mode: "compare", note: 0, inverted: false };

/** Placing it takes more than one click, so the bot has to stand still for it. */
export function takesMore(name: string, props?: BlockProps): boolean {
  if (extraItems(name, props).length || /^(farmland|dirt_path|grass_path)$/.test(name)) return true;
  return nextStep(name, props, { name, props: { ...FRESH, type: name.endsWith("_slab") ? "bottom" : "", lit: /campfire$/.test(name) } }) !== null;
}

const SHOVELS = ["netherite_shovel", "diamond_shovel", "iron_shovel", "golden_shovel", "copper_shovel", "stone_shovel", "wooden_shovel"];

export interface FinishTools {
  equip(bot: Bot, item: ReturnType<Bot["inventory"]["items"]>[number], token: TaskToken): Promise<void>;
  bounded<T>(p: Promise<T>, token: TaskToken, what: string): Promise<T>;
}

/**
 * A bucket goes where the player looks: a point the eyes really see that puts the water into `target`.
 * `itself`: the block there takes the water (a waterlogged stair).
 */
export function pourPoint(bot: Bot, target: Vec3, itself = false): Vec3 | null {
  const eye = bot.entity.position.offset(0, (bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62, 0);
  const world = bot.world as unknown as { raycast(from: Vec3, dir: Vec3, range: number): { position: Vec3; face: number } | null };
  const faces = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]] as const;
  for (const y of [0.02, 0.5, 0.25, 0.75, 0.98])
    for (const x of [0.5, 0.02, 0.98, 0.25, 0.75])
      for (const z of [0.5, 0.02, 0.98, 0.25, 0.75]) {
        const point = target.offset(x, y, z);
        const dir = point.minus(eye);
        if (dir.norm() > 4.4) continue;
        const hit = world.raycast(eye, dir.normalize(), 4.5);
        if (!hit) continue;
        const f = faces[hit.face];
        const cell = itself ? hit.position : f && hit.position.offset(f[0], f[1], f[2]);
        if (cell && cell.x === target.x && cell.y === target.y && cell.z === target.z) return point;
      }
  return null;
}

const read = (b: Block | null) => (b ? { name: b.name, props: (b.getProperties?.() ?? {}) as BlockProps } : null);

/**
 * Does the remaining clicks on a block the bot stands near. `late` also does what waits for the end.
 * True when the block is as wanted, or nothing more can be done about it.
 */
export async function finishBlock(
  instance: BotInstance,
  target: Vec3,
  name: string,
  props: BlockProps | undefined,
  token: TaskToken,
  tools: FinishTools,
  late = false
): Promise<boolean> {
  const bot = instance.bot;
  if (!bot) return false;
  let misses = 0;
  // a note block takes up to 24 clicks
  for (let i = 0; i < 40 && misses < 2; i++) {
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    const block = bot.blockAt(target);
    const now = read(block);
    if (!block || !now) return false;
    const step = nextStep(name, props, now);
    if (!step || (step.late && !late)) return true;
    try {
      if (step.items) {
        const wanted = step.items;
        if (isCreativeMode(bot)) {
          const known = wanted.find((n) => bot.registry.itemsByName[n]);
          if (known && !bot.inventory.items().some((it) => wanted.includes(it.name))) await creativeEnsureItem(bot, known, 1);
        }
        const item = wanted.map((n) => bot.inventory.items().find((it) => it.name === n)).find(Boolean);
        if (!item) return false;
        if (bot.heldItem?.name !== item.name) await tools.equip(bot, item, token);
      }
      if (step.how === "add") {
        const down = now.props.type === "top";
        const place = (bot as unknown as { _genericPlace(b: Block, face: Vec3, o: object): Promise<unknown> })._genericPlace;
        await tools.bounded(place(block, v3(0, down ? -1 : 1, 0), { swingArm: "right" }), token, "add to block");
      } else if (step.how === "pour") {
        const point = pourPoint(bot, target, true);
        if (!point) return false;
        await bot.lookAt(point, true);
        await sleep(110);
        bot.activateItem(false);
      } else if (name.endsWith("_fence_gate") && isTrue(props?.open)) {
        // a gate swings away from the player: look the way it should face
        await bot.look(yawOfCardinal(String(props?.facing ?? "north")), 0, true);
        await sleep(110);
        const click = (bot as unknown as { _genericPlace(b: Block, face: Vec3, o: object): Promise<unknown> })._genericPlace;
        await tools.bounded(click(block, v3(0, 1, 0), { forceLook: "ignore", swingArm: "right" }), token, "open gate");
      } else {
        await tools.bounded(bot.activateBlock(block, v3(0, 1, 0)), token, "use on block");
      }
    } catch (e) {
      if (token.cancelled) throw e;
    }
    const before = JSON.stringify(now);
    let changed = false;
    for (let t = 0; t < 14 && !changed; t++) {
      await sleep(40);
      changed = JSON.stringify(read(bot.blockAt(target))) !== before;
    }
    if (!changed) misses++;
    else misses = 0;
  }
  return false;
}
