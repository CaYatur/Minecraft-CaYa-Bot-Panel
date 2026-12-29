import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import { Vec3 } from "vec3";
import type { BotInstance } from "../../core/BotInstance";
import { isTokenAborted, PRIORITY, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import type { CombatConfig, CombatRuntime, CompanionState, DeathRecord } from "../../types";
import { goals } from "mineflayer-pathfinder";
import { runSmartCollectDrops } from "../gather/smartGather";
import { ensureMovement, runFollow, runGoto, stopMovement, tryPassNearbyDoor } from "../movement";
import { stopInPlace } from "../../core/protocolCompat";
import { stepLookAtEntity } from "../movement/look";
import { isCalm, isHostileMob, isPlayerEntity } from "./mobs";
import { aimBow, bestAim, GoalAway, isCreeper, isDrawing, isFlier, isShooter, isSwelling, safeStep, wasTeleported } from "./tactics";
import {
  canPress,
  distanceEyeToEntity,
  eyePos,
  isModernCombat,
  inMeleeRange,
  hasLineOfSight,
  hasLineOfSightFrom,
  randomReactionMs,
  tryRealisticAttack
} from "./realism";
import { aimsAt, ARCHER_RANGE, ThreatBook, type Blow } from "./threats";
import { isBadCombatHeld, isMeleeWeapon, pickBestWeaponName } from "./weapons";

const DEATH_LOOT_MS = 5 * 60 * 1000;
/** fled far enough */
const FLEE_FAR = 18;
const PROTECT_TICK_MS = 600;
/** boşta öz savunma tarama aralığı */
const SELF_GUARD_TICK_MS = 700;
const HUNTER_TICK_MS = 500;

// caya-combat-mlg-stability-v2: erişilemeyen/ışınlmainn target bekçisi.
const caya_combat_mlg_stability_v2_combat = true;
const UNREACHABLE_TARGET_TTL_MS = 15_000;
const APPROACH_STALL_RETRY_MS = 3_500;
const APPROACH_STALL_ABORT_MS = 7_500;

const defaultCompanion = (): CompanionState => ({
  followPlayer: null,
  followDistance: 3,
  attackPlayer: null,
  protectPlayers: [],
  protectPlayer: null,
  protectSettings: {
    range: 10,
    protectAggro: "threats",
    retaliateMobs: true,
    retaliatePlayers: true,
    whitelist: []
  }
});

/**
 * Per-bot combat brain (Faz 6). All hits go through RealismLayer.
 * Defense hooks attach on spawn; tasks run via TaskQueue (DEFENSE/SURVIVAL/USER).
 * Companion: takip / saldırı / koruma toggle (yakındaki oyuncular paneli).
 */
export class CombatService {
  private bot: Bot | null = null;
  private lastSwing = { t: 0 };
  private lastHealth = 20;
  private activeTargetLabel: string | null = null;
  private mode: CombatRuntime["mode"] = "idle";
  private lastDeath: DeathRecord | null = null;
  private healthHook: (() => void) | null = null;
  private deathHook: (() => void) | null = null;
  private entityGoneHook: ((e: Entity) => void) | null = null;
  private entityDeadHook: ((e: Entity) => void) | null = null;
  private drawHook: ((e: Entity) => void) | null = null;
  private companion: CompanionState = defaultCompanion();
  /** After Stop build / soft free-bot: don't re-enqueue follow for a few seconds */
  private companionPathPausedUntil = 0;
  private protectTimer: NodeJS.Timeout | null = null;
  private selfGuardTimer: NodeJS.Timeout | null = null;
  private hunterTimer: NodeJS.Timeout | null = null;
  private hunterWasEnabled = false;
  private hunterFleeing = false;
  private hunterActiveName: string | null = null;
  private hunterSearchTaskId: string | null = null;
  private hunterMemories = new Map<string, { name: string; lastSeenAt: number; lastPos: Vec3; velocity: Vec3; searchStartedAt: number }>();
  private hunterTracePoints: Array<{ at: number; pos: Vec3; kind: "block" | "sound" }> = [];
  private hunterBlockHook: ((...args: any[]) => void) | null = null;
  private hunterSoundHook: ((...args: any[]) => void) | null = null;
  private followTaskId: string | null = null;
  private attackTaskId: string | null = null;
  /** ölüm → respawn arası hareket/koruma dondur (pathfinder kilitlenmesi) */
  private deadPaused = false;
  /** who hit the bot, or somebody it guards, a short while ago */
  private threats: ThreatBook | null = null;
  /** the fighters of this panel: two that guard the same player are no enemies because one was grazed */
  private static readonly active = new Set<CombatService>();
  /** entity id → tekrar denenebileceği zaman */
  private unreachableTargets = new Map<number, number>();

  constructor(private readonly instance: BotInstance) {}

  /** Bot kendi kullanıcı adı mı? (takip/saldırı/koruma targeti olamaz) */
  private isSelfName(name: string): boolean {
    const n = name.trim().toLowerCase();
    if (!n) return false;
    const cfg = this.instance.config.username?.toLowerCase();
    if (cfg && n === cfg) return true;
    try {
      const live = this.bot?.username?.toLowerCase() ?? this.instance.bot?.username?.toLowerCase();
      if (live && n === live) return true;
    } catch {
      /* */
    }
    return false;
  }

  private pruneUnreachableTargets(now = Date.now()) {
    for (const [id, until] of this.unreachableTargets) {
      if (now >= until) this.unreachableTargets.delete(id);
    }
  }

  private isTargetTemporarilyUnreachable(entity: Entity | null | undefined): boolean {
    if (!entity || typeof entity.id !== "number") return false;
    const until = this.unreachableTargets.get(entity.id);
    if (!until) return false;
    if (Date.now() >= until) {
      this.unreachableTargets.delete(entity.id);
      return false;
    }
    return true;
  }

  private clearTargetUnreachable(entity: Entity | null | undefined) {
    if (entity && typeof entity.id === "number") this.unreachableTargets.delete(entity.id);
  }

  private markTargetUnreachable(entity: Entity, reason: string, ttlMs = UNREACHABLE_TARGET_TTL_MS) {
    if (typeof entity.id !== "number") return;
    const now = Date.now();
    const previous = this.unreachableTargets.get(entity.id) ?? 0;
    const until = now + Math.max(2_000, ttlMs);
    this.unreachableTargets.set(entity.id, Math.max(previous, until));
    if (previous <= now) {
      this.log().warn(
        "Target unreachable — temporarily skipped",
        labelEntity(entity) + " · " + reason + " · " + Math.ceil(ttlMs / 1000) + "s"
      );
    }
  }

getRuntime(): CombatRuntime {
    const protectPlayers = [...this.companion.protectPlayers];
    const protectPlayer = this.primaryProtectLabel();
    return {
      defendMode: this.instance.config.combat.defendMode,
      fighting: this.mode !== "idle",
      mode: this.mode,
      activeTarget: this.activeTargetLabel,
      lastDeath: this.lastDeath,
      companion: {
        ...this.companion,
        protectPlayers,
        protectPlayer,
        protectSettings: {
          ...this.companion.protectSettings,
          whitelist: [...this.companion.protectSettings.whitelist]
        }
      }
    };
  }

  /** Ana korunan etiketi: takip edilen listedeyse o, yoksa ilk korunan */
  private primaryProtectLabel(): string | null {
    const list = this.companion.protectPlayers;
    if (!list.length) return null;
    const follow = this.companion.followPlayer;
    if (follow && list.some((p) => p.toLowerCase() === follow.toLowerCase())) return follow;
    return list[0] ?? null;
  }

  private isProtectedName(name: string): boolean {
    const n = name.toLowerCase();
    return this.companion.protectPlayers.some((p) => p.toLowerCase() === n);
  }

  private hasProtect(): boolean {
    return this.companion.protectPlayers.length > 0;
  }

  private emitCombat() {
    this.instance.emit("combat", { botId: this.instance.config.id, combat: this.getRuntime() });
  }

  private setMode(mode: CombatRuntime["mode"], target: string | null = this.activeTargetLabel) {
    this.mode = mode;
    this.activeTargetLabel = target;
    const bot = this.bot ?? this.instance.bot;
    if (bot) stopInPlace(bot, mode === "attacking" || mode === "defending" || mode === "fleeing" || mode === "hunter");
    this.emitCombat();
  }

  private cfg(): CombatConfig {
    return this.instance.config.combat;
  }

  private log() {
    return this.instance.getLogger();
  }

  attach(bot: Bot) {
    this.detachKeepCompanion();
    this.bot = bot;
    this.lastHealth = bot.health ?? 20;
    this.lastSwing.t = 0;
    this.threats = new ThreatBook(bot, (blow) => this.onBlow(blow));
    CombatService.active.add(this);

    this.healthHook = () => this.onHealthChange();
    bot.on("health", this.healthHook);

    this.deathHook = () => this.onDeath();
    bot.on("death", this.deathHook);

    this.entityGoneHook = (e: Entity) => {
      if (this.activeTargetLabel && labelEntity(e) === this.activeTargetLabel) {
        // target despawned — fighter loops will notice
      }
    };
    bot.on("entityGone", this.entityGoneHook);
    this.drawHook = (e: Entity) => {
      if (!isShooter(e)) return;
      if (!isDrawing(e, bot.version)) this.drawnAt.delete(e.id);
      else if (!this.drawnAt.has(e.id)) this.drawnAt.set(e.id, Date.now());
    };
    bot.on("entityUpdate", this.drawHook);
    this.entityDeadHook = (e: Entity) => void this.dying.add(e);
    bot.on("entityDead", this.entityDeadHook);

    this.deadPaused = false;
    // boşta öz savunma (defendMode) — zombie yaklaşınca savunsun / kaçsın
    this.startSelfGuardLoop();
    this.startHunterLoop();
    this.attachHunterTraceHooks();
    // reconnect / ilk spawn: companion görevlerini yeniden başlat
    this.resumeCompanionAfterAlive("attach");

    this.emitCombat();
  }

  /**
   * Ölüm sonrası respawn/spawn: pathfinder kilitlenmesin diye görevler ölümde durur;
   * buradan koruma/takip yeniden kurulur.
   */
  onRespawnOrSpawn() {
    if (!this.bot) {
      this.bot = this.instance.bot;
    }
    this.deadPaused = false;
    this.lastHealth = this.bot?.health ?? 20;
    this.resumeCompanionAfterAlive("respawn");
    this.emitCombat();
  }

  private resumeCompanionAfterAlive(reason: string) {
    if (this.deadPaused) return;
    if (this.instance.status !== "online") return;
    // kısa gecikme: entity/pathfinder hazır olsun
    setTimeout(() => {
      if (this.deadPaused || this.instance.status !== "online") return;
      try {
        if (this.hasProtect()) {
          this.startProtectLoop();
          const main = this.companion.followPlayer ?? this.companion.protectPlayers[0];
          if (main) this.ensureFollowTask(main, this.companion.followDistance, true);
          this.setMode("protecting", this.primaryProtectLabel());
          this.log().info("Protect/follow resumed", reason);
        } else if (this.companion.followPlayer) {
          this.ensureFollowTask(this.companion.followPlayer, this.companion.followDistance, true);
          this.log().info("Follow resumed", reason);
        }
        if (this.companion.attackPlayer) this.ensureAttackTask(this.companion.attackPlayer);
      } catch (e) {
        this.log().debug("Companion resume", e instanceof Error ? e.message : String(e));
      }
      this.emitCombat();
    }, 600);
  }

  /** detach bot listeners but keep companion settings for reconnect */
  private detachKeepCompanion() {
    this.stopProtectLoop();
    this.stopSelfGuardLoop();
    this.stopHunterLoop();
    this.detachHunterTraceHooks();
    const bot = this.bot;
    if (bot) {
      if (this.healthHook) bot.removeListener("health", this.healthHook);
      if (this.deathHook) bot.removeListener("death", this.deathHook);
      if (this.entityGoneHook) bot.removeListener("entityGone", this.entityGoneHook);
      if (this.entityDeadHook) bot.removeListener("entityDead", this.entityDeadHook);
      if (this.drawHook) bot.removeListener("entityUpdate", this.drawHook);
    }
    this.threats?.close();
    this.threats = null;
    CombatService.active.delete(this);
    this.healthHook = null;
    this.deathHook = null;
    this.entityGoneHook = null;
    this.bot = null;
  }

  detach() {
    this.detachKeepCompanion();
    this.companion = defaultCompanion();
    this.followTaskId = null;
    this.attackTaskId = null;
    this.setMode("idle", null);
  }

  stopCombat(reason = "combat durduruldu") {
    this.companion.attackPlayer = null;
    this.attackTaskId = null;
    this.cancelTasksOfType("attack");
    this.cancelTasksOfType("defend");
    if (this.hasProtect()) {
      this.setMode("protecting", this.primaryProtectLabel());
    } else if (this.companion.followPlayer) {
      this.setMode("idle", this.companion.followPlayer);
    } else {
      this.setMode("idle", null);
    }
    this.log().info("Combat left", reason);
    this.emitCombat();
  }

  /** Tüm companion (takip/saldırı/koruma) kapat — panel stop */
  clearCompanion(reason = "companion temizlendi") {
    this.companionPathPausedUntil = 0;
    this.stopProtectLoop();
    this.companion = defaultCompanion();
    this.followTaskId = null;
    this.attackTaskId = null;
    this.deadPaused = false;
    this.cancelTasksOfType("follow");
    this.cancelTasksOfType("attack");
    this.cancelTasksOfType("defend");
    this.clearPathfinder();
    this.setMode("idle", null);
    this.log().info("Follow/attack/protect turned off", reason);
    this.emitCombat();
  }

  /**
   * Temporarily stop companion pathing (follow/attack tasks) without wiping
   * companion settings. Used when Stop-build must free the bot — otherwise
   * a queued `follow` task re-grabs pathfinder the moment build cancels.
   */
  pauseCompanionPathing(ms = 8_000, reason = "pathing paused") {
    this.companionPathPausedUntil = Date.now() + Math.max(500, ms);
    this.cancelTasksOfType("follow");
    this.cancelTasksOfType("attack");
    this.cancelTasksOfType("defend");
    this.clearPathfinder();
    this.log().info("Companion pathing paused", `${reason} (${Math.round(ms / 1000)}s)`);
    this.emitCombat();
  }

  /** Sadece koruma ayarları (combat paneli) — listeyi bozmadan */
  updateProtectSettings(opts: Partial<CompanionState["protectSettings"]> & { followDistance?: number }) {
    if (opts.followDistance != null) {
      this.companion.followDistance = Math.max(1, Math.min(16, Math.floor(opts.followDistance)));
    }
    if (opts.range != null) this.companion.protectSettings.range = Math.max(4, Math.min(32, Math.floor(opts.range)));
    if (opts.protectAggro === "threats" || opts.protectAggro === "non_whitelist") {
      this.companion.protectSettings.protectAggro = opts.protectAggro;
    }
    if (opts.retaliateMobs != null) this.companion.protectSettings.retaliateMobs = Boolean(opts.retaliateMobs);
    if (opts.retaliatePlayers != null) this.companion.protectSettings.retaliatePlayers = Boolean(opts.retaliatePlayers);
    if (opts.whitelist) {
      this.companion.protectSettings.whitelist = opts.whitelist.map((w) => w.trim()).filter(Boolean);
    }
    // aktif takip distancesini yenile
    if (this.companion.followPlayer && !this.deadPaused) {
      this.ensureFollowTask(this.companion.followPlayer, this.companion.followDistance, true);
    }
    this.log().info(
      "Protect settings updated",
      `mode=${this.companion.protectSettings.protectAggro} r=${this.companion.protectSettings.range} mob=${this.companion.protectSettings.retaliateMobs} player=${this.companion.protectSettings.retaliatePlayers}`
    );
    this.emitCombat();
    return this.getRuntime();
  }

  private clearPathfinder() {
    try {
      const bot = this.bot ?? this.instance.bot;
      if (!bot) return;
      const pf = bot.pathfinder as
        | { setGoal?(g: null): void; stop?(): void; isMoving?(): boolean }
        | undefined;
      try {
        pf?.stop?.();
      } catch {
        /* eski pathfinder */
      }
      try {
        pf?.setGoal?.(null);
      } catch {
        /* */
      }
      for (const k of ["forward", "back", "left", "right", "jump", "sprint"] as const) {
        try {
          bot.setControlState(k, false);
        } catch {
          /* */
        }
      }
    } catch {
      /* */
    }
  }

  // ---- companion toggles (yakındaki oyuncular) --------------------------------

  /**
   * Takip aç/kapa. distance = durma distancesi (blocks).
   * Koruma listesi doluyken takip tamamen kapanmaz: main kişi değiştirilebilir.
   */
  setFollow(player: string, enabled: boolean, distance?: number) {
    const name = player.trim();
    if (!name) throw new Error("Player name is empty");
    // Bot asla kendisini takip etmez (panel / otomasyon / sohbet echo)
    if (enabled && this.isSelfName(name)) {
      this.log().warn(`Follow rejected: bot can't follow itself (${name})`);
      return this.getRuntime();
    }
    if (distance != null && Number.isFinite(distance)) {
      this.companion.followDistance = Math.max(1, Math.min(16, Math.floor(distance)));
    }
    if (!enabled) {
      if (this.companion.followPlayer?.toLowerCase() === name.toLowerCase()) {
        if (this.hasProtect()) {
          // koruma açık: takip main kişiyi listeden tut (aynı kişi veya ilk korunan)
          const fallback =
            this.companion.protectPlayers.find((p) => p.toLowerCase() !== name.toLowerCase()) ??
            this.companion.protectPlayers[0] ??
            null;
          if (fallback) {
            this.companion.followPlayer = fallback;
            this.ensureFollowTask(fallback, this.companion.followDistance, true);
            this.log().info(
              fallback.toLowerCase() === name.toLowerCase()
                ? "Protect is on — follow can't be turned off; turn off all protects first"
                : `Follow main player changed (protect): ${fallback}`
            );
            if (this.hasProtect()) this.setMode("protecting", this.primaryProtectLabel());
            this.emitCombat();
            return this.getRuntime();
          }
        }
        this.companion.followPlayer = null;
        this.cancelTasksOfType("follow");
      }
      this.emitCombat();
      return this.getRuntime();
    }
    // aynı kişiye attack+follow çakışmasın
    if (this.companion.attackPlayer?.toLowerCase() === name.toLowerCase()) {
      this.companion.attackPlayer = null;
      this.cancelTasksOfType("attack");
    }
    this.companion.followPlayer = name;
    this.ensureFollowTask(name, this.companion.followDistance, true);
    this.log().info(`Follow enabled: ${name} (distance ${this.companion.followDistance})`);
    if (this.hasProtect()) this.setMode("protecting", this.primaryProtectLabel());
    this.emitCombat();
    return this.getRuntime();
  }

  setAttack(player: string, enabled: boolean) {
    const name = player.trim();
    if (!name) throw new Error("Player name is empty");
    if (enabled && this.isSelfName(name)) {
      this.log().warn(`Attack rejected: bot can't attack itself (${name})`);
      return this.getRuntime();
    }
    if (!enabled) {
      if (this.companion.attackPlayer?.toLowerCase() === name.toLowerCase()) {
        this.companion.attackPlayer = null;
        this.cancelTasksOfType("attack");
        if (this.mode === "attacking") {
          if (this.hasProtect()) this.setMode("protecting", this.primaryProtectLabel());
          else this.setMode("idle", this.companion.followPlayer);
        }
      }
      this.emitCombat();
      return this.getRuntime();
    }
    if (this.isProtectedName(name)) {
      throw new Error("Cannot attack a protected player");
    }
    this.companion.attackPlayer = name;
    // koruma yoksa saldırı takibi kapatır; koruma varsa main kişi takibi kalır
    if (!this.hasProtect()) {
      this.companion.followPlayer = null;
      this.cancelTasksOfType("follow");
    }
    this.ensureAttackTask(name);
    this.log().info(`Attack enabled: ${name}`);
    this.emitCombat();
    return this.getRuntime();
  }

  /**
   * Koruma aç/kapa (çoklu). enabled=true → listeye ekle;
   * ilk korunan for takip yoksa otomatik takip; ek korunanlar takip değiştirmez.
   */
  setProtect(
    player: string,
    enabled: boolean,
    opts?: Partial<CompanionState["protectSettings"]> & { followDistance?: number; setAsMain?: boolean }
  ) {
    const name = player.trim();
    if (!name) throw new Error("Player name is empty");
    if (enabled && this.isSelfName(name)) {
      this.log().warn(`Protect rejected: bot can't set itself as protect target (${name})`);
      return this.getRuntime();
    }
    if (opts?.followDistance != null) {
      this.companion.followDistance = Math.max(1, Math.min(16, Math.floor(opts.followDistance)));
    }
    if (opts) {
      if (opts.range != null) this.companion.protectSettings.range = Math.max(4, Math.min(32, Math.floor(opts.range)));
      if (opts.protectAggro === "threats" || opts.protectAggro === "non_whitelist") {
        this.companion.protectSettings.protectAggro = opts.protectAggro;
      }
      if (opts.retaliateMobs != null) this.companion.protectSettings.retaliateMobs = Boolean(opts.retaliateMobs);
      if (opts.retaliatePlayers != null) this.companion.protectSettings.retaliatePlayers = Boolean(opts.retaliatePlayers);
      if (opts.whitelist) {
        this.companion.protectSettings.whitelist = opts.whitelist.map((w) => w.trim()).filter(Boolean);
      }
    }

    if (!enabled) {
      const before = this.companion.protectPlayers.length;
      this.companion.protectPlayers = this.companion.protectPlayers.filter((p) => p.toLowerCase() !== name.toLowerCase());
      if (this.companion.protectPlayers.length === before) {
        this.emitCombat();
        return this.getRuntime();
      }
      this.log().info(`Removed from protect list: ${name}`, `remaining: ${this.companion.protectPlayers.join(", ") || "—"}`);

      if (!this.hasProtect()) {
        this.stopProtectLoop();
        // son koruma kalktı — takip kullanıcıda kalsın istersen; netlik: takip de kapanır
        this.companion.followPlayer = null;
        this.cancelTasksOfType("follow");
        this.setMode("idle", null);
      } else {
        // main takip bu kişiyse başka protected kaydır
        if (this.companion.followPlayer?.toLowerCase() === name.toLowerCase()) {
          const next = this.companion.protectPlayers[0]!;
          this.companion.followPlayer = next;
          this.ensureFollowTask(next, this.companion.followDistance, true);
        }
        this.setMode("protecting", this.primaryProtectLabel());
      }
      this.companion.protectPlayer = this.primaryProtectLabel();
      this.emitCombat();
      return this.getRuntime();
    }

    // ekle (yinelenme yok)
    if (!this.isProtectedName(name)) {
      this.companion.protectPlayers.push(name);
    }
    this.companion.protectPlayer = this.primaryProtectLabel();

    if (this.companion.attackPlayer?.toLowerCase() === name.toLowerCase()) {
      this.companion.attackPlayer = null;
      this.cancelTasksOfType("attack");
    }

    // ilk korunan veya setAsMain → main takip
    const becomeMain = opts?.setAsMain === true || !this.companion.followPlayer;
    if (becomeMain) {
      this.companion.followPlayer = name;
      this.ensureFollowTask(name, this.companion.followDistance, true);
    } else if (this.companion.followPlayer) {
      // main kişi sabit; takip görevini canlı tut
      this.ensureFollowTask(this.companion.followPlayer, this.companion.followDistance);
    }

    this.startProtectLoop();
    this.setMode("protecting", this.primaryProtectLabel());
    this.log().info(
      `Protect: ${this.companion.protectPlayers.join(", ")}`,
      `mode=${this.companion.protectSettings.protectAggro} main=${this.companion.followPlayer ?? "—"} mob=${this.companion.protectSettings.retaliateMobs} player=${this.companion.protectSettings.retaliatePlayers} wl=${this.companion.protectSettings.whitelist.join(",") || "—"}`
    );
    this.emitCombat();
    return this.getRuntime();
  }

  private ensureFollowTask(player: string, distance: number, force = false) {
    if (this.deadPaused) return;
    // force=true = explicit user toggle — clear pathing pause so follow works immediately
    if (force) this.companionPathPausedUntil = 0;
    else if (Date.now() < this.companionPathPausedUntil) return;
    const wantLabel = `follow: ${player} (≤${distance})`;
    const cur = this.instance.tasks.currentSummary;
    const q = this.instance.tasks.queueSummaries;
    const already =
      !force &&
      ((cur?.type === "follow" && cur.label === wantLabel) ||
        q.some((t) => t.type === "follow" && t.label === wantLabel));
    if (already) return;
    this.cancelTasksOfType("follow");
    try {
      const summary = this.instance.tasks.enqueue(
        {
          type: "follow",
          label: wantLabel,
          priority: PRIORITY.USER,
          params: { player, distance },
          requeueOnPreempt: true
        },
        () => (token, report) => runFollow(this.instance, player, distance, token, report)
      );
      this.followTaskId = summary.id;
    } catch (err) {
      this.log().debug("Follow not started", err instanceof Error ? err.message : String(err));
    }
  }

  private ensureAttackTask(player: string) {
    if (Date.now() < this.companionPathPausedUntil) return;
    const cur = this.instance.tasks.currentSummary;
    const q = this.instance.tasks.queueSummaries;
    if (
      (cur?.type === "attack" && cur.label.includes(player)) ||
      q.some((t) => t.type === "attack" && t.label.includes(player))
    ) {
      return;
    }
    this.cancelTasksOfType("attack");
    try {
      const summary = this.enqueueAttackPlayer(player);
      this.attackTaskId = summary.id;
    } catch (err) {
      this.log().debug("Attack not started", err instanceof Error ? err.message : String(err));
    }
  }

  /** takip/koruma bitişinde doğru moda dön */
  private restoreCompanionMode() {
    if (this.hasProtect()) {
      const follow = this.companion.followPlayer ?? this.companion.protectPlayers[0] ?? null;
      if (follow) {
        this.companion.followPlayer = follow;
        this.ensureFollowTask(follow, this.companion.followDistance);
      }
      this.setMode("protecting", this.primaryProtectLabel());
      return;
    }
    if (this.companion.attackPlayer) {
      this.setMode("attacking", this.companion.attackPlayer);
      this.ensureAttackTask(this.companion.attackPlayer);
      return;
    }
    if (this.companion.followPlayer) {
      this.setMode("idle", this.companion.followPlayer);
      this.ensureFollowTask(this.companion.followPlayer, this.companion.followDistance);
      return;
    }
    this.setMode("idle", null);
  }

  private cancelTasksOfType(type: string) {
    const cur = this.instance.tasks.currentSummary;
    if (cur?.type === type) this.instance.tasks.cancel(cur.id, `${type} kapdropped`);
    for (const t of this.instance.tasks.queueSummaries) {
      if (t.type === type) this.instance.tasks.cancel(t.id, `${type} kapdropped`);
    }
  }

  private startHunterLoop() {
    this.stopHunterLoop();
    this.hunterTimer = setInterval(() => this.hunterTick(), HUNTER_TICK_MS);
    void this.hunterTick();
  }

  private stopHunterLoop() {
    if (this.hunterTimer) clearInterval(this.hunterTimer);
    this.hunterTimer = null;
    this.hunterWasEnabled = false;
    this.hunterFleeing = false;
    this.hunterActiveName = null;
    this.hunterSearchTaskId = null;
    this.hunterMemories.clear();
    this.hunterTracePoints = [];
  }

  private hunterEligible(name: string): boolean {
    const h = this.cfg().hunter;
    if (!h?.enabled || this.isSelfName(name)) return false;
    const n = name.toLowerCase();
    const black = (h.blacklist ?? []).some((x) => x.toLowerCase() === n);
    const white = (h.whitelist ?? []).some((x) => x.toLowerCase() === n);
    if (h.targetMode === "blacklist") return black;
    if (h.targetMode === "exclude_whitelist") return !white;
    if (h.targetMode === "single") return Boolean(h.singleTarget) && h.singleTarget.toLowerCase() === n;
    return true;
  }

  private attachHunterTraceHooks() {
    const bot = this.bot;
    if (!bot || this.hunterBlockHook || this.hunterSoundHook) return;
    this.hunterBlockHook = (...args: any[]) => {
      const h = this.cfg().hunter;
      if (!h?.enabled || !h.traceEvents || !this.hunterActiveName) return;
      const pos = args.find((v) => v && typeof v.x === "number" && typeof v.y === "number" && typeof v.z === "number")?.position
        ?? args.find((v) => v?.position)?.position
        ?? args.find((v) => v && typeof v.x === "number" && typeof v.y === "number" && typeof v.z === "number");
      if (pos) this.rememberHunterTrace(new Vec3(pos.x, pos.y, pos.z), "block");
    };
    this.hunterSoundHook = (...args: any[]) => {
      const h = this.cfg().hunter;
      if (!h?.enabled || !h.traceEvents || !this.hunterActiveName) return;
      const pos = args.find((v) => v && typeof v.x === "number" && typeof v.y === "number" && typeof v.z === "number")
        ?? args.find((v) => v?.position)?.position;
      if (pos) this.rememberHunterTrace(new Vec3(pos.x, pos.y, pos.z), "sound");
    };
    bot.on("blockUpdate", this.hunterBlockHook as never);
    bot.on("soundEffectHeard", this.hunterSoundHook as never);
  }

  private detachHunterTraceHooks() {
    const bot = this.bot;
    if (bot && this.hunterBlockHook) bot.removeListener("blockUpdate", this.hunterBlockHook as never);
    if (bot && this.hunterSoundHook) bot.removeListener("soundEffectHeard", this.hunterSoundHook as never);
    this.hunterBlockHook = null;
    this.hunterSoundHook = null;
  }

  private rememberHunterTrace(pos: Vec3, kind: "block" | "sound") {
    const memory = this.hunterActiveName ? this.hunterMemories.get(this.hunterActiveName.toLowerCase()) : null;
    const h = this.cfg().hunter;
    if (!memory || !h) return;
    if (pos.distanceTo(memory.lastPos) > Math.max(16, h.searchRadius ?? 96)) return;
    this.hunterTracePoints.push({ at: Date.now(), pos: pos.clone(), kind });
    const cutoff = Date.now() - 30000;
    this.hunterTracePoints = this.hunterTracePoints.filter((x) => x.at >= cutoff).slice(-40);
  }

  private rememberHunterSighting(name: string, entity: Entity) {
    const key = name.toLowerCase();
    const now = Date.now();
    const previous = this.hunterMemories.get(key);
    const dt = previous ? Math.max(0.05, (now - previous.lastSeenAt) / 1000) : 0;
    const rawVelocity = previous
      ? entity.position.minus(previous.lastPos).scaled(1 / dt)
      : new Vec3(entity.velocity?.x ?? 0, entity.velocity?.y ?? 0, entity.velocity?.z ?? 0);
    const velocity = new Vec3(
      Math.max(-8, Math.min(8, rawVelocity.x)),
      Math.max(-4, Math.min(4, rawVelocity.y)),
      Math.max(-8, Math.min(8, rawVelocity.z))
    );
    this.hunterMemories.set(key, {
      name,
      lastSeenAt: now,
      lastPos: entity.position.clone(),
      velocity,
      searchStartedAt: previous?.searchStartedAt ?? 0
    });
  }

  private hunterVisibleCandidates(): Entity[] {
    const bot = this.bot;
    const h = this.cfg().hunter;
    if (!bot || !h) return [];
    const maxVisibleRange = Math.max(16, h.scanRange ?? 128);
    return Object.values(bot.players)
      .map((p) => p?.entity)
      .filter((e): e is Entity => Boolean(e && this.hunterEligible(labelEntity(e))))
      .filter((e) => distanceEyeToEntity(bot, e) <= maxVisibleRange)
      .filter((e) => hasLineOfSight(bot, e))
      .sort((a, b) => distanceEyeToEntity(bot, a) - distanceEyeToEntity(bot, b));
  }

  private hunterSearchPoints(memory: { lastPos: Vec3; velocity: Vec3 }): Vec3[] {
    const h = this.cfg().hunter!;
    const points: Vec3[] = [];
    const prediction = Math.max(0, h.predictionSeconds ?? 4);
    const predicted = memory.lastPos.plus(memory.velocity.scaled(prediction));
    points.push(predicted);
    const recentTraces = this.hunterTracePoints
      .filter((x) => Date.now() - x.at < 30000)
      .sort((a, b) => b.at - a.at)
      .slice(0, 8);
    for (const trace of recentTraces) points.push(trace.pos.clone());
    const sectors = Math.max(4, Math.min(32, h.sectorCount ?? 12));
    const step = Math.max(3, h.spiralStep ?? 8);
    const radius = Math.max(step, h.searchRadius ?? 96);
    for (let r = step; r <= radius; r += step) {
      const offset = (r / step) * 0.55;
      for (let i = 0; i < sectors; i++) {
        const angle = ((Math.PI * 2 * i) / sectors) + offset;
        points.push(new Vec3(predicted.x + Math.cos(angle) * r, predicted.y, predicted.z + Math.sin(angle) * r));
      }
    }
    return points;
  }

  private hunterHighGroundNear(origin: Vec3): Vec3 | null {
    const bot = this.bot;
    if (!bot) return null;
    let best: Vec3 | null = null;
    for (let dx = -8; dx <= 8; dx += 4) {
      for (let dz = -8; dz <= 8; dz += 4) {
        for (let dy = 14; dy >= -4; dy--) {
          const ground = bot.blockAt(new Vec3(Math.floor(origin.x + dx), Math.floor(origin.y + dy), Math.floor(origin.z + dz)));
          if (!ground || ground.boundingBox === "empty") continue;
          const feet = ground.position.offset(0, 1, 0);
          const head = bot.blockAt(feet.offset(0, 1, 0));
          const feetBlock = bot.blockAt(feet);
          if (feetBlock?.boundingBox === "empty" && head?.boundingBox === "empty" && (!best || feet.y > best.y)) best = feet;
          break;
        }
      }
    }
    return best;
  }

  private ensureHunterSearch(name: string) {
    if (this.hunterSearchTaskId || this.attackTaskId) return;
    const memory = this.hunterMemories.get(name.toLowerCase());
    const h = this.cfg().hunter;
    if (!memory || !h?.enabled) return;
    const now = Date.now();
    if (!memory.searchStartedAt) memory.searchStartedAt = now;
    if (now - memory.searchStartedAt > (h.searchDurationMs ?? 90000)) {
      this.log().info("Hunter search expired: " + name);
      this.hunterActiveName = null;
      return;
    }
    const task = this.instance.tasks.enqueue({
      type: "hunter-search",
      label: "hunter search: " + name,
      priority: PRIORITY.DEFENSE,
      params: { target: name, lastSeen: memory.lastPos },
      requeueOnPreempt: false
    }, () => async (token, report) => {
      const bot = this.requireBot();
      const started = Date.now();
      const points = this.hunterSearchPoints(memory);
      let index = 0;
      this.setMode("hunter", name);
      while (!token.cancelled && Date.now() - started < (h.searchDurationMs ?? 90000)) {
        const visible = bot.players[name]?.entity;
        if (visible) {
          this.rememberHunterSighting(name, visible);
          this.hunterSearchTaskId = null;
          return;
        }
        let point = points[index++ % points.length];
        if (h.highGroundSearch && index % Math.max(3, h.sectorCount ?? 12) === 0) {
          point = this.hunterHighGroundNear(point) ?? point;
        }
        report({ done: Math.min(index, points.length), total: points.length, label: "search sector " + index + "/" + points.length });
        try {
          ensureMovement(this.instance, { mode: "goto", canDig: h.allowBlockBreak, allowPlace: h.allowBlockPlace, parkour: true });
          bot.pathfinder.setGoal(new goals.GoalNear(Math.floor(point.x), Math.floor(point.y), Math.floor(point.z), 2), true);
          const legStarted = Date.now();
          while (!token.cancelled && Date.now() - legStarted < 7000) {
            if (bot.players[name]?.entity) { this.hunterSearchTaskId = null; return; }
            if (bot.entity.position.distanceTo(point) <= 3) break;
            await sleep(200);
          }
        } finally {
          bot.pathfinder.setGoal(null);
        }
      }
      this.hunterSearchTaskId = null;
    });
    this.hunterSearchTaskId = task.id;
  }

  private async hunterTick() {
    const bot = this.bot;
    const h = this.cfg().hunter;
    if (!bot || !h?.enabled || this.deadPaused || this.instance.status !== "online") {
      if (this.hunterWasEnabled && !h?.enabled) {
        this.hunterWasEnabled = false;
        this.hunterFleeing = false;
        this.hunterActiveName = null;
        this.setMode("idle", null);
      }
      return;
    }
    if (!this.hunterWasEnabled) {
      this.hunterWasEnabled = true;
      this.instance.tasks.cancelAll("hunter mode enabled");
      this.companion = defaultCompanion();
      this.stopProtectLoop();
      this.setMode("hunter", null);
      this.log().warn("Hunter mode enabled", "Other action modes are locked; LLM is chat-only");
    }
    const hp = bot.health ?? 20;
    if (this.hunterFleeing) {
      if (hp < (h.resumeAtHealth ?? 12)) return;
      this.hunterFleeing = false;
    }
    const visible = this.hunterVisibleCandidates();
    let target: Entity | undefined;
    if (h.stickyTarget && this.hunterActiveName) {
      target = visible.find((e) => labelEntity(e).toLowerCase() === this.hunterActiveName!.toLowerCase());
    }
    target ??= visible[0];
    if (!target) {
      if (this.hunterActiveName) this.ensureHunterSearch(this.hunterActiveName);
      this.setMode("hunter", this.hunterActiveName);
      return;
    }
    const name = labelEntity(target);
    this.hunterActiveName = name;
    this.rememberHunterSighting(name, target);
    const memory = this.hunterMemories.get(name.toLowerCase());
    if (memory) memory.searchStartedAt = 0;
    if (this.hunterSearchTaskId) {
      this.instance.tasks.cancel(this.hunterSearchTaskId, "hunter target reacquired");
      this.hunterSearchTaskId = null;
    }
    if (hp <= (h.fleeAtHealth ?? 5)) {
      this.hunterFleeing = true;
      this.cancelTasksOfType("attack");
      this.instance.tasks.enqueue({ type: "hunter-flee", label: "Hunter flee", priority: PRIORITY.SURVIVAL, params: { from: name }, requeueOnPreempt: false }, () => async (token) => {
        this.setMode("fleeing", name);
        await this.fleeFrom(target!.position, h.fleeDistance ?? 18, token);
        if (!token.cancelled) this.setMode("hunter", null);
      });
      return;
    }
    this.setMode("hunter", name);
    this.ensureAttackTask(name);
  }

  private startProtectLoop() {
    this.stopProtectLoop();
    this.protectTimer = setInterval(() => this.protectTick(), PROTECT_TICK_MS);
  }

  private stopProtectLoop() {
    if (this.protectTimer) {
      clearInterval(this.protectTimer);
      this.protectTimer = null;
    }
  }

  private startSelfGuardLoop() {
    this.stopSelfGuardLoop();
    this.selfGuardTimer = setInterval(() => this.selfGuardTick(), SELF_GUARD_TICK_MS);
  }

  private stopSelfGuardLoop() {
    if (this.selfGuardTimer) {
      clearInterval(this.selfGuardTimer);
      this.selfGuardTimer = null;
    }
  }

  /**
   * Boşta / takipte öz savunma: defendMode açıkken menzildeki hostile (veya
   * bilinen saldırgan oyuncu) → savunun; can düşükse kaç.
   * Eşlik koruması (protectTick) ayrı — ward etrafı; bu botun kendi etrafı.
   */
  private selfGuardTick() {
    if (this.deadPaused) return;
    if (this.instance.status !== "online") return;
    const mode = this.cfg().defendMode;
    if (mode === "off") return;

    const bot = this.bot ?? this.instance.bot;
    if (!bot?.entity) return;
    if ((bot.health ?? 0) <= 0) return;

    // zaten combat/fleeing görevi var veya kuyrukta — spam görev açma
    if (this.hasActiveCombatTask()) return;

    const range = Math.max(4, Math.min(32, Math.floor(this.cfg().defendRange ?? 12)));
    const target = this.pickSelfGuardTarget(mode, range);
    if (!target) return;

    const label = labelEntity(target);
    const hp = bot.health ?? 20;
    const fleeAt = this.cfg().fleeAtHealth ?? 6;

    if (hp <= fleeAt) {
      this.log().warn(`Self-defense → flee (health ${hp} ≤ ${fleeAt})`, label);
      this.enqueueFlee(label);
      return;
    }

    const dist = bot.entity.position.distanceTo(target.position);
    this.log().info(`Self-defense: ${label}`, `mode=${mode} r=${range} d=${dist.toFixed(1)} id=${target.id}`);
    this.enqueueDefend(target, label, `self-defense: ${label}`, null);
  }

  /** savun/saldır/kaç aktif veya kuyrukta mı */
  private hasActiveCombatTask(): boolean {
    const types = new Set(["defend", "attack", "flee", "clear-mobs"]);
    const cur = this.instance.tasks.currentSummary;
    if (cur && types.has(cur.type)) return true;
    return this.instance.tasks.queueSummaries.some((t) => types.has(t.type));
  }

  /** Proaktif target: hostile mob her zaman; oyuncu yalnız recentThreat */
  private pickSelfGuardTarget(mode: CombatConfig["defendMode"], range: number): Entity | null {
    const bot = this.bot ?? this.instance.bot;
    if (!bot?.entity || mode === "off") return null;
    this.pruneUnreachableTargets();

    let best: Entity | null = null;
    let bestD = Infinity;
    // Who shoots at the bot, or has just hit it, is at it already: waiting until they come near means standing in their arrows.
    const far = Math.max(range, Math.min(ARCHER_RANGE, this.chaseRange()));

    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || this.dying.has(e)) continue;
      if (this.isTargetTemporarilyUnreachable(e)) continue;
      const d = bot.entity.position.distanceTo(e.position);
      if (d > range && (d > far || !(this.threats?.has(e) || aimsAt(e, bot.entity, bot.version)))) continue;

      if (isPlayerEntity(e)) {
        if (mode !== "player" && mode !== "all") continue;
        if (this.isFriend(e) || !this.threats?.has(e)) continue;
      } else if (this.isEnemyMob(e)) {
        if (mode !== "mob" && mode !== "all") continue;
      } else continue;

      if (!hasLineOfSight(bot, e)) continue;

      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  /** Never fought, whatever happened: the guarded, the followed and the bot itself. */
  private isFriend(e: Entity): boolean {
    const name = e.username;
    if (!name) return false;
    return e === this.bot?.entity || this.isSelfName(name) || this.isProtectedName(name) || this.companion.followPlayer?.toLowerCase() === name.toLowerCase();
  }

  /** Goes for people by itself, or has just hit the bot or somebody it guards. */
  private isEnemyMob(e: Entity): boolean {
    if (isPlayerEntity(e)) return false;
    if (this.threats?.has(e)) return true;
    const name = String(e.name ?? e.displayName ?? "");
    if (!isHostileMob(name)) return false;
    const kind = (this.bot?.registry.entitiesByName as Record<string, { metadataKeys?: string[] }> | undefined)?.[String(e.name)];
    return !isCalm(e, kind?.metadataKeys);
  }

  /** Has this bot been told to fight that player? */
  private isAfter(name: string): boolean {
    const n = name.toLowerCase();
    return this.companion.attackPlayer?.toLowerCase() === n || (this.mode === "attacking" && this.activeTargetLabel?.toLowerCase() === n);
  }

  /** A blow that landed on the bot or on somebody it guards. */
  private onBlow({ victim, attacker }: Blow) {
    const bot = this.bot;
    if (!bot?.entity || this.deadPaused || this.instance.status !== "online") return;
    const own = victim === bot.entity;
    if (!own && !(victim.username && this.isProtectedName(victim.username))) return;
    if (!attacker || this.isFriend(attacker)) return;
    const player = isPlayerEntity(attacker);
    const name = attacker.username ?? "";
    if (player) {
      const mate = [...CombatService.active].find((c) => c.isSelfName(name) && c.instance.config.serverId === this.instance.config.serverId);
      if (mate && !mate.isAfter(victim.username ?? "")) return; // the edge of a mate's sword
    }
    const label = labelEntity(attacker);

    if (!own) {
      const settings = this.companion.protectSettings;
      if (player ? !settings.retaliatePlayers || settings.whitelist.some((w) => w.trim().toLowerCase() === name.toLowerCase()) : !settings.retaliateMobs) return;
      if (!this.threats?.has(attacker)) this.log().info(`${victim.username} was hit by ${label}`);
      this.threats?.mark(attacker);
      this.threats?.astray(attacker);
      this.clearTargetUnreachable(attacker);
      this.protectTick();
      return;
    }

    this.threats?.mark(attacker);
    this.clearTargetUnreachable(attacker);
    this.instance.emit("attacked", { botId: this.instance.config.id, attacker: label, source: player ? ("player" as const) : ("mob" as const) });

    const mode = this.cfg().defendMode;
    if (mode === "off" || (mode === "player" && !player) || (mode === "mob" && player)) return;
    // one that is fighting already sees for itself who stands next to it
    if (this.hasActiveCombatTask() || (bot.health ?? 20) <= (this.cfg().fleeAtHealth ?? 6)) return;
    this.log().info(`Defense: ${label} (mode=${mode})`);
    this.enqueueDefend(attacker, label, `savun: ${label}`, null);
  }

  private enqueueDefend(target: Entity, label: string, title: string, ward: string | null) {
    this.instance.tasks.enqueue(
      { type: "defend", label: title, priority: PRIORITY.DEFENSE, params: { target: label, entityId: target.id, ward }, requeueOnPreempt: false },
      () => (token, report) => this.runDefend(target, label, token, report, Boolean(ward))
    );
  }

  private wards(): { name: string; ent: Entity }[] {
    const bot = this.bot ?? this.instance.bot;
    const list: { name: string; ent: Entity }[] = [];
    if (!bot) return list;
    for (const name of this.companion.protectPlayers) {
      const key = bot.players[name] ? name : Object.keys(bot.players).find((k) => k.toLowerCase() === name.toLowerCase());
      const ent = key ? bot.players[key]?.entity : undefined;
      if (ent?.position && ent !== bot.entity) list.push({ name, ent });
    }
    return list;
  }

  /**
   * The one to fight first for those the bot guards: who has just hit them, then who is nearest to them.
   *  - threats: mobs that go for people, and players who hit somebody guarded, or the bot
   *  - non_whitelist: every player who is not on the list as well
   * What the guarded player can see counts even where the bot cannot see it yet.
   */
  private wardThreat(current: Entity | null): { e: Entity; ward: string; urgent: boolean } | null {
    const bot = this.bot ?? this.instance.bot;
    const wards = this.wards();
    if (!bot?.entity || !wards.length) return null;
    const settings = this.companion.protectSettings;
    const everyone = settings.protectAggro === "non_whitelist";
    const listed = new Set(settings.whitelist.map((w) => w.trim().toLowerCase()));
    let best: { e: Entity; ward: string; urgent: boolean } | null = null;
    let bestScore = Infinity;
    // Further away than it chases, a fight ended as soon as it began, twice a second, and each time the way
    // to the player with it: the bot stood still for good. It goes to the player first.
    const reach = this.chaseRange();
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e?.position || e === bot.entity || bot.entity.position.distanceTo(e.position) > reach - (e === current ? 0 : 2) || e.isValid === false || this.dying.has(e) || this.isFriend(e) || this.isTargetTemporarilyUnreachable(e)) continue;
      const known = this.threats?.has(e) ?? false;
      if (isPlayerEntity(e)) {
        if (!settings.retaliatePlayers || listed.has((e.username ?? "").toLowerCase()) || !(everyone || known)) continue;
      } else if (!settings.retaliateMobs || !this.isEnemyMob(e)) continue;
      const urgent = (this.threats?.hitAgo(e) ?? Infinity) < 3_000;
      const range = known ? Math.max(settings.range, 24) : settings.range;
      for (const { name, ent } of wards) {
        const d = ent.position.distanceTo(e.position);
        if (d > range) continue;
        // A mob turns on who hits it. One blow for each first, and all of them leave the player alone;
        // beaten to death one after the other, the last ones had all the time they wanted.
        const drawn = this.threats?.drawn(e) ?? false;
        const score = d + bot.entity.position.distanceTo(e.position) * 0.25 - (urgent && !drawn ? 30 : 0) + (drawn ? 8 : 0) - (e === current ? 2 : 0);
        if (score >= bestScore) continue;
        if (!urgent && !hasLineOfSight(bot, e) && !hasLineOfSightFrom(bot, ent.position.offset(0, 1.62, 0), e)) continue;
        best = { e, ward: name, urgent };
        bestScore = score;
      }
    }
    return best;
  }

  /** How far away a fight is given up. A distance of nothing would end every one of them. */
  private chaseRange(): number {
    return Math.max(12, Number(this.cfg().chaseDistance) || 24);
  }

  private protectTick() {
    if (this.deadPaused) return;
    if (!this.hasProtect() || this.instance.status !== "online") return;
    const bot = this.bot ?? this.instance.bot;
    if (!bot?.entity) return;
    // ölüm animasyonu / can 0
    if ((bot.health ?? 0) <= 0) return;

    this.pruneUnreachableTargets();

    // main follow: followPlayer veya ilk korunan (holds still by itself while pathing is paused)
    const main = this.companion.followPlayer ?? this.companion.protectPlayers[0]!;
    if (!this.companion.followPlayer) this.companion.followPlayer = main;
    this.ensureFollowTask(main, this.companion.followDistance);

    const cur = this.instance.tasks.currentSummary?.type;
    const busy = (type: string) => cur === type || this.instance.tasks.queueSummaries.some((t) => t.type === type);
    if (busy("defend") || busy("flee")) return;
    const found = this.wardThreat(null);
    if (!found || ((cur === "attack" || cur === "clear-mobs") && !found.urgent)) return;
    const label = labelEntity(found.e);
    this.enqueueDefend(found.e, label, `koru(${found.ward}/${this.companion.protectSettings.protectAggro})→${label}`, found.ward);
  }

  /** Enqueue user attack-on-player task */
  enqueueAttackPlayer(playerName: string) {
    const name = playerName.trim();
    if (!name) throw new Error("Player name cannot be empty");
    if (this.isSelfName(name)) {
      throw new Error("Bot cannot attack itself");
    }
    return this.instance.tasks.enqueue(
      {
        type: "attack",
        label: `attack: ${name}`,
        priority: PRIORITY.USER,
        params: { player: name },
        requeueOnPreempt: true
      },
      () => (token, report) => this.runAttackPlayer(name, token, report)
    );
  }

  enqueueClearMobs(radius = 16) {
    const r = Math.max(4, Math.min(48, Math.floor(radius)));
    return this.instance.tasks.enqueue(
      {
        type: "clear-mobs",
        label: `mob temizle (r=${r})`,
        priority: PRIORITY.USER,
        params: { radius: r },
        requeueOnPreempt: true
      },
      () => (token, report) => this.runClearMobs(r, token, report)
    );
  }

  enqueueFlee(fromLabel?: string) {
    return this.instance.tasks.enqueue(
      {
        type: "flee",
        label: "fleeing (can kritik)",
        priority: PRIORITY.SURVIVAL,
        params: { from: fromLabel ?? null },
        requeueOnPreempt: false
      },
      () => (token, report) => this.runFlee(fromLabel, token, report)
    );
  }

  enqueueLootDeath() {
    const d = this.lastDeath;
    if (!d) throw new Error("No recorded death location");
    if (Date.now() > d.lootUntil) throw new Error("Death items may have despawned (~5 min passed)");
    return this.instance.tasks.enqueue(
      {
        type: "loot-death",
        label: "loot at death site",
        priority: PRIORITY.USER,
        params: { ...d },
        requeueOnPreempt: true
      },
      () => (token, report) => this.runLootDeath(d, token, report)
    );
  }

  // ---- internal loops -------------------------------------------------------

  private async runAttackPlayer(playerName: string, token: TaskToken, report: ProgressFn) {
    const bot = this.requireBot();
    this.setMode("attacking", playerName);

    try {
      // D6 reaction once at start
      await sleep(randomReactionMs(this.cfg()));
      if (token.cancelled) throw new Error(token.reason ?? "cancelled");

      await this.equipBestWeapon(true);

      const hunterCfg = this.cfg().hunter;
      const chase = hunterCfg?.enabled ? (hunterCfg.chaseDistance ?? 64) : (this.cfg().chaseDistance ?? 24);
      const started = Date.now();
      const maxMs = 5 * 60_000;
      let lastAttackPos: Vec3 | null = null;
      let lastAttackAt = 0;

      while (!token.cancelled && Date.now() - started < maxMs) {
        const fleeAt = hunterCfg?.enabled ? (hunterCfg.fleeAtHealth ?? 5) : (this.cfg().fleeAtHealth ?? 6);
        if ((bot.health ?? 20) <= fleeAt) {
          this.log().warn("Health critical — abandoning attack, switching to flee");
          this.enqueueFlee(playerName);
          throw new Error("Health critical, flee triggered");
        }

        const entity = bot.players[playerName]?.entity;
        if (entity && this.isTargetTemporarilyUnreachable(entity)) {
          report({ done: 0, total: 1, label: playerName + " temporarily unreachable" });
          await sleep(500);
          continue;
        }
        if (entity && hunterCfg?.enabled) this.rememberHunterSighting(playerName, entity);
        if (!entity) {
          const inTab = Boolean(bot.players[playerName]);
          report({
            done: 0,
            total: 1,
            label: inTab ? `${playerName} out of range — searching` : `${playerName} not visible`
          });
          if (!inTab) {
            this.log().info(`Attack target not found: ${playerName} (not in tab list)`, "I1 — not written to chat");
            // toggle açık kalsın; kısa bekleyip yeniden dene (görev biter, requeue)
            break;
          }
          await sleep(1000);
          continue;
        }

        const dist = distanceEyeToEntity(bot, entity);
        const feetDist = bot.entity.position.distanceTo(entity.position);
        report({ done: 0, total: Math.max(1, Math.round(dist)), label: `${playerName} · ${dist.toFixed(1)} blocks` });

        if (lastAttackPos && wasTeleported(entity.position.distanceTo(lastAttackPos), Date.now() - lastAttackAt)) {
          this.log().info(`Target teleported — attack dropped`, `${playerName} jump ${entity.position.distanceTo(lastAttackPos).toFixed(1)}m`);
          this.markTargetUnreachable(entity, "teleported", 8_000);
          break;
        }
        lastAttackPos = entity.position.clone();
        lastAttackAt = Date.now();
        if (feetDist > chase || dist > chase) {
          this.log().info(`Target beyond ${chase} blocks — chase abandoned`);
          break;
        }
        if (!hasLineOfSight(bot, entity)) {
          const vantage = this.findCombatVantagePoint(entity, 5);
          if (!vantage) {
            this.markTargetUnreachable(entity, "no line of sight", 4_000);
            this.log().info(`Target not visible — attack dropped`, playerName);
            break;
          }
        }

        const reach = this.cfg().reach ?? 3;
        const swingAt = this.chooseSwingTarget(entity);
        const primaryInRange = inMeleeRange(bot, entity, reach);
        const swingInRange = inMeleeRange(bot, swingAt, reach);

        if (await this.useShieldOrBow(entity, token)) continue;

        // Ana target menzilde değilse ve ara target de yoksa yaklaş (main targete kenetlenme)
        if (!primaryInRange && !swingInRange) {
          await this.approachEntity(entity, Math.max(1, reach - 0.5), token);
          continue;
        }
        // Ara target menzilde ama main değil — yine de main targete yürümeye devam etmeden önce cleave
        if (!swingInRange) {
          await this.approachEntity(entity, Math.max(1, reach - 0.5), token);
          continue;
        }

        await this.ensureCombatWeapon();
        const res = await tryRealisticAttack(bot, swingAt, this.cfg(), this.lastSwing, token, () => this.crowd(swingAt));
        if (res.ok) {
          const isCleave = swingAt !== entity && swingAt.id !== entity.id;
          report({
            done: 1,
            total: 1,
            label: isCleave
              ? `cleave: ${labelEntity(swingAt)} · main: ${playerName}`
              : `hit: ${playerName}`
          });
          if (isCleave) {
            this.log().debug(`Cleave: ${labelEntity(swingAt)} (main ${playerName})`);
          }
        } else if (res.reason === "los" || res.reason === "range") {
          // main targete yaklaş — kenetlenme bozulmasın
          await this.approachEntity(entity, 2, token);
        } else if (res.reason === "cancelled") {
          throw new Error(res.detail ?? token.reason ?? "cancelled");
        }

        if (entity.health !== undefined && entity.health <= 0) break;

        await sleep(50);
      }

      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      report({ done: 1, total: 1, label: `attack done: ${playerName}` });
    } finally {
      // basılı toggle: cancelled değilse kısa gecikmeyle yeniden kuyruk
      if (!token.cancelled && this.companion.attackPlayer?.toLowerCase() === playerName.toLowerCase()) {
        setTimeout(() => {
          if (this.companion.attackPlayer?.toLowerCase() === playerName.toLowerCase()) {
            this.ensureAttackTask(playerName);
            this.setMode("attacking", playerName);
          }
        }, 1200);
      } else if (!token.cancelled) {
        this.restoreCompanionMode();
      } else if (this.mode === "attacking" && !this.companion.attackPlayer) this.setMode("idle", null);
    }
  }

  private async runClearMobs(radius: number, token: TaskToken, report: ProgressFn) {
    try {
      await this.clearMobs(radius, token, report);
    } finally {
      // a mode left behind would keep the bot from eating and from defending itself
      if (this.mode === "attacking") this.setMode("idle", null);
    }
  }

  private async clearMobs(radius: number, token: TaskToken, report: ProgressFn) {
    const bot = this.requireBot();
    this.setMode("attacking", "moblar");
    await sleep(randomReactionMs(this.cfg()));
    await this.equipBestWeapon(true);

    let killed = 0;
    let fought: Entity | null = null;
    const started = Date.now();
    let lastSeen = started;

    while (!token.cancelled && Date.now() - started < 10 * 60_000) {
      if ((bot.health ?? 20) <= (this.cfg().fleeAtHealth ?? 6)) {
        this.enqueueFlee("mob");
        throw new Error("Can kritik, fleeing tetiklendi");
      }

      const target = this.nearestHostile(radius);
      if (fought && fought !== target && (fought.isValid === false || this.dying.has(fought))) {
        killed++;
        fought = null;
      }
      if (!target) {
        // one that could not be reached is skipped for a while; it is not gone
        const skipped = this.skippedHostiles(radius);
        if (skipped && Date.now() - lastSeen < 16_000) {
          report({ done: killed, total: killed + skipped, label: `${skipped} mob(s) out of reach` });
          await sleep(500);
          continue;
        }
        if (skipped) this.log().warn(`Mob clear: ${skipped} mob(s) could not be reached`);
        report({ done: killed, total: killed, label: `temiz · ${killed} mob` });
        break;
      }
      lastSeen = Date.now();
      fought = target;

      const name = labelEntity(target);
      this.activeTargetLabel = name;
      this.emitCombat();
      report({ done: killed, total: killed + 1, label: `target: ${name}` });

      if (await this.useShieldOrBow(target, token)) continue;
      const reach = this.cfg().reach ?? 3;
      const swingAt = this.chooseSwingTarget(target);
      if (!inMeleeRange(bot, swingAt, reach) && !canPress(bot, swingAt)) {
        await this.approachEntity(target, Math.max(1, reach - 0.4), token);
        continue;
      }
      await this.ensureCombatWeapon();
      const res = await tryRealisticAttack(bot, swingAt, this.cfg(), this.lastSwing, token, () => this.crowd(swingAt));
      if (!res.ok && (res.reason === "los" || res.reason === "range") && !isSwelling(target, bot.version)) {
        await this.approachEntity(target, 2, token);
      }
      await sleep(50);
    }

    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    this.log().success(`Mob clear finished (${killed} target(s) handled)`);
  }

  /**
   * Away from every enemy near, again and again until none is near any more; then food. One that
   * catches up is fought, for a bot that only stands there loses its last health.
   */
  private async runFlee(fromLabel: string | undefined, token: TaskToken, report: ProgressFn) {
    const bot = this.requireBot();
    this.setMode("fleeing", fromLabel ?? null);
    report({ done: 0, total: 1, label: "fleeing…" });
    await this.ensureOffhand();

    const started = Date.now();
    let away: { goal: GoalAway; from: Vec3[]; since: number } | null = null;
    let noWay = 0;
    let lastPos = bot.entity.position.clone();
    let movedAt = started;
    let safeSince = 0;
    const onPath = (r: { status?: string }) => {
      noWay = r?.status === "noPath" ? noWay + 1 : 0;
    };
    const stop = () => {
      if (away && bot.pathfinder.goal === (away.goal as never)) bot.pathfinder.setGoal(null);
      away = null;
    };
    bot.on("path_update", onPath as never);
    try {
      while (!token.cancelled && Date.now() - started < 45_000) {
        if (!bot.entity || (bot.health ?? 0) <= 0) break;
        const me = bot.entity.position;
        const enemies = this.enemiesNear(FLEE_FAR, fromLabel);
        const nearest = enemies[0] ? me.distanceTo(enemies[0].position) : Infinity;
        const healthy = (bot.health ?? 0) > (this.cfg().fleeAtHealth ?? 6) + 4;
        if (enemies.length) safeSince = 0;
        else {
          stop();
          if (healthy) break;
          safeSince ||= Date.now();
          report({ done: 0, total: 1, label: `fleeing · can ${bot.health?.toFixed?.(0) ?? "?"}` });
          const ate = await this.instance.survival.eatBest().catch(() => false);
          // nothing to eat and too hungry to heal: standing here helps nobody
          if (!ate && Date.now() - safeSince > ((bot.food ?? 20) >= 18 ? 12_000 : 1_500)) break;
          await sleep(400);
          continue;
        }

        if (me.distanceTo(lastPos) > 0.4) {
          lastPos = me.clone();
          movedAt = Date.now();
        }
        const cornered = noWay >= 2 || Date.now() - movedAt > 1_200;
        if (cornered && nearest < 3.6 && hasLineOfSight(bot, enemies[0]!)) {
          stop();
          await this.ensureCombatWeapon();
          await tryRealisticAttack(bot, enemies[0]!, this.cfg(), this.lastSwing, token, () => this.crowd(enemies[0]!));
          noWay = 0;
          movedAt = Date.now() - 600;
          continue;
        }

        // a new way when they came closer than they were when it was made
        const moved = away ? Math.max(...enemies.map((e) => Math.min(...away!.from.map((f) => f.distanceTo(e.position))))) : Infinity;
        if (!away || (moved > 4 && Date.now() - away.since > 700) || bot.pathfinder.goal !== (away.goal as never)) {
          const from = enemies.map((e) => e.position.clone());
          away = { goal: new GoalAway(from, FLEE_FAR), from, since: Date.now() };
          ensureMovement(this.instance, { mode: "goto", allowSprintNow: true, parkour: false, canDig: false, canOpenDoors: true, allowPlace: false });
          bot.pathfinder.setGoal(away.goal as never);
        }
        report({ done: 0, total: 1, label: `fleeing · can ${bot.health?.toFixed?.(0) ?? "?"} · ${nearest.toFixed(0)} m` });
        await sleep(150);
      }
    } finally {
      bot.removeListener("path_update", onPath as never);
      stop();
      if (this.mode === "fleeing") this.setMode("idle", null);
    }

    report({ done: 1, total: 1, label: "fleeing tamam" });
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
  }

  /** Nearest first. Players only when the bot flees from one, or was hit by one. */
  private enemiesNear(radius: number, label?: string): Entity[] {
    const bot = this.requireBot();
    const me = bot.entity.position;
    const wanted = label && label !== "mob" ? label.toLowerCase() : null;
    return Object.values(bot.entities)
      .filter((e) => {
        if (!e || e === bot.entity || !e.position || this.dying.has(e) || me.distanceTo(e.position) > radius) return false;
        const name = labelEntity(e);
        if (isPlayerEntity(e)) return !this.isFriend(e) && (name.toLowerCase() === wanted || Boolean(this.threats?.has(e)));
        return this.isEnemyMob(e) || name.toLowerCase() === wanted;
      })
      .sort((a, b) => me.distanceTo(a.position) - me.distanceTo(b.position));
  }

  /** Too close to put the weapon away for a meal. */
  enemyWithin(radius: number): boolean {
    return Boolean(this.bot?.entity) && this.enemiesNear(radius).length > 0;
  }

  // ---- shield, bow, creepers --------------------------------------------------

  private readonly dying = new WeakSet<Entity>();
  /** when each shooter began to draw */
  private readonly drawnAt = new Map<number, number>();
  private dodgeSide = 0;

  private slotItem(slot: number) {
    return (this.bot?.inventory.slots[slot] ?? null) as { name: string; type: number } | null;
  }

  /** A totem when it is needed, the shield otherwise, if the hand is free or holds the other one. */
  private async ensureOffhand(): Promise<void> {
    const bot = this.bot;
    if (!bot || !isModernCombat(bot)) return;
    const banned = this.instance.config.inventory.bannedItems;
    const held = this.slotItem(45)?.name;
    if (held && held !== "shield" && held !== "totem_of_undying") return;
    const has = (name: string) => (banned.includes(name) ? undefined : bot.inventory.items().find((i) => i.name === name));
    const totem = (bot.health ?? 20) <= 10 || !has("shield") ? has("totem_of_undying") : undefined;
    const item = held === "totem_of_undying" ? undefined : totem ?? (held ? undefined : has("shield"));
    if (!item || held === item.name) return;
    try {
      await bot.equip(item, "off-hand");
    } catch (e) {
      this.log().debug("Off-hand", e instanceof Error ? e.message : String(e));
    }
  }

  private hasShield(): boolean {
    return this.slotItem(45)?.name === "shield";
  }

  /** An arrow is about to leave. A shield covers after five ticks, a bow takes twenty. */
  private mustBlock(e: Entity): boolean {
    const bot = this.bot;
    if (!bot?.entity || !isShooter(e)) return false;
    if (!isDrawing(e, bot.version)) {
      this.drawnAt.delete(e.id);
      return false;
    }
    const now = Date.now();
    if (!this.drawnAt.has(e.id)) this.drawnAt.set(e.id, now);
    if (!this.hasShield() || now - this.drawnAt.get(e.id)! < 450) return false;
    return bot.entity.position.distanceTo(e.position) > 2.6 && hasLineOfSight(bot, e);
  }

  /** Without a shield: the one whose arrow leaves soonest, while there is still room to step aside. */
  private aboutToShoot(): Entity | null {
    const bot = this.bot;
    if (!bot?.entity || this.hasShield()) return null;
    const now = Date.now();
    let first: Entity | null = null;
    for (const e of Object.values(bot.entities)) {
      if (!e?.position || !isShooter(e)) continue;
      if (this.dying.has(e) || !isDrawing(e, bot.version)) {
        this.drawnAt.delete(e.id);
        continue;
      }
      if (!this.drawnAt.has(e.id)) this.drawnAt.set(e.id, now);
      const d = bot.entity.position.distanceTo(e.position);
      if (now - this.drawnAt.get(e.id)! < 300 || d < 4.5 || d > 20 || !hasLineOfSight(bot, e)) continue;
      if (!first || this.drawnAt.get(e.id)! < this.drawnAt.get(first.id)!) first = e;
    }
    return first;
  }

  /** They aim at where the bot is, not at where it will be: across the line of fire, and nearer to the enemy. */
  private async sidestep(shooter: Entity, wanted: Entity, token: TaskToken): Promise<boolean> {
    const bot = this.requireBot();
    const at = (x: number, y: number, z: number) => bot.blockAt(new Vec3(x, y, z), false);
    const ways = () => {
      const me = bot.entity.position;
      const d = Math.hypot(shooter.position.x - me.x, shooter.position.z - me.z) || 1;
      const [ux, uz] = [(shooter.position.x - me.x) / d, (shooter.position.z - me.z) / d];
      const t = Math.hypot(wanted.position.x - me.x, wanted.position.z - me.z) || 1;
      const [tx, tz] = [(wanted.position.x - me.x) / t, (wanted.position.z - me.z) / t];
      return [1, -1].map((side) => ({ x: -uz * side * 0.7 + tx, z: ux * side * 0.7 + tz }));
    };
    const free = (w: { x: number; z: number }) => {
      const n = Math.hypot(w.x, w.z) || 1;
      return safeStep(at, bot.entity.position, w.x / n, w.z / n, 1.8);
    };
    // to the side that leads to the wanted one as well; else on along the way it went last
    const lead = (w: { x: number; z: number }) => {
      const me = bot.entity.position;
      return w.x * (wanted.position.x - me.x) + w.z * (wanted.position.z - me.z);
    };
    let side = this.dodgeSide;
    if (wanted !== shooter && lead(ways()[1 - side]!) > lead(ways()[side]!) + 1) side = 1 - side;
    if (!free(ways()[side]!)) side = 1 - side;
    if (!free(ways()[side]!) || inMeleeRange(bot, wanted, this.cfg().reach ?? 3)) return false;
    bot.pathfinder.setGoal(null);
    const started = Date.now();
    let overAt = 0;
    let steps = 0;
    try {
      while (!token.cancelled && Date.now() - started < 1_600) {
        if (shooter.isValid === false || this.dying.has(shooter)) break;
        const d = bot.entity.position.distanceTo(shooter.position);
        if (isDrawing(shooter, bot.version)) overAt = 0;
        else overAt ||= Date.now();
        if (d < 4 || (overAt && Date.now() - overAt > 60 + d * 32)) break;
        if (inMeleeRange(bot, wanted, this.cfg().reach ?? 3)) break;
        const way = ways()[side]!;
        if (bot.entity.onGround && !free(way)) break;
        // straight at a run, which is twice as fast as going sideways
        const turn = Math.atan2(-way.x, -way.z) - bot.entity.yaw;
        const off = Math.atan2(Math.sin(turn), Math.cos(turn));
        void bot.look(bot.entity.yaw + Math.max(-1, Math.min(1, off)), 0, true);
        bot.setControlState("forward", Math.abs(off) < 1.2);
        bot.setControlState("sprint", Math.abs(off) < 1.2);
        steps++;
        await sleep(50);
      }
    } finally {
      for (const key of ["forward", "sprint"] as const) bot.setControlState(key, false);
      this.dodgeSide = side;
    }
    // no step, no time gone: the caller must not simply ask again
    return steps > 0;
  }

  /**
   * Straight after a player over open ground. A way ends where they were when it was made, and at the end of each
   * the bot stood for a moment: it never caught up with somebody who went on. False: no step was made.
   */
  private async runAfter(e: Entity, reach: number, token: TaskToken, better?: () => boolean): Promise<boolean> {
    const bot = this.requireBot();
    const at = (x: number, y: number, z: number) => bot.blockAt(new Vec3(x, y, z), false);
    const line = () => {
      const { x, y, z } = bot.entity.position;
      const [dx, dz] = [e.position.x - x, e.position.z - z];
      const apart = Math.hypot(dx, dz);
      return { apart, up: e.position.y - y, ux: dx / (apart || 1), uz: dz / (apart || 1) };
    };
    const open = ({ apart, up, ux, uz }: ReturnType<typeof line>) =>
      apart < 16 && Math.abs(up) < 1.3 && !(bot.entity as unknown as { isInWater?: boolean }).isInWater && (!bot.entity.onGround || safeStep(at, bot.entity.position, ux, uz, Math.min(2.4, Math.max(0.6, apart))));
    if (!bot.entity.onGround || !open(line()) || !hasLineOfSight(bot, e)) return false;
    bot.pathfinder.setGoal(null);
    const epoch = this.instance.controlEpoch;
    const started = Date.now();
    let from = bot.entity.position.clone();
    let checkedAt = started;
    let last = e.position.clone();
    try {
      while (!token.cancelled && !this.deadPaused && this.instance.controlEpoch === epoch && Date.now() - started < 5_000) {
        const way = line();
        if (e.isValid === false || inMeleeRange(bot, e, reach) || !open(way) || isSwelling(e, bot.version)) break;
        if (wasTeleported(e.position.distanceTo(last), 50)) break;
        last = e.position.clone();
        if (Date.now() - checkedAt >= 250) {
          checkedAt = Date.now();
          // against a corner beside the line
          if (bot.entity.position.distanceTo(from) < 0.4) break;
          from = bot.entity.position.clone();
          if (better?.() || !hasLineOfSight(bot, e) || this.mustBlock(e) || this.aboutToShoot() || this.chooseSwingTarget(e) !== e) break;
        }
        const aim = bestAim(bot.entity.position.offset(0, 1.62, 0), e).minus(bot.entity.position.offset(0, 1.62, 0));
        const turn = Math.atan2(-aim.x, -aim.z) - bot.entity.yaw;
        const off = Math.atan2(Math.sin(turn), Math.cos(turn));
        void bot.look(bot.entity.yaw + Math.max(-0.7, Math.min(0.7, off)), Math.atan2(aim.y, Math.hypot(aim.x, aim.z)), true);
        bot.setControlState("forward", Math.abs(off) < 1);
        bot.setControlState("sprint", Math.abs(off) < 1);
        await sleep(50);
      }
    } finally {
      for (const key of ["forward", "sprint"] as const) bot.setControlState(key, false);
    }
    return true;
  }

  /** Behind the shield, facing it, until the arrow is over or the fuse is out. */
  private async block(e: Entity, token: TaskToken): Promise<void> {
    const bot = this.requireBot();
    for (const key of ["forward", "back", "sprint", "jump", "left", "right"] as const) bot.setControlState(key, false);
    const threat = () => (isCreeper(e) ? isSwelling(e, bot.version) : isDrawing(e, bot.version));
    const started = Date.now();
    let overAt = 0;
    bot.activateItem(true);
    try {
      while (!token.cancelled && Date.now() - started < 2_500) {
        if (e.isValid === false || this.dying.has(e)) break;
        if (threat()) overAt = 0;
        else overAt ||= Date.now();
        const flight = isCreeper(e) ? 0 : 100 + bot.entity.position.distanceTo(e.position) * 32;
        if (overAt && Date.now() - overAt > flight) break;
        await stepLookAtEntity(bot, e, 40);
        await sleep(50);
      }
    } finally {
      bot.deactivateItem();
      this.drawnAt.delete(e.id);
    }
    await sleep(60);
  }

  private bowReady(): boolean {
    const bot = this.bot;
    if (!bot) return false;
    const names = new Set(bot.inventory.items().map((i) => i.name));
    return names.has("bow") && !this.instance.config.inventory.bannedItems.includes("bow") && [...names].some((n) => n === "arrow" || n === "spectral_arrow" || n === "tipped_arrow");
  }

  /** One arrow. False when there is no shot from here. */
  private async shoot(e: Entity, token: TaskToken): Promise<boolean> {
    const bot = this.requireBot();
    const bow = bot.inventory.items().find((i) => i.name === "bow");
    if (!bow || !hasLineOfSight(bot, e) || !aimBow(eyePos(bot), e, { x: 0, y: 0, z: 0 })) return false;
    if (bot.heldItem?.name !== "bow") await bot.equip(bow, "hand");
    bot.pathfinder?.setGoal(null);
    for (const key of ["forward", "back", "sprint", "jump"] as const) bot.setControlState(key, false);
    const started = Date.now();
    let last = { at: started, pos: e.position.clone() };
    const speed = { x: 0, y: 0, z: 0 };
    bot.activateItem();
    try {
      while (!token.cancelled && Date.now() - started < 2_000) {
        await sleep(50);
        if (e.isValid === false || this.dying.has(e) || isSwelling(e, bot.version)) break;
        const now = Date.now();
        if (now - last.at >= 200) {
          const ticks = (now - last.at) / 50;
          for (const k of ["x", "y", "z"] as const) speed[k] = (speed[k] + (e.position[k] - last.pos[k]) / ticks) / 2;
          last = { at: now, pos: e.position.clone() };
        }
        const aim = aimBow(eyePos(bot), e, speed);
        if (!aim) break;
        await bot.look(aim.yaw, aim.pitch, true);
        if (now - started >= 1_100) break;
      }
    } finally {
      bot.deactivateItem();
    }
    await sleep(120);
    return true;
  }

  /** The things that come before walking up and hitting. True when this turn is used up. */
  private async useShieldOrBow(e: Entity, token: TaskToken): Promise<boolean> {
    const bot = this.requireBot();
    if (!isSwelling(e, bot.version)) {
      const lit = Object.values(bot.entities).find((x) => x && x !== e && isCreeper(x) && !this.dying.has(x) && isSwelling(x, bot.version) && bot.entity.position.distanceTo(x.position) < 5);
      if (lit) e = lit;
    }
    if (isSwelling(e, bot.version) && bot.entity.position.distanceTo(e.position) < 7.5) {
      if (this.hasShield()) await this.block(e, token);
      else await this.runFromFuse(e, token);
      return true;
    }
    if (this.mustBlock(e)) {
      await this.block(e, token);
      return true;
    }
    if (inMeleeRange(bot, e, this.cfg().reach ?? 3) || !this.bowReady()) return false;
    if (!isFlier(e) && !this.isTargetTemporarilyUnreachable(e)) return false;
    return this.shoot(e, token);
  }

  private async runFromFuse(e: Entity, token: TaskToken): Promise<void> {
    const bot = this.requireBot();
    ensureMovement(this.instance, { mode: "goto", allowSprintNow: true, parkour: false, canDig: false, canOpenDoors: true, allowPlace: false });
    const goal = new GoalAway([e.position.clone()], 9);
    bot.pathfinder.setGoal(goal as never);
    const started = Date.now();
    while (!token.cancelled && e.isValid !== false && isSwelling(e, bot.version) && Date.now() - started < 2_500) await sleep(50);
    if (bot.pathfinder.goal === (goal as never)) bot.pathfinder.setGoal(null);
  }

  private skippedHostiles(radius: number): number {
    const bot = this.requireBot();
    return Object.values(bot.entities).filter(
      (e) => e && e !== bot.entity && !this.dying.has(e) && isHostileMob(String(e.name ?? e.displayName ?? "")) && bot.entity.position.distanceTo(e.position) <= radius && this.isTargetTemporarilyUnreachable(e)
    ).length;
  }

  private async runLootDeath(d: DeathRecord, token: TaskToken, report: ProgressFn) {
    const bot = this.requireBot();
    if (this.instance.runtime.dimension !== d.dimension) {
      throw new Error(`Death is in ${d.dimension} dimension, bot is in ${this.instance.runtime.dimension} — change dimension first`);
    }
    report({ done: 0, total: 1, label: "going to death point" });
    await runGoto(this.instance, d.x, d.y, d.z, 2, token, report);
    // things fly some blocks when a player dies
    await sleep(400);
    const got = await runSmartCollectDrops(this.instance, undefined, 12, token, (p) => report({ done: 0, total: 1, label: p.label ?? "picking up" }));
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");
    this.log().info(got ? `Picked up ${got} stack(s) at the death point` : "Nothing left at the death point");
    report({ done: 1, total: 1, label: "loot denemesi bitti" });
  }

  // ---- defense / death ------------------------------------------------------

  private onHealthChange() {
    const bot = this.bot;
    if (!bot || this.instance.status !== "online") return;
    const hp = bot.health ?? 20;

    // death event gecikebilir — can 0'da hemen pathfinder/koruma dondur
    if (hp <= 0) {
      this.lastHealth = 0;
      if (!this.deadPaused) this.onDeath();
      else this.clearPathfinder();
      return;
    }

    if (this.deadPaused) return;
    const dropped = hp < this.lastHealth - 0.05;
    this.lastHealth = hp;

    if (!dropped) return;

    // who did it, and what to do about it: onBlow
    if (hp > (this.cfg().fleeAtHealth ?? 6) || this.mode === "fleeing") return;
    if (this.cfg().defendMode === "off" && this.mode !== "attacking" && this.mode !== "defending") return;
    // hunger, a fall or a fire is nothing to run from
    if (!this.enemiesNear(FLEE_FAR, this.activeTargetLabel ?? undefined).length) return;
    const types = this.instance.tasks.queueSummaries.map((t) => t.type);
    if (types.includes("flee") || this.instance.tasks.currentSummary?.type === "flee") return;
    this.log().warn(`Health ${hp} ≤ flee threshold — fleeing instead of defending`);
    this.enqueueFlee();
  }

  /** guard: for somebody else. Then the target is chosen anew all the time, by who is worst for them. */
  private async runDefend(initial: Entity, label: string, token: TaskToken, report: ProgressFn, guard = false) {
    // kısa tepki — 300ms+ beklerken zombi vuruyor; öz savunmada hızlı ol
    const react = Math.min(120, randomReactionMs(this.cfg()));
    await sleep(react);
    if (token.cancelled) throw new Error(token.reason ?? "cancelled");

    this.setMode("defending", label);
    await this.equipBestWeapon(true);

    const chase = this.chaseRange();
    const t0 = Date.now();
    let targetId: number | null = typeof initial?.id === "number" ? initial.id : null;
    let lostSince: number | null = null;
    let hits = 0;
    let lastWeaponCheck = 0;
    let lastSeenPos: Vec3 | null = initial?.position?.clone?.() ?? null;
    let lastSeenAt = t0;

    try {
      while (!token.cancelled && Date.now() - t0 < 120_000) {
        if ((this.bot?.health ?? 20) <= (this.cfg().fleeAtHealth ?? 6)) {
          this.enqueueFlee(label);
          throw new Error("Can kritik");
        }

        const bot = this.requireBot();
        if (!bot.entity) break;

        // su/build koruması el değiştirebilir — periyodik silah
        if (Date.now() - lastWeaponCheck > 400) {
          lastWeaponCheck = Date.now();
          await this.ensureCombatWeapon();
        }

        // the same one while it lives; then the next one, without going home in between
        const mine = targetId == null ? null : bot.entities[targetId];
        const alive = mine && mine.isValid !== false && !this.dying.has(mine) && !this.isTargetTemporarilyUnreachable(mine) ? mine : null;
        const mode = this.cfg().defendMode;
        const entity: Entity | null = guard
          ? (this.wardThreat(alive)?.e ?? null)
          : (alive ?? (isPlayerEntity(initial) ? this.findNearestByLabel(label, chase) : null) ?? this.pickSelfGuardTarget(mode === "off" ? "all" : mode, Math.min(chase, Math.max(4, this.cfg().defendRange ?? 12))));

        if (!entity || entity.isValid === false) {
          if (lostSince == null) lostSince = Date.now();
          if (Date.now() - lostSince > 400) {
            if (!hits) this.log().info("Attacker disappeared — defense ended", label);
            break;
          }
          report({ done: 0, total: 1, label: `savun ${label} · searching` });
          await sleep(100);
          continue;
        }
        lostSince = null;
        if (entity.id !== targetId) {
          targetId = entity.id;
          lastSeenPos = null;
          label = labelEntity(entity);
          this.setMode("defending", label);
        }

        const dist = bot.entity.position.distanceTo(entity.position);
        if (lastSeenPos && wasTeleported(entity.position.distanceTo(lastSeenPos), Date.now() - lastSeenAt)) {
          this.log().info("Target teleported — defense dropped", `${label} jump ${entity.position.distanceTo(lastSeenPos).toFixed(1)}m`);
          this.markTargetUnreachable(entity, "teleported", 8_000);
          break;
        }
        lastSeenPos = entity.position.clone();
        lastSeenAt = Date.now();
        if (dist > chase) {
          this.log().info("Attacker left range — chase abandoned", `${dist.toFixed(1)}>${chase}`);
          break;
        }
        if (!guard && !hasLineOfSight(bot, entity)) {
          const vantage = this.findCombatVantagePoint(entity, 5);
          if (!vantage) {
            this.markTargetUnreachable(entity, "no line of sight", 4_000);
            this.log().info("Target not visible — defense dropped", label);
            break;
          }
        }
        report({
          done: hits,
          total: Math.max(hits + 1, 1),
          label: `savun ${labelEntity(entity)} · ${dist.toFixed(1)}m${hits ? ` · ${hits} hit` : ""}`
        });

        if (entity.health !== undefined && entity.health <= 0) {
          this.dying.add(entity);
          continue;
        }

        const reach = this.cfg().reach ?? 3;
        const swingAt = this.chooseSwingTarget(entity);
        const primaryInRange = inMeleeRange(bot, entity, reach);
        const swingInRange = inMeleeRange(bot, swingAt, reach);

        if (await this.useShieldOrBow(entity, token)) continue;
        // on the way there somebody may come who is worse
        const better = guard
          ? () => {
              const next = this.wardThreat(entity);
              return next !== null && next.e !== entity;
            }
          : undefined;

        if (!primaryInRange && !swingInRange && !(swingAt === entity && canPress(bot, entity))) {
          await this.approachEntity(entity, Math.max(1.15, reach - 0.7), token, better);
          continue;
        }
        if (!swingInRange && !canPress(bot, swingAt)) {
          await this.approachEntity(entity, Math.max(1.15, reach - 0.7), token, better);
          continue;
        }

        await this.ensureCombatWeapon();
        const res = await tryRealisticAttack(bot, swingAt, this.cfg(), this.lastSwing, token, () => this.crowd(swingAt));
        if (res.ok) {
          hits += 1;
          if (guard) this.threats?.draw(swingAt);
          const isCleave = swingAt !== entity && swingAt.id !== entity.id;
          if (isCleave) {
            report({
              done: hits,
              total: hits + 1,
              label: `cleave ${labelEntity(swingAt)} · main ${labelEntity(entity)} · ${hits} hit`
            });
          }
        } else if (res.reason === "range" || res.reason === "los") {
          await this.approachEntity(entity, Math.max(1.15, reach - 0.7), token, better);
        } else if (res.reason === "cancelled") {
          throw new Error(res.detail ?? token.reason ?? "cancelled");
        }

        await sleep(50);
      }

      if (token.cancelled) throw new Error(token.reason ?? "cancelled");
      if (hits > 0) this.log().info(`Defense ended: ${label}`, `${hits} hits`);
    } finally {
      this.clearPathfinder();
      this.restoreCompanionMode();
    }
  }

  private onDeath() {
    // çift tetik (health=0 + death event) safe
    if (this.deadPaused && this.lastDeath && Date.now() - this.lastDeath.ts < 2000) {
      this.clearPathfinder();
      return;
    }

    const pos = this.instance.runtime.position;
    const dimension = this.instance.runtime.dimension;
    const ts = Date.now();
    this.lastDeath = {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      dimension,
      ts,
      lootUntil: ts + DEATH_LOOT_MS
    };

    // koruma/takip pathfinder'ı öldükten sonra kilitliyor — dondur, ayarları sakla
    this.deadPaused = true;
    this.stopProtectLoop();
    // selfGuardTimer tick deadPaused ile no-op; pathfinder yine temizle
    for (const t of ["follow", "attack", "defend", "clear-mobs", "flee"] as const) {
      this.cancelTasksOfType(t);
    }
    // aktif hareket görevi de (goto / goto-player vb.) pathfinder tutmasın
    const cur = this.instance.tasks.currentSummary;
    if (
      cur &&
      ["follow", "attack", "defend", "clear-mobs", "flee", "goto", "goto-player", "move"].includes(cur.type)
    ) {
      this.instance.tasks.cancel(cur.id, "death — movement stopped");
    }
    this.clearPathfinder();
    // pathfinder async dropmasın diye bir kez daha
    setTimeout(() => this.clearPathfinder(), 50);
    setTimeout(() => this.clearPathfinder(), 250);
    this.setMode("idle", null);

    this.log().warn(
      "Bot died — death position saved",
      `${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)} (${dimension}) · loot ~5 min · protect/follow paused until respawn`
    );
    this.instance.emit("deathAt", {
      botId: this.instance.config.id,
      username: this.instance.config.username,
      serverId: this.instance.config.serverId,
      x: this.lastDeath.x,
      y: this.lastDeath.y,
      z: this.lastDeath.z,
      dimension: this.lastDeath.dimension,
      ts: this.lastDeath.ts,
      lootUntil: this.lastDeath.lootUntil
    });
    this.emitCombat();
  }

  // ---- helpers --------------------------------------------------------------

  /**
   * Ana target dışındaki, menzildeki tehdit (cleave).
   * Mob: hostile · Oyuncu: bize hasar vermiş (recentThreat) ve korunan/WL değil.
   */
  private pickCleaveCandidate(primary: Entity | null): Entity | null {
    const cfg = this.cfg();
    if (!cfg.cleaveNearby) return null;
    const bot = this.bot ?? this.instance.bot;
    if (!bot?.entity) return null;

    const reach = cfg.reach ?? 3;
    const range = Math.min(reach + 0.15, Math.max(1.5, Number(cfg.cleaveRange ?? reach) || reach));
    const allowMobs = cfg.cleaveMobs !== false;
    const allowPlayers = cfg.cleavePlayers !== false;
    const primaryId = primary && typeof primary.id === "number" ? primary.id : null;

    let best: Entity | null = null;
    let bestD = range + 0.001;

    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || this.dying.has(e)) continue;
      if (primaryId != null && e.id === primaryId) continue;
      if (primary && e === primary) continue;
      if (this.isTargetTemporarilyUnreachable(e)) continue;
      if (e.isValid === false) continue;
      if (e.health !== undefined && e.health <= 0) continue;

      let dist: number;
      try {
        dist = bot.entity.position.distanceTo(e.position);
      } catch {
        continue;
      }
      if (dist > range) continue;

      if (isPlayerEntity(e)) {
        // yalnızca bize zarar veren / tehdit kaydı olan oyuncu
        if (!allowPlayers || this.isFriend(e) || !this.threats?.has(e)) continue;
      } else if (this.isEnemyMob(e)) {
        if (!allowMobs) continue;
      } else {
        continue;
      }

      if (dist < bestD) {
        bestD = dist;
        best = e;
      }
    }
    return best;
  }

  /** A mob that can be hit right now, while the one that is wanted cannot. On the way to a player only one that has hit the bot. */
  private mobAtArm(primary: Entity, reach: number): Entity | null {
    const bot = this.requireBot();
    let best: Entity | null = null;
    for (const e of Object.values(bot.entities)) {
      if (!e?.position || e === primary || e === bot.entity || this.dying.has(e) || e.isValid === false || isCreeper(e)) continue;
      const d = bot.entity.position.distanceTo(e.position);
      if (d > reach + 1 || (best && d >= bot.entity.position.distanceTo(best.position))) continue;
      if (!this.isEnemyMob(e) || (isPlayerEntity(primary) && !this.threats?.has(e))) continue;
      if (inMeleeRange(bot, e, reach) && hasLineOfSight(bot, e)) best = e;
    }
    return best;
  }

  /** Where the other mobs stand that could reach the bot. */
  private crowd(target: Entity): Vec3[] {
    const bot = this.bot;
    if (!bot?.entity) return [];
    return Object.values(bot.entities)
      .filter((e) => e?.position && e !== target && e !== bot.entity && bot.entity.position.distanceTo(e.position) < 4 && !this.dying.has(e) && this.isEnemyMob(e))
      .map((e) => e.position);
  }

  /**
   * Ana targete kenetlenme korunur; çok yakın hasar veren / mob varsa cleave seçilir.
   */
  private chooseSwingTarget(primary: Entity): Entity {
    const bot = this.bot ?? this.instance.bot;
    if (!bot?.entity) return primary;
    const reach = this.cfg().reach ?? 3;
    const cleave = this.pickCleaveCandidate(primary);
    if (!cleave) return inMeleeRange(bot, primary, reach) ? primary : (this.mobAtArm(primary, reach) ?? primary);

    const pIn = inMeleeRange(bot, primary, reach);
    const cIn = inMeleeRange(bot, cleave, reach);
    if (!cIn) return primary;
    if (!pIn) return cleave; // main far, hit nearby threat (while approaching)

    let pd: number;
    let cd: number;
    try {
      pd = bot.entity.position.distanceTo(primary.position);
      cd = bot.entity.position.distanceTo(cleave.position);
    } catch {
      return primary;
    }
    // çok yakın ve main kadar yakın / daha yakın → cleave
    if (cd <= 2.35 && cd <= pd + 0.2) return cleave;
    return primary;
  }

  private nearestHostile(radius: number): Entity | null {
    const bot = this.bot;
    if (!bot) return null;
    const archer = this.bowReady();
    let best: Entity | null = null;
    let bestD = radius;
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || e === bot.entity) continue;
      if (this.dying.has(e) || (this.isTargetTemporarilyUnreachable(e) && !archer)) continue;
      if (!isHostileMob(String(e.name ?? e.displayName ?? ""))) continue;
      if (!hasLineOfSight(bot, e)) continue;
      const d = bot.entity.position.distanceTo(e.position);
      if (d <= bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  private nearestPlayerEntity(radius: number): Entity | null {
    const bot = this.bot;
    if (!bot) return null;
    let best: Entity | null = null;
    let bestD = radius;
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || e === bot.entity || !isPlayerEntity(e)) continue;
      if (e.username && e.username === bot.username) continue;
      const d = bot.entity.position.distanceTo(e.position);
      if (d <= bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  private findEntityByLabel(label: string): Entity | null {
    // geriye uyum — en yakını tercih et (ilk rastgele entity değil!)
    return this.findNearestByLabel(label, 64);
  }

  /**
   * Aynı etiketli (zombie / oyuncu adı) en yakın entity.
   * Eski findEntityByLabel ilk map girdisini alıyordu → uzak zombie seçilip
   * "menzilden çıktı" spam'i oluşuyordu.
   */
  private findNearestByLabel(label: string, maxDist: number): Entity | null {
    const bot = this.bot ?? this.instance.bot;
    if (!bot?.entity || !label) return null;
    const want = label.toLowerCase();

    let playerEnt = bot.players[label]?.entity ?? null;
    if (!playerEnt) {
      for (const name of Object.keys(bot.players)) {
        if (name.toLowerCase() === want) {
          playerEnt = bot.players[name]?.entity ?? null;
          break;
        }
      }
    }
    if (playerEnt && !this.isTargetTemporarilyUnreachable(playerEnt)) {
      try {
        const d = bot.entity.position.distanceTo(playerEnt.position);
        if (d <= maxDist) return playerEnt;
      } catch {
        /* */
      }
    }

    let best: Entity | null = null;
    let bestD = maxDist + 0.001;
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || e === bot.entity) continue;
      if (this.isTargetTemporarilyUnreachable(e)) continue;
      if (labelEntity(e).toLowerCase() !== want) continue;
      if (e.isValid === false) continue;
      try {
        const d = bot.entity.position.distanceTo(e.position);
        if (d < bestD) {
          bestD = d;
          best = e;
        }
      } catch {
        /* position yok */
      }
    }
    return best;
  }

  private findCombatVantagePoint(entity: Entity, maxRadius = 7): Vec3 | null {
    const bot = this.requireBot();
    const target = entity.position;
    let bestPos: Vec3 | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let radius = 2; radius <= maxRadius; radius++) {
      const samples = Math.max(12, radius * 8);
      for (let i = 0; i < samples; i++) {
        const angle = (Math.PI * 2 * i) / samples;
        const x = Math.floor(target.x + Math.cos(angle) * radius);
        const z = Math.floor(target.z + Math.sin(angle) * radius);
        for (let dy = -2; dy <= 2; dy++) {
          const feet = new Vec3(x, Math.floor(target.y + dy), z);
          const below = bot.blockAt(feet.offset(0, -1, 0));
          const feetBlock = bot.blockAt(feet);
          const headBlock = bot.blockAt(feet.offset(0, 1, 0));
          if (!below || below.boundingBox === "empty") continue;
          if (feetBlock?.boundingBox !== "empty" || headBlock?.boundingBox !== "empty") continue;
          const eye = feet.offset(0.5, 1.62, 0.5);
          if (!hasLineOfSightFrom(bot, eye, entity)) continue;
          const score = bot.entity.position.distanceTo(feet) + radius * 0.25;
          if (score < bestScore) { bestPos = feet; bestScore = score; }
        }
      }
      if (bestPos) return bestPos;
    }
    return bestPos;
  }

  /** better: somebody else has become more important than this one; the caller chooses again. */
  private async approachEntity(entity: Entity, range: number, token: TaskToken, better?: () => boolean) {
    if (this.deadPaused) return;
    const bot = this.requireBot();
    if ((bot.health ?? 0) <= 0 || !bot.entity) return;
    if (this.isTargetTemporarilyUnreachable(entity)) {
      await sleep(180);
      return;
    }

    const hold = Math.max(0.8, range);
    const hunterCfg = this.cfg().hunter;
    const hunterActive = Boolean(hunterCfg?.enabled);
    const chaseLimit = Math.max(12, hunterActive ? (hunterCfg?.chaseDistance ?? 128) : (Number(this.cfg().chaseDistance) || 24));
    const canDigRoute = hunterActive
      ? Boolean(hunterCfg?.allowBlockBreak)
      : Boolean(this.cfg().allowBlockBreak);
    const canPlaceRoute = hunterActive
      ? Boolean(hunterCfg?.allowBlockPlace)
      : Boolean(this.cfg().allowBlockPlace);
    let tracked: Entity =
      (typeof entity.id === "number" ? bot.entities[entity.id] : undefined) ?? entity;
    let lastBotPos = bot.entity.position.clone();
    let lastTargetPos = tracked.position.clone();
    let lastTargetAt = Date.now();
    let ranAt = 0;
    let bestDistance = bot.entity.position.distanceTo(tracked.position);
    let lastProgressAt = Date.now();
    let routeRetried = false;
    let noPathSince = 0;

    const setFollowGoal = (target: Entity) => {
      try {
        bot.pathfinder.setGoal(new goals.GoalFollow(target, hold), true);
      } catch {
        const p = target.position;
        bot.pathfinder.setGoal(new goals.GoalNear(p.x, p.y, p.z, hold));
      }
    };

    const onPathUpdate = (result: { status?: string }) => {
      const status = String(result?.status ?? "");
      if (status === "noPath" || status === "timeout") {
        if (!noPathSince) noPathSince = Date.now();
      } else if (status === "success") {
        noPathSince = 0;
      }
      // `partial` is in-progress A* (issue #10) — do not treat as a valid path.
    };

    try {
      // Savaş targeti kapalı/yer altında olabilir: pathfinder kontrollü biçimde kazabilir.
      // Blok place kapalı tutulur; rastgele scaffold ile harita bozulmaz.
      ensureMovement(this.instance, {
        mode: "goto",
        allowSprintNow: true,
        parkour: true,
        canDig: canDigRoute,
        canOpenDoors: true,
        allowPlace: canPlaceRoute
      });

      bot.on("path_update", onPathUpdate);
      setFollowGoal(tracked);
      const startedAt = Date.now();
      let lookedAt = 0;
      const approachEpoch = this.instance.controlEpoch;

      while (!isTokenAborted(token) && !this.deadPaused && this.instance.controlEpoch === approachEpoch && Date.now() - startedAt < 15_000) {
        if ((bot.health ?? 0) <= 0 || !bot.entity) break;

        const live = typeof entity.id === "number" ? bot.entities[entity.id] : tracked;
        if (!live || live.isValid === false) break;

        const now = Date.now();
        const dist = bot.entity.position.distanceTo(live.position);
        const targetJump = live.position.distanceTo(lastTargetPos);

        // Admin TP: drop immediately. Do not wait for chaseLimit — GoalFollow would path 1000m.
        if (wasTeleported(targetJump, now - lastTargetAt)) {
          this.markTargetUnreachable(live, "target teleported (" + targetJump.toFixed(1) + " blocks)", 8_000);
          break;
        }
        if (dist > chaseLimit) {
          this.markTargetUnreachable(live, "outside chase limit (" + dist.toFixed(1) + ">" + chaseLimit + ")", 8_000);
          break;
        }
        if (live !== tracked) {
          tracked = live;
          setFollowGoal(tracked);
        }
        if (!better && !hasLineOfSight(bot, live) && !canDigRoute) {
          const vantage = this.findCombatVantagePoint(live, 5);
          if (!vantage) {
            this.markTargetUnreachable(live, "no line of sight", 4_000);
            break;
          }
        }

        const reach = this.cfg().reach ?? 3;
        if (isSwelling(live, bot.version)) break; // the caller gets out of its way
        if (now - lookedAt >= 200) {
          lookedAt = now;
          if (better?.()) break;
          // one that hits the bot on its way is answered, not carried along
          const near = this.chooseSwingTarget(live);
          if (near !== live && hasLineOfSight(bot, near)) break;
        }
        if (this.mustBlock(live)) {
          bot.pathfinder.setGoal(null);
          await this.block(live, token);
          lastProgressAt = Date.now();
          setFollowGoal(live);
          continue;
        }
        const archer = this.aboutToShoot();
        if (archer && (await this.sidestep(archer, live, token))) {
          lastProgressAt = Date.now();
          setFollowGoal(live);
          continue;
        }
        if (inMeleeRange(bot, live, reach)) {
          if (hasLineOfSight(bot, live)) {
            this.clearTargetUnreachable(live);
            break;
          }
          const vantage = this.findCombatVantagePoint(live);
          if (vantage) {
            ensureMovement(this.instance, { mode: "goto", allowSprintNow: true, parkour: true, canDig: canDigRoute, canOpenDoors: true, allowPlace: canPlaceRoute });
            bot.pathfinder.setGoal(new goals.GoalNear(vantage.x, vantage.y, vantage.z, 1), true);
            lastProgressAt = now;
            noPathSince = 0;
            await sleep(150);
            continue;
          }
        }

        const moved = bot.entity.position.distanceTo(lastBotPos);
        const improved = bestDistance - dist;
        if (moved > 0.35 || improved > 0.45) {
          lastBotPos = bot.entity.position.clone();
          bestDistance = Math.min(bestDistance, dist);
          lastProgressAt = now;
          routeRetried = false;
          if (noPathSince && now - noPathSince < 800) noPathSince = 0;
        }

        const stalledFor = now - lastProgressAt;
        const noPathFor = noPathSince ? now - noPathSince : 0;

        // no way over there, and a bow at hand: that is the way
        if ((noPathFor >= 900 || stalledFor >= 1_200) && this.bowReady() && hasLineOfSight(bot, live) && bot.entity.position.distanceTo(live.position) < 40) {
          this.markTargetUnreachable(live, "no way there, using the bow", 10_000);
          break;
        }
        if (!routeRetried && (stalledFor >= APPROACH_STALL_RETRY_MS || noPathFor >= 1_500)) {
          if (await tryPassNearbyDoor(this.instance)) {
            ensureMovement(this.instance, { mode: "goto", allowSprintNow: true, parkour: true, canDig: canDigRoute, canOpenDoors: true, allowPlace: canPlaceRoute });
            setFollowGoal(live);
            lastProgressAt = now;
            noPathSince = 0;
            await sleep(220);
            continue;
          }
          routeRetried = true;
          lastProgressAt = now;
          noPathSince = 0;
          ensureMovement(this.instance, {
            mode: "goto",
            allowSprintNow: true,
            parkour: true,
            canDig: canDigRoute,
            canOpenDoors: true,
            allowPlace: canPlaceRoute
          });
          setFollowGoal(live);
          this.log().debug("Combat path recalculated", labelEntity(live));
        } else if (stalledFor >= APPROACH_STALL_ABORT_MS || noPathFor >= 4_000) {
          this.markTargetUnreachable(
            live,
            noPathFor >= 4_000 ? "safe path not found" : "no progress / cannot break block"
          );
          break;
        }

        // Aktif rota boyunca yaw pathfinder'a aittir. Yalnızca gerçekten durunca bak.
        try {
          const pf = bot.pathfinder as unknown as { isMoving?(): boolean };
          const vx = bot.entity.velocity?.x ?? 0;
          const vz = bot.entity.velocity?.z ?? 0;
          if (pf.isMoving?.() === false && Math.hypot(vx, vz) < 0.03 && bot.entity.onGround) {
            await stepLookAtEntity(bot, live, this.cfg().turnSpeedDegPerTick ?? 24);
          }
        } catch {
          /* bakış zorunlu değil */
        }

        if (isPlayerEntity(live) && now - ranAt > 1_000 && (await this.runAfter(live, reach, token, better))) {
          lastProgressAt = ranAt = Date.now();
          if (!inMeleeRange(bot, live, reach)) setFollowGoal(live);
          else ranAt = 0;
          noPathSince = 0;
        }
        lastTargetPos = live.position.clone();
        lastTargetAt = Date.now();
        await sleep(inMeleeRange(bot, live, reach) ? 0 : 80);
      }
    } catch (error) {
      this.log().debug("Approach failed", error instanceof Error ? error.message : String(error));
      if (tracked?.isValid !== false) this.markTargetUnreachable(tracked, "pathfinder error", 6_000);
    } finally {
      try {
        bot.removeListener("path_update", onPathUpdate);
      } catch {
        /* */
      }
      try {
        bot.pathfinder.setGoal(null);
      } catch {
        /* */
      }
      // Eski pathfinder kontrol paketleri boşalsın; sonraki hit bakışıyla çakışmasın.
      await sleep(60);
    }
  }

