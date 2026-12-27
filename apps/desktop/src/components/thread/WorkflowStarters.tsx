import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, FlaskConical, Layers, Sparkles } from "lucide-react";
import { cn } from "@/lib/cn";
import { CORE_RESEARCH_CATALOG } from "@/lib/research";
import { useResearchCatalog } from "@/lib/useResearchCatalog";
import { activeViews, featuredForCatalog, type PanelProps } from "@/extensions/registry";
import { RESEARCH_SKILLS } from "@/components/skills/skillCatalog";
import { DomainStarterPanel } from "./DomainStarterPanel";
import { packageTitle } from "@/lib/workflowPresentation";
import { withStarterInputs } from "@/lib/starterInputs";

const CORE_STARTER_IDS = ["research-planning", "literature-research", "data-modeling", "experiment-design"] as const;
const CORE_STARTER_FLOW: Record<(typeof CORE_STARTER_IDS)[number], string> = {
  "research-planning": "research-planning",
  "literature-research": "review-report",
  "data-modeling": "model-predict",
  "experiment-design": "select-experiment",
};

function coreStarterLaunch(id: (typeof CORE_STARTER_IDS)[number], draft: string) {
  const flowId = CORE_STARTER_FLOW[id];
  const intent = withStarterInputs({
    packageId: "core",
    templateId: "flow-" + flowId,
    inputs: id === "literature-research" || id === "research-planning"
      ? { s0_papers: "", s0_searchPublic: "true", s0_topic: "lattice thermal conductivity, thermoelectric materials" }
      : {},
  });
  return {
    prompt: `${draft} Inspect template "flow-${flowId}" via workflow_list_templates and prepare editable workflow inputs with workflow_prepare_template before running.`,
    intent,
  };
}

