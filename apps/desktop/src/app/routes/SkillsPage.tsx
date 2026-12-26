import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Plus, Search } from "lucide-react";
import type { CatalogTier } from "@ai4s/sdk";
import { useRuntimeStore } from "@/lib/runtime";
import {
  emptyCatalogOverrides,
  unifiedToolsCatalog,
} from "@/lib/research";
import { getWorkflowClient } from "@/lib/workflow";
import { cn } from "@/lib/cn";
import { packageTitle, tierShortLabel } from "@/lib/workflowPresentation";
import { isGatewayWeb, signedInAccount } from "@/lib/webMode";
import { useResearchCatalog } from "@/lib/useResearchCatalog";
import { isTauri } from "@/lib/tauri";
import { SkillCard } from "@/components/skills/ResearchSkills";
import { catalogSkills, CORE_SKILL_IDS, defaultSkillClassification, type CatalogSkill, type SkillSource } from "@/components/skills/skillCatalog";
import { CatalogMatrix } from "@/components/skills/CatalogMatrix";
import { CatalogBrowser, catalogActionStyle, catalogKinds, useDomainSearch, type CatalogKind } from "@/components/skills/CatalogBrowser";
import { DomainModelAssets } from "@/components/skills/DomainModelAssets";
import { SpecialistsSection } from "@/components/skills/SpecialistsSection";
import { ResearchTools } from "@/components/skills/ResearchTools";
import { EntryDetail, type EntryDetailTarget } from "@/components/skills/EntryDetail";

/** Skill cards shown before "Show all": three rows of the grid. */
const SKILLS_FOLDED = 9;
const SKILL_FILTERS: readonly SkillFilter[] = ["all", "builtin", "project", "user"];
const TIER_FILTERS: readonly ("all" | CatalogTier)[] = ["all", "core", "capability", "domain"];
const TIER_ORDER: readonly CatalogTier[] = ["core", "capability", "domain", "external"];
const FOUNDATION_TIERS: readonly ("core" | "capability" | "domain")[] = ["core", "capability", "domain"];
const skillSource = (entry: CatalogSkill) => entry.source ?? "runtime";
type SkillsView = "all" | "architecture" | "tools" | "skills" | "specialists";
const VIEW_TABS: readonly SkillsView[] = ["all", "architecture", "tools", "skills", "specialists"];

