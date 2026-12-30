import type { Bot } from "mineflayer";
import type { Item } from "prismarine-item";
import type { BotInstance } from "../../core/BotInstance";
import { isHostileMob } from "../combat/mobs";
import { CLICKABLE, type Spot as Cell } from "../build/aim";
import { v3 } from "../build/vec3util";
import { isParkourLocked } from "../movement/parkour";

/** Düşüş kurtarma yöntemi (öncelik skoru yüksek = tercih) */
export type FallMethod =
  | "water"
  | "hay"
  | "slime"
  | "cobweb"
  | "ladder"
  | "scaffolding"
  | "powder_snow"
  | "none";

export interface FallGuardState {
  active: boolean;
  falling: boolean;
  method: FallMethod | null;
  fallDistance: number;
  remainingBlocks: number;
  predictedDamage: number;
  lethal: boolean;
  lastAction: string;
  inventoryOptions: FallMethod[];
}

export interface FallGuardConfig {
  enabled: boolean;
  /** Bu HP hasarı ve üstünde müdahale (1 HP = yarım kalp) */
  minDamageHp: number;
  /** Hasar sonrası can bu altına düşecekse "ölümcül" say */
  lethalHealthMargin: number;
  /**
   * Yere bu kadar blok kala MLG başlat (taban).
   * Gerçek tetik: hız + ping ile dinamik hesaplanır; bu değer alt sınır / UI.
   */
  mlgTriggerBlocks: number;
  /** Sadece tehlikeli/lethal fallte müdahale */
  onlyWhenDangerous: boolean;
  /** MLG sonrası malzeme geri al (su neredeyse her zaman) */
  autoReclaim: boolean;
  /** Su/powder snow kovası — zor durum dışında kesin geri al */
  reclaimWater: boolean;
  /** Hay/slime/cobweb/ladder/scaffolding kır-al */
  reclaimBlocks: boolean;
}

export const DEFAULT_FALL_GUARD: FallGuardConfig = {
  enabled: true,
  minDamageHp: 4,
  lethalHealthMargin: 2,
  // 4.5 blok raycast sınırına yakın erken tetik — asıl place daha alçakta
  mlgTriggerBlocks: 5.5,
  onlyWhenDangerous: true,
  autoReclaim: true,
  reclaimWater: true,
  reclaimBlocks: true
};

/** MLG sonrası geri alınacak place kaydı */
interface MlgRecoverJob {
  id: number;
  method: FallMethod;
  x: number;
  y: number;
  z: number;
  placedAt: number;
  /** son deneme zamanı */
  lastTryAt: number;
  tries: number;
  /** bu time kadar dene */
  deadline: number;
  /** su = yüksek öncelik */
  priority: number;
  /** isteğe bağlı blok adı (kırılacak) */
  blockName?: string;
  /** a ladder or a vine: the way out from its wall */
  away?: Cell;
  /** peş peşe unsafe tick — vakit kaybını kes */
  unsafeStreak?: number;
  /** MLG sonrası target dolu kova sayısı (geri alınca buna ulaş); for a block how many of it the bot had */
  wantFilledCount?: number;
  filledName?: string;
  usedBuckets?: number;
}

/** Blok etkileşim menzili (su koyabilmek for katı bloğa bakış) */
const BLOCK_REACH = 4.45;
/** The game lets a hand reach 4.5 blocks from the eye. A click from further away is lost. */
const REACH = 4.495;
const EYE = 1.62;
// caya-combat-mlg-stability-v2: MLG hazırlık kilidi + tahmini iniş doğrulaması.
const caya_combat_mlg_stability_v2_fall_guard = true;

/** What breaks a fall and the items for it, old names too. A boat is not among them: who lands on one is hurt like on stone. */
const ITEMS: Array<[FallMethod, RegExp]> = [
  ["water", /^water_bucket$/],
  ["powder_snow", /^powder_snow_bucket$/],
  ["scaffolding", /^scaffolding$/],
  ["ladder", /^(ladder|vine)$/],
  ["hay", /^hay_block$/],
  ["slime", /^slime(_block)?$/],
  ["cobweb", /^(cob)?web$/]
];
/** The game puts these down only where nobody is: the feet have to be above them. */
const isSolid = (method: FallMethod) => method === "hay" || method === "slime";
const isBucketed = (method: FallMethod) => method === "water" || method === "powder_snow";

/** One click: the block that is clicked, the side, the cell that is filled by it, and where the bot looks. */
interface Click {
  on: Cell;
  face: Cell;
  cell: Cell;
  look: Cell;
}

/** Yumuşak iniş / hasarsız yüzeyler */
const SOFT_LANDING = new Set([
  "water",
  "bubble_column",
  "lava",
  "cobweb",
  "web",
  "powder_snow",
  "hay_block",
  "slime_block",
  "slime",
  "honey_block",
  "scaffolding",
  "ladder",
  "vine",
  "twisting_vines",
  "weeping_vines",
  "twisting_vines_plant",
  "weeping_vines_plant",
  "sweet_berry_bush"
]);

/**
 * Su/tekne MLG for kötü yüzey — yaprak, çit, cam paneli, karpet vb.
 * Üzerine su koymak boşa gider veya hasarı kesmez.
 */
function isBadWaterSurfaceName(n0: string): boolean {
  const n = n0.replace(/^minecraft:/, "").toLowerCase();
  if (n.includes("leaves") || n.includes("leaf")) return true;
  if (n.includes("fence") || n.includes("fence_gate")) return true;
  if (n.endsWith("_wall") || n.includes("_wall_")) return true;
  if (n.includes("pane") || n.includes("bars") || n.includes("iron_bars")) return true;
  if (n.endsWith("_carpet") || n === "moss_carpet" || n === "snow" || n === "powder_snow") return true;
  if (n.includes("slab") || n.includes("stairs") || n.includes("trapdoor")) return true;
  if (n.includes("door") && !n.includes("trapdoor")) return true;
  if (n.includes("sign") || n.includes("banner") || n.includes("torch") || n.includes("lantern")) return true;
  if (n.includes("flower") || n.includes("tulip") || n.includes("orchid") || n.includes("lilac")) return true;
  // ot/bitki — grass_block DEĞİL (includes("grass") grass_block'u da bozardı)
  if (
    n === "grass" ||
    n === "short_grass" ||
    n === "tall_grass" ||
    n === "fern" ||
    n === "large_fern" ||
    n.includes("seagrass") ||
    n.includes("kelp") ||
    n === "dead_bush"
  ) {
    return true;
  }
  if (n.includes("sapling") || n.includes("mushroom") || n.includes("roots") || n.includes("fungus")) return true;
  if (n.includes("vine") || n === "lily_pad" || n === "scaffolding" || n === "ladder" || n === "cobweb") return true;
  if (n.includes("button") || n.includes("pressure_plate") || n.includes("rail") || n.includes("carpet")) return true;
  if (n.includes("candle") || n.includes("head") || n.includes("skull") || n.includes("pot")) return true;
  if (n.includes("chain") || n === "pointed_dripstone" || n.includes("amethyst_bud")) return true;
  if (n === "hopper" || n === "lectern" || n.includes("anvil") || n === "bell") return true;
  if (n.includes("chest") || n.includes("barrel") || n === "ender_chest") return true; // weird top
  return false;
}

/** What the bot knows of a block; the boxes are what it is held up by. */
type Seen = { name: string; boundingBox?: string; shapes?: unknown[] } | null | undefined;
const isFullCube = (block: Seen) => String(block?.shapes) === "0,0,0,1,1,1";

/** Tam blok yüzey mi? (su koyulabilir) */
function isWaterPlaceableBlock(block: Seen): boolean {
  if (!block) return false;
  const n = block.name.replace(/^minecraft:/, "");
  if (isAirName(n)) return false;
  // before 1.13 these are the names of whole blocks, not of a plant and of a layer
  if ((n === "grass" || n === "snow") && isFullCube(block)) return true;
  if (n.includes("water") || n === "lava" || n === "bubble_column") return false;
  if (isBadWaterSurfaceName(n)) return false;
  // mineflayer: full cube genelde "block"
  const bb = block.boundingBox;
  if (bb && bb !== "block") return false;
  return true;
}

/**
 * Çarpışmasız, suyun değiştirdiği bitkiler (short_grass, eğrelti, çiçek…).
 * İniş bunlarda değil, altındaki tam bloktadır. Su o hücreye konur.
 */
function isReplaceablePlantName(n0: string): boolean {
  const n = n0.replace(/^minecraft:/, "").toLowerCase();
  if (
    n === "grass" ||
    n === "short_grass" ||
    n === "tall_grass" ||
    n === "fern" ||
    n === "large_fern" ||
    n === "dead_bush" ||
    n === "seagrass" ||
    n === "tall_seagrass" ||
    n === "kelp" ||
    n === "kelp_plant" ||
    n === "nether_sprouts" ||
    n === "crimson_roots" ||
    n === "warped_roots" ||
    n === "brown_mushroom" ||
    n === "red_mushroom" ||
    n === "dandelion" ||
    n === "poppy" ||
    n === "blue_orchid" ||
    n === "allium" ||
    n === "azure_bluet" ||
    n === "oxeye_daisy" ||
    n === "cornflower" ||
    n === "lily_of_the_valley" ||
    n === "wither_rose" ||
    n === "torchflower" ||
    n === "pink_petals" ||
    n === "wildflowers" ||
    n === "sunflower" ||
    n === "lilac" ||
    n === "rose_bush" ||
    n === "peony" ||
    n === "pitcher_plant" ||
    n === "open_eyeblossom" ||
    n === "closed_eyeblossom"
  ) {
    return true;
  }
  if (n.endsWith("_sapling") || n.endsWith("_fungus") || n.endsWith("_tulip")) return true;
  // Tarla ekini: çarpışması yok, su bu hücrenin yerine geçer. Farmland altta kalır.
  if (
    n === "wheat" ||
    n === "carrots" ||
    n === "potatoes" ||
    n === "beetroots" ||
    n === "nether_wart" ||
    n === "cocoa" ||
    n === "melon_stem" ||
    n === "pumpkin_stem" ||
    n === "attached_melon_stem" ||
    n === "attached_pumpkin_stem" ||
    n === "pitcher_crop" ||
    n === "torchflower_crop"
  ) {
    return true;
  }
  if (n.endsWith("_crop") || n.endsWith("_stem")) return true;
  return false;
}

/** Yaprak suyu içine alır; su birikintisi oluşmaz ve düşüş hasarı kesilmez. */
function isWaterloggableLanding(n0: string): boolean {
  const n = n0.replace(/^minecraft:/, "").toLowerCase();
  return n.includes("leaves") || n.endsWith("_leaf");
}

/** Işın/geçiş — düşüş hesabında yok say (yere basılmaz) */
function isFallThroughName(n0: string): boolean {
  const n = n0.replace(/^minecraft:/, "").toLowerCase();
  if (isAirName(n)) return true;
  if (isReplaceablePlantName(n)) return true;
  if (n.includes("sign") || n === "torch" || n.includes("wall_torch") || n.includes("button")) return true;
  if (n.includes("pressure_plate") || n.includes("rail") || n.includes("tripwire") || n === "fire") return true;
  if (n.includes("banner") || n.includes("lever") || n.includes("redstone_wire") || n === "light") return true;
  return false;
}

/** Holds nobody up and does not break a fall: plants, a thin layer of snow, leaf litter. */
function isPassable(block: NonNullable<Seen>): boolean {
  const n = block.name.replace(/^minecraft:/, "");
  if (SOFT_LANDING.has(n) || /water|lava/.test(n)) return false;
  return block.shapes ? !block.shapes.length : isFallThroughName(n);
}

