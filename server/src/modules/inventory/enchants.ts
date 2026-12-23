/** Enchantments of an item, also inside a book, in every version. Newer versions send them as components. */
export function readEnchants(registry: unknown, item: unknown): Array<{ name: string; level: number }> {
  const names = (registry as { enchantments?: Record<number, { name?: string }> } | undefined)?.enchantments;
  const list = (raw: unknown): Array<{ name: string; level: number }> => {
    const rows = Array.isArray(raw) ? raw : (raw as { enchantments?: unknown[] } | undefined)?.enchantments;
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((e: { id?: unknown; name?: unknown; lvl?: unknown; level?: unknown }) => {
      const name = e?.name ?? (typeof e?.id === "string" ? e.id.replace(/^minecraft:/, "") : names?.[Number(e?.id)]?.name);
      return name ? [{ name: String(name), level: Number(e.lvl ?? e.level ?? 1) || 1 }] : [];
    });
  };
  try {
    const it = item as { enchants?: unknown; components?: Array<{ type?: string; data?: unknown }> };
    const own = list(it.enchants);
    if (own.length) return own;
    return list(it.components?.find((c) => c?.type === "stored_enchantments")?.data);
  } catch {
    return [];
  }
}
