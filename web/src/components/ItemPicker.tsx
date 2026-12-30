import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { ItemIcon } from "./ItemIcon";

export type CatalogKind = "items" | "blocks" | "ores" | "foods" | "tools" | "weapons";

interface CatalogEntry {
  id: string;
  name: string;
  displayName: string;
}

interface Catalog {
  version: string;
  resolvedVersion: string;
  items: CatalogEntry[];
  blocks: CatalogEntry[];
  ores: CatalogEntry[];
  foods: CatalogEntry[];
  tools: CatalogEntry[];
  weapons: CatalogEntry[];
}

const cache = new Map<string, Catalog>();

async function loadCatalog(version: string): Promise<Catalog> {
  const key = version || "auto";
  const hit = cache.get(key);
  if (hit) return hit;
  const cat = await api.get<Catalog>(`/api/catalog?version=${encodeURIComponent(key)}`);
  cache.set(key, cat);
  return cat;
}

/**
 * Sürüme göre eşya/maden seçici — yazmak yerine listeden (minecraft-data).
 * Tasarım: zinc input + açılır liste (Faz 0–5 dili).
 */
export function ItemPicker({
  version = "auto",
  kind = "items",
  value,
  onChange,
  placeholder,
  clearable = false,
  className = ""
}: {
  version?: string;
  kind?: CatalogKind;
  value: string;
  onChange: (name: string) => void;
  placeholder?: string;
  /** An emptied field counts as "no item" instead of keeping the last one. */
  clearable?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const ph = placeholder ?? t("itemPicker.placeholder");
  const [cat, setCat] = useState<Catalog | null>(null);
  const [q, setQ] = useState(value);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    setQ(value);
  }, [value]);

  useEffect(() => {
    let cancelled = false;
    loadCatalog(version)
      .then((c) => {
        if (!cancelled) {
          setCat(c);
          setErr("");
        }
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const list = cat?.[kind] ?? [];
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return list.slice(0, 40);
    return list.filter((i) => i.name.includes(s) || i.displayName.toLowerCase().includes(s)).slice(0, 40);
  }, [list, q]);

  return (
    <div className={`relative ${className}`}>
      <input
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          if (clearable && !e.target.value.trim()) onChange("");
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 180)}
        placeholder={ph}
        className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
      />
      {err && <div className="text-xs text-red-400">{err}</div>}
      {open && filtered.length > 0 && (
        <div className="absolute z-30 mt-1 max-h-48 w-full overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl">
          <div className="border-b border-zinc-800 px-2 py-1 text-xs text-zinc-400">{t("itemPicker.choices", { n: list.length, version: cat?.resolvedVersion ?? "" })}</div>
          {filtered.map((i) => (
            <button
              key={i.name}
              type="button"
              className={`flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-zinc-800 ${
                value === i.name ? "bg-indigo-950/40 text-indigo-200" : "text-zinc-300"
              }`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(i.name);
                setQ(i.name);
                setOpen(false);
              }}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center">
                <ItemIcon name={i.name} size={24} />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">{i.displayName}</span>
                <span className="mono text-xs text-zinc-400">{i.name}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