/** Gives way to a block that is put down in its place. A flower does not. */
const GIVES_WAY =
  /^((short_|tall_?)?grass|(large_)?fern|dead_?bush|bush|(short|tall)_dry_grass|leaf_litter|(tall_)?seagrass|nether_sprouts|(crimson|warped|hanging)_roots|snow(_layer)?|(soul_)?fire|(flowing_)?(water|lava)|bubble_column)$/;
const isFree = (block: NonNullable<Seen>) => isAirName(block.name) || (GIVES_WAY.test(block.name) && !isFullCube(block) && !(/^snow/.test(block.name) && block.shapes?.length));

/**
 * Yüksekten düşerken hasar almamak / ölmemek for MLG ve yumuşak iniş.
 * Pathfinder/görevlerden bağımsız, tick bazlı.
 */
export class FallGuardService {
  private bot: Bot | null = null;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private preEquipBusy = false;
  private preEquippedMethod: FallMethod | null = null;
  private lastPreEquipAt = 0;
  private reclaimBusy = false;
  private lastMlgAt = 0;
  private lastEmitAt = 0;
  private lastWarnAt = 0;
  private fallPeakY: number | null = null;
  /** Yaprak gibi su tutmayan yüzeye düşerken yan tam bloğa kayma. */
  private steering = false;
  private steerYaw: number | null = null;
  /** Scaffolding catches nobody who lands on it, but whoever sneaks comes down through it slowly. */
  private sneaking = false;
  /** the highest point of the last jump on slime */
  private top = Infinity;
  /** when the bot last came up or down */
  private lastY = 0;
  private movedAt = 0;
  private recoverJobs: MlgRecoverJob[] = [];
  private recoverSeq = 1;
  private state: FallGuardState = idleState();

  constructor(private readonly instance: BotInstance) {}

  /** Su geri alınırken takip bakışı ve hedefi kovayı kaçırmasın. */
  isReclaiming(): boolean {
    return this.reclaimBusy || this.recoverJobs.length > 0;
  }

  /** Düşüş kayması, MLG ve kova toplama sırasında takip hareketi ezmesin. */
  holdsMovement(): boolean {
    return this.isReclaiming() || this.steering || this.busy;
  }

  getState(): FallGuardState {
    const reclaim =
      this.recoverJobs.length > 0
        ? `reclaim kuyruk:${this.recoverJobs.map((j) => j.method).join(",")}`
        : this.state.lastAction;
    return {
      ...this.state,
      lastAction: reclaim || this.state.lastAction,
      inventoryOptions: [...this.state.inventoryOptions]
    };
  }

  private cfg(): FallGuardConfig {
    const s = this.instance.config.survival as { fallGuard?: Partial<FallGuardConfig> };
    return { ...DEFAULT_FALL_GUARD, ...(s.fallGuard ?? {}) };
  }

  private log() {
    return this.instance.getLogger();
  }

  attach(bot: Bot) {
    this.detach();
    this.bot = bot;
    this.timer = setInterval(() => void this.tick(), 40);
  }

