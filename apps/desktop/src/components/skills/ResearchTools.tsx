import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { ResearchCatalog, ResearchOperation, WorkflowDefinition } from "@ai4s/sdk";
import { researchDefinition, singleTool } from "@/lib/research";
import { getWorkflowClient, newWorkflowRequestId } from "@/lib/workflow";
import { useRuntimeStore } from "@/lib/runtime";
import { useUiStore } from "@/lib/store";

const fieldStyle = "w-full min-w-0 rounded-input border border-border bg-surface px-2 py-2 text-sm text-text";
const secondary = "rounded-input border border-border px-3 py-2 text-sm text-text hover:text-accent disabled:opacity-50";
const booleanChoices = ["true", "false"];
const primary = "rounded-input bg-accent px-3 py-2 text-sm font-medium text-white disabled:opacity-50";

export function ResearchTools({ catalog, workspace, category, setCategory }: {
  catalog: ResearchCatalog; workspace: string; category: string; setCategory: (value: string) => void;
}) {
  const { t } = useTranslation("pages");
  const [selected, select] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const choices = catalog.tools.filter((tool) => !category || category === tool.skill);
  const current = choices.find((tool) => tool.id === selected) ?? choices[0];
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
  return <section id="research-tools" className="mt-5 space-y-4 rounded-card border border-border bg-surface p-4">
    <h3 className="font-medium text-text">{t("skills.research.tools")}</h3>
    {catalog.packages.length > 1 && <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
      {t("skills.research.extensions")}
      {catalog.packages.filter((pkg) => pkg.id !== "core").map((pkg) => (
        <label key={pkg.id} className="flex items-center gap-2 text-text">
          <input type="checkbox" checked={pkg.enabled} disabled={pending} onChange={() => void toggle(pkg.id, !pkg.enabled)} />
          {pkg.title}
        </label>
      ))}
    </div>}
    {error && <p role="alert" className="text-sm text-warn">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {category && <button className={secondary} onClick={() => setCategory("")}>{t("skills.research.all")}</button>}
      <select className={fieldStyle + " flex-1"} aria-label={t("skills.research.choose")} value={current?.id ?? ""}
        onChange={(event) => select(event.target.value)}>
        {choices.map((tool) => <option key={tool.id} value={tool.id}>{tool.title} · {tool.id}</option>)}
      </select>
    </div>
    {current && <ToolForm key={current.id} tool={current} catalog={catalog} workspace={workspace} />}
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
      const definition = approval ?? researchDefinition(catalog, singleTool(tool), newWorkflowRequestId(), values);
      const inputs = Object.fromEntries((definition.inputsSchema ?? []).map((field) => [field.key, field.defaultValue]));
      const reply = await client.testNode({ definition, nodeId: "step_0", inputs, approved: Boolean(approval) });
      setApproval(reply.status === "needs_approval" ? definition : null);
      if (reply.status === "failed") setError(reply.error ?? reply.stderr ?? reply.status);
      if (reply.status === "complete") setResult(reply.outputs ?? {});
    } catch (cause) { setApproval(null); setError(String(cause)); }
    finally { setBusy(false); }
  };

  const draft = () => {
    useUiStore.getState().setComposerDraft("/" + tool.skill + " " + t("skills.research.chatPrompt") + " " +
      JSON.stringify({ tool: tool.id, version: tool.version, inputs: values }));
    navigate("/live");
  };
  return <form className="space-y-4" onSubmit={(event) => void execute(event)}>
    <div className="space-y-1 break-words text-xs text-muted">
      <p>{tool.description}</p>
      <p>{tool.package} · {version} · {tool.environment} · {t("skills.research.requirement")}</p>
      <p>{t("skills.research.outputs")} · {outputs}</p>
    </div>
    <fieldset disabled={busy || Boolean(approval)} className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {tool.fields.map((field) => {
        const props = { className: fieldStyle, required: field.required, value: values[field.key],
          onChange: (event: { target: { value: string } }) => {
            setValues({ ...values, [field.key]: event.target.value }); setResult(null); setError("");
          } };
        const choices = field.kind === "boolean" ? booleanChoices : field.choices;
        return <label key={field.key} className="min-w-0 space-y-1 text-xs text-text">
          <span>{field.label}{field.required ? " *" : ""}</span>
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
          navigate("/workflows?template=tool-" + tool.id, { state: { workspace, values } })}>{t("skills.research.add")}</button>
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
