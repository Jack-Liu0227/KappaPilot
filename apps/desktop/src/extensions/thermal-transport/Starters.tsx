import type { WorkflowStarterIntent } from "@ai4s/shared";
import type { WorkflowDefinition } from "@ai4s/sdk";
import { thermalExampleWorkflow } from "../../../../../runtime/extensions/domains/thermal-transport/workflows";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useInRouterContext, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  FileSearch,
  FlaskConical,
  Gauge,
  Loader2,
  Network,
  RefreshCw,
  SlidersHorizontal,
  Thermometer,
  Waves,
  Wrench,
} from "lucide-react";
import i18n from "@/i18n";
import manifest from "../../../../../runtime/extensions/domains/thermal-transport/extension.json";
import { cn } from "@/lib/cn";
import { getClient } from "@/lib/runtime";
import { toast } from "@/lib/toast";
import { withStarterInputs } from "@/lib/starterInputs";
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
  useExampleInputs?: boolean;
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

function usesExampleInputs(scope: StarterScope) {
  return scope.useExampleInputs !== false && (!scope.materialSystem.trim() || scope.materialSystem.trim() === DEFAULT_THERMAL_SCOPE.materialSystem);
}

export function thermalStarterIntent(id: WorkflowStarterId, scope: StarterScope = DEFAULT_THERMAL_SCOPE): WorkflowStarterIntent {
  const direction = scope.objective ?? "minimize";
  const bound = scope.threshold?.trim();
  const materialSystem = scope.materialSystem.trim() || DEFAULT_THERMAL_SCOPE.materialSystem;
  const temperatureK = cleanNumber(scope.temperatureK, 300, 10, 2000);
  const candidateBudget = cleanNumber(scope.candidateBudget, DEFAULT_THERMAL_SCOPE.candidateBudget, 1, 20);
  const language = (i18n.resolvedLanguage ?? i18n.language).startsWith("zh") ? "zh" : "en";
  const target = bound ? direction + (direction === "maximize" ? " >= " : " <= ") + bound : direction;
  const common = { materialSystem, temperatureK, useDemoData: scope.useDemoData };
  const inputs = ((): WorkflowStarterIntent["inputs"] => {
    switch (id) {
      case "inverse-design": return { ...common, candidateBudget, target, language, candidateSource: "auto" };
      case "ai4kappa-screen": return { ...common, candidateBudget, target };
      case "experimental-feedback": return { useDemoData: scope.useDemoData, batchSize: candidateBudget, language };
      case "literature-review": return {
        materialSystem: materialSystem === DEFAULT_THERMAL_SCOPE.materialSystem ? "Silver chalcogenide lattice thermal conductivity"
          : /thermal|thermoelectric|conductivity|phonon|热导|热输运|热电|声子/i.test(materialSystem) ? materialSystem : materialSystem + " lattice thermal conductivity",
        language, searchPublic: true, searchLimit: 20, literatureInput: "",
      };
      case "literature-data": return { ...common, candidateBudget };
      case "phonon-spectrum": return common;
      case "phono3py-bte": return usesExampleInputs(scope) && !scope.useDemoData ? { temperatureK, useDemoData: false } : common;
      case "synthesis-plan": case "crystal-design": return { ...common, candidateBudget };
    }
  })();
  const intent = { packageId: manifest.id, templateId: id, inputs };
  return usesExampleInputs(scope) && (!scope.useDemoData || ["literature-review", "experimental-feedback", "crystal-design", "literature-data"].includes(id)) ? withStarterInputs(intent) : intent;
}

export const thermalDesignIntent = (scope = DEFAULT_THERMAL_SCOPE) => thermalStarterIntent("inverse-design", scope);

