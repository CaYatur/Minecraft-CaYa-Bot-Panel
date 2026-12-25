import type { Bot } from "mineflayer";
import type { BotInstance } from "../../core/BotInstance";
import { takeHand } from "../../core/hand";
import { isAirborne, isParkourLocked, whenGrounded } from "../movement/parkour";
import { PRIORITY, type ProgressFn, type TaskToken } from "../../core/TaskQueue";
import { BucketScoopService } from "./bucketScoop";
import { FallGuardService, type FallGuardState } from "./fallGuard";
import { runCook } from "./cook";
import { foodScore, isFood } from "./foods";
import { HazardGuardService, type HazardGuardState } from "./hazardGuard";
import { runHunt } from "./hunt";
import { WaterGuardService, type WaterGuardState } from "./waterGuard";

/**
 * Survival brain (Faz 7): auto-eat, hunt nearby animals, simple furnace cook.
 * FallGuard: düşüş MLG · WaterGuard: boğulmama · HazardGuard: fire/lava · BucketScoop: boş kova doldur.
 */
export class SurvivalService {
  private bot: Bot | null = null;
  private eating = false;
  private eatOnLanding = false;
  private lastEatAt = 0;
  private healthHook: (() => void) | null = null;
  private lastSwing = { t: 0 };
  readonly fallGuard: FallGuardService;
  readonly waterGuard: WaterGuardService;
  readonly hazardGuard: HazardGuardService;
  readonly bucketScoop: BucketScoopService;

  constructor(private readonly instance: BotInstance) {
    this.fallGuard = new FallGuardService(instance);
    this.waterGuard = new WaterGuardService(instance);
    this.hazardGuard = new HazardGuardService(instance);
    this.bucketScoop = new BucketScoopService(instance);
  }

  attach(bot: Bot) {
    this.detach();
    this.bot = bot;
    this.eatOnLanding = false;
    this.healthHook = () => void this.maybeAutoEat();
    bot.on("health", this.healthHook);
    this.fallGuard.attach(bot);
    this.waterGuard.attach(bot);
    this.hazardGuard.attach(bot);
    this.bucketScoop.attach(bot);
  }

  detach() {
    this.bucketScoop.detach();
    this.hazardGuard.detach();
    this.waterGuard.detach();
    this.fallGuard.detach();
    if (this.bot && this.healthHook) this.bot.removeListener("health", this.healthHook);
    this.healthHook = null;
    this.bot = null;
  }

  getFallGuardState(): FallGuardState {
    return this.fallGuard.getState();
  }

  getWaterGuardState(): WaterGuardState {
    return this.waterGuard.getState();
  }

  getHazardGuardState(): HazardGuardState {
    return this.hazardGuard.getState();
  }

  private cfg() {
    return this.instance.config.survival;
  }

  private log() {
    return this.instance.getLogger();
  }

  private banned() {
    return this.instance.config.inventory.bannedItems;
  }

  async maybeAutoEat(): Promise<boolean> {
    if (!this.cfg().autoEat) return false;
    const bot = this.bot;
    if (!bot || this.instance.status !== "online" || this.eating) return false;

    const food = bot.food ?? 20;
    const health = bot.health ?? 20;
    const threshold = this.cfg().eatAtFood ?? 14;
    const combatBusy = this.instance.combat.getRuntime().fighting;

    // tok — yeme dene (spam "Food is full" engeli)
    if (food >= 20) return false;
    // combatte: sadece can kritikse ye (silahı kaptırmasın)
    if (combatBusy && (health > 8 || this.instance.combat.enemyWithin(8))) return false;
    // below 18 nothing heals: a hurt bot eats before the next fight, not during it
    const wounded = health <= 13 && food < 18;
    if (food > threshold && !wounded && !(combatBusy && health <= 8)) return false;
    if (Date.now() - this.lastEatAt < 2500) return false;
    // eating slows a player down in the air as well: a jump under way falls short
    if (isParkourLocked(bot) || isAirborne(bot)) {
      if (this.eatOnLanding) return false;
      this.eatOnLanding = true;
      whenGrounded(bot, () => {
        this.eatOnLanding = false;
        void this.maybeAutoEat();
      });
      return false;
    }

    return this.eatBest();
  }

