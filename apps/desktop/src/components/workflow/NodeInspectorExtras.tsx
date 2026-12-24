import { cloneElement, useEffect, useId, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  FlaskConical,
  Pin,
  Play,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  WorkflowCapabilities,
  WorkflowDefinition,
  WorkflowErrorBehavior,
  WorkflowInputField,
  WorkflowNode,
  WorkflowNodeTestResult,
  WorkflowRetryPolicy,
} from "@ai4s/sdk";
import { cn } from "@/lib/cn";
import { CodeViewer } from "@/components/code-viewer/CodeViewer";
import { getWorkflowNodeVisual } from "./nodeVisuals";
import { WorkflowCodeField, WorkflowJsonField } from "./WorkflowCodeField";
import { workflowFieldLabel, workflowNodeBadge } from "@/lib/workflowPresentation";

const inputClass =
  "w-full min-w-0 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-text outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/15";
const buttonClass =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40";
const FIELD_TYPES: readonly WorkflowInputField["fieldType"][] = ["string", "number", "boolean", "json", "filePath"];
const LOOP_SUBSTEP_KINDS = ["template", "llm", "code", "tool", "http"] as const;

function LocalField({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block text-[11px] font-medium text-text">
        {label}
      </label>
      {cloneElement(children, { id })}
    </div>
  );
}

/** Discover leaf and nested template variable chips from pinned upstream node outputs. */
export function collectNestedVarTokens(
  dependsOn: readonly string[],
  pinnedOutputs: Record<string, Record<string, unknown>>,
  inputsSchema?: readonly WorkflowInputField[],
  includeLoopVars = false,
): string[] {
  const tokens: string[] = [];
  if (includeLoopVars) {
    tokens.push("{{#loop.item#}}", "{{#loop.index#}}");
  }
  for (const field of inputsSchema ?? []) {
    if (field.key.trim()) tokens.push(`{{#inputs.${field.key}#}}`);
  }
  for (const dep of dependsOn) {
    tokens.push(`{{#nodes.${dep}.outputs#}}`);
    const sample = pinnedOutputs[dep];
    if (sample && typeof sample === "object") {
      let count = 0;
      for (const [key, val] of Object.entries(sample)) {
        if (count >= 6) break;
        tokens.push(`{{#nodes.${dep}.outputs.${key}#}}`);
        count += 1;
        if (val && typeof val === "object" && !Array.isArray(val)) {
          for (const nestedKey of Object.keys(val as Record<string, unknown>).slice(0, 3)) {
            tokens.push(`{{#nodes.${dep}.outputs.${key}.${nestedKey}#}}`);
          }
        }
      }
    }
  }
  return tokens;
}

export function KeyValueMapEditor({
  title,
  entries,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
}: {
  title: string;
  entries: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
}) {
  const { t } = useTranslation("pages");
  const rows = Object.entries(entries);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-text">{title}</span>
        <button
          type="button"
          className={cn(buttonClass, "px-2 py-0.5 text-[11px]")}
          onClick={() => {
            const nextKey = `key_${rows.length + 1}`;
            onChange({ ...entries, [nextKey]: "" });
          }}
        >
          <Plus size={11} />
          {t("workflows.studio.addEntry", { defaultValue: "Add" })}
        </button>
      </div>
      {rows.map(([k, v], idx) => (
        <div key={idx} className="flex items-center gap-1.5">
          <input
            className={cn(inputClass, "font-mono text-[11px]")}
            placeholder={keyPlaceholder}
            value={k}
            onChange={(e) => {
              const next: Record<string, string> = {};
              rows.forEach(([rk, rv], rIdx) => {
                next[rIdx === idx ? e.target.value : rk] = rv;
              });
              onChange(next);
            }}
          />
          <input
            className={cn(inputClass, "font-mono text-[11px]")}
            placeholder={valuePlaceholder}
            value={v}
            onChange={(e) => {
              onChange({ ...entries, [k]: e.target.value });
            }}
          />
          <button
            type="button"
            aria-label={t("workflows.removeArtifact")}
            className={cn(buttonClass, "px-1.5 py-1.5")}
            onClick={() => {
              const next = { ...entries };
              delete next[k];
              onChange(next);
            }}
          >
            <Trash2 size={11} />
          </button>
        </div>
      ))}
    </div>
  );
}

