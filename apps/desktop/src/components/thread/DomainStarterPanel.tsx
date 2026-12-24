import { useCallback, useEffect, useState } from "react";
import { Link, useInRouterContext, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  FlaskConical,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type { PanelProps } from "@/extensions/registry";
import type { ResearchPackage, ResearchStarter } from "@ai4s/sdk";
import { cn } from "@/lib/cn";
import { getClient } from "@/lib/runtime";
import { toast } from "@/lib/toast";
import { withStarterInputs } from "@/lib/starterInputs";
import { packageTitle, tierShortLabel, workflowFieldLabel } from "@/lib/workflowPresentation";

type ConnectorState = "unknown" | "connected" | "failed" | "missing";

async function probeConnectors(ids: readonly string[]): Promise<Record<string, ConnectorState>> {
  const result: Record<string, ConnectorState> = {};
  if (ids.length === 0) return result;
  const client = typeof getClient === "function" ? getClient() : null;
  if (!client || typeof client.listMcpServers !== "function") {
    for (const id of ids) result[id] = "unknown";
    return result;
  }
  try {
    const servers = await client.listMcpServers();
    for (const id of ids) {
      const found = servers.find((s) => s.name === id);
      result[id] = !found ? "missing" : found.status === "connected" ? "connected" : "failed";
    }
  } catch {
    for (const id of ids) result[id] = "unknown";
  }
  return result;
}

function defaultScopeValues(pkg: ResearchPackage): Record<string, string | number | boolean> {
  const values: Record<string, string | number | boolean> = {};
  for (const field of pkg.scopeSchema ?? []) {
    if (field.default !== undefined) values[field.key] = field.default;
    else if (field.kind === "boolean") values[field.key] = false;
    else if (field.kind === "number") values[field.key] = field.min ?? 0;
    else values[field.key] = "";
  }
  return values;
}

function buildDeclarativePrompt(
  pkg: ResearchPackage,
  starter: ResearchStarter,
  scopeValues: Record<string, string | number | boolean>,
  useDemo: boolean,
): string {
  const base = starter.prompt?.trim()
    || `Run "${starter.title}" from the ${pkg.title} toolkit.${starter.description ? ` ${starter.description}` : ""}`;
  const parts = [base];
  const entries = (pkg.scopeSchema ?? [])
    .map((field) => {
      const raw = scopeValues[field.key];
      if (raw === undefined || raw === "") return null;
      return `${field.label}: ${String(raw)}`;
    })
    .filter((line): line is string => Boolean(line));
  if (entries.length > 0) {
    parts.push(`Research parameters: ${entries.join("; ")}.`);
  }
  if (starter.template) {
    parts.push(
      `If a multi-step workflow is appropriate, inspect template "${starter.template}" via workflow_list_templates and prepare concrete recommended parameters with workflow_prepare_template for my review before starting.`,
    );
  }
  if (useDemo && pkg.demoFixture) {
    parts.push(`Include the built-in demo fixture "${pkg.demoFixture.id}" and label demo outputs explicitly.`);
  }
  return parts.join(" ");
}

function ConnectorsSettingsLink({ label, className }: { label: string; className: string }) {
  const navigate = useNavigate();
  return (
    <Link
      to="/settings/connectors"
      onClick={(e) => {
        e.preventDefault();
        navigate("/settings/connectors");
      }}
      className={className}
    >
      {label}
    </Link>
  );
}

/**
 * Generic, manifest-driven starter panel for any ResearchPackage (domain or capability).
 * New research domains only need to declare `starters`, `scopeSchema`, `connectors`, and
 * `demoFixture` in their `extension.json` — zero custom React code required.
 */
export function DomainStarterPanel({
  pkg,
  onPick,
  compactHeader = false,
}: {
  pkg: ResearchPackage;
  onPick: PanelProps["onPick"];
  compactHeader?: boolean;
}) {
  const { t } = useTranslation("session");
  const { t: tp } = useTranslation("pages");
  const inRouter = useInRouterContext();
  const [scope, setScope] = useState<Record<string, string | number | boolean>>(() => defaultScopeValues(pkg));
  const [scopeOpen, setScopeOpen] = useState(false);
  const [useDemo, setUseDemo] = useState(false);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [connectorStates, setConnectorStates] = useState<Record<string, ConnectorState>>({});
  const [blockedConnector, setBlockedConnector] = useState<string | null>(null);

  const connectorIds = (pkg.connectors ?? []).map((c) => c.id);
  const connectorKey = connectorIds.join(",");

  const refreshConnectors = useCallback(async () => {
    const ids = connectorKey ? connectorKey.split(",") : [];
    const next = await probeConnectors(ids);
    setConnectorStates(next);
    return next;
  }, [connectorKey]);

  useEffect(() => {
    if (!connectorKey) return;
    let active = true;
    void refreshConnectors().then((states) => {
      if (active) setConnectorStates(states);
    });
    return () => { active = false; };
  }, [connectorKey, refreshConnectors]);

  const starters = pkg.starters ?? [];
  const hasScopeControls = (pkg.scopeSchema?.length ?? 0) > 0 || Boolean(pkg.demoFixture);
  const pkgTitle = packageTitle(tp, pkg.id, pkg.title);
  const connectorLabel = (id: string, fallback?: string) =>
    tp(`skills.research.connectors.${id}`, { defaultValue: fallback ?? id });
  const starterTitle = (starter: ResearchStarter) =>
    starter.template
      ? tp(`workflows.templates.${starter.template}.title`, { defaultValue: starter.title })
      : starter.title;
  const starterDescription = (starter: ResearchStarter) =>
    starter.description
      ? starter.template
        ? tp(`workflows.templates.${starter.template}.description`, { defaultValue: starter.description })
        : starter.description
      : "";

  const handleLaunch = async (starter: ResearchStarter) => {
    if (launchingId) return;
    setLaunchingId(starter.id);
    try {
      const required = [
        ...(starter.requiresConnectors ?? []),
        ...(pkg.connectors ?? [])
          .filter((c) => c.requiredBy?.includes(starter.id))
          .map((c) => c.id),
      ];
      if (required.length > 0) {
        const latest = await refreshConnectors();
        const missing = required.find((id) => latest[id] !== "connected");
        if (missing) {
          setBlockedConnector(missing);
          toast.error(t("starters.workbench.connectorRequired", { connector: missing }));
          return;
        }
      }
      setBlockedConnector(null);
      const demoAllowed = Boolean(
        useDemo
        && pkg.demoFixture
        && starter.demoCompatible !== false
        && !pkg.demoFixture.excludedStarters?.includes(starter.id),
      );
      const prompt = buildDeclarativePrompt(pkg, starter, scope, demoAllowed);
      const example = demoAllowed ? pkg.demoFixture!.id : undefined;
      if (starter.template) {
        const intent = withStarterInputs({ packageId: pkg.id, templateId: starter.template, inputs: { ...scope, ...(pkg.demoFixture ? { useDemoData: demoAllowed } : {}) } });
        const request = tp(`workflows.templates.${starter.template}.prompt`, { ...intent.inputs, defaultValue: prompt });
        await onPick(request, example, intent);
      } else await onPick(prompt, example);
    } finally {
      setLaunchingId(null);
    }
  };

  if (starters.length === 0) return null;

  return (
    <div className="space-y-3">
      {!compactHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">{pkgTitle}</span>
            {pkg.tier && (
              <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px] font-medium text-muted">
                {tierShortLabel(tp, pkg.tier)}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(pkg.connectors ?? []).map((connector) => {
              const state = connectorStates[connector.id];
              if (!state || state === "unknown") return null;
              if (state === "connected") {
                return (
                  <span key={connector.id} className="inline-flex items-center gap-1 text-[11px] text-muted">
                    <CheckCircle2 size={12} className="text-ok" />
                    {connectorLabel(connector.id, connector.label)}
                  </span>
                );
              }
              return inRouter ? (
                <ConnectorsSettingsLink
                  key={connector.id}
                  label={connectorLabel(connector.id, connector.label)}
                  className="inline-flex items-center gap-1 rounded-full border border-warn/40 bg-warn/10 px-2 py-0.5 text-[11px] font-medium text-warn hover:bg-warn/20"
                />
              ) : (
                <span key={connector.id} className="inline-flex items-center gap-1 text-[11px] text-warn">
                  <AlertCircle size={11} />
                  {connectorLabel(connector.id, connector.label)}
                </span>
              );
            })}
            {hasScopeControls && (
              <button
                type="button"
                onClick={() => setScopeOpen((open) => !open)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                  scopeOpen
                    ? "border-accent/50 bg-accent/10 text-accent"
                    : "border-border bg-surface text-muted hover:text-text",
                )}
              >
                <SlidersHorizontal size={11} />
                <span>{t(scopeOpen ? "starters.scope.hideConfigure" : "starters.scope.configure")}</span>
                <ChevronDown size={11} className={cn("transition-transform", scopeOpen && "rotate-180")} />
              </button>
            )}
          </div>
        </div>
      )}

      {hasScopeControls && scopeOpen && (
        <div className="rounded-card border border-border bg-surface p-3 text-xs shadow-sm">
          {(pkg.scopeSchema?.length ?? 0) > 0 && (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {pkg.scopeSchema!.map((field) => {
                const value = scope[field.key];
                return (
                  <label key={field.key} className="min-w-0">
                    <span className="block text-[11px] font-medium text-muted">{workflowFieldLabel(tp, field.label)}</span>
                    {field.kind === "choice" ? (
                      <select
                        value={String(value ?? "")}
                        onChange={(e) => setScope((prev) => ({ ...prev, [field.key]: e.target.value }))}
                        className="mt-1 w-full rounded-input border border-border bg-bg px-2 py-1.5 text-xs text-text outline-none focus:border-accent"
                      >
                        {(field.choices ?? []).map((choice) => {
                          const opt = typeof choice === "string" ? { value: choice, label: choice } : choice;
                          return <option key={opt.value} value={opt.value}>{opt.label}</option>;
                        })}
                      </select>
                    ) : field.kind === "boolean" ? (
                      <span className="mt-1.5 flex items-center gap-1.5 text-xs text-text">
                        <input
                          type="checkbox"
                          checked={Boolean(value)}
                          onChange={(e) => setScope((prev) => ({ ...prev, [field.key]: e.target.checked }))}
                          className="h-3.5 w-3.5 rounded border-border accent-accent"
                        />
                        <span>{field.description ?? workflowFieldLabel(tp, field.label)}</span>
                      </span>
                    ) : (
                      <input
                        type={field.kind === "number" ? "number" : "text"}
                        min={field.min}
                        max={field.max}
                        value={String(value ?? "")}
                        placeholder={field.placeholder}
                        onChange={(e) =>
                          setScope((prev) => ({
                            ...prev,
                            [field.key]: field.kind === "number" ? Number(e.target.value) : e.target.value,
                          }))
                        }
                        className="mt-1 w-full rounded-input border border-border bg-bg px-2 py-1.5 text-xs text-text outline-none focus:border-accent"
                      />
                    )}
                  </label>
                );
              })}
            </div>
          )}
          {pkg.demoFixture && (
            <label className="mt-2.5 flex cursor-pointer items-center gap-1.5 border-t border-border/70 pt-2 text-[11.5px] text-text">
              <input
                type="checkbox"
                checked={useDemo}
                onChange={(e) => setUseDemo(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>
                {tp(`skills.research.demoFixtures.${pkg.demoFixture.id}`, {
                  defaultValue: pkg.demoFixture.label ?? pkg.demoFixture.id,
                })}
              </span>
            </label>
          )}
        </div>
      )}

      {blockedConnector && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-text"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertCircle size={14} className="shrink-0 text-warn" />
            <span>{t("starters.workbench.connectorRequired", { connector: blockedConnector })}</span>
          </span>
          {inRouter && (
            <ConnectorsSettingsLink
              label={t("starters.scope.mpConfigureLink")}
              className="shrink-0 rounded-input border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-surface-2"
            />
          )}
        </div>
      )}

      <div className="grid gap-2.5 sm:grid-cols-2">
        {starters.map((starter) => (
          <button
            key={starter.id}
            type="button"
            disabled={launchingId !== null}
            onClick={() => void handleLaunch(starter)}
            className="group flex min-w-0 flex-col justify-between gap-2 rounded-card border border-border bg-surface p-3.5 text-left transition-all hover:border-accent/45 hover:bg-surface-2/70 hover:shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-accent ring-1 ring-border/70 transition-colors group-hover:bg-accent/10">
                {pkg.tier === "domain" ? <FlaskConical size={15} strokeWidth={1.75} /> : <Sparkles size={15} strokeWidth={1.75} />}
              </span>
              <ArrowUpRight
                size={14}
                aria-hidden
                className="mt-0.5 shrink-0 text-muted/50 transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-accent"
              />
            </div>
            <div className="min-w-0">
              <span className="block break-words text-[13.5px] font-medium leading-snug text-text">{starterTitle(starter)}</span>
              {starterDescription(starter) && (
                <span className="mt-1 block break-words text-xs leading-relaxed text-muted">{starterDescription(starter)}</span>
              )}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
