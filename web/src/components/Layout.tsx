import { useEffect, useMemo, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { Bell, Blocks, BrainCircuit, Ellipsis, Globe, LayoutDashboard, UserRound, Workflow, Wrench, type LucideIcon } from "lucide-react";
import { BotLogo } from "./BotLogo";
import { ConnectionNotice } from "./ConnectionNotice";
import { MicrosoftAuthDialog } from "./MicrosoftAuthDialog";
import { ProtocolNotice } from "./ProtocolNotice";
import { SecretsNotice } from "./SecretsNotice";
import { STATUS_DOT } from "./StatusBadge";
import { useI18n } from "../i18n/useI18n";
import { showAllNotices, useHiddenNoticeCount } from "../lib/notices";
import { taskName } from "../lib/taskName";
import { useAppStore } from "../stores/useAppStore";

/** From this many bots on the list gets a field to find one in it. */
const MANY_BOTS = 10;

interface NavItem {
  to: string;
  label: string;
  /** below the icons of a phone there is little room */
  short?: string;
  icon: LucideIcon;
}

export function Layout({ children }: { children: ReactNode }) {
  const connected = useAppStore((s) => s.connected);
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);
  const hiddenNotices = useHiddenNoticeCount();
  const { t } = useI18n();
  const { pathname } = useLocation();
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [pathname]);
  useEffect(() => {
    if (!more) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMore(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [more]);

  const main: NavItem[] = [
    { to: "/", label: t("nav.panel"), icon: LayoutDashboard },
    { to: "/automations", label: t("nav.automations"), short: t("nav.short.automations"), icon: Workflow },
    { to: "/schematics", label: t("nav.schematics"), short: t("nav.short.schematics"), icon: Blocks },
    { to: "/mcp", label: t("nav.mcp"), short: t("nav.short.mcp"), icon: BrainCircuit }
  ];
  const rest: NavItem[] = [
    { to: "/servers", label: t("nav.servers"), icon: Globe },
    { to: "/accounts", label: t("nav.accounts"), icon: UserRound },
    { to: "/settings", label: t("nav.settings"), icon: Wrench }
  ];
  const inRest = rest.some((n) => pathname.startsWith(n.to));

  return (
    <div className="flex h-dvh flex-col overflow-hidden md:flex-row">
      <header className="flex shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-900/60 px-4 py-2 md:hidden">
        <BotLogo className="h-6 w-6" />
        <span className="text-sm font-bold text-zinc-100">{t("app.nameShort")}</span>
        <span
          className={`inline-block h-2 w-2 rounded-full ${connected ? "bg-emerald-500" : "bg-red-500"}`}
          role="img"
          aria-label={connected ? t("connection.connected") : t("connection.disconnected")}
        />
        {hiddenNotices > 0 && (
          <button type="button" onClick={showAllNotices} aria-label={t("ui.hiddenNotices", { n: hiddenNotices })} className="ml-auto flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-amber-300">
            <Bell className="h-4 w-4" aria-hidden="true" /> {hiddenNotices}
          </button>
        )}
      </header>

      <aside className="hidden w-60 shrink-0 flex-col border-r border-zinc-800 bg-zinc-900/60 md:flex" aria-label={t("app.nameShort")}>
        <div className="flex items-center gap-2 px-4 py-4">
          <BotLogo className="h-7 w-7" />
          <div>
            <div className="text-sm font-bold tracking-wide text-zinc-100" title={t("app.name")}>
              {t("app.nameShort")}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-zinc-400">
              <span className={`inline-block h-2 w-2 rounded-full ${connected ? "bg-emerald-500" : "bg-red-500"}`} />
              {connected ? t("connection.connected") : t("connection.disconnected")}
            </div>
          </div>
        </div>
        <nav className="flex shrink-0 flex-col gap-0.5 px-2" aria-label={t("app.nameShort")}>
          {[...main, ...rest].map((n) => (
            <SideLink key={n.to} item={n} />
          ))}
        </nav>
        <BotList />
        <div className="space-y-2 border-t border-zinc-800/80 px-3 py-3">
          {hiddenNotices > 0 && (
            <button type="button" onClick={showAllNotices} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-amber-300 hover:bg-zinc-800">
              <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {t("ui.hiddenNotices", { n: hiddenNotices })}
            </button>
          )}
          <div className="flex items-center justify-between gap-2">
            <Languages />
            <span className="mono text-xs text-zinc-400">v{__APP_VERSION__}</span>
          </div>
        </div>
      </aside>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
        <ConnectionNotice />
        <SecretsNotice />
        <ProtocolNotice />
        {children}
      </main>

      {more && (
        <div className="fixed inset-0 z-40 flex flex-col justify-end bg-black/60 md:hidden" onClick={() => setMore(false)}>
          <div className="flex max-h-[80dvh] flex-col rounded-t-2xl border-t border-zinc-700 bg-zinc-900 pb-16" onClick={(e) => e.stopPropagation()}>
            <nav className="flex shrink-0 flex-col gap-0.5 p-3" aria-label={t("ui.more")}>
              {rest.map((n) => (
                <SideLink key={n.to} item={n} />
              ))}
            </nav>
            <BotList />
            <div className="flex items-center justify-between border-t border-zinc-800 px-4 py-3">
              <Languages />
              <span className="mono text-xs text-zinc-400">v{__APP_VERSION__}</span>
            </div>
          </div>
        </div>
      )}
      <nav className="z-50 grid shrink-0 grid-cols-5 border-t border-zinc-800 bg-zinc-900 px-1 py-1 md:hidden" aria-label={t("app.nameShort")}>
        {main.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === "/"} onClick={() => setMore(false)} className={({ isActive }) => bottom(isActive && !more)}>
            <n.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span className="max-w-full truncate">{n.short ?? n.label}</span>
          </NavLink>
        ))}
        <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className={bottom(more || inRest)}>
          <Ellipsis className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span className="max-w-full truncate">{t("ui.more")}</span>
        </button>
      </nav>

      <MicrosoftAuthDialog />

      {/* toasts */}
      <div className="pointer-events-none fixed right-4 bottom-20 z-50 flex w-[min(20rem,calc(100vw-2rem))] flex-col gap-2 md:bottom-4" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <button
            key={toast.id}
            type="button"
            title={t("common.close")}
            onClick={() => dismiss(toast.id)}
            className={`pointer-events-auto rounded-lg border px-3 py-2 text-left text-sm shadow-lg backdrop-blur ${
              toast.level === "error"
                ? "border-red-800 bg-red-950/90 text-red-200"
                : toast.level === "success"
                  ? "border-emerald-800 bg-emerald-950/90 text-emerald-200"
                  : "border-zinc-700 bg-zinc-900/90 text-zinc-200"
            }`}
          >
            {toast.message}
          </button>
        ))}
      </div>
    </div>
  );
}

