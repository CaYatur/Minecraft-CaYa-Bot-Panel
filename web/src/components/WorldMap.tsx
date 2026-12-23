import { LocateFixed, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { useAppStore } from "../stores/useAppStore";

interface MapReply {
  epoch: string;
  version: number;
  pending: number;
  tiles: Array<{ x: number; z: number; d: string }>;
  me: { x: number; y: number; z: number; yaw: number };
  entities: Array<{ x: number; z: number; kind: "player" | "hostile" | "animal"; name: string }>;
}
interface Tile {
  image: HTMLCanvasElement;
  heights: Int16Array;
}
const NONE = -32768;
const ZOOMS = [1, 2, 3, 4, 6, 8, 12];
const DOT = { player: "#38bdf8", hostile: "#ef4444", animal: "#a3e635" };
const EMPTY: never[] = [];

function paint(d: string): Tile {
  const raw = Uint8Array.from(atob(d), (c) => c.charCodeAt(0));
  const view = new DataView(raw.buffer);
  const heights = new Int16Array(256);
  for (let i = 0; i < 256; i++) heights[i] = view.getInt16(i * 5 + 3, true);
  const image = document.createElement("canvas");
  image.width = image.height = 16;
  const ctx = image.getContext("2d")!;
  const px = ctx.createImageData(16, 16);
  for (let i = 0; i < 256; i++) {
    const h = heights[i]!;
    if (h === NONE) continue;
    // like a map in the game: a slope up to the north is darker, down is lighter
    const north = i >= 16 ? heights[i - 16]! : heights[i + 16]! === NONE ? h : 2 * h - heights[i + 16]!;
    const light = north === NONE || north === h ? 1 : north > h ? 0.82 : 1.14;
    for (let c = 0; c < 3; c++) px.data[i * 4 + c] = Math.min(255, raw[i * 5 + c]! * light);
    px.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(px, 0, 0);
  return { image, heights };
}

/** The loaded world from above. Drag to look around, press a place to send the bot there. */
export function WorldMap({ botId, children }: { botId: string; children?: React.ReactNode }) {
  const { t } = useI18n();
  const toast = useAppStore((s) => s.toast);
  const online = useAppStore((s) => s.bots[botId]?.status === "online");
  const serverId = useAppStore((s) => s.bots[botId]?.config.serverId ?? "");
  const dimension = useAppStore((s) => s.bots[botId]?.runtime.dimension);
  const waypoints = useAppStore((s) => s.waypoints[serverId]) ?? EMPTY;
  const canvas = useRef<HTMLCanvasElement>(null);
  const tiles = useRef(new Map<string, Tile>());
  const last = useRef<MapReply | null>(null);
  const middle = useRef<{ x: number; z: number } | null>(null); // null = follows the bot
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const [zoom, setZoom] = useState(3);
  const [following, setFollowing] = useState(true);
  const [picked, setPicked] = useState<{ x: number; y: number; z: number } | null>(null);
  const [ready, setReady] = useState(false);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pins = useRef<{ list: typeof waypoints; picked: typeof picked }>({ list: waypoints, picked });
  pins.current = { list: waypoints.filter((w) => w.dimension === dimension), picked };

  const center = () => middle.current ?? last.current?.me ?? null;

  const draw = () => {
    const c = canvas.current;
    const mid = center();
    if (!c || !mid) return;
    const ratio = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (c.width !== Math.round(w * ratio) || c.height !== Math.round(h * ratio)) {
      c.width = Math.round(w * ratio);
      c.height = Math.round(h * ratio);
    }
    const ctx = c.getContext("2d")!;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#0b0b0e";
    ctx.fillRect(0, 0, w, h);
    const z = zoomRef.current;
    // whole screen pixels, or thin lines show between the chunks
    const snap = (v: number) => Math.round(v * ratio) / ratio;
    const sx = (x: number) => snap((x - mid.x) * z + w / 2);
    const sy = (v: number) => snap((v - mid.z) * z + h / 2);
    const x0 = Math.floor((mid.x - w / 2 / z) / 16);
    const x1 = Math.floor((mid.x + w / 2 / z) / 16);
    const z0 = Math.floor((mid.z - h / 2 / z) / 16);
    const z1 = Math.floor((mid.z + h / 2 / z) / 16);
    for (let tx = x0; tx <= x1; tx++)
      for (let tz = z0; tz <= z1; tz++) {
        const tile = tiles.current.get(`${tx},${tz}`);
        if (tile) ctx.drawImage(tile.image, sx(tx * 16), sy(tz * 16), sx(tx * 16 + 16) - sx(tx * 16), sy(tz * 16 + 16) - sy(tz * 16));
      }
    const label = (text: string, x: number, y: number) => {
      ctx.font = "12px sans-serif";
      ctx.textAlign = "center";
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#000c";
      ctx.strokeText(text, x, y);
      ctx.fillStyle = "#fff";
      ctx.fillText(text, x, y);
    };
    const dot = (x: number, y: number, r: number, color: string) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#000";
      ctx.stroke();
    };
    for (const e of last.current?.entities ?? []) {
      dot(sx(e.x), sy(e.z), e.kind === "player" ? 4 : 3, DOT[e.kind]);
      if (e.kind === "player") label(e.name, sx(e.x), sy(e.z) - 8);
    }
    for (const p of pins.current.list) {
      ctx.fillStyle = "#fbbf24";
      ctx.fillRect(sx(p.x + 0.5) - 3, sy(p.z + 0.5) - 3, 6, 6);
      label(p.name, sx(p.x + 0.5), sy(p.z + 0.5) - 8);
    }
    const goal = pins.current.picked;
    if (goal) {
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.strokeRect(sx(goal.x) - 1, sy(goal.z) - 1, z + 2, z + 2);
    }
    const me = last.current?.me;
    if (me) {
      ctx.save();
      ctx.translate(sx(me.x), sy(me.z));
      ctx.rotate(-me.yaw);
      ctx.beginPath();
      ctx.moveTo(0, -9);
      ctx.lineTo(6, 7);
      ctx.lineTo(0, 3);
      ctx.lineTo(-6, 7);
      ctx.closePath();
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#4338ca";
      ctx.stroke();
      ctx.restore();
    }
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    tiles.current.clear();
    last.current = null;
    middle.current = null;
    setFollowing(true);
    setPicked(null);
    setReady(false);
    if (!online) return;
    let timer = 0;
    let gone = false;
    let since = 0;
    let epoch = "";
    const round = async () => {
      let wait = 1000;
      if (!document.hidden && canvas.current) {
        const c = canvas.current;
        const radius = Math.ceil(Math.max(c.clientWidth, c.clientHeight) / 2 / zoomRef.current) + 8;
        const q = new URLSearchParams({ radius: String(radius), since: String(since), epoch });
        if (middle.current) {
          q.set("x", String(Math.round(middle.current.x)));
          q.set("z", String(Math.round(middle.current.z)));
        }
        try {
          const r = await api.get<MapReply>(`/api/bots/${botId}/map?${q}`);
          if (gone) return;
          if (r.epoch !== epoch) {
            tiles.current.clear();
            epoch = r.epoch;
          }
          since = r.version;
          for (const row of r.tiles) tiles.current.set(`${row.x},${row.z}`, paint(row.d));
          last.current = r;
          setReady(true);
          if (r.pending) wait = 150;
          drawRef.current();
        } catch {
          wait = 3000;
        }
      }
      if (!gone) timer = window.setTimeout(() => void round(), wait);
    };
    void round();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [botId, online]);

  useEffect(() => drawRef.current());
  useEffect(() => {
    if (!canvas.current) return;
    const seen = new ResizeObserver(() => drawRef.current());
    seen.observe(canvas.current);
    return () => seen.disconnect();
  }, []);

  const change = (step: number) => setZoom((z) => ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(z) + step))]!);

  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    const mid = center();
    if (!d || !mid) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    middle.current = { x: mid.x - dx / zoom, z: mid.z - dy / zoom };
    drag.current = { x: e.clientX, y: e.clientY, moved: true };
    setFollowing(false);
    draw();
  };
  const up = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    const mid = center();
    if (!d || d.moved || !mid) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = Math.floor(mid.x + (e.clientX - box.left - box.width / 2) / zoom);
    const z = Math.floor(mid.z + (e.clientY - box.top - box.height / 2) / zoom);
    const tile = tiles.current.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`);
    const y = tile?.heights[(((z % 16) + 16) % 16) * 16 + (((x % 16) + 16) % 16)];
    setPicked(y === undefined || y === NONE ? null : { x, y: y + 1, z });
  };
  const go = async () => {
    if (!picked) return;
    try {
      await api.post(`/api/bots/${botId}/action`, { type: "goto", ...picked, range: 1 });
      toast("info", t("live.going", { pos: `${picked.x} ${picked.y} ${picked.z}` }));
      setPicked(null);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const tool = "flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-900/90 text-zinc-100 hover:bg-zinc-700 disabled:opacity-40";
  return (
    <div className="relative h-full w-full overflow-hidden rounded border border-zinc-800 bg-black">
      <canvas
        ref={canvas}
        role="img"
        aria-label={t("live.map")}
        className="h-full w-full cursor-grab touch-none active:cursor-grabbing"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, moved: false };
        }}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => (drag.current = null)}
      />
      {!ready && <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-zinc-300">{online ? t("live.mapLoading") : t("ops.viewNeedsOnline")}</p>}
      {children}
      <div className="absolute top-2 right-2 flex flex-col gap-1">
        <button type="button" className={tool} aria-label={t("live.zoomIn")} title={t("live.zoomIn")} disabled={zoom === ZOOMS.at(-1)} onClick={() => change(1)}>
          <Plus className="h-4 w-4" />
        </button>
        <button type="button" className={tool} aria-label={t("live.zoomOut")} title={t("live.zoomOut")} disabled={zoom === ZOOMS[0]} onClick={() => change(-1)}>
          <Minus className="h-4 w-4" />
        </button>
        <button
          type="button"
          className={tool}
          aria-label={t("live.toBot")}
          title={t("live.toBot")}
          disabled={following}
          onClick={() => {
            middle.current = null;
            setFollowing(true);
          }}
        >
          <LocateFixed className="h-4 w-4" />
        </button>
      </div>
      {picked && !children && (
        <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-lg bg-zinc-900/95 px-3 py-2 text-sm text-zinc-100">
          <span className="mono whitespace-nowrap">
            {picked.x} {picked.y} {picked.z}
          </span>
          <button type="button" className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium whitespace-nowrap text-white hover:bg-indigo-500" onClick={() => void go()}>
            {t("live.goHere")}
          </button>
        </div>
      )}
    </div>
  );
}