  detach() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.bot = null;
    this.busy = false;
    this.reclaimBusy = false;
    this.preEquipBusy = false;
    this.preEquippedMethod = null;
    this.lastPreEquipAt = 0;
    this.recoverJobs = [];
    this.sneaking = false;
    this.fallPeakY = null;
    this.state = idleState();
  }

  /** MLG place kaydı — sonra geri alınacak */
  private enqueueRecover(
    method: FallMethod,
    pos: { x: number; y: number; z: number },
    opts?: {
      blockName?: string;
      away?: Cell;
      ttlMs?: number;
      wantFilledCount?: number;
      filledName?: string;
      usedBuckets?: number;
    }
  ) {
    const cfg = this.cfg();
    if (!cfg.autoReclaim) return;
    if (method === "water" || method === "powder_snow") {
      if (!cfg.reclaimWater) return;
    } else if (!cfg.reclaimBlocks) return;

    // aynı method for tek iş (konum sonrakine güncellenir)
    this.recoverJobs = this.recoverJobs.filter((j) => j.method !== method);

    const now = Date.now();
    const isWater = method === "water" || method === "powder_snow";
    const job: MlgRecoverJob = {
      id: this.recoverSeq++,
      method,
      x: Math.floor(pos.x),
      y: Math.floor(pos.y),
      z: Math.floor(pos.z),
      placedAt: now,
      lastTryAt: 0,
      tries: 0,
      deadline: now + (opts?.ttlMs ?? (isWater ? 22_000 : 12_000)),
      priority: isWater ? 100 : 50,
      blockName: opts?.blockName,
      away: opts?.away,
      wantFilledCount: opts?.wantFilledCount,
      filledName: opts?.filledName,
      usedBuckets: opts?.usedBuckets ?? 1
    };
    this.recoverJobs.push(job);
    this.recoverJobs.sort((a, b) => b.priority - a.priority || a.placedAt - b.placedAt);
    this.log().info(
      "MLG reclaim queued",
      `${method} @${job.x},${job.y},${job.z}${job.wantFilledCount != null ? ` · target filled=${job.wantFilledCount}` : ""}`
    );
  }

  private emit(force = false) {
    const now = Date.now();
    if (!force && now - this.lastEmitAt < 200) return;
    this.lastEmitAt = now;
    this.instance.emit("fallGuard", { botId: this.instance.config.id, fallGuard: this.getState() });
  }

  private async tick() {
    const bot = this.bot;
    if (!bot || this.instance.status !== "online" || !bot.entity) return;
    if (this.endsJumping(bot)) this.sneak(bot, true);
    else if (this.sneaking && ((bot.entity.velocity?.y ?? 0) > -0.3 || isEffectivelyGrounded(bot))) this.sneak(bot, false);
    const cfg = this.cfg();
    if (!cfg.enabled) {
      if (this.state.falling || this.state.active) {
        this.state = idleState();
        this.fallPeakY = null;
        this.emit(true);
      }
      return;
    }

    if (shouldIgnoreFall(bot) || isParkourLocked(bot)) {
      if (this.state.falling || this.fallPeakY != null) {
        this.fallPeakY = null;
        this.state = idleState();
        this.state.lastAction = "fall ignored (effect/mod)";
        this.emit(true);
      }
      return;
    }

    const height = bot.entity.position.y;
    if (Math.abs(height - this.lastY) > 0.02) this.movedAt = Date.now();
    this.lastY = height;

    // --- MLG malzeme geri alma (iniş sonrası / safe an) ---
    if (this.recoverJobs.length && !this.busy && !this.reclaimBusy) {
      void this.processRecoverQueue(bot);
    }

    const vy0 = bot.entity.velocity?.y ?? 0;
    const grounded = isEffectivelyGrounded(bot);

    // Yere değiyor / suda / merdivende — MLG YOK (sadece reclaim)
    if (grounded) {
      this.stopBadLandingSteer(bot);
      if (this.state.falling || this.state.active || this.fallPeakY != null) {
        this.state = idleState();
        this.state.lastAction =
          this.recoverJobs.length > 0 ? `landing done · reclaim pending (${this.recoverJobs.length})` : "landing done";
        this.fallPeakY = null;
        this.emit(true);
      }
      return;
    }

    const vy = vy0;
    const metaFall = Number((bot.entity as { fallDistance?: number }).fallDistance ?? 0);
    const feetY = bot.entity.position.y;
    // düşüş: net aşağı hız veya ciddi fallDistance (küçük zıplama ≠ MLG)
    const falling = vy < -0.28 || metaFall > 2.5 || (this.fallPeakY != null && feetY < this.fallPeakY - 1.2 && vy < -0.15);
    if (!falling) {
      this.stopBadLandingSteer(bot);
      if (this.state.falling) {
        this.state.falling = false;
        this.fallPeakY = null;
        this.emit(true);
      }
      return;
    }

    if (this.fallPeakY == null || feetY > this.fallPeakY) {
      this.fallPeakY = feetY;
    }

    const groundInfo = findLandingBelow(bot);
    if (groundInfo?.soft) {
      const remSoft = Math.max(0, feetY - groundInfo.standY);
      if (remSoft < 12) {
        // nobody is caught on top of it, only who sneaks comes down through it
        const hurt = fallDamageHp(this.fallPeakY - groundInfo.standY);
        if (groundInfo.name === "scaffolding" && hurt >= cfg.minDamageHp && remSoft < Math.abs(vy) * 4) this.sneak(bot, true);
        this.state = {
          active: false,
          falling: true,
          method: null,
          fallDistance: round1(Math.max(metaFall, (this.fallPeakY ?? feetY) - groundInfo.standY)),
          remainingBlocks: round1(remSoft),
          predictedDamage: 0,
          lethal: false,
          lastAction: `soft landing: ${groundInfo.name}`,
          inventoryOptions: availableMethods(bot, this.instance.config.inventory.bannedItems)
        };
        this.emit();
        return;
      }
    }

    const remaining = groundInfo != null ? Math.max(0, feetY - groundInfo.standY) : estimateRemainingBlind(bot);

    // --- zaten yere yapışık / soft landing: su dökme ---
    // remaining çok küçük + yavaş = ayak değiyor (onGround bayrağı gecikebilir)
    if (remaining <= 0.45) {
      this.state.lastAction = "on the ground (remaining≤0.45), no save needed";
      this.fallPeakY = null;
      this.emit();
      return;
    }
    if (remaining <= 1.15 && Math.abs(vy) < 0.5) {
      this.state.lastAction = "soft landing (slow+near) — no MLG";
      this.emit();
      return;
    }
    // kısa düşüş (2-3 blok zıplama / basamak): hasar yok denecek kadar
    if (metaFall < 3.2 && remaining < 2.8 && Math.abs(vy) < 0.95) {
      this.state.lastAction = "short fall — no MLG";
      this.emit();
      return;
    }

    const fromPeak =
      groundInfo != null && this.fallPeakY != null ? Math.max(0, this.fallPeakY - groundInfo.standY) : remaining;
    // en iyi düşüş distancesi: meta (gerçek) öncelikli; peak abartmasın
    const bestFall = Math.max(metaFall, Math.min(fromPeak, metaFall > 1 ? metaFall + Math.max(0, remaining - 0.5) : fromPeak));

    const { feather, protection } = armorFallEnchants(bot);
    const resistance = resistanceAmplifier(bot);
    let landingMul = 1;
    if (groundInfo?.soft) {
      if (groundInfo.name === "hay_block") landingMul = 0.2;
      else if (/^slime|^honey_block$/.test(groundInfo.name)) landingMul = 0;
      else if (/web$/.test(groundInfo.name) || groundInfo.name.includes("water")) landingMul = 0;
    }
    const predictedDamage = fallDamageHp(bestFall, feather, protection, resistance, landingMul);
    const health = bot.health ?? 20;
    const lethal = predictedDamage >= health - cfg.lethalHealthMargin;
    const dangerous = predictedDamage >= cfg.minDamageHp || lethal;

    const banned = this.instance.config.inventory.bannedItems;
    const options = availableMethods(bot, banned);
    this.state = {
      active: this.busy,
      falling: true,
      method: this.state.method,
      fallDistance: round1(bestFall),
      remainingBlocks: round1(remaining),
      predictedDamage: round1(predictedDamage),
      lethal,
      lastAction: this.state.lastAction,
      inventoryOptions: options
    };

    if (cfg.onlyWhenDangerous && !dangerous) {
      this.emit();
      return;
    }
    if (!dangerous && bestFall < 4) {
      this.emit();
      return;
    }
    // hasar 0 tahmin — dökme
    if (predictedDamage < 1 && !lethal) {
      this.state.lastAction = "dmg≈0, no save needed";
      this.emit();
      return;
    }

    if (this.busy) {
      this.emit();
      return;
    }
    // başarılı MLG sonrası kısa bastırma (çift döküm / yerdeyken tekrar)
    if (Date.now() - this.lastMlgAt < 450) return;

    const fall: Fall = { ground: groundInfo, damage: predictedDamage, health };
    const method = pickBestMethod(bot, options, banned, fall);
    if (method === "none") {
      if (lethal) void this.tryEquipTotem(bot);
      this.state.lastAction = lethal ? "no recovery — totem/lethal!" : "no recovery material";
      this.emit();
      if (lethal && Date.now() - this.lastWarnAt > 3000) {
        this.lastWarnAt = Date.now();
        this.log().warn("Lethal fall — no MLG material", `fall ≈ ${round1(predictedDamage)} damage, health ${round1(bot.health ?? 0)} · ${bestFall.toFixed(1)} blocks`);
      }
      return;
    }

    // Su, yaprağı ıslatır (hasar kesilmez). Yanında tam blok yoksa su yerine
    // yaprağın üstüne toz kar / ağ / saman. Ot bu yola girmez: altındaki toprak seçilir.
    let chosen: FallMethod = method;
    if (chosen === "water" && groundInfo && !groundInfo.waterPlaceable && !hasWaterPlaceableNearby(bot, remaining + 1) && !findLeafEscapeTarget(bot)) {
      const alt = pickBestMethod(bot, options.filter((m) => m !== "water"), banned, fall);
      if (alt !== "none") {
        chosen = alt;
        this.state.lastAction = `leaves — no side block → ${alt}`;
      }
    }

    // --- dinamik tetik penceresi ---
    const windows = mlgWindows(Math.abs(vy), cfg.mlgTriggerBlocks, getBotPingMs(bot));
    // Bakış ve ekipman hazırlığı preEquip kilidi altında tek sıra halinde yürür.

    // prep: hâlâ yüksekte — kova/blok ele
    if (remaining > windows.prepareFrom) {
      this.steerTowardSafeWater(bot, chosen);
      if (!this.busy) void this.preEquip(bot, chosen);
      this.state.method = chosen;
      this.state.lastAction = `prep: ${chosen} (${remaining.toFixed(1)}m · v=${Math.abs(vy).toFixed(2)})`;
      this.emit();
      return;
    }

    // place penceresi: çok yüksekte raycast vurmaz; çok alçakta geç kalınır
    if (remaining > windows.placeMax) {
      this.steerTowardSafeWater(bot, chosen);
      if (!this.busy) void this.preEquip(bot, chosen);
      this.state.method = chosen;
      this.state.lastAction = `wait: ${chosen} @${windows.placeMax.toFixed(1)}m (now ${remaining.toFixed(1)})`;
      this.emit();
      return;
    }
    const escape = chosen === "water" ? findLeafEscapeTarget(bot) : null;
    if (escape && bot.entity) {
      const away = Math.hypot(escape.x + 0.5 - bot.entity.position.x, escape.z + 0.5 - bot.entity.position.z);
      if (away > 0.7) {
        this.steerTowardSafeWater(bot, "water");
        if (!this.busy) void this.preEquip(bot, "water");
        this.state.method = "water";
        this.state.lastAction = `leaves → ground ${escape.x},${escape.y},${escape.z}`;
        this.emit();
        return;
      }
    }

    this.busy = true;
    this.state.active = true;
    this.state.method = chosen;
    this.state.lastAction = `MLG: ${chosen}`;
    this.emit(true);
    this.log().info(
      `Fall recovery: ${chosen}`,
      `remaining ${remaining.toFixed(1)} · dmg≈${predictedDamage} HP · fall≈${bestFall.toFixed(1)} · vY=${vy.toFixed(2)} · from ${windows.placeMax.toFixed(1)}${lethal ? " LETHAL" : ""}`
    );

    try {
      try {
        (bot as { pathfinder?: { setGoal: (g: null) => void } }).pathfinder?.setGoal(null);
      } catch {
        /* */
      }
      // tüm hareketi kes (parkur/merdiven jump+forward MLG bakışını bozmasın)
      try {
        for (const k of ["forward", "back", "left", "right", "sprint", "jump"] as const) {
          if (this.steering && (k === "forward" || k === "sprint")) continue;
          bot.setControlState(k, false);
        }
      } catch {
        /* */
      }

      // son kontrol: yere değdiyse dökme
      if (isEffectivelyGrounded(bot)) {
        this.state.lastAction = "MLG cancelled — touched ground";
        this.fallPeakY = null;
        this.log().info("MLG cancelled", "touched ground / safe");
        return;
      }
      const remNow = (() => {
        const g = findLandingBelow(bot);
        if (!g || !bot.entity) return remaining;
        return Math.max(0, bot.entity.position.y - g.standY);
      })();
      if (remNow <= 0.4) {
        this.state.lastAction = "MLG cancelled — remaining too low";
        this.log().info("MLG cancelled", `remaining ${remNow.toFixed(2)}`);
        return;
      }

      const prepDeadline = Date.now() + 140;
      while (this.preEquipBusy && Date.now() < prepDeadline) await sleep(5);
      await snapLookDown(bot);
      const ok = await this.putDown(bot, chosen);
      if (ok) {
        this.lastMlgAt = Date.now();
        this.state.lastAction = `applied: ${chosen}`;
        this.log().info(`MLG success: ${chosen}`, `remaining≈${remNow.toFixed(1)}`);
        this.scheduleReclaimAfterLand(chosen);
      } else {
        this.lastMlgAt = 0;
        this.state.lastAction = `failed: ${chosen} — yeniden denenecek`;
        this.log().warn("Fall recovery did not place", `${chosen} · remaining ${remNow.toFixed(1)}`);
      }
    } catch (e) {
      this.lastMlgAt = 0;
      this.state.lastAction = `error: ${e instanceof Error ? e.message : String(e)}`;
      this.log().warn("Fall recovery failed", e instanceof Error ? e.message : String(e));
    } finally {
      this.stopBadLandingSteer(bot);
      this.busy = false;
      this.state.active = false;
      this.emit(true);
    }
  }

  private async preEquip(bot: Bot, method: FallMethod) {
    if (this.preEquipBusy || this.busy) return;
    const item = findItemForMethod(bot, method, this.instance.config.inventory.bannedItems);
    if (!item) return;

    const now = Date.now();
    if (
      this.preEquippedMethod === method &&
      bot.heldItem?.name === item.name &&
      now - this.lastPreEquipAt < 250
    ) {
      return;
    }

    this.preEquipBusy = true;
    try {
      // Önce eşya; sonra tek bir bakış. Eski kod aynı 40 ms döngüsünde üst üste
      // equip/look promise'leri başlatıp place sırasını bozabiliyordu.
      if (bot.heldItem?.name !== item.name) await bot.equip(item, "hand");
      await snapLookDown(bot, this.steerYaw);
      this.preEquippedMethod = method;
      this.lastPreEquipAt = Date.now();
    } catch {
      this.preEquippedMethod = null;
    } finally {
      this.preEquipBusy = false;
    }
  }

  /** Yaprak sütunundan, menzil dışındaki daha alçak zemine yaw ile kay. Düz MLG'de çalışmaz. */
  private steerTowardSafeWater(bot: Bot, chosen: FallMethod) {
    if (chosen !== "water" || !bot.entity) {
      this.stopBadLandingSteer(bot);
      return;
    }
    const target = findLeafEscapeTarget(bot);
    if (!target) {
      this.stopBadLandingSteer(bot);
      return;
    }
    try {
      (bot.pathfinder as { setGoal?: (g: null) => void }).setGoal?.(null);
    } catch {
      /* */
    }
    const dx = target.x + 0.5 - bot.entity.position.x;
    const dz = target.z + 0.5 - bot.entity.position.z;
    if (Math.hypot(dx, dz) < 0.42) {
      this.stopBadLandingSteer(bot);
      return;
    }
    this.steerYaw = Math.atan2(-dx, -dz);
    this.steering = true;
    try {
      bot.setControlState("forward", true);
      bot.setControlState("sprint", Math.hypot(dx, dz) > 1.05);
    } catch {
      /* */
    }
  }

  private stopBadLandingSteer(bot: Bot) {
    if (!this.steering && this.steerYaw == null) return;
    this.steering = false;
    this.steerYaw = null;
    try {
      bot.setControlState("forward", false);
      bot.setControlState("sprint", false);
    } catch {
      /* */
    }
  }

