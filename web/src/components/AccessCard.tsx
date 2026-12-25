import { KeyRound } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import { logout, refreshAuth, useAuth } from "../lib/auth";
import { useAppStore } from "../stores/useAppStore";

const field = "w-full max-w-xs rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-500";
const btn = "rounded-lg bg-zinc-800 px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-700 disabled:opacity-50";

/** Settings: panel password and use from other devices. */
export function AccessCard() {
  const { t } = useI18n();
  const status = useAuth((s) => s.status);
  const toast = useAppStore((s) => s.toast);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [restart, setRestart] = useState(false);
  if (!status?.authed || !status.network) return null;
  const { required, managed, network } = status;
  const open = network.listening !== "127.0.0.1" && network.listening !== "localhost" && network.listening !== "::1";

  const run = async (job: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await job();
      setCurrent("");
      setNext("");
      setAgain("");
      toast("success", done);
      await refreshAuth();
    } catch (e) {
      const st = (e as { status?: number }).status;
      toast("error", st === 401 ? t("access.wrong") : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return toast("error", t("access.mismatch"));
    void run(() => api.post("/api/auth/password", { password: next, current }), t("access.saved"));
  };
  const setLan = (lan: boolean) =>
    void run(async () => {
      const r = await api.post<{ restart: boolean }>("/api/auth/network", { lan });
      setRestart(r.restart && lan !== open);
    }, t("toast.saved"));

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 lg:col-span-2">
      <h2 className="mb-1 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-zinc-400 uppercase">
        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" /> {t("access.title")}
      </h2>
      <p className="mb-3 max-w-3xl text-sm leading-relaxed text-zinc-400">{required ? t("access.on") : open ? t("access.openNoPassword") : t("access.off")}</p>

      {managed ? (
        <p className="text-sm text-zinc-300">{t("access.managed")}</p>
      ) : (
        <form onSubmit={save} className="flex flex-col gap-2">
          {/* lets password managers file it under the panel */}
          <input type="text" autoComplete="username" value="CaYa Bot Panel" readOnly hidden />
          {required && (
            <input type="password" autoComplete="current-password" aria-label={t("access.current")} placeholder={t("access.current")} value={current} onChange={(e) => setCurrent(e.target.value)} className={field} />
          )}
          <input type="password" autoComplete="new-password" minLength={8} aria-label={t("access.new")} placeholder={t("access.new")} value={next} onChange={(e) => setNext(e.target.value)} className={field} />
          <input type="password" autoComplete="new-password" aria-label={t("access.repeat")} placeholder={t("access.repeat")} value={again} onChange={(e) => setAgain(e.target.value)} className={field} />
          <div className="mt-1 flex flex-wrap gap-2">
            <button type="submit" disabled={busy || next.length < 8 || !again || (required && !current)} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50">
              {required ? t("access.change") : t("access.set")}
            </button>
            {required && (
              <button
                type="button"
                disabled={busy || !current}
                title={current ? undefined : t("access.removeHint")}
                onClick={() => {
                  if (confirm(t("access.removeConfirm"))) void run(() => api.post("/api/auth/password", { password: null, current }), t("access.removed"));
                }}
                className={`${btn} text-red-300`}
              >
                {t("access.remove")}
              </button>
            )}
          </div>
        </form>
      )}

      {required && (
        <button type="button" onClick={() => void logout()} className={`${btn} mt-3`}>
          {t("access.logout")}
        </button>
      )}

      <div className="mt-4 border-t border-zinc-800 pt-3">
        <label className="flex items-center gap-2 text-sm text-zinc-200">
          <input type="checkbox" checked={network.fixed ? open : network.lan} disabled={busy || network.fixed || !required} onChange={(e) => setLan(e.target.checked)} />
          {t("access.lan")}
        </label>
        <p className="mt-1 max-w-3xl text-xs leading-relaxed text-zinc-400">
          {network.fixed ? t("access.lanFixed") : required ? t("access.lanHint") : t("access.lanNeedsPassword")}
        </p>
        {restart && <p className="mt-1 text-xs text-amber-300">{t("access.restart")}</p>}
        {open && network.addresses.length > 0 && (
          <ul className="mt-2 flex flex-wrap gap-2">
            {network.addresses.map((a) => (
              <li key={a} className="mono rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-200 select-all">
                http://{a}:{network.port}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
