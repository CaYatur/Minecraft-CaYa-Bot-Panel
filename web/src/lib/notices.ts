import { useSyncExternalStore } from "react";

/** Hidden notice bars. Kept across reloads; a different message gets a different key and shows again. */
const STORE = "caya-hidden-notices";
const listeners = new Set<() => void>();
let hidden: readonly string[] = load();
/** notices that currently apply, hidden or not */
let active: readonly string[] = [];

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

export const useNoticeHidden = (key: string) => useSyncExternalStore(subscribe, () => hidden.includes(key));
export const useHiddenNoticeCount = () => useSyncExternalStore(subscribe, () => active.filter((k) => hidden.includes(k)).length);