private async tryEquipTotem(bot: Bot) {
    const banned = this.instance.config.inventory.bannedItems;
    if (banned.includes("totem_of_undying")) return;
    const totem = bot.inventory.items().find((i) => i.name === "totem_of_undying");
    if (!totem) return;
    try {
      await bot.equip(totem, "off-hand");
      this.state.lastAction = "totem sol el";
      this.log().info("Totem of Undying held offhand (lethal fall)");
      this.emit(true);
    } catch {
      try {
        await bot.equip(totem, "hand");
        this.state.lastAction = "totem main el";
      } catch {
        /* */
      }
    }
  }

  /** inişten sonra reclaim tetiklensin diye (su öncelikli) */
  private scheduleReclaimAfterLand(method: FallMethod) {
    // place* metodları zaten enqueueRecover çağırır; burada sadece hatırlatma log
    if (method === "water" || method === "powder_snow") {
      this.state.lastAction = `applied: ${method} · water will be reclaimed`;
    } else {
      this.state.lastAction = `applied: ${method} · materials will be reclaimed`;
    }
  }

  /**
   * Slime throws the bot up again and again, for up to a quarter of a minute. Who sneaks is not thrown up but hurt like
   * on stone. That is nothing out of three blocks, so on the first jump that is no higher the bot comes to stand.
   */
  private endsJumping(bot: Bot): boolean {
    const job = this.recoverJobs.find((j) => j.method === "slime");
    const { y } = bot.entity.position;
    const { y: vy } = bot.entity.velocity;
    if (!job) this.top = Infinity;
    else if (vy > 0) this.top = y;
    if (!job || vy > 0 || y < job.y + 0.99 || this.top > job.y + 3.7) return false;
    return feetInColumn(bot, job.x, job.z) && bot.blockAt(v3(job.x, job.y, job.z))?.name === job.blockName;
  }

  /** Holds the sneak key on the way down through scaffolding, and lets go of it. */
  private sneak(bot: Bot, on: boolean) {
    if (this.sneaking === on) return;
    this.sneaking = on;
    try {
      bot.setControlState("sneak", on);
    } catch {
      /* */
    }
  }

  /**
   * Puts down what breaks the fall: water, powder snow, a block, or a ladder on the wall beside the way down.
   * Out of a long fall the ground is in reach of the eye for two steps, from 60 blocks for one. So the bot goes by
   * its steps, not by the clock. And it clicks once: the next click would scoop up what the first one poured.
   * @returns true when it was put down
   */
  private async putDown(bot: Bot, method: FallMethod): Promise<boolean> {
    const item = findItemForMethod(bot, method, this.instance.config.inventory.bannedItems);
    if (!item) throw new Error(`${method} item missing`);
    const isBucket = isBucketed(method);
    const before = countItemName(bot, item.name);
    const emptyBefore = countItemName(bot, "bucket");
    const bagSaysPlaced = () => countItemName(bot, item.name) < before || (isBucket && countItemName(bot, "bucket") > emptyBefore);
    const bag = () => `${item.name} ${before}→${countItemName(bot, item.name)}${isBucket ? ` · empty ${emptyBefore}→${countItemName(bot, "bucket")}` : ""}`;

    const markSuccess = (at: Cell, why: string) => {
      const now = countItemName(bot, item.name);
      const used = Math.max(1, before - now);
      const away = method === "ladder" ? (clicked as Click | null)?.face : undefined;
      this.enqueueRecover(method, at, isBucket ? { wantFilledCount: now + used, filledName: item.name, usedBuckets: used } : { wantFilledCount: before, blockName: item.name, away });
      this.log().info(`MLG ${method} placed (${why})`, bag());
      return true;
    };

    const equip = async () => {
      const now = bot.inventory.items().find((i) => i.name === item.name);
      if (now && bot.heldItem?.name !== item.name) await bot.equip(now, "hand");
      return bot.heldItem?.name === item.name;
    };
    try {
      if (!(await equip())) return false;
    } catch {
      return false;
    }

    const down = () => isInLiquid(bot) || isEffectivelyGrounded(bot) || (method === "powder_snow" && hasPowderSnowNear(bot));
    let due: Click | null = null;
    let clicked: (Click & { at: number }) | null = null;
    let settle = (_placed: boolean) => {};
    let soft = false;
    const click = () => {
      if (!due || !bot.entity) return;
      clicked = { ...due, at: Date.now() };
      due = null;
      put(bot, method, clicked);
    };
    const step = () => {
      // before the server hears of this step: it still has the bot where the click was chosen
      click();
      if (soft || !bot.entity || down() || (clicked && Date.now() - clicked.at < answerMs(bot))) return;
      const way = bot.heldItem?.name === item.name ? findClick(bot, method, item.name) : null;
      if (!way) return void snapLookDown(bot, this.steerYaw);
      const there = bot.blockAt(v3(way.cell.x, way.cell.y, way.cell.z));
      if (isBucket && there && (there.name.includes("water") || there.name === "powder_snow")) {
        // Önceden var olan suyu kendimiz placemiş gibi reclaim kuyruğuna ekleme.
        soft = !clicked;
        return;
      }
      // Hedef her adımda güncellenir; karmaşık zeminde komşu yüksek bloğa değil,
      // tahmini ayak izinin altındaki tam yüzeye nişan alınır.
      const { x, y, z } = way.look;
      const { x: px, z: pz } = bot.entity.position;
      // straight down there is no direction to turn to
      if (Math.hypot(x - px, z - pz) < 0.01) void snapLookDown(bot, this.steerYaw);
      else void snapLookAt(bot, x, y, z);
      due = way;
      // as in the game a block is put down at the start of the next step, and that one ends on it already
      settle(false);
      settle = foresee(bot, way.cell, stateOf(bot, item.name.replace(/_bucket$/, ""), way.face));
      // snow that is put down around the feet does not catch the next step, but a moment later the fall is over in it
      if (method === "water" || (method === "powder_snow" && bot.entity.position.y < way.cell.y + 1)) queueMicrotask(click);
    };

    // only who sneaks comes down through scaffolding, and puts something on a crafting table instead of opening it
    if (method === "scaffolding" || (method !== "water" && method !== "ladder" && CLICKABLE.test(findLandingBelow(bot)?.name ?? ""))) this.sneak(bot, true);
    bot.on("physicsTick", step);
    let placed = false;
    try {
      step();
      for (const until = Date.now() + 4_000; Date.now() < until; await sleep(10)) {
        // the bag of a dead bot is empty too
        if (!bot.entity || bot.health <= 0 || this.instance.status !== "online") return false;
        const at = clicked as (Click & { at: number }) | null;
        if (bagSaysPlaced()) {
          placed = true;
          return markSuccess(at?.cell ?? bot.entity.position, "inventory");
        }
        if (soft) {
          this.state.lastAction = "MLG: landing surface already soft";
          return true;
        }
        // on the ground there is time to hear what became of the click; a click that is due goes out first
        if (!due && down() && (!at || Date.now() - at.at > Math.max(1_000, answerMs(bot)))) break;
        if (!at && bot.heldItem?.name !== item.name && !(await equip().catch(() => false))) return false;
      }
    } finally {
      bot.removeListener("physicsTick", step);
      settle(placed);
    }

    const cell = (clicked as (Click & { at: number }) | null)?.cell;
    if (cell && (isBucket ? hasWaterNear(bot, cell.x, cell.y, cell.z) || (method === "powder_snow" && hasPowderSnowNear(bot)) : bot.blockAt(v3(cell.x, cell.y, cell.z))?.name === item.name)) {
      return markSuccess(cell, "world");
    }

    this.log().warn(`MLG ${method} not placed`, bag());
    return false;
  }

  // ---- MLG malzeme geri alma ------------------------------------------------

  /**
   * Güvenli mi? Zor durumda (can kritik, on fire, near enemy combatü, düşüşte)
   * su bile gecikir; diğer malzemeler daha sıkı.
   */
  private isSafeToReclaim(bot: Bot, job: MlgRecoverJob): { ok: boolean; reason?: string } {
    if (!bot.entity) return { ok: false, reason: "no entity" };
    if (this.busy) return { ok: false, reason: "MLG aktif" };
    if (this.instance.status !== "online") return { ok: false, reason: "offline" };

    const hp = bot.health ?? 20;
    const isWater = job.method === "water" || job.method === "powder_snow";

    // düşerken geri alma (su hariç — suda iniş sonrası alınır)
    const vy = bot.entity.velocity?.y ?? 0;
    const metaFall = Number((bot.entity as { fallDistance?: number }).fallDistance ?? 0);
    if (!bot.entity.onGround && !isInLiquid(bot) && (vy < -0.4 || metaFall > 2)) {
      return { ok: false, reason: "still falling" };
    }

    // ateş / lav — önce kaç
    try {
      if ((bot as { onFire?: boolean }).onFire) return { ok: false, reason: "on fire" };
    } catch {
      /* */
    }
    if (isInLavaNear(bot)) return { ok: false, reason: "lav" };

    // can çok düşük — su yine de al (kova hayati); blok/tekne ertele
    if (hp <= 4 && !isWater) return { ok: false, reason: "can kritik" };

    // combat: yakın hostile ve can düşükse ertele (su: sadece mob ≤2.5m ve can≤6)
    const nearThreat = nearestHostileDist(bot);
    if (nearThreat != null) {
      if (isWater) {
        if (nearThreat < 2.2 && hp <= 6) return { ok: false, reason: "near enemy+low health" };
      } else if (nearThreat < 4.5) {
        return { ok: false, reason: "near enemy" };
      }
    }

    // Kaçış su kovası toplamasını iptal etmesin. Can düşükken kova bir sonraki
    // düşüşün tek şansı; log: "reclaim cancelled — fleeing" ardından kovasız ölüm.
    try {
      const mode = this.instance.combat?.getRuntime?.()?.mode;
      if (mode === "fleeing" && !isWater) return { ok: false, reason: "fleeing" };
      if ((mode === "attacking" || mode === "defending") && nearThreat != null && nearThreat < 3 && !isWater) {
        return { ok: false, reason: "combat" };
      }
    } catch {
      /* */
    }

    return { ok: true };
  }

  private async processRecoverQueue(bot: Bot) {
    if (this.reclaimBusy || !this.recoverJobs.length) return;
    const now = Date.now();
    // süresi dolanları at
    this.recoverJobs = this.recoverJobs.filter((j) => j.deadline > now);
    if (!this.recoverJobs.length) return;

    // su önce
    this.recoverJobs.sort((a, b) => b.priority - a.priority || a.placedAt - b.placedAt);
    const job = this.recoverJobs[0]!;
    if (!isBucketed(job.method) && now - this.movedAt < 250) {
      // the block waits until the bot stands still: slime throws it up again and again
      job.deadline = Math.min(now + 12_000, job.placedAt + 40_000);
      return;
    }
    if (now - job.lastTryAt < (job.method === "water" ? 220 : 450)) return;

    const safety = this.isSafeToReclaim(bot, job);
    if (!safety.ok) {
      // unsafe: vakit kaybetme — sayaç artır, kısa süre sonra vazgeç
      job.unsafeStreak = (job.unsafeStreak ?? 0) + 1;
      job.lastTryAt = now;
      const isWater = job.method === "water" || job.method === "powder_snow";
      // Su kaçışta ve iniş otururken silinmez. Ateş/lav kovayı yakar, o yüzden düşer.
      const hardUnsafe =
        safety.reason === "on fire" ||
        safety.reason === "lav" ||
        (safety.reason === "near enemy+low health" && !isWater) ||
        (safety.reason === "still falling" && !isWater) ||
        (safety.reason === "fleeing" && !isWater);
      if (hardUnsafe && job.unsafeStreak >= (isWater ? 8 : 1)) {
        this.recoverJobs = this.recoverJobs.filter((j) => j.id !== job.id);
        this.state.lastAction = `reclaim cancel (unsafe: ${safety.reason})`;
        this.log().info("MLG reclaim ertelendi/cancelled", `${job.method} · ${safety.reason}`);
        this.emit(true);
        return;
      }
      if (!isWater && job.unsafeStreak >= 2) {
        this.recoverJobs = this.recoverJobs.filter((j) => j.id !== job.id);
        this.state.lastAction = `reclaim cancelled: ${job.method} (${safety.reason})`;
        return;
      }
      // su: biraz bekle (iniş oturması) ama sonsuza kadar uğraşma
      if (isWater && job.unsafeStreak >= 12) {
        this.recoverJobs = this.recoverJobs.filter((j) => j.id !== job.id);
        this.state.lastAction = `reclaim aborted (persistently unsafe)`;
        return;
      }
      return;
    }
    job.unsafeStreak = 0;

    this.reclaimBusy = true;
    job.lastTryAt = now;
    job.tries += 1;
    try {
      let ok: boolean | "lost" = false;
      if (job.method === "water" || job.method === "powder_snow") {
        ok = await this.reclaimWater(bot, job);
      } else {
        ok = await this.reclaimBlock(bot, job);
      }

      if (ok === "lost") {
        this.recoverJobs = this.recoverJobs.filter((j) => j.id !== job.id);
        this.state.lastAction = `not taken back: ${job.method}`;
        this.log().info(`MLG material not taken back: ${job.blockName}`, `@${job.x},${job.y},${job.z}`);
        this.emit(true);
      } else if (ok) {
        this.recoverJobs = this.recoverJobs.filter((j) => j.id !== job.id);
        this.state.lastAction = `geri withdrawn: ${job.method}`;
        this.log().info(`MLG malzeme geri withdrawn: ${job.method}`, `@${job.x},${job.y},${job.z}`);
        this.emit(true);
      } else if (job.tries >= (job.method === "water" ? 16 : 10) || now > job.deadline) {
        this.recoverJobs = this.recoverJobs.filter((j) => j.id !== job.id);
        this.state.lastAction = `reclaim aborted: ${job.method}`;
        this.log().warn(`MLG reclaim failed: ${job.method}`, `${job.tries} deneme`);
        this.emit(true);
      } else {
        this.state.lastAction = `reclaim deniyor: ${job.method} (#${job.tries})`;
      }
    } catch (e) {
      this.log().debug("MLG reclaim failed", e instanceof Error ? e.message : String(e));
    } finally {
      this.reclaimBusy = false;
    }
  }

  /**
   * Su / powder snow kovaya geri al.
   * Başarı = inventory dolu kova sayısı targete ulaştı (çoklu kova safe).
   * Dünya taraması: ayak + job + geniş — ot/yaprak üstüne akmış suyu bulur.
   */
  private async reclaimWater(bot: Bot, job: MlgRecoverJob): Promise<boolean> {
    const filledName =
      job.filledName ?? (job.method === "powder_snow" ? "powder_snow_bucket" : "water_bucket");
    const filledNow = countItemName(bot, filledName);
    const want = job.wantFilledCount ?? filledNow + (job.usedBuckets ?? 1);

    // target dolu kova sayısına ulaşıldı
    if (filledNow >= want) {
      this.log().info("MLG su reclaim OK (inventory)", `${filledName}=${filledNow} ≥ ${want}`);
      return true;
    }

    const emptyItem =
      bot.inventory.items().find((i) => i.name === "bucket") ??
      (bot.heldItem?.name === "bucket" ? bot.heldItem : null);

    if (!emptyItem) {
      // boş kova yok ama targete ulaşmadık — belki başka yoldan doldu
      return filledNow >= want || job.tries > 5;
    }

    const p = bot.entity.position;
    const feetX = Math.floor(p.x);
    const feetY = Math.floor(p.y);
    const feetZ = Math.floor(p.z);

    const raw = [
      findNearestWaterSource(bot, feetX, feetY, feetZ, 6),
      findNearestWaterSource(bot, job.x, job.y, job.z, 6),
      findNearestWaterSource(bot, feetX, feetY, feetZ, 10)
    ].filter(Boolean) as Array<{ x: number; y: number; z: number; name: string; dist: number }>;

    const seen = new Set<string>();
    const ordered: typeof raw = [];
    for (const c of raw.sort((a, b) => a.dist - b.dist)) {
      const k = `${c.x},${c.y},${c.z}`;
      if (seen.has(k)) continue;
      seen.add(k);
      ordered.push(c);
    }

    // the bag says that it was poured out there; the bot may not have heard of the block
    if (!ordered.length && job.tries <= 3) ordered.push({ x: job.x, y: job.y, z: job.z, name: "water", dist: 0 });
    if (!ordered.length) {
      // Kaynak gerçekten yoksa dolu kova sayısı artmadan başarılı sayma.
      return filledNow >= want;
    }

    const before = filledNow;
    for (const c of ordered.slice(0, 4)) {
      if (c.dist > 5.0) continue;
      await this.scoopWaterBlock(
        bot,
        { position: { x: c.x, y: c.y, z: c.z }, name: c.name },
        emptyItem as Item,
        job.method
      );
      const after = countItemName(bot, filledName);
      if (after > before || after >= want) {
        job.x = c.x;
        job.y = c.y;
        job.z = c.z;
        this.log().info("MLG su reclaim OK", `${filledName} ${before}→${after} (target ${want})`);
        return after >= want || after > before;
      }
      const s = this.isSafeToReclaim(bot, job);
      if (!s.ok && s.reason !== "still falling") return false;
    }
    return countItemName(bot, filledName) >= want;
  }

  private async scoopWaterBlock(
    bot: Bot,
    block: { position: { x: number; y: number; z: number }; name: string },
    empty: Item | null,
    method: FallMethod
  ): Promise<boolean> {
    const bucket =
      empty ??
      bot.inventory.items().find((i) => i.name === "bucket") ??
      null;
    if (!bucket) return false;

    const filledName = method === "powder_snow" ? "powder_snow_bucket" : "water_bucket";
    const before = countItemName(bot, filledName);
    const emptyBefore = countItemName(bot, "bucket");

    try {
      if (bot.heldItem?.name !== "bucket") await bot.equip(bucket, "hand");
    } catch {
      return false;
    }

    try {
      (bot.pathfinder as { setGoal?: (g: null) => void }).setGoal?.(null);
    } catch {
      /* */
    }

    const bx = block.position.x;
    const by = block.position.y;
    const bz = block.position.z;

    const full = () => countItemName(bot, filledName) > before || countItemName(bot, "bucket") < emptyBefore || bot.heldItem?.name === filledName;

    // Farm su toplama ile aynı: kaynağın içine gir, lookAt(y+0.4), activateItem.
    // activateBlock kovada işe yaramaz (Prismarine #3428 / #3731).
    for (let i = 0; i < 2 && !full(); i++) {
      await stepInto(bot, bx, bz);
      try {
        await bot.lookAt(v3(bx + 0.5, by + 0.4, bz + 0.5), true);
      } catch {
        lookStraightDown(bot);
      }
      // servers before 1.21 go by the look they were told of last
      await nextStep(bot);
      bot.activateItem(false);
      bot.usingHeldItem = false;
      const settle = method === "powder_snow" ? await melt(bot, block.position) : () => {};
      // a second click before the answer would pour it out again
      for (const until = Date.now() + answerMs(bot); Date.now() < until && !full(); ) await sleep(10);
      settle(full());
    }
    return full();
  }

  /** Takes back the block that broke the fall. The bot stands still by now. */
  private async reclaimBlock(bot: Bot, job: MlgRecoverJob): Promise<boolean | "lost"> {
    const name = job.blockName ?? "";
    const back = () => countItemName(bot, name) >= (job.wantFilledCount ?? 0);
    const block = bot.blockAt(v3(job.x, job.y, job.z));
    if (block?.name === name) {
      // webs and vines are given back by shears only; a sword at least gets the bot out of a web
      const cut = /web$|^vine$/.test(name);
      const banned = this.instance.config.inventory.bannedItems;
      const inBag = (item: RegExp) => bot.inventory.items().find((i) => item.test(i.name) && !banned.includes(i.name));
      const tool = cut ? inBag(/^shears$/) ?? (name === "vine" ? undefined : inBag(/_sword$/)) : undefined;
      try {
        if (tool && bot.heldItem?.name !== tool.name) await bot.equip(tool, "hand");
        // a web by hand takes half a minute, the way out of it does not
        if (bot.digTime(block) > 5_000) return "lost";
        if (job.away) await stepAside(bot, job, job.away);
        if (!bot.canDigBlock(block)) return false;
        // slime is gone with the click, but from the bot's own world a moment later: no step in between
        await nextStep(bot);
        await bot.dig(block, true);
      } catch {
        return false;
      }
      if (cut && (tool?.name !== "shears" || (name === "web" && !isSince(bot, "1.9")))) return "lost";
    }
    // it falls down where the block was
    for (const until = Date.now() + 1_200; Date.now() < until && !back(); ) await sleep(50);
    if (back()) return true;
    const near = Object.values(bot.entities).find((e) => {
      const { x, y, z } = e.position;
      return e.name?.toLowerCase() === "item" && Math.hypot(x - job.x - 0.5, z - job.z - 0.5) < 2.5 && Math.abs(y - bot.entity.position.y) < 2;
    });
    if (!near) return job.tries > 2 ? "lost" : false;
    const [x, z] = [Math.floor(near.position.x), Math.floor(near.position.z)];
    const ground = scanColumn(bot, x, z, Math.floor(bot.entity.position.y + 0.5));
    if (ground && bot.entity.position.y - ground.standY < 2) await stepInto(bot, x, z);
    await sleep(300);
    return back();
  }
}

