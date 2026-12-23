import { useState, type FormEvent } from "react";
import { BotLogo } from "../components/BotLogo";
import { useI18n } from "../i18n/useI18n";
import { login } from "../lib/auth";

export function Login() {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError(null);
    try {
      await login(password);
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(status === 401 ? t("access.wrong") : status === 429 ? t("access.busy") : err instanceof Error ? err.message : String(err));
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <form onSubmit={(e) => void submit(e)} className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex items-center gap-3">
          <BotLogo className="h-9 w-9" />
          <h1 className="text-lg font-bold text-zinc-100">{t("app.nameShort")}</h1>
        </div>
        <label className="flex flex-col gap-1.5 text-sm text-zinc-300">
          {t("access.password")}
          <input
            type="password"
            autoFocus
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={Boolean(error)}
            className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2.5 text-base text-zinc-100 outline-none focus:border-indigo-500"
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy || !password} className="rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50">
          {busy ? t("access.checking") : t("access.login")}
        </button>
        <p className="text-xs leading-relaxed text-zinc-400">{t("access.forgot")}</p>
      </form>
    </main>
  );
}
