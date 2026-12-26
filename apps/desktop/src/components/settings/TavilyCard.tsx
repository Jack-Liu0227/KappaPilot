import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  deleteTavilyKey,
  setTavilyEnabled,
  setTavilyKey,
  tavilyErrorCode,
  tavilyStatus,
  tavilyTest,
  type TavilyErrorCode,
} from "@/lib/tavily";
import { isTauri } from "@/lib/tauri";
import { isGatewayWeb } from "@/lib/webMode";
import { Section, Switch } from "./Section";

type Status =
  | { kind: "loading" }
  | { kind: "ready"; configured: boolean; enabled: boolean }
  | { kind: "error"; code: TavilyErrorCode };
type Notice =
  | { kind: "success"; message: "saved" | "removed" | "testSuccess"; count?: number }
  | { kind: "error"; code: TavilyErrorCode }
  | null;

export function TavilyCard() {
  const { t } = useTranslation("settings");
  const id = useId();
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [key, setKey] = useState("");
  const [query, setQuery] = useState("lattice thermal conductivity");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const desktop = isTauri && !isGatewayWeb;

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void tavilyStatus().then((value) => {
      if (active) setStatus({ kind: "ready", configured: value.configured, enabled: value.enabled !== false });
    }).catch((error: unknown) => {
      if (active) setStatus({ kind: "error", code: tavilyErrorCode(error) });
    });
    return () => { active = false; };
  }, [desktop]);

  if (!desktop) return null;
  const configured = status.kind === "ready" && status.configured;
  const enabled = configured && status.enabled;

  const action = async (operation: "save" | "remove" | "test" | "enable" | "disable") => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const pendingKey = key;
    if (operation === "save" || operation === "remove") setKey("");
    try {
      if (operation === "test") {
        const res = await tavilyTest(query);
        setNotice({ kind: "success", message: "testSuccess", count: res.resultCount });
      } else if (operation === "enable" || operation === "disable") {
        const value = await setTavilyEnabled(operation === "enable");
        setStatus({ kind: "ready", configured: value.configured, enabled: value.enabled !== false });
      } else {
        const value = operation === "save" ? await setTavilyKey(pendingKey) : await deleteTavilyKey();
        setStatus({ kind: "ready", configured: value.configured, enabled: value.enabled !== false });
        setNotice({ kind: "success", message: operation === "save" ? "saved" : "removed" });
      }
    } catch (error) {
      setNotice({ kind: "error", code: tavilyErrorCode(error) });
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = (next: boolean) => void action(next ? "enable" : "disable");
  return (
    <Section
      title={t("tavily.title")}
      hint={t("tavily.hint")}
      action={
        configured ? (
          <div className="flex items-center gap-2 text-xs text-muted">
            <span>{t(enabled ? "tavily.enabledLabel" : "tavily.disabledLabel")}</span>
            <Switch
              checked={enabled}
              disabled={busy}
              label={t("tavily.enableToggle")}
              onChange={toggleEnabled}
            />
          </div>
        ) : undefined
      }
    >
      <div className="space-y-3 text-xs">
        <p role="status" className="text-muted">
          {status.kind === "loading"
            ? t("tavily.checking")
            : status.kind === "error"
              ? t(`tavily.errors.${status.code}`)
              : !configured
                ? t("tavily.notConfigured")
                : enabled
                  ? t("tavily.configured")
                  : t("tavily.configuredDisabled")}
        </p>
        <label htmlFor={`${id}-key`} className="block text-text">{t("tavily.keyLabel")}</label>
        <input
          id={`${id}-key`}
          type="password"
          value={key}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          maxLength={512}
          placeholder={t("tavily.keyPlaceholder")}
          onChange={(event) => setKey(event.target.value)}
          className="w-full min-w-0 rounded border border-border bg-surface px-3 py-2 text-text"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy || status.kind === "loading" || !key.trim()}
            onClick={() => void action("save")}
            className="rounded border border-border px-3 py-2 disabled:opacity-40"
          >
            {t("tavily.save")}
          </button>
          <button
            type="button"
            disabled={busy || !configured}
            onClick={() => void action("remove")}
            className="rounded border border-border px-3 py-2 disabled:opacity-40"
          >
            {t("tavily.remove")}
          </button>
        </div>
        <p className="text-muted">{t("tavily.storageHint")}</p>
        <label htmlFor={`${id}-query`} className="block text-text">{t("tavily.testQuery")}</label>
        <input
          id={`${id}-query`}
          type="text"
          value={query}
          disabled={busy}
          maxLength={256}
          onChange={(event) => setQuery(event.target.value)}
          className="w-full min-w-0 rounded border border-border bg-surface px-3 py-2 text-text"
        />
        <button
          type="button"
          disabled={busy || !enabled || !query.trim()}
          onClick={() => void action("test")}
          className="rounded border border-border px-3 py-2 disabled:opacity-40"
        >
          {t(busy ? "tavily.working" : "tavily.test")}
        </button>
        {notice && (
          <p role={notice.kind === "error" ? "alert" : "status"} className="break-words text-muted">
            {notice.kind === "error"
              ? t(`tavily.errors.${notice.code}`)
              : t(`tavily.${notice.message}`, { count: notice.count ?? 0 })}
          </p>
        )}
      </div>
    </Section>
  );
}
