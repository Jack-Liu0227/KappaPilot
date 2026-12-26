import { researchCatalogFixture } from "@/test/researchCatalogFixture";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Link, MemoryRouter, Route, Routes, useSearchParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderInfo, ResearchCatalog, SavedWorkflow, WorkflowDraft, WorkflowExpert } from "@ai4s/sdk";
import coreTools from "../../../../../runtime/tools/catalog.json";
import { WorkflowClient, parseWorkflowDefinition, type WorkflowDefinition, type WorkflowSnapshot } from "../../../../../packages/sdk/src/workflow";
import i18n from "@/i18n";
import { WORKFLOW_TEMPLATES } from "@/lib/workflowTemplates";
import { WorkflowsPage } from "./WorkflowsPage";
import { ConversationWorkflowDialogs, type WorkflowReviewRequest } from "@/components/tasks/ConversationWorkflowDialogs";
import { WorkflowRunDetails } from "@/components/tasks/WorkflowRunDetails";
import { useTaskStore, type TaskSummary } from "@/lib/tasks";

const holder = vi.hoisted<{ client: WorkflowClient | null }>(() => ({ client: null }));
const native = vi.hoisted(() => ({
  listPermissions: vi.fn(),
  replyPermission: vi.fn(),
  listMcpServers: vi.fn(async () => [{ name: "materials-project", status: "connected" }]),
}));
const runtimeState = vi.hoisted(() => ({ workspace: "/workspace" as string | null, projects: [], providers: Array<ProviderInfo>(),
  currentId: "ses_research", sessions: [{ id: "ses_research", directory: "/workspace" }] }));
const loadedExperts = vi.hoisted(() => ({ values: [{ id: "research", description: "Research expert", model: null, mode: "subagent" }] as WorkflowExpert[] }));
vi.mock("@/lib/workflow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workflow")>()),
  getWorkflowClient: () => holder.client,
}));
vi.mock("@/lib/runtime", () => ({ useRuntimeStore: Object.assign(<T,>(selector: (state: typeof runtimeState) => T): T => selector(runtimeState), { getState: () => runtimeState }), getClient: () => native }));
vi.mock("@/lib/webMode", () => ({ isGatewayWeb: false, signedInAccount: () => null }));

const emptyDefinition: WorkflowDefinition = { schemaVersion: 1, title: "Evidence review", goal: "Compare results", nodes: [], limits: { maxParallelNodes: 2, maxNodes: 12, maxAttempts: 2, maxAssignments: 24 } };
const researchDefinition: WorkflowDefinition = { ...emptyDefinition, nodes: [{ kind: "agent", id: "research-1", expertId: "research", goal: "Inspect data", model: { kind: "inherit-expert" }, dependsOn: [], inputs: [], viewpoint: null, outputContract: { artifacts: [], requireEvidence: false } }] };
function snapshot(definition: WorkflowDefinition): WorkflowSnapshot {
  return { schemaVersion: 1, engine: "evoflow", sourceRevision: "pinned-test-source", runId: "run-1", revisionId: "execution-1", parentRunId: null, title: definition.title, goal: definition.goal, status: "paused", control: "paused", limits: definition.limits, assignmentsStarted: 0, sequence: 1, createdAt: 1, updatedAt: 1, nodes: definition.nodes.map((node) => ({ node, status: "queued", binding: null, attempts: [], error: null, reusedFrom: null })) };
}
function inputObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid test input");
  return Object.fromEntries(Object.entries(value));
}
function ConversationFixture() {
  const [params] = useSearchParams();
  const runId = params.get("run");
  const draftId = params.get("draft");
  const [requested, setRequested] = useState<WorkflowReviewRequest | null>(() => draftId ? { draftId } : null);
  return <>
    <ConversationWorkflowDialogs sessionId="ses_research" workspace="/workspace" active request={requested} onClearRequest={() => setRequested(null)} />
    {runId && <WorkflowRunDetails key={runId} runId={runId} workspace="/workspace" sessionId="ses_research" onReview={setRequested} />}
    <Link to="/workflows">Back to library</Link>
  </>;
}