function idleState(): FallGuardState {
  return {
    active: false,
    falling: false,
    method: null,
    fallDistance: 0,
    remainingBlocks: 0,
    predictedDamage: 0,
    lethal: false,
    lastAction: "",
    inventoryOptions: []
  };
}

/**
 * Fall damage = max(0, floor(fallDistance) − 3) HP.
 * Feather Falling / Protection / Resistance.
 * @see https://minecraft.wiki/w/Damage#Fall_damage
 */
export function fallDamageHp(
  fallDistance: number,
  featherFallingLevel = 0,
  protectionLevel = 0,
  resistanceAmplifier = -1,
  landingMul = 1
): number {
  if (fallDistance <= 3 || landingMul <= 0) return 0;
  let dmg = Math.max(0, Math.floor(fallDistance) - 3);
  dmg = dmg * Math.min(1, Math.max(0, landingMul));
  const ffReduce = Math.min(0.48, Math.max(0, featherFallingLevel) * 0.12);
  const protReduce = Math.min(0.8, Math.max(0, protectionLevel) * 0.04);
  const armorReduce = Math.min(0.8, ffReduce + protReduce);
  dmg = dmg * (1 - armorReduce);
  if (resistanceAmplifier >= 0) {
    const resReduce = Math.min(1, (resistanceAmplifier + 1) * 0.2);
    dmg = dmg * (1 - resReduce);
  }
  return Math.max(0, Math.floor(dmg));
}

/**
 * MLG pencereleri (blocks):
 * - prepareFrom: bu yükseklikten ele al
 * - placeMax/Min: su/tekne place bandı (reach içi)
 *
 * Hız arttıkça placeMax biraz yükselir (paket gecikmesi for lead).
 */
function getBotPingMs(bot: Bot): number {
  try {
    const anyBot = bot as unknown as {
      player?: { ping?: number };
      players?: Record<string, { ping?: number }>;
      username?: string;
    };
    const ping = Number(anyBot.player?.ping ?? anyBot.players?.[bot.username]?.ping ?? 0);
    return Number.isFinite(ping) ? Math.max(0, Math.min(1_000, ping)) : 0;
  } catch {
    return 0;
  }
}

function mlgWindows(speed: number, cfgBase: number, pingMs = 0): { prepareFrom: number; placeMax: number } {
  // Hız ve ping yalnızca hazırlığı öne çeker; gerçek tıklama blok menzili forde kalır.
  const motionLead = Math.min(1.9, speed * 0.62);
  const pingLead = Math.min(0.9, (pingMs / 50) * speed * 0.12);
  // the bot waits by itself for the step in which the ground is in reach; it has to be at it some steps before
  const placeMax = Math.max(Math.min(BLOCK_REACH - 0.08, Math.max(cfgBase - 1.25, 2.35) + motionLead + pingLead), speed * 5);
  return { prepareFrom: Math.max(placeMax + 4.5, 11.5 + pingLead, speed * 14), placeMax };
}

function resistanceAmplifier(bot: Bot): number {
  try {
    const effects = bot.entity.effects as unknown;
    const check = (name: string, amp?: number) => {
      if (/resistance/i.test(name) && !/fire.?resistance/i.test(name)) return amp ?? 0;
      return null;
    };
    if (Array.isArray(effects)) {
      for (const e of effects) {
        const name = String((e as { name?: string })?.name ?? "");
        const amp = Number((e as { amplifier?: number })?.amplifier ?? 0);
        const r = check(name, amp);
        if (r != null) return r;
      }
    } else if (effects && typeof effects === "object") {
      for (const [k, v] of Object.entries(effects as Record<string, unknown>)) {
        const name = String((v as { name?: string })?.name ?? k);
        const amp = Number((v as { amplifier?: number })?.amplifier ?? 0);
        const r = check(name, amp);
        if (r != null) return r;
      }
    }
  } catch {
    /* */
  }
  return -1;
}

function shouldIgnoreFall(bot: Bot): boolean {
  try {
    const ent = bot.entity as unknown as { elytraFlying?: boolean };
    if (ent.elytraFlying) return true;
    const gm = (bot as unknown as { game?: { gameMode?: string } }).game?.gameMode;
    if (gm === "creative" || gm === "spectator") return true;

    const effects = bot.entity.effects as unknown;
    if (Array.isArray(effects)) {
      for (const e of effects) {
        const name = String((e as { name?: string })?.name ?? "");
        if (/slow.?falling/i.test(name)) return true;
      }
    } else if (effects && typeof effects === "object") {
      for (const [k, v] of Object.entries(effects as Record<string, unknown>)) {
        if (/slow.?falling/i.test(k)) return true;
        const name = String((v as { name?: string })?.name ?? "");
        if (/slow.?falling/i.test(name)) return true;
      }
    }
  } catch {
    /* */
  }
  return false;
}

