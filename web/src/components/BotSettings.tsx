import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import type { StateSnapshot } from "../lib/types";
import { useAppStore } from "../stores/useAppStore";
import { AlwaysOnCard, LoginPluginCard } from "./OpsPanels";
import { btn, Card, field } from "./ui";

const names = (text: string) => text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);

/** Who the bot is, who may give it orders, and what keeps it online. */
export function BotSettings({ botId }: { botId: string }) {
  const navigate = useNavigate();
  const bot = useAppStore((s) => s.bots[botId]);
  const accounts = useAppStore((s) => s.accounts);
  const applySnapshot = useAppStore((s) => s.applySnapshot);
  const toast = useAppStore((s) => s.toast);
  const { t } = useI18n();
  const [authText, setAuthText] = useState("");
  const [saving, setSaving] = useState(false);
  const [loginMode, setLoginMode] = useState<"offline" | "microsoft">("offline");
  const [accountId, setAccountId] = useState("");

  const config = bot?.config;
  const allowed = config?.authorizedPlayers ?? [];
  useEffect(() => setAuthText(allowed.join(", ")), [botId, allowed.join(",")]);
  useEffect(() => {
    setLoginMode(config?.auth === "microsoft" ? "microsoft" : "offline");
    setAccountId(config?.accountId ?? "");
  }, [botId, config?.auth, config?.accountId]);
  if (!bot || !config) return null;

  const save = async (patch: Record<string, unknown>, done: string) => {
    setSaving(true);
    try {
      await api.patch(`/api/bots/${botId}`, patch);
      applySnapshot(await api.get<StateSnapshot>("/api/state"));
      toast("success", done);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const saveAuthorized = () => save({ authorizedPlayers: names(authText) }, t("botDetail.authorizedSaved", { n: names(authText).length }));

  const remove = async () => {
    if (!confirm(t("botDetail.deleteConfirm", { name: config.username }))) return;
    try {
      await api.del(`/api/bots/${botId}`);
      toast("info", t("botDetail.deleted", { name: config.username }));
      navigate("/");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Card title={t("botDetail.authorized")} hint={`${t("botDetail.authorizedHint")} ${t("botDetail.authorizedHelp")}`}>
        <div className="flex flex-wrap gap-2">
          <input
            value={authText}
            onChange={(e) => setAuthText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void saveAuthorized();
            }}
            aria-label={t("botDetail.authorized")}
            placeholder={t("botDetail.authorizedPlaceholder")}
            className={`flex-1 basis-48 ${field}`}
          />
          <button type="button" disabled={saving} onClick={() => void saveAuthorized()} className={btn.primary}>
            {t("botDetail.authorizedSave")}
          </button>
        </div>
        {allowed.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {allowed.map((p) => (
              <span key={p} className="rounded-full bg-indigo-950/60 px-2 py-0.5 text-xs text-indigo-200">
                {p}
              </span>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-xs text-amber-400">{t("botDetail.authorizedEmpty")}</p>
        )}
      </Card>

      <Card title={t("accounts.authMode")} hint={t("ops.loginHelp")}>
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <select
            value={loginMode}
            onChange={(e) => setLoginMode(e.target.value === "microsoft" ? "microsoft" : "offline")}
            aria-label={t("accounts.authMode")}
            className={field}
          >
            <option value="offline">{t("accounts.offline")}</option>
            <option value="microsoft">{t("accounts.microsoft")}</option>
          </select>
          {loginMode === "microsoft" && (
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)} aria-label={t("accounts.pickAccount")} className={field}>
              <option value="">{t("accounts.pickAccount")}</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.username || account.label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => void save({ auth: loginMode, accountId: loginMode === "microsoft" ? accountId : null }, t("common.save"))}
            className={btn.primary}
          >
            {t("common.save")}
          </button>
          <Link to="/accounts" className={`${btn.quiet} text-indigo-300`}>
            {t("accounts.title")}
          </Link>
        </div>
        <LoginPluginCard botId={botId} />
      </Card>

      <Card title={t("ops.alwaysOn")}>
        <AlwaysOnCard botId={botId} />
      </Card>

      <section className="flex flex-wrap items-center gap-3 rounded-xl border border-red-900/50 p-4">
        <p className="min-w-48 flex-1 text-sm text-zinc-400">{t("ui.deleteHint")}</p>
        <button type="button" onClick={remove} className="rounded-lg bg-red-900/50 px-3 py-1.5 text-sm text-red-200 hover:bg-red-800/60">
          {t("botDetail.delete")}
        </button>
      </section>
    </div>
  );
}