export function buildStarterPrompt(id: WorkflowStarterId, rawScope: StarterScope = DEFAULT_THERMAL_SCOPE): string {
  const t = i18n.getFixedT(i18n.resolvedLanguage ?? i18n.language, "session");
  const rawMaterial = rawScope.materialSystem.trim();
  const isDefaultMaterial = !rawMaterial || rawMaterial === DEFAULT_THERMAL_SCOPE.materialSystem;
  const material = id === "phono3py-bte" && usesExampleInputs(rawScope) && !rawScope.useDemoData
    ? t("starters.phono3py-bte.benchmark") : isDefaultMaterial ? t("starters.scope.materialPlaceholder") : rawMaterial;
  const tempK = cleanNumber(rawScope.temperatureK, 300, 10, 2000);
  const budget = cleanNumber(rawScope.candidateBudget, DEFAULT_THERMAL_SCOPE.candidateBudget, 1, 20);
  if (id === "literature-review") {
    return [t("starters.literature-review.prompt", { material }), ...(usesExampleInputs(rawScope) ? [t("starters.workbench.reviewInputs")] : []), t("starters.prompts.language")].join(" ");
  }
  if (id === "experimental-feedback" && usesExampleInputs(rawScope)) return [t("starters.workbench.practiceFeedback"), t("starters.prompts.language")].join(" ");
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
    usesExampleInputs(rawScope) && (id === "literature-data" || id === "crystal-design") ? t(`starters.workbench.samplePrompts.${id}`, { material, tempK, budget }) : t(`starters.${id}.prompt`, { material, tempK, budget }),
    usesExampleInputs(rawScope) && !rawScope.useDemoData ? t("starters.workbench.bundledInputs") : t(`starters.${id}.${rawScope.useDemoData ? "demoInputs" : "workspaceInputs"}`),
    t("starters.prompts.scope", { material }),
    ["inverse-design", "ai4kappa-screen", "synthesis-plan"].includes(id)
      ? t("starters.prompts.objective", { target }) : "",
    rawScope.useDemoData && isDefaultMaterial ? t("starters.prompts.demoScope") : "",
    rawScope.useDemoData ? t("starters.prompts.demoPolicy") : usesExampleInputs(rawScope) ? "" : t("starters.prompts.workspacePolicy"),
    t("starters.prompts.present"),
    t(id === "inverse-design" ? "starters.prompts.managed" : "starters.prompts.continuity"),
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

export function ThermalStarters({ workspace, onPick, showCards = true, inConversation = false, embedded = false }: {
  workspace?: string;
  sessionId?: string;
  onPick: (prompt: string, example?: string, workflow?: WorkflowStarterIntent) => void | Promise<void>;
  /** Compact split panes retain the invitation without a scrolling card list. */
  showCards?: boolean;
  inConversation?: boolean;
  embedded?: boolean;
}) {
  const { t } = useTranslation("session");
  const inRouter = useInRouterContext();
  const [scope, setScope] = useState<StarterScope>(DEFAULT_THERMAL_SCOPE);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [showAnalyses, setShowAnalyses] = useState(false);
  const [launchingId, setLaunchingId] = useState<WorkflowStarterId | null>(null);
  const [envInstalled, setEnvInstalled] = useState<boolean | null>(null);
  const [engineStatus, setEngineStatus] = useState<{ engine: string; ready: boolean; preparing: boolean } | null>(null);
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
    if (!showCards) return;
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
            setEngineStatus({
              engine: status.defaultEngine ?? status.engine,
              ready: status.ready,
              preparing: !status.ready && (status.installationState === "installing" || status.installationPhase === "warmingSdk"),
            });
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
  }, [showCards, setupGen, workspace]);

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
        if (currentMp !== "connected" && !usesExampleInputs(scope)) {
          setMpBlockedStarter(starter.id);
          toast.error(t("starters.scope.mpRequiredToast"));
          return;
        }
      }
      setMpBlockedStarter(null);
      const prompt = buildStarterPrompt(starter.id, scope);
      const example = scope.useDemoData && !["literature-review", "experimental-feedback"].includes(starter.id) ? "ag-chalcogenide-thermal" : undefined;
      await onPick(prompt, example, thermalStarterIntent(starter.id, scope));
    } finally {
      setLaunchingId(null);
    }
  };

  const direction = scope.objective ?? "minimize";
  const bound = scope.threshold?.trim();
  const target = [
    t(direction === "maximize" ? "starters.scope.maximizeShort" : "starters.scope.minimizeShort"),
    bound ? `${direction === "maximize" ? "≥" : "≤"} ${bound} W/(m·K)` : "",
  ].filter(Boolean).join(" · ");
  const materialDisplay =
    scope.materialSystem === DEFAULT_THERMAL_SCOPE.materialSystem
      ? t("starters.scope.materialPlaceholder")
      : scope.materialSystem;

  return (
    <div className="space-y-3">
      {!inConversation && !embedded && (
        <div className="text-center">
          <div className="text-[10.5px] font-medium uppercase tracking-[0.2em] text-muted">{t("starters.newSession")}</div>
          <h2 className="mt-2.5 font-serif text-[26px] leading-tight text-text">{t("starters.heading")}</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">{showCards ? t("starters.subheading") : t("starters.subheadingNoCards")}</p>
        </div>
      )}
      {showCards && (
        <>
          <div className="rounded-card border border-border bg-surface shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs sm:px-3.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-muted">
                <span className="max-w-[240px] truncate font-medium text-text" title={materialDisplay}>
                  {materialDisplay}
                </span>
                <span aria-hidden>·</span>
                <span>{scope.temperatureK} K</span>
                <span aria-hidden>·</span>
                <span>≤{scope.candidateBudget}</span>
                <span aria-hidden>·</span>
                <span>{target}</span>
                {scope.useDemoData && (
                  <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[10.5px] font-medium text-accent">
                    {t("starters.scope.demoBadge")}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {engineStatus && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                    {engineStatus.ready
                      ? <CheckCircle2 size={12} className="text-ok" />
                      : engineStatus.preparing
                        ? <Loader2 size={11} className="animate-spin text-muted" />
                        : <Wrench size={11} className="text-warn" />}
                    {engineStatus.ready
                      ? t("starters.scope.engineReady", { engine: engineStatus.engine })
                      : engineStatus.preparing
                        ? t("starters.scope.enginePreparing", { engine: engineStatus.engine })
                        : t("starters.scope.engineMissing", { engine: engineStatus.engine })}
                  </span>
                )}
                {mpStatus !== "unknown" && (
                  mpStatus === "connected" ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                      <CheckCircle2 size={12} className="text-ok" />
                      {t("starters.scope.mpReady")}
                    </span>
                  ) : inRouter ? (
                    <RouterConnectorsLink
                      label={mpStatus === "failed" ? t("starters.scope.mpFailedSetup") : t("starters.scope.mpSetup")}
                      className="inline-flex items-center gap-1 rounded-full border border-warn/40 bg-warn/10 px-2 py-0.5 text-[11px] font-medium text-warn hover:bg-warn/20"
                    />
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] text-warn">
                      <AlertCircle size={11} />
                      {mpStatus === "failed" ? t("starters.scope.mpFailed") : t("starters.scope.mpMissing")}
                    </span>
                  )
                )}
                {isTauri && envInstalled !== null && (
                  envInstalled ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                      <CheckCircle2 size={12} className="text-ok" />
                      {t("starters.scope.envReady")}
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={thermalBusy}
                      onClick={() => void useSetupStore.getState().enableThermalEnv()}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-text hover:bg-surface disabled:opacity-60"
                    >
                      {thermalBusy ? <Loader2 size={11} className="animate-spin" /> : <Wrench size={11} />}
                      {thermalBusy ? t("starters.scope.envSettingUp") : t("starters.scope.envSetup")}
                    </button>
                  )
                )}
                <button
                  type="button"
                  onClick={() => setScopeOpen((open) => !open)}
                  aria-expanded={scopeOpen}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                    scopeOpen
                      ? "border-accent/50 bg-accent/10 text-accent"
                      : "border-border bg-bg text-muted hover:text-text",
                  )}
                >
                  <SlidersHorizontal size={11} />
                  <span>{t(scopeOpen ? "starters.scope.hideConfigure" : "starters.scope.configure")}</span>
                  <ChevronDown size={11} className={cn("transition-transform", scopeOpen && "rotate-180")} />
                </button>
              </div>
            </div>

            {scopeOpen && (
              <div className="border-t border-border/70 px-3 py-3 text-xs sm:px-3.5">
                <button type="button" aria-pressed={scope.useExampleInputs !== false} className="mb-2 rounded-input border border-border px-2 py-1 text-xs text-text" onClick={() => setScope(previous => ({ ...previous, useExampleInputs: previous.useExampleInputs === false }))}>
                  {t(scope.useExampleInputs === false ? "starters.workbench.ownInputs" : "starters.workbench.sampleInputs")}
                </button>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_84px_84px]">
                  <label className="min-w-0">
                    <span className="block text-[11px] font-medium text-muted">{t("starters.scope.materialLabel")}</span>
                    <input
                      type="text"
                      value={materialDisplay}
                      onChange={(e) => setScope((s) => ({ ...s, materialSystem: e.target.value }))}
                      placeholder={t("starters.scope.materialPlaceholder")}
                      className="mt-1 w-full rounded-input border border-border bg-bg px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent"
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
                      className="mt-1 w-full rounded-input border border-border bg-bg px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent"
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
                      className="mt-1 w-full rounded-input border border-border bg-bg px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent"
                    />
                  </label>
                </div>
                <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="min-w-0">
                    <span className="block text-[11px] font-medium text-muted">{t("starters.scope.objective")}</span>
                    <select
                      value={scope.objective}
                      onChange={(e) => setScope((s) => ({ ...s, objective: e.target.value === "maximize" ? "maximize" : "minimize", threshold: "" }))}
                      className="mt-1 w-full rounded-input border border-border bg-bg px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent"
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
                      className="mt-1 w-full rounded-input border border-border bg-bg px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent"
                    />
                  </label>
                </div>
                <label className="mt-2.5 flex cursor-pointer items-center gap-1.5 border-t border-border/60 pt-2 text-[11.5px] text-text">
                  <input
                    type="checkbox"
                    checked={scope.useDemoData}
                    onChange={(e) => setScope((s) => ({ ...s, useDemoData: e.target.checked }))}
                    className="h-3.5 w-3.5 rounded border-border accent-accent"
                  />
                  <span>{t("starters.scope.useDemoLabel")}</span>
                </label>
              </div>
            )}
          </div>

          {mpBlockedStarter && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-text"
            >
              <span className="inline-flex items-center gap-1.5">
                <AlertCircle size={14} className="shrink-0 text-warn" />
                <span>{t("starters.scope.mpRequiredBlock")}</span>
              </span>
              {inRouter && (
                <RouterConnectorsLink
                  label={t("starters.scope.mpConfigureLink")}
                  className="shrink-0 rounded-input border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-surface-2"
                />
              )}
            </div>
          )}

          <div className="grid gap-2.5 sm:grid-cols-2">
            {WORKFLOW_STARTERS.filter((starter) => manifest.featuredStarters.includes(starter.id)).map((starter, index) => {
              const mpUnavailable = Boolean(starter.requiresMpMcp && mpStatus !== "unknown" && mpStatus !== "connected");
              const featured = index === 0;
              return (
                <button
                  key={starter.id}
                  type="button"
                  disabled={launchingId !== null}
                  onClick={() => void handlePick(starter)}
                  className={cn(
                    "group flex min-w-0 text-left transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-65",
                    featured
                      ? "items-center gap-3.5 rounded-card border border-accent/35 bg-accent/[0.04] p-4 hover:border-accent/65 hover:bg-accent/[0.08] sm:col-span-2"
                      : "flex-col justify-between gap-2.5 rounded-card border border-border bg-surface p-3.5 hover:border-accent/45 hover:bg-surface-2/70 hover:shadow-card",
                    mpUnavailable && "opacity-80",
                  )}
                >
                  {featured ? (
                    <>
                      <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent ring-1 ring-accent/25">
                        {starter.icon}
                      </span>
                      <span className="min-w-0 flex-1 break-words">
                        <span className="block text-[14px] font-semibold text-text">{t(starter.titleKey)}</span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-muted">{t(starter.descriptionKey)}</span>
                      </span>
                      <ArrowUpRight
                        size={16}
                        aria-hidden
                        className="shrink-0 text-accent/70 transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-accent"
                      />
                    </>
                  ) : (
                    <>
                      <div className="flex w-full items-start justify-between gap-2">
                        <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-accent ring-1 ring-border/70 transition-colors group-hover:bg-accent/10">
                          {starter.icon}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {starter.requiresMpMcp && (
                            <span
                              className={cn(
                                "rounded-full px-2 py-0.5 text-[10px] font-medium",
                                mpUnavailable
                                  ? "bg-warn/15 text-warn"
                                  : "bg-surface-2 text-muted",
                              )}
                            >
                              {t("starters.scope.mpBadge")}
                            </span>
                          )}
                          <ArrowUpRight
                            size={14}
                            aria-hidden
                            className="shrink-0 text-muted/50 transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-accent"
                          />
                        </div>
                      </div>
                      <span className="min-w-0 break-words">
                        <span className="block text-[13.5px] font-medium leading-snug text-text">{t(starter.titleKey)}</span>
                        <span className="mt-1 block text-xs leading-relaxed text-muted">{t(starter.descriptionKey)}</span>
                      </span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
          <button type="button" aria-expanded={showAnalyses} onClick={() => setShowAnalyses((open) => !open)} className="flex w-full items-center justify-between rounded-input border border-border px-3 py-2.5 text-left text-xs font-medium text-text hover:bg-surface-2">{t("starters.individual", { count: WORKFLOW_STARTERS.filter((item) => !manifest.featuredStarters.includes(item.id)).length })}<ChevronDown size={14} className={cn(showAnalyses && "rotate-180")} /></button>
          {showAnalyses && <ul className="divide-y divide-faint rounded-card border border-border bg-surface">{WORKFLOW_STARTERS.filter((item) => !manifest.featuredStarters.includes(item.id)).map((starter) => <li key={starter.id}><button type="button" disabled={launchingId !== null} onClick={() => void handlePick(starter)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2 disabled:opacity-60"><span className="shrink-0 text-accent">{starter.icon}</span><span className="min-w-0 flex-1"><span className="block text-[13px] font-medium text-text">{t(starter.titleKey)}</span><span className="mt-0.5 block text-xs text-muted">{t(starter.descriptionKey)}</span></span>{starter.requiresMpMcp && <span className="shrink-0 rounded bg-surface-2 px-2 py-1 text-[10px] text-muted">{t("starters.scope.mpBadge")}</span>}<ArrowUpRight size={13} aria-hidden className="shrink-0 text-muted" /></button></li>)}</ul>}
        </>
      )}
    </div>
  );
}

export const thermalUI = {
  id: "thermal-transport",
  Panel: ThermalStarters,
  async exampleDefinition(intent: WorkflowStarterIntent, base: WorkflowDefinition) {
    const id = intent.templateId;
    const offline = ["literature-data", "crystal-design"].includes(id) && await checkMpMcpStatus() !== "connected";
    const usesPracticeSample = id === "experimental-feedback"
      && (Boolean(intent.inputs.useDemoData) || String(intent.inputs.measurementsPath ?? "").includes("practice.csv"));
    if (!offline && !usesPracticeSample) return base;
    const variant = thermalExampleWorkflow(id, base, offline);
    variant.title = i18n.t("session:starters.workbench.exampleTitles." + id, { defaultValue: base.title });
    variant.goal = i18n.t("session:starters.workbench.exampleGoals." + id, { defaultValue: base.goal });
    return variant;
  },
  subheadingKey: "session:starters.subheading",
  featuredStarters: [
    {
      id: "inverse-design",
      titleKey: "session:starters.inverse-design.title",
      descriptionKey: "session:starters.inverse-design.description",
      workflow: () => thermalDesignIntent(),
      prompt: () => buildStarterPrompt("inverse-design", DEFAULT_THERMAL_SCOPE),
    },
    {
      id: "literature-review",
      titleKey: "session:starters.literature-review.title",
      descriptionKey: "session:starters.literature-review.description",
      workflow: () => thermalStarterIntent("literature-review"),
      prompt: () => buildStarterPrompt("literature-review", DEFAULT_THERMAL_SCOPE),
    },
  ],
  palette: WORKFLOW_STARTERS.map((item) => ({
    id: item.id,
    titleKey: item.titleKey,
    icon: item.icon,
    workflow: () => thermalStarterIntent(item.id),
    async prepare() {

      return buildStarterPrompt(item.id);
    },
  })),
};
