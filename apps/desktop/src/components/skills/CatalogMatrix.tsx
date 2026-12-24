import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogClassificationOverride, CatalogOverrides, CatalogTier, ResearchCatalog } from "@ai4s/sdk";
import { emptyCatalogOverrides, suggestCatalogOverrides, unifiedToolsCatalog } from "@/lib/research";
import { packageTitle } from "@/lib/workflowPresentation";
import { getWorkflowClient } from "@/lib/workflow";
import { toast } from "@/lib/toast";
import { defaultSkillClassification, type CatalogSkill } from "./skillCatalog";
import { domainSection, layers, useSectionTitle, type CatalogKind } from "./CatalogBrowser";

const kinds = ["skills", "tools"] as const;
type Change = { kind: CatalogKind; id: string; before?: CatalogClassificationOverride; after?: CatalogClassificationOverride };
const views = ["table", "json", "preview"] as const;
const columns = ["entry", "source", "tier", "owner", "section", "domains", "state"] as const;
const input = "min-h-8 max-w-full rounded-input border border-border bg-bg px-2 text-xs text-text disabled:opacity-60";
const button = "min-h-8 rounded-input border border-border px-3 text-xs text-text hover:bg-surface-2 aria-pressed:border-accent/50 aria-pressed:bg-accent/10 aria-pressed:text-accent disabled:opacity-45";
const same = (left?: CatalogClassificationOverride, right?: CatalogClassificationOverride) => left?.tier === right?.tier && left?.package === right?.package && left?.enabled === right?.enabled && left?.section === right?.section;

function applyChanges(base: CatalogOverrides, changes: Change[]) {
  const next = { ...base, skills: { ...base.skills }, tools: { ...base.tools } };
  for (const { kind, id, after } of changes) {
    if (after) next[kind][id] = after;
    else delete next[kind][id];
  }
  return next;
}

export function domainReferences(catalog: ResearchCatalog) {
  const packages = new Map(catalog.packages.map((pkg) => [pkg.id, pkg]));
  return catalog.packages.filter((pkg) => (pkg.tier ?? (pkg.id === "core" ? "core" : "domain")) === "domain").map((domain) => {
    const dependencies = new Set<string>();
    const visit = (id: string) => {
      if (dependencies.has(id)) return;
      dependencies.add(id);
      for (const parent of packages.get(id)?.requires ?? []) visit(parent);
    };
    visit(domain.id);
    return { domain, dependencies };
  });
}