export function SkillsPage() {
  const { t } = useTranslation(["pages", "common"]);
  // Individual selectors, not a bare `useRuntimeStore()`: the latter re-renders
  // this page on every unrelated store mutation, including the SSE fold storm of
  // an active session (#34).
  const skills = useRuntimeStore((s) => s.skills);
  const workspace = useRuntimeStore((s) => s.workspace);
  const project = (isGatewayWeb ? signedInAccount() === null : isTauri) ? workspace : null;
  const { catalog, error: catalogError } = useResearchCatalog(project, true);
  const status = useRuntimeStore((s) => s.status);
  const switching = useRuntimeStore((s) => s.switching);
  const loadCatalog = useRuntimeStore((s) => s.loadCatalog);
  // Keep the content visible while the runtime restarts after a configuration change.
  const connected = status === "ready" || switching;

  const [query, setQuery] = useState("");
  const [installing, setInstalling] = useState(false);
  const [viewing, setViewing] = useState<EntryDetailTarget | null>(null);
  const [toolCategory, setToolCategory] = useState("");
  const [selectedTool, setSelectedTool] = useState("");
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [matrixKind, setMatrixKind] = useState<CatalogKind>("skills");
  const [skillFilter, setSkillFilter] = useState<SkillFilter>("all");
  const [tierFilter, setTierFilter] = useState<"all" | CatalogTier>("all");
  const [view, setView] = useState<SkillsView>("all");
  const [pkgPending, setPkgPending] = useState(false);

  useEffect(() => {
    if (connected) void loadCatalog();
  }, [connected, loadCatalog]);

  const needle = query.trim().toLowerCase();
  const catalogEntries = useMemo(() => {
    const entries = catalogSkills(skills, workspace, t, catalog);
    if (!catalog) return entries;
    if (view === "skills") return entries;
    return entries.filter((entry) => {
      if (entry.source !== "builtin" || CORE_SKILL_IDS.has(entry.id)) return true;
      const owners = catalog.packages.filter((pkg) => pkg.skills?.includes(entry.id));
      return !owners.length || owners.some((pkg) => pkg.enabled);
    });
  }, [catalog, skills, workspace, t, view]);
  const domainSearch = useDomainSearch(catalog, catalogKinds.skills);
  const matchingSkills = catalogEntries.filter((entry) => ["/" + entry.id, entry.name, entry.title, entry.summary, entry.description, ...domainSearch(entry)]
    .some((value) => value.toLowerCase().includes(needle)));
  const sourceFilteredSkills = matchingSkills.filter((entry) => skillFilter === "all" || entry.source === skillFilter);
  const skillRows = sourceFilteredSkills.filter((entry) => tierFilter === "all" || entry.tier === tierFilter);
  const presentTiers = TIER_ORDER.filter((tier) => skillRows.some((entry) => entry.tier === tier));
  const useGroupedTiers = presentTiers.length > 1 && tierFilter === "all" && skillFilter === "all" && !needle;
  const canEditClassification = Boolean(project) && (!isGatewayWeb || signedInAccount() === null);
  const toggleSkillEnabled = async (skill: Pick<CatalogSkill, "id" | "source" | "tier" | "packageId" | "overridden">, enabled: boolean) => {
    const client = project ? getWorkflowClient(project) : null;
    if (!client?.setCatalogOverrides || !catalog) return;
    const base = (await client.researchCatalog()).overrides ?? emptyCatalogOverrides();
    const nextSkills = { ...base.skills };
    const defaultCls = defaultSkillClassification(skill.id, skill.source, catalog);
    if (enabled && !base.skills[skill.id]?.section && skill.tier === defaultCls.tier && skill.packageId === defaultCls.packageId) {
      delete nextSkills[skill.id];
    } else {
      nextSkills[skill.id] = {
        tier: skill.tier,
        ...(base.skills[skill.id]?.section ? { section: base.skills[skill.id].section } : {}),
        ...(skill.packageId && skill.packageId !== "external" ? { package: skill.packageId } : {}),
        ...(enabled ? {} : { enabled: false }),
      };
    }
    const next = await client.setCatalogOverrides({ schemaVersion: 1, skills: nextSkills, tools: base.tools });
    window.dispatchEvent(new Event("research-updated"));
    const updated = next.overrides?.skills?.[skill.id];
    setViewing((prev) => prev && prev.id === skill.id ? { ...prev, enabled: updated?.enabled !== false } : prev);
  };
  const togglePackage = async (id: string, enabled: boolean) => {
    const client = project ? getWorkflowClient(project) : null;
    if (!client || pkgPending) return;
    setPkgPending(true);
    try {
      await client.setResearchExtension(id, enabled);
      window.dispatchEvent(new Event("research-updated"));
      const runtime = useRuntimeStore.getState();
      if (runtime.workspace === project) void runtime.loadCatalog();
    } finally {
      setPkgPending(false);
    }
  };
  const unifiedTools = useMemo(() => (catalog ? unifiedToolsCatalog(catalog) : []), [catalog]);
  const changeView = (next: SkillsView) => {
    setQuery(""); setSkillFilter("all"); setTierFilter("all"); setSkillsOpen(false);
    setToolCategory(""); setSelectedTool(""); setView(next);
  };
  const openClassification = (kind: CatalogKind, id = "") => {
    setViewing(null); setMatrixKind(kind); changeView("architecture"); setQuery(id);
  };
  const manageTools = () => openClassification("tools");
  const manageSkill = (id: string) => openClassification("skills", id);
  const openToolPicker = (categoryId: string, toolId = "") => {
    setSelectedTool(toolId);
    setToolCategory(categoryId);
    setQuery("");
    setView("tools");
    setViewing(null);
    requestAnimationFrame(() => document.getElementById("research-tool-picker")?.focus());
  };
  const renderSkill = (entry: CatalogSkill) => <SkillCard key={entry.id} skill={entry} onOpen={setViewing}
    onToggleEnabled={canEditClassification ? (skill, enabled) => void toggleSkillEnabled(skill, enabled) : undefined}
    onTools={project && unifiedTools.some((tool) => tool.skills.includes(entry.id)) ? () => openToolPicker(entry.id) : undefined} />;
  return (
    <div className="h-full min-h-0 min-w-0 overflow-y-auto">
      <div className="mx-auto max-w-5xl px-4 py-6 sm:px-8 sm:py-8">
        <header className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 basis-full sm:basis-auto sm:flex-1">
            <h1 className="font-serif text-2xl text-text">{t("skills.title")}</h1>
            <p className="mt-1 text-[14px] text-muted">{t("skills.subtitle")}</p>
          </div>
          {(connected || project) && (
            <label className="relative min-w-0 flex-1 sm:w-56 sm:flex-none">
              <Search
                size={14}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
              />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("skills.search")}
                aria-label={t("skills.search")}
                className="h-9 w-full rounded-input border border-border bg-surface pl-8 pr-2 text-[13px] text-text outline-none placeholder:text-muted focus:border-accent/50"
              />
            </label>
          )}
          <InstallSkill installing={installing} setInstalling={setInstalling} connected={connected} />
        </header>

        {(project || connected) && (
          <div role="tablist" aria-label={t("skills.views.label")} className="mt-4 flex flex-wrap gap-1.5 border-b border-faint pb-2">
            {VIEW_TABS.filter((tab) => project || tab === "all" || tab === "skills" || tab === "specialists").map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={view === tab}
                onClick={() => changeView(tab)}
                className={cn(
                  "rounded-input px-2.5 py-1 text-xs font-medium transition-colors",
                  view === tab
                    ? "bg-surface-2 text-text"
                    : "text-muted hover:bg-surface-2/60 hover:text-text",
                )}
              >
                {t(`skills.views.${tab}`)}
              </button>
            ))}
          </div>
        )}

        {view === "architecture" && project && catalog && <CatalogMatrix key={project} initialKind={matrixKind} onKindChange={() => setQuery("")} workspace={project} catalog={catalog} skills={catalogSkills(skills, workspace, t, catalog)} query={needle} editable={canEditClassification} />}
        {view === "all" && project && catalog && !needle && (
          <section aria-label={t("skills.architecture.heading")} className="mt-6 space-y-3 rounded-card border border-border bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-[15px] font-medium text-text">{t("skills.architecture.heading")}</h2>
                <p className="mt-0.5 text-xs text-muted">{t("skills.architecture.hint")}</p>
              </div>
              <button type="button" onClick={() => openClassification("skills")} className="rounded-input border border-border px-3 py-1.5 text-xs text-accent hover:bg-surface-2">{t("skills.matrix.title")}</button>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {FOUNDATION_TIERS.map((tierKey) => {
                const hasThermalDomain = catalog.packages.some((pkg) => pkg.id === "thermal-transport");
                const pkgs = catalog.packages.filter((p) => {
                  if ((p.tier ?? (p.id === "core" ? "core" : "domain")) !== tierKey) return false;
                  if (tierKey === "capability" && hasThermalDomain && (p.id === "materials-atomistic" || p.id === "synthesis-core")) {
                    return false;
                  }
                  return true;
                });
                return (
                  <div key={tierKey} className="space-y-2 rounded-input border border-faint bg-bg p-3">
                    <div className="text-xs font-medium text-text">
                      {t(`skills.architecture.layers.${tierKey}`)} ({pkgs.length})
                    </div>
                    {pkgs.length === 0 ? (
                      <p className="text-xs text-muted">
                        {tierKey === "capability" ? t("skills.architecture.emptyL2") : t("skills.architecture.emptyL3")}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {pkgs.map((pkg) => {
                          const pkgToolsCount = unifiedTools.filter((tool) => tool.packageId === pkg.id).length;
                          const pkgSkillsCount = catalogEntries.filter((skill) => skill.packageId === pkg.id).length;
                          return (
                            <div key={pkg.id} className="space-y-1 rounded-input border border-border/70 bg-surface p-2.5 text-xs">
                              <div className="flex items-start justify-between gap-2">
                                <span className="min-w-0 flex-1 break-words font-medium leading-snug text-text">
                                  {packageTitle(t, pkg.id, pkg.title)}
                                </span>
                                {pkg.id !== "core" && (
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={pkg.enabled}
                                    disabled={pkgPending}
                                    onClick={() => void togglePackage(pkg.id, !pkg.enabled)}
                                    className={cn(
                                      "shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] disabled:opacity-50",
                                      pkg.enabled
                                        ? "border-accent/40 bg-accent/10 text-accent"
                                        : "border-border bg-surface-2 text-muted",
                                    )}
                                  >
                                    {pkg.enabled ? t("skills.toolsGovernance.enabled") : t("skills.toolsGovernance.disabled")}
                                  </button>
                                )}
                              </div>
                              {tierKey === "core" && (
                                <p className="text-[11px] text-muted">{t("skills.architecture.coreDesc")}</p>
                              )}
                              <p className="text-[11px] text-muted">
                                {t("skills.architecture.counts", {
                                  skills: pkgSkillsCount,
                                  tools: pkgToolsCount,
                                })}
                              </p>
                              {pkg.tier && (
                                <p className="text-[11px] text-muted">{tierShortLabel(t, pkg.tier)}</p>
                              )}
                              {(pkg.requires?.length ?? 0) > 0 && (
                                <p className={cn("text-[11px]", (pkg.missingDependencies?.length ?? 0) > 0 ? "text-warn" : "text-muted")}>
                                  {t("skills.architecture.requires", { deps: pkg.requires!.map((id) => packageTitle(t, id)).join(", ") })}
                                </p>
                              )}
                              <DomainModelAssets pkg={pkg} compact />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {(view === "all" || view === "specialists") && <SpecialistsSection query={needle} catalog={catalog} overview={view === "all"} />}
        {project && catalogError && <p role="alert" className="mt-3 text-sm text-warn">{catalogError}</p>}
        {(view === "all" || view === "tools") && project && catalog && (
          <ResearchTools
            key={"tools:" + project}
            workspace={project}
            catalog={catalog}
            query={needle}
            category={needle ? "" : toolCategory}
            setCategory={setToolCategory}
            selectedTool={selectedTool}
            onSelectTool={setSelectedTool}
            listAll={view === "tools"} onClear={() => { setQuery(""); setToolCategory(""); }}
            onManage={view === "tools" ? manageTools : undefined}
          />
        )}
        {!connected && <p className="mt-10 text-[14px] text-muted">{t("skills.disconnected")}</p>}
        {connected && view === "skills" && <section className="mt-6 min-w-0 space-y-4 rounded-card border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-[15px] font-medium text-text">{t("skills.skillsListSection.heading")}</h2>{project && catalog && <button type="button" onClick={() => openClassification("skills")} className={catalogActionStyle}>{t("skills.matrix.skills")}</button>}</div>
          <CatalogBrowser key={workspace} catalog={catalog} kind={catalogKinds.skills} entries={matchingSkills} sourceOf={skillSource} sourceLabel={(source) => source === "runtime" ? t("skills.matrix.runtime") : t("skills.skillsListSection.source." + source, { defaultValue: source })} renderEntry={renderSkill} onClear={() => setQuery("")} />
        </section>}
        {connected && view === "all" && skills.length > 0 && (
              <Section title={t("skills.skillsListSection.heading")} count={skillRows.length}>
                <div
                  role="group"
                  aria-label={t("skills.skillsListSection.filterLabel")}
                  className="mb-2 flex flex-wrap gap-1.5"
                >
                  {SKILL_FILTERS.map((filter) => (
                    <button
                      key={filter}
                      type="button"
                      aria-pressed={skillFilter === filter}
                      onClick={() => { setSkillFilter(filter); setSkillsOpen(false); }}
                      className={cn(
                        "inline-flex min-h-9 items-center gap-2 rounded-input border px-3 py-1.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50",
                        skillFilter === filter
                          ? "border-border bg-surface-2 text-text"
                          : "border-transparent text-muted hover:bg-surface-2/60 hover:text-text",
                      )}
                    >
                      {filter === "all" ? t("skills.skillsListSection.filterAll") : t(`skills.skillsListSection.source.${filter}`)}
                      <span className="text-[11px] tabular-nums text-muted">
                        {filter === "all" ? matchingSkills.length : matchingSkills.filter((e) => e.source === filter).length}
                      </span>
                    </button>
                  ))}
                </div>
                {new Set(sourceFilteredSkills.map((e) => e.tier)).size > 1 && (
                  <div
                    role="group"
                    aria-label={t("skills.skillsListSection.tierFilterLabel")}
                    className="mb-4 flex flex-wrap gap-1.5"
                  >
                    {TIER_FILTERS.map((tier) => (
                      <button
                        key={tier}
                        type="button"
                        aria-pressed={tierFilter === tier}
                        onClick={() => { setTierFilter(tier); setSkillsOpen(false); }}
                        className={cn(
                          "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50",
                          tierFilter === tier
                            ? "border-accent/40 bg-accent/10 text-accent"
                            : "border-border/70 text-muted hover:bg-surface-2/60 hover:text-text",
                        )}
                      >
                        {tier === "all" ? t("skills.skillsListSection.filterAll") : t(`skills.skillsListSection.tiers.${tier}`)}
                        <span className="text-[10px] tabular-nums opacity-75">
                          {tier === "all" ? sourceFilteredSkills.length : sourceFilteredSkills.filter((e) => e.tier === tier).length}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {skillRows.length > 0 ? (
                  useGroupedTiers ? (
                    <div className="space-y-4">
                      {presentTiers.map((tier) => {
                        const entries = skillRows.filter((entry) => entry.tier === tier);
                        if (tier === "external") {
                          return (
                            <details key={tier} className="rounded-card border border-border bg-surface/50 px-3.5 py-2.5">
                              <summary className="cursor-pointer text-xs font-medium text-muted hover:text-text">
                                {t("skills.skillsListSection.tiers.external")} ({entries.length})
                              </summary>
                              <div className="mt-3">
                                <Grid>{entries.map(renderSkill)}</Grid>
                              </div>
                            </details>
                          );
                        }
                        return (
                          <div key={tier} className="space-y-2">
                            <h3 className="text-xs font-medium text-muted">
                              {t(`skills.skillsListSection.tiers.${tier}`)} ({entries.length})
                            </h3>
                            <Grid>{entries.map(renderSkill)}</Grid>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <Grid>
                      {(skillsOpen || needle ? skillRows : skillRows.slice(0, SKILLS_FOLDED)).map(renderSkill)}
                    </Grid>
                  )
                ) : (
                  <div role="status" className="rounded-card border border-dashed border-border px-5 py-6 text-center">
                    <p className="text-[14px] text-muted">{t("skills.skillsListSection.noMatch")}</p>
                    <button
                      type="button"
                      onClick={() => { setSkillFilter("all"); setTierFilter("all"); setQuery(""); setSkillsOpen(false); }}
                      className="mt-2 rounded-input px-3 py-1.5 text-[13px] text-text hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
                    >
                      {t("skills.skillsListSection.clearFilters")}
                    </button>
                  </div>
                )}
                {view === "all" && !needle && !useGroupedTiers && skillRows.length > SKILLS_FOLDED && (
                  <button
                    onClick={() => setSkillsOpen((v) => !v)}
                    aria-expanded={skillsOpen}
                    className="mt-2 rounded-input px-2 py-1 text-[13px] text-muted hover:bg-surface-2 hover:text-text"
                  >
                    {skillsOpen ? t("skills.showFewer") : t("skills.showAll", { count: skillRows.length })}
                  </button>
                )}
              </Section>
            )}
      </div>

      {viewing && (
        <EntryDetail
          key={viewing.id ?? viewing.name}
          entry={viewing}
          onClose={() => setViewing(null)}
          onManage={canEditClassification ? manageSkill : undefined}
          onToggleEnabled={canEditClassification ? async (id, enabled) => {
            const target = catalogEntries.find((s) => s.id === id);
            if (target) await toggleSkillEnabled(target, enabled);
          } : undefined}
          tools={viewing.kind === "skill" ? (catalog?.tools ?? []).filter((tool) =>
            tool.skill === viewing.id || (tool.skills?.includes(viewing.id ?? "") ?? false) || tool.package === viewing.id) : []}
          onSelectTool={(id) => openToolPicker("", id)}
        />
      )}
    </div>
  );
}

/** Cards in as many columns as fit: three at full width, one on a phone. */
function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">{children}</div>;
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-10">
      <div className="mb-3 flex items-end gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-baseline gap-2 text-[15px] font-medium text-text">
            {title}
            {count !== undefined && <span className="font-normal text-muted">{count}</span>}
          </h2>
        </div>
      </div>
      {children}
    </section>
  );
}

/**
 * Installing a skill, behind a button.
 *
 * It is the rarest thing done on this page and it used to own the top of it —
 * a permanent three-row textarea plus a two-line explanation, above the list
 * that is the reason anyone comes here.
 */
function InstallSkill({
  connected,
  installing,
  setInstalling,
}: {
  connected: boolean;
  installing: boolean;
  setInstalling: (value: boolean) => void;
}) {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const installSkill = useRuntimeStore((s) => s.installSkill);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");

  const onInstall = async () => {
    if (!text.trim()) return;
    setInstalling(true);
    const result = await installSkill(text.trim());
    setInstalling(false);
    if (!result) return; // failed — the store surfaced the reason
    setText("");
    setOpen(false);
    // A pasted SKILL.md is already installed (the store toasts it); anything
    // else runs in an agent session worth watching.
    if (result.kind === "session") navigate(`/live/${result.id}`);
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        disabled={!connected}
        title={connected ? undefined : t("skills.install.hintDisconnected")}
        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-input bg-text px-3 text-[13px] font-medium text-bg hover:opacity-90 disabled:opacity-40"
      >
        <Plus size={13} strokeWidth={1.5} />
        {t("skills.install.cta")}
      </button>
    );
  }

  return (
    <div className="w-full rounded-card bg-surface-2 p-3">
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t("skills.install.placeholder")}
        aria-label={t("skills.install.cta")}
        rows={3}
        className="w-full resize-y rounded-input border border-border bg-surface px-3 py-2 text-sm text-text outline-none placeholder:text-muted focus:border-accent/50"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          onClick={() => void onInstall()}
          disabled={!connected || !text.trim() || installing}
          className="rounded-input bg-accent px-3 py-1.5 text-[13px] font-medium text-accent-fg hover:opacity-90 disabled:opacity-40"
        >
          {installing ? t("skills.install.starting") : t("skills.install.cta")}
        </button>
        <button
          onClick={() => setOpen(false)}
          className="rounded-input px-2.5 py-1.5 text-[13px] text-muted hover:bg-surface-2"
        >
          {t("common:actions.cancel", "Cancel")}
        </button>
        <span className="min-w-0 flex-1 text-[11px] text-muted">{t("skills.install.hintConnected")}</span>
      </div>
    </div>
  );
}

type SkillFilter = "all" | SkillSource;