function isInLiquid(bot: Bot): boolean {
  try {
    if ((bot.entity as { isInWater?: boolean }).isInWater) return true;
    const p = bot.entity.position;
    for (const dy of [0, 1, -1]) {
      const b = bot.blockAt(v3(Math.floor(p.x), Math.floor(p.y) + dy, Math.floor(p.z)));
      if (b && (b.name === "water" || b.name.includes("water") || b.name === "lava" || b.name === "bubble_column")) {
        return true;
      }
    }
  } catch {
    /* */
  }
  return false;
}

/**
 * onGround bayrağı gecikebilir / kenarda false kalabilir.
 * Ayak altı blok + remaining distance + hız ile "yere değiyor" say.
 */
function isEffectivelyGrounded(bot: Bot): boolean {
  if (!bot.entity) return false;
  try {
    if (bot.entity.onGround) return true;
  } catch {
    /* */
  }
  if (isInLiquid(bot)) return true;

  const pos = bot.entity.position;
  const vy = bot.entity.velocity?.y ?? 0;

  // merdiven / scaffolding / vine: sakin tırmanma = grounded.
  // Hızlı aşağı (parkur/merdivenden düşüş) → grounded SAYMA — MLG devreye girebilsin.
  try {
    const at = bot.blockAt(v3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));
    const above = bot.blockAt(v3(Math.floor(pos.x), Math.floor(pos.y) + 1, Math.floor(pos.z)));
    const names = [at, above].map((b) => b?.name?.replace(/^minecraft:/, "") ?? "");
    const onClimbable = names.some(
      (n) => n === "ladder" || n === "scaffolding" || n.includes("vine") || n === "cobweb" || n === "web" || n === "powder_snow"
    );
    if (onClimbable) {
      // cobweb / powder snow her zaman yumuşak
      if (names.some((n) => n === "cobweb" || n === "web" || n === "powder_snow")) return true;
      // merdivende kontrollü: yavaş veya yukarı — grounded
      if (vy > -0.38) return true;
      // merdivenden kopup hızla düşüyor → MLG serbest
      return false;
    }
  } catch {
    /* */
  }

  const land = findLandingBelow(bot);
  if (!land) return false;
  const rem = pos.y - land.standY;

  // neredeyse durmuş + yere çok yakın (out of a long fall this can be the only step with the ground in reach)
  if (rem <= 0.35 && vy > -0.6) return true;
  if (rem <= 0.85 && vy > -0.45) return true;
  // yavaşça iniyor ve 1 bloktan az
  if (rem <= 1.05 && vy > -0.35 && Math.abs(vy) < 0.55) return true;

  // ayak hizasının hemen altı dolu ve collision
  try {
    const belowY = Math.floor(pos.y - 0.12);
    const below = bot.blockAt(v3(Math.floor(pos.x), belowY, Math.floor(pos.z)));
    if (below && !isPassable(below)) {
      const top = belowY + (below.boundingBox === "block" || !below.boundingBox ? 1 : 0.5);
      if (pos.y - top <= 0.28 && vy > -0.6) return true;
    }
  } catch {
    /* */
  }

  return false;
}

function isInLavaNear(bot: Bot): boolean {
  try {
    const p = bot.entity.position;
    for (const dy of [0, 1, -1]) {
      for (const dx of [0, 1, -1]) {
        for (const dz of [0, 1, -1]) {
          const b = bot.blockAt(v3(Math.floor(p.x) + dx, Math.floor(p.y) + dy, Math.floor(p.z) + dz));
          if (b && (b.name === "lava" || b.name.includes("lava"))) return true;
        }
      }
    }
  } catch {
    /* */
  }
  return false;
}

function nearestHostileDist(bot: Bot): number | null {
  if (!bot.entity) return null;
  let best: number | null = null;
  try {
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || e === bot.entity) continue;
      if (!isHostileMob(String(e.name ?? e.displayName ?? ""))) continue;
      const d = bot.entity.position.distanceTo(e.position);
      if (best == null || d < best) best = d;
    }
  } catch {
    /* */
  }
  return best;
}

function feetInColumn(bot: Bot, bx: number, bz: number): boolean {
  if (!bot.entity) return false;
  return Math.floor(bot.entity.position.x) === bx && Math.floor(bot.entity.position.z) === bz;
}

/** use_item aşağı ışını ayakların altındaki bloğa vurur. Kaynağın üstünde durmak şart. */
function lookStraightDown(bot: Bot) {
  if (!bot.entity) return;
  bot.entity.pitch = -Math.PI / 2;
}

/** Alçak inişte bot kaynağın kenarındadır. Kaynağın içine bir adım girer, öteye kaçmaz. Steps to a dropped item as well. */
async function stepInto(bot: Bot, bx: number, bz: number) {
  if (!bot.entity || feetInColumn(bot, bx, bz)) return;
  try {
    bot.setControlState("sprint", false);
    bot.setControlState("jump", false);
    bot.setControlState("forward", true);
  } catch {
    return;
  }
  const until = Date.now() + 500;
  while (Date.now() < until && bot.entity && !feetInColumn(bot, bx, bz)) {
    const dx = bx + 0.5 - bot.entity.position.x;
    const dz = bz + 0.5 - bot.entity.position.z;
    bot.entity.yaw = Math.atan2(-dx, -dz);
    bot.entity.pitch = 0;
    await sleep(40);
  }
  try {
    bot.setControlState("forward", false);
  } catch {
    /* */
  }
}

/** With the head in the cell of a ladder most looks go past it, and it cannot be hit. A step away from the wall they do not. */
async function stepAside(bot: Bot, cell: Cell, away: Cell) {
  const { y } = bot.entity.position;
  if (Math.floor(y + EYE) !== cell.y || !feetInColumn(bot, cell.x, cell.z)) return;
  const [x, z] = [cell.x + away.x, cell.z + away.z];
  const head = bot.blockAt(v3(x, cell.y, z));
  const ground = scanColumn(bot, x, z, Math.floor(y + 0.5));
  if (head && isPassable(head) && ground && Math.abs(ground.standY - y) < 0.6) await stepInto(bot, x, z);
}

/** Kova yalnızca level 0 kaynağı alır; akan su (level 1–7) dolmaz. */
function isWaterSourceBlock(block: { metadata?: number; getProperties?: () => { level?: string | number } }): boolean {
  try {
    const props = block.getProperties?.();
    if (props && props.level != null && props.level !== "") {
      return Number(props.level) === 0;
    }
  } catch {
    /* */
  }
  if (typeof block.metadata === "number") return block.metadata === 0;
  return true;
}

/** Kaynak su / powder snow — en yakın (ayak / job civarı). Ot üstüne akmış suyu da bulur. */
function findNearestWaterSource(
  bot: Bot,
  cx: number,
  cy: number,
  cz: number,
  radius: number
): { x: number; y: number; z: number; name: string; dist: number } | null {
  if (!bot.entity) return null;
  const ex = bot.entity.position.x;
  const ey = bot.entity.position.y + ((bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62);
  const ez = bot.entity.position.z;

  let best: { x: number; y: number; z: number; name: string; dist: number } | null = null;
  for (let dy = -3; dy <= 4; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        const bx = cx + dx;
        const by = cy + dy;
        const bz = cz + dz;
        const b = bot.blockAt(v3(bx, by, bz));
        if (!b) continue;
        const n = b.name.replace(/^minecraft:/, "");
        const isWater = n === "water" || n.includes("water") || n === "bubble_column";
        const isSnow = n === "powder_snow";
        if (!isWater && !isSnow) continue;
        if (isWater && !isWaterSourceBlock(b)) continue;

        // göz distancesi (reach)
        const dist = Math.hypot(bx + 0.5 - ex, by + 0.4 - ey, bz + 0.5 - ez);
        // kaynak tercihi: üstünde hava olan su biraz daha iyi
        const above = bot.blockAt(v3(bx, by + 1, bz));
        const openAbove = !above || isAirName(above.name) || isFallThroughName(above.name);
        const score = dist + (openAbove ? 0 : 0.35) + (isSnow ? 0.05 : 0);
        if (!best || score < best.dist) {
          best = { x: bx, y: by, z: bz, name: b.name, dist: score };
        }
      }
    }
  }
  return best;
}

/** @deprecated alias */
function findWaterBlockNear(
  bot: Bot,
  cx: number,
  cy: number,
  cz: number,
  radius: number
): { position: { x: number; y: number; z: number }; name: string } | null {
  const n = findNearestWaterSource(bot, cx, cy, cz, radius);
  if (!n) return null;
  return { position: { x: n.x, y: n.y, z: n.z }, name: n.name };
}

function hasWaterNear(bot: Bot, x: number, y: number, z: number): boolean {
  for (const dy of [0, 1, -1, 2]) {
    for (const dx of [0, 1, -1]) {
      for (const dz of [0, 1, -1]) {
        const b = bot.blockAt(v3(x + dx, y + dy, z + dz));
        if (b && (b.name === "water" || b.name.includes("water") || b.name === "bubble_column")) return true;
      }
    }
  }
  return false;
}

