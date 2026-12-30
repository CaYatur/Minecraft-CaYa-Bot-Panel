import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { withHand } from "./hands";
import type { TaskToken } from "../../core/TaskQueue";
import { yawOfCardinal, type BlockProps, type Look, type Offset } from "./attach";
import { creativeEnsureItem, isCreativeMode } from "./creative";
import { pour } from "./click";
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
  /** only a click on one of these sides does it */
  sides?: readonly Offset[];
  /** the direction to look while clicking */
  look?: Look;
}

const TOP: Offset = [0, 1, 0];
const BOTTOM: Offset = [0, -1, 0];
/** A hoe or a shovel does nothing on the lower side. */
const NOT_BELOW: readonly Offset[] = [TOP, [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
export const ALL_SIDES: readonly Offset[] = [...NOT_BELOW, BOTTOM];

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

/** Clicked there with the item `name` the block takes it in itself, nothing goes beside it. */
export function takesIn(name: string, now: { name: string; props: BlockProps }, side: Offset): boolean {
  if (now.name !== name) return false;
  if (name.endsWith("_slab")) return side[1] !== 0 && now.props.type === (side[1] > 0 ? "bottom" : "top");
  const key = countKey(name);
  if (!key) return false;
  return name === "snow" ? side[1] > 0 && num(now.props[key], 1) < 8 : num(now.props[key], 1) < 4;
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

/** What has to go into the block that stands there until it is the wanted one. */
export function materialsLeft(name: string, props: BlockProps | undefined, now: { name: string; props: BlockProps }): Array<[string, number]> {
  if (now.name === name) {
    const more = unitsOf(name, props) - unitsOf(name, now.props);
    return more > 0 ? [[name, more]] : [];
  }
  const all = materialsOf(name, props);
  // dirt that becomes a field, a pot without its flower
  return nextStep(name, props, now) ? all.filter(([n]) => n !== name) : all;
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
    if (name === "farmland" && /^(dirt|grass_block|dirt_path)$/.test(now.name)) return { items: ["netherite_hoe", "diamond_hoe", "iron_hoe", "golden_hoe", "copper_hoe", "stone_hoe", "wooden_hoe"], how: "click", sides: NOT_BELOW };
    if (/^(dirt_path|grass_path)$/.test(name) && /^(dirt|grass_block)$/.test(now.name)) return { items: SHOVELS, how: "click", sides: NOT_BELOW };
    return null;
  }
  if (!props) return null;
  if (name.endsWith("_slab") && props.type === "double" && now.props.type !== "double") return { items: [name], how: "add", sides: [now.props.type === "top" ? BOTTOM : TOP] };
  const key = countKey(name);
  if (key && num(now.props[key], 1) < num(props[key], 1)) return { items: [name], how: "add", ...(name === "snow" && { sides: [TOP] }) };
  if (isTrue(props.waterlogged) && now.props.waterlogged !== undefined && !isTrue(now.props.waterlogged)) return { items: ["water_bucket"], how: "pour" };
  const differs = (k: string) => props[k] !== undefined && now.props[k] !== undefined && String(props[k]) !== String(now.props[k]);
  if (name === "repeater" && differs("delay")) return { items: null, how: "click" };
  if (name === "comparator" && differs("mode")) return { items: null, how: "click" };
  if (name === "note_block" && differs("note")) return { items: null, how: "click" };
  if (name === "daylight_detector" && differs("inverted")) return { items: null, how: "click" };
  if (/(^|_)campfire$/.test(name) && String(props.lit) === "false" && isTrue(now.props.lit)) return { items: SHOVELS, how: "click", sides: NOT_BELOW };
  if (/(^|_)candle(_cake)?$/.test(name) && isTrue(props.lit) && !isTrue(now.props.lit)) return { items: ["flint_and_steel", "fire_charge"], how: "click" };
  if (/_(door|fence_gate|trapdoor)$/.test(name) && !name.startsWith("iron_") && differs("open")) {
    if (name.endsWith("_door") && props.half === "upper") return null;
    // a gate opens away from the player and turns round for that if it has to
    const look = name.endsWith("_fence_gate") && isTrue(props.open) && props.facing !== undefined ? { yaw: yawOfCardinal(String(props.facing)), tolerance: 2.2, pitch: null } : undefined;
    return { items: null, how: "click", late: true, ...(look && { look }) };
  }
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

type Item = ReturnType<Bot["inventory"]["items"]>[number];

export interface FinishTools {
  equip(item: Item): Promise<void>;
  /** Clicks the block in that cell on a side the bot sees, from another place if it takes one. True when it changed. */
  use(target: Vec3, name: string, step: FinishStep, item: Item | null): Promise<boolean>;
}

/**
 * A bucket goes where the player looks: a point the eyes really see that puts the water into `target`.
 * `itself`: the block there takes the water (a waterlogged stair).
 */
export function pourPoint(bot: Bot, target: Vec3, itself = false): Vec3 | null {
  const eye = eyesOf(bot);
  for (const y of [0.02, 0.5, 0.25, 0.75, 0.98])
    for (const x of [0.5, 0.02, 0.98, 0.25, 0.75])
      for (const z of [0.5, 0.02, 0.98, 0.25, 0.75]) {
        const point = target.offset(x, y, z);
        const dir = point.minus(eye);
        if (dir.norm() <= 4.4 && poursInto(bot, dir.normalize(), itself)?.equals(target)) return point;
      }
  return null;
}

const eyesOf = (bot: Bot): Vec3 => bot.entity.position.offset(0, (bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62, 0);
const SIDES = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]] as const;

/** The cell a bucket fills when the player looks that way. */
function poursInto(bot: Bot, dir: Vec3, itself: boolean): Vec3 | null {
  const world = bot.world as unknown as { raycast(from: Vec3, dir: Vec3, range: number): { position: Vec3; face: number } | null };
  const hit = world.raycast(eyesOf(bot), dir, 4.5);
  const side = hit && SIDES[hit.face];
  if (!hit || (!side && !itself)) return null;
  return itself ? hit.position : hit.position.offset(side![0], side![1], side![2]);
}

/** With the look it has now the bot pours into that cell. */
export function looksInto(bot: Bot, cell: Vec3): boolean {
  const { yaw, pitch } = bot.entity;
  return Boolean(poursInto(bot, v3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)), false)?.equals(cell));
}

