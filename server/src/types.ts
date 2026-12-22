import * as crypto from "crypto";

export interface ServerProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  /** minecraft version, e.g. "1.20.4", or "auto" for mineflayer auto-detect */
  version: string;
  note?: string;
  /**
   * ViaProxy bridge (issue #34). "auto" (default): used when the server's version is
   * newer than mineflayer speaks. "always": every connection. "off": never.
   */
  viaProxy?: "auto" | "always" | "off";
}

export type BotStatus =
  | "stopped"
  | "connecting"
  | "online"
  | "reconnecting"
  | "kicked"
  | "error";

export interface CombatConfig {
  /**
   * Öz savunma (boşta / görevdeyken):
   * off = kapalı · mob = hostile · player = saldırgan oyuncu · all = ikisi
   * Proaktif tarama: menzilde zombie vb. gelince savunun veya can düşükse kaç.
   */
  defendMode: "off" | "mob" | "player" | "all";
  /** öz savunma tarama yarıçapı (blocks) */
  defendRange: number;
  reach: number;
  cpsCap: number; // 1.8-style cap; 1.9+ uses weapon charge instead
  reactionMsMin: number;
  reactionMsMax: number;
  turnSpeedDegPerTick: number;
  jumpCrit: boolean;
  fleeAtHealth: number;
  chaseDistance: number;
  /** Non-hunter combat may break blocks while pathing. Default false (issue #9). */
  allowBlockBreak?: boolean;
  /** Non-hunter combat may place scaffold. Default false. */
  allowBlockPlace?: boolean;
  /**
   * Hedefe kenetlenmişken (saldırı/savunma): menzildeki başka mob / hasar veren oyuncuya
   * cleave — main target değişmez, çok yakın tehdit de hasar alır.
   */
  cleaveNearby?: boolean;
  /** cleave menzili (varsayılan = reach) */
  cleaveRange?: number;
  /** yakın hostile mob'lara cleave */
  cleaveMobs?: boolean;
  /** yakın, bize hasar vermiş / tehdit oyunculara cleave */
  cleavePlayers?: boolean;
  /** Hunter/kenetlenme modu. Varsayılan kapalıdır ve açıldığında diğer görev modlarını kilitler. */
  hunter?: {
    enabled: boolean;
    targetMode: "all" | "blacklist" | "exclude_whitelist" | "single";
    blacklist: string[];
    whitelist: string[];
    singleTarget: string;
    scanRange: number;
    chaseDistance: number;
    retargetMs: number;
    stickyTarget: boolean;
    fleeAtHealth: number;
    resumeAtHealth: number;
    fleeDistance: number;
    searchDurationMs: number;
    searchRadius: number;
    predictionSeconds: number;
    sectorCount: number;
    spiralStep: number;
    highGroundSearch: boolean;
    traceEvents: boolean;
    /** Hunter rotası duvar/engel kırabilir mi? */
    allowBlockBreak: boolean;
    /** Hunter rotası köprü/scaffold için blok yerleştirebilir mi? */
    allowBlockPlace: boolean;
  };
}

/** last death position for loot recovery (Faz 6) */
export interface DeathRecord {
  x: number;
  y: number;
  z: number;
  dimension: string;
  ts: number;
  /** Date.now() deadline for ~5 min item despawn */
  lootUntil: number;
}

/** Yakındaki oyuncular paneli — takip / saldırı / koruma (toggle) */
export interface CompanionState {
  followPlayer: string | null;
  followDistance: number;
  attackPlayer: string | null;
  /**
   * Korunan oyuncular (çoklu). Bot main kişiyi (`followPlayer`) takip eder;
   * listedekilerden herhangi birinin yanında tehdit olursa müdahale eder.
   */
  protectPlayers: string[];
  /**
   * Geriye uyum / özet etiket: takip edilen korunan veya listenin ilki.
   * @deprecated paneller `protectPlayers` kullanmalı
   */
  protectPlayer: string | null;
  protectSettings: {
    /** her korunanın etrafında tehdit tarama yarıçapı */
    range: number;
    /**
     * Koruma saldırı politikası:
     * - threats: korunanın yanındaki saldırgan tehditler (mob + near enemy oyuncu)
     * - non_whitelist: menzilde beyaz listede olmayan tüm oyunculara saldır (+ mob opsiyonel)
     */
    protectAggro: "threats" | "non_whitelist";
    retaliateMobs: boolean;
    retaliatePlayers: boolean;
    /** bu isimlere asla saldırmasın (korunanlar zaten eklenir) */
    whitelist: string[];
  };
}