function hasPowderSnowNear(bot: Bot): boolean {
  try {
    const p = bot.entity.position;
    const b = bot.blockAt(v3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
    return Boolean(b && b.name === "powder_snow");
  } catch {
    return false;
  }
}

function hasSoftNearFeet(bot: Bot): boolean {
  try {
    const p = bot.entity.position;
    for (const dy of [0, -1, 1]) {
      const b = bot.blockAt(v3(Math.floor(p.x), Math.floor(p.y) + dy, Math.floor(p.z)));
      if (!b) continue;
      const n = b.name.replace(/^minecraft:/, "");
      if (SOFT_LANDING.has(n) || n.includes("water")) return true;
    }
  } catch {
    /* */
  }
  return false;
}

function isAirName(name: string): boolean {
  const n = name.replace(/^minecraft:/, "");
  return n === "air" || n === "cave_air" || n === "void_air" || n === "light";
}

/** Yer bulunamazsa vy ile kaba remaining distance (kör) */
function estimateRemainingBlind(bot: Bot): number {
  const vy = Math.abs(bot.entity.velocity?.y ?? 1);
  // bilinmeyen zemin — agresif varsay: birkaç blok
  return Math.min(32, Math.max(4, vy * 8));
}

function armorFallEnchants(bot: Bot): { feather: number; protection: number } {
  let feather = 0;
  let protection = 0;
  try {
    const slots = [5, 6, 7, 8]
      .map((i) => bot.inventory.slots[i])
      .filter(Boolean) as Item[];
    for (const it of slots) {
      const list = getEnchants(it);
      for (const e of list) {
        const n = e.name.toLowerCase();
        if (n.includes("feather_falling") || n.includes("featherfalling") || n === "feather_falling") {
          feather = Math.max(feather, e.lvl);
        }
        if (
          (n === "protection" || n.endsWith(".protection") || n.includes("protection")) &&
          !n.includes("fire") &&
          !n.includes("blast") &&
          !n.includes("projectile")
        ) {
          protection += e.lvl;
        }
      }
    }
  } catch {
    /* */
  }
  return { feather, protection };
}

function getEnchants(it: Item): Array<{ name: string; lvl: number }> {
  const any = it as unknown as {
    enchants?: Array<{ name: string; lvl: number }>;
    nbt?: {
      value?: {
        Enchantments?: { value?: { value?: Array<{ name?: { value?: string }; id?: { value?: string }; lvl?: { value?: number } }> } };
      };
    };
  };
  if (Array.isArray(any.enchants) && any.enchants.length) {
    return any.enchants.map((e) => ({ name: String(e.name), lvl: Number(e.lvl) || 1 }));
  }
  try {
    const ench = any.nbt?.value?.Enchantments?.value?.value;
    if (Array.isArray(ench)) {
      return ench.map((e) => ({
        name: String(e.name?.value ?? e.id?.value ?? ""),
        lvl: Number(e.lvl?.value ?? 1)
      }));
    }
  } catch {
    /* */
  }
  return [];
}

interface LandingInfo {
  standY: number;
  soft: boolean;
  name: string;
  /** su MLG for uygun tam katı mı */
  waterPlaceable: boolean;
  /** katı bloğun y'si */
  solidY: number;
}

/** Aşağıdaki iniş yüzeyi: yumuşak (su/hay…) veya katı */
function findLandingBelow(bot: Bot): LandingInfo | null {
  if (!bot.entity) return null;
  const pos = bot.entity.position;
  const predicted = predictImpactXZ(bot, 8);

  const samples: Array<[number, number, number]> = [
    [predicted.x, predicted.z, 0],
    [predicted.x + 0.28, predicted.z, 0.1],
    [predicted.x - 0.28, predicted.z, 0.1],
    [predicted.x, predicted.z + 0.28, 0.1],
    [predicted.x, predicted.z - 0.28, 0.1],
    [pos.x, pos.z, 0.35]
  ];

  const seen = new Set<string>();
  let best: { info: LandingInfo; score: number } | null = null;
  for (const [sx, sz, sourcePenalty] of samples) {
    const x = Math.floor(sx);
    const z = Math.floor(sz);
    const key = x + "," + z;
    if (seen.has(key)) continue;
    seen.add(key);

    const info = scanColumn(bot, x, z, Math.floor(pos.y));
    if (!info) continue;
    const remaining = pos.y - info.standY;
    if (remaining < -0.2) continue;

    const impactDistance = Math.hypot(x + 0.5 - predicted.x, z + 0.5 - predicted.z);
    // Önce tahmini ayak izi; komşu yüksek çıkıntı yalnızca gerçekten rota üzerindeyse seçilir.
    const score = impactDistance * 3.2 + sourcePenalty + Math.max(0, remaining) * 0.006;
    if (!best || score < best.score) best = { info, score };
  }

  return best?.info ?? null;
}

function scanColumn(bot: Bot, x: number, z: number, startY: number): LandingInfo | null {
  const minY = Math.max(-64, startY - 96);
  for (let y = startY; y >= minY; y--) {
    const b = bot.blockAt(v3(x, y, z));
    if (!b) continue;
    const n = b.name.replace(/^minecraft:/, "");
    if (isPassable(b)) continue;

    if (SOFT_LANDING.has(n) || n.includes("water") || n.endsWith("_carpet")) {
      // carpet hasar kesmez ama soft listede — waterPlaceable false
      const softWater = n.includes("water") || n === "bubble_column" || n === "powder_snow" || n === "cobweb" || n === "hay_block" || n === "slime_block";
      return {
        standY: y + (n.includes("water") || n === "bubble_column" ? 0 : 1),
        soft: softWater || SOFT_LANDING.has(n),
        name: n,
        waterPlaceable: false,
        solidY: y
      };
    }

    // yaprak vb. yine yere basılır (hasar alınır) ama su koyulmaz
    const placeable = isWaterPlaceableBlock(b);
    return {
      standY: y + 1,
      soft: false,
      name: n,
      waterPlaceable: placeable,
      solidY: y
    };
  }
  return null;
}

/** Reach forde su koyulabilir tam katı var mı? */
function hasWaterPlaceableNearby(bot: Bot, maxDown: number): boolean {
  return findBestWaterPlaceTarget(bot, maxDown) != null;
}

/**
 * Yaprak altındayken menzil şartı yok: 4 blok yan, 14 blok aşağı tam zemin.
 * Su ancak yaklaşınca konur; kayma yüksekten başlar.
 */
function findLeafEscapeTarget(bot: Bot): { x: number; y: number; z: number } | null {
  if (!bot.entity) return null;
  const pos = bot.entity.position;
  const fx = Math.floor(pos.x);
  const fz = Math.floor(pos.z);
  const feet = scanColumn(bot, fx, fz, Math.floor(pos.y));
  if (!feet || feet.waterPlaceable || !isWaterloggableLanding(feet.name)) return null;

  let best: { x: number; y: number; z: number; score: number } | null = null;
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      if (dx === 0 && dz === 0) continue;
      const horiz = Math.hypot(dx, dz);
      if (horiz > 4.2) continue;
      const info = scanColumn(bot, fx + dx, fz + dz, feet.solidY);
      if (!info?.waterPlaceable) continue;
      const score = horiz + Math.max(0, feet.standY - info.standY) * 0.12;
      if (!best || score < best.score) best = { x: fx + dx, y: info.solidY, z: fz + dz, score };
    }
  }
  return best ? { x: best.x, y: best.y, z: best.z } : null;
}

/**
 * Su koyulacak en iyi tam katı blok (x,y,z = solid block coords).
 * Yaprak/çit/slab atlanır; ayak altı tercih, yoksa 3x3 komşu.
 */
function predictImpactXZ(bot: Bot, maxTicks = 10): { x: number; z: number; ticks: number } {
  const pos = bot.entity.position;
  let x = pos.x;
  let z = pos.z;
  let vx = bot.entity.velocity?.x ?? 0;
  let vz = bot.entity.velocity?.z ?? 0;
  let vy = bot.entity.velocity?.y ?? -0.3;
  let fallen = 0;
  const landing = (() => {
    try {
      const current = scanColumn(bot, Math.floor(pos.x), Math.floor(pos.z), Math.floor(pos.y));
      return current ? Math.max(0, pos.y - current.standY) : 6;
    } catch {
      return 6;
    }
  })();

  let ticks = 0;
  while (ticks < Math.max(1, maxTicks) && fallen < landing) {
    x += vx;
    z += vz;
    fallen += Math.max(0, -vy);
    vx *= 0.91;
    vz *= 0.91;
    vy = (vy - 0.08) * 0.98;
    ticks++;
  }
  return { x, z, ticks };
}

function isReplaceableAboveForMlg(block: NonNullable<Seen>): boolean {
  if (isFullCube(block)) return false;
  return isPassable(block) || block.name.includes("water") || /^(powder_snow|snow(_layer)?)$/.test(block.name);
}

function canSeeMlgBlock(bot: Bot, block: unknown): boolean {
  try {
    const fn = (bot as unknown as { canSeeBlock?: (b: unknown) => boolean }).canSeeBlock;
    return typeof fn === "function" ? fn.call(bot, block) : true;
  } catch {
    return true;
  }
}

/** The point on top of a block that is nearest to the eye, a little inside of its edge. */
function nearestOnTop(bot: Bot, block: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const { x, z } = bot.entity.position;
  const within = (v: number, low: number) => Math.min(low + 0.9, Math.max(low + 0.1, v));
  return { x: within(x, block.x), y: block.y + 1, z: within(z, block.z) };
}

