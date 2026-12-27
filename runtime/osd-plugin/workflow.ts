import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const TERMINAL_RUN_STATUSES = new Set(["complete", "failed", "cancelled", "recovery_required"]);

export const WORKFLOW_ORCHESTRATION_SYSTEM = [
  "You are the KappaPilot research agent orchestrating domain tools and hybrid workflows (deterministic `code`, `tool`, `http`, `template`, `if_else`, `loop`, `human_gate`, `subworkflow`, plus `llm` and `agent` nodes).",
  "Use compute_submit for a single background calculation on a workspace script. For calculations that depend on other steps, use the same scriptPath, language, args, timeoutSec and outputArtifacts on a workflow code node.",
  "Workflow selection is agent-driven: when a user's goal fits a multi-step pipeline, first call `workflow_list_templates` (and `workflow_list_capabilities` when composing custom steps) to inspect managed project and enabled extension templates.",
  "Do NOT ask the user to open the Workflows page to configure or launch a workflow manually. Instead, decide autonomously whether a managed template applies, infer concrete parameter values (`inputs`) from the conversation and workspace, and call `workflow_prepare_template` (or `workflow_run` for custom DAGs) so the workflow prepares (or auto-starts when workflow auto-approval is enabled).",
  "When a workflow fails, enters `recovery_required`, stalls, or times out: do NOT stop and merely report the failure. Call `workflow_inspect` to read the failed node's error, inputs, and artifacts; fix the underlying problem in the workspace (bad/missing files, parameters, environment, or workflow nodes via `workflow_patch_node`); and automatically re-run with `workflow_control` (`recover_and_continue`, `continue_from_failure`, `retry`, or `repair_fork` with updated `inputs`/`definition`), waiting for completion (up to 2 repair cycles before concluding).",
  "For a single atomic research operation, run its approved CLI tool directly. Read `modules/workflow-composer/GUIDE.md` under `research-planning` before designing custom multi-step pipelines.",
].join("\n");

interface GatewayConnection {
  base: string;
  token: string;
}

function readGatewayConnection(): GatewayConnection {
  const gatewayFile = process.env.KAPPAPILOT_GATEWAY_FILE;
  if (!gatewayFile) {
    throw new Error("Workflow gateway connection is unavailable in this runtime");
  }
  const raw = readFileSync(gatewayFile, "utf8");
  let port = 0;
  let token = "";
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    const space = trimmed.indexOf(" ");
    if (space < 0) continue;
    const key = trimmed.slice(0, space);
    const value = trimmed.slice(space + 1).trim();
    if (key === "port") {
      const parsed = Number.parseInt(value, 10);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) port = parsed;
    } else if (key === "token") {
      token = value;
    }
  }
  if (!port || !token) {
    throw new Error("KappaPilot gateway is not listening yet; retry in a moment");
  }
  return { base: `http://127.0.0.1:${port}`, token };
}