export interface CombatRuntime {
  defendMode: CombatConfig["defendMode"];
  fighting: boolean;
  mode: "idle" | "attacking" | "defending" | "fleeing" | "protecting" | "hunter";
  activeTarget: string | null;
  lastDeath: DeathRecord | null;
  companion: CompanionState;
}

export interface MovementConfig {
  canDig: boolean;
  /** Pathfinder may place scaffold/towers. Independent of combat. Default true (goto). */
  allowPlace?: boolean;
  allowSprint: boolean;
  allowParkour: boolean;
  /** sacrificial blocks the bot may place to cross obstacles */
  scaffoldBlocks: string[];
  /**
   * Anti-cheat dostu hareket (varsayılan true):
   * yumuşak bakış, sınırlı drop, kule spam kapalı, sprint sadece uzakta, reaksiyon gecikmesi.
   */
  humanize?: boolean;
  /** bakış dönüş hızı °/tick (takip/goto) — düşük = daha insanî, varsayılan 16 */
  lookTurnDegPerTick?: number;
  /** max düşme yüksekliği pathfinder (humanize açıkken) */
  maxDrop?: number;
  /** 1x1 kule (scaffold) — AC riski, varsayılan humanize ile kapalı */
  allowTower?: boolean;
  /** özel gap jump üst sınırı: 2 | 3 | 4 (varsayılan 3) */
  parkourMaxGap?: 2 | 3 | 4;
  /** merdiven/vine parkuru */
  ladderParkour?: boolean;
  /** 3–4 blokta sprint jump */
  parkourSprint?: boolean;
  /**
   * Uçurum safeği (varsayılan true):
   * takip/goto sırasında önündeki boşluğu gör → atla / köprü / geri çek.
   * Düştükten sonra MLG ayrı kalır; amaç hiç düşmemek.
   */
  edgeSafety?: boolean;
  /** bu derinlikten fazla drop'a yürüme (varsayılan 2) */
  maxSafeDrop?: number;
  /** kısa boşlukta 1 blok köprü (bilinçli) */
  bridgeGaps?: boolean;
  /** köprüden önce parkour dene */
  preferParkourOverBridge?: boolean;
}

export type BotAuthType = "offline" | "microsoft";

export interface AlwaysOnConfig {
  enabled: boolean;
  preset: "custom" | "sleeping_server";
  backoff: { baseMs: number; maxMs: number; maxAttempts: number; jitter: number; stableMs: number };
  antiAfk: {
    enabled: boolean;
    /** Milliseconds between moves. */
    intervalMs: number;
    /** Milliseconds sneak, jump, and step stay held. */
    holdMs: number;
    mode: "mixed" | "look" | "sneak" | "jump" | "swing" | "step";
  };
  loginPlugin: {
    enabled: boolean;
    delayMs: number;
    maxFailures: number;
    extraPattern: string;
    loginRepeat: 1 | 2;
    registerRepeat: 1 | 2;
    loginTemplate: string;
    registerTemplate: string;
    /** prompt waits for the server. login sends on every join. register_first registers once, then logs in. */
    sendMode: "prompt" | "login" | "register_first";
    /** True after the first unprompted /register was sent. */
    registered: boolean;
  };
}

export function defaultAlwaysOn(): AlwaysOnConfig {
  return {
    enabled: false,
    preset: "custom",
    backoff: { baseMs: 5_000, maxMs: 120_000, maxAttempts: 0, jitter: 0.2, stableMs: 120_000 },
    antiAfk: { enabled: false, intervalMs: 45_000, holdMs: 400, mode: "mixed" },
    loginPlugin: { enabled: false, delayMs: 1_500, maxFailures: 3, extraPattern: "", loginRepeat: 1, registerRepeat: 2, loginTemplate: "", registerTemplate: "", sendMode: "prompt", registered: false }
  };
}

