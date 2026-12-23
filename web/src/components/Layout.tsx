import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { Bell, BrainCircuit, Globe, LayoutGrid, Settings2, SlidersHorizontal, UserRound, Wrench } from "lucide-react";
import { BotLogo } from "./BotLogo";
import { MicrosoftAuthDialog } from "./MicrosoftAuthDialog";
import { ProtocolNotice } from "./ProtocolNotice";
import { SecretsNotice } from "./SecretsNotice";
import { ConnectionNotice } from "./ConnectionNotice";
import { useI18n } from "../i18n/useI18n";
import { showAllNotices, useHiddenNoticeCount } from "../lib/notices";
import { useAppStore } from "../stores/useAppStore";

export function Layout({ children }: { children: ReactNode }) {
  const connected = useAppStore((s) => s.connected);
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);
  const hiddenNotices = useHiddenNoticeCount();
  const { t, locale, preference, setLocalePreference } = useI18n();

  const NAV = [
    { to: "/", label: t("nav.panel"), icon: SlidersHorizontal },
    { to: "/automations", label: t("nav.automations"), icon: Settings2 },
    { to: "/schematics", label: t("nav.schematics"), icon: LayoutGrid },
    { to: "/mcp", label: t("nav.mcp"), icon: BrainCircuit },
    { to: "/servers", label: t("nav.servers"), icon: Globe },
    { to: "/accounts", label: t("nav.accounts"), icon: UserRound },
    { to: "/settings", label: t("nav.settings"), icon: Wrench }
  ];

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
      <aside
        className="order-last flex shrink-0 border-t border-zinc-800 bg-zinc-900/60 md:order-none md:w-56 md:flex-col md:border-t-0 md:border-r"
        aria-label={t("app.nameShort")}
      >
        <div className="hidden items-center gap-2 px-4 py-4 md:flex">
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
        <nav className="flex flex-1 justify-around px-1 py-1 md:mt-2 md:flex-none md:flex-col md:justify-start md:gap-1 md:px-2" aria-label={t("app.nameShort")}>
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.to === "/"}
              title={n.label}
              aria-label={n.label}
              className={({ isActive }) =>
                `flex items-center gap-2 rounded-lg px-3 py-3 text-sm transition-colors md:py-2 ${
                  isActive ? "bg-indigo-600/20 text-indigo-300" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                }`
              }
            >
              <n.icon className="h-5 w-5 shrink-0 md:h-4 md:w-4" aria-hidden="true" /> <span className="hidden md:inline">{n.label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto hidden space-y-2 border-t border-zinc-800/80 px-3 py-3 md:block">
          {hiddenNotices > 0 && (
            <button type="button" onClick={showAllNotices} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-amber-300 hover:bg-zinc-800">
              <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {t("ui.hiddenNotices", { n: hiddenNotices })}
            </button>
          )}
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["auto", t("language.auto")],
                ["en", "EN"],
                ["tr", "TR"]
              ] as const
            ).map(([code, label]) => (
              <button
                key={code}
                type="button"
                title={code === "auto" ? `${t("language.auto")} · ${t(`language.${locale}`)}` : label}
                aria-pressed={preference === code}
                onClick={() => setLocalePreference(code)}
                className={`rounded px-2 py-1 text-xs font-medium ${
                  preference === code
                    ? "bg-indigo-600 text-white"
                    : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-300"
                }`}
              >
                {label === t("language.auto") ? "AUTO" : label}
              </button>
            ))}
          </div>
          <p className="px-1 text-xs leading-relaxed text-zinc-400">
            {t("app.nameShort")} v{__APP_VERSION__}
          </p>
        </div>
      </aside>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        <ConnectionNotice />
        <SecretsNotice />
        <ProtocolNotice />
        {children}
      </main>

      <MicrosoftAuthDialog />

      {/* toasts */}
      <div className="pointer-events-none fixed right-4 bottom-20 z-50 md:bottom-4 flex w-[min(20rem,calc(100vw-2rem))] flex-col gap-2" role="status" aria-live="polite">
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
