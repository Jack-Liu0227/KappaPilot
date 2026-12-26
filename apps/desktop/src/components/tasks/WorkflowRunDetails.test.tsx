import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowEvent, WorkflowSnapshot } from "@ai4s/sdk";
import i18n from "@/i18n";
import { WorkflowRunDetails } from "./WorkflowRunDetails";

const holder = vi.hoisted(() => ({
  inspect: vi.fn(),
  control: vi.fn(),
  attachConversation: vi.fn(),
  exportRun: vi.fn(),
  events: vi.fn<() => Promise<WorkflowEvent[]>>(async () => []),
}));

type TestSession = {
  id: string;
  title: string;
  directory: string;
  parentId?: string;
  archived?: number;
  metadata?: Record<string, unknown>;
};

const defaultSessions: TestSession[] = [
  { id: "ses_root", title: "Ag mode B", directory: "/workspace", parentId: undefined, archived: undefined },
];

const runtimeState = vi.hoisted(() => ({
  sessions: [{ id: "ses_root", title: "Ag mode B", directory: "/workspace", parentId: undefined, archived: undefined }] as Array<{
    id: string;
    title: string;
    directory: string;
    parentId?: string;
    archived?: number;
    metadata?: Record<string, unknown>;
  }>,
  acpSessions: {},
  currentId: "ses_root",
  projects: [{ id: "proj-1", name: "Proj", path: "/workspace" }],
  questions: [],
  aimDraft: vi.fn(),
  createDraftSession: vi.fn(),
  openArtifact: vi.fn(),
}));

const taskState = vi.hoisted(() => ({
  tasks: [] as Array<{
    kind: string;
    runId?: string;
    status: string;
    updatedAt?: number;
    progress?: { completed: number; total: number };
  }>,
  listeners: new Set<() => void>(),
}));

vi.mock("@/lib/workflow", () => ({
  getWorkflowClient: () => ({
    inspect: holder.inspect,
    control: holder.control,
    attachConversation: holder.attachConversation,
    export: holder.exportRun,
    events: holder.events,
  }),
  downloadWorkflowJson: vi.fn(),
}));
vi.mock("@/lib/runtime", () => ({
  DRAFT_KEY: "draft",
  draftKeyFor: (id: string) => id,
  openDraftScreen: vi.fn(),
  useRuntimeStore: Object.assign(<T,>(selector: (state: typeof runtimeState) => T): T => selector(runtimeState), {
    getState: () => runtimeState,
  }),
}));
vi.mock("@/lib/tasks", () => ({
  conversationTaskUrl: (sessionId: string, selection: Record<string, string | undefined> = {}) => {
    const query = new URLSearchParams({ tab: "tasks" });
    for (const [k, v] of Object.entries(selection)) if (v) query.set(k, v);
    return `/live/${encodeURIComponent(sessionId)}?${query}`;
  },
  refreshTasks: vi.fn(),
  useTaskStore: Object.assign(
    <T,>(selector: (state: { tasks: typeof taskState.tasks }) => T): T =>
      useSyncExternalStore(
        (listener) => {
          taskState.listeners.add(listener);
          return () => taskState.listeners.delete(listener);
        },
        () => selector({ tasks: taskState.tasks }),
      ),
    { setState: vi.fn() },
  ),
  workflowUrl: ({ workspace }: { workspace?: string }) => `/workflows?workspace=${encodeURIComponent(workspace ?? "")}`,
}));

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{`${loc.pathname}${loc.search}`}</div>;
}

function makeSnapshot(status: WorkflowSnapshot["status"], nodeStatus: WorkflowSnapshot["nodes"][number]["status"]): WorkflowSnapshot {
  return {
    schemaVersion: 1,
    engine: "langgraph",
    sourceRevision: "1.1.10",
    runId: "workflow-unassigned",
    revisionId: "rev-1",
    parentRunId: null,
    ownerSessionId: undefined,
    title: "Export Ag-Se phases",
    goal: "Export phases",
    status,
    control: "running",
    limits: { maxParallelNodes: 1, maxNodes: 12, maxAttempts: 2, maxAssignments: 24 },
    assignmentsStarted: 1,
    sequence: 3,
    createdAt: 1,
    updatedAt: 2,
    nodes: [
      {
        node: { kind: "tool", id: "ag_se", dependsOn: [], serverId: "materials-project", toolName: "fetch_full_material_data", arguments: {} },
        status: nodeStatus,
        binding: null,
        attempts: [],
        error: "Host restarted",
        reusedFrom: null,
      },
    ],
  };
}