export interface BotConfig {
  id: string;
  username: string;
  serverId: string;
  autostart: boolean;
  /** Extra seconds to wait after the panel opens before this bot joins. */
  autostartDelaySec?: number;
  /** offline (default) or Microsoft device-code auth */
  auth?: BotAuthType;
  /** id in data/auth/accounts.json — tokens are never stored here */
  accountId?: string | null;
  /** players allowed to trigger chat-command automations (İ3) */
  authorizedPlayers: string[];
  /** 24/7 reconnect, anti-AFK, and login-plugin. The password is not stored here. */
  alwaysOn?: AlwaysOnConfig;
  inventory: {
    autoBestGear: boolean;
    /** place a chest (crafted if needed) when depositing and none is in range; missing = on */
    autoPlaceChest?: boolean;
    bannedItems: string[];
    keepItems: string[];
  };
  combat: CombatConfig;
  survival: {
    autoEat: boolean;
    eatAtFood: number;
    foodBlacklist: string[];
    /** yüksekten düşüş MLG / yumuşak iniş (Faz 15) */
    fallGuard?: {
      enabled: boolean;
      minDamageHp: number;
      lethalHealthMargin: number;
      mlgTriggerBlocks: number;
      onlyWhenDangerous: boolean;
      autoReclaim?: boolean;
      reclaimWater?: boolean;
      reclaimBoat?: boolean;
      reclaimBlocks?: boolean;
    };
    /** suda boğulmama + karaya çık (spawn/otomatik) */
    waterGuard?: {
      enabled: boolean;
      surfaceOxygenBelow: number;
      seekLand: boolean;
      landSearchRadius: number;
    };
    /** ateş / lav / magma fleeing */
    hazardGuard?: {
      enabled: boolean;
      escapeRadius: number;
      seekWater: boolean;
      useWaterBucket: boolean;
    };
    /**
     * Boş kova ile yakındaki su/lav doldurma (opsiyonel).
     * MLG su geri almadan bağımsız — kapalı olsa bile MLG reclaim çalışır.
     */
    bucketScoop?: {
      enabled: boolean;
      scoopWater: boolean;
      scoopLava: boolean;
      radius: number;
      cooldownMs: number;
    };
  };
  chat: {
    minMessageIntervalMs: number;
  };
  movement: MovementConfig;
}

export interface BotRuntimeState {
  health: number;
  food: number;
  foodSaturation: number;
  xpLevel: number;
  position: { x: number; y: number; z: number };
  dimension: string;
  ping: number;
  kickReason?: string;
  lastError?: string;
  /** stable i18n key when lastError is an auth failure */
  errorCode?: string;
}

export type ChatKind = "player" | "whisper" | "server";

export interface ChatEntry {
  ts: number;
  botId: string;
  kind: ChatKind;
  username?: string;
  /** true when the sender is this bot itself (echo of own message) */
  self?: boolean;
  /** mesaj gövdesi (rütbesiz) */
  text: string;
  /** Rank/channel prefix before name: "[Admin] [VIP] " */
  prefix?: string;
  /** isim ile gövde arası: " » " / ": " */
  nameSuffix?: string;
  /** oyunda görünen tam düz satır (prefix+isim+mesaj) */
  fullText?: string;
  /** ANSI-colored full line (from prismarine-chat toAnsi) — rütbe renkleri dahil */
  ansi?: string;
}

export type LogLevel = "debug" | "info" | "success" | "warn" | "error";

export interface LogEntry {
  ts: number;
  botId?: string;
  level: LogLevel;
  source: string;
  message: string;
  detail?: string;
}

export interface TaskSummary {
  id: string;
  type: string;
  label: string;
  state: "queued" | "running" | "paused" | "done" | "failed" | "cancelled";
  progress?: { done: number; total: number; label?: string };
  error?: string;
}

export interface Waypoint {
  id: string;
  serverId: string;
  name: string;
  x: number;
  y: number;
  z: number;
  dimension: string;
  note?: string;
}

