import { useEffect, useRef, useState } from "react";
import { EV } from "./events";
import { socket } from "./socket";

export type DriveKey = "forward" | "back" | "left" | "right" | "jump" | "sprint" | "sneak";
type Reply = { ok: boolean; error?: string; yaw?: number; pitch?: number; name?: string; again?: boolean };

const CODES: Record<string, DriveKey> = {
  KeyW: "forward", ArrowUp: "forward", KeyS: "back", ArrowDown: "back", KeyA: "left", ArrowLeft: "left",
  KeyD: "right", ArrowRight: "right", Space: "jump", ShiftLeft: "sneak", ShiftRight: "sneak"
};
const SEND_MS = 50;
const KEEP_MS = 200;
const TURN = 0.0025;

function ask(payload: Record<string, unknown>): Promise<Reply> {
  return new Promise((resolve) =>
    socket.timeout(15_000).emit(EV.BOT_DRIVE, payload, (err: Error | null, reply?: Reply) => resolve(err || !reply ? { ok: false } : reply))
  );
}

/**
 * Keyboard, mouse and touch for driving one bot. Keys count only while the driving surface has the
 * focus; leaving it, switching tabs or closing the page lets go of everything.
 */
export function useDrive(botId: string, onError: (message: string) => void, lostText: string) {
  const [driving, setDriving] = useState(false);
  const [note, setNote] = useState("");
  const [sprint, setSprint] = useState(false);
  const on = useRef(false);
  const keys = useRef(new Set<DriveKey>());
  /** pressed since the last message: a short tap must reach the bot too */
  const tapped = useRef(new Set<DriveKey>());
  const look = useRef({ yaw: 0, pitch: 0 });
  const sentAt = useRef(0);
  const later = useRef<number | undefined>(undefined);
  const attacking = useRef(false);
  const lastForward = useRef(0);
  const errorRef = useRef(onError);
  errorRef.current = onError;

  const end = (message?: string) => {
    if (!on.current) return;
    on.current = false;
    keys.current.clear();
    attacking.current = false;
    window.clearTimeout(later.current);
    later.current = undefined;
    setDriving(false);
    setSprint(false);
    setNote("");
    if (message) errorRef.current(message);
  };

  const flush = () => {
    window.clearTimeout(later.current);
    later.current = undefined;
    if (!on.current) return;
    sentAt.current = Date.now();
    const held: Record<string, boolean> = {};
    for (const k of [...keys.current, ...tapped.current]) held[k] = true;
    const tap = [...tapped.current].some((k) => !keys.current.has(k));
    tapped.current.clear();
    socket.volatile.emit(EV.BOT_DRIVE, { botId, op: "input", keys: held, ...look.current }, (r?: Reply) => {
      if (r && !r.ok) end(lostText);
    });
    if (tap) later.current = window.setTimeout(flush, 2 * SEND_MS); // then let go
  };
  const send = () => {
    if (later.current !== undefined) return;
    later.current = window.setTimeout(flush, Math.max(0, SEND_MS - (Date.now() - sentAt.current)));
  };

  const start = async () => {
    const r = await ask({ botId, op: "start" });
    if (!r.ok) {
      errorRef.current(r.error ?? lostText);
      return false;
    }
    look.current = { yaw: r.yaw ?? 0, pitch: r.pitch ?? 0 };
    keys.current.clear();
    on.current = true;
    setDriving(true);
    return true;
  };
  const stop = () => {
    if (on.current) socket.emit(EV.BOT_DRIVE, { botId, op: "stop" });
    end();
  };

  const setKey = (key: DriveKey, down: boolean) => {
    const had = keys.current.has(key);
    if (down === had) return;
    if (down) {
      keys.current.add(key);
      tapped.current.add(key);
    } else keys.current.delete(key);
    if (key === "sprint") setSprint(down);
    // let go of W: sprinting ends too, like in the game
    if (key === "forward" && !down && keys.current.delete("sprint")) setSprint(false);
    send();
  };
  const release = () => {
    keys.current.clear();
    tapped.current.clear();
    setSprint(false);
    if (attacking.current) act("stop-attack");
    attacking.current = false;
    if (on.current) flush();
  };
  const turn = (dx: number, dy: number, factor = 1) => {
    const max = Math.PI / 2 - 0.01;
    look.current = {
      yaw: look.current.yaw - dx * TURN * factor,
      pitch: Math.max(-max, Math.min(max, look.current.pitch - dy * TURN * factor))
    };
    send();
  };
  const act = (kind: string, slot?: number) => {
    if (!on.current) return;
    if (later.current !== undefined) flush(); // the click belongs to the newest direction
    void ask({ botId, op: "act", act: kind, slot }).then((r) => {
      if (!on.current) return;
      if (!r.ok) {
        if (r.error) setNote(r.error);
        return;
      }
      if (r.name !== undefined && kind !== "stop-attack" && kind !== "stop-use") setNote(r.name);
      // the button is still down after a block broke: go on with the next one
      if (kind === "attack" && r.again && attacking.current) act("attack");
    });
  };
  const attack = (down: boolean) => {
    if (down === attacking.current) return;
    attacking.current = down;
    act(down ? "attack" : "stop-attack");
  };

  const onKey = (e: { code: string; repeat: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean; preventDefault(): void }, down: boolean) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = CODES[e.code];
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (!key && !digit && e.code !== "KeyQ") return;
    e.preventDefault();
    if (e.repeat) return;
    if (key) {
      if (key === "forward" && down) {
        if (Date.now() - lastForward.current < 300) setKey("sprint", true);
        lastForward.current = Date.now();
      }
      setKey(key, down);
    } else if (down) {
      if (digit) act("hotbar", Number(digit[1]) - 1);
      else act("drop");
    }
  };

  useEffect(() => {
    if (!driving) return;
    const timer = window.setInterval(() => {
      if (Date.now() - sentAt.current >= KEEP_MS - 20) flush();
    }, KEEP_MS);
    const hidden = () => document.hidden && stop();
    const lost = () => end(lostText);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("blur", release);
    socket.on("disconnect", lost);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", release);
      socket.off("disconnect", lost);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driving]);
  // another bot or another tab of the page
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => stop, [botId]);

  return { driving, note, sprint, start, stop, setKey, release, turn, act, attack, onKey };
}
export type Drive = ReturnType<typeof useDrive>;
