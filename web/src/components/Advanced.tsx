import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useI18n } from "../i18n/useI18n";

function readOpen(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** Settings most people never touch. Closed at first; the choice is remembered per section. */
export function Advanced({ id, title, plain, children }: { id: string; title?: string; /** alone in its card */ plain?: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const key = `caya-advanced:${id}`;
  const [open, setOpen] = useState(() => readOpen(key));
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(key, next ? "1" : "0");
    } catch {
      /* private mode: remembered until reload only */
    }
  };
  return (
    <div className={plain ? "" : "mt-3 border-t border-zinc-800 pt-2"}>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-full items-center gap-1.5 rounded py-1 text-left text-sm text-zinc-400 hover:text-zinc-200"
      >
        <ChevronRight className={`h-4 w-4 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden="true" />
        {title ?? t("ui.advanced")}
      </button>
      {open && <div className="pt-2">{children}</div>}
    </div>
  );
}
