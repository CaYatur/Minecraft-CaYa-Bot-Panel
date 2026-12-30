import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronsUp, Hand, Pickaxe } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useI18n } from "../i18n/useI18n";
import type { Drive, DriveKey } from "../lib/drive";

/** Lies over the view while driving: takes the keyboard, the mouse and touches. */
export function DriveSurface({ drive }: { drive: Drive }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [locked, setLocked] = useState(false);
  const [touch, setTouch] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);

  useEffect(() => {
    ref.current?.focus();
    const change = () => {
      const mine = document.pointerLockElement === ref.current;
      setLocked(mine);
      if (!mine) drive.release();
    };
    document.addEventListener("pointerlockchange", change);
    return () => {
      document.removeEventListener("pointerlockchange", change);
      if (document.pointerLockElement) document.exitPointerLock();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    ref.current?.focus();
    if (e.pointerType === "touch") setTouch(true);
    if (locked) {
      if (e.button === 0) drive.attack(true);
      if (e.button === 2) drive.act("use");
      return;
    }
    if (e.pointerType === "mouse") {
      const lock = ref.current?.requestPointerLock?.() as unknown as Promise<void> | undefined;
      lock?.catch?.(() => undefined);
    }
    // until the browser hands over the mouse, or on a phone: drag to look around
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    ref.current?.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (locked) return drive.turn(e.movementX, e.movementY);
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drive.turn(e.clientX - d.x, e.clientY - d.y, 2);
    drag.current = { id: d.id, x: e.clientX, y: e.clientY };
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) drag.current = null;
    if (e.button === 0) drive.attack(false);
    if (e.button === 2 && locked) drive.act("stop-use");
  };

  return (
    <div className="absolute inset-0">
      <div
        ref={ref}
        tabIndex={0}
        role="application"
        aria-label={t("live.surface")}
        className="absolute inset-0 cursor-crosshair touch-none outline-none select-none focus-visible:ring-2 focus-visible:ring-indigo-400"
        onKeyDown={(e) => drive.onKey(e, true)}
        onKeyUp={(e) => drive.onKey(e, false)}
        onBlur={drive.release}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      />
      <div className="pointer-events-none absolute top-1/2 left-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2" aria-hidden="true">
        <span className="absolute top-1/2 h-0.5 w-full -translate-y-1/2 bg-white/80 shadow" />
        <span className="absolute left-1/2 h-full w-0.5 -translate-x-1/2 bg-white/80 shadow" />
      </div>
      <p className="pointer-events-none absolute top-2 left-1/2 max-w-[92%] -translate-x-1/2 rounded bg-black/70 px-2 py-1 text-center text-xs text-zinc-100" aria-live="polite">
        {drive.note || (touch ? t("live.touchHint") : locked ? t("live.keysHint") : t("live.clickHint"))}
      </p>
      {touch && (
        <>
          <div className="absolute bottom-3 left-3 grid grid-cols-3 gap-1">
            <span />
            <Hold drive={drive} k="forward" label={t("live.forward")}><ArrowUp /></Hold>
            <span />
            <Hold drive={drive} k="left" label={t("live.left")}><ArrowLeft /></Hold>
            <Hold drive={drive} k="back" label={t("live.back")}><ArrowDown /></Hold>
            <Hold drive={drive} k="right" label={t("live.right")}><ArrowRight /></Hold>
          </div>
          <div className="absolute right-3 bottom-3 grid grid-cols-2 gap-1">
            <button type="button" aria-label={t("live.sprint")} aria-pressed={drive.sprint} className={`${pad} ${drive.sprint ? "bg-indigo-600/90" : ""}`} onClick={() => drive.setKey("sprint", !drive.sprint)}>
              <ChevronsUp />
            </button>
            <Hold drive={drive} k="jump" label={t("live.jump")}><span className="text-xs">{t("live.jump")}</span></Hold>
            <button type="button" aria-label={t("live.use")} className={pad} onClick={() => drive.act("use")}>
              <Hand />
            </button>
            <button
              type="button"
              aria-label={t("live.hit")}
              className={pad}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drive.attack(true);
              }}
              onPointerUp={() => drive.attack(false)}
              onPointerCancel={() => drive.attack(false)}
              onContextMenu={(e) => e.preventDefault()}
            >
              <Pickaxe />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

const pad = "flex h-12 w-12 touch-none items-center justify-center rounded-lg bg-black/60 text-zinc-100 select-none active:bg-indigo-600/90";

function Hold({ drive, k, label, children }: { drive: Drive; k: DriveKey; label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={pad}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drive.setKey(k, true);
      }}
      onPointerUp={() => drive.setKey(k, false)}
      onPointerCancel={() => drive.setKey(k, false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}