function findBestWaterPlaceTarget(
  bot: Bot,
  maxDown: number,
  /** leaves take in water, but carry powder snow */
  leavesToo = false
): { x: number; y: number; z: number } | null {
  if (!bot.entity) return null;
  const pos = bot.entity.position;
  const eyeY = pos.y + ((bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62);
  const predicted = predictImpactXZ(bot, 10);
  const landing = findLandingBelow(bot);
  const desiredSolidY = landing?.solidY;
  const startY = Math.floor(pos.y);
  const minY = Math.max(-64, startY - Math.ceil(Math.min(8, Math.max(2, maxDown + 1.5))));

  const columns: Array<[number, number]> = [];
  const addColumn = (x: number, z: number) => {
    if (!columns.some(([cx, cz]) => cx === x && cz === z)) columns.push([x, z]);
  };
  const feet = scanColumn(bot, Math.floor(pos.x), Math.floor(pos.z), Math.floor(pos.y));
  const widen = Boolean(feet && !feet.waterPlaceable && isWaterloggableLanding(feet.name));
  const px = Math.floor(predicted.x);
  const pz = Math.floor(predicted.z);
  const span = widen ? 3 : 1;
  for (let dx = -span; dx <= span; dx++) {
    for (let dz = -span; dz <= span; dz++) addColumn(px + dx, pz + dz);
  }
  addColumn(Math.floor(pos.x), Math.floor(pos.z));

  let best: { x: number; y: number; z: number } | null = null;
  let bestScore = Infinity;

  for (const [x, z] of columns) {
    const impactDistance = Math.hypot(x + 0.5 - predicted.x, z + 0.5 - predicted.z);
    // Düz zeminde komşu çıkıntıya kaçılmaz. Yaprakta yandaki daha alçak zemin de geçer.
    if (impactDistance > (widen ? 3.25 : 1.75)) continue;

    for (let y = startY; y >= minY; y--) {
      const block = bot.blockAt(v3(x, y, z));
      if (!isWaterPlaceableBlock(block) && !(leavesToo && block && isWaterloggableLanding(block.name))) continue;
      if (!widen && !canSeeMlgBlock(bot, block)) continue;

      const above = bot.blockAt(v3(x, y + 1, z));
      if (above && !isReplaceableAboveForMlg(above)) continue;

      const to = nearestOnTop(bot, { x, y, z });
      const reach = Math.hypot(to.x - pos.x, to.y - eyeY, to.z - pos.z);
      if (reach > REACH) continue;

      const heightPenalty = !widen && desiredSolidY != null ? Math.abs(y - desiredSolidY) * 1.4 : 0;
      const score = impactDistance * 4 + heightPenalty + reach * 0.12;
      if (score < bestScore) {
        bestScore = score;
        best = { x, y, z };
      }
    }
  }

  return best;
}

function availableMethods(bot: Bot, banned: string[]): FallMethod[] {
  const names = bot.inventory.items().map((i) => i.name).filter((n) => !banned.includes(n));
  return ITEMS.filter(([, item]) => names.some((n) => item.test(n))).map(([method]) => method);
}

function findItemForMethod(bot: Bot, method: FallMethod, banned: string[]): Item | null {
  const kind = ITEMS.find(([m]) => m === method)?.[1];
  const items = bot.inventory.items().filter((i) => kind?.test(i.name) && !banned.includes(i.name));
  if (method !== "ladder") return items[0] ?? null;
  // a vine does where a ladder would be in the way
  return items.sort((a, b) => a.name.localeCompare(b.name)).find((i) => wallAhead(bot, i.name)) ?? null;
}

/** What the bot knows of a fall when it chooses. */
interface Fall {
  ground: LandingInfo | null;
  /** without anything that breaks it */
  damage: number;
  health: number;
}

/** Whether the server is of this version or a newer one. */
const isSince = (bot: Bot, v: string) => (bot.registry as unknown as { version: Record<string, (v: string) => boolean> }).version[">="]!(v);

/** Whether something can break this very fall. */
function canBreak(bot: Bot, method: FallMethod, banned: string[], { ground, damage, health }: Fall): boolean {
  if (method === "water") return !/nether/.test(bot.game?.dimension ?? "");
  if (method === "ladder") return findItemForMethod(bot, method, banned) !== null;
  // a fifth of the damage is left, before 1.9 all of it
  if (method === "hay" && (!isSince(bot, "1.9") || health <= damage / 5)) return false;
  if (!ground) return true;
  // the click there needs the sneak key, and slime hurts who holds it
  if (method === "slime" && CLICKABLE.test(ground.name)) return false;
  const steps = stepsDown(bot, ground.standY).map(({ y }) => y - ground.standY);
  // leaves do not carry it, and before 1.18.2 a step had to end in it
  if (method === "scaffolding") return !isWaterloggableLanding(ground.name) && (isSince(bot, "1.18.2") || steps.some((y) => y > 0 && y < 1));
  // How far the feet have to be above the ground for the others, so that nobody is in the way of a block and the next
  // step comes down on the snow or goes through the web. Out of a long fall there may be no step that ends there.
  const low = method === "powder_snow" ? 0.9 : method === "cobweb" && !isSince(bot, "1.21.2") ? 0 : 1;
  return steps.some((y) => y >= low && y <= REACH - EYE);
}

/** The best of what can break this fall. A last try with the rest only when the fall kills and there is no totem either. */
function pickBestMethod(bot: Bot, options: FallMethod[], banned: string[], fall: Fall): FallMethod {
  const has = (name: string) => !banned.includes(name) && bot.inventory.items().some((i) => i.name === name);
  // in the other hand it is no longer among the items
  const totem = has("totem_of_undying") || bot.inventory.slots[45]?.name === "totem_of_undying";
  const left = fall.health - fall.damage / 5;
  const score: Record<FallMethod, number> = {
    water: 100,
    powder_snow: 95,
    scaffolding: 85,
    ladder: 80,
    hay: left >= 10 ? 75 : left >= 4 ? 62 : 50,
    // the bot jumps up and down on it for a while
    slime: 65,
    // only shears bring it back, and not before 1.9
    cobweb: has("shears") && isSince(bot, "1.9") ? 70 : 60,
    none: 0
  };
  const works = options.filter((m) => canBreak(bot, m, banned, fall));
  const last = fall.damage < fall.health || totem ? [] : options.filter((m) => m !== "water" && m !== "ladder");
  return (works.length ? works : last).reduce<FallMethod>((a, b) => (score[b] > score[a] ? b : a), "none");
}

/** Düşerken anında yere bak — force=true, bekleme yok. yaw verilirse o yöne bakar. */
async function snapLookDown(bot: Bot, yaw?: number | null) {
  if (!bot.entity) return;
  const y = yaw ?? bot.entity.yaw;
  try {
    // force: yumuşak dönüş yok, anında pitch
    await bot.look(y, -Math.PI / 2, true);
  } catch {
    try {
      await bot.look(y, -1.55, true);
    } catch {
      try {
        // son çare: pitch alanı
        (bot.entity as { pitch: number }).pitch = -Math.PI / 2;
      } catch {
        /* */
      }
    }
  }
}

async function snapLookAt(bot: Bot, x: number, y: number, z: number) {
  try {
    await bot.lookAt(v3(x, y, z), true);
  } catch {
    await snapLookDown(bot);
  }
}

/** @deprecated use snapLookDown */
async function lookDown(bot: Bot) {
  return snapLookDown(bot);
}

/** Where the next steps of a fall end: where the bot is now comes first, the ground last. */
function stepsDown(bot: Bot, ground: number): Cell[] {
  let { x, y, z } = bot.entity.position;
  let { x: vx, y: vy, z: vz } = bot.entity.velocity;
  const out = [{ x, y, z }];
  while (y > ground && out.length < 300) {
    x += vx;
    y = Math.max(ground, y + vy);
    z += vz;
    vx *= 0.91;
    vy = (vy - 0.08) * 0.98;
    vz *= 0.91;
    out.push({ x, y, z });
  }
  return out;
}

/** Where to click in this step; null as long as it would be for nothing. */
function findClick(bot: Bot, method: FallMethod, item: string): Click | null {
  const land = findLandingBelow(bot);
  const steps = land ? stepsDown(bot, land.standY) : [];
  if (method === "ladder") return land && steps[1] ? onWall(bot, steps[0]!, steps[1], land.standY, item === "vine") : null;
  const rem = land ? bot.entity.position.y - land.standY : estimateRemainingBlind(bot);
  const on = rem > REACH ? null : findBestWaterPlaceTarget(bot, rem, method !== "water");
  if (!on) return null;
  const cell = { x: on.x, y: on.y + 1, z: on.z };
  if (method !== "water") {
    // water flows, everything else has to be right under the bot, in a cell that takes it
    const end = steps.at(-1);
    if (end && (Math.floor(end.x) !== on.x || Math.floor(end.z) !== on.z)) return null;
    const there = bot.blockAt(v3(cell.x, cell.y, cell.z));
    if (there && !isFree(there) && there.name !== "powder_snow") return null;
    if (isSolid(method) && bot.entity.position.y < cell.y + 1) return null;
  }
  return { on, face: { x: 0, y: 1, z: 0 }, cell, look: nearestOnTop(bot, on) };
}

/**
 * A ladder or a vine on the wall beside the cell in which the next step ends. There the fall is over, and from there
 * it may be two blocks at most to the ground.
 */
function onWall(bot: Bot, from: Cell, end: Cell, ground: number, vine: boolean): Click | null {
  const cell = { x: Math.floor(end.x), y: Math.floor(end.y + 0.001), z: Math.floor(end.z) };
  if (cell.y > ground + 2.01) return null;
  const there = bot.blockAt(v3(cell.x, cell.y, cell.z));
  if (!there || !isFree(there)) return null;
  const eye = from.y + EYE;
  let best: Click | null = null;
  let nearest = REACH;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const on = { x: cell.x + dx, y: cell.y, z: cell.z + dz };
    const wall = bot.blockAt(v3(on.x, on.y, on.z));
    if (!wall || !isFullCube(wall) || isWaterloggableLanding(wall.name) || CLICKABLE.test(wall.name)) continue;
    const look = { x: dx ? cell.x + (dx + 1) / 2 : end.x, y: Math.min(cell.y + 0.9, Math.max(cell.y + 0.1, eye)), z: dz ? cell.z + (dz + 1) / 2 : end.z };
    // who comes down closer to the wall lands on the upper edge of the ladder
    if (!vine && Math.abs(dx ? look.x - end.x : look.z - end.z) < 0.49) continue;
    const reach = Math.hypot(look.x - from.x, look.y - eye, look.z - from.z);
    if (reach > nearest) continue;
    nearest = reach;
    best = { on, face: { x: 0 - dx, y: 0, z: 0 - dz }, cell, look };
  }
  return best;
}

/** Whether there is a wall for it at the end of this fall. */
function wallAhead(bot: Bot, item: string): boolean {
  const land = findLandingBelow(bot);
  const steps = land ? stepsDown(bot, land.standY) : [];
  return steps.some((end, i) => i > 0 && onWall(bot, steps[i - 1]!, end, land!.standY, item === "vine") !== null);
}

/** Empties the bucket or puts the block down. Water goes where the bot looks. */
function put(bot: Bot, method: FallMethod, { on, face, look }: Click) {
  try {
    const block = method === "water" ? null : bot.blockAt(v3(on.x, on.y, on.z));
    if (block) {
      const placing = bot as unknown as { _genericPlace(block: unknown, face: unknown, how: object): Promise<unknown> };
      void placing._genericPlace(block, v3(face.x, face.y, face.z), { delta: v3(look.x - on.x, look.y - on.y, look.z - on.z), forceLook: "ignore" }).catch(() => {});
      bot.swingArm("right");
      return;
    }
    bot.activateItem(false);
    bot.usingHeldItem = false; // nobody holds the button for that, so nothing is let go
  } catch {
    /* */
  }
}

/** The state a block has once it is put down on that side of another; null for water, which nobody lands on. */
function stateOf(bot: Bot, name: string, face: Cell): number | null {
  const kind = name === "water" ? undefined : bot.registry.blocksByName[name];
  if (!kind) return null;
  if (name !== "ladder") return kind.defaultState ?? null;
  // the one that hangs on the side that was clicked
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Block = require("prismarine-block")(bot.registry) as { fromStateId(state: number, biome: number): { shapes: number[][]; getProperties(): Record<string, unknown> } };
  for (let state = kind.maxStateId!; state >= kind.minStateId!; state--) {
    const block = Block.fromStateId(state, 0);
    const [x0 = 0, , z0 = 0, x1 = 1, , z1 = 1] = block.shapes[0] ?? [];
    if (!block.getProperties().waterlogged && (x0 + x1 - 1) * face.x + (z0 + z1 - 1) * face.z < -0.5) return state;
  }
  return null;
}

/**
 * As in the game a block stands in the bot's own world from the click on, and the next step already lands on it. The
 * answer of the server would come too late for that. Returns what to call once it is known whether it was put down.
 */
function foresee(bot: Bot, cell: Cell, state: number | null): (placed: boolean) => void {
  const at = v3(cell.x, cell.y, cell.z);
  const { world } = bot as unknown as { world?: { setBlockStateId?(at: unknown, state: number): void } };
  const was = bot.blockAt(at)?.stateId;
  if (state === null || was === undefined || !world?.setBlockStateId) return () => {};
  world.setBlockStateId(at, state);
  let heard = false;
  const word = `blockUpdate:${at}`;
  const listen = () => void (heard = true);
  bot.on(word as never, listen as never);
  return (placed) => {
    bot.removeListener(word as never, listen as never);
    if (!placed && !heard && bot.blockAt(at)?.stateId === state) world.setBlockStateId!(at, was);
  };
}

/**
 * As in the game the snow that went into the bucket holds the bot for one more step, whenever the server answers. Then
 * it is gone from the bot's own world too. Returns what to call once it is known whether the server took it away.
 */
async function melt(bot: Bot, cell: Cell): Promise<(gone: boolean) => void> {
  const at = v3(cell.x, cell.y, cell.z);
  const { world } = bot as unknown as { world?: { setBlockStateId?(at: unknown, state: number): void } };
  const snow = bot.blockAt(at)?.stateId;
  const word = `blockUpdate:${at}`;
  let heard = false;
  const stay = (_was: unknown, now: Seen) => {
    if (heard || snow === undefined || now?.name === "powder_snow") return;
    heard = true;
    world?.setBlockStateId?.(at, snow);
  };
  let settle: ((gone: boolean) => void) | undefined;
  const free = () => {
    bot.removeListener(word as never, stay as never);
    settle ??= foresee(bot, cell, 0);
  };
  bot.on(word as never, stay as never);
  // inside the step: a computer that is behind takes the next one right after it
  bot.once("physicsTick", free);
  await nextStep(bot);
  bot.removeListener("physicsTick", free);
  free();
  return (gone) => settle!(gone || heard);
}

/** How long the server may take to say what became of a click: the way there and back, a step of the bot and two of its own. */
const answerMs = (bot: Bot) => Math.max(350, getBotPingMs(bot) * 1.5 + 200);

/** After the next step of the bot, when the server has been told of it. */
function nextStep(bot: Bot): Promise<void> {
  return new Promise((r) => {
    const go = () => {
      clearTimeout(late);
      bot.removeListener("physicsTick", go);
      r();
    };
    const late = setTimeout(go, 100);
    bot.once("physicsTick", go);
  });
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}

/** Inventory has insufficient item sayısı (stack’ler toplam) — held çift sayılmaz (items() hotbar içerir) */
export function countItemName(bot: Bot, name: string): number {
  let n = 0;
  try {
    for (const it of bot.inventory.items()) {
      if (it.name === name) n += it.count ?? 1;
    }
  } catch {
    /* */
  }
  return n;
}
