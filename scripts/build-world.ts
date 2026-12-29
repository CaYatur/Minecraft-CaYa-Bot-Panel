/**
 * A small fake server with a bot, enough to run the real build service from the order to the last block.
 * Placing follows the rules of the game for what the tests build: axis of logs, hinge of doors, halves, facings.
 * The server answers every click, and with `strict` it takes only clicks a player can make. The bot falls and
 * jumps; walking puts it on the nearest place that fits. Import this before anything of the build module.
 */
import { EventEmitter } from "events";
import * as fs from "fs";
import Module from "module";
import * as os from "os";
import * as path from "path";
import { Vec3 } from "vec3";

// schematics of the tests do not belong in the real data folder
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "caya-build-"));
process.env.CAYA_DATA_DIR = dataDir;
process.on("exit", () => fs.rmSync(dataDir, { recursive: true, force: true }));

type Props = Record<string, string | number | boolean>;
export interface PlannedBlock {
  dx: number;
  dy: number;
  dz: number;
  name: string;
  properties?: Props;
}

const plans = new Map<string, PlannedBlock[]>();
let worlds = 0;
const stand_ins: Record<string, unknown> = {
  "../movement": { ensureMovement: (i: { bot: unknown }) => i.bot, resetSearchBudget() {}, setSearchBudget() {}, SEARCH_BUDGETS: [32, 96] },
  "../movement/trail": { cutPathAtDrop() {} },
  "../gather/smartGather": { runSmartCollectDrops: async () => {} },
  "./library": {
    loadParsedSchematic: async (id: string) => ({ meta: { id, name: id }, blocks: plans.get(id)!.map((b) => ({ ...b })), width: 1, height: 1, length: 1 }),
    materialCounts: (blocks: PlannedBlock[]) => blocks.reduce<Record<string, number>>((all, b) => ({ ...all, [b.name]: (all[b.name] ?? 0) + 1 }), {})
  }
};
const loader = Module as unknown as { _load(request: string, parent: { filename?: string } | undefined, main: boolean): unknown };
const load = loader._load;
loader._load = function (request, parent, main) {
  const inBuild = /[\\/]modules[\\/]build[\\/][^\\/]+$/.test(parent?.filename ?? "");
  return inBuild && request in stand_ins ? stand_ins[request] : load.call(this, request, parent, main);
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const DIR: Record<string, [number, number, number]> = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };
const isTrue = (v: unknown) => v === true || v === "true";
const OPPOSITE: Record<string, string> = { north: "south", south: "north", west: "east", east: "west" };

export interface WorldOptions {
  version?: string;
  creative?: boolean;
  /** what the bot carries */
  items?: Record<string, number>;
  /** answer time of the server in ms */
  latency?: number;
  /** the server refuses this placement; `look` = the bot looks at the block it clicks */
  refuse?: (cell: Vec3, item: string, look: boolean) => boolean;
  /** the server checks clicks: a side the eyes are in front of, the look on the block, within reach */
  strict?: boolean;
}