async function workflowGatewayRequest<T = unknown>(
  operation: string,
  input: unknown,
  workspace: string,
  originSessionId: string,
  timeoutMs?: number,
): Promise<T> {
  const { base, token } = readGatewayConnection();
  const controller = timeoutMs ? new AbortController() : undefined;
  const timer = timeoutMs ? setTimeout(() => controller?.abort(), timeoutMs) : undefined;
  try {
    const response = await fetch(`${base}/v1/workflows/request`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-OSD-Origin-Session": originSessionId,
      },
      body: JSON.stringify({ operation, input, workspace }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    const payload = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      const message = typeof payload?.error === "string" ? payload.error : `Workflow request failed (${response.status})`;
      throw new Error(message);
    }
    return payload as T;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Build a compact summary of unarchived workflow runs and pending drafts owned
 * by `sessionId` so the chat agent retains awareness across reconnects, context
 * compaction, and message reverts instead of starting duplicate runs.
 */
export async function buildSessionWorkflowContext(
  workspace: string,
  sessionId: string,
): Promise<string | null> {
  let payload: { runs?: Array<Record<string, any>>; drafts?: Array<Record<string, any>> };
  try {
    payload = await workflowGatewayRequest<{ runs?: Array<Record<string, any>>; drafts?: Array<Record<string, any>> }>(
      "list",
      {},
      workspace,
      sessionId,
      1500,
    );
  } catch {
    return null;
  }
  const ownedRuns = (payload.runs ?? []).filter(
    (run) => run && run.ownerSessionId === sessionId && !run.archivedAt,
  );
  const supersededIds = new Set<string>();
  for (const run of ownedRuns) {
    if (typeof run.parentRunId === "string" && run.parentRunId) {
      supersededIds.add(run.parentRunId);
    }
  }
  const latestRuns = ownedRuns
    .filter((run) => !supersededIds.has(String(run.runId)))
    .sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0))
    .slice(0, 5);
  const ownedDrafts = (payload.drafts ?? []).filter(
    (draft) =>
      draft &&
      draft.preparedRun?.ownerSessionId === sessionId &&
      draft.discardedAt === undefined,
  );
  if (latestRuns.length === 0 && ownedDrafts.length === 0) return null;

  const lines: string[] = [
    "[Session Workflows — Live Host State]",
    "The following workflows are attached to this conversation in the durable host store (persisted across reconnects, compaction, and message reverts). Before starting a new workflow for the same study, check whether an existing run can be inspected or resumed via `workflow_inspect` + `workflow_control` (`recover_and_continue`, `continue_from_failure`, or `repair_fork` with `reuseSuccessful: true`).",
  ];
  for (const run of latestRuns) {
    const nodes = Array.isArray(run.nodes) ? run.nodes : [];
    const doneCount = nodes.filter((n: Record<string, any>) => n.status === "complete" || n.status === "skipped").length;
    const attention = nodes
      .filter((n: Record<string, any>) =>
        ["failed", "recovery_required", "awaiting_approval", "interrupted", "running"].includes(String(n.status)),
      )
      .map((n: Record<string, any>) => {
        const attempts = Array.isArray(n.attempts) ? n.attempts : [];
        const latest = attempts[attempts.length - 1] as Record<string, any> | undefined;
        const err = n.error ?? latest?.error;
        const errPart = typeof err === "string" && err.trim() ? `: ${err.trim().slice(0, 140)}` : "";
        return `${n.node?.id}(${n.status}${errPart})`;
      });
    const artifacts = nodes
      .flatMap((n: Record<string, any>) => {
        const attempts = Array.isArray(n.attempts) ? n.attempts : [];
        const latest = attempts[attempts.length - 1] as Record<string, any> | undefined;
        return Array.isArray(latest?.artifacts) ? latest.artifacts.map((a: Record<string, any>) => String(a.path)) : [];
      })
      .slice(-6);
    const parentNote = run.parentRunId ? ` [forked from ${run.parentRunId}]` : "";
    lines.push(
      `- Run ${run.runId}${parentNote} "${run.title}": status=${run.status} (${doneCount}/${nodes.length} nodes done)` +
        (attention.length ? `; nodes: ${attention.join(", ")}` : "") +
        (artifacts.length ? `; artifacts: ${artifacts.join(", ")}` : ""),
    );
  }
  for (const draft of ownedDrafts.slice(0, 3)) {
    lines.push(`- Pending draft ${draft.id} "${draft.definition?.title ?? draft.id}" (awaiting user launch confirmation)`);
  }
  return lines.join("\n");
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export interface ComposeWorkflowNodeInput {
  kind?: "agent" | "llm" | "code" | "tool" | "http" | "template" | "if_else" | "loop" | "human_gate" | "subworkflow";
  id: string;
  dependsOn?: string[];
  when?: { sourceNode: string; branchId: string } | null;
  expertId?: string;
  goal?: string;
  skills?: string[];
  viewpoint?: string | null;
  inputs?: Array<{ path: string; description: string }>;
  outputArtifacts?: string[];
  outputContract?: { artifacts?: string[]; requireEvidence?: boolean };
  requireEvidence?: boolean;
  model?: { kind: "inherit-expert" } | { kind: "pinned"; modelId: string; variant?: string | null };
  systemPrompt?: string | null;
  userPrompt?: string;
  temperature?: number | null;
  responseSchema?: Record<string, unknown> | null;
  language?: "python" | "r" | "shell";
  script?: string | null;
  scriptPath?: string | null;
  args?: string[];
  timeoutSec?: number | null;
  serverId?: string;
  toolName?: string;
  arguments?: Record<string, unknown>;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  extractJsonPath?: string | null;
  template?: "join" | "jinja" | "json_extract";
  joinMode?: "all" | "any_settled";
  source?: string | null;
  branches?: Array<{ id: string; label: string; condition: string }>;
  defaultBranchId?: string;
  mode?: "for_each" | "while";
  itemsExpr?: string | null;
  conditionExpr?: string | null;
  maxIterations?: number;
  bodyNodes?: ComposeWorkflowNodeInput[];
  prompt?: string;
  reviewArtifacts?: string[];
  formFields?: Array<{ key: string; label: string; fieldType?: string; required?: boolean; defaultValue?: unknown; description?: string | null }>;
  workflowId?: string;
  scope?: "project" | "builtin";
  inputMapping?: Record<string, string>;
  onError?: "fail" | "continue";
  retryPolicy?: { maxRetries?: number; backoffMs?: number };
}

export interface ComposeWorkflowInput {
  schemaVersion?: 1 | 2;
  title: string;
  goal: string;
  inputsSchema?: Array<{ key: string; label: string; fieldType?: string; required?: boolean; defaultValue?: unknown; description?: string | null }>;
  defaultInputs?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
  nodes: ComposeWorkflowNodeInput[];
  limits?: {
    maxParallelNodes?: number;
    maxNodes?: number;
    maxAttempts?: number;
    maxAssignments?: number;
  };
  wait?: boolean;
  waitForApproval?: boolean;
  timeoutSeconds?: number;
}

function normalizeModel(model?: ComposeWorkflowNodeInput["model"]) {
  return model && model.kind === "pinned"
    ? { kind: "pinned" as const, modelId: String(model.modelId), variant: model.variant ?? null }
    : { kind: "inherit-expert" as const };
}

function normalizeOutputContract(node: ComposeWorkflowNodeInput) {
  const artifacts = Array.isArray(node.outputContract?.artifacts)
    ? node.outputContract.artifacts.map(String)
    : Array.isArray(node.outputArtifacts)
      ? node.outputArtifacts.map(String)
      : [];
  const requireEvidence = Boolean(node.outputContract?.requireEvidence ?? node.requireEvidence);
  return { artifacts, requireEvidence };
}

function normalizeNode(node: ComposeWorkflowNodeInput): Record<string, unknown> {
  const id = String(node.id ?? "").trim();
  const dependsOn = Array.isArray(node.dependsOn) ? node.dependsOn.map(String) : [];
  const when = node.when ? { sourceNode: String(node.when.sourceNode), branchId: String(node.when.branchId) } : undefined;
  const retryPolicy =
    node.retryPolicy && typeof node.retryPolicy === "object"
      ? {
          maxRetries: clampInt(node.retryPolicy.maxRetries, 1, 0, 3),
          backoffMs: clampInt(node.retryPolicy.backoffMs, 1000, 100, 10_000),
        }
      : undefined;
  const base = {
    id,
    dependsOn,
    ...(when ? { when } : {}),
    ...(node.onError === "continue" ? { onError: "continue" as const } : {}),
    ...(retryPolicy ? { retryPolicy } : {}),
  };
  const kind = node.kind ?? "agent";

  switch (kind) {
    case "template":
      return {
        ...base,
        kind: "template",
        template: node.template ?? "join",
        ...(node.joinMode ? { joinMode: node.joinMode } : {}),
        ...(node.source !== undefined ? { source: node.source } : {}),
      };
    case "llm":
      return {
        ...base,
        kind: "llm",
        model: normalizeModel(node.model),
        ...(node.systemPrompt !== undefined ? { systemPrompt: node.systemPrompt } : {}),
        userPrompt: String(node.userPrompt ?? node.goal ?? "").trim(),
        ...(node.temperature !== undefined ? { temperature: node.temperature } : {}),
        ...(node.responseSchema !== undefined ? { responseSchema: node.responseSchema } : {}),
        inputs: Array.isArray(node.inputs) ? node.inputs.map((i) => ({ path: String(i.path), description: String(i.description) })) : [],
        outputContract: normalizeOutputContract(node),
      };
    case "code":
      return {
        ...base,
        kind: "code",
        language: node.language ?? "python",
        ...(node.script !== undefined ? { script: node.script } : {}),
        ...(node.scriptPath !== undefined ? { scriptPath: node.scriptPath } : {}),
        ...(Array.isArray(node.args) ? { args: node.args.map(String) } : {}),
        inputs: Array.isArray(node.inputs) ? node.inputs.map((i) => ({ path: String(i.path), description: String(i.description) })) : [],
        outputContract: normalizeOutputContract(node),
        ...(node.timeoutSec !== undefined ? { timeoutSec: node.timeoutSec } : {}),
      };
    case "tool":
      return {
        ...base,
        kind: "tool",
        serverId: String(node.serverId ?? "scimesh").trim(),
        toolName: String(node.toolName ?? "").trim(),
        ...(node.timeoutSec !== undefined ? { timeoutSec: node.timeoutSec } : {}),
        arguments: node.arguments && typeof node.arguments === "object" ? node.arguments : {},
        outputContract: normalizeOutputContract(node),
      };
    case "http":
      return {
        ...base,
        kind: "http",
        method: node.method ?? "GET",
        url: String(node.url ?? "").trim(),
        ...(node.headers ? { headers: node.headers } : {}),
        ...(node.query ? { query: node.query } : {}),
        ...(node.body !== undefined ? { body: node.body } : {}),
        ...(node.extractJsonPath !== undefined ? { extractJsonPath: node.extractJsonPath } : {}),
        ...(node.timeoutSec !== undefined ? { timeoutSec: node.timeoutSec } : {}),
        outputContract: normalizeOutputContract(node),
      };
    case "if_else":
      return {
        ...base,
        kind: "if_else",
        branches: Array.isArray(node.branches) ? node.branches : [],
        defaultBranchId: String(node.defaultBranchId ?? "default").trim(),
      };
    case "loop":
      return {
        ...base,
        kind: "loop",
        mode: node.mode ?? "for_each",
        ...(node.itemsExpr !== undefined ? { itemsExpr: node.itemsExpr } : {}),
        ...(node.conditionExpr !== undefined ? { conditionExpr: node.conditionExpr } : {}),
        maxIterations: clampInt(node.maxIterations, 5, 1, 20),
        bodyNodes: Array.isArray(node.bodyNodes) ? node.bodyNodes.map(normalizeNode) : [],
        outputContract: normalizeOutputContract(node),
      };
    case "human_gate":
      return {
        ...base,
        kind: "human_gate",
        prompt: String(node.prompt ?? node.goal ?? "").trim(),
        ...(Array.isArray(node.reviewArtifacts) ? { reviewArtifacts: node.reviewArtifacts.map(String) } : {}),
        ...(Array.isArray(node.formFields) ? { formFields: node.formFields } : {}),
      };
    case "subworkflow":
      return {
        ...base,
        kind: "subworkflow",
        workflowId: String(node.workflowId ?? "").trim(),
        scope: node.scope ?? "project",
        ...(node.inputMapping ? { inputMapping: node.inputMapping } : {}),
      };
    case "agent":
    default:
      return {
        ...base,
        kind: "agent",
        expertId: String(node.expertId ?? "").trim(),
        goal: String(node.goal ?? "").trim(),
        model: normalizeModel(node.model),
        ...(Array.isArray(node.skills) && node.skills.length > 0 ? { skills: node.skills.map(String) } : {}),
        inputs: Array.isArray(node.inputs)
          ? node.inputs.map((item) => ({ path: String(item.path), description: String(item.description) }))
          : [],
        viewpoint: typeof node.viewpoint === "string" && node.viewpoint.trim() ? node.viewpoint.trim() : null,
        outputContract: normalizeOutputContract(node),
      };
  }
}

export function normalizeWorkflowDefinition(raw: ComposeWorkflowInput) {
  const title = String(raw.title ?? "").trim();
  const goal = String(raw.goal ?? "").trim();
  if (!title || !goal) throw new Error("Workflow title and goal are required");
  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) {
    throw new Error("Workflow must contain at least one node");
  }
  const nodes = raw.nodes.map(normalizeNode);
  const hasV2Nodes = nodes.some(
    (n) => n.kind !== "agent" && !(n.kind === "template" && n.template === "join" && !n.when && !n.joinMode),
  );
  const schemaVersion = raw.schemaVersion ?? (hasV2Nodes || raw.inputsSchema?.length || raw.defaultInputs ? 2 : 1);
  const maxNodes = clampInt(raw.limits?.maxNodes, Math.max(12, nodes.length), nodes.length, 64);

  return {
    schemaVersion,
    title,
    goal,
    ...(Array.isArray(raw.inputsSchema) && raw.inputsSchema.length > 0 ? { inputsSchema: raw.inputsSchema } : {}),
    ...(raw.defaultInputs ? { defaultInputs: raw.defaultInputs } : {}),
    nodes,
    limits: {
      maxParallelNodes: clampInt(raw.limits?.maxParallelNodes, 2, 1, 8),
      maxNodes,
      maxAttempts: clampInt(raw.limits?.maxAttempts, 2, 1, 5),
      maxAssignments: clampInt(raw.limits?.maxAssignments, Math.max(24, nodes.length * 2), 1, 1000),
    },
  };
}