export function InputSchemaEditor({
  fields,
  onChange,
  title,
  compact = false,
}: {
  fields: readonly WorkflowInputField[];
  onChange: (next: WorkflowInputField[]) => void;
  title: string;
  compact?: boolean;
}) {
  const { t } = useTranslation("pages");
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">{title}</span>
        <button
          type="button"
          className={cn(buttonClass, "px-2 py-0.5 text-[11px]")}
          onClick={() =>
            onChange([
              ...fields,
              {
                key: `param_${fields.length + 1}`,
                label: `Param ${fields.length + 1}`,
                fieldType: "string",
                required: true,
              },
            ])
          }
        >
          <Plus size={11} />
          {t("workflows.studio.addInputField", { defaultValue: "Add field" })}
        </button>
      </div>
      {fields.map((field, idx) => (
        <div key={idx} className="space-y-1.5 rounded-xl border border-border bg-surface-2/35 p-2">
          <div className="flex items-center gap-1.5">
            <input
              className={cn(inputClass, "font-mono text-[11px]")}
              aria-label={t("workflows.studio.fieldKeyLabel", { defaultValue: "Field key" })}
              value={field.key}
              onChange={(e) => onChange(fields.map((f, i) => (i === idx ? { ...f, key: e.target.value } : f)))}
            />
            <input
              className={inputClass}
              aria-label={t("workflows.studio.fieldTitleLabel", { defaultValue: "Field label" })}
              value={field.label}
              onChange={(e) => onChange(fields.map((f, i) => (i === idx ? { ...f, label: e.target.value } : f)))}
            />
            <button
              type="button"
              aria-label={t("workflows.removeArtifact")}
              className={cn(buttonClass, "px-1.5")}
              onClick={() => onChange(fields.filter((_, i) => i !== idx))}
            >
              <Trash2 size={11} />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className={cn(inputClass, "w-28 py-1 text-[11px]")}
              value={field.fieldType}
              onChange={(e) =>
                onChange(
                  fields.map((f, i) =>
                    i === idx ? { ...f, fieldType: e.target.value as WorkflowInputField["fieldType"] } : f,
                  ),
                )
              }
            >
              {FIELD_TYPES.map((ft) => (
                <option key={ft} value={ft}>
                  {ft}
                </option>
              ))}
            </select>
            {!compact && (
              <input
                className={cn(inputClass, "flex-1 py-1 font-mono text-[11px]")}
                placeholder={t("workflows.studio.defaultValuePlaceholder", { defaultValue: "Default value" })}
                value={field.defaultValue === undefined || field.defaultValue === null ? "" : String(field.defaultValue)}
                onChange={(e) =>
                  onChange(
                    fields.map((f, i) =>
                      i === idx ? { ...f, defaultValue: e.target.value ? e.target.value : undefined } : f,
                    ),
                  )
                }
              />
            )}
            <label className="inline-flex items-center gap-1 text-[11px] text-text">
              <input
                type="checkbox"
                checked={Boolean(field.required)}
                onChange={(e) => onChange(fields.map((f, i) => (i === idx ? { ...f, required: e.target.checked } : f)))}
              />
              {t("workflows.studio.requiredField", { defaultValue: "Required" })}
            </label>
          </div>
        </div>
      ))}
    </div>
  );
}

