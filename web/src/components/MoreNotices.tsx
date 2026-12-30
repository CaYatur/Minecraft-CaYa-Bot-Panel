import { useI18n } from "../i18n/useI18n";
import { unfoldNotices, useNoticesBehind } from "../lib/notices";

/** "+1 more" on the one notice that is shown for all of them. */
export function MoreNotices({ of }: { of: string }) {
  const { t } = useI18n();
  const n = useNoticesBehind(of);
  if (n <= 0) return null;
  return (
    <button type="button" onClick={unfoldNotices} className="shrink-0 rounded bg-black/25 px-2 py-1 font-medium hover:bg-black/40">
      {t("ui.moreNotices", { n })}
    </button>
  );
}
