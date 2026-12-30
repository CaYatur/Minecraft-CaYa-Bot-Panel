import type { Waypoint } from "./types";

/** What somebody typed as a place: three numbers, a saved place, or else a player's name. */
export function readPlace(text: string, places: readonly Waypoint[]): Record<string, unknown> | null {
  const wanted = text.trim();
  if (!wanted) return null;
  const numbers = wanted.split(/[\s,;/]+/).map(Number);
  if (numbers.length === 3 && numbers.every(Number.isFinite)) return { type: "goto", x: numbers[0], y: numbers[1], z: numbers[2] };
  const place = places.find((p) => p.name.toLowerCase() === wanted.toLowerCase());
  if (place) return { type: "goto-waypoint", waypointId: place.id };
  return /^[.\w*-]{1,20}$/.test(wanted) && !/^-?\d+$/.test(wanted) ? { type: "goto-player", player: wanted } : null;
}

/** How the bot gets a thing: a tree, a vein, or a block it can dig up. */
export function readGather(item: string, count: number): Record<string, unknown> {
  const name = item.trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_");
  if (name === "log" || /_(log|stem)$/.test(name)) return { type: "collect-wood", count, logType: name === "log" ? undefined : name, countMode: "add" };
  if (/_ore$|^ancient_debris$/.test(name)) return { type: "mine", ore: name.replace(/_ore$/, "").replace(/^deepslate_/, ""), count, mode: "legit", countMode: "add" };
  return { type: "collect-block", item: name, count, countMode: "add" };
}