function setup(options: { extension?: boolean; catalog?: ResearchCatalog; template?: string; starterState?: { workspace: string; inputs: Record<string, unknown> }; savedId?: string; runs?: WorkflowSnapshot[]; project?: SavedWorkflow[]; builtin?: SavedWorkflow[]; ready?: boolean; installing?: boolean; failFirstPrepare?: boolean; defaultEngine?: "langgraph" | "evoflow"; generate?: (goal: string) => Promise<WorkflowDefinition> } = {}) {
  let project = options.project ?? [];
  let builtin = options.builtin ?? [];
  let runs: WorkflowSnapshot[] = (options.runs ?? []).map((run) => Object.assign(run, { ownerSessionId: "ses_research" }));
  let defaultEngine: "langgraph" | "evoflow" = options.defaultEngine ?? "evoflow";
  const readyState: Record<"langgraph" | "evoflow", boolean> = {
    langgraph: options.ready ?? true,
    evoflow: options.ready ?? true,
  };
  let preparations = 0;
  const admitted = new Map<string, WorkflowSnapshot>();
  const definitions = new Map<string, WorkflowDefinition>();
  const drafts = new Map<string, WorkflowDraft>();
  const driverStatus = (engine: "langgraph" | "evoflow") => {
    const ready = readyState[engine];
    return {
      schemaVersion: 1,
      engine,
      sourceRevision: engine === "langgraph" ? "1.1.10" : "pinned-test-source",
      ready,
      error: ready || options.installing ? null : "Complete SDK not installed",
      installationState: ready ? "ready" : options.installing ? "installing" : "not_installed",
      installationPhase: ready ? "ready" : options.installing ? "downloadingSource" : "unavailable",
      wholeSdkImport: ready,
      ...(options.installing && engine === "evoflow" ? { downloadedBytes: 20_384_366, totalBytes: 203_843_669 } : {}),
    };
  };
  const status = () => ({
    ...driverStatus(defaultEngine),
    defaultEngine,
    engines: {
      langgraph: driverStatus("langgraph"),
      evoflow: driverStatus("evoflow"),
    },
  });
  const request = vi.fn(async (operation: string, input: unknown): Promise<unknown> => {
    const data = inputObject(input);
    switch (operation) {
      case "list": return { schemaVersion: 1, drafts: [], runs };
      case "library": return { project, builtin };
      case "researchCatalog": return options.catalog ?? researchCatalogFixture(options.extension);
      case "experts": return { experts: loadedExperts.values };
      case "engineStatus": return status();
      case "installEngine": {
        const target = data.engine === "langgraph" || data.engine === "evoflow" ? data.engine : defaultEngine;
        readyState[target] = true;
        return status();
      }
      case "setDefaultEngine": {
        if (data.engine !== "langgraph" && data.engine !== "evoflow") throw new Error("Unsupported engine");
        defaultEngine = data.engine;
        return status();
      }
      case "generate": {
        if (typeof data.goal !== "string" || !options.generate) throw new Error("Generation unavailable");
        return options.generate(data.goal);
      }
      case "save": {
        const definition = parseWorkflowDefinition(data.definition);
        const scope = data.scope === "builtin" ? "builtin" : "project";
        const list = scope === "builtin" ? builtin : project;
        const id = typeof data.id === "string" ? data.id : `saved-${list.length + 1}`;
        const previous = list.find((item) => item.id === id);
        if (previous && data.expectedVersion !== previous.version) throw new Error("Saved workflow changed");
        const saved: SavedWorkflow = { id, scope, version: (previous?.version ?? 0) + 1, definition, updatedAt: 1 };
        if (scope === "builtin") builtin = [...builtin.filter((item) => item.id !== id), saved];
        else project = [...project.filter((item) => item.id !== id), saved];
        return saved;
      }
      case "promote": {
        const saved = project.find((item) => item.id === data.id);
        if (!saved || saved.version !== data.expectedVersion) throw new Error("Invalid promotion binding");
        const promoted: SavedWorkflow = { ...saved, id: `builtin-${saved.id}`, scope: "builtin" };
        builtin = [...builtin, promoted]; return promoted;
      }
      case "prepareRun": {
        if (typeof data.requestId !== "string") throw new Error("Expected a request identity");
        preparations++;
        const definition = parseWorkflowDefinition(data.definition);
        const prepared = inputObject(data.prepared);
        const preparedRun = { ownerSessionId: String(prepared.ownerSessionId),
          ...(prepared.inputs === undefined ? {} : { inputs: inputObject(prepared.inputs) }) };
        const draft = drafts.get(data.requestId) ?? { id: data.requestId, revision: 1, definition, updatedAt: 1, preparedRun };
        drafts.set(draft.id, draft);
        if (options.failFirstPrepare && preparations === 1) throw new Error("Response interrupted");
        return draft;
      }
      case "inspectPrepared": return { draft: drafts.get(String(data.draftId)), runId: admitted.get(String(data.draftId))?.runId ?? null };
      case "discardPrepared": {
        const draft = drafts.get(String(data.draftId));
        if (!draft) throw new Error("Missing workflow draft");
        draft.discardedAt = 2;
        return null;
      }
      case "startPrepared": {
        const draftId = String(data.draftId);
        const draft = drafts.get(draftId);
        if (!draft?.preparedRun) throw new Error("Missing workflow draft");
        const result = admitted.get(draftId) ?? { ...snapshot(draft.definition), ownerSessionId: draft.preparedRun.ownerSessionId,
          engine: defaultEngine, runId: `run-${runs.length + 1}`, status: "running", control: "running" } satisfies WorkflowSnapshot;
        if (!admitted.has(draftId)) { runs = [...runs, result]; admitted.set(draftId, result); definitions.set(result.runId, draft.definition); }
        return result;
      }
      case "inspect": return runs.find((item) => item.runId === data.runId);
      case "export": {
        const run = runs.find((item) => item.runId === data.runId);
        if (!run) throw new Error("Missing source run");
        return { schemaVersion: 1, engine: "evoflow", exportedAt: 1, snapshot: run, revision: { id: run.revisionId, draftId: "execution-source", draftRevision: 1, definition: definitions.get(run.runId) ?? { schemaVersion: 1, title: run.title, goal: run.goal, nodes: run.nodes.map((item) => item.node), limits: run.limits }, publishedAt: 1 }, events: [] };
      }
      case "control": {
        const command = inputObject(data.command);
        const run = runs.find((item) => item.runId === data.runId);
        if (!run) throw new Error("Missing run");
        if (command.kind === "continueFromFailure") { run.nodes[0].status = "queued"; run.status = "running"; run.control = "running"; run.sequence += 1; }
        else if (command.kind === "resume") { run.status = "running"; run.control = "running"; }
        else if (command.kind === "acknowledgeInterruption") { run.nodes[0].status = "interrupted"; run.status = "paused"; }
        else throw new Error("Unexpected control command");
        runs = [...runs]; return run;
      }
      case "events": return [];
      case "capabilities":
        return {
          schemaVersion: 1,
          engineStatus: status(),
          experts: loadedExperts.values,
          nodeKinds: [],
          mcpServers: [{ id: "scimesh", name: "scimesh", tools: ["list_files", "read_text_file"] }],
          skills: [{ name: "nature-reader", description: "Read papers" }],
        };
      case "validate":
        return { valid: true, errors: [], warnings: [] };
      case "testNode":
        return { status: "complete", nodeId: String(data.nodeId ?? "step-1"), outputs: { ok: true } };
      default: throw new Error(`Unexpected test operation ${operation}`);
    }
  });
  holder.client = new WorkflowClient({ request });
  useTaskStore.setState({ tasks: runs.map((run): TaskSummary => {
    const status = run.status === "recovery_required" ? "recovery"
      : run.nodes.some((node) => node.status === "awaiting_approval") ? "approval" : "paused";
    return { id: `workflow:${run.runId}`, kind: "workflow", lane: status === "paused" ? "upcoming" : "attention", status,
      title: run.title, runId: run.runId, href: `/live/ses_research?tab=tasks&run=${run.runId}`, sessionId: "ses_research", sessionTitle: null,
      workspace: "/workspace", projectId: "default", projectName: null };
  }) });
  const route = new URLSearchParams();
  if (runs[0]) route.set("run", runs[0].runId);
  if (options.template) route.set("template", options.template);
  if (options.savedId) route.set("saved", options.savedId);
  if (runs[0] || options.savedId) route.set("workspace", "/workspace");
  render(<MemoryRouter initialEntries={[{ pathname: "/workflows", search: `?${route}`, state: options.starterState }]}><Routes>
    <Route path="/workflows" element={<WorkflowsPage />} />
    <Route path="/live/:sessionId" element={<ConversationFixture />} />
  </Routes></MemoryRouter>);
  return { request, definitions };
}
async function editBuiltin(user: ReturnType<typeof userEvent.setup>, title = "Run inverse design & experiments") {
  const table = await screen.findByRole("table", { name: "Built-in workflows" });
  const row = within(table).getByRole("row", { name: new RegExp(title) });
  await user.click(within(row).getByRole("button", { name: "Edit" }));
}
async function addManualNode(user: ReturnType<typeof userEvent.setup>, goal: string) {
  await user.click(screen.getByRole("button", { name: "Add expert" }));
  await user.type(screen.getByLabelText("Assignment goal"), goal);
}

