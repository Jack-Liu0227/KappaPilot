import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogTier, ResearchCatalog, ResearchPackage } from "@ai4s/sdk";
import { packageTitle } from "@/lib/workflowPresentation";
import { DomainModelAssets } from "./DomainModelAssets";

export type CatalogKind = "skills" | "tools";
export const catalogKinds = { skills: "skills", tools: "tools" } as const;
export const catalogActionStyle = "rounded-input border border-border px-3 py-2 text-sm text-accent hover:bg-surface-2";
export const layers = ["core", "capability", "domain"] as const;
const order: CatalogTier[] = [...layers, "external"];
const filterLayers = ["all", ...layers] as const;
const uncategorized = "__domain_wide__";
const filterStyle = "min-h-8 rounded-input border border-border px-2.5 py-1 text-xs text-muted hover:bg-surface-2 aria-pressed:border-accent/45 aria-pressed:bg-accent/10 aria-pressed:text-accent";
const selectStyle = "min-h-8 max-w-full rounded-input border border-border bg-bg px-2 text-xs text-text";

export function domainSection(pkg: ResearchPackage | undefined, kind: CatalogKind, id: string, override?: string) {
  return pkg?.catalogSections?.find((section) => (override ? section.id === override : section[kind]?.includes(id)));
}

export function useSectionTitle() {
  const { t } = useTranslation("pages");
  return (domain: string, section: { id: string; title: string }) =>
    t("skills.domainSections." + domain + "." + section.id, { defaultValue: section.title });
}

export function useDomainSearch(catalog: ResearchCatalog | null, kind: CatalogKind) {
  const { t } = useTranslation("pages");
  const sectionTitle = useSectionTitle();
  return (entry: { id: string; tier: CatalogTier; packageId: string }) => {
    if (entry.tier !== "domain") return [];
    const domain = catalog?.packages.find((pkg) => pkg.id === entry.packageId);
    if (!domain) return [entry.packageId];
    const section = domainSection(domain, kind, entry.id, catalog?.overrides?.[kind][entry.id]?.section);
    return [domain.id, packageTitle(t, domain.id, domain.title), ...(section ? [section.id, section.title, sectionTitle(domain.id, section)] : [])];
  };
}

function domainDependencyIds(catalog: ResearchCatalog | null, domainId: string): Set<string> {
  const packages = new Map((catalog?.packages ?? []).map((pkg) => [pkg.id, pkg]));
  const dependencies = new Set<string>();
  const visit = (id: string) => {
    if (dependencies.has(id)) return;
    dependencies.add(id);
    for (const parent of packages.get(id)?.requires ?? []) visit(parent);
  };
  visit(domainId);
  return dependencies;
}