function summarizeSnapshot(snapshot: Record<string, any>) {
  const nodes = Array.isArray(snapshot.nodes)
    ? snapshot.nodes.map((entry: Record<string, any>) => {
        const attempts = Array.isArray(entry.attempts) ? entry.attempts : [];
        const latest = attempts[attempts.length - 1] as Record<string, any> | undefined;
        return {
          id: entry.node?.id,
          kind: entry.node?.kind,
          expertId: entry.node?.expertId ?? null,
          status: entry.status,
          attemptCount: attempts.length,
          error: entry.error ?? latest?.error ?? null,
          sessionId: latest?.sessionId ?? null,
          pendingApproval: latest?.pendingApproval ?? null,
          handoff: latest?.handoff ?? null,
          outputs: latest?.outputs ?? null,
          selectedBranch: latest?.selectedBranch ?? null,
          artifacts: latest?.artifacts ?? [],
        };
      })
    : [];
  const summary: Record<string, unknown> = {
    runId: snapshot.runId,
    parentRunId: snapshot.parentRunId ?? null,
    engine: snapshot.engine,
    title: snapshot.title,
    status: snapshot.status,
    control: snapshot.control,
    sequence: snapshot.sequence,
    assignmentsStarted: snapshot.assignmentsStarted,
    limits: snapshot.limits ?? null,
    inputs: snapshot.inputs ?? {},
    schedulerError: snapshot.schedulerError ?? null,
    nodes,
  };
  if (snapshot.status === "failed" || snapshot.status === "recovery_required") {
    summary.recoveryHint =
      "Workflow stopped in a recoverable state. Inspect the failed/interrupted node errors, repair any bad inputs/files/scripts or patch the workflow definition, then re-run using workflow_control (recover_and_continue, continue_from_failure, retry, or repair_fork).";
  }
  return summary;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Workflow wait aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Workflow wait aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export const workflowListExpertsTool = {
  name: "workflow_list_experts",
  description:
    "List available native research experts in the current workspace and check whether the active workflow engine (LangGraph or EvoFlow) is ready before composing a workflow.",
  input: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
} as const;

export const workflowListCapabilitiesTool = {
  name: "workflow_list_capabilities",
  description:
    "Discover installed workflow capabilities in the active workspace: experts, MCP servers/tools, loaded skills, supported deterministic/AI node kinds, and active engine readiness.",
  input: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
} as const;

export const workflowListTemplatesTool = {
  name: "workflow_list_templates",
  description:
    "List all available managed workflow templates (project-saved, builtin-customized, enabled extension templates, and tool recipes) along with their required inputsSchema and defaultInputs so you can decide which template to prepare for user review.",
  input: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
} as const;

export const workflowPrepareTemplateTool = {
  name: "workflow_prepare_template",
  description:
    "Select a managed workflow template by templateId, fill in concrete recommended parameter values (`inputs`), and submit a prepared launch draft for the user to inspect and confirm in the conversation / right sidebar.",
  input: {
    type: "object",
    properties: {
      templateId: { type: "string", minLength: 1, description: "Template id returned by workflow_list_templates." },
      scope: {
        type: "string",
        enum: ["project", "builtin", "extension", "recipe"],
        description: "Optional scope disambiguator if multiple scopes share an id.",
      },
      inputs: {
        type: "object",
        description: "Concrete parameter values proposed by the agent for user review and launch confirmation.",
      },
      title: { type: "string", description: "Optional custom run title describing this specific study." },
      wait: { type: "boolean", description: "Whether to wait for user start and run settlement (default true)." },
      waitForApproval: { type: "boolean", description: "Wait even when a node awaits host/human approval (default false)." },
      timeoutSeconds: { type: "integer", minimum: 10, maximum: 3600 },
    },
    required: ["templateId"],
    additionalProperties: false,
  },
} as const;

export const workflowValidateTool = {
  name: "workflow_validate",
  description:
    "Validate a composed v1/v2 workflow definition (topology, node fields, variable references, expert bindings, and active scheduler graph compilation) without saving or running it.",
  input: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1 },
      goal: { type: "string", minLength: 1 },
      schemaVersion: { type: "integer", enum: [1, 2] },
      inputsSchema: { type: "array", items: { type: "object" } },
      defaultInputs: { type: "object" },
      nodes: { type: "array", minItems: 1, items: { type: "object" } },
      limits: { type: "object" },
    },
    required: ["title", "goal", "nodes"],
    additionalProperties: false,
  },
} as const;