describe("WorkflowRunDetails unassigned workflow management", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    runtimeState.sessions = defaultSessions.map((session) => ({ ...session }));
    taskState.tasks = [];
    vi.clearAllMocks();
  });

  it("allows cancelling and acknowledging recovery on an unassigned run from TasksPage", async () => {
    const recoverySnap = makeSnapshot("recovery_required", "recovery_required");
    const pausedSnap = { ...recoverySnap, status: "paused" as const, control: "paused" as const, sequence: 4, nodes: [{ ...recoverySnap.nodes[0], status: "interrupted" as const }] };
    holder.inspect.mockResolvedValue(recoverySnap);
    holder.control.mockResolvedValue(pausedSnap);

    render(
      <MemoryRouter initialEntries={["/tasks?view=records&recordType=workflow&run=workflow-unassigned&workspace=%2Fworkspace"]}>
        <WorkflowRunDetails runId="workflow-unassigned" workspace="/workspace" canAttach />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("button", { name: "Link conversation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel run" })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Check recovery" }));
    await user.click(await screen.findByRole("button", { name: "Acknowledge interruption" }));
    await waitFor(() => expect(holder.control).toHaveBeenCalledWith("workflow-unassigned", { kind: "acknowledgeInterruption", nodeId: "ag_se" }));

    await user.click(screen.getByRole("button", { name: "Cancel run" }));
    const cancelConfirm = await screen.findAllByRole("button", { name: "Cancel run" });
    await user.click(cancelConfirm[cancelConfirm.length - 1]);
    await waitFor(() => expect(holder.control).toHaveBeenCalledWith("workflow-unassigned", { kind: "cancel" }));
  });

  it("allows linking even a terminal failed unassigned run to a conversation without review=1", async () => {
    const failedSnap = makeSnapshot("failed", "failed");
    holder.inspect.mockResolvedValue(failedSnap);
    holder.attachConversation.mockResolvedValue({ ...failedSnap, ownerSessionId: "ses_root" });

    render(
      <MemoryRouter initialEntries={["/tasks?view=records&recordType=workflow&run=workflow-unassigned&workspace=%2Fworkspace"]}>
        <Routes>
          <Route path="/tasks" element={<WorkflowRunDetails runId="workflow-unassigned" workspace="/workspace" canAttach />} />
          <Route path="/live/:sessionId" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    const user = userEvent.setup();
    const linkButtons = await screen.findAllByRole("button", { name: "Link conversation" });
    await user.click(linkButtons[0]);
    const dialogButtons = await screen.findAllByRole("button", { name: "Link conversation" });
    await user.click(dialogButtons[dialogButtons.length - 1]);

    await waitFor(() => expect(holder.attachConversation).toHaveBeenCalledWith("workflow-unassigned", "ses_root"));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/live/ses_root?tab=tasks&run=workflow-unassigned"));
  });

  it("excludes host-owned workflow worker and model probe sessions from Link conversation picker", async () => {
    const failedSnap = makeSnapshot("failed", "failed");
    holder.inspect.mockResolvedValue(failedSnap);
    runtimeState.sessions = [
      { id: "ses_root", title: "Ag mode B", directory: "/workspace" },
      { id: "ses_worker", title: "relax: workflow-123", directory: "/workspace", metadata: { ai4s: { workflowRunId: "workflow-123" } } },
      { id: "ses_probe", title: "Model quick test", directory: "/workspace", metadata: { ai4s: { source: "model-validation" } } },
    ];

    render(
      <MemoryRouter initialEntries={["/tasks?view=records&recordType=workflow&run=workflow-unassigned&workspace=%2Fworkspace"]}>
        <WorkflowRunDetails runId="workflow-unassigned" workspace="/workspace" canAttach />
      </MemoryRouter>,
    );

    const user = userEvent.setup();
    const linkButtons = await screen.findAllByRole("button", { name: "Link conversation" });
    await user.click(linkButtons[0]);

    expect(await screen.findByText("Ag mode B")).toBeInTheDocument();
    expect(screen.queryByText("relax: workflow-123")).not.toBeInTheDocument();
    expect(screen.queryByText("Model quick test")).not.toBeInTheDocument();
  });

  it("refreshes a failed run when task store summary updates after retry", async () => {
    const failedSnap = { ...makeSnapshot("failed", "failed"), ownerSessionId: "ses_root" };
    const completeSnap = { ...makeSnapshot("complete", "complete"), ownerSessionId: "ses_root", sequence: 4 };
    holder.inspect.mockResolvedValueOnce(failedSnap).mockResolvedValueOnce(completeSnap);

    render(
      <MemoryRouter initialEntries={["/live/ses_root?tab=tasks&run=workflow-unassigned"]}>
        <WorkflowRunDetails runId="workflow-unassigned" workspace="/workspace" sessionId="ses_root" />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("Failed")).length).toBeGreaterThan(0);

    act(() => {
      taskState.tasks = [{ kind: "workflow", runId: "workflow-unassigned", status: "complete", updatedAt: 10, progress: { completed: 1, total: 1 } }];
      taskState.listeners.forEach((listener) => listener());
    });

    await waitFor(() => expect(holder.inspect).toHaveBeenCalledTimes(2));
    expect((await screen.findAllByText("Complete")).length).toBeGreaterThan(0);
  });

  it("selects node details from the saved graph and continues the same failed run", async () => {
    const failed = makeSnapshot("failed", "failed");
    const preparation: WorkflowSnapshot["nodes"][number] = {
      ...failed.nodes[0], status: "complete", error: null,
      node: { kind: "template", template: "jinja", id: "prepare", dependsOn: [], source: "Prepare input structure" },
    };
    const run: WorkflowSnapshot = {
      ...failed, ownerSessionId: "ses_root",
      canvas: { positions: { prepare: { x: 80, y: 50 }, ag_se: { x: 80, y: 260 } } },
      nodes: [preparation, { ...failed.nodes[0], node: { ...failed.nodes[0].node, dependsOn: ["prepare"] } }],
    };
    const running: WorkflowSnapshot = {
      ...run, status: "running", sequence: 4,
      nodes: [preparation, { ...run.nodes[1], status: "queued" }],
    };
    holder.inspect.mockResolvedValue(run);
    holder.control.mockResolvedValue(running);

    render(<MemoryRouter>
      <WorkflowRunDetails runId={run.runId} workspace="/workspace" sessionId="ses_root" onReview={vi.fn()} />
    </MemoryRouter>);

    expect(await screen.findByRole("heading", { name: "ag_se" })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole("combobox"), "prepare");
    expect(screen.getByRole("heading", { name: "prepare" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(holder.control).toHaveBeenCalledExactlyOnceWith(run.runId, { kind: "continueFromFailure", expectedSequence: 3 });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { name: "prepare" })).toBeInTheDocument();
  });

  it.each(["en", "zh-Hans"])("shows incomplete scientific results after completed execution in %s", async (language) => {
    await i18n.changeLanguage(language);
    const run = makeSnapshot("complete", "complete");
    run.nodes[0].error = null;
    run.nodes[0].attempts = [{
      id: "attempt-1", index: 1, generation: 0, status: "complete", sessionId: null,
      createdAt: 1, updatedAt: 2, inputReceipts: [], handoff: null, artifacts: [], pendingApproval: null, error: null,
      outputs: { status: "partial", experiment_candidates: [], incomplete_reasons: ["no_eligible_experiment"] },
    }];
    holder.inspect.mockResolvedValue(run);
    render(<MemoryRouter><WorkflowRunDetails runId={run.runId} workspace="/workspace" /></MemoryRouter>);
    expect(await screen.findByText(i18n.t("pages:tasks.partialResult"))).toHaveAttribute("role", "status");
  });

  it("uses the final result after an intermediate screening recovers", async () => {
    const run = makeSnapshot("complete", "complete");
    const attempt = {
      id: "attempt-1", index: 1, generation: 0, status: "complete" as const, sessionId: null,
      createdAt: 1, updatedAt: 2, inputReceipts: [], handoff: null, artifacts: [], pendingApproval: null, error: null,
    };
    run.nodes[0].attempts = [{ ...attempt, outputs: { status: "partial" } }];
    run.nodes.push({ ...run.nodes[0], node: { ...run.nodes[0].node, id: "report", dependsOn: ["ag_se"] },
      attempts: [{ ...attempt, outputs: { status: "completed" } }] });
    holder.inspect.mockResolvedValue(run);
    render(<MemoryRouter><WorkflowRunDetails runId={run.runId} workspace="/workspace" /></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "ag_se" })).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("pages:tasks.partialResult"))).not.toBeInTheDocument();
  });

  it("focuses initialNodeId and renders live node sub-steps and logs inside NodeDetails", async () => {
    const run = makeSnapshot("running", "complete");
    run.nodes[0].error = null;
    run.nodes.push({
      ...run.nodes[0],
      node: { kind: "code", id: "simulate_screen", language: "python", dependsOn: ["ag_se"], args: [], inputs: [], outputContract: { artifacts: [], requireEvidence: false } },
      status: "running",
      error: null,
    });
    holder.inspect.mockResolvedValue(run);
    holder.events.mockResolvedValueOnce([
      {
        schemaVersion: 1,
        runId: run.runId,
        sequence: 5,
        timestamp: 100,
        kind: "node.substep",
        nodeId: "simulate_screen",
        attemptId: "att-1",
        message: JSON.stringify({ phase: "relax", label: "MatterSim geometry relaxation 1/2", detail: "fmax=0.03 eV/A", status: "running" }),
      },
      {
        schemaVersion: 1,
        runId: run.runId,
        sequence: 6,
        timestamp: 101,
        kind: "node.log",
        nodeId: "simulate_screen",
        attemptId: "att-1",
        message: "Converged in 24 steps",
      },
    ]);

    render(<MemoryRouter><WorkflowRunDetails runId={run.runId} workspace="/workspace" initialNodeId="simulate_screen" /></MemoryRouter>);

    expect(await screen.findByRole("heading", { name: "Relax, phonon & screen" })).toBeInTheDocument();
    expect(await screen.findByText("MatterSim geometry relaxation 1/2")).toBeInTheDocument();
    expect(screen.getByText("(fmax=0.03 eV/A)")).toBeInTheDocument();
    expect(screen.getByText("Converged in 24 steps")).toBeInTheDocument();
  });
});