export interface InventoryItem {
  /** window slot numarası (oyuncu inventoryi: 5-8 zırh, 9-35 main, 36-44 hotbar, 45 offhand) */
  slot: number;
  name: string;
  displayName: string;
  count: number;
  durability?: { left: number; max: number };
  enchants: string[];
}

export interface InventorySnapshot {
  /** 0-45 arası window slotları (boş slot = null) */
  slots: (InventoryItem | null)[];
  /** seçili hotbar slotu (0-8) */
  heldQuickBar: number;
  ts: number;
}

/** Faz 14–17 — inşaat runtime (BuildService) */
export interface BuildRuntimeSnapshot {
  phase:
    | "idle"
    | "preparing"
    | "acquiring"
    | "building"
    | "verifying"
    | "cleanup"
    | "paused"
    | "done"
    | "failed"
    | "cancelled";
  schematicId: string | null;
  schematicName: string | null;
  origin: { x: number; y: number; z: number } | null;
  placed: number;
  total: number;
  skipped: number;
  failed?: number;
  /** hasar sonrası yeniden konan bloklar */
  repaired?: number;
  /** yanlış mevcut blok kırılıp düzeltilenler */
  fixedWrong?: number;
  scaffoldsPlaced: number;
  scaffoldsCleared: number;
  /** temizlenemeyen scaffold sayısı (dürüst rapor) */
  scaffoldsLeft?: number;
  materials: Array<{ name: string; need: number; have: number; stored?: number; missing: number }>;
  label: string;
  error?: string;
  startedAt: number | null;
  lastBlock?: {
    name: string;
    x: number;
    y: number;
    z: number;
    status: "placed" | "skipped" | "failed" | "repaired" | "fixed";
    t: number;
  } | null;
  recentBlocks?: Array<{
    name: string;
    x: number;
    y: number;
    z: number;
    status: "placed" | "skipped" | "failed" | "repaired" | "fixed";
    t: number;
  }>;
  transform?: {
    rotateY: 0 | 90 | 180 | 270;
    mirrorX: boolean;
    mirrorZ: boolean;
  };
  placeOrder?: "printer" | "nearby-first";
  collectMissing?: boolean;
  /** creative mod: malzeme ihtiyacı otomatik iptal */
  creative?: boolean;
  /** watchdog takılma notu (null = sağlıklı) */
  stuck?: string | null;
  /** kopan inşaat spawn sonrası otomatik devam edecek */
  resumePending?: boolean;
  storage?: { containers: number; lastScanAt: number | null };
  /** anlık iş metni: Collecting / Craft / Kondu… */
  activity?: string | null;
  /** şu an işlenen malzeme adı (UI highlight) */
  activityMaterial?: string | null;
}

/** Sunucunun declare_commands ağacından çıkan komut satırları. null = henüz gelmedi. */
export interface ServerCommandList {
  lines: string[];
  truncated: boolean;
}

export interface BotSnapshot {
  config: BotConfig;
  status: BotStatus;
  runtime: BotRuntimeState;
  chatQueueLength: number;
  tasks: { current: TaskSummary | null; queue: TaskSummary[] };
  inventory: InventorySnapshot | null;
  combat: CombatRuntime;
  build: BuildRuntimeSnapshot;
  /** null: paket yok ya da bot çevrimdışı. Satırlar eğik çizgisizdir. */
  serverCommands?: ServerCommandList | null;
}

export interface StateSnapshot {
  servers: ServerProfile[];
  bots: BotSnapshot[];
  waypoints: Record<string, Waypoint[]>;
  supportedVersions: string[];
  rules?: unknown[];
  worldMemory?: { chests: unknown[]; ores: unknown[] };
  accounts?: unknown[];
  /** Whether stored secrets are encrypted at rest. */
  secrets?: { encrypted: boolean; reason: string | null };
}

export const USERNAME_RE = /^[A-Za-z0-9_]{3,16}$/;

export function newId(): string {
  return crypto.randomUUID();
}