  async eatBest(): Promise<boolean> {
    const bot = this.bot ?? this.instance.bot;
    if (!bot || this.instance.status !== "online") return false;

    // Minecraft food 20 = tok; consume "Food is full" atar
    const foodLevel = bot.food ?? 20;
    if (foodLevel >= 20) {
      this.lastEatAt = Date.now();
      return false;
    }

    const blacklist = this.cfg().foodBlacklist ?? [];
    const banned = this.banned();

    const best = () =>
      bot.inventory
        .items()
        .filter((i) => isFood(i.name) && !blacklist.includes(i.name) && !banned.includes(i.name))
        .sort((a, b) => foodScore(b.name) - foodScore(a.name))[0];

    if (!best()) {
      this.log().debug("Yenilecek yiyecek yok");
      return false;
    }

    this.eating = true;
    // a block may be on its way to its place just now, and the next one waits until the bot has eaten
    const done = await takeHand(bot, "eat");
    try {
      const item = best();
      if (!done || !item) {
        this.log().debug("Eating skipped", "the hand is busy");
        return false;
      }
      await bot.equip(item, "hand");
      await bot.consume();
      this.lastEatAt = Date.now();
      this.log().success(`Yendi: ${item.displayName ?? item.name}`);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.lastEatAt = Date.now();
      // tok spam'i log boğmasın
      if (/food is full|not hungry|cannot eat/i.test(msg)) {
        this.log().debug("Eating skipped", msg);
      } else {
        this.log().warn("Yeme failed", msg);
      }
      return false;
    } finally {
      done?.();
      this.eating = false;
    }
  }

  enqueueEatNow() {
    return this.instance.tasks.enqueue(
      { type: "eat", label: "eat now", priority: PRIORITY.SURVIVAL, params: {}, requeueOnPreempt: false },
      () => async (token, report) => {
        report({ done: 0, total: 1, label: "yeniyor…" });
        const ok = await this.eatBest();
        if (token.cancelled) throw new Error(token.reason ?? "cancelled");
        if (!ok) throw new Error("No suitable food (blacklist/banned/empty)");
        report({ done: 1, total: 1, label: "yendi" });
      }
    );
  }

  enqueueHunt(radius = 32) {
    const r = Math.max(8, Math.min(64, Math.floor(radius)));
    return this.instance.tasks.enqueue(
      { type: "hunt", label: `avlan (r=${r})`, priority: PRIORITY.AUTO, params: { radius: r }, requeueOnPreempt: true },
      () => (token, report) => this.runHunt(r, token, report)
    );
  }

  enqueueCook() {
    return this.instance.tasks.enqueue(
      { type: "cook", label: "cook raw meat", priority: PRIORITY.AUTO, params: {}, requeueOnPreempt: true },
      () => (token, report) => this.runCook(token, report)
    );
  }

  enqueueAcquireFood() {
    return this.instance.tasks.enqueue(
      { type: "acquire-food", label: "yemek edin", priority: PRIORITY.AUTO, params: {}, requeueOnPreempt: true },
      () => async (token, report) => {
        report({ done: 0, total: 3, label: "avlan…" });
        await this.runHunt(40, token, report);
        if (token.cancelled) throw new Error(token.reason ?? "cancelled");
        report({ done: 1, total: 3, label: "cooking…" });
        try {
          await this.runCook(token, report);
        } catch {
          this.log().info("Cooking skipped or no furnace — mmainging with raw meat");
        }
        report({ done: 2, total: 3, label: "ye…" });
        await this.eatBest();
        report({ done: 3, total: 3, label: "yemek edin bitti" });
      }
    );
  }

  private runHunt(radius: number, token: TaskToken, report: ProgressFn) {
    return runHunt(this.instance, radius, token, report, this.lastSwing);
  }

  runCook(token: TaskToken, report: ProgressFn) {
    return runCook(this.instance, token, report);
  }

  /** low food → queue acquire if idle-ish */
  /** when no food can be found nearby, ask again later and less often (15 s → 10 min) */
  private foodRetryAt = 0;
  private foodRetryMs = 15_000;

  tickFoodWatch() {
    const bot = this.bot;
    if (!bot || !this.cfg().autoEat) return;
    void this.maybeAutoEat(); // food that came into the inventory of a hungry bot changes no bar
    const hasFood = bot.inventory.items().some((i) => isFood(i.name) && !(this.cfg().foodBlacklist ?? []).includes(i.name));
    if ((bot.food ?? 20) > 6 || hasFood) {
      this.foodRetryMs = 15_000; // fed again: back to normal
      this.foodRetryAt = 0;
      return;
    }
    const cur = this.instance.tasks.currentSummary;
    if (cur && (cur.type === "acquire-food" || cur.type === "hunt" || cur.type === "cook")) return;
    if (Date.now() < this.foodRetryAt) return;
    this.foodRetryAt = Date.now() + this.foodRetryMs;
    this.foodRetryMs = Math.min(600_000, this.foodRetryMs * 2);
    this.log().info("No food and low hunger — acquire-food task queued");
    try {
      this.enqueueAcquireFood();
    } catch {
      /* queue busy */
    }
  }
}

export { foodScore, isFood, HUNTABLE } from "./foods";
