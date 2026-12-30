import { ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { hideNotice, setNoticeActive, useNoticeHidden } from "../lib/notices";
import { useAppStore } from "../stores/useAppStore";
import { MoreNotices } from "./MoreNotices";

/** Visible warning when tokens and passwords cannot be encrypted at rest. One line; details on demand. */
export function SecretsNotice() {
  const secrets = useAppStore((s) => s.secrets);
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const applies = Boolean(secrets && !secrets.encrypted);
  const key = `secrets:${secrets?.reason ?? ""}`;
  const hidden = useNoticeHidden(key);
  useEffect(() => {
    setNoticeActive(key, applies);
    return () => setNoticeActive(key, false);
  }, [key, applies]);
  if (!applies || hidden) return null;
  return (
    <div role="alert" className="border-b border-amber-800/60 bg-amber-950/40 px-4 py-1.5 text-xs text-amber-200">
      <div className="flex items-center gap-2">
        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 font-medium">{t("secrets.title")}</span>
        <MoreNotices of={key} />
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="shrink-0 rounded px-2 py-1 hover:bg-black/20">
          {open ? t("servers.versionLess") : t("servers.versionMore")}
        </button>
        <button type="button" onClick={() => hideNotice(key)} className="shrink-0 rounded px-2 py-1 hover:bg-black/20">
          {t("ui.hide")}
        </button>
      </div>
      {open && (
        <p className="max-w-3xl pt-1 pb-1 pl-6 leading-relaxed">
          {t("secrets.body")} {secrets?.reason ? <span className="text-amber-400/80">({secrets.reason})</span> : null}
        </p>
      )}
    </div>
  );
}
