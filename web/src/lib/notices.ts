import { useSyncExternalStore } from "react";

/** Hidden notice bars. Kept across reloads; a different message gets a different key and shows again. */
const STORE = "caya-hidden-notices";
const listeners = new Set<() => void>();
let hidden: readonly string[] = load();
/** notices that currently apply, hidden or not */
let active: readonly string[] = [];
/** several at once take one line, until somebody wants to see the others */
let unfolded = false;

function load(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function setHidden(next: readonly string[]) {
  hidden = next;
  try {
    localStorage.setItem(STORE, JSON.stringify(next));
  } catch {
    /* private mode: hidden until reload */
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export const hideNotice = (key: string) => setHidden([...hidden.filter((k) => k !== key), key].slice(-20));
export const showAllNotices = () => setHidden(hidden.filter((k) => !active.includes(k)));

export function setNoticeActive(key: string, on: boolean) {
  if (active.includes(key) === on) return;
  active = on ? [...active, key] : active.filter((k) => k !== key);
  listeners.forEach((l) => l());
}

export function unfoldNotices() {
  unfolded = true;
  listeners.forEach((l) => l());
}

const open = () => active.filter((k) => !hidden.includes(k));
/** not to be shown: hidden by the reader, or folded behind another one */
export const useNoticeHidden = (key: string) => useSyncExternalStore(subscribe, () => hidden.includes(key) || (!unfolded && active.includes(key) && open()[0] !== key));
/** how many are folded behind this one */
export const useNoticesBehind = (key: string) => useSyncExternalStore(subscribe, () => (unfolded || open()[0] !== key ? 0 : open().length - 1));
export const useHiddenNoticeCount = () => useSyncExternalStore(subscribe, () => active.filter((k) => hidden.includes(k)).length);
