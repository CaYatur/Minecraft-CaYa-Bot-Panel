import { useState, type ReactNode } from "react";

/** Names without a picture, so the same request is not sent again for every slot. */
const missing = new Set<string>();

/** Slabs and stairs use their full block's picture: cut it to shape so they can be told apart. */
function clip(name: string): string | undefined {
  if (name.endsWith("_slab")) return "inset(50% 0 0 0)";
  if (name.endsWith("_stairs")) return "polygon(0 50%, 50% 50%, 50% 0, 100% 0, 100% 100%, 0 100%)";
  return undefined;
}

/** The game colours these grey pictures itself. */
const PLANT = /(_leaves|^grass|_grass|^vine|fern|^lily_pad)$/;
const OWN_COLOUR = /^(cherry|azalea|flowering_azalea|pale_oak)_leaves$/;

/** Picture of an item; `fallback` (usually its name) when there is none. */
export function ItemIcon({ name, size = 32, fallback = null }: { name: string; size?: number; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (missing.has(name) || failed === name) return <>{fallback}</>;
  return (
    <img
      src={`/api/icon/${encodeURIComponent(name)}`}
      alt=""
      width={size}
      height={size}
      draggable={false}
      loading="lazy"
      // animated textures are a tall strip of frames: show the first one
      className="pointer-events-none object-cover object-top [image-rendering:pixelated]"
      style={{
        width: size,
        height: size,
        clipPath: clip(name),
        filter: PLANT.test(name) && !OWN_COLOUR.test(name) ? "sepia(1) saturate(4) hue-rotate(55deg) brightness(0.7)" : undefined
      }}
      onError={() => {
        missing.add(name);
        setFailed(name);
      }}
    />
  );
}