beforeEach(async () => {
  await i18n.changeLanguage("en"); sessionStorage.clear(); native.listPermissions.mockReset(); native.replyPermission.mockReset(); native.listMcpServers.mockReset(); native.listMcpServers.mockResolvedValue([{ name: "materials-project", status: "connected" }]); runtimeState.providers = []; runtimeState.workspace = "/workspace";
  loadedExperts.values = [{ id: "research", description: "Research expert", model: null, mode: "subagent" }];
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});

// Multi-step editor interactions can take more than five seconds on a shared runner.
describe("temporary workflows, explicit library saves, and native run controls", { timeout: 20_000 }, () => {
  it.each(["/workspace", "/another-project"])("applies welcome inputs only for their source workspace %s", async (sourceWorkspace) => {
    const user = userEvent.setup();
    const { request } = setup({ template: "inverse-design", starterState: {
      workspace: sourceWorkspace, inputs: { materialSystem: "Si", useDemoData: true, language: "en", unknownInput: "ignored" },
    } });
    await user.click(await screen.findByRole("button", { name: "Save to project" }));
    await screen.findByText("Workflow saved.");
    const saved = request.mock.calls.find(([operation]) => operation === "save")?.[1];
    expect(inputObject(inputObject(saved).definition).defaultInputs).toEqual(sourceWorkspace === "/workspace"
      ? { materialSystem: "Si", useDemoData: true, language: "en" } : undefined);
  });

  it("opens a saved project workflow by id and saves back to the reviewed version", async () => {
    const user = userEvent.setup();
    const saved: SavedWorkflow = { id: "existing", scope: "project", version: 4, updatedAt: 1, definition: researchDefinition };
    const { request } = setup({ savedId: saved.id, project: [saved], builtin: [
      { ...saved, scope: "builtin", definition: { ...researchDefinition, title: "Shared version" } },
    ] });
    expect(await screen.findByLabelText("Workflow name")).toHaveValue(saved.definition.title);
    expect(request.mock.calls.some(([op]) => ["save", "prepareRun", "startTemporary"].includes(op))).toBe(false);
    await user.click(screen.getByRole("button", { name: "Save to project" }));
    await screen.findByText("Workflow saved.");
    expect(request.mock.calls.find(([op]) => op === "save")?.[1]).toMatchObject({ id: saved.id, scope: "project", expectedVersion: 4 });
  });

  it("reports a missing saved project workflow without substituting a template", async () => {
    setup({ savedId: "inverse-design" });
    expect(await screen.findByText("This saved workflow could not be found in this project.")).toBeVisible();
    expect(screen.queryByLabelText("Workflow name")).not.toBeInTheDocument();
  });
  it("loads the current research starter from the Skills page without launching it", async () => {
    const { request } = setup({ template: "inverse-design" });
    expect(await screen.findByLabelText("Workflow name")).toHaveValue("Run inverse design & experiments (300 K)");
    expect(screen.getByRole("region", { name: "DAG builder" })).toBeInTheDocument();
    expect(request.mock.calls.some(([op]) => ["save", "startTemporary", "createDraft"].includes(op))).toBe(false);
  });

  it("renders two actual workflow tables and opens a separate builder without automatically saving", async () => {
    const user = userEvent.setup(); const { request } = setup();
    expect(await screen.findByRole("table", { name: "Built-in workflows" })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Custom workflows" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Workflow name")).not.toBeInTheDocument();
    await editBuiltin(user);
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Run inverse design & experiments (300 K)");
    expect(screen.getByRole("region", { name: "DAG builder" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(request.mock.calls.some(([operation]) => ["save", "promote", "startTemporary", "createDraft", "publish"].includes(operation))).toBe(false);
  });

  it("blocks disabled extension deep links without starting or saving a run", async () => {
    const { request } = setup({ template: "inverse-design", extension: false });
    expect(await screen.findByText("This extension is disabled for this project.")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Run inverse design & experiments (300 K)")).not.toBeInTheDocument();
    expect(native.listMcpServers).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([op]) => ["save", "startTemporary", "createDraft"].includes(op))).toBe(false);
  });

  it("previews the five core workflows without a project or extension", async () => {
    runtimeState.workspace = null; const { request } = setup();
    expect(await screen.findByRole("button", { name: "Preview Literature review and evidence report" })).toBeEnabled();
    expect(screen.getAllByRole("button", { name: /^Preview / })).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /conductivity/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load into editor" })).toBeDisabled();
    expect(request).not.toHaveBeenCalled();
  });

  it("generates an editable temporary DAG only after clicking and never writes the library or runs it", async () => {
    const user = userEvent.setup();
    let resolveGeneration: (definition: WorkflowDefinition) => void = () => { throw new Error("Generation has not started"); };
    const generated = { ...researchDefinition, title: "Generated evidence review" };
    const { request } = setup({ ready: false, generate: () => new Promise((resolve) => { resolveGeneration = resolve; }) });
    await editBuiltin(user);
    expect(screen.getByRole("button", { name: "Generate temporary workflow" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Describe the workflow to generate"), { target: { value: "  Compare two evidence perspectives  " } });
    expect(request.mock.calls.some(([operation]) => operation === "generate")).toBe(false);
    expect(screen.getByText(/current OpenCode default model/)).toHaveTextContent("may use your provider quota");
    await user.click(screen.getByRole("button", { name: "Generate temporary workflow" }));
    expect(screen.getByRole("button", { name: "Generating workflow…" })).toBeDisabled();
    expect(screen.getByLabelText("Workflow name")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add expert" })).toBeDisabled();
    resolveGeneration(generated);
    await screen.findByText("Generated workflow is temporary. Review and edit the canvas, then save or run explicitly.");
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Generated evidence review");
    expect(screen.getByLabelText("Native expert")).toHaveValue("research");
    expect(screen.queryByRole("button", { name: "Save built-in workflow" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save to project" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Send to conversation" })).not.toBeInTheDocument();
    expect(request.mock.calls.find(([operation]) => operation === "generate")?.[1]).toEqual({ goal: "Compare two evidence perspectives" });
    expect(request.mock.calls.some(([operation]) => ["save", "promote", "startTemporary", "publish"].includes(operation))).toBe(false);
    await user.click(screen.getByRole("button", { name: "Back to library" }));
    expect(within(screen.getByRole("table", { name: "Custom workflows" })).getByText("No custom workflows saved in this project.")).toBeInTheDocument();
  });

  it("keeps the current edited graph and saved scope intact when natural-language generation fails", async () => {
    const user = userEvent.setup({ delay: null });
    // Use a saved two-step graph so the test exercises both the saved scope and a noninitial selection.
    const definition: WorkflowDefinition = {
      ...researchDefinition,
      title: "Saved evidence review",
      nodes: [
        ...researchDefinition.nodes,
        { ...researchDefinition.nodes[0]!, id: "plan_synthesis", dependsOn: ["research-1"] },
      ],
    };
    const { request } = setup({
      builtin: [{ id: "saved-review", scope: "builtin", version: 1, updatedAt: 1, definition }],
      generate: async () => { throw new Error("Configured model unavailable"); },
    });
    await editBuiltin(user, definition.title);
    await user.selectOptions(screen.getByLabelText("Select node to edit"), "plan_synthesis");
    // Apply each edit once. The behavior under test is recovery after generation fails.
    fireEvent.change(screen.getByLabelText("Workflow name"), { target: { value: "Keep this edited review" } });
    fireEvent.change(screen.getByLabelText("Assignment goal"), { target: { value: "Keep the original evidence assignment" } });
    fireEvent.change(screen.getByLabelText("Describe the workflow to generate"), { target: { value: "Generate another workflow" } });
    await user.click(screen.getByRole("button", { name: "Generate temporary workflow" }));
    await waitFor(() => expect(screen.getAllByRole("alert").some((alert) => alert.textContent?.includes("Configured model unavailable"))).toBe(true));
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Keep this edited review");
    expect(screen.getByLabelText("Assignment goal")).toHaveValue("Keep the original evidence assignment");
    expect(screen.getByLabelText("Select node to edit")).toHaveValue("plan_synthesis");
    expect(screen.getByRole("button", { name: "Save built-in workflow" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Generate temporary workflow" })).toBeEnabled();
    expect(request.mock.calls.some(([operation]) => ["save", "promote", "startTemporary", "publish"].includes(operation))).toBe(false);
  });

  it("builds a temporary workflow without launching or writing to the library automatically", async () => {
    const user = userEvent.setup(); const { request } = setup();
    await user.click(await screen.findByRole("button", { name: "New workflow" }));
    await user.type(screen.getByLabelText("Workflow name"), "Temporary analysis");
    await user.type(screen.getByLabelText("Research goal"), "Compare evidence");
    await addManualNode(user, "Inspect the actual data");
    expect(screen.queryByRole("button", { name: "Send to conversation" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save to project" })).toBeEnabled();
    expect(request.mock.calls.some(([operation]) => ["save", "createDraft", "publish", "startTemporary", "prepareRun", "startPrepared"].includes(operation))).toBe(false);
  });

  it("saves explicitly and promotes the saved version for global reuse", async () => {
    const user = userEvent.setup(); const { request } = setup();
    await user.click(await screen.findByRole("button", { name: "New workflow" }));
    await user.type(screen.getByLabelText("Workflow name"), "Reusable analysis"); await user.type(screen.getByLabelText("Research goal"), "Compare evidence"); await addManualNode(user, "Inspect data");
    await user.click(screen.getByRole("button", { name: "Save to project" })); await screen.findByText("Workflow saved.");
    await user.click(screen.getByRole("button", { name: "Back to library" }));
    const custom = screen.getByRole("table", { name: "Custom workflows" });
    await user.click(within(custom).getByRole("button", { name: "Promote to built-in" }));
    await screen.findByText("Project workflow promoted to the built-in library.");
    expect(request.mock.calls.find(([operation]) => operation === "promote")?.[1]).toEqual({ id: "saved-1", expectedVersion: 1 });
    expect(within(screen.getByRole("table", { name: "Built-in workflows" })).getByText("Reusable analysis")).toBeInTheDocument();
    expect(within(custom).getByText("Reusable analysis")).toBeInTheDocument();
  });

  it("edits an included built-in and saves its override without duplicating the library row", async () => {
    const user = userEvent.setup(); const { request } = setup({ ready: false });
    await editBuiltin(user); await user.clear(screen.getByLabelText("Workflow name")); await user.type(screen.getByLabelText("Workflow name"), "Updated review");
    await user.click(screen.getByRole("button", { name: "Save built-in workflow" })); await screen.findByText("Built-in workflow updated and available to other projects.");
    expect(request.mock.calls.find(([operation]) => operation === "save")?.[1]).toMatchObject({ id: "inverse-design", scope: "builtin", definition: { title: "Updated review" } });
    await user.click(screen.getByRole("button", { name: "Back to library" }));
    const table = screen.getByRole("table", { name: "Built-in workflows" }); expect(within(table).getAllByRole("row")).toHaveLength(WORKFLOW_TEMPLATES.length + 1); expect(within(table).getByText("Updated review")).toBeInTheDocument();
  });

  it("allows saving with unresolved experts and clears the unresolved warning once exact loaded experts are bound", async () => {
    const user = userEvent.setup(); const { request } = setup(); await editBuiltin(user, "Recommend experiments");
    expect(screen.getByRole("alert")).toHaveTextContent("experiment-planner"); expect(screen.getByRole("button", { name: "Save to project" })).toBeEnabled();
    const synthTemplate = WORKFLOW_TEMPLATES.find((item) => item.id === "synthesis-plan")!;
    for (const node of synthTemplate.definition.nodes.filter((node) => node.kind === "agent")) { await user.selectOptions(screen.getByLabelText("Select node to edit"), node.id); await user.selectOptions(screen.getByLabelText("Native expert"), "research"); }
    await user.click(screen.getByRole("button", { name: "Save to project" }));
    await screen.findByText("Workflow saved.");
    expect(request.mock.calls.some(([operation]) => operation === "startTemporary")).toBe(false);
  });

  it("alerts on disconnected materials-project MCP in templates while keeping template editing open", async () => {
    native.listMcpServers.mockResolvedValue([]);
    loadedExperts.values = [
      { id: "research", description: "Research", model: null, mode: "subagent" },
      { id: "materials-simulation", description: "Sim", model: null, mode: "subagent" },
    ];
    const user = userEvent.setup();
    setup();
    const table = await screen.findByRole("table", { name: "Built-in workflows" });
    expect(screen.getByText(/Connect materials-project in Settings/)).toBeInTheDocument();
    const crystalRow = within(table).getByRole("row", { name: /Generate crystals & stability hull/ });
    expect(within(crystalRow).queryByRole("button", { name: "Send to conversation" })).not.toBeInTheDocument();
    await user.click(within(crystalRow).getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("link", { name: "Open Connectors settings" })).toHaveAttribute("href", "/settings/connectors");
    expect(screen.getByRole("button", { name: "Save to project" })).toBeEnabled();
  });

  it("keeps edit and save available without EvoFlow and installs only after the concrete confirmation", async () => {
    const user = userEvent.setup(); const { request } = setup({ ready: false }); await editBuiltin(user);
    expect(screen.queryByRole("button", { name: "Send to conversation" })).not.toBeInTheDocument(); expect(screen.getByRole("button", { name: "Save to project" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Install EvoFlow SDK" }));
    const confirmation = screen.getByRole("alertdialog", { name: "Install the complete EvoFlow SDK?" }); expect(confirmation).toHaveTextContent("203 MB"); expect(confirmation).toHaveTextContent("PolyForm Noncommercial"); expect(confirmation).toHaveTextContent("pinned-test-source");
    expect(request.mock.calls.some(([operation]) => operation === "installEngine")).toBe(false);
    await user.click(within(confirmation).getByRole("button", { name: "Cancel" })); expect(request.mock.calls.some(([operation]) => operation === "installEngine")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Install EvoFlow SDK" })); await user.click(screen.getByRole("button", { name: "Download and install" }));
    await screen.findByText("Ready"); expect(request.mock.calls.filter(([operation]) => operation === "installEngine")).toHaveLength(1);
  });

  it("displays actual installation download progress and keeps template saving available", async () => {
    const user = userEvent.setup(); const { request } = setup({ ready: false, installing: true });
    await screen.findByText("Installing");
    expect(screen.getByText("Installation phase: Downloading source")).toBeInTheDocument();
    const progress = screen.getByRole("progressbar", { name: "EvoFlow source download" });
    expect(progress).toHaveAttribute("value", "20384366"); expect(progress).toHaveAttribute("max", "203843669");
    expect(screen.getByRole("button", { name: "Install EvoFlow SDK" })).toBeDisabled();
    await editBuiltin(user);
    expect(screen.queryByRole("button", { name: "Send to conversation" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save to project" })).toBeEnabled();
    expect(request.mock.calls.some(([operation]) => operation === "installEngine")).toBe(false);
  });

  it("assembles parallel expert nodes and Join manually and saves canvas positions", async () => {
    const user = userEvent.setup(); const { request } = setup(); await user.click(await screen.findByRole("button", { name: "New workflow" }));
    await user.type(screen.getByLabelText("Workflow name"), "Two perspectives"); await user.type(screen.getByLabelText("Research goal"), "Compare evidence"); await addManualNode(user, "Supporting evidence"); await addManualNode(user, "Contradictory evidence"); await user.click(screen.getByRole("button", { name: "Add join" })); await user.click(screen.getByRole("button", { name: "Save to project" })); await screen.findByText("Workflow saved.");
    const payload = inputObject(request.mock.calls.find(([operation]) => operation === "save")?.[1]); const definition = parseWorkflowDefinition(payload.definition);
    expect(definition.nodes.slice(0, 2).map((node) => node.dependsOn)).toEqual([[], []]); expect(definition.nodes[2]).toMatchObject({ kind: "template", template: "join", dependsOn: definition.nodes.slice(0, 2).map((node) => node.id) }); expect(Object.keys(definition.canvas?.positions ?? {})).toEqual(definition.nodes.map((node) => node.id));
  });

  it("inserts workflow modules twice as editable ordinary nodes with independent artifact paths", async () => {
    const user = userEvent.setup(); const { request } = setup(); await user.click(await screen.findByRole("button", { name: "New workflow" })); await user.selectOptions(screen.getByLabelText("Reusable workflow"), "builtin:synthesis-plan"); await user.click(screen.getByRole("button", { name: "Insert module" })); await user.click(screen.getByRole("button", { name: "Insert module" })); await user.click(screen.getByRole("button", { name: "Save to project" })); await screen.findByText("Workflow saved.");
    const payload = inputObject(request.mock.calls.find(([operation]) => operation === "save")?.[1]); const definition = parseWorkflowDefinition(payload.definition); expect(definition.nodes).toHaveLength(10); expect(new Set(definition.nodes.map((node) => node.id)).size).toBe(10); expect(definition.nodes[5].id).toBe("module-recommend-experiments-check-ev-2.resolve_targets"); expect(definition.nodes[5].dependsOn).toEqual([]);
  });

  it("keeps template library purely for management without conversation launch buttons", async () => {
    setup({ project: [{ id: "saved", scope: "project", version: 1, updatedAt: 1, definition: researchDefinition }] });
    const custom = await screen.findByRole("table", { name: "Custom workflows" });
    expect(within(custom).queryByRole("button", { name: "Send to conversation" })).not.toBeInTheDocument();
    expect(within(custom).getByRole("button", { name: "Edit" })).toBeEnabled();
  });

  it("checks native approval session ownership before replying", async () => {
    const user = userEvent.setup(); const run = snapshot(researchDefinition); run.nodes[0].status = "awaiting_approval"; run.nodes[0].attempts = [{ id: "attempt-1", index: 1, generation: 1, status: "awaiting_approval", sessionId: "session-owned", createdAt: 1, updatedAt: 1, inputReceipts: [], handoff: null, artifacts: [], pendingApproval: { requestId: "request-1", action: "bash", resources: ["python analyze.py"] }, error: null }]; native.listPermissions.mockResolvedValue([{ requestId: "request-1", sessionId: "session-unrelated" }]); setup({ runs: [run] }); const dialog = await screen.findByRole("dialog", { name: "Workflow approval" }); await user.click(within(dialog).getByRole("button", { name: "Approve" })); await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("This request is no longer open")); expect(native.replyPermission).not.toHaveBeenCalled(); expect(native.listPermissions).toHaveBeenCalledWith("session-owned");
  });

  it("loads historical runs into a temporary builder and preserves disabled model identities", async () => {
    const user = userEvent.setup(); runtimeState.providers = [{ id: "lab", name: "Lab", models: [{ id: "disabled", name: "Disabled model", userEnabled: false }, { id: "allowed", name: "Allowed model", userEnabled: true }] }]; const source = snapshot({ ...researchDefinition, nodes: [{ ...researchDefinition.nodes[0], kind: "agent", id: "research-1", expertId: "research", goal: "Inspect data", model: { kind: "pinned", modelId: "lab/disabled", variant: null }, inputs: [], viewpoint: "Challenge assumptions", outputContract: { artifacts: [], requireEvidence: false } }] }); const { request } = setup({ runs: [source] }); await user.click(await screen.findByRole("link", { name: "Edit workflow" })); const select = await screen.findByLabelText("Model"); expect(select).toHaveValue("lab/disabled"); expect(within(select).getByRole("option", { name: "lab/disabled (unavailable or disabled)" })).toBeDisabled();
    expect(request.mock.calls.some(([operation]) => ["prepareRun", "startPrepared", "control"].includes(operation))).toBe(false);
    await user.selectOptions(select, "lab/allowed"); await user.click(screen.getByRole("button", { name: "Save to project" })); await screen.findByText("Workflow saved."); expect(inputObject(request.mock.calls.find(([operation]) => operation === "save")?.[1]).definition).toMatchObject({ nodes: [{ model: { kind: "pinned", modelId: "lab/allowed" }, viewpoint: "Challenge assumptions" }] }); expect(request.mock.calls.some(([operation]) => ["prepareRun", "startPrepared", "publish", "fork"].includes(operation))).toBe(false);
  });

  it("confirms a new run in the conversation with the previous inputs and a new output directory", async () => {
    const user = userEvent.setup();
    const previousOutput = "results/thermal-conductivity/run-35304d91-2de5-48dd-ab40-0e3e1f588ff3/report.md";
    const recordedDefinition: WorkflowDefinition = {
      ...researchDefinition,
      schemaVersion: 2,
      inputsSchema: [
        { key: "material", label: "Material", fieldType: "string", required: true },
        { key: "notes", label: "Notes", fieldType: "string", required: false },
      ],
      nodes: [
        { kind: "code", id: "prepare", dependsOn: [], language: "python", script: `write('${previousOutput}')`,
          outputContract: { artifacts: [previousOutput], requireEvidence: false } },
        { kind: "agent", id: "review", dependsOn: ["prepare"], expertId: "research", model: { kind: "inherit-expert" },
          goal: `Review ${previousOutput}`, inputs: [{ path: previousOutput, description: "Prepared report" }], viewpoint: null,
          outputContract: { artifacts: [], requireEvidence: false } },
      ],
    };
    const source = snapshot(recordedDefinition);
    source.status = "complete";
    source.nodes.forEach((node) => { node.status = "complete"; });
    source.inputs = { material: "Ag2Se", notes: "Previous sample", sampleCount: 3 };
    const { request, definitions } = setup({ runs: [source] });
    definitions.set(source.runId, recordedDefinition);

    await user.click(await screen.findByRole("button", { name: "Run from start" }));
    const dialog = await screen.findByRole("dialog", { name: "Start workflow?" });
    const material = within(dialog).getByLabelText("Material *");
    const notes = within(dialog).getByLabelText("Notes");
    expect(material).toHaveValue("Ag2Se");
    expect(notes).toHaveValue("Previous sample");
    expect(screen.queryByLabelText("Workflow name")).not.toBeInTheDocument();
    expect(request.mock.calls.some(([operation]) => operation === "startPrepared")).toBe(false);
    const preparation = inputObject(request.mock.calls.find(([operation]) => operation === "prepareRun")?.[1]);
    const nextOutput = `results/thermal-conductivity/run-${preparation.requestId}/report.md`;
    expect(preparation).toMatchObject({
      prepared: { ownerSessionId: "ses_research", inputs: { material: "Ag2Se", notes: "Previous sample", sampleCount: 3 } },
      definition: { nodes: [
        { script: `write('${nextOutput}')`, outputContract: { artifacts: [nextOutput] } },
        { goal: `Review ${nextOutput}`, inputs: [{ path: nextOutput }] },
      ] },
    });
    await user.clear(material);
    await user.type(material, "Ag2Te");
    await user.clear(notes);
    await user.click(within(dialog).getByRole("button", { name: "Start workflow" }));
    expect(await screen.findByText("0 / 2 steps complete")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("startPrepared", { draftId: preparation.requestId, inputs: { material: "Ag2Te", sampleCount: 3 } }, undefined);
    expect(request).toHaveBeenCalledWith("inspect", { runId: "run-2", includeCanvas: true }, undefined);
    expect(request.mock.calls.some(([operation]) => ["control", "fork"].includes(operation))).toBe(false);
    expect(recordedDefinition.nodes[0]).toMatchObject({ outputContract: { artifacts: [previousOutput] } });
  });

  it("retries preparation with the same request and starts a new request after rejection", async () => {
    const user = userEvent.setup();
    const { request } = setup({ runs: [snapshot(researchDefinition)], failFirstPrepare: true });
    const start = await screen.findByRole("button", { name: "Run from start" });
    await user.click(start);
    expect(await screen.findByRole("alert")).toHaveTextContent("Response interrupted");
    await user.click(start);
    const launch = await screen.findByRole("dialog", { name: "Start workflow?" });
    await user.click(within(launch).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(launch).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Run from start" }));
    await screen.findByRole("dialog", { name: "Start workflow?" });

    const preparations = request.mock.calls.filter(([operation]) => operation === "prepareRun");
    expect(preparations).toHaveLength(3);
    expect(preparations[0][1]).toEqual(preparations[1][1]);
    expect(inputObject(preparations[1][1]).requestId).not.toBe(inputObject(preparations[2][1]).requestId);
    expect(request.mock.calls.some(([operation]) => operation === "startPrepared")).toBe(false);
  });

  it("queues a failed step and resumes a paused run with one control request", async () => {
    const user = userEvent.setup();
    const source = snapshot(researchDefinition);
    source.nodes[0].status = "failed";
    const { request } = setup({ runs: [source] });
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    await screen.findByText("Running");
    expect(request.mock.calls.filter(([operation]) => operation === "control").map(([, input]) => input))
      .toEqual([{ runId: "run-1", command: { kind: "continueFromFailure", expectedSequence: 1 } }]);
  });

  it("blocks resume and edits while an attempt is uncertain and requires interruption confirmation", async () => {
    const source = snapshot(researchDefinition); source.status = "recovery_required"; source.nodes[0].status = "recovery_required"; const { request } = setup({ runs: [source] }); const dialog = await screen.findByRole("dialog", { name: "Check recovery" }); expect(within(dialog).getByRole("button", { name: "Acknowledge interruption" })).toBeEnabled(); expect(screen.queryByRole("link", { name: "Edit workflow", hidden: true })).toBeNull(); expect(screen.queryByRole("button", { name: "Run from start", hidden: true })).toBeNull(); expect(screen.queryByRole("button", { name: "Retry", hidden: true })).toBeNull(); expect(request.mock.calls.some(([operation]) => operation === "control")).toBe(false);
  });

  it("switches the system default workflow engine and installs LangGraph after MIT confirmation", async () => {
    const user = userEvent.setup();
    const { request } = setup({ ready: false, defaultEngine: "evoflow" });
    const switcher = await screen.findByRole("group", { name: "Default workflow engine" });
    await user.click(within(switcher).getByRole("button", { name: "LangGraph" }));
    await screen.findByText("Default workflow engine switched to LangGraph.");
    expect(request).toHaveBeenCalledWith("setDefaultEngine", { engine: "langgraph" }, undefined);
    await user.click(screen.getByRole("button", { name: "Install LangGraph" }));
    const dialog = screen.getByRole("alertdialog", { name: "Install the LangGraph workflow runtime?" });
    expect(dialog).toHaveTextContent("MIT-licensed");
    await user.click(within(dialog).getByRole("button", { name: "Install LangGraph" }));
    await screen.findByText("Ready");
    expect(request).toHaveBeenCalledWith("installEngine", { engine: "langgraph" }, undefined);
  });

  it("filters built-in workflows by search query in the upgraded library", async () => {
    const user = userEvent.setup();
    setup();
    const table = await screen.findByRole("table", { name: "Built-in workflows" });
    expect(within(table).getByText("Run inverse design & experiments (300 K)")).toBeInTheDocument();
    expect(within(table).getByText("Literature survey & conductivity analysis")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "Filter workflows" }), "conductivity analysis");
    expect(within(table).queryByText("Run inverse design & experiments (300 K)")).not.toBeInTheDocument();
    expect(within(table).getByText("Literature survey & conductivity analysis")).toBeInTheDocument();
  });

  it("presents all shipped workflows in Chinese and edits their original executable definitions", async () => {
    await i18n.changeLanguage("zh-Hans");
    const t = i18n.getFixedT("zh-Hans", "pages");
    const user = userEvent.setup();
    const catalog = researchCatalogFixture();
    catalog.tools = coreTools.tools.map((tool) => ({ ...tool, package: "core" })) as ResearchCatalog["tools"];
    catalog.workflows = coreTools.workflows as ResearchCatalog["workflows"];
    const { request } = setup({ catalog });
    const table = within(await screen.findByRole("table", { name: t("workflows.library.builtin") }));
    const title = t("workflows.templates.phono3py-bte.title");
    await table.findByText(title);
    for (const { id } of WORKFLOW_TEMPLATES) {
      const name = t("workflows.templates." + id + ".title", { defaultValue: "" });
      expect(name).toMatch(/\p{Script=Han}/u);
      expect(table.getByText(name)).toBeInTheDocument();
    }
    for (const { id, title: canonical } of coreTools.workflows) {
      const name = t("skills.research.labels." + id, { defaultValue: canonical });
      expect(table.getByText(name)).toBeInTheDocument();
      const summary = t("workflows.templates.flow-" + id + ".description", { defaultValue: "" });
      expect(summary).toMatch(/\p{Script=Han}/u);
      expect(summary).not.toBe(name);
      expect(table.getByText(summary)).toBeInTheDocument();
    }
    expect(table.queryByText(/\{\{#inputs\./)).not.toBeInTheDocument();
    const summary = t("workflows.templates.phono3py-bte.description");
    await user.type(screen.getByRole("searchbox"), summary.slice(0, 8));
    const row = within(table.getByRole("row", { name: new RegExp(title) }));
    expect(row.getAllByText(/materials-simulation/).length).toBeGreaterThanOrEqual(1);
    expect(table.queryByText(t("workflows.templates.inverse-design.title"))).not.toBeInTheDocument();
    await user.click(row.getByRole("button", { name: t("workflows.edit") }));
    expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: title })).toHaveValue("builtin:phono3py-bte");
    const source = WORKFLOW_TEMPLATES.find((item) => item.id === "phono3py-bte")!.definition;
    expect(screen.getByLabelText(t("workflows.goal"))).toHaveValue(source.goal);
    await user.click(screen.getByRole("button", { name: t("workflows.save") }));
    await waitFor(() => expect(request.mock.calls.find(([op]) => op === "save")?.[1]).toMatchObject({ definition: source }));
  });

  it("preserves the authored names and goals of project workflows and shared overrides", async () => {
    await i18n.changeLanguage("zh-Hans");
    const t = i18n.getFixedT("zh-Hans", "pages");
    const user = userEvent.setup();
    const shared: SavedWorkflow = { id: "inverse-design", scope: "builtin", version: 3, updatedAt: 1,
      definition: { ...researchDefinition, title: "Team protocol", goal: "Investigate {{#inputs.sample#}}" } };
    const project: SavedWorkflow = { ...shared, scope: "project", definition: { ...researchDefinition, title: "My protocol" } };
    setup({ builtin: [shared], project: [project] });
    const builtins = within(await screen.findByRole("table", { name: t("workflows.library.builtin") }));
    await builtins.findByText(shared.definition.title);
    expect(builtins.getByText(shared.definition.goal)).toBeInTheDocument();
    expect(builtins.queryByText(t("workflows.templates.inverse-design.title"))).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: new RegExp(t("workflows.library.custom")) }));
    const personal = within(screen.getByRole("table", { name: t("workflows.library.custom") }));
    expect(personal.getByText(project.definition.title)).toBeInTheDocument();
    expect(personal.getByText(project.definition.goal)).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox"), "unrelated");
    expect(personal.getByText(t("workflows.library.noMatch"))).toBeInTheDocument();
  });

  it("supports adding deterministic v2 nodes in the builder and submitting host human_gate approvals", async () => {
    const user = userEvent.setup();
    const replyHandler = vi.fn();
    const v2Run: WorkflowSnapshot = {
      schemaVersion: 1,
      engine: "langgraph",
      sourceRevision: "1.1.10",
      runId: "run-v2",
      revisionId: "rev-v2",
      parentRunId: null,
      title: "Gate review",
      goal: "Approve artifact",
      status: "running",
      control: "running",
      limits: emptyDefinition.limits,
      assignmentsStarted: 1,
      sequence: 2,
      createdAt: 1,
      updatedAt: 1,
      nodes: [
        {
          node: {
            kind: "human_gate",
            id: "gate-1",
            dependsOn: [],
            prompt: "Confirm report",
            reviewArtifacts: ["results/out.md"],
            formFields: [{ key: "reviewer", label: "Reviewer", fieldType: "string", required: true }],
          },
          status: "awaiting_approval",
          binding: null,
          attempts: [
            {
              id: "att-1",
              index: 1,
              generation: 1,
              status: "awaiting_approval",
              sessionId: null,
              createdAt: 1,
              updatedAt: 1,
              inputReceipts: [],
              handoff: null,
              artifacts: [],
              pendingApproval: {
                requestId: "req-gate-1",
                action: "workflow.human_gate",
                resources: ["results/out.md"],
                kind: "human_gate",
                prompt: "Confirm report",
                formFields: [{ key: "reviewer", label: "Reviewer", fieldType: "string", required: true }],
              },
              error: null,
            },
          ],
          error: null,
          reusedFrom: null,
        },
      ],
    };

    const { request } = setup({ runs: [v2Run] });
    // Override request spy for replyApproval
    const origImpl = request.getMockImplementation();
    request.mockImplementation(async (op, input) => {
      if (op === "replyApproval") {
        replyHandler(input);
        v2Run.nodes[0].status = "complete";
        v2Run.nodes[0].attempts[0].pendingApproval = null;
        return v2Run;
      }
      return origImpl ? origImpl(op, input) : undefined;
    });

    const review = await screen.findByRole("dialog", { name: "Workflow approval" });
    await user.type(within(review).getByLabelText("Reviewer *"), "alice");
    await user.click(within(review).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(replyHandler).toHaveBeenCalledWith({
      runId: "run-v2",
      nodeId: "gate-1",
      requestId: "req-gate-1",
      approved: true,
      payload: { reviewer: "alice" },
    }));

    // Verify deterministic Code node can be added in builder
    await user.click(await screen.findByRole("link", { name: "Back to library" }));
    await user.click(screen.getByRole("button", { name: "New workflow" }));
    await user.click(screen.getByRole("button", { name: "Code" }));
    expect(screen.getByLabelText("Language")).toHaveValue("python");
  });

  it("supports run-scoped approvals and keeps parameterized workflow templates editable", async () => {
    const user = userEvent.setup();
    const replyHandler = vi.fn();
    const paramWorkflow: SavedWorkflow = {
      id: "param-1",
      scope: "project",
      version: 1,
      updatedAt: 1,
      definition: {
        schemaVersion: 2,
        title: "Parameterized run",
        goal: "Collect run inputs before dispatch",
        inputsSchema: [{ key: "topic", label: "Topic", fieldType: "string", required: true }],
        limits: emptyDefinition.limits,
        nodes: [
          {
            kind: "template",
            id: "tpl-1",
            dependsOn: [],
            template: "jinja",
            source: "Hello {{#inputs.topic#}}",
          },
        ],
      },
    };
    const permRun: WorkflowSnapshot = {
      schemaVersion: 1,
      engine: "langgraph",
      sourceRevision: "1.1.10",
      runId: "run-perm",
      revisionId: "rev-perm",
      parentRunId: null,
      title: "Code lease run",
      goal: "Grant per-run lease",
      status: "running",
      control: "running",
      limits: emptyDefinition.limits,
      assignmentsStarted: 1,
      sequence: 1,
      createdAt: 1,
      updatedAt: 1,
      nodes: [
        {
          node: { kind: "code", id: "py-1", dependsOn: [], language: "python", script: "print(1)" },
          status: "awaiting_approval",
          binding: null,
          attempts: [
            {
              id: "att-perm",
              index: 1,
              generation: 1,
              status: "awaiting_approval",
              sessionId: null,
              createdAt: 1,
              updatedAt: 1,
              inputReceipts: [],
              handoff: null,
              artifacts: [],
              pendingApproval: {
                requestId: "req-perm-1",
                action: "workflow.code",
                resources: ["python"],
                kind: "permission",
              },
              error: null,
            },
          ],
          error: null,
          reusedFrom: null,
        },
      ],
    };

    const { request } = setup({ project: [paramWorkflow], runs: [permRun] });
    const origImpl = request.getMockImplementation();
    request.mockImplementation(async (op, input) => {
      if (op === "replyApproval") {
        replyHandler(input);
        permRun.nodes[0].status = "complete";
        permRun.nodes[0].attempts[0].pendingApproval = null;
        return permRun;
      }
      return origImpl ? origImpl(op, input) : undefined;
    });

    const approval = await screen.findByRole("dialog", { name: "Workflow approval" });
    await user.click(within(approval).getByRole("button", { name: "Allow for this run" }));
    await waitFor(() => expect(replyHandler).toHaveBeenCalledWith({
      runId: "run-perm",
      nodeId: "py-1",
      requestId: "req-perm-1",
      approved: true,
      payload: null,
      leaseScope: "run",
    }));

    await user.click(await screen.findByRole("link", { name: "Back to library" }));
    const customTable = await screen.findByRole("table", { name: "Custom workflows" });
    const row = within(customTable).getByRole("row", { name: /Parameterized run/ });
    await user.click(within(row).getByRole("button", { name: "Edit" }));
    expect(await screen.findByLabelText("Workflow name")).toHaveValue("Parameterized run");
    expect(screen.queryByRole("button", { name: "Send to conversation" })).not.toBeInTheDocument();
  });

  it("opens workflow editor on row double-click and persists rich single-step debug logs across node switches", async () => {
    const user = userEvent.setup();
    const { request } = setup({
      project: [{ id: "saved-dbl", scope: "project", version: 1, updatedAt: 1, definition: researchDefinition }],
    });
    const origImpl = request.getMockImplementation();
    request.mockImplementation(async (op, input) => {
      if (op === "testNode") {
        return {
          status: "complete",
          outputs: { candidate_count: 2 },
          stdout: "relaxed Ag2Se in 42ms\n",
          stderr: "warning: sample baseline\n",
          exitCode: 0,
          durationMs: 42,
        };
      }
      return origImpl ? origImpl(op, input) : undefined;
    });

    const builtinTable = await screen.findByRole("table", { name: "Built-in workflows" });
    const builtinRow = within(builtinTable).getByRole("row", { name: /Run inverse design & experiments/ });
    await user.dblClick(within(builtinRow).getByText("Run inverse design & experiments (300 K)"));

    expect(await screen.findByLabelText("Workflow name")).toHaveValue("Run inverse design & experiments (300 K)");
    expect(screen.getAllByRole("button", { name: "Expand editor" }).length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole("tab", { name: /Debug/i }));
    await user.click(screen.getByRole("button", { name: "Test inputs" }));
    expect(screen.getByText("Material system")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Test step" }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(
      "testNode",
      expect.objectContaining({
        nodeId: "auto_literature_seeds",
        inputs: expect.objectContaining({ useDemoData: false, target: "minimize" }),
      }),
      undefined,
    ));
    expect((await screen.findAllByText(/42ms/)).length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole("button", { name: /Logs/i }));
    expect(screen.getByText(/relaxed Ag2Se in 42ms/)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Select node to edit"), "simulate_screen");
    await user.selectOptions(screen.getByLabelText("Select node to edit"), "auto_literature_seeds");
    await user.click(screen.getByRole("tab", { name: /Debug/i }));
    expect((await screen.findAllByText(/42ms/)).length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole("button", { name: "Back to library" }));
    await user.click(screen.getByRole("tab", { name: /Custom workflows/i }));
    const customTable = await screen.findByRole("table", { name: "Custom workflows" });
    const customRow = within(customTable).getByRole("row", { name: /Evidence review/ });
    await user.dblClick(within(customRow).getByText("Evidence review"));
    expect(await screen.findByLabelText("Workflow name")).toHaveValue("Evidence review");
  });
});