const bottom = (on: boolean) => `flex min-w-0 flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-xs ${on ? "bg-indigo-600/20 text-indigo-300" : "text-zinc-400"}`;

function SideLink({ item: n }: { item: NavItem }) {
  return (
    <NavLink
      to={n.to}
      end={n.to === "/"}
      className={({ isActive }) =>
        `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${isActive ? "bg-indigo-600/20 text-indigo-300" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"}`
      }
    >
      <n.icon className="h-4 w-4 shrink-0" aria-hidden="true" /> {n.label}
    </NavLink>
  );
}

/** Every bot one click away, from any page; the open tab stays when going from one bot to the next. */
function BotList() {
  const { t } = useI18n();
  const bots = useAppStore((s) => s.bots);
  const { pathname, search } = useLocation();
  const [find, setFind] = useState("");
  const list = useMemo(() => Object.values(bots), [bots]);
  if (!list.length) return <div className="flex-1" />;
  const wanted = find.trim().toLowerCase();
  const shown = wanted ? list.filter((b) => b.config.username.toLowerCase().includes(wanted)) : list;
  const keepTab = pathname.startsWith("/bots/") ? search : "";
  return (
    <div className="mt-4 flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-5 pb-1.5 text-xs font-medium text-zinc-400">
        {t("dashboard.title")}
        <span className="mono">
          {list.filter((b) => b.status === "online").length}/{list.length}
        </span>
      </div>
      {list.length > MANY_BOTS && (
        <input
          value={find}
          onChange={(e) => setFind(e.target.value)}
          placeholder={t("ui.findBot")}
          aria-label={t("ui.findBot")}
          className="mx-3 mb-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-200 outline-none focus:border-indigo-500"
        />
      )}
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {shown.map((b) => {
          const task = b.status === "online" ? b.tasks.current : null;
          return (
            <li key={b.config.id}>
              <NavLink
                to={`/bots/${b.config.id}${keepTab}`}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm transition-colors ${isActive ? "bg-indigo-600/20 text-indigo-200" : "text-zinc-300 hover:bg-zinc-800"}`
                }
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[b.status]}`} role="img" aria-label={t(`status.${b.status}`)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{b.config.username}</span>
                  {task && <span className="block truncate text-xs text-zinc-400">{taskName(task, t)}</span>}
                </span>
              </NavLink>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Languages() {
  const { t, locale, preference, setLocalePreference } = useI18n();
  return (
    <div className="flex gap-1">
      {(["auto", "en", "tr"] as const).map((code) => (
        <button
          key={code}
          type="button"
          title={code === "auto" ? `${t("language.auto")} · ${t(`language.${locale}`)}` : t(`language.${code}`)}
          aria-pressed={preference === code}
          onClick={() => setLocalePreference(code)}
          className={`rounded px-2 py-1 text-xs font-medium ${preference === code ? "bg-indigo-600 text-white" : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-300"}`}
        >
          {code.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