export const workflowSaveTool = {
  name: "workflow_save",
  description:
    "Save a validated workflow definition to the project workflow library after explicit user approval.",
  input: {
    type: "object",
    properties: {
      id: { type: "string" },
      expectedVersion: { type: "integer", minimum: 1 },
      title: { type: "string", minLength: 1 },
      goal: { type: "string", minLength: 1 },
      schemaVersion: { type: "integer", enum: [1, 2] },
      inputsSchema: { type: "array", items: { type: "object" } },
      defaultInputs: { type: "object" },
      nodes: { type: "array", minItems: 1, items: { type: "object" } },
      limits: { type: "object" },
    },
    required: ["title", "goal", "nodes"],
    additionalProperties: false,
  },
} as const;

export type ComputeSubmission = Pick<ComposeWorkflowNodeInput, "language" | "args" | "timeoutSec" | "outputArtifacts"> & {
  title: string;
  scriptPath: string;
};

export const computeSubmitTool = {
  name: "compute_submit",
  description: "Schedule a local workspace script in the background. Returns its conversation approval draft or run ID immediately. Use workflow_inspect and workflow_control to follow or cancel the run.",
  input: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1 },
      scriptPath: { type: "string", minLength: 1, description: "Workspace-relative path to the script." },
      language: { type: "string", enum: ["python", "r", "shell"], description: "Defaults to Python. Shell uses PowerShell on Windows and sh on Unix." },
      args: { type: "array", items: { type: "string" } },
      timeoutSec: { type: "integer", minimum: 1, maximum: 3600 },
      outputArtifacts: { type: "array", items: { type: "string" }, description: "Workspace-relative files to verify after the script exits." },
    },
    required: ["title", "scriptPath"],
    additionalProperties: false,
  },
} as const;

export function submitCompute(
  context: Parameters<typeof runComposedWorkflow>[0],
  workspace: string,
  { title, scriptPath, language, args, timeoutSec, outputArtifacts }: ComputeSubmission,
): Promise<string> {
  return runComposedWorkflow(context, workspace, {
    title, goal: title, wait: false,
    nodes: [{ id: "compute", kind: "code", scriptPath, language, args, timeoutSec, outputArtifacts }],
  });
}

export const workflowRunTool = {
  name: "workflow_run",
  description:
    "Prepare a hybrid DAG workflow and request its start in the current conversation. The user starts it from the conversation dialog. Returns verified node outputs and handoffs when execution settles.",
  input: {
    type: "object",
    properties: {
      schemaVersion: { type: "integer", enum: [1, 2] },
      title: { type: "string", minLength: 1, description: "Short workflow title." },
      goal: { type: "string", minLength: 1, description: "Overall scientific objective of the workflow." },
      inputsSchema: { type: "array", items: { type: "object" } },
      defaultInputs: { type: "object" },
      inputs: { type: "object", description: "Runtime parameter values for {{#inputs.<key>#}}." },
      nodes: {
        type: "array",
        minItems: 1,
        description: "Workflow nodes (agent, llm, code, tool, http, template, if_else, loop, human_gate, subworkflow).",
        items: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: ["agent", "llm", "code", "tool", "http", "template", "if_else", "loop", "human_gate", "subworkflow"],
            },
            id: { type: "string", minLength: 1 },
            dependsOn: { type: "array", items: { type: "string" } },
            when: { type: ["object", "null"] },
            expertId: { type: "string" },
            goal: { type: "string" },
            skills: { type: "array", items: { type: "string" } },
            viewpoint: { type: ["string", "null"] },
            inputs: { type: "array", items: { type: "object" } },
            outputArtifacts: { type: "array", items: { type: "string" } },
            requireEvidence: { type: "boolean" },
            systemPrompt: { type: ["string", "null"] },
            userPrompt: { type: "string" },
            language: { type: "string", enum: ["python", "r", "shell"] },
            script: { type: ["string", "null"] },
            scriptPath: { type: ["string", "null"] },
            args: { type: "array", items: { type: "string" } },
            timeoutSec: { type: ["integer", "null"], minimum: 1, maximum: 3600 },
            serverId: { type: "string" },
            toolName: { type: "string" },
            arguments: { type: "object" },
            method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
            url: { type: "string" },
            template: { type: "string", enum: ["join", "jinja", "json_extract"] },
            joinMode: { type: "string", enum: ["all", "any_settled"] },
            source: { type: ["string", "null"] },
            branches: { type: "array", items: { type: "object" } },
            defaultBranchId: { type: "string" },
            mode: { type: "string", enum: ["for_each", "while"] },
            itemsExpr: { type: ["string", "null"] },
            conditionExpr: { type: ["string", "null"] },
            maxIterations: { type: "integer", minimum: 1, maximum: 20 },
            bodyNodes: { type: "array", items: { type: "object" } },
            prompt: { type: "string" },
            reviewArtifacts: { type: "array", items: { type: "string" } },
            formFields: { type: "array", items: { type: "object" } },
            workflowId: { type: "string" },
            scope: { type: "string", enum: ["project", "builtin"] },
            inputMapping: { type: "object" },
            onError: { type: "string", enum: ["fail", "continue"] },
            retryPolicy: { type: "object" },
          },
          required: ["id"],
        },
      },
      limits: {
        type: "object",
        properties: {
          maxParallelNodes: { type: "integer", minimum: 1, maximum: 8 },
          maxNodes: { type: "integer", minimum: 1, maximum: 64 },
          maxAttempts: { type: "integer", minimum: 1, maximum: 5 },
          maxAssignments: { type: "integer", minimum: 1, maximum: 1000 },
        },
        additionalProperties: false,
      },
      wait: { type: "boolean", description: "Whether to wait for completion (default true)." },
      waitForApproval: { type: "boolean", description: "Wait even when awaiting host/human approval (default false)." },
      timeoutSeconds: { type: "integer", minimum: 10, maximum: 3600 },
    },
    required: ["title", "goal", "nodes"],
    additionalProperties: false,
  },
} as const;