export function fakeWorld(options: WorldOptions = {}) {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const registry = require("prismarine-registry")(options.version ?? "1.21.11");
  const Block = require("prismarine-block")(registry);
  /* eslint-enable @typescript-eslint/no-var-requires */
  const states = new Map<string, number>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const stateOf = (name: string, props: Props = {}): number => {
    const type = registry.blocksByName[name];
    return Block.fromProperties(type.id, { ...Block.fromStateId(type.defaultState, 0).getProperties(), ...props }, 0).stateId;
  };
  const ground = stateOf("stone");
  const at = (x: number, y: number, z: number) => {
    const b = Block.fromStateId(states.get(key(x, y, z)) ?? (y < 64 ? ground : 0), 0);
    b.position = new Vec3(x, y, z);
    return b;
  };
  const solid = (x: number, y: number, z: number) => at(x, y, z).boundingBox === "block";
  const full = (b: { shapes: number[][] }) => b.shapes.length === 1 && b.shapes[0]!.join() === "0,0,0,1,1,1";
  const stats = { /** water poured where it runs out of its rim */ spilled: 0, placed: 0, refused: 0, dug: 0, /** clicks on a block that did something */ used: 0, /** clicks no player can make */ blind: 0, /** a click with food that did nothing else */ eating: false };

  const bag = new Map<string, number>(Object.entries(options.items ?? {}));
  const item = (name: string) => ({ name, count: bag.get(name)!, type: registry.itemsByName[name].id, slot: 9 });
  let held: string | null = null;
  const controls: Record<string, boolean> = {};

  class Bot extends EventEmitter {
    registry = registry;
    username = "Bot";
    entity = { position: new Vec3(-2.5, 64, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true, eyeHeight: 1.62 };
    controlState = controls;
    /** one step of the game, faster than in the real one: only up and down */
    step() {
      const { position: p, velocity: v } = this.entity;
      if (this.entity.onGround && controls.jump) v.y = 0.42;
      else if (!this.entity.onGround || !onTop(p)) v.y = (v.y - 0.08) * 0.98;
      else v.y = 0;
      let y = p.y + v.y;
      if (v.y <= 0) for (let floor = Math.ceil(p.y - 1e-6); floor > y - 1e-6; floor--) if (onTop(new Vec3(p.x, floor, p.z))) y = floor;
      this.entity.onGround = v.y <= 0 && onTop(new Vec3(p.x, y, p.z));
      if (this.entity.onGround) v.y = 0;
      this.entity.position = new Vec3(p.x, y, p.z);
      this.emit("physicsTick");
    }
    game = { gameMode: options.creative ? "creative" : "survival", dimension: "overworld", minY: -64, height: 384 };
    players = {};
    entities = {};
    quickBarSlot = 0;
    inventory = {
      items: () => [...bag.keys()].filter((n) => bag.get(n)! > 0).map(item),
      emptySlotCount: () => 36 - bag.size,
      slots: [] as unknown[],
      inventoryStart: 9,
      inventoryEnd: 36,
      hotbarStart: 36
    };
    get heldItem() {
      return held && bag.get(held) ? item(held) : null;
    }
    creative = {
      setInventorySlot: async (_slot: number, it: { name: string; count: number }) => {
        bag.set(it.name, it.count);
      }
    };
    pathfinder = {
      goal: null as unknown,
      movements: { exclusionAreasBreak: [] },
      setGoal: (goal: { isEnd(p: Vec3): boolean } | null) => {
        this.pathfinder.goal = goal;
        if (goal) setTimeout(() => this.pathfinder.goal === goal && this.walk(goal), 5);
      },
      stop: () => {
        this.pathfinder.goal = null;
      }
    };
    /** straight to the nearest cell that is an end of the goal and can be walked to */
    private walk(goal: { isEnd(p: Vec3): boolean }) {
      const queue = [this.entity.position.floored()];
      const seen = new Set(queue.map(String));
      for (let i = 0; i < queue.length && i < 6000; i++) {
        const c = queue[i]!;
        if (goal.isEnd(c)) {
          this.entity.position = c.offset(0.5, 0, 0.5);
          return this.emit("goal_reached", goal);
        }
        for (const [dx, , dz] of Object.values(DIR)) {
          for (const dy of [0, 1, -1, -2, -3]) {
            const n = c.offset(dx, dy, dz);
            if (seen.has(String(n)) || solid(n.x, n.y, n.z) || solid(n.x, n.y + 1, n.z) || !solid(n.x, n.y - 1, n.z)) continue;
            // over the edge first, then down
            if ((dy === 1 && solid(c.x, c.y + 2, c.z)) || (dy < 0 && (solid(n.x, c.y + 1, n.z) || solid(n.x, c.y, n.z)))) continue;
            seen.add(String(n));
            queue.push(n);
          }
        }
      }
      return this.emit("path_update", { status: "noPath", path: [] });
    }
    blockAt(p: Vec3) {
      const f = p.floored();
      return at(f.x, f.y, f.z);
    }
    findBlocks() {
      return [];
    }
    canDigBlock() {
      return true;
    }
    async equip(it: { name: string }) {
      held = it.name;
    }
    async look(yaw: number, pitch: number) {
      Object.assign(this.entity, { yaw, pitch });
    }
    async lookAt(p: Vec3) {
      const d = p.minus(this.entity.position.offset(0, 1.62, 0));
      Object.assign(this.entity, { yaw: Math.atan2(-d.x, -d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) });
    }
    setControlState(name: string, on: boolean) {
      controls[name] = on;
    }
    clearControlStates() {
      for (const k of Object.keys(controls)) delete controls[k];
    }
    stopDigging() {}
    async dig(block: { position: Vec3 }) {
      await sleep(10);
      const { x, y, z } = block.position;
      const old = at(x, y, z);
      if (!options.creative && old.canHarvest(this.heldItem?.type ?? null)) {
        for (const id of old.drops as Array<number | { drop: number }>) {
          const name = registry.items[typeof id === "number" ? id : id.drop]?.name as string | undefined;
          if (name) bag.set(name, (bag.get(name) ?? 0) + 1);
        }
      }
      stats.dug++;
      this.put(x, y, z, 0);
    }
    put(x: number, y: number, z: number, state: number) {
      const old = at(x, y, z);
      states.set(key(x, y, z), state);
      this.emit("blockUpdate", old, at(x, y, z));
      this.emit(`blockUpdate:${new Vec3(x, y, z)}`, old, at(x, y, z));
    }
    async activateBlock(ref: { position: Vec3 }, face: Vec3, delta: Vec3) {
      await this._genericPlace(ref, face, { delta });
    }
    deactivateItem() {
      stats.eating = false;
    }
    world = {
      raycast: (from: Vec3, dir: Vec3, range: number) => {
        let last = from.floored();
        for (let d = 0; d < range; d += 0.02) {
          const cell = from.plus(dir.scaled(d)).floored();
          if (solid(cell.x, cell.y, cell.z)) return { position: cell, face: [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]].findIndex((f) => cell.offset(f[0]!, f[1]!, f[2]!).equals(last)) };
          last = cell;
        }
        return null;
      }
    };
    /** a bucket is emptied where the look ends */
    activateItem() {
      if (held !== "water_bucket" || !bag.get(held)) return;
      const { yaw, pitch, position } = this.entity;
      const hit = this.world.raycast(position.offset(0, 1.62, 0), new Vec3(0 - Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), 0 - Math.cos(yaw) * Math.cos(pitch)), 4.5);
      const face = hit && [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]][hit.face];
      if (!face) return;
      const cell = hit.position.offset(face[0]!, face[1]!, face[2]!);
      bag.set(held, bag.get(held)! - (options.creative ? 0 : 1));
      // where it runs to: over solid ground and not over the edge
      const wet = [cell];
      for (const c of wet) for (const [dx, , dz] of Object.values(DIR)) {
        const n = c.offset(dx, 0, dz);
        if (Math.abs(n.x - cell.x) + Math.abs(n.z - cell.z) < 8 && !solid(n.x, n.y, n.z) && solid(c.x, c.y - 1, c.z) && !wet.some((w) => w.equals(n))) wet.push(n);
      }
      if (wet.some((c) => !solid(c.x, c.y - 1, c.z))) stats.spilled++;
      setTimeout(() => {
        for (const c of wet) if (at(c.x, c.y, c.z).name === "air") this.put(c.x, c.y, c.z, stateOf("water", { level: Math.abs(c.x - cell.x) + Math.abs(c.z - cell.z) }));
        this.put(cell.x, cell.y, cell.z, stateOf("water", { level: 0 }));
      }, options.latency ?? 5);
    }
    async placeBlock(ref: { position: Vec3 }, face: Vec3) {
      const spot = new Vec3(0.5 + face.x * 0.5, 0.5 + face.y * 0.5, 0.5 + face.z * 0.5);
      await this.lookAt(ref.position.plus(spot));
      await this._genericPlace(ref, face, { delta: spot });
    }
    // called without its bot
    _genericPlace = async (ref: { position: Vec3 }, face: Vec3, o: { delta: Vec3 }) => {
      const inBag = held ?? "";
      const name = held === "carrot" ? "carrots" : held === "powder_snow_bucket" ? "powder_snow" : inBag;
      const { yaw, pitch, position } = this.entity;
      const eye = position.offset(0, controls.sneak ? 1.27 : 1.62, 0);
      const cell = ref.position.plus(face);
      // the line of the look goes through the clicked block, and the eyes are in front of the clicked side
      const looks = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1].some((t) => {
        const far = eye.distanceTo(ref.position.plus(o.delta)) + t;
        const at = eye.offset(0 - Math.sin(yaw) * Math.cos(pitch) * far, Math.sin(pitch) * far, 0 - Math.cos(yaw) * Math.cos(pitch) * far);
        return at.floored().equals(ref.position);
      });
      const side = eye.minus(ref.position.plus(o.delta));
      const fair = side.x * face.x + side.y * face.y + side.z * face.z > 0 && side.norm() <= 4.5;
      if (!fair) stats.blind++;
      const body = Math.abs(position.x - cell.x - 0.5) < 0.8 && Math.abs(position.z - cell.z - 0.5) < 0.8 && position.y < cell.y + 1 && position.y + 1.8 > cell.y;
      setTimeout(() => {
        const used = !controls.sneak && !(options.strict && !(fair && looks)) && useOn(ref.position, bag.get(inBag) ? name : "", face);
        if (used) {
          stats.used++;
          if (used.takes) bag.set(name, bag.get(name)! - (options.creative ? 0 : 1));
          for (const p of [ref.position, cell]) this.put(p.x, p.y, p.z, p === cell ? at(p.x, p.y, p.z).stateId : used.state);
          return;
        }
        const barren = name === "carrots" && at(cell.x, cell.y - 1, cell.z).name !== "farmland";
        if (barren) stats.eating = true;
        if (barren || !bag.get(inBag) || !registry.blocksByName[name] || solid(cell.x, cell.y, cell.z) || (body && registry.blocksByName[name]?.boundingBox !== "empty") || (options.strict && !(fair && looks)) || options.refuse?.(cell, name, looks)) {
          stats.refused++;
          for (const p of [ref.position, cell]) this.put(p.x, p.y, p.z, at(p.x, p.y, p.z).stateId);
          return;
        }
        bag.set(inBag, bag.get(inBag)! - (options.creative ? 0 : 1));
        stats.placed++;
        for (const [dy, state] of stateFor(name, cell, face, o.delta, yaw)) this.put(cell.x, cell.y + dy, cell.z, state);
      }, options.latency ?? 5);
    };
  }
  /** something to stand on right under feet at that place */
  const onTop = (p: Vec3) => Math.abs(p.y - Math.round(p.y)) < 1e-6 && [-0.3, 0.3].some((x) => [-0.3, 0.3].some((z) => solid(Math.floor(p.x + x), Math.round(p.y) - 1, Math.floor(p.z + z))));

  /** what a click makes of the block that stands there: it takes the item in, opens or switches */
  function useOn(p: Vec3, item: string, face: Vec3): { state: number; takes?: boolean } | null {
    const b = at(p.x, p.y, p.z);
    const now = b.getProperties() as Props;
    const becomes = (props: Props, takes = false) => ({ state: stateOf(b.name, { ...now, ...props }), takes });
    if (b.name === item && item === "candle" && Number(now.candles) < 4) return becomes({ candles: Number(now.candles) + 1 }, true);
    if (b.name === item && item === "snow" && face.y > 0 && Number(now.layers) < 8) return becomes({ layers: Number(now.layers) + 1 }, true);
    if (b.name === item && item.endsWith("_slab") && ((now.type === "bottom" && face.y > 0) || (now.type === "top" && face.y < 0))) return becomes({ type: "double" }, true);
    if (/^(dirt|grass_block)$/.test(b.name) && item.endsWith("_hoe") && face.y >= 0 && at(p.x, p.y + 1, p.z).name === "air") return { state: stateOf("farmland") };
    if (b.name === "repeater") return becomes({ delay: (Number(now.delay) % 4) + 1 });
    if (/_(trapdoor|fence_gate)$/.test(b.name)) return becomes({ open: !isTrue(now.open) });
    return b.name === "lever" ? becomes({ powered: !isTrue(now.powered) }) : null;
  }

  /** the state the game gives a block, with its height above the clicked cell (a door is two of them) */
  function stateFor(name: string, cell: Vec3, face: Vec3, cursor: Vec3, yaw: number): Array<[number, number]> {
    const front = ["north", "west", "south", "east"][((Math.round(yaw / (Math.PI / 2)) % 4) + 4) % 4]!;
    const names = (registry.blocksByName[name].states as Array<{ name: string }>).map((s) => s.name);
    const half = face.y === -1 || (face.y === 0 && cursor.y > 0.5) ? "top" : "bottom";
    if (name.endsWith("_door")) {
      const [fx, , fz] = DIR[front]!;
      const side = (s: number) => [0, 1].map((y) => at(cell.x + s * fz, cell.y + y, cell.z - s * fx));
      const [left, right] = [side(1), side(-1)];
      const walls = [...right].filter(full).length - left.filter(full).length;
      const door = (b: ReturnType<typeof at>) => b.name.endsWith("_door") && b.getProperties().half === "lower";
      const [dl, dr] = [door(left[0]), door(right[0])];
      // which half of the floor block was clicked, seen from the player
      const clicked = (cursor.x - 0.5) * (0 - fz) + (cursor.z - 0.5) * fx > 0 ? "right" : "left";
      const hinge = (dl && !dr) || walls > 0 ? "right" : (dr && !dl) || walls < 0 ? "left" : clicked;
      return ["lower", "upper"].map((h, dy) => [dy, stateOf(name, { facing: front, hinge, half: h })]);
    }
    const props: Props = {};
    if (names.includes("axis")) props.axis = face.x ? "x" : face.z ? "z" : "y";
    if (name.endsWith("_slab")) props.type = half;
    const wall = Object.keys(DIR).find((d) => DIR[d]![0] === face.x && DIR[d]![2] === face.z);
    if (name.endsWith("_stairs")) Object.assign(props, { half, facing: front });
    else if (name.endsWith("_trapdoor")) Object.assign(props, { half, facing: wall ?? OPPOSITE[front]! });
    else if (name === "lever") Object.assign(props, { face: wall ? "wall" : "floor", facing: wall ?? front });
    else if (names.includes("facing")) props.facing = name.endsWith("_fence_gate") ? front : OPPOSITE[front]!;
    return [[0, stateOf(name, props)]];
  }

  const bot = new Bot();
  setInterval(() => bot.step(), 10).unref();
  const logs: string[] = [];
  const line = (level: string) => (a: string, b?: string) => void logs.push(`${level} ${a}${b ? ` | ${b}` : ""}`);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { TaskQueue } = require("../server/src/core/TaskQueue") as typeof import("../server/src/core/TaskQueue");
  const instance = Object.assign(new EventEmitter(), {
    bot,
    status: "online",
    tasks: new TaskQueue(),
    config: { id: `bot${plans.size}`, serverId: `server${++worlds}`, username: "Bot", movement: { scaffoldBlocks: ["dirt"], canDig: true, allowPlace: true }, inventory: { keepItems: [] } },
    runtime: { dimension: "overworld" },
    getLogger: () => ({ info: line("info"), warn: line("warn"), error: line("error"), success: line("ok"), debug: line("debug") }),
    combat: { pauseCompanionPathing() {} },
    gather: {
      runCollectBlock: async (name: string) => {
        throw new Error(`no ${name} here`);
      },
      runCollectDrops: async () => {}
    },
    craft: { canCraft: () => false, runCraftInline: async () => {} },
    getKnownChests: () => []
  });
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { BuildService } = require("../server/src/modules/build/index") as typeof import("../server/src/modules/build/index");
  const service = new BuildService(instance as never);

  return {
    bot,
    bag,
    stats,
    logs,
    instance,
    service,
    set: (x: number, y: number, z: number, name: string, props?: Props) => void states.set(key(x, y, z), stateOf(name, props)),
    get: (x: number, y: number, z: number) => at(x, y, z),
    /** orders the build at 0,64,0; a second call with the same blocks is the same schematic */
    order: (blocks: PlannedBlock[], more: Record<string, unknown> = {}) => {
      const id = `plan${plans.size}`;
      plans.set(id, blocks);
      return service.enqueueBuild({ schematicId: id, origin: { mode: "coords", x: 0, y: 64, z: 0 }, ...more } as never);
    },
    /** waits for the end of all tasks (or `until`); false when it takes too long */
    finish: async (ms = 30_000, until = () => !instance.tasks.currentSummary && !instance.tasks.queueSummaries.length) => {
      for (const end = Date.now() + ms; !until(); await sleep(20)) if (Date.now() > end) return false;
      return true;
    },
    /** blocks that are missing or not as planned */
    wrong: (blocks: PlannedBlock[]) =>
      blocks.flatMap((b) => {
        const now = at(b.dx, 64 + b.dy, b.dz);
        const props = now.getProperties() as Props;
        const turned = Object.entries(b.properties ?? {}).filter(([k, v]) => String(props[k]) !== String(v));
        return now.name !== b.name ? [`${b.dx},${b.dy},${b.dz} ${b.name} is ${now.name}`] : turned.length ? [`${b.dx},${b.dy},${b.dz} ${b.name} ${turned.map(([k, v]) => `${k} ${v} is ${props[k]}`).join()}`] : [];
      })
  };
}
