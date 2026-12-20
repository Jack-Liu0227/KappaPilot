import { useResearchCatalog } from "@/lib/useResearchCatalog";
import { enabledTemplates } from "@/lib/research";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useInRouterContext, useNavigate } from "react-router-dom";
import { AlertCircle, CheckCircle2, ChevronRight, FileSearch, FlaskConical, Gauge, Loader2, Network, RefreshCw, Thermometer, Waves, Wrench } from "lucide-react";
import i18n from "@/i18n";
import { cn } from "@/lib/cn";
import { getClient } from "@/lib/runtime";
import { toast } from "@/lib/toast";
import { isTauri, thermalEnvStatus } from "@/lib/tauri";
import { useSetupStore } from "@/lib/setup";
import { getWorkflowClient } from "@/lib/workflow";

export type WorkflowStarterId =
  | "inverse-design"
  | "literature-review"
  | "literature-data"
  | "crystal-design"
  | "ai4kappa-screen"
  | "phonon-spectrum"
  | "phono3py-bte"
  | "synthesis-plan"
  | "experimental-feedback";

export interface StarterScope {
  materialSystem: string;
  temperatureK: number;
  candidateBudget: number;
  useDemoData: boolean;
  objective?: "minimize" | "maximize";
  threshold?: string;
}

export const DEFAULT_THERMAL_SCOPE: StarterScope = {
  materialSystem: "Ag-based chalcogenides (<= 4 elements: Ag + S/Se/Te)",
  temperatureK: 300,
  candidateBudget: 2,
  useDemoData: false,
  objective: "minimize",
  threshold: "",
};

export interface WorkflowStarter {
  id: WorkflowStarterId;
  icon: React.ReactNode;
  /** Display keys are shared by the welcome cards and command palette. */
  titleKey: `starters.${WorkflowStarterId}.title`;
  descriptionKey: `starters.${WorkflowStarterId}.description`;
  /** Requires the Materials Project MCP connector (`materials-project`) to be connected. */
  requiresMpMcp?: boolean;
}

export type MpMcpStatus = "unknown" | "connected" | "failed" | "missing";

export async function checkMpMcpStatus(): Promise<MpMcpStatus> {
  const client = typeof getClient === "function" ? getClient() : null;
  if (!client || typeof client.listMcpServers !== "function") return "unknown";
  try {
    const servers = await client.listMcpServers();
    const mp = servers.find((s) => s.name === "materials-project");
    if (!mp) return "missing";
    return mp.status === "connected" ? "connected" : "failed";
  } catch {
    return "unknown";
  }
}

