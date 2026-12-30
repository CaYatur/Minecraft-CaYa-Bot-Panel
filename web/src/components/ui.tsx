import { ChevronRight, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

/** The pieces every page is made of, so that a card, a field or a button looks the same everywhere. */

const button = "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40";
export const btn = {
  primary: `${button} bg-indigo-600 font-medium text-white hover:bg-indigo-500`,
  plain: `${button} bg-zinc-800 text-zinc-200 hover:bg-zinc-700`,
  go: `${button} bg-emerald-600 font-medium text-white hover:bg-emerald-500`,
  danger: `${button} bg-zinc-800 text-red-300 hover:bg-red-900/50 hover:text-red-200`,
  quiet: `${button} text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200`,
  small: "inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40"
} as const;
export const field = "min-w-0 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500";
export const cardClass = "min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4";
export const cardTitle = "text-sm font-semibold text-zinc-100";

export function Card({ title, icon: Icon, hint, actions, className = "", children }: { title?: ReactNode; icon?: LucideIcon; hint?: ReactNode; actions?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <section className={`${cardClass} ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          {title && (
            <h2 className={`flex min-w-0 items-center gap-2 ${cardTitle}`}>
              {Icon && <Icon className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden="true" />}
              {title}
            </h2>
          )}
          {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {hint && <p className="-mt-1 mb-3 max-w-3xl text-sm leading-relaxed text-zinc-400">{hint}</p>}
      {children}
    </section>
  );
}

export function PageHead({ title, badge, hint, children }: { title: string; badge?: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold text-zinc-100">{title}</h1>
        {badge && <span className="rounded-full bg-zinc-800 px-2.5 py-0.5 text-xs text-zinc-400">{badge}</span>}
        {children && <div className="ml-auto flex flex-wrap gap-2">{children}</div>}
      </div>
      {hint && <p className="mt-1 max-w-3xl text-sm leading-relaxed text-zinc-400">{hint}</p>}
    </div>
  );
}

/** What is rarely needed, a click away. */
export function Fold({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <details className="group rounded-lg border border-zinc-800">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-sm text-zinc-300 hover:text-zinc-100">
        <ChevronRight className="h-4 w-4 text-zinc-400 transition-transform group-open:rotate-90" aria-hidden="true" />
        {title}
      </summary>
      <div className="px-3 pb-3">{children}</div>
    </details>
  );
}

export function Empty({ icon: Icon, children, action }: { icon?: LucideIcon; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-zinc-800 px-4 py-10 text-center text-sm text-zinc-400">
      {Icon && <Icon className="h-8 w-8 text-zinc-600" aria-hidden="true" />}
      <div>{children}</div>
      {action}
    </div>
  );
}

export interface Section {
  id: string;
  label: string;
  icon?: LucideIcon;
  content: ReactNode;
}

/** A long page in parts: one is shown, and it is the same one the next time. */
export function Sections({ id, items }: { id: string; items: Section[] }) {
  const key = `caya-section:${id}`;
  const [chosen, setChosen] = useState(() => {
    try {
      return localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  });
  const open = items.find((s) => s.id === chosen) ?? items[0]!;
  const choose = (next: string) => {
    setChosen(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      /* private mode: remembered until reload only */
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap gap-1.5" role="tablist">
        {items.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={s === open}
            onClick={() => choose(s.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors ${
              s === open ? "bg-indigo-600/25 text-indigo-200" : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            }`}
          >
            {s.icon && <s.icon className="h-4 w-4 shrink-0" aria-hidden="true" />}
            {s.label}
          </button>
        ))}
      </div>
      <div className="flex min-w-0 flex-col gap-4" role="tabpanel">
        {open.content}
      </div>
    </div>
  );
}
