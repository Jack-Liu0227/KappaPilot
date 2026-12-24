import { Wrench, ChevronRight } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { ResearchCatalog, ResearchField, ResearchOperation, WorkflowDefinition } from "@ai4s/sdk";
import { effectiveToolClassification, unifiedToolsCatalog, researchDefinition, singleTool } from "@/lib/research";
import { getWorkflowClient, newWorkflowRequestId, workflowUrl } from "@/lib/workflow";
import { useRuntimeStore } from "@/lib/runtime";
import { useUiStore } from "@/lib/store";
import { packageTitle, tierShortLabel, workflowFieldLabel } from "@/lib/workflowPresentation";
import { CatalogBrowser, catalogActionStyle, catalogKinds, useDomainSearch } from "./CatalogBrowser";

const fieldStyle = "w-full min-w-0 rounded-input border border-border bg-surface px-2 py-2 text-sm text-text";
const secondary = "rounded-input border border-border px-3 py-2 text-sm text-text hover:text-accent disabled:opacity-50";
const booleanChoices = ["true", "false"];
const primary = "rounded-input bg-accent px-3 py-2 text-sm font-medium text-white disabled:opacity-50";

function fieldVisible(field: ResearchField, values: Record<string, string>): boolean {
  if (!field.when) return true;
  return Object.entries(field.when).every(([key, allowed]) =>
    allowed.some((item) => String(item) === (values[key] ?? "")),
  );
}

