import { Gamepad2, Maximize, Minimize } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { useDrive } from "../lib/drive";
import { useAppStore } from "../stores/useAppStore";
import { DriveSurface } from "./DriveSurface";
import { ItemIcon } from "./ItemIcon";
import { WorldMap } from "./WorldMap";

const button =
  "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-50";
const plain = `${button} bg-zinc-800 text-zinc-100 hover:bg-zinc-700`;
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The bot's surroundings, as a map or in 3D, and driving it by hand on top of either. */
export function LiveView({ botId }: { botId: string }) {
  const { t } = useI18n();
  const toast = useAppStore((s) => s.toast);
  const online = useAppStore((s) => s.bots[botId]?.status === "online");
  const locked = useAppStore((s) => Boolean(s.bots[botId]?.config.alwaysOn?.antiAfk?.enabled));
  const inventory = useAppStore((s) => s.bots[botId]?.inventory);
  const [mode, setMode] = useState<"map" | "3d">("map");
  /** page address and a counter that reloads the frame when the camera changes */
  const [page, setPage] = useState<{ url: string; n: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scene, setScene] = useState("");
  const [full, setFull] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const drive = useDrive(botId, (m) => toast("error", m), t("live.lost"));

  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === frame.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  useEffect(() => {
    setPage(null);
    setScene("");
    setError(null);
    if (!online) drive.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId, online]);

  // The 3D page: open while it is shown, from the bot's eyes while driving. The server closes it
  // about 20 s after the last sign of life, so another tab with the same view keeps working.
  useEffect(() => {
    if (mode !== "3d" || !online) return;
    let gone = false;
    setBusy(true);
    setError(null);
    api
      .post<{ page: string; note?: string }>(`/api/bots/${botId}/view/start`, { eyes: drive.driving })
      .then((row) => {
        if (gone) return;
        setPage((p) => ({ url: row.page, n: (p?.n ?? 0) + 1 }));
        setNote(row.note ?? null);
      })
      .catch((e) => {
        if (gone) return;
        setPage(null);
        setError(text(e));
        if (drive.driving) setMode("map"); // driving goes on over the map
      })
      .finally(() => !gone && setBusy(false));
    const beat = window.setInterval(
      () =>
        void api
          .post<{ running: boolean }>(`/api/bots/${botId}/view/heartbeat`)
          .then((row) => {
            if (gone || row.running) return;
            setPage(null);
            setMode("map");
            toast("info", t("ops.viewClosed"));
          })
          .catch(() => undefined),
      5000
    );
    return () => {
      gone = true;
      window.clearInterval(beat);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, online, botId, drive.driving]);

  const describe = () =>
    void api
      .post(`/api/bots/${botId}/view/describe`)
      .then((row) => setScene(JSON.stringify(row).slice(0, 500)))
      .catch((e) => toast("error", text(e)));
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void frame.current?.requestFullscreen?.();
  };
  const surface = drive.driving ? <DriveSurface drive={drive} /> : null;

  return (
    <div className="flex flex-col gap-3">
      {!online && <p className="text-sm text-amber-300">{t("ops.viewNeedsOnline")}</p>}
      {error && (
        <div role="alert" className="rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-sm text-red-300">
          <div className="font-medium">{t("ops.viewFailed")}</div>
          <div className="mt-0.5 text-xs">{error}</div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg bg-zinc-800 p-0.5" role="group" aria-label={t("live.kind")}>
          {(["map", "3d"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={`rounded-md px-3 py-1 text-sm ${mode === m ? "bg-zinc-600 text-white" : "text-zinc-300 hover:text-white"}`}
            >
              {t(m === "map" ? "live.map" : "live.world")}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={!online || (locked && !drive.driving)}
          onClick={() => (drive.driving ? drive.stop() : void drive.start())}
          className={drive.driving ? `${button} bg-zinc-800 text-red-300 hover:bg-red-900/40` : `${button} bg-indigo-600 font-medium text-white hover:bg-indigo-500`}
        >
          <Gamepad2 className="h-4 w-4" aria-hidden="true" /> {drive.driving ? t("live.stopDrive") : t("live.drive")}
        </button>
        <button type="button" className={plain} disabled={!online} onClick={fullscreen}>
          <Maximize className="h-4 w-4" aria-hidden="true" /> {t("ops.viewFull")}
        </button>
        {mode === "3d" && (
          <button type="button" className={plain} disabled={!online} onClick={describe}>
            {t("ops.viewDescribe")}
          </button>
        )}
      </div>
      <p className="text-sm text-zinc-400">{drive.driving ? t("live.driveHelp") : mode === "map" ? t("live.mapHelp") : t("live.worldHelp")}</p>
      {mode === "3d" && note && <p className="text-xs text-amber-300">{note}</p>}
      <div ref={frame} className={full ? "flex h-full w-full flex-col bg-black" : "flex flex-col gap-2"}>
        <div className={full ? "relative min-h-0 flex-1" : "relative h-[60vh] min-h-[18rem] max-h-[40rem] w-full"}>
          {mode === "map" ? (
            <WorldMap botId={botId}>{surface}</WorldMap>
          ) : (
            <>
              {page && online ? (
                <iframe key={page.n} title={t("ops.viewer")} src={page.url} tabIndex={drive.driving ? -1 : 0} className="h-full w-full rounded border border-zinc-800 bg-black" />
              ) : (
                <div className="flex h-full items-center justify-center rounded border border-zinc-800 bg-black text-sm text-zinc-300">{busy ? t("ops.viewStarting") : null}</div>
              )}
              {surface}
            </>
          )}
        </div>
        {drive.driving && (
          <div className="flex items-center justify-center gap-1 p-1">
            {Array.from({ length: 9 }, (_, i) => {
              const item = inventory?.slots[36 + i];
              return (
                <button
                  key={i}
                  type="button"
                  // keeps the keyboard with the driving surface
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => drive.act("hotbar", i)}
                  aria-label={t("live.slot", { n: i + 1, item: item?.displayName ?? "—" })}
                  title={item?.displayName}
                  aria-pressed={inventory?.heldQuickBar === i}
                  className={`relative flex aspect-square w-full max-w-12 min-w-0 items-center justify-center overflow-hidden rounded border bg-zinc-900 text-[10px] text-zinc-300 ${inventory?.heldQuickBar === i ? "border-white" : "border-zinc-700"}`}
                >
                  {item && <ItemIcon name={item.name} size={28} fallback={<span className="line-clamp-2 break-words">{item.displayName}</span>} />}
                  {item && item.count > 1 && <span className="mono absolute right-0.5 bottom-0 text-[10px] text-white">{item.count}</span>}
                </button>
              );
            })}
            {full && (
              <button type="button" className={plain} aria-label={t("ops.viewExit")} onClick={fullscreen}>
                <Minimize className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </div>
      {scene && <pre className="max-h-32 overflow-auto text-xs whitespace-pre-wrap text-zinc-400">{scene}</pre>}
    </div>
  );
}
