import { useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { api } from "../lib/api";
import type { ServerProfile, StateSnapshot } from "../lib/types";
import { useAppStore } from "../stores/useAppStore";

export function Servers() {
  const servers = useAppStore((s) => s.servers);
  const bots = useAppStore((s) => s.bots);
  const supportedVersions = useAppStore((s) => s.supportedVersions);
  const applySnapshot = useAppStore((s) => s.applySnapshot);
  const toast = useAppStore((s) => s.toast);
  const { t } = useI18n();

  const empty = { name: "", host: "", port: "25565", version: "auto", viaProxy: "auto" as "auto" | "always" | "off" };
  const [form, setForm] = useState<typeof empty>(empty);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Host: a name or IP, no scheme, path or spaces. Port: 1-65535.
  const hostOk = /^[A-Za-z0-9.-]{1,253}$|^\[[0-9A-Fa-f:]+\]$/.test(form.host.trim());
  const portNum = Number(form.port);
  const portOk = /^\d{1,5}$/.test(form.port.trim()) && portNum >= 1 && portNum <= 65535;
  const formOk = hostOk && portOk;

  const refresh = async () => applySnapshot(await api.get<StateSnapshot>("/api/state"));

  const submit = async () => {
    if (!formOk || busy) return;
    setBusy(true);
    const body = { ...form, host: form.host.trim(), name: form.name.trim(), port: portNum };
    try {
      if (editingId) await api.patch(`/api/servers/${editingId}`, body);
      else await api.post("/api/servers", body);
      await refresh();
      setForm(empty);
      setEditingId(null);
      toast("success", editingId ? t("servers.profileUpdated") : t("servers.profileAdded"));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (s: ServerProfile) => {
    if (!confirm(t("servers.deleteConfirm", { name: s.name }))) return;
    try {
      await api.del(`/api/servers/${s.id}`);
      await refresh();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  };

  const botCount = (id: string) => Object.values(bots).filter((b) => b.config.serverId === id).length;

  return (
    <div className="flex flex-col gap-6 p-6">
      <h1 className="text-xl font-bold text-zinc-100">{t("servers.title")}</h1>

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-zinc-400">{t("servers.name")}</span>
          <input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder={t("servers.namePlaceholder")}
            className="w-full rounded-lg sm:w-44 border border-zinc-700 bg-zinc-800 px-3 py-2 text-zinc-100 outline-none focus:border-indigo-500"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-zinc-400">IP / {t("servers.addressLabel")}</span>
          <input
            value={form.host}
            onChange={(e) => setForm({ ...form, host: e.target.value })}
            aria-invalid={Boolean(form.host.trim()) && !hostOk}
            placeholder={t("servers.hostPlaceholder")}
            className="w-full rounded-lg sm:w-52 border border-zinc-700 bg-zinc-800 px-3 py-2 text-zinc-100 outline-none focus:border-indigo-500"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-zinc-400">{t("servers.port")}</span>
          <input
            type="number"
            min={1}
            max={65535}
            inputMode="numeric"
            value={form.port}
            aria-invalid={!portOk}
            onChange={(e) => setForm({ ...form, port: e.target.value })}
            className="w-24 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-zinc-100 outline-none focus:border-indigo-500"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-zinc-400">{t("servers.version")}</span>
          <select
            value={form.version}
            onChange={(e) => setForm({ ...form, version: e.target.value })}
            className="w-36 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-zinc-100 outline-none focus:border-indigo-500"
          >
            <option value="auto">{t("servers.autoVersion")}</option>
            {supportedVersions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm" title={t("servers.viaProxyHelp")}>
          <span className="text-zinc-400">{t("servers.viaProxy")}</span>
          <select
            value={form.viaProxy}
            onChange={(e) => setForm({ ...form, viaProxy: e.target.value as typeof form.viaProxy })}
            className="w-full rounded-lg sm:w-48 border border-zinc-700 bg-zinc-800 px-3 py-2 text-zinc-100 outline-none focus:border-indigo-500"
          >
            <option value="auto">{t("servers.viaProxyAuto")}</option>
            <option value="always">{t("servers.viaProxyAlways")}</option>
            <option value="off">{t("servers.viaProxyOff")}</option>
          </select>
        </label>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={busy || !formOk}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          {editingId ? t("servers.update") : t("servers.addShort")}
        </button>
        {editingId && (
          <button
            onClick={() => {
              setEditingId(null);
              setForm(empty);
            }}
            className="rounded-lg px-3 py-2 text-sm text-zinc-400 hover:bg-zinc-800"
          >
            {t("common.cancel")}
          </button>
        )}
      </div>

      <p className="-mt-3 max-w-3xl text-xs text-zinc-400">{t("servers.viaProxyHelp")}</p>

      {((form.host.trim() && !hostOk) || !portOk) && (
        <p role="alert" className="-mt-4 text-xs text-red-300">
          {!portOk ? t("servers.portInvalid") : t("servers.hostInvalid")}
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border border-zinc-800">
        <table className="block w-full text-left text-sm sm:table">
          <thead className="hidden bg-zinc-900 text-xs sm:table-header-group text-zinc-400 uppercase">
            <tr>
              <th className="px-4 py-2.5">{t("servers.name")}</th>
              <th className="px-4 py-2.5">{t("servers.addressLabel")}</th>
              <th className="px-4 py-2.5">{t("servers.version")}</th>
              <th className="px-4 py-2.5">{t("servers.botColumn")}</th>
              <th className="px-4 py-2.5 text-right">{t("servers.actionsColumn")}</th>
            </tr>
          </thead>
          <tbody className="block divide-y sm:table-row-group divide-zinc-800/60">
            {servers.length === 0 && (
              <tr className="block sm:table-row">
                <td colSpan={5} className="block px-4 py-8 text-center text-zinc-400 sm:table-cell">
                  {t("servers.empty")}
                </td>
              </tr>
            )}
            {servers.map((s) => (
              <tr key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-zinc-900/40 px-4 py-3 hover:bg-zinc-900 sm:table-row">
                <td className="w-full font-medium text-zinc-200 sm:w-auto sm:px-4 sm:py-2.5">{s.name}</td>
                <td className="mono text-zinc-400 sm:px-4 sm:py-2.5">
                  {s.host}:{s.port}
                </td>
                <td className="text-zinc-400 sm:px-4 sm:py-2.5">
                  {s.version}
                  {s.viaProxy === "always" && <span className="ml-2 text-xs text-indigo-300">ViaProxy</span>}
                  {s.viaProxy === "off" && <span className="ml-2 text-xs text-zinc-400">ViaProxy {t("servers.viaProxyOff")}</span>}
                </td>
                <td className="text-zinc-400 sm:px-4 sm:py-2.5">
                  <span className="sm:hidden">{t("servers.botColumn")}: </span>
                  {botCount(s.id)}
                </td>
                <td className="ml-auto text-right sm:px-4 sm:py-2.5">
                  <button
                    onClick={() => {
                      setEditingId(s.id);
                      setForm({ name: s.name, host: s.host, port: String(s.port), version: s.version, viaProxy: s.viaProxy ?? "auto" });
                    }}
                    className="mr-2 text-indigo-400 hover:underline"
                  >
                    {t("common.edit")}
                  </button>
                  <button onClick={() => remove(s)} className="text-red-400 hover:underline">
                    {t("common.delete")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