export function ResearchTools({
  catalog,
  workspace,
  category,
  setCategory,
  query = "",
  selectedTool,
  onSelectTool,
  onManage,
  listAll = false,
  onClear,
}: {
  catalog: ResearchCatalog;
  workspace: string;
  category: string;
  setCategory: (value: string) => void;
  query?: string;
  selectedTool?: string;
  onSelectTool?: (id: string) => void;
  onManage?: () => void;
  listAll?: boolean;
  onClear?: () => void;
}) {
  const { t } = useTranslation("pages");
  const [internalSelected, setInternalSelected] = useState("");
  const selected = selectedTool ?? internalSelected;
  const select = (value: string) => {
    setInternalSelected(value);
    onSelectTool?.(value);
  };
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const domainSearch = useDomainSearch(catalog, catalogKinds.tools);
  const choices = unifiedToolsCatalog(catalog).filter((entry) => (!category || entry.skills.includes(category)) &&
    [entry.id, entry.title, entry.description ?? "", ...entry.skills, ...domainSearch(entry), entry.packageId, packageTitle(t, entry.packageId), t(`skills.toolsGovernance.sources.${entry.sourceKind}`)]
      .some((value) => value.toLowerCase().includes(query)));
  const currentFrom = (entries: typeof choices) => entries.find((entry) => entry.id === selected) ?? (entries.length === 1 ? entries[0] : undefined);
  const current = currentFrom(choices);
  const renderDetail = (entry: typeof current) => entry?.operation && entry.enabled ? <ToolForm key={entry.id} tool={entry.operation} catalog={catalog} workspace={workspace} /> : entry && <p role="status" className="rounded-input bg-surface-2 p-3 text-sm text-muted">{entry.description} {t(entry.enabled ? "skills.matrix.runtimeOnly" : "skills.research.disabled")}</p>;
  const toggle = async (id: string, enabled: boolean) => {
    const client = getWorkflowClient(workspace);
    if (!client || pending) return;
    setPending(true);
    setError("");
    try {
      await client.setResearchExtension(id, enabled);
      window.dispatchEvent(new Event("research-updated"));
      const runtime = useRuntimeStore.getState();
      if (runtime.workspace === workspace) void runtime.loadCatalog();
    } catch (cause) { setError(String(cause)); }
    finally { setPending(false); }
  };

  if (!listAll && query && !choices.length) return null;

  const heading = t(listAll ? "skills.matrix.tool" : "skills.research.tools");
  return <section id="research-tools" aria-label={heading} className="mt-6 space-y-4 rounded-card border border-border bg-surface p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-[15px] font-medium text-text">{heading}</h2>
      {onManage && <button type="button" onClick={onManage} className={catalogActionStyle}>{t("skills.matrix.tools")}</button>}
    </div>
    {!listAll && catalog.packages.length > 1 && <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
      {t("skills.research.extensions")}
      {catalog.packages.filter((pkg) => pkg.id !== "core").map((pkg) => (
        <label key={pkg.id} className="inline-flex items-center gap-2 text-text">
          <input type="checkbox" checked={pkg.enabled} disabled={pending} onChange={() => void toggle(pkg.id, !pkg.enabled)} />
          <span>{packageTitle(t, pkg.id, pkg.title)}</span>
          {pkg.tier && <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">{tierShortLabel(t, pkg.tier)}</span>}
          {(pkg.missingDependencies?.length ?? 0) > 0 && (
            <span className="text-[11px] text-warn">({t("skills.research.missingDeps", { deps: pkg.missingDependencies!.map((id) => packageTitle(t, id)).join(", ") })})</span>
          )}
        </label>
      ))}
    </div>}
    {error && <p role="alert" className="text-sm text-warn">{error}</p>}
    {category && <button className={secondary} onClick={() => setCategory("")}>{t("skills.research.all")}</button>}
    {!listAll && !choices.length && <p className="text-sm text-muted">{t("skills.matrix.empty")}</p>}
    {listAll ? <CatalogBrowser catalog={catalog} kind={catalogKinds.tools} entries={choices} sourceOf={(entry) => entry.sourceKind} sourceLabel={(source) => t("skills.toolsGovernance.sources." + source, { defaultValue: source })} onClear={() => { setCategory(""); onClear?.(); }}
      renderDetail={(visible) => renderDetail(currentFrom(visible))}
      renderEntry={(entry, visible) => <article key={entry.id} className="flex min-w-0 rounded-card border border-border bg-surface has-[[aria-pressed=true]]:border-accent/60 has-[[aria-pressed=true]]:bg-accent/5">
        <button type="button" aria-pressed={entry.id === selected || visible.length === 1} onClick={() => select(entry.id)} className="flex w-full min-w-0 items-start gap-2 rounded-card p-3.5 text-left hover:bg-surface-2 focus-visible:outline-accent"><Wrench size={15} className="mt-0.5 shrink-0 text-accent" /><span className="min-w-0 flex-1"><span className="block break-words text-sm font-medium text-text">{entry.title}</span><code className="block break-all text-[11px] text-muted">{entry.id}</code><span className="mt-2 block text-[11px] text-muted">{t(`skills.toolsGovernance.sources.${entry.sourceKind}`)} · {t(entry.enabled ? "skills.toolsGovernance.enabled" : "skills.toolsGovernance.disabled")}</span></span><ChevronRight size={14} className="mt-1 shrink-0 text-muted" /></button>
      </article>} /> : choices.length > 0 && <select id="research-tool-picker" className={fieldStyle} aria-label={t("skills.research.choose")} value={current?.id ?? ""} onChange={(event) => select(event.target.value)}><option value="" disabled>{t("skills.research.choose")}</option>{choices.map((entry) => <option key={entry.id} value={entry.id}>{entry.title} · {entry.id}</option>)}</select>}
    {!listAll && renderDetail(current)}

  </section>;
}

function ToolForm({ catalog, tool, workspace }: { catalog: ResearchCatalog; tool: ResearchOperation; workspace: string }) {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(tool.fields.map((f) => [f.key, f.default ?? ""])));
  const [approval, setApproval] = useState<WorkflowDefinition | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const classification = effectiveToolClassification(tool, catalog);
  const packageLabel = (id: string) => packageTitle(t, id, catalog.packages.find((pkg) => pkg.id === id)?.title ?? id);
  const visibleFields = tool.fields.filter((field) => fieldVisible(field, values));
  const outputs = [...tool.outputs, "result.json", "summary.md"].join(", ");
  const version = "v" + tool.version;
  const execute = async (event: FormEvent) => {
    event.preventDefault();
    const client = getWorkflowClient(workspace);
    if (!client || busy) return;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const sanitized = Object.fromEntries(tool.fields.map((field) => [
        field.key,
        fieldVisible(field, values) ? (values[field.key] ?? "") : "",
      ]));
      const definition = approval ?? researchDefinition(catalog, singleTool(tool), newWorkflowRequestId(), sanitized);
      const inputs = Object.fromEntries((definition.inputsSchema ?? []).map((field) => [field.key, field.defaultValue]));
      const reply = await client.testNode({ definition, nodeId: "step_0", inputs, approved: Boolean(approval) });
      setApproval(reply.status === "needs_approval" ? definition : null);
      if (reply.status === "failed") setError(reply.error ?? reply.stderr ?? reply.status);
      if (reply.status === "complete") setResult(reply.outputs ?? {});
    } catch (cause) { setApproval(null); setError(String(cause)); }
    finally { setBusy(false); }
  };

  const draft = () => {
    const active = Object.fromEntries(visibleFields.map((field) => [field.key, values[field.key] ?? ""]));
    useUiStore.getState().setComposerDraft("/" + tool.skill + " " + t("skills.research.chatPrompt") + " " +
      JSON.stringify({ tool: tool.id, version: tool.version, inputs: active }));
    navigate("/live");
  };
  return <form className="space-y-4" onSubmit={(event) => void execute(event)}>
    <div className="space-y-1 break-words text-xs text-muted">
      {tool.description && <p>{tool.description}</p>}
      <p className="flex flex-wrap items-center gap-1.5">
        <span>{packageLabel(classification.package ?? tool.package)} · {version} · {tool.environment} · {t("skills.research.requirement")}</span>
        <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-text">{t(`skills.skillsListSection.tiers.${classification.tier}`)}</span>
        {tool.executionProfile && (
          <span className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-text">{tool.executionProfile}</span>
        )}
      </p>
      <p>{t("skills.research.outputs")} · {outputs}</p>
    </div>
    <fieldset disabled={busy || Boolean(approval)} className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {visibleFields.map((field) => {
        const props = { className: fieldStyle, required: field.required, value: values[field.key] ?? "",
          onChange: (event: { target: { value: string } }) => {
            setValues({ ...values, [field.key]: event.target.value }); setResult(null); setError("");
          } };
        const choices = field.kind === "boolean" ? booleanChoices : field.choices;
        return <label key={field.key} className="min-w-0 space-y-1 text-xs text-text">
          <span className="flex flex-wrap items-center gap-1.5">
            <span title={field.key}>{workflowFieldLabel(t, field.label)}{field.required ? " *" : ""}</span>
            {field.accepts?.length ? (
              <span className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[10px] text-muted">{field.accepts.join(", ")}</span>
            ) : null}
          </span>
          {choices ? <select {...props}><option value="">—</option>{choices.map((v) => <option key={v}>{v}</option>)}</select>
            : field.kind === "multiline" || field.kind === "json" ? <textarea rows={3} {...props} />
            : <input type={field.kind === "number" ? "number" : "text"} step="any" {...props} />}
        </label>;
      })}
    </fieldset>
    {approval && <p role="status" className="text-sm text-warn">{t("skills.research.confirm")}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={primary} disabled={busy}>{t(busy ? "skills.research.running" : approval ? "skills.research.approve" : "skills.research.run")}</button>
      {approval ? <button type="button" disabled={busy} className={secondary} onClick={() => setApproval(null)}>{t("skills.research.cancel")}</button> : <>
        <button type="button" className={secondary} disabled={busy} onClick={draft}>{t("skills.research.chat")}</button>
        <button type="button" className={secondary} disabled={busy} onClick={() =>
          navigate(workflowUrl({ template: "tool-" + tool.id, workspace }), { state: { workspace, values } })}>{t("skills.research.add")}</button>
      </>}
    </div>
    {error && <p role="alert" className="whitespace-pre-wrap break-words text-sm text-warn">{error}</p>}
    {result && <div role="status" className="space-y-2 rounded-input bg-surface-2 p-3 text-sm text-text">
      <p className="whitespace-pre-wrap break-words">{String(result.summary ?? result.status ?? "")}</p>
      <details open><summary>{t("skills.research.outputs")}</summary>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(result, null, 2)}</pre>
      </details>
    </div>}
  </form>;
}