export function LoopBodyEditor({
  bodyNodes,
  variables = ["{{#loop.item#}}", "{{#loop.index#}}"],
  onChange,
}: {
  bodyNodes: WorkflowNode[];
  variables?: string[];
  onChange: (next: WorkflowNode[]) => void;
}) {
  const { t } = useTranslation("pages");
  const addSubstep = (kind: "template" | "code" | "http" | "tool" | "llm") => {
    const id = `step_${bodyNodes.length + 1}`;
    const dep = bodyNodes.length > 0 ? [bodyNodes[bodyNodes.length - 1].id] : [];
    const created: WorkflowNode =
      kind === "code"
        ? {
            kind: "code",
            id,
            dependsOn: dep,
            language: "python",
            script: "import json, os\nwith open(os.environ['SCIMESH_OUTPUT_JSON'], 'w') as f:\n    json.dump({'ok': True}, f)\n",
            outputContract: { artifacts: [], requireEvidence: false },
          }
        : kind === "http"
          ? {
              kind: "http",
              id,
              dependsOn: dep,
              method: "GET",
              url: "https://",
              outputContract: { artifacts: [], requireEvidence: false },
            }
          : kind === "tool"
            ? {
                kind: "tool",
                id,
                dependsOn: dep,
                serverId: "scimesh",
                toolName: "list_files",
                arguments: { path: "." },
                outputContract: { artifacts: [], requireEvidence: false },
              }
            : kind === "llm"
              ? {
                  kind: "llm",
                  id,
                  dependsOn: dep,
                  model: { kind: "inherit-expert" },
                  userPrompt: "{{#loop.item#}}",
                  outputContract: { artifacts: [], requireEvidence: false },
                }
              : { kind: "template", id, dependsOn: dep, template: "jinja", source: "{{#loop.item#}}" };
    onChange([...bodyNodes, created]);
  };

  return (
    <div className="space-y-2 rounded-xl border border-border-faint bg-surface-2/40 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          {t("workflows.studio.loopBodySteps", { defaultValue: "Loop body steps" })}
        </span>
        <div className="flex flex-wrap gap-1">
          {LOOP_SUBSTEP_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              onClick={() => addSubstep(kind)}
              className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] font-medium text-text hover:border-accent/50 hover:text-accent"
            >
              +{kind}
            </button>
          ))}
        </div>
      </div>
      {bodyNodes.map((sub, idx) => {
        const visual = getWorkflowNodeVisual(sub, 12);
        return (
          <div key={`${sub.id}:${idx}`} className="space-y-1.5 rounded-xl border border-border bg-surface p-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span style={visual.iconBoxStyle} className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md">
                  {visual.icon}
                </span>
                <span className="truncate font-mono text-[11px] font-semibold text-text">{sub.id}</span>
                <span style={visual.badgeStyle} className="rounded border px-1 py-0.2 text-[9px] uppercase">
                  {workflowNodeBadge(t, sub, visual.badgeText)}
                </span>
              </div>
              {bodyNodes.length > 1 && (
                <button
                  type="button"
                  aria-label={t("workflows.removeNode")}
                  onClick={() => onChange(bodyNodes.filter((_, i) => i !== idx))}
                  className="text-muted hover:text-error"
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
            {sub.kind === "template" && (
              <WorkflowCodeField
                value={sub.source ?? ""}
                language="markdown"
                label={`${sub.id} · ${sub.template}`}
                minHeightPx={72}
                maxHeightPx={170}
                lineNumbers={false}
                variables={variables}
                onChange={(val) => onChange(bodyNodes.map((item, i) => (i === idx ? { ...sub, source: val } : item)))}
              />
            )}
            {sub.kind === "llm" && (
              <WorkflowCodeField
                value={sub.userPrompt}
                language="markdown"
                label={`${sub.id} · LLM`}
                minHeightPx={72}
                maxHeightPx={170}
                lineNumbers={false}
                variables={variables}
                onChange={(val) => onChange(bodyNodes.map((item, i) => (i === idx ? { ...sub, userPrompt: val } : item)))}
              />
            )}
            {sub.kind === "code" && (
              <div className="space-y-1.5">
                <select
                  aria-label={t("workflows.v2.language", { defaultValue: "Language" })}
                  className={cn(inputClass, "py-1 text-[11px]")}
                  value={sub.language}
                  onChange={(e) =>
                    onChange(
                      bodyNodes.map((item, i) =>
                        i === idx ? { ...sub, language: e.target.value as "python" | "r" | "shell" } : item,
                      ),
                    )
                  }
                >
                  <option value="python">{t("workflows.v2.langPython", { defaultValue: "Python" })}</option>
                  <option value="r">{t("workflows.v2.langR", { defaultValue: "R" })}</option>
                  <option value="shell">{t("workflows.v2.langShell", { defaultValue: "Shell" })}</option>
                </select>
                <WorkflowCodeField
                  value={sub.script ?? ""}
                  language={sub.language}
                  label={`${sub.id} · ${sub.language}`}
                  minHeightPx={90}
                  maxHeightPx={200}
                  variables={variables}
                  onChange={(val) => onChange(bodyNodes.map((item, i) => (i === idx ? { ...sub, script: val } : item)))}
                />
              </div>
            )}
            {sub.kind === "http" && (
              <input
                className={cn(inputClass, "font-mono text-[11px]")}
                value={sub.url}
                onChange={(e) => onChange(bodyNodes.map((item, i) => (i === idx ? { ...sub, url: e.target.value } : item)))}
              />
            )}
            {sub.kind === "tool" && (
              <div className="space-y-1.5">
                <div className="flex gap-1.5">
                  <input
                    className={cn(inputClass, "font-mono text-[11px]")}
                    value={sub.serverId}
                    onChange={(e) => onChange(bodyNodes.map((item, i) => (i === idx ? { ...sub, serverId: e.target.value } : item)))}
                  />
                  <input
                    className={cn(inputClass, "font-mono text-[11px]")}
                    value={sub.toolName}
                    onChange={(e) => onChange(bodyNodes.map((item, i) => (i === idx ? { ...sub, toolName: e.target.value } : item)))}
                  />
                </div>
                <WorkflowJsonField
                  value={sub.arguments ?? {}}
                  emptyFallback={{}}
                  label={`${sub.id} · JSON`}
                  minHeightPx={64}
                  maxHeightPx={150}
                  variables={variables}
                  onChangeValue={(parsed) => {
                    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                      onChange(bodyNodes.map((item, i) => (i === idx ? { ...sub, arguments: parsed as Record<string, unknown> } : item)));
                    }
                  }}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ReliabilitySection({
  onError,
  retryPolicy,
  onChange,
}: {
  onError?: WorkflowErrorBehavior;
  retryPolicy?: WorkflowRetryPolicy;
  onChange: (nextOnError: WorkflowErrorBehavior, nextRetry?: WorkflowRetryPolicy) => void;
}) {
  const { t } = useTranslation("pages");
  return (
    <details className="rounded-xl border border-border-faint bg-surface-2/35 p-2.5 text-xs">
      <summary className="cursor-pointer font-medium text-text">
        {t("workflows.studio.reliabilitySection", { defaultValue: "Error handling & retries" })}
      </summary>
      <div className="mt-2.5 grid grid-cols-2 gap-2">
        <LocalField label={t("workflows.studio.onErrorLabel", { defaultValue: "On error" })}>
          <select
            className={inputClass}
            value={onError ?? "fail"}
            onChange={(e) => onChange(e.target.value as WorkflowErrorBehavior, retryPolicy)}
          >
            <option value="fail">{t("workflows.studio.onErrorFail", { defaultValue: "Fail step" })}</option>
            <option value="continue">{t("workflows.studio.onErrorContinue", { defaultValue: "Continue ({ok:false})" })}</option>
          </select>
        </LocalField>
        <LocalField label={t("workflows.studio.maxRetriesLabel", { defaultValue: "Retries (0-3)" })}>
          <input
            type="number"
            min={0}
            max={3}
            className={inputClass}
            value={retryPolicy?.maxRetries ?? 0}
            onChange={(e) => {
              const maxRetries = Math.min(3, Math.max(0, Number(e.target.value) || 0));
              onChange(onError ?? "fail", maxRetries > 0 ? { maxRetries, backoffMs: retryPolicy?.backoffMs ?? 1000 } : undefined);
            }}
          />
        </LocalField>
      </div>
    </details>
  );
}

export function NodeTestPanel({
  node,
  definition,
  pinnedOutputs,
  lastResult: persistedResult,
  debugInputs = {},
  debugResults = {},
  onChangeDebugInputs,
  onTestNode,
  onSendWorkflow,
  onClearResult,
  onTogglePin,
}: {
  node: WorkflowNode;
  definition: WorkflowDefinition;
  pinnedOutputs: Record<string, Record<string, unknown>>;
  lastResult?: WorkflowNodeTestResult | null;
  debugInputs?: Record<string, unknown>;
  debugResults?: Record<string, WorkflowNodeTestResult>;
  onChangeDebugInputs?: (next: Record<string, unknown>) => void;
  onTestNode: (
    nodeId: string,
    approved: boolean,
    inputs?: Record<string, unknown>,
    priorOutputs?: Record<string, Record<string, unknown>>,
  ) => Promise<WorkflowNodeTestResult>;
  onSendWorkflow?: () => void;
  onClearResult?: (nodeId: string) => void;
  onTogglePin: (nodeId: string, output: Record<string, unknown> | null) => void;
}) {
  const { t } = useTranslation("pages");
  const [testing, setTesting] = useState(false);
  const [localResult, setLocalResult] = useState<WorkflowNodeTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [showContext, setShowContext] = useState(false);
  const [outputTab, setOutputTab] = useState<"result" | "logs" | "details">("result");
  const [copiedOut, setCopiedOut] = useState(false);
  const [localInputs, setLocalInputs] = useState<Record<string, unknown>>(() => {
    const init: Record<string, unknown> = { ...(definition.defaultInputs ?? {}) };
    for (const f of definition.inputsSchema ?? []) {
      if (init[f.key] === undefined && f.defaultValue !== undefined) {
        init[f.key] = f.defaultValue;
      }
    }
    return { ...init, ...debugInputs };
  });
  const [priorOverrides, setPriorOverrides] = useState<Record<string, Record<string, unknown>>>({});

  const result = persistedResult !== undefined ? persistedResult : localResult;
  const isPinned = Boolean(pinnedOutputs[node.id]);

  const effectiveInputs = useMemo(() => {
    const base: Record<string, unknown> = { ...(definition.defaultInputs ?? {}) };
    for (const f of definition.inputsSchema ?? []) {
      if (base[f.key] === undefined && f.defaultValue !== undefined) {
        base[f.key] = f.defaultValue;
      }
    }
    return { ...base, ...localInputs, ...debugInputs };
  }, [definition.defaultInputs, definition.inputsSchema, debugInputs, localInputs]);

  const effectivePriorOutputs = useMemo(() => {
    const merged: Record<string, Record<string, unknown>> = {};
    for (const dep of node.dependsOn) {
      const sample = priorOverrides[dep] ?? pinnedOutputs[dep] ?? debugResults[dep]?.outputs ?? undefined;
      if (sample) merged[dep] = sample;
    }
    for (const [k, v] of Object.entries(pinnedOutputs)) {
      if (!(k in merged)) merged[k] = v;
    }
    return merged;
  }, [debugResults, node.dependsOn, pinnedOutputs, priorOverrides]);

  useEffect(() => {
    if (result?.status === "failed" && (result.stderr || result.stdout)) {
      setOutputTab("logs");
    } else if (result?.status === "complete") {
      setOutputTab("result");
    }
  }, [result]);

  if (node.kind === "human_gate") return null;

  const updateInput = (key: string, val: unknown) => {
    const next = { ...effectiveInputs, [key]: val };
    setLocalInputs(next);
    onChangeDebugInputs?.(next);
  };

  const runTest = async (approved: boolean) => {
    setTesting(true);
    setTestError(null);
    try {
      const res = await onTestNode(node.id, approved, effectiveInputs, effectivePriorOutputs);
      if (persistedResult === undefined) {
        setLocalResult(res);
      }
    } catch (err) {
      setTestError(String(err));
    } finally {
      setTesting(false);
    }
  };

  const schemaFields = definition.inputsSchema ?? [];
  const hasLogs = Boolean(result?.stdout || result?.stderr || result?.handoff?.summary);
  const formattedJson = result?.outputs ? JSON.stringify(result.outputs, null, 2) : "";

  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-surface-2/35 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={testing || definition.nodes.length === 0}
            onClick={() => void runTest(false)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-fg shadow-2xs transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <FlaskConical size={12} />
            {testing
              ? t("workflows.studio.testingStep", { defaultValue: "Running step…" })
              : t("workflows.studio.testStep", { defaultValue: "Test step" })}
          </button>

          {(schemaFields.length > 0 || node.dependsOn.length > 0) && (
            <button
              type="button"
              onClick={() => setShowContext((v) => !v)}
              className={cn(
                "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors",
                showContext
                  ? "border-accent/50 bg-accent/10 text-accent"
                  : "border-border bg-surface text-muted hover:text-text",
              )}
            >
              <SlidersHorizontal size={11} />
              <span>{t("workflows.studio.debugContext", { defaultValue: "Test inputs" })}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {(result?.outputs || isPinned) && (
            <button
              type="button"
              onClick={() => onTogglePin(node.id, isPinned ? null : (result?.outputs ?? {}))}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors",
                isPinned
                  ? "border-ok/40 bg-ok/15 text-ok"
                  : "border-border bg-surface text-muted hover:text-text",
              )}
            >
              <Pin size={10} />
              {isPinned
                ? t("workflows.studio.pinnedOutput", { defaultValue: "Pinned sample" })
                : t("workflows.studio.pinOutput", { defaultValue: "Pin sample" })}
            </button>
          )}
          {result && onClearResult && (
            <button
              type="button"
              onClick={() => onClearResult(node.id)}
              aria-label={t("workflows.studio.clearDebug", { defaultValue: "Clear debug result" })}
              className="rounded-md p-1 text-muted hover:bg-surface hover:text-text"
            >
              <X size={11} />
            </button>
          )}
        </div>
      </div>

      {showContext && (
        <div className="space-y-2 rounded-xl border border-border-faint bg-surface p-2.5">
          {schemaFields.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                {t("workflows.studio.debugInputsHeading", { defaultValue: "Workflow input values" })}
              </div>
              <div className="grid gap-1.5">
                {schemaFields.map((field) => {
                  const raw = effectiveInputs[field.key];
                  return (
                    <div key={field.key} className="grid grid-cols-[minmax(0,115px)_minmax(0,1fr)] items-center gap-2">
                      <span
                        className="truncate text-[10px] text-muted"
                        title={`${field.label || field.key} (${field.key})`}
                      >
                        {workflowFieldLabel(t, field.label || field.key)}
                      </span>
                      {field.fieldType === "boolean" ? (
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-text">
                          <input
                            type="checkbox"
                            checked={Boolean(raw)}
                            onChange={(e) => updateInput(field.key, e.target.checked)}
                          />
                          <span>{String(Boolean(raw))}</span>
                        </label>
                      ) : field.fieldType === "number" ? (
                        <input
                          type="number"
                          className={cn(inputClass, "py-1 font-mono text-[11px]")}
                          value={raw === undefined || raw === null ? "" : String(raw)}
                          onChange={(e) => updateInput(field.key, e.target.value === "" ? undefined : Number(e.target.value))}
                        />
                      ) : (
                        <input
                          className={cn(inputClass, "py-1 font-mono text-[11px]")}
                          value={raw === undefined || raw === null ? "" : typeof raw === "string" ? raw : JSON.stringify(raw)}
                          onChange={(e) => updateInput(field.key, e.target.value)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {node.dependsOn.length > 0 && (
            <div className="space-y-1.5 border-t border-border-faint pt-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                {t("workflows.studio.debugUpstreamHeading", { defaultValue: "Upstream node outputs (JSON)" })}
              </div>
              {node.dependsOn.map((dep) => (
                <WorkflowJsonField
                  key={dep}
                  value={effectivePriorOutputs[dep] ?? {}}
                  emptyFallback={{}}
                  label={`nodes.${dep}.outputs`}
                  minHeightPx={58}
                  maxHeightPx={140}
                  onChangeValue={(parsed) => {
                    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                      setPriorOverrides((prev) => ({
                        ...prev,
                        [dep]: parsed as Record<string, unknown>,
                      }));
                    }
                  }}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {result?.status === "needs_approval" && result.pendingApproval && (
        <div className="space-y-1.5 rounded-lg border border-warn/40 bg-warn/10 p-2 text-[11px]">
          <p className="flex items-center gap-1 font-medium text-text">
            <ShieldCheck size={12} className="text-warn" />
            {t("workflows.studio.testNeedsApproval", { defaultValue: "Confirm side-effecting step test" })}
          </p>
          <p className="font-mono text-[10px] text-muted">{result.pendingApproval.resources.join(", ")}</p>
          <div className="flex gap-1.5">
            {onSendWorkflow && (
              <button
                type="button"
                disabled={testing}
                onClick={onSendWorkflow}
                className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-[11px] font-medium text-accent-fg hover:bg-accent/90"
              >
                <Check size={11} />
                {t("tasks.sendToConversation")}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (persistedResult === undefined) setLocalResult(null);
                onClearResult?.(node.id);
              }}
              className={cn(buttonClass, "py-1 text-[11px]")}
            >
              {t("workflows.cancel")}
            </button>
          </div>
        </div>
      )}

      {(testError || result?.status === "failed") && (
        <div className="space-y-1 rounded-lg border border-error/35 bg-error/10 p-2 text-[11px] text-error">
          <div className="flex items-center justify-between gap-2 font-medium">
            <span className="inline-flex items-center gap-1">
              <AlertCircle size={12} />
              {t("workflows.studio.debugFailed", { defaultValue: "Step failed" })}
            </span>
            <span className="flex items-center gap-2 font-mono text-[10px]">
              {result?.exitCode !== undefined && result?.exitCode !== null && `exit ${result.exitCode}`}
              {typeof result?.durationMs === "number" && `${result.durationMs} ms`}
            </span>
          </div>
          <p className="break-words font-mono text-[10px]">{testError || result?.error}</p>
        </div>
      )}

      {result && result.status !== "needs_approval" && (
        <div className="overflow-hidden rounded-xl border border-border bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-faint bg-surface-2/55 px-2.5 py-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setOutputTab("result")}
                className={cn(
                  "rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors",
                  outputTab === "result" ? "bg-surface text-text shadow-2xs" : "text-muted hover:text-text",
                )}
              >
                {t("workflows.studio.debugTabResult", { defaultValue: "Output" })}
              </button>
              <button
                type="button"
                onClick={() => setOutputTab("logs")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors",
                  outputTab === "logs" ? "bg-surface text-text shadow-2xs" : "text-muted hover:text-text",
                )}
              >
                <Terminal size={10} />
                <span>{t("workflows.studio.debugTabLogs", { defaultValue: "Logs" })}</span>
                {hasLogs && <span className="h-1.5 w-1.5 rounded-full bg-accent" />}
              </button>
              <button
                type="button"
                onClick={() => setOutputTab("details")}
                className={cn(
                  "rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors",
                  outputTab === "details" ? "bg-surface text-text shadow-2xs" : "text-muted hover:text-text",
                )}
              >
                {t("workflows.studio.debugTabDetails", { defaultValue: "Details" })}
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {typeof result.durationMs === "number" && (
                <span className="inline-flex items-center gap-0.5 rounded bg-surface px-1.5 py-0.5 font-mono text-[9px] text-muted">
                  <Clock size={9} />
                  <span>{t("workflows.studio.durationMs", { ms: result.durationMs, defaultValue: "{{ms}}ms" })}</span>
                </span>
              )}
              {result.selectedBranch && (
                <span className="rounded bg-warn/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-warn">
                  {result.selectedBranch}
                </span>
              )}
              {outputTab === "result" && formattedJson && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(formattedJson).catch(() => {});
                    setCopiedOut(true);
                    setTimeout(() => setCopiedOut(false), 1200);
                  }}
                  aria-label={t("workflows.studio.copyCode", { defaultValue: "Copy content" })}
                  className="rounded p-0.5 text-muted hover:text-text"
                >
                  {copiedOut ? <Check size={11} className="text-ok" /> : <Copy size={11} />}
                </button>
              )}
            </div>
          </div>

          {outputTab === "result" ? (
            formattedJson ? (
              <div className="max-h-56 overflow-auto">
                <CodeViewer code={formattedJson} language="json" className="rounded-none text-[11px]" />
              </div>
            ) : (
              <p className="p-2.5 text-[11px] text-muted">
                {t("workflows.studio.debugNoOutputs", { defaultValue: "No JSON outputs returned." })}
              </p>
            )
          ) : outputTab === "logs" ? (
            <div className="max-h-56 space-y-2 overflow-auto p-2.5">
              {result.stdout && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                    {t("workflows.studio.debugStdout", { defaultValue: "stdout" })}
                  </div>
                  <pre className="overflow-x-auto rounded-lg bg-surface-2/70 p-2 font-mono text-[10px] text-text">
                    {result.stdout}
                  </pre>
                </div>
              )}
              {result.stderr && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-error">
                    {t("workflows.studio.debugStderr", { defaultValue: "stderr" })}
                  </div>
                  <pre className="overflow-x-auto rounded-lg bg-error/5 p-2 font-mono text-[10px] text-error">
                    {result.stderr}
                  </pre>
                </div>
              )}
              {result.handoff?.summary && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                    {t("workflows.studio.debugHandoff", { defaultValue: "handoff" })}
                  </div>
                  <p className="rounded-lg bg-surface-2/50 p-2 text-[11px] text-text">{result.handoff.summary}</p>
                </div>
              )}
              {!hasLogs && (
                <p className="text-[11px] text-muted">
                  {t("workflows.studio.debugNoLogs", { defaultValue: "No console output recorded." })}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-2 p-2.5 text-[11px]">
              <div className="flex flex-wrap gap-2 font-mono text-[10px] text-muted">
                <span>{t("workflows.studio.debugStatusMeta", { status: result.status, defaultValue: "status: {{status}}" })}</span>
                {typeof result.durationMs === "number" && (
                  <span>{t("workflows.studio.debugDurationMeta", { ms: result.durationMs, defaultValue: "duration: {{ms}} ms" })}</span>
                )}
                {result.exitCode !== undefined && result.exitCode !== null && (
                  <span>{t("workflows.studio.debugExitMeta", { code: result.exitCode, defaultValue: "exit: {{code}}" })}</span>
                )}
              </div>
              {result.artifacts && result.artifacts.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                    {t("workflows.studio.debugArtifacts", { defaultValue: "Verified artifacts" })}
                  </div>
                  {result.artifacts.map((art) => (
                    <div key={art.path} className="flex items-center justify-between gap-2 rounded-lg bg-surface-2/60 px-2 py-1 font-mono text-[10px]">
                      <span className="truncate text-text">{art.path}</span>
                      <span className="shrink-0 text-muted">{art.sha256.slice(0, 8)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function RunInputsModal({
  definition,
  onCancel,
  onSubmit,
}: {
  definition: WorkflowDefinition;
  onCancel: () => void;
  onSubmit: (inputs: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation("pages");
  const fields = definition.inputsSchema ?? [];
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const f of fields) {
      const defVal = definition.defaultInputs?.[f.key] ?? f.defaultValue;
      initial[f.key] = defVal === undefined || defVal === null ? "" : typeof defVal === "string" ? defVal : JSON.stringify(defVal);
    }
    return initial;
  });
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = () => {
    const parsed: Record<string, unknown> = {};
    for (const f of fields) {
      const fieldLabel = workflowFieldLabel(t, f.label || f.key);
      const raw = (values[f.key] ?? "").trim();
      if (!raw) {
        if (f.required) {
          setFormError(
            t("workflows.studio.missingRunInput", {
              field: fieldLabel,
              defaultValue: "Please provide {{field}}",
            }),
          );
          return;
        }
        continue;
      }
      if (f.fieldType === "number") {
        const n = Number(raw);
        if (!Number.isFinite(n)) {
          setFormError(
            t("workflows.studio.invalidRunInputNumber", {
              field: fieldLabel,
              defaultValue: "{{field}} must be a number",
            }),
          );
          return;
        }
        parsed[f.key] = n;
      } else if (f.fieldType === "boolean") {
        parsed[f.key] = raw === "true" || raw === "1";
      } else if (f.fieldType === "json") {
        try {
          parsed[f.key] = JSON.parse(raw);
        } catch {
          setFormError(
            t("workflows.studio.invalidRunInputJson", {
              field: fieldLabel,
              defaultValue: "{{field}} must be valid JSON",
            }),
          );
          return;
        }
      } else {
        parsed[f.key] = values[f.key];
      }
    }
    onSubmit(parsed);
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={t("workflows.studio.runInputsTitle", { defaultValue: "Workflow run inputs" })} className="fixed inset-0 z-50 flex items-center justify-center bg-bg/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-xl">
        <div className="flex items-center justify-between border-b border-border-faint pb-2.5">
          <div>
            <h2 className="font-serif text-lg font-medium text-text">
              {t("workflows.studio.runInputsTitle", { defaultValue: "Workflow run inputs" })}
            </h2>
            <p className="text-xs text-muted">{definition.title}</p>
          </div>
          <button type="button" onClick={onCancel} aria-label={t("workflows.cancel")} className="rounded-lg p-1 text-muted hover:bg-surface-2 hover:text-text">
            <X size={16} />
          </button>
        </div>
        <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
          {fields.map((field) => (
            <LocalField
              key={field.key}
              label={`${workflowFieldLabel(t, field.label || field.key)}${field.required ? " *" : ""}`}
            >
              <input
                className={cn(inputClass, field.fieldType === "json" || field.fieldType === "filePath" ? "font-mono" : "")}
                title={field.key}
                value={values[field.key] ?? ""}
                onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
              />
            </LocalField>
          ))}
        </div>
        {formError && <p role="alert" className="text-xs text-error">{formError}</p>}
        <div className="flex justify-end gap-2 border-t border-border-faint pt-3">
          <button type="button" className={buttonClass} onClick={onCancel}>
            {t("workflows.cancel")}
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent/90"
          >
            <Play size={12} />
            {t("workflows.studio.startWithInputs", { defaultValue: "Start workflow" })}
          </button>
        </div>
      </div>
    </div>
  );
}

export function CapabilitySelectHelpers({
  node,
  capabilities,
  onChange,
}: {
  node: WorkflowNode;
  capabilities: WorkflowCapabilities | null;
  onChange: (next: WorkflowNode) => void;
}) {
  const { t } = useTranslation("pages");
  if (!capabilities) return null;
  if (node.kind === "tool" && capabilities.mcpServers.length > 0) {
    const selectedServer = capabilities.mcpServers.find((s) => s.id === node.serverId);
    const serverTools = (selectedServer?.tools ?? [])
      .map((item) => (typeof item === "string" ? item : typeof item === "object" && item && "name" in item ? String((item as { name: unknown }).name) : ""))
      .filter(Boolean);
    return (
      <div className="space-y-1.5 rounded-xl border border-border-faint bg-surface-2/40 p-2.5">
        <LocalField label={t("workflows.studio.discoveredServer", { defaultValue: "Configured MCP servers" })}>
          <select
            className={inputClass}
            value={capabilities.mcpServers.some((s) => s.id === node.serverId) ? node.serverId : ""}
            onChange={(e) => {
              if (e.target.value) onChange({ ...node, serverId: e.target.value });
            }}
          >
            <option value="">{t("workflows.studio.customServerOption", { defaultValue: "Custom / manual…" })}</option>
            {capabilities.mcpServers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id}
              </option>
            ))}
          </select>
        </LocalField>
        {serverTools.length > 0 && (
          <LocalField label={t("workflows.studio.discoveredTool", { defaultValue: "Available tools" })}>
            <select
              className={inputClass}
              value={serverTools.includes(node.toolName) ? node.toolName : ""}
              onChange={(e) => {
                if (e.target.value) onChange({ ...node, toolName: e.target.value });
              }}
            >
              <option value="">{t("workflows.studio.customToolOption", { defaultValue: "Custom / manual…" })}</option>
              {serverTools.map((tool) => (
                <option key={tool} value={tool}>
                  {tool}
                </option>
              ))}
            </select>
          </LocalField>
        )}
      </div>
    );
  }
  if (node.kind === "agent" && capabilities.skills.length > 0) {
    const currentSkills = node.skills ?? [];
    return (
      <div className="space-y-1.5 border-t border-border-faint pt-2">
        <span className="block text-[11px] font-medium text-text">
          {t("workflows.studio.attachSkills", { defaultValue: "Attach workspace skills" })}
        </span>
        <div className="flex flex-wrap gap-1">
          {capabilities.skills.map((skill) => {
            const name = skill.name;
            if (!name) return null;
            const active = currentSkills.includes(name);
            return (
              <button
                key={name}
                type="button"
                onClick={() =>
                  onChange({
                    ...node,
                    skills: active ? currentSkills.filter((s) => s !== name) : [...currentSkills, name],
                  })
                }
                className={cn(
                  "rounded-full border px-2 py-0.5 font-mono text-[10px] transition-colors",
                  active ? "border-accent/50 bg-accent/10 text-accent" : "border-border bg-surface-2/40 text-muted hover:text-text",
                )}
              >
                {name}
              </button>
            );
          })}
        </div>
      </div>
    );
  }
  return null;
}
