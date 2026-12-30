import type { Bot } from "mineflayer";
import * as hand from "../../core/hand";
import { rawOf } from "./oldNames";

/** The hand of the bot itself, also where the build sees the bot through a view (see oldNames.ts). */
export const handUser = (bot: Bot) => hand.handUser(rawOf(bot));
export const handFree = (bot: Bot, who: hand.HandUser) => hand.handFree(rawOf(bot), who);
export const takeHand = (bot: Bot, who: hand.HandUser) => hand.takeHand(rawOf(bot), who);
export const withHand = <T>(bot: Bot, who: hand.HandUser, run: () => Promise<T>): Promise<T> => hand.withHand(rawOf(bot), who, run);