export const workflowPatchNodeTool = {
  name: "workflow_patch_node",
  description:
    "Incrementally upsert or remove nodes in a workflow definition (and optionally validate on the host) without rewriting unaffected nodes.",
  input: {
    type: "object",
    properties: {
      definition: { type: "object", description: "Base workflow definition to patch." },
      upsertNodes: { type: "array", items: { type: "object" }, description: "Nodes to add or replace by id." },
      removeNodeIds: { type: "array", items: { type: "string" }, description: "Node IDs to delete (cascades dependsOn/when references)." },
      validate: { type: "boolean", description: "Run host validation after patching (default true)." },
    },
    required: ["definition"],
    additionalProperties: false,
  },
} as const;

export const workflowControlTool = {
  name: "workflow_control",
  description:
    "Pause, resume, cancel, retry, or recover a workflow run owned by this conversation. Approvals remain interactive unless auto-approval is enabled in Settings.",
  input: {
    type: "object",
    properties: {
      runId: { type: "string", minLength: 1 },
      action: {
        type: "string",
        enum: ["pause", "resume", "cancel", "retry", "continue_from_failure", "recover_and_continue", "repair_fork"],
      },
      nodeId: { type: "string", description: "Required when action is retry." },
      inputs: { type: "object", description: "Optional updated workflow inputs when action is repair_fork." },
      definition: { type: "object", description: "Optional patched workflow definition when action is repair_fork." },
      reuseSuccessful: { type: "boolean", description: "Whether repair_fork reuses valid completed upstream steps (default true)." },
      wait: { type: "boolean", description: "Wait for the recovered/resumed run to settle (default false)." },
      timeoutSeconds: { type: "integer", minimum: 10, maximum: 3600 },
    },
    required: ["runId", "action"],
    additionalProperties: false,
  },
} as const;

export const workflowInspectTool = {
  name: "workflow_inspect",
  description: "Inspect the live snapshot, node handoffs, structured outputs, artifact receipts, and recent host events of a workflow run.",
  input: {
    type: "object",
    properties: {
      runId: { type: "string", minLength: 1 },
    },
    required: ["runId"],
    additionalProperties: false,
  },
} as const;

export async function listWorkflowExperts(workspace: string, sessionId: string): Promise<string> {
  const [expertsResult, engineStatus] = await Promise.all([
    workflowGatewayRequest<{ experts: unknown[] }>("experts", {}, workspace, sessionId),
    workflowGatewayRequest<Record<string, unknown>>("engineStatus", {}, workspace, sessionId),
  ]);
  return JSON.stringify(
    {
      defaultEngine: engineStatus.defaultEngine ?? engineStatus.engine,
      ready: Boolean(engineStatus.ready),
      error: engineStatus.error ?? null,
      experts: expertsResult.experts ?? [],
    },
    null,
    2,
  );
}

export async function listWorkflowCapabilities(workspace: string, sessionId: string): Promise<string> {
  const capabilities = await workflowGatewayRequest<Record<string, unknown>>(
    "capabilities",
    {},
    workspace,
    sessionId,
  );
  return JSON.stringify(capabilities, null, 2);
}

export async function validateComposedWorkflow(
  workspace: string,
  sessionId: string,
  input: ComposeWorkflowInput,
): Promise<string> {
  const definition = normalizeWorkflowDefinition(input);
  const result = await workflowGatewayRequest<Record<string, unknown>>(
    "validate",
    { definition },
    workspace,
    sessionId,
  );
  return JSON.stringify(result, null, 2);
}

export async function saveComposedWorkflow(
  ctx: { permission: { assert: (req: any) => Promise<void> } },
  context: { sessionID: string; agent: string; messageID: string; id: string },
  workspace: string,
  input: ComposeWorkflowInput & { id?: string; expectedVersion?: number },
): Promise<string> {
  const definition = normalizeWorkflowDefinition(input);
  await ctx.permission.assert({
    sessionID: context.sessionID,
    agent: context.agent,
    source: { type: "tool", messageID: context.messageID, id: context.id },
    action: "workflow_save",
    resources: [definition.title],
    save: [],
  });
  const saved = await workflowGatewayRequest<Record<string, unknown>>(
    "save",
    {
      ...(input.id ? { id: input.id } : {}),
      ...(input.expectedVersion ? { expectedVersion: input.expectedVersion } : {}),
      scope: "project",
      definition,
    },
    workspace,
    context.sessionID,
  );
  return JSON.stringify(saved, null, 2);
}

interface ResolvedTemplateEntry {
  id: string;
  scope: "project" | "builtin" | "extension" | "recipe";
  packageId: string | null;
  title: string;
  goal: string;
  definition: Record<string, any>;
  outputRoot?: string;
}

const RESEARCH_RUNNER_SCRIPT = [
  "import importlib.util, json, os, sys",
  "from pathlib import Path",
  "root = Path(os.environ['SCIMESH_RESEARCH_DIR'])",
  "spec = importlib.util.spec_from_file_location('research', root / 'core/research.py')",
  "api = importlib.util.module_from_spec(spec)",
  "spec.loader.exec_module(api)",
  "tool, version, destination, keys, *values = sys.argv[1:]",
  "inputs = dict(zip(json.loads(keys), values, strict=True))",
  "approved = bool(os.environ.get('SCIMESH_APPROVED_DEPENDENCY_PROFILES')) or os.environ.get('SCIMESH_APPROVED_DOCUMENT_INSTALL') == '1'",
  "result = api.invoke(tool, inputs, destination, int(version), prepare_environment=approved)",
  "Path(os.environ['SCIMESH_OUTPUT_JSON']).write_text(json.dumps(result), encoding='utf-8')",
  "print(json.dumps(result, ensure_ascii=True))",
].join("\n");