export function CatalogMatrix({ catalog, skills, workspace, query, editable, onKindChange, initialKind = "skills" }: { catalog: ResearchCatalog; skills: CatalogSkill[]; workspace: string; query: string; editable: boolean; onKindChange?: () => void; initialKind?: CatalogKind }) {
  const { t } = useTranslation("pages");
  const sectionTitle = useSectionTitle();
  const base = catalog.overrides ?? emptyCatalogOverrides();
  const [kind, setKind] = useState(initialKind);
  const [edits, setEdits] = useState<Record<string, Change>>({});
  const [selection, setSelection] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [mode, setMode] = useState<typeof views[number]>("table");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const changes = Object.values(edits).filter((change) => change.kind === kind);
  const draft = applyChanges(base, changes);
  const domains = useMemo(() => domainReferences(catalog), [catalog]);
  const tools = useMemo(() => unifiedToolsCatalog(catalog), [catalog]);
  const titleOf = (id: string) => packageTitle(t, id, catalog.packages.find((pkg) => pkg.id === id)?.title ?? id);
  const rows = kind === "skills" ? skills.map((skill) => ({ id: skill.id, title: skill.title, source: skill.source ?? "runtime", ...defaultSkillClassification(skill.id, skill.source, catalog) }))
    : tools.map((tool) => ({ id: tool.id, title: tool.title, source: tool.sourceKind, tier: tool.defaultTier, packageId: tool.defaultPackage }));
  const sourceLabel = (source: string) => kind === "tools" ? t(`skills.toolsGovernance.sources.${source}`, { defaultValue: source }) : source === "runtime" ? t("skills.matrix.runtime") : t(`skills.skillsListSection.source.${source}`, { defaultValue: source });
  const effective = rows.map((row) => {
    const override = draft[kind][row.id];
    const tier = override?.tier ?? row.tier;
    const assigned = override?.package ?? row.packageId;
    const domain = tier === "domain" && domains.some((item) => item.domain.id === assigned) ? assigned : null;
    const usedBy = domains.filter(({ domain: pkg, dependencies }) => domain === pkg.id || dependencies.has(row.packageId) || dependencies.has(assigned) || (kind === "skills" && pkg.skills?.includes(row.id)) || (kind === "tools" && catalog.workflows.some((flow) => flow.package === pkg.id && flow.steps.some((step) => step.tool === row.id)))).map((item) => item.domain.id);
    const section = domainSection(domains.find(({ domain: pkg }) => pkg.id === domain)?.domain, kind, row.id, override?.section)?.id ?? null;
    return { id: row.id, title: row.title, source: row.source, tier: tier === "external" ? null : tier, domain, section, usedBy, enabled: override?.enabled !== false };
  });
  const needle = query.trim().toLowerCase();
  const visible = effective.filter((row) => {
    if (filter && !row.usedBy.includes(filter)) return false;
    if (!needle) return true;
    const section = domains.find(({ domain }) => domain.id === row.domain)?.domain.catalogSections?.find((item) => item.id === row.section);
    const terms = [row.id, row.title, row.source, sourceLabel(row.source), ...row.usedBy, ...row.usedBy.map(titleOf)];
    if (row.domain && section) terms.push(section.id, section.title, sectionTitle(row.domain, section));
    return terms.some((term) => term.toLowerCase().includes(needle));
  });
  const selected = visible.filter((row) => selection.includes(row.id));
  const invalid = changes.some(({ after }) => after?.tier === "domain" && !domains.some(({ domain }) => domain.id === after.package && (!after.section || domain.catalogSections?.some((section) => section.id === after.section))));
  const stage = (items: { id: string; after?: CatalogClassificationOverride }[]) => {
    setError(""); setNotice("");
    setEdits((prev) => {
      const next = { ...prev };
      for (const { id, after } of items) {
        const key = kind + ":" + id;
        const before = prev[key] ? prev[key].before : base[kind][id];
        if (same(before, after)) delete next[key];
        else next[key] = { kind, id, before, after };
      }
      return next;
    });
  };
  const update = (targets: typeof visible, patch: { tier?: CatalogTier; domain?: string; section?: string; enabled?: boolean }) => stage(targets.map((row) => {
    const original = rows.find((item) => item.id === row.id)!;
    const current = draft[kind][row.id];
    const tier = patch.tier ?? row.tier ?? "external";
    const enabled = patch.enabled ?? row.enabled;
    const pkg = tier === "domain" ? patch.domain ?? row.domain ?? (domains.length === 1 ? domains[0].domain.id : "") : patch.tier ? undefined : current?.package;
    const section = tier === "domain" ? patch.section ?? (pkg === row.domain ? current?.section : undefined) : undefined;
    const isDefault = !section && tier === original.tier && (!pkg || original.packageId === pkg) && (tier !== "domain" || Boolean(pkg));
    return { id: row.id, after: isDefault && enabled ? undefined : { tier, ...(tier === "domain" || pkg ? { package: pkg } : {}), ...(section ? { section } : {}), ...(enabled ? {} : { enabled: false }) } };
  }));
  const suggest = () => {
    const proposal = suggestCatalogOverrides(skills, tools, { ...catalog, overrides: draft });
    const items = proposal.changes.filter((change) => change.kind === (kind === "skills" ? "skill" : "tool") && !edits[kind + ":" + change.id] && change.toTier !== "external");
    stage(items.map(({ id }) => ({ id, after: proposal.next[kind][id] })));
    if (!items.length) setNotice(t("skills.classification.autoClassifyClean"));
  };
  const discard = () => { setEdits((prev) => Object.fromEntries(Object.entries(prev).filter(([, change]) => change.kind !== kind))); setSelection([]); setError(""); setNotice(""); };
  const save = async () => {
    const client = getWorkflowClient(workspace);
    if (!client || !changes.length || busy || invalid) return;
    setBusy(true); setError("");
    try {
      const latest = (await client.researchCatalog()).overrides ?? emptyCatalogOverrides();
      if (changes.some(({ id, before }) => !same(before, latest[kind][id]))) throw new Error(t("skills.matrix.conflict"));
      await client.setCatalogOverrides(applyChanges(latest, changes));
      discard(); toast.success(t("skills.matrix.saved"));
      window.dispatchEvent(new Event("research-updated"));
    } catch (reason) { setError(String(reason)); } finally { setBusy(false); }
  };
  const tierOptions = layers.map((tier) => <option key={tier} value={tier} disabled={tier === "domain" && !domains.length}>{t(`skills.skillsListSection.tiers.${tier}`)}</option>);
  const domainOptions = domains.map(({ domain }) => <option key={domain.id} value={domain.id}>{titleOf(domain.id)}</option>);
  const serial = Object.fromEntries(visible.map(({ id, ...fields }) => [id, fields]));
  return <section className="mt-5 min-w-0 space-y-4 rounded-card border border-border bg-surface p-3 sm:p-4" aria-label={t("skills.matrix.title")}>
    <header><h2 className="font-medium text-text">{t("skills.matrix.title")}</h2><p className="mt-1 text-xs text-muted">{t("skills.matrix.hint")}</p></header>
    <div className="flex flex-wrap items-center justify-between gap-2"><div role="group" aria-label={t("skills.matrix.catalog")} className="flex gap-1.5">{kinds.map((item) => <button type="button" className={button} key={item} aria-pressed={kind === item} disabled={busy} onClick={() => { if (kind !== item) onKindChange?.(); setKind(item); setSelection([]); setFilter(""); setError(""); setNotice(""); }}>{t(`skills.matrix.${item}`)}{Object.values(edits).some((change) => change.kind === item) && " •"}</button>)}</div>
      <select className={input} aria-label={t("skills.matrix.domain")} value={filter} onChange={(event) => { setFilter(event.target.value); setSelection([]); }}><option value="">{t("skills.matrix.allDomains")}</option>{domainOptions}</select></div>
    <div className="flex flex-wrap items-center gap-1.5 border-t border-faint pt-3" role="group" aria-label={t("skills.matrix.views")}>{views.map((tab) => <button type="button" className={button} key={tab} aria-pressed={mode === tab} onClick={() => setMode(tab)}>{t(`skills.matrix.${tab}`)}</button>)}<span className="ml-auto text-xs text-muted">{t("skills.matrix.count", { count: visible.length })}</span></div>
    {mode === "json" ? <pre tabIndex={0} aria-label={t("skills.matrix.json")} className="max-h-[55vh] overflow-auto rounded-input bg-surface-2 p-3 font-mono text-xs">{JSON.stringify({ [kind]: serial }, null, 2)}</pre> : mode === "preview" ? <div className="grid gap-2 sm:grid-cols-2">{domains.filter(({ domain }) => !filter || domain.id === filter).map(({ domain }) => {
      const items = visible.filter((row) => row.enabled && row.usedBy.includes(domain.id));
      return <article key={domain.id} className="min-w-0 rounded-input border border-border p-3 text-xs"><h3 className="text-sm font-semibold text-text">{titleOf(domain.id)}</h3><p className="mt-1 text-muted">{t(domain.enabled ? "skills.toolsGovernance.enabled" : "skills.toolsGovernance.disabled")} · {t("skills.matrix.count", { count: items.length })}</p><ul className="mt-2 space-y-1 break-words">{items.map((row) => { const section = domain.catalogSections?.find((item) => item.id === row.section && row.domain === domain.id); return <li key={row.id}>{row.title}{section && <small className="ml-1 text-muted">{sectionTitle(domain.id, section)}</small>}</li>; })}</ul>{!items.length && t("skills.matrix.empty")}</article>;
    })}{!domains.length && t("skills.matrix.empty")}</div> : <>
      {editable && selected.length > 0 && <div className="flex flex-wrap items-center gap-2 rounded-input bg-surface-2 p-2 text-xs" aria-label={t("skills.matrix.batch")}><strong>{t("skills.matrix.selected", { count: selected.length })}</strong>
        <select aria-label={t("skills.matrix.batchTier")} value="" className={input} disabled={busy} onChange={(event) => update(selected, { tier: event.target.value as CatalogTier })}><option disabled value="">{t("skills.matrix.batchTier")}</option>{tierOptions}</select>
        {selected.every((row) => row.tier === "domain") && <select aria-label={t("skills.matrix.owner")} value="" className={input} disabled={busy} onChange={(event) => update(selected, { domain: event.target.value })}><option value="" disabled>{t("skills.matrix.owner")}</option>{domainOptions}</select>}
        {[true, false].map((enabled) => <button type="button" key={String(enabled)} disabled={busy} className={button} onClick={() => update(selected, { enabled })}>{t(enabled ? "skills.toolsGovernance.enabled" : "skills.toolsGovernance.disabled")}</button>)}
        <button type="button" className={button} disabled={busy} onClick={() => stage(selected.map(({ id }) => ({ id })))}>{t("skills.classification.reset")}</button></div>}
      <p className="text-xs text-muted sm:hidden">{t("skills.matrix.scrollColumns")}</p>
      <div tabIndex={0} className="max-h-[55vh] max-w-full overflow-auto rounded-input border border-border"><table className="w-full min-w-[760px] border-separate border-spacing-0 text-left text-xs"><thead className="sticky top-0 z-[1] bg-surface-2 text-muted"><tr>
        {editable && <th className="p-2"><input type="checkbox" aria-label={t("skills.matrix.selectPage")} checked={visible.length > 0 && selected.length === visible.length} onChange={() => setSelection(selected.length === visible.length ? [] : visible.map((row) => row.id))} /></th>}
        {columns.map((column) => <th key={column} scope="col" className="whitespace-nowrap px-2 py-2 font-medium">{t(column === "section" ? "skills.browse.section" : `skills.matrix.${column}`)}</th>)}</tr></thead><tbody>{visible.map((row) => <tr key={row.id} className={edits[kind + ":" + row.id] ? "bg-accent/5" : "even:bg-surface-2/30"}>
        {editable && <td className="p-2"><input type="checkbox" checked={selection.includes(row.id)} aria-label={t("skills.matrix.select", { id: row.id })} onChange={(event) => setSelection(event.target.checked ? [...selection, row.id] : selection.filter((id) => id !== row.id))} /></td>}
        <th scope="row" className="min-w-32 px-2 py-2 font-medium text-text">{row.title}<code className="block break-all text-[10px] font-normal text-muted">{row.id}</code></th><td className="min-w-20 whitespace-nowrap px-2 text-muted">{sourceLabel(row.source)}</td>
        <td className="p-1"><select disabled={!editable || busy} aria-label={row.id + ' ' + t("skills.matrix.tier")} className={input} value={row.tier ?? ""} onChange={(event) => update([row], { tier: event.target.value as CatalogTier })}>{!row.tier && <option value="" disabled>{t("skills.skillsListSection.tiers.external")}</option>}{tierOptions}</select></td>
        <td className="p-1">{row.tier === "domain" ? <select disabled={!editable || busy} aria-label={row.id + ' ' + t("skills.matrix.owner")} className={input} value={row.domain ?? ""} onChange={(event) => update([row], { domain: event.target.value })}><option value="" disabled>{t("skills.matrix.chooseDomain")}</option>{domainOptions}</select> : "—"}</td><td className="p-1">{row.domain ? (() => {
          const pkg = domains.find(({ domain }) => domain.id === row.domain)!.domain;
          const sections = pkg.catalogSections ?? [];
          return sections.length ? <select disabled={!editable || busy} aria-label={row.id + ' ' + t("skills.browse.section")} className={input} value={row.section ?? ""} onChange={(event) => update([row], { section: event.target.value })}><option value="">{t("skills.browse.defaultSection")}</option>{sections.map((section) => <option key={section.id} value={section.id}>{sectionTitle(pkg.id, section)}</option>)}</select> : t("skills.browse.general");
        })() : "—"}</td><td className="max-w-44 break-words px-2 text-muted">{row.usedBy.map(titleOf).join(" · ") || "—"}</td><td className="px-2"><input type="checkbox" disabled={!editable || busy} checked={row.enabled} aria-label={row.id + ' ' + t("skills.matrix.state")} onChange={(event) => update([row], { enabled: event.target.checked })} /></td></tr>)}</tbody></table></div>
      {!visible.length && <p className="text-xs text-muted">{t("skills.matrix.empty")}</p>}</>}
    <footer className="flex flex-wrap items-center gap-2 border-t border-faint pt-3 text-xs"><span className="mr-auto text-muted" role="status">{notice || t("skills.matrix.pending", { count: changes.length })}</span>{editable && <><button type="button" className={button} disabled={busy} onClick={suggest}>{t("skills.classification.autoClassify")}</button><button type="button" className={button} disabled={busy || !changes.length} onClick={discard}>{t("skills.matrix.cancel")}</button><button type="button" className="min-h-8 rounded-input bg-accent px-3 font-medium text-accent-fg disabled:opacity-45" disabled={busy || invalid || !changes.length} onClick={() => void save()}>{t(busy ? "skills.matrix.saving" : "skills.matrix.save")}</button></>}</footer>
    {invalid && <p className="text-xs text-warn">{t("skills.matrix.chooseDomain")}</p>}{error && <p role="alert" className="break-words text-xs text-warn">{error}</p>}
  </section>;
}