export function CatalogBrowser<Entry extends { id: string; tier: CatalogTier; packageId: string }>({
  catalog,
  kind,
  entries,
  sourceOf,
  sourceLabel,
  renderEntry,
  renderDetail,
  onClear,
}: {
  catalog: ResearchCatalog | null;
  kind: CatalogKind;
  entries: Entry[];
  sourceOf: (entry: Entry) => string;
  sourceLabel: (source: string) => string;
  renderEntry: (entry: Entry, visible: Entry[]) => ReactNode;
  renderDetail?: (visible: Entry[]) => ReactNode;
  onClear: () => void;
}) {
  const { t } = useTranslation("pages");
  const sectionTitle = useSectionTitle();
  const [viewMode, setViewMode] = useState<"layers" | "domains">("layers");
  const [tier, setTier] = useState<CatalogTier | "all">("all");
  const [source, setSource] = useState("");
  const [domainId, setDomainId] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [includeSharedDeps, setIncludeSharedDeps] = useState(true);

  const domains = useMemo(
    () => catalog?.packages.filter((pkg) => (pkg.tier ?? (pkg.id === "core" ? "core" : "domain")) === "domain") ?? [],
    [catalog],
  );
  const selectedDomain = domains.find((pkg) => pkg.id === domainId);
  const selectedDeps = useMemo(
    () => (selectedDomain ? domainDependencyIds(catalog, selectedDomain.id) : new Set<string>()),
    [catalog, selectedDomain],
  );

  const sectionOf = (entry: Entry, domain: ResearchPackage) =>
    domainSection(domain, kind, entry.id, catalog?.overrides?.[kind][entry.id]?.section);

  const entryUsedByDomain = (entry: Entry, domain: ResearchPackage, deps: Set<string>): boolean => {
    const isDirect = entry.tier === "domain" && entry.packageId === domain.id;
    if (isDirect) return true;
    if (!includeSharedDeps && (tier === "domain" || viewMode === "domains" || Boolean(sectionId))) return false;
    if (deps.has(entry.packageId)) return true;
    if (kind === "skills" && domain.skills?.includes(entry.id)) return true;
    if (kind === "tools" && catalog?.workflows.some((flow) => flow.package === domain.id && flow.steps.some((step) => step.tool === entry.id))) {
      return true;
    }
    return false;
  };

  const sources = [...new Set(entries.map(sourceOf))];
  const bySource = entries.filter((entry) => !source || sourceOf(entry) === source);
  const visible = bySource.filter((entry) => {
    if (tier !== "all" && entry.tier !== tier) return false;
    if (!selectedDomain) return true;
    if (tier === "domain" || sectionId) {
      if (entry.tier !== "domain" || entry.packageId !== selectedDomain.id) return false;
      if (sectionId && (sectionOf(entry, selectedDomain)?.id ?? uncategorized) !== sectionId) return false;
      return true;
    }
    return entryUsedByDomain(entry, selectedDomain, selectedDeps);
  });

  const groups: { key: string; title: string; entries: Entry[]; owner?: ResearchPackage }[] = [];
  if (viewMode === "domains" && domains.length > 0) {
    const domainList = selectedDomain ? [selectedDomain] : domains;
    const assignedIds = new Set<string>();
    for (const domain of domainList) {
      const deps = domainDependencyIds(catalog, domain.id);
      const members = visible.filter((entry) => entry.tier === "domain" && entry.packageId === domain.id);
      const sharedMembers = includeSharedDeps
        ? visible.filter((entry) => entry.tier !== "domain" && entryUsedByDomain(entry, domain, deps))
        : [];
      for (const item of [...members, ...sharedMembers]) assignedIds.add(item.id);
      const name = packageTitle(t, domain.id, domain.title);
      const sections = domain.catalogSections ?? [];
      const rank = (entry: Entry) => {
        const section = sectionOf(entry, domain);
        return section ? sections.indexOf(section) : sections.length;
      };
      if (members.length) {
        groups.push({
          key: `domain:${domain.id}`,
          title: [t("skills.skillsListSection.tiers.domain"), name].join(" › "),
          entries: [...members].sort((left, right) => rank(left) - rank(right)),
          owner: domain,
        });
      }
      if (sharedMembers.length) {
        groups.push({
          key: `domain-shared:${domain.id}`,
          title: `${name} › ${t("skills.browse.sharedFoundationGroup")}`,
          entries: sharedMembers,
        });
      }
    }
    if (!selectedDomain) {
      const remaining = visible.filter((entry) => !assignedIds.has(entry.id));
      if (remaining.length) {
        groups.push({
          key: "shared-rest",
          title: t("skills.browse.sharedFoundationGroup"),
          entries: remaining,
        });
      }
    }
  } else {
    for (const layer of order) {
      const items = visible.filter((entry) => entry.tier === layer);
      if (layer !== "domain") {
        if (items.length) groups.push({ key: layer, title: t(`skills.skillsListSection.tiers.${layer}`), entries: items });
        continue;
      }
      for (const owner of new Set(items.map((entry) => entry.packageId))) {
        const domain = domains.find((pkg) => pkg.id === owner);
        const members = items.filter((entry) => entry.packageId === owner);
        const name = domain ? packageTitle(t, owner, domain.title) : t("skills.browse.unknownDomain", { id: owner });
        const sections = domain?.catalogSections ?? [];
        const rank = (entry: Entry) => {
          const section = domain && sectionOf(entry, domain);
          return section ? sections.indexOf(section) : sections.length;
        };
        groups.push({
          key: layer + ":" + owner,
          title: [t("skills.skillsListSection.tiers.domain"), name].join(" › "),
          entries: [...members].sort((left, right) => rank(left) - rank(right)),
          owner: domain,
        });
      }
    }
  }

  const clear = () => {
    setTier("all");
    setSource("");
    setDomainId("");
    setSectionId("");
    setViewMode("layers");
    onClear();
  };

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label={t("skills.browse.layer")} className="flex flex-wrap items-center gap-1.5">
          {filterLayers.map((layer) => (
            <button
              key={layer}
              type="button"
              aria-pressed={tier === layer}
              className={filterStyle}
              onClick={() => {
                setTier(layer);
                setDomainId("");
                setSectionId("");
              }}
            >
              {layer === "all" ? t("skills.skillsListSection.filterAll") : t(`skills.skillsListSection.tiers.${layer}`)}{" "}
              <span className="tabular-nums">
                {layer === "all" ? bySource.length : bySource.filter((entry) => entry.tier === layer).length}
              </span>
            </button>
          ))}
        </div>
        {domains.length > 0 && (
          <div role="group" aria-label={t("skills.browse.viewMode")} className="flex items-center gap-1">
            <button
              type="button"
              aria-pressed={viewMode === "layers"}
              className={filterStyle}
              onClick={() => setViewMode("layers")}
            >
              {t("skills.browse.byLayer")}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "domains"}
              className={filterStyle}
              onClick={() => setViewMode("domains")}
            >
              {t("skills.browse.byDomain")}
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 gap-1 text-[11px] text-muted">
          {t("skills.matrix.source")}
          <select aria-label={t("skills.matrix.source")} className={selectStyle} value={source} onChange={(event) => setSource(event.target.value)}>
            <option value="">{t("skills.browse.allSources")}</option>
            {[...new Set([...sources, ...(source ? [source] : [])])].map((id) => (
              <option key={id} value={id}>
                {sourceLabel(id)}
              </option>
            ))}
          </select>
        </label>

        {domains.length > 0 && (
          <label className="grid min-w-0 gap-1 text-[11px] text-muted">
            {t("skills.browse.verticalDomain")}
            <select
              aria-label={t("skills.browse.verticalDomain")}
              className={selectStyle}
              value={selectedDomain?.id ?? ""}
              onChange={(event) => {
                setDomainId(event.target.value);
                setSectionId("");
                if (event.target.value && viewMode === "layers" && tier === "all") setViewMode("domains");
              }}
            >
              <option value="">{t("skills.browse.allVerticalDomains")}</option>
              {domains.map((pkg) => (
                <option key={pkg.id} value={pkg.id}>
                  {packageTitle(t, pkg.id, pkg.title)}
                </option>
              ))}
            </select>
          </label>
        )}

        {tier === "domain" && (
          <label className="grid min-w-0 gap-1 text-[11px] text-muted">
            {t("skills.matrix.owner")}
            <select
              aria-label={t("skills.matrix.owner")}
              className={selectStyle}
              value={selectedDomain?.id ?? ""}
              onChange={(event) => {
                setDomainId(event.target.value);
                setSectionId("");
              }}
            >
              <option value="">{t("skills.matrix.allDomains")}</option>
              {domains.map((pkg) => (
                <option key={pkg.id} value={pkg.id}>
                  {packageTitle(t, pkg.id, pkg.title)}
                </option>
              ))}
            </select>
          </label>
        )}

        {selectedDomain && (
          <label className="grid min-w-0 gap-1 text-[11px] text-muted">
            {t("skills.browse.section")}
            <select aria-label={t("skills.browse.section")} className={selectStyle} value={sectionId} onChange={(event) => setSectionId(event.target.value)}>
              <option value="">{t("skills.browse.allSections")}</option>
              {selectedDomain.catalogSections?.map((section) => (
                <option key={section.id} value={section.id}>
                  {sectionTitle(selectedDomain.id, section)}
                </option>
              ))}
              <option value={uncategorized}>{t("skills.browse.general")}</option>
            </select>
          </label>
        )}

        {(selectedDomain || viewMode === "domains") && tier !== "domain" && !sectionId && domains.length > 0 && (
          <label className="inline-flex min-h-8 items-center gap-1.5 px-1 text-xs text-muted">
            <input
              type="checkbox"
              checked={includeSharedDeps}
              onChange={(event) => setIncludeSharedDeps(event.target.checked)}
            />
            <span>{t("skills.browse.includeSharedDeps")}</span>
          </label>
        )}

        <span className="ml-auto text-xs text-muted" role="status">
          {t("skills.matrix.count", { count: visible.length })}
        </span>
      </div>

      {selectedDomain && <DomainModelAssets pkg={selectedDomain} />}

      {visible.length ? (
        <div
          tabIndex={0}
          id={kind === "tools" ? "research-tool-picker" : undefined}
          role="region"
          aria-label={t(kind === "tools" ? "skills.research.choose" : "skills.skillsListSection.heading")}
          className="max-h-[58vh] min-h-0 space-y-4 overflow-y-auto overscroll-contain rounded-input border border-faint p-2 sm:p-3"
        >
          {groups.map((group) => (
            <section key={group.key}>
              <h3 className="mb-2 break-words text-xs font-medium text-muted">
                {group.title} <span className="tabular-nums">({group.entries.length})</span>
              </h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {group.entries.map((entry) => {
                  if (!group.owner) return renderEntry(entry, visible);
                  const section = sectionOf(entry, group.owner);
                  return (
                    <div key={entry.id} className="flex min-w-0 flex-col gap-1.5 [&>article]:flex-1">
                      <span className="w-fit max-w-full break-words rounded bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-muted">
                        {section ? sectionTitle(group.owner.id, section) : t("skills.browse.general")}
                      </span>
                      {renderEntry(entry, visible)}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="rounded-input border border-dashed border-border p-4 text-center text-sm text-muted">
          {t("skills.matrix.empty")}{" "}
          <button type="button" className={filterStyle} onClick={clear}>
            {t("skills.skillsListSection.clearFilters")}
          </button>
        </div>
      )}
      {renderDetail?.(visible)}
    </div>
  );
}