function buildRecipeDefinition(catalog: Record<string, any>, flow: Record<string, any>, requestId: string) {
  const tools: Array<Record<string, any>> = Array.isArray(catalog.tools) ? catalog.tools : [];
  const fields: Array<Record<string, unknown>> = [];
  const base = `results/research-tools/run-${requestId}`;
  const steps: Array<{ tool: string; bindings?: Record<string, string> }> = Array.isArray(flow.steps) ? flow.steps : [];
  const nodes = steps.map((step, i) => {
    const tool = tools.find((entry) => entry.id === step.tool);
    if (!tool) throw new Error(`Unavailable research tool ${step.tool}`);
    const dependsOn = new Set<string>();
    const bound: Array<{ path: string; description: string }> = [];
    const toolFields: Array<Record<string, any>> = Array.isArray(tool.fields) ? tool.fields : [];
    const args = toolFields.map((field) => {
      const ref = step.bindings?.[field.key];
      if (ref) {
        const [index, ...parts] = ref.split("/");
        const source = Number(index);
        const path = `${base}/step-${source}/${parts.join("/")}`;
        dependsOn.add(`step_${source}`);
        bound.push({ path, description: field.label });
        return path;
      }
      const key = `s${i}_${String(field.key).replace(/-/g, "_")}`;
      fields.push({
        key,
        label: steps.length === 1 ? field.label : `${tool.title} · ${field.label}`,
        fieldType: "string",
        defaultValue: field.default ?? "",
        required: Boolean(field.required),
        description: Array.isArray(field.choices) ? field.choices.join(" / ") : field.kind,
      });
      return `{{#inputs.${key}#}}`;
    });
    const destination = `${base}/step-${i}`;
    const deps = Array.isArray(tool.dependencies) && tool.dependencies.length
      ? "# kappapilot-dependencies: " + tool.dependencies.join(",") + "\n"
      : "";
    return {
      id: `step_${i}`,
      kind: "code",
      language: "python",
      script: `# kappapilot-extension: ${tool.package}\n${deps}${RESEARCH_RUNNER_SCRIPT}`,
      dependsOn: [...dependsOn],
      args: [tool.id, String(tool.version), destination, JSON.stringify(toolFields.map((f) => f.key)), ...args],
      inputs: bound,
      timeoutSec: 3600,
      outputContract: { artifacts: [`${destination}/result.json`, `${destination}/summary.md`], requireEvidence: true },
    };
  });
  return {
    schemaVersion: 2,
    title: String(flow.title ?? flow.id),
    goal: String(flow.title ?? flow.id),
    nodes,
    inputsSchema: fields,
    limits: {
      maxNodes: Math.max(nodes.length, 12),
      maxParallelNodes: 2,
      maxAttempts: 3,
      maxAssignments: Math.max(nodes.length, 24),
    },
  };
}

async function loadBundledExtensionIndex(): Promise<{
  bundledTemplates?: Array<{ id: string; definition: Record<string, any> }>;
  builtinOutputRoots?: Map<string, string>;
}> {
  const researchDir = process.env.SCIMESH_RESEARCH_DIR;
  if (!researchDir) return {};
  const indexPath = join(researchDir, "extensions", "index.ts");
  if (!existsSync(indexPath)) return {};
  try {
    return (await import(pathToFileURL(indexPath).href)) as {
      bundledTemplates?: Array<{ id: string; definition: Record<string, any> }>;
      builtinOutputRoots?: Map<string, string>;
    };
  } catch {
    return {};
  }
}

function scopeTemplateOutputs(
  definition: Record<string, any>,
  outputRoot: string | undefined,
  requestId: string,
): Record<string, any> {
  if (!outputRoot) return structuredClone(definition);
  const original = JSON.stringify(definition);
  const escaped = outputRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Keep in sync with apps/desktop/src/lib/workflowOutputPaths.ts.
  const runDir = "/run-(?:(?:tpl-[0-9a-f]{32})|(?:agent-[0-9a-f]{64})|(?:[0-9a-f]{32})|(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))";
  const scoped = original.replace(new RegExp(`${escaped}(?:${runDir})?(?![\\w-])`, "g"), `${outputRoot}/run-${requestId}`);
  if (scoped === original) return structuredClone(definition);
  const resolved = JSON.parse(scoped) as Record<string, any>;
  resolved.inputsSchema = structuredClone(definition.inputsSchema);
  resolved.defaultInputs = structuredClone(definition.defaultInputs);
  return resolved;
}

async function collectAvailableTemplates(
  workspace: string,
  sessionId: string,
  requestIdForRecipes = "preview",
): Promise<ResolvedTemplateEntry[]> {
  const [library, catalog, bundled] = await Promise.all([
    workflowGatewayRequest<{ project?: Array<Record<string, any>>; builtin?: Array<Record<string, any>> }>(
      "library",
      {},
      workspace,
      sessionId,
    ).catch(() => ({ project: [], builtin: [] })),
    workflowGatewayRequest<Record<string, any>>("researchCatalog", {}, workspace, sessionId).catch(() => null),
    loadBundledExtensionIndex(),
  ]);

  const packages: Array<Record<string, any>> = Array.isArray(catalog?.packages) ? catalog.packages : [];
  const enabledPackages = packages.filter((pkg) => pkg.enabled);
  const outputRoots = new Map<string, string>(bundled.builtinOutputRoots ?? []);
  for (const pkg of enabledPackages) {
    if (pkg.outputRoots && typeof pkg.outputRoots === "object") {
      for (const [tid, root] of Object.entries(pkg.outputRoots)) {
        if (typeof root === "string") outputRoots.set(tid, root);
      }
    }
  }

  const entries: ResolvedTemplateEntry[] = [];
  for (const item of library.project ?? []) {
    if (!item?.id || !item?.definition) continue;
    entries.push({
      id: String(item.id),
      scope: "project",
      packageId: null,
      title: String(item.definition.title ?? item.id),
      goal: String(item.definition.goal ?? ""),
      definition: item.definition,
    });
  }
  for (const item of library.builtin ?? []) {
    if (!item?.id || !item?.definition) continue;
    entries.push({
      id: String(item.id),
      scope: "builtin",
      packageId: null,
      title: String(item.definition.title ?? item.id),
      goal: String(item.definition.goal ?? ""),
      definition: item.definition,
      outputRoot: outputRoots.get(String(item.id)),
    });
  }

  const seenExtensionIds = new Set<string>();
  for (const item of (catalog?.templateDefinitions ?? []) as Array<Record<string, any>>) {
    const owner = enabledPackages.find((pkg) => pkg.id === item.package);
    if (!owner || !item.id || !item.definition) continue;
    seenExtensionIds.add(String(item.id));
    entries.push({
      id: String(item.id),
      scope: "extension",
      packageId: String(owner.id),
      title: String(item.definition.title ?? item.id),
      goal: String(item.definition.goal ?? ""),
      definition: item.definition,
      outputRoot: outputRoots.get(String(item.id)),
    });
  }
  for (const tpl of bundled.bundledTemplates ?? []) {
    if (seenExtensionIds.has(tpl.id)) continue;
    const owner = enabledPackages.find((pkg) => Array.isArray(pkg.templates) && pkg.templates.includes(tpl.id));
    if (!owner) continue;
    seenExtensionIds.add(tpl.id);
    entries.push({
      id: tpl.id,
      scope: "extension",
      packageId: String(owner.id),
      title: String(tpl.definition.title ?? tpl.id),
      goal: String(tpl.definition.goal ?? ""),
      definition: tpl.definition,
      outputRoot: outputRoots.get(tpl.id),
    });
  }
  for (const flow of (catalog?.workflows ?? []) as Array<Record<string, any>>) {
    if (!flow?.id) continue;
    try {
      const def = buildRecipeDefinition(catalog!, flow, requestIdForRecipes);
      entries.push({
        id: `flow-${flow.id}`,
        scope: "recipe",
        packageId: typeof flow.package === "string" ? flow.package : "core",
        title: def.title,
        goal: def.goal,
        definition: def,
      });
    } catch {
      // Skip incomplete recipes whose tools are disabled.
    }
  }
  return entries;
}