private async fleeFrom(from: { x: number; y: number; z: number }, dist: number, token: TaskToken) {
    const bot = this.requireBot();
    const pos = bot.entity.position;
    const dx = pos.x - from.x;
    const dz = pos.z - from.z;
    const len = Math.sqrt(dx * dx + dz * dz) || 1;
    const tx = pos.x + (dx / len) * dist;
    const tz = pos.z + (dz / len) * dist;
    const ty = pos.y;
    try {
      await runGoto(this.instance, tx, ty, tz, 2, token, () => {});
    } catch {
      /* path fail — still ok for flee attempt */
    }
  }

  /**
   * Dövüşte mutlaka silah/balta (veya en iyi yedek).
   * Toprak/kova/yemek elde kalmasın — su/build koruması el değiştirebilir.
   */
  async equipBestWeapon(force = false): Promise<void> {
    const bot = this.bot ?? this.instance.bot;
    if (!bot) return;
    this.bot = bot;
    await this.ensureOffhand();
    const banned = this.instance.config.inventory.bannedItems;
    const items = bot.inventory.items();
    const names = items.map((i) => i.name);
    const best = pickBestWeaponName(names, banned);
    const held = bot.heldItem?.name;

    // zaten en iyi silah
    if (best && held === best && !force) return;

    // elde silah var ve en iyisi yoksa (veya sadece alet) — silah tercih
    if (!best) {
      // silah/alet yok — en azından blok drop (yumruk)
      if (held && isBadCombatHeld(held) && !isMeleeWeapon(held)) {
        try {
          await bot.unequip("hand");
          this.log().info("Combat: hand emptied (no weapon, dropped block/dirt)");
        } catch {
          /* */
        }
      }
      return;
    }

    if (banned.includes(best)) {
      this.log().warn(`Best weapon is on the banned list: ${best}`);
      return;
    }

    // elde zaten silah ve best alet yedekse — kılıç tercih et (best zaten en yüksek skor)
    if (held === best) return;

    const item = items.find((i) => i.name === best);
    if (!item) return;

    for (let tryN = 0; tryN < 3; tryN++) {
      try {
        await bot.equip(item, "hand");
        await sleep(30);
        if (bot.heldItem?.name === best) {
          if (tryN > 0 || force || isBadCombatHeld(held)) {
            this.log().info(`Combat weapon: ${best}`, held && held !== best ? `previous: ${held}` : undefined);
          }
          return;
        }
      } catch (e) {
        this.log().debug("Weapon equip attempt", e instanceof Error ? e.message : String(e));
        await sleep(40);
      }
    }
    this.log().warn("Could not equip weapon", `${best} · held: ${bot.heldItem?.name ?? "empty"}`);
  }

  /** Saldırı öncesi: kötü elde silah yoksa zorla kuşan */
  private async ensureCombatWeapon(): Promise<void> {
    const bot = this.bot ?? this.instance.bot;
    if (!bot) return;
    const held = bot.heldItem?.name;
    if (held && isMeleeWeapon(held)) return;
    await this.equipBestWeapon(true);
  }

  private requireBot(): Bot {
    const bot = this.bot ?? this.instance.bot;
    if (!bot || this.instance.status !== "online") throw new Error("Bot offline — combat unavailable");
    this.bot = bot;
    return bot;
  }
}

// caya-rubberband-fix-v1: pathfinder durduktan sonra bakış sistemine safe devir.
const caya_rubberband_fix_v1_combat = true;
async function waitForPathfinderIdle(bot: Bot, token: TaskToken, maxMs = 180): Promise<void> {
  const until = Date.now() + Math.max(40, maxMs);
  while (!token.cancelled && Date.now() < until) {
    try {
      const pf = bot.pathfinder as unknown as { isMoving?(): boolean };
      const vx = bot.entity?.velocity?.x ?? 0;
      const vz = bot.entity?.velocity?.z ?? 0;
      if (pf.isMoving?.() === false && Math.hypot(vx, vz) < 0.03) return;
    } catch {
      return;
    }
    await sleep(20);
  }
}

function labelEntity(e: Entity): string {
  if (e.username) return e.username;
  const n = String(e.name ?? e.displayName ?? "entity").replace(/^minecraft:/, "");
  return n;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export { pickBestWeaponName, weaponScore, cooldownMsForWeapon } from "./weapons";
export { isHostileMob } from "./mobs";
export { tryRealisticAttack, hasLineOfSight, inMeleeRange } from "./realism";