export const read = (b: Block | null) => (b ? { name: b.name, props: (b.getProperties?.() ?? {}) as BlockProps } : null);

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
    let changed = false;
    // the server tells of water, and before 1.13 of what is in a pot, a moment later
    const settles = async () => {
      const before = JSON.stringify(now);
      for (let t = 0; t < 14 && !changed; t++) {
        await sleep(40);
        changed = JSON.stringify(read(bot.blockAt(target))) !== before;
      }
    };
    try {
      let item: Item | null = null;
      if (step.items) {
        const wanted = step.items;
        if (isCreativeMode(bot)) {
          const known = wanted.find((n) => bot.registry.itemsByName[n]);
          if (known && !bot.inventory.items().some((it) => wanted.includes(it.name))) await creativeEnsureItem(bot, known, 1);
        }
        item = wanted.map((n) => bot.inventory.items().find((it) => it.name === n)).find(Boolean) ?? null;
        if (!item) return false;
      }
      if (step.how === "pour") {
        const point = pourPoint(bot, target, true);
        const bucket = item;
        if (!point || !bucket) return false;
        await withHand(bot, "build", async () => {
          await tools.equip(bucket);
          await bot.lookAt(point, true);
          await sleep(110);
          await pour(bot);
        });
        await settles();
      } else {
        changed = await tools.use(target, name, step, item);
        // a second click would take the flower out again
        if (name.startsWith("potted_")) await settles();
      }
    } catch (e) {
      if (token.cancelled) throw e;
    }
    misses = changed ? 0 : misses + 1;
  }
  return false;
}