export function WorkflowStarters({ workspace, sessionId, onPick, showCards = true, inConversation = false }: PanelProps) {
  const { catalog, error } = useResearchCatalog(workspace);
  const { t, i18n } = useTranslation(["pages", "session"]);
  const translate = t as (key: string, opts?: { defaultValue?: string }) => string;
  const [activeMode, setActiveMode] = useState<string>("workbench");
  const effectiveCatalog = catalog ?? (error ? CORE_RESEARCH_CATALOG : null);
  const customViews = activeViews(effectiveCatalog);
  const customIds = new Set(customViews.map((v) => v.id));
  const featuredItems = featuredForCatalog(effectiveCatalog);
  const publicationId = "publication-literature-review";
  const offersPublication = effectiveCatalog?.packages.some((pkg) =>
    pkg.id === "literature-deep" && pkg.enabled && pkg.templates.includes(publicationId),
  );
  const publicationIntent = offersPublication ? withStarterInputs({
    packageId: "literature-deep", templateId: publicationId,
    inputs: { language: i18n.language.startsWith("zh") ? "zh" : "en" },
  }) : null;

  const capabilityPackages = (effectiveCatalog?.packages ?? []).filter(
    (pkg) => pkg.enabled && !customIds.has(pkg.id) && pkg.tier !== "domain" && (pkg.starters?.length ?? 0) > 0,
  );
  const domainPackages = (effectiveCatalog?.packages ?? []).filter(
    (pkg) => pkg.enabled && pkg.tier === "domain" && (customIds.has(pkg.id) || (pkg.starters?.length ?? 0) > 0),
  );
  const domainTabs = [
    ...customViews.map((view) => ({
      id: view.id,
      title: packageTitle(t, view.id, effectiveCatalog?.packages.find((pkg) => pkg.id === view.id)?.title),
      Panel: view.Panel,
      subheadingKey: view.subheadingKey,
      pkg: effectiveCatalog?.packages.find((pkg) => pkg.id === view.id),
    })),
    ...domainPackages
      .filter((pkg) => !customIds.has(pkg.id))
      .map((pkg) => ({ id: pkg.id, title: packageTitle(t, pkg.id, pkg.title), Panel: undefined, subheadingKey: undefined, pkg })),
  ];
  const selectedTab = domainTabs.find((tab) => tab.id === activeMode);
  const coreFlows = (effectiveCatalog?.workflows ?? []).filter((flow) => !flow.package || flow.package === "core");

  const labelOf = (item: (typeof featuredItems)[number]) =>
    item.titleKey ? translate(item.titleKey, { defaultValue: item.title ?? item.id }) : (item.title ?? item.id);
  const pickFeatured = (item: (typeof featuredItems)[number]) => item.workflow
    ? onPick(item.prompt(), item.example, item.workflow()) : onPick(item.prompt(), item.example);
  const descOf = (item: (typeof featuredItems)[number]) =>
    item.descriptionKey ? translate(item.descriptionKey, { defaultValue: item.description ?? "" }) : (item.description ?? "");

  return (
    <div className={cn("flex w-full min-w-0 flex-col items-center justify-center px-2 py-6 sm:px-4", showCards && !inConversation && "min-h-[60vh]")}>
      <div className="w-full min-w-0 max-w-[680px]">
        {!inConversation && (
          <div className="text-center">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-surface px-2.5 py-0.5 text-[10.5px] font-medium uppercase tracking-[0.16em] text-muted">
              <Sparkles size={11} className="text-accent" />
              <span>{t("session:starters.newSession")}</span>
            </div>
            <h2 className="mt-3 font-serif text-[26px] leading-tight text-text sm:text-[28px]">
              {selectedTab ? selectedTab.title : t("session:starters.workbench.heading")}
            </h2>
            <p className="mx-auto mt-2 max-w-[520px] text-sm leading-relaxed text-muted">
              {selectedTab?.subheadingKey && showCards
                ? translate(selectedTab.subheadingKey)
                : t(showCards ? "session:starters.workbench.subheading" : "session:starters.workbench.subheadingNoCards")}
            </p>
          </div>
        )}

        {error && <p className="mt-3 text-center text-xs text-warn" role="alert">{error}</p>}

        {!showCards && !inConversation && featuredItems.length > 0 && (
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {featuredItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => void pickFeatured(item)}
                className="inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent/[0.06] px-3 py-1.5 text-xs font-medium text-text transition-colors hover:border-accent hover:bg-accent/15"
              >
                <FlaskConical size={12} className="shrink-0 text-accent" aria-hidden />
                <span>{labelOf(item)}</span>
                <ArrowUpRight size={12} className="shrink-0 text-accent/80" aria-hidden />
              </button>
            ))}
          </div>
        )}

        {showCards && (
          <>
            {domainTabs.length > 0 && (
              <div className="mt-5 flex justify-center">
                <div
                  role="tablist"
                  aria-label={t("session:starters.workbench.modesLabel")}
                  className="inline-flex flex-wrap items-center justify-center gap-1 rounded-full border border-border bg-surface p-1 shadow-sm"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!selectedTab}
                    onClick={() => setActiveMode("workbench")}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
                      !selectedTab
                        ? "bg-accent text-accent-fg shadow-sm"
                        : "text-muted hover:bg-surface-2 hover:text-text",
                    )}
                  >
                    <Layers size={12} />
                    <span>{t("session:starters.workbench.generalTab")}</span>
                  </button>
                  {domainTabs.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={selectedTab?.id === tab.id}
                      onClick={() => setActiveMode(tab.id)}
                      className={cn(
                        "rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
                        selectedTab?.id === tab.id
                          ? "bg-accent text-accent-fg shadow-sm"
                          : "text-muted hover:bg-surface-2 hover:text-text",
                      )}
                    >
                      {tab.title}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {!selectedTab ? (
              <div className="mt-5 space-y-5">
                {!inConversation && featuredItems.length > 0 && (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {featuredItems.map((item) => {
                      const title = labelOf(item);
                      const description = descOf(item);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => void pickFeatured(item)}
                          className="group flex min-w-0 flex-col justify-between gap-2 rounded-card border border-accent/40 bg-accent/[0.04] p-3.5 text-left transition-all hover:border-accent/70 hover:bg-accent/[0.08] hover:shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5">
                              <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent ring-1 ring-accent/25">
                                <FlaskConical size={15} strokeWidth={1.75} />
                              </span>
                              {item.packageTitle && (
                                <span className="rounded-full bg-surface px-2 py-0.5 text-[10.5px] font-medium text-muted ring-1 ring-border/70">
                                  {item.packageId ? packageTitle(t, item.packageId, item.packageTitle) : item.packageTitle}
                                </span>
                              )}
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-accent">
                              {item.workflow && t("session:starters.workbench.reviewWorkflow")}
                              <ArrowUpRight size={14} aria-hidden
                                className="shrink-0 transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                            </span>
                          </div>
                          <div className="min-w-0">
                            <span className="block break-words text-[13.5px] font-semibold leading-snug text-text">{title}</span>
                            {description && (
                              <span className="mt-1 block break-words text-xs leading-relaxed text-muted">{description}</span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="grid gap-2.5 sm:grid-cols-2">
                  <p className="text-xs text-muted sm:col-span-2">{t("session:starters.workbench.directSkills")}</p>
                  {CORE_STARTER_IDS.map((id) => {
                    const entry = RESEARCH_SKILLS.find((skill) => skill.id === id);
                    const Icon = entry?.icon;
                    const title = t(`pages:skills.research.${id}.title`);
                    const description = id === "literature-research" && effectiveCatalog
                      ? t(publicationIntent ? "session:starters.workbench.fullReviewDescription" : "session:starters.workbench.briefReviewDescription")
                      : t(`pages:skills.research.${id}.description`);
                    const draft = t(`pages:skills.research.${id}.draft`);
                    const { prompt, intent } = id === "literature-research" && publicationIntent ? {
                      prompt: t("session:starters.workbench.publicationReview", { template: publicationId }),
                      intent: publicationIntent,
                    } : coreStarterLaunch(id, draft);
                    return (
                      <button
                        key={id}
                        type="button"
                        disabled={id === "literature-research" && Boolean(workspace) && !effectiveCatalog}
                        onClick={() => void onPick(prompt, undefined, intent)}
                        className="group flex min-w-0 flex-col justify-between gap-2.5 rounded-card border border-border bg-surface p-3.5 text-left transition-all hover:border-accent/45 hover:bg-surface-2/70 hover:shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-accent ring-1 ring-border/70 transition-colors group-hover:bg-accent/10">
                            {Icon && <Icon size={16} strokeWidth={1.75} />}
                          </span>
                          <ArrowUpRight
                            size={14}
                            aria-hidden
                            className="mt-0.5 shrink-0 text-muted/50 transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-accent"
                          />
                        </div>
                        <div className="min-w-0">
                          <span className="block break-words text-[13.5px] font-medium leading-snug text-text">{title}</span>
                          <span className="mt-1 block break-words text-xs leading-relaxed text-muted">{description}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {inConversation && coreFlows.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {coreFlows.map((flow) => (
                      <button
                        key={flow.id}
                        type="button"
                        onClick={() =>
                          void onPick(
                            `Carry out the "${flow.title}" research workflow in this session. Inspect template "flow-${flow.id}" via workflow_list_templates and prepare recommended parameters with workflow_prepare_template for confirmation before launching.`, undefined, withStarterInputs({ packageId: flow.package ?? "core", templateId: "flow-" + flow.id, inputs: {} }),
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-text transition-colors hover:border-accent/50 hover:bg-surface-2"
                      >
                        <span>{flow.title}</span>
                        <ArrowUpRight size={12} className="text-muted" aria-hidden />
                      </button>
                    ))}
                  </div>
                )}

                {capabilityPackages.map((pkg) => (
                  <DomainStarterPanel key={pkg.id} pkg={pkg} onPick={onPick} />
                ))}

                {domainTabs.length === 0 && (
                  <p className="text-center text-xs text-muted">{t("session:starters.workbench.emptyExtensions")}</p>
                )}
              </div>
            ) : selectedTab.Panel ? (
              <div className="mt-5">
                <selectedTab.Panel {...{ workspace, sessionId, onPick, showCards, inConversation, embedded: true }} />
              </div>
            ) : selectedTab.pkg ? (
              <div className="mt-5">
                <DomainStarterPanel pkg={selectedTab.pkg} onPick={onPick} />
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