function cleanNumber(value: number, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function buildStarterPrompt(id: WorkflowStarterId, rawScope: StarterScope = DEFAULT_THERMAL_SCOPE): string {
  const t = i18n.getFixedT(i18n.resolvedLanguage ?? i18n.language, "session");
  const rawMaterial = rawScope.materialSystem.trim();
  const isDefaultMaterial = !rawMaterial || rawMaterial === DEFAULT_THERMAL_SCOPE.materialSystem;
  const material = isDefaultMaterial ? t("starters.scope.materialPlaceholder") : rawMaterial;
  const tempK = cleanNumber(rawScope.temperatureK, 300, 10, 2000);
  const budget = cleanNumber(rawScope.candidateBudget, DEFAULT_THERMAL_SCOPE.candidateBudget, 1, 20);
  if (id === "experimental-feedback") {
    return [
      t("starters.experimental-feedback.prompt", { material, tempK, budget }),
      t("starters.experimental-feedback.workspaceInputs"), t("starters.prompts.workspacePolicy"),
      t("starters.prompts.present"), t("starters.prompts.continuity"), t("starters.prompts.language"),
    ].join(" ");
  }
  const direction = rawScope.objective ?? "minimize";
  const bound = rawScope.threshold?.trim();
  const target = bound ? `${direction} ${direction === "maximize" ? ">=" : "<="} ${bound}` : direction;
  return [
    t(`starters.${id}.prompt`, { material, tempK, budget }),
    t(`starters.${id}.${rawScope.useDemoData ? "demoInputs" : "workspaceInputs"}`),
    t("starters.prompts.scope", { material }),
    ["inverse-design", "ai4kappa-screen", "synthesis-plan"].includes(id)
      ? t("starters.prompts.objective", { target }) : "",
    rawScope.useDemoData && isDefaultMaterial ? t("starters.prompts.demoScope") : "",
    t(rawScope.useDemoData ? "starters.prompts.demoPolicy" : "starters.prompts.workspacePolicy"),
    t("starters.prompts.present"),
    t("starters.prompts.continuity"),
    t("starters.prompts.language"),
  ].filter(Boolean).join(" ");
}

/** The send lifecycle stages demo data in the destination session's workspace. */
export const WORKFLOW_STARTERS: readonly WorkflowStarter[] = [
  {
    id: "inverse-design", icon: <Thermometer size={17} strokeWidth={1.75} />,
    titleKey: "starters.inverse-design.title", descriptionKey: "starters.inverse-design.description",
  },
  {
    id: "literature-review", icon: <FileSearch size={17} strokeWidth={1.75} />,
    titleKey: "starters.literature-review.title", descriptionKey: "starters.literature-review.description",
  },
  {
    id: "literature-data", icon: <FileSearch size={17} strokeWidth={1.75} />,
    titleKey: "starters.literature-data.title", descriptionKey: "starters.literature-data.description",
    requiresMpMcp: true,
  },
  {
    id: "crystal-design", icon: <Network size={17} strokeWidth={1.75} />,
    titleKey: "starters.crystal-design.title", descriptionKey: "starters.crystal-design.description",
    requiresMpMcp: true,
  },
  {
    id: "ai4kappa-screen", icon: <Gauge size={17} strokeWidth={1.75} />,
    titleKey: "starters.ai4kappa-screen.title", descriptionKey: "starters.ai4kappa-screen.description",
  },
  {
    id: "phonon-spectrum", icon: <Waves size={17} strokeWidth={1.75} />,
    titleKey: "starters.phonon-spectrum.title", descriptionKey: "starters.phonon-spectrum.description",
  },
  {
    id: "phono3py-bte", icon: <Thermometer size={17} strokeWidth={1.75} />,
    titleKey: "starters.phono3py-bte.title", descriptionKey: "starters.phono3py-bte.description",
  },
  {
    id: "synthesis-plan", icon: <FlaskConical size={17} strokeWidth={1.75} />,
    titleKey: "starters.synthesis-plan.title", descriptionKey: "starters.synthesis-plan.description",
  },
  {
    id: "experimental-feedback", icon: <RefreshCw size={17} strokeWidth={1.75} />,
    titleKey: "starters.experimental-feedback.title", descriptionKey: "starters.experimental-feedback.description",
  },
];

function RouterConnectorsLink({ label, className }: { label: string; className: string }) {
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

export function WorkflowStarters({ workspace, onPick, showCards = true, inConversation = false }: {
  workspace?: string;
  onPick: (prompt: string, example?: string) => void | Promise<void>;
  /** Compact split panes retain the invitation without a scrolling card list. */
  showCards?: boolean;
  inConversation?: boolean;
}) {
  const { t } = useTranslation("session");
  const inRouter = useInRouterContext();
  const { catalog } = useResearchCatalog(workspace);
  const { t: pages } = useTranslation("pages");
  const toolboxLabel = pages("skills.research.tools");
  const thermal = enabledTemplates(catalog, "inverse-design");
  const [scope, setScope] = useState<StarterScope>(DEFAULT_THERMAL_SCOPE);
  const [launchingId, setLaunchingId] = useState<WorkflowStarterId | null>(null);
  const [envInstalled, setEnvInstalled] = useState<boolean | null>(null);
  const [engineStatus, setEngineStatus] = useState<{ engine: string; ready: boolean } | null>(null);
  const [mpStatus, setMpStatus] = useState<MpMcpStatus>("unknown");
  const [mpBlockedStarter, setMpBlockedStarter] = useState<WorkflowStarterId | null>(null);
  const thermalBusy = useSetupStore((s) => s.thermalBusy);
  const setupGen = useSetupStore((s) => s.generation);

  const refreshMpStatus = useCallback(async (): Promise<MpMcpStatus> => {
    const next = await checkMpMcpStatus();
    setMpStatus(next);
    if (next === "connected") setMpBlockedStarter(null);
    return next;
  }, []);

  useEffect(() => {
    if (!showCards || !thermal) return;
    let active = true;
    let engineTimer: ReturnType<typeof setTimeout> | undefined;
    if (isTauri) {
      void thermalEnvStatus()
        .then((status) => {
          if (active && status) setEnvInstalled(status.installed);
        })
        .catch(() => {
          if (active) setEnvInstalled(null);
        });
    }
    void checkMpMcpStatus().then((status) => {
      if (active) {
        setMpStatus(status);
        if (status === "connected") setMpBlockedStarter(null);
      }
    });
    const wfClient = getWorkflowClient(workspace);
    if (wfClient) {
      const checkEngine = () => {
        void wfClient.engineStatus()
          .then((status) => {
            if (!active || !status) return;
            setEngineStatus({ engine: status.defaultEngine ?? status.engine, ready: status.ready });
            if (!status.ready && status.installationState === "installing") {
              engineTimer = setTimeout(checkEngine, 2000);
            }
          })
          .catch(() => {
            if (active) setEngineStatus(null);
          });
      };
      checkEngine();
    }
    return () => { active = false; if (engineTimer) clearTimeout(engineTimer); };
  }, [showCards, setupGen, workspace, thermal]);

  const handlePick = async (starter: WorkflowStarter) => {
    if (launchingId) return;
    if (["inverse-design", "ai4kappa-screen", "synthesis-plan"].includes(starter.id)
      && scope.threshold && !(Number.isFinite(Number(scope.threshold)) && Number(scope.threshold) > 0)) {
      toast.error(t("starters.scope.invalidThreshold"));
      return;
    }
    setLaunchingId(starter.id);
    try {
      if (starter.requiresMpMcp) {
        const currentMp = await refreshMpStatus();
        if (currentMp !== "connected") {
          setMpBlockedStarter(starter.id);
          toast.error(t("starters.scope.mpRequiredToast"));
          return;
        }
      }
      setMpBlockedStarter(null);
      await onPick(buildStarterPrompt(starter.id, scope), scope.useDemoData && starter.id !== "experimental-feedback" ? "ag-chalcogenide-thermal" : undefined);
    } finally {
      setLaunchingId(null);
    }
  };

  return (
    <div className={cn("flex w-full min-w-0 flex-col items-center justify-center px-4 py-6", showCards && !inConversation && "min-h-[62vh]")}>
      <div className="w-full min-w-0 max-w-[540px]">
        {catalog && inRouter && <div className="mb-4 space-y-2 text-center">
          <Link className="text-sm font-medium text-accent hover:underline" to="/skills">{toolboxLabel}</Link>
          {showCards && <div className="flex flex-wrap justify-center gap-2">
            {catalog.workflows.map((flow) => <Link className="rounded-input border border-border px-2 py-1.5 text-xs text-text hover:text-accent"
              key={flow.id} to={"/workflows?template=flow-" + flow.id + (workspace ? "&workspace=" + encodeURIComponent(workspace) : "")}>{flow.title}</Link>)}
          </div>}
        </div>}
        {thermal && !inConversation && <div className="text-center">
          <div className="text-[10.5px] font-medium uppercase tracking-[0.2em] text-muted">{t("starters.newSession")}</div>
          <h2 className="mt-2.5 font-serif text-[26px] leading-tight text-text">{t("starters.heading")}</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">{showCards ? t("starters.subheading") : t("starters.subheadingNoCards")}</p>
        </div>}
        {thermal && showCards && (
          <>
            <div className="mt-5 rounded-card border border-border bg-surface px-3 py-2.5 text-xs shadow-sm sm:px-4">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_76px_76px]">
                <label className="min-w-0">
                  <span className="block text-[11px] font-medium text-muted">{t("starters.scope.materialLabel")}</span>
                  <input
                    type="text"
                    value={scope.materialSystem === DEFAULT_THERMAL_SCOPE.materialSystem ? t("starters.scope.materialPlaceholder") : scope.materialSystem}
                    onChange={(e) => setScope((s) => ({ ...s, materialSystem: e.target.value }))}
                    placeholder={t("starters.scope.materialPlaceholder")}
                    className="mt-1 w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-text outline-none focus:border-accent"
                  />
                </label>
                <label className="min-w-0">
                  <span className="block text-[11px] font-medium text-muted">{t("starters.scope.temperatureLabel")}</span>
                  <input
                    type="number"
                    min={10}
                    max={2000}
                    value={scope.temperatureK}
                    onChange={(e) => setScope((s) => ({ ...s, temperatureK: Number(e.target.value) || 300 }))}
                    className="mt-1 w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-text outline-none focus:border-accent"
                  />
                </label>
                <label className="min-w-0">
                  <span className="block text-[11px] font-medium text-muted">{t("starters.scope.budgetLabel")}</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={scope.candidateBudget}
                    onChange={(e) => setScope((s) => ({ ...s, candidateBudget: Number(e.target.value) || 4 }))}
                    className="mt-1 w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-text outline-none focus:border-accent"
                  />
                </label>
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="min-w-0">
                  <span className="block text-[11px] font-medium text-muted">{t("starters.scope.objective")}</span>
                  <select
                    value={scope.objective}
                    onChange={(e) => setScope((s) => ({ ...s, objective: e.target.value === "maximize" ? "maximize" : "minimize", threshold: "" }))}
                    className="mt-1 w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-text focus:border-accent"
                  >
                    <option value="minimize">{t("starters.scope.minimize")}</option>
                    <option value="maximize">{t("starters.scope.maximize")}</option>
                  </select>
                </label>
                <label className="min-w-0">
                  <span className="block text-[11px] font-medium text-muted">
                    {t(scope.objective === "maximize" ? "starters.scope.minimum" : "starters.scope.maximum")}
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={scope.threshold}
                    placeholder={t("starters.scope.unbounded")}
                    onChange={(e) => setScope((s) => ({ ...s, threshold: e.target.value }))}
                    className="mt-1 w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-text focus:border-accent"
                  />
                </label>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
                <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-text">
                  <input
                    type="checkbox"
                    checked={scope.useDemoData}
                    onChange={(e) => setScope((s) => ({ ...s, useDemoData: e.target.checked }))}
                    className="h-3.5 w-3.5 rounded border-border accent-accent"
                  />
                  <span>{t("starters.scope.useDemoLabel")}</span>
                </label>
                <div className="flex flex-wrap items-center gap-2.5">
                  {engineStatus && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                      {engineStatus.ready
                        ? <CheckCircle2 size={12} className="text-emerald-600" />
                        : <Wrench size={11} className="text-amber-600" />}
                      {engineStatus.ready
                        ? t("starters.scope.engineReady", { engine: engineStatus.engine })
                        : t("starters.scope.engineMissing", { engine: engineStatus.engine })}
                    </span>
                  )}
                  {mpStatus !== "unknown" && (
                    mpStatus === "connected" ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                        <CheckCircle2 size={12} className="text-emerald-600" />
                        {t("starters.scope.mpReady")}
                      </span>
                    ) : inRouter ? (
                      <RouterConnectorsLink
                        label={mpStatus === "failed" ? t("starters.scope.mpFailedSetup") : t("starters.scope.mpSetup")}
                        className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                      />
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] text-amber-600">
                        <AlertCircle size={11} />
                        {mpStatus === "failed" ? t("starters.scope.mpFailed") : t("starters.scope.mpMissing")}
                      </span>
                    )
                  )}
                  {isTauri && envInstalled !== null && (
                    envInstalled ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                        <CheckCircle2 size={12} className="text-emerald-600" />
                        {t("starters.scope.envReady")}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={thermalBusy}
                        onClick={() => void useSetupStore.getState().enableThermalEnv()}
                        className="inline-flex items-center gap-1 rounded border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-text hover:bg-surface disabled:opacity-60"
                      >
                        {thermalBusy ? <Loader2 size={11} className="animate-spin" /> : <Wrench size={11} />}
                        {thermalBusy ? t("starters.scope.envSettingUp") : t("starters.scope.envSetup")}
                      </button>
                    )
                  )}
                </div>
              </div>
            </div>
            {mpBlockedStarter && (
              <div
                role="alert"
                className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-card border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-text"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertCircle size={14} className="shrink-0 text-amber-600" />
                  <span>{t("starters.scope.mpRequiredBlock")}</span>
                </span>
                {inRouter && (
                  <RouterConnectorsLink
                    label={t("starters.scope.mpConfigureLink")}
                    className="shrink-0 rounded border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-surface-2"
                  />
                )}
              </div>
            )}
            <div className="mt-3 overflow-hidden rounded-card border border-border bg-surface shadow-card">
              {WORKFLOW_STARTERS.map((starter) => {
                const mpUnavailable = Boolean(starter.requiresMpMcp && mpStatus !== "unknown" && mpStatus !== "connected");
                return (
                  <button key={starter.id} type="button" disabled={launchingId !== null} onClick={() => void handlePick(starter)}
                    className={cn(
                      "group flex w-full min-w-0 items-center gap-3 border-t border-border px-3 py-3 text-left transition-colors first:border-t-0 hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent disabled:opacity-70 sm:gap-3.5 sm:px-4 sm:py-3.5",
                      mpUnavailable && "opacity-85",
                    )}>
                    <span aria-hidden={true} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface-2 text-accent ring-1 ring-border transition-colors group-hover:bg-surface">{starter.icon}</span>
                    <span className="min-w-0 flex-1 break-words">
                      <span className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-medium text-text">
                        <span>{t(starter.titleKey)}</span>
                        {starter.requiresMpMcp && (
                          <span
                            className={cn(
                              "rounded px-1.5 py-0.5 text-[10px] font-medium",
                              mpUnavailable
                                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                : "bg-surface-2 text-muted",
                            )}
                          >
                            {t("starters.scope.mpBadge")}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block text-xs leading-snug text-muted">{t(starter.descriptionKey)}</span>
                    </span>
                    <ChevronRight size={16} aria-hidden={true} className="shrink-0 text-muted/60 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-muted" />
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