export async function listWorkflowTemplates(workspace: string, sessionId: string): Promise<string> {
  const entries = await collectAvailableTemplates(workspace, sessionId);
  return JSON.stringify(
    {
      templates: entries.map((entry) => ({
        id: entry.id,
        scope: entry.scope,
        package: entry.packageId,
        title: entry.title,
        goal: entry.goal,
        nodeCount: Array.isArray(entry.definition.nodes) ? entry.definition.nodes.length : 0,
        inputsSchema: entry.definition.inputsSchema ?? [],
        defaultInputs: entry.definition.defaultInputs ?? {},
      })),
    },
    null,
    2,
  );
}

async function waitForRunSettlement(
  context: { sessionID: string; signal?: AbortSignal },
  workspace: string,
  initialSnapshot: Record<string, any>,
  options: { wait?: boolean; waitForApproval?: boolean; timeoutSeconds?: number },
): Promise<string> {
  let snapshot = initialSnapshot;
  if (options.wait === false) {
    return JSON.stringify(summarizeSnapshot(snapshot), null, 2);
  }
  const deadline = Date.now() + clampInt(options.timeoutSeconds, 600, 10, 3600) * 1000;
  while (!TERMINAL_RUN_STATUSES.has(snapshot.status)) {
    const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
    const awaiting = nodes.filter((n: Record<string, any>) => n.status === "awaiting_approval");
    const activeNonWaiting = nodes.some((n: Record<string, any>) =>
      ["preparing", "dispatching", "running", "cancelling"].includes(String(n.status)),
    );
    if (!options.waitForApproval && awaiting.length > 0 && !activeNonWaiting) {
      return JSON.stringify(
        {
          awaitingApproval: true,
          message:
            "Review the pending workflow request in the right sidebar or conversation dialog, then call workflow_inspect to check completion.",
          pendingApprovals: awaiting.map((n: Record<string, any>) => ({
            nodeId: n.node?.id,
            kind: n.node?.kind,
            pendingApproval: n.attempts?.[n.attempts.length - 1]?.pendingApproval ?? null,
          })),
          ...summarizeSnapshot(snapshot),
        },
        null,
        2,
      );
    }
    if (Date.now() >= deadline) {
      return JSON.stringify(
        {
          timedOut: true,
          message: "Workflow is still running or stalled; use workflow_inspect to check progress and workflow_control to recover if stuck.",
          ...summarizeSnapshot(snapshot),
        },
        null,
        2,
      );
    }
    try {
      await sleep(1500, context.signal);
    } catch {
      return JSON.stringify(
        {
          interrupted: true,
          message: "Stopped waiting for workflow run; inspect or cancel it in the right sidebar's Workflow panel.",
          ...summarizeSnapshot(snapshot),
        },
        null,
        2,
      );
    }
    snapshot = await workflowGatewayRequest<Record<string, any>>(
      "inspect",
      { runId: snapshot.runId },
      workspace,
      context.sessionID,
    );
  }
  return JSON.stringify(summarizeSnapshot(snapshot), null, 2);
}

async function awaitPreparedAndRun(
  context: { sessionID: string; messageID?: string; signal?: AbortSignal },
  workspace: string,
  definition: Record<string, any>,
  requestId: string,
  options: { inputs?: Record<string, unknown>; wait?: boolean; waitForApproval?: boolean; timeoutSeconds?: number },
): Promise<string> {
  const draft = await workflowGatewayRequest<{ id: string; discardedAt?: number }>(
    "prepareRun",
    {
      definition,
      requestId,
      prepared: {
        ownerSessionId: context.sessionID,
        ...(context.messageID ? { originMessageId: context.messageID } : {}),
        ...(options.inputs ? { inputs: options.inputs } : {}),
      },
    },
    workspace,
    context.sessionID,
  );
  const deadline = Date.now() + clampInt(options.timeoutSeconds, 600, 10, 3600) * 1000;
  const notStarted = (cancelled: boolean) => JSON.stringify({
    draftId: draft.id, title: definition.title,
    ...(cancelled ? { cancelled: true } : { awaitingStart: true }),
    message: cancelled
      ? "The user rejected the workflow draft."
      : "Prepared workflow draft is ready for parameter review and confirmation in the conversation / right sidebar.",
  }, null, 2);
  if (draft.discardedAt !== undefined) return notStarted(true);

  let runId: string | null = null;
  while (!runId) {
    const receipt = await workflowGatewayRequest<{ draft: { discardedAt?: number }; runId: string | null }>(
      "inspectPrepared", { draftId: draft.id }, workspace, context.sessionID,
    );
    if (receipt.draft.discardedAt !== undefined) return notStarted(true);
    runId = receipt.runId;
    if (runId) break;
    if (options.wait === false || Date.now() >= deadline) return notStarted(false);
    try { await sleep(1500, context.signal); }
    catch { return notStarted(false); }
  }

  const snapshot = await workflowGatewayRequest<Record<string, any>>("inspect", { runId }, workspace, context.sessionID);
  return waitForRunSettlement(context, workspace, snapshot, options);
}