export function defaultRuntime(): BotRuntimeState {
  return {
    health: 0,
    food: 0,
    foodSaturation: 0,
    xpLevel: 0,
    position: { x: 0, y: 0, z: 0 },
    dimension: "overworld",
    ping: 0
  };
}

export function defaultBotConfig(username: string, serverId: string): BotConfig {
  return {
    id: newId(),
    username,
    serverId,
    autostart: false,
    autostartDelaySec: 0,
    auth: "offline",
    accountId: null,
    authorizedPlayers: [],
    alwaysOn: defaultAlwaysOn(),
    inventory: { autoBestGear: true, autoPlaceChest: true, bannedItems: [], keepItems: [] },
    combat: {
      // varsayılan: mob — boşta zombie gelince savunsun (panelden kapatılabilir)
      defendMode: "mob",
      defendRange: 12,
      reach: 3.0,
      cpsCap: 8,
      reactionMsMin: 150,
      reactionMsMax: 300,
      turnSpeedDegPerTick: 30,
      jumpCrit: true,
      fleeAtHealth: 6,
      chaseDistance: 24,
      allowBlockBreak: false,
      allowBlockPlace: false,
      // opt-in: targete kilitliyken yanındaki mob / hasar veren oyuncuya da vur
      cleaveNearby: false,
      cleaveRange: 3.0,
      cleaveMobs: true,
      cleavePlayers: true,
      hunter: {
        enabled: false,
        targetMode: "exclude_whitelist",
        blacklist: [],
        whitelist: [],
        singleTarget: "",
        scanRange: 128,
        chaseDistance: 128,
        retargetMs: 1200,
        stickyTarget: true,
        fleeAtHealth: 5,
        resumeAtHealth: 12,
        fleeDistance: 18,
        searchDurationMs: 90000,
        searchRadius: 96,
        predictionSeconds: 4,
        sectorCount: 12,
        spiralStep: 8,
        highGroundSearch: true,
        traceEvents: true,
        allowBlockBreak: false,
        allowBlockPlace: false
      }
    },
    survival: {
      autoEat: true,
      eatAtFood: 14,
      foodBlacklist: ["rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish", "suspicious_stew"],
      fallGuard: {
        enabled: true,
        minDamageHp: 4,
        lethalHealthMargin: 2,
        // taban; gerçek su place reach içi dinamik (fallGuard.ts)
        mlgTriggerBlocks: 5.5,
        onlyWhenDangerous: true,
        autoReclaim: true,
        reclaimWater: true,
        reclaimBoat: true,
        reclaimBlocks: true
      },
      waterGuard: {
        enabled: true,
        surfaceOxygenBelow: 14,
        seekLand: true,
        landSearchRadius: 16
      },
      hazardGuard: {
        enabled: true,
        escapeRadius: 12,
        seekWater: true,
        useWaterBucket: true
      },
      bucketScoop: {
        enabled: false,
        scoopWater: true,
        scoopLava: false,
        radius: 3,
        cooldownMs: 2500
      }
    },
    chat: { minMessageIntervalMs: 1500 },
    movement: {
      canDig: true,
      allowPlace: true,
      allowSprint: true,
      allowParkour: true,
      scaffoldBlocks: ["dirt", "cobblestone", "netherrack"],
      humanize: true,
      lookTurnDegPerTick: 16,
      maxDrop: 3,
      allowTower: false,
      parkourMaxGap: 3,
      ladderParkour: true,
      parkourSprint: true,
      // kenar "geri çek" takip/goto'yu bozuyordu — varsayılan kapalı; pathfinder maxDrop kullan
      edgeSafety: false,
      maxSafeDrop: 3,
      bridgeGaps: false,
      preferParkourOverBridge: true
    }
  };
}

/** deep-merge a partial config patch into an existing config (arrays are replaced) */
export function mergeConfig<T extends object>(base: T, patch: Partial<T>): T {
  const out: any = { ...base };
  for (const [k, v] of Object.entries(patch as object)) {
    if (v === undefined) continue;
    const cur = (base as any)[k];
    if (v && typeof v === "object" && !Array.isArray(v) && cur && typeof cur === "object" && !Array.isArray(cur)) {
      out[k] = mergeConfig(cur, v as any);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}