export async function prepareWorkflowTemplate(
  context: { sessionID: string; agent: string; messageID: string; id: string; signal?: AbortSignal },
  workspace: string,
  input: {
    templateId: string;
    scope?: "project" | "builtin" | "extension" | "recipe";
    inputs?: Record<string, unknown>;
    title?: string;
    wait?: boolean;
    waitForApproval?: boolean;
    timeoutSeconds?: number;
  },
): Promise<string> {
  const identity = JSON.stringify([context.sessionID, context.messageID, context.id, input.templateId]);
  const requestId = `tpl-${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`;
  const entries = await collectAvailableTemplates(workspace, context.sessionID, requestId);
  const candidates = entries.filter((entry) => entry.id === input.templateId && (!input.scope || entry.scope === input.scope));
  // Prefer project override -> builtin override -> extension -> recipe
  const priority: Record<ResolvedTemplateEntry["scope"], number> = { project: 0, builtin: 1, extension: 2, recipe: 3 };
  candidates.sort((a, b) => priority[a.scope] - priority[b.scope]);
  const selected = candidates[0];
  if (!selected) {
    throw new Error(`Workflow template '${input.templateId}' was not found or its extension is disabled. Call workflow_list_templates first.`);
  }
  const scoped = scopeTemplateOutputs(selected.definition, selected.outputRoot, requestId);
  if (typeof input.title === "string" && input.title.trim()) {
    scoped.title = input.title.trim();
  }
  const mergedInputs = {
    ...(scoped.defaultInputs && typeof scoped.defaultInputs === "object" ? scoped.defaultInputs : {}),
    ...(input.inputs && typeof input.inputs === "object" ? input.inputs : {}),
  };
  return awaitPreparedAndRun(context, workspace, scoped, requestId, {
    inputs: Object.keys(mergedInputs).length > 0 ? mergedInputs : undefined,
    wait: input.wait,
    waitForApproval: input.waitForApproval,
    timeoutSeconds: input.timeoutSeconds,
  });
}

export async function runComposedWorkflow(
  context: { sessionID: string; agent: string; messageID: string; id: string; signal?: AbortSignal },
  workspace: string,
  input: ComposeWorkflowInput,
): Promise<string> {
  const definition = normalizeWorkflowDefinition(input);
  const identity = JSON.stringify([context.sessionID, context.messageID, context.id]);
  const requestId = `agent-${createHash("sha256").update(identity).digest("hex")}`;
  return awaitPreparedAndRun(context, workspace, definition, requestId, {
    inputs: input.inputs,
    wait: input.wait,
    waitForApproval: input.waitForApproval,
    timeoutSeconds: input.timeoutSeconds,
  });
}

export async function inspectWorkflowRun(
  workspace: string,
  sessionId: string,
  runId: string,
): Promise<string> {
  const snapshot = await workflowGatewayRequest<Record<string, any>>("inspect", { runId }, workspace, sessionId);
  const afterSequence = Math.max(0, (snapshot.sequence ?? 0) - 15);
  const events = await workflowGatewayRequest<Array<Record<string, any>>>(
    "events", { runId, afterSequence }, workspace, sessionId,
  );
  return JSON.stringify(
    {
      ...summarizeSnapshot(snapshot),
      recentEvents: events.slice(-15),
    },
    null,
    2,
  );
}

export async function patchComposedWorkflow(
  workspace: string,
  sessionId: string,
  input: {
    definition: ComposeWorkflowInput;
    upsertNodes?: ComposeWorkflowNodeInput[];
    removeNodeIds?: string[];
    validate?: boolean;
  },
): Promise<string> {
  const removeSet = new Set((input.removeNodeIds ?? []).map(String));
  let nodes = (input.definition.nodes ?? [])
    .filter((n) => !removeSet.has(String(n.id)))
    .map((n) => ({
      ...n,
      ...(Array.isArray(n.dependsOn) ? { dependsOn: n.dependsOn.filter((d) => !removeSet.has(String(d))) } : {}),
      ...(n.when && removeSet.has(String(n.when.sourceNode)) ? { when: null } : {}),
    }));

  for (const patchNode of input.upsertNodes ?? []) {
    const idx = nodes.findIndex((n) => String(n.id) === String(patchNode.id));
    if (idx >= 0) {
      nodes[idx] = patchNode;
    } else {
      nodes = [...nodes, patchNode];
    }
  }

  const patched = normalizeWorkflowDefinition({ ...input.definition, nodes });
  if (input.validate === false) {
    return JSON.stringify({ definition: patched }, null, 2);
  }
  const validation = await workflowGatewayRequest<Record<string, unknown>>(
    "validate",
    { definition: patched },
    workspace,
    sessionId,
  );
  return JSON.stringify({ definition: patched, validation }, null, 2);
}

export async function controlWorkflowRun(
  ctx: { permission: { assert: (req: any) => Promise<void> } },
  context: { sessionID: string; agent: string; messageID: string; id: string; signal?: AbortSignal },
  workspace: string,
  input: {
    runId: string;
    action: typeof workflowControlTool.input.properties.action.enum[number];
    nodeId?: string;
    inputs?: Record<string, unknown>;
    definition?: ComposeWorkflowInput;
    reuseSuccessful?: boolean;
    wait?: boolean;
    timeoutSeconds?: number;
  },
): Promise<string> {
  if (input.action === "retry" && !input.nodeId?.trim()) {
    throw new Error("nodeId is required when action is retry");
  }
  await ctx.permission.assert({
    sessionID: context.sessionID,
    agent: context.agent,
    source: { type: "tool", messageID: context.messageID, id: context.id },
    action: "workflow_control",
    resources: [input.nodeId ? `${input.runId}:${input.action}:${input.nodeId}` : `${input.runId}:${input.action}`],
    save: [],
  });
  let snapshot: Record<string, any>;
  if (input.action === "repair_fork") {
    const identity = JSON.stringify([context.sessionID, context.messageID, context.id, input.runId]);
    const requestId = `fork-${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`;
    const normalizedDefinition = input.definition ? normalizeWorkflowDefinition(input.definition) : undefined;
    snapshot = await workflowGatewayRequest<Record<string, any>>(
      "repairFork",
      {
        runId: input.runId,
        requestId,
        ...(normalizedDefinition ? { definition: normalizedDefinition } : {}),
        ...(input.inputs ? { inputs: input.inputs } : {}),
        reuseSuccessful: input.reuseSuccessful ?? true,
        forceInterrupt: true,
      },
      workspace,
      context.sessionID,
    );
  } else if (input.action === "continue_from_failure" || input.action === "recover_and_continue") {
    const current = await workflowGatewayRequest<Record<string, any>>(
      "inspect",
      { runId: input.runId },
      workspace,
      context.sessionID,
    );
    const command =
      input.action === "continue_from_failure"
        ? { kind: "continueFromFailure", expectedSequence: current.sequence }
        : { kind: "recoverAndContinue", expectedSequence: current.sequence, forceInterrupt: true };
    snapshot = await workflowGatewayRequest<Record<string, any>>(
      "control",
      { runId: input.runId, command },
      workspace,
      context.sessionID,
    );
  } else {
    const command =
      input.action === "retry"
        ? { kind: "retry", nodeId: input.nodeId }
        : { kind: input.action };
    snapshot = await workflowGatewayRequest<Record<string, any>>(
      "control",
      { runId: input.runId, command },
      workspace,
      context.sessionID,
    );
  }
  if (input.wait) {
    return waitForRunSettlement(context, workspace, snapshot, {
      wait: true,
      timeoutSeconds: input.timeoutSeconds,
    });
  }
  return JSON.stringify(summarizeSnapshot(snapshot), null, 2);
}
