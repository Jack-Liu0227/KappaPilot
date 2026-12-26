import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { useTaskStore, type TaskSummary } from "@/lib/tasks";
import { ConversationWorkflowActivity } from "./ConversationWorkflowActivity";

const host = vi.hoisted(() => ({ inspect: vi.fn(), inspectPrepared: vi.fn(), events: vi.fn(async () => []) }));
vi.mock("@/lib/workflow", () => ({ getWorkflowClient: () => host }));
const task: TaskSummary = { id: "workflow:one", kind: "workflow", title: "Thermal design", runId: "one", status: "failed", lane: "ended", href: "", sessionId: "owner", sessionTitle: null, projectId: "project", projectName: null, workspace: "/owner", progress: { step: null, completed: 1, total: 3 } };
afterEach(() => { vi.clearAllMocks(); useTaskStore.setState({ tasks: [] }); });

it("shows verified node statuses and the failure in chat, not another owner's run or a navigation link", async () => {
  useTaskStore.setState({ tasks: [task, { ...task, id: "other", title: "Another owner's run", sessionId: "other" }] });
  host.inspect.mockResolvedValue({ status: "failed", ownerSessionId: "owner", nodes: [
    { node: { id: "design_candidates", dependsOn: [] }, status: "complete", attempts: [] },
    { node: { id: "simulate_screen", dependsOn: ["design_candidates"] }, status: "failed", error: "Missing a matching CIF", attempts: [] },
    { node: { id: "deliver_report", dependsOn: ["simulate_screen"] }, status: "blocked", attempts: [] },
  ] });
  render(<ConversationWorkflowActivity sessionId="owner" />);
  const card = screen.getByRole("region");
  expect(await within(card).findByText("Missing a matching CIF")).toBeVisible();
  expect(within(card).getAllByRole("listitem")).toHaveLength(3);
  expect(screen.queryByText("Another owner's run")).not.toBeInTheDocument();
  expect(within(card).queryByRole("link")).not.toBeInTheDocument();
  await userEvent.click(within(card).getByRole("button"));
  expect(within(card).queryByRole("list")).not.toBeInTheDocument();
  expect(host.inspect).toHaveBeenCalledExactlyOnceWith("one");
});

it("does not display a mismatched draft's plan", async () => {
  useTaskStore.setState({ tasks: [{ ...task, id: "draft:one", status: "draft", draftId: "one", runId: undefined }] });
  host.inspectPrepared.mockResolvedValue({ draft: { preparedRun: { ownerSessionId: "other" }, definition: { nodes: [{ id: "private-node" }] } } });
  render(<ConversationWorkflowActivity sessionId="owner" />);
  expect(screen.getByText("Thermal design")).toBeVisible();
  await vi.waitFor(() => expect(host.inspectPrepared).toHaveBeenCalledWith("one"));
  expect(screen.queryByText("private-node")).not.toBeInTheDocument();
});

it("opens received outputs in the conversation preview and omits unproduced files", async () => {
  useTaskStore.setState({ tasks: [{ ...task, status: "complete" }] });
  const onArtifact = vi.fn();
  host.inspect.mockResolvedValue({ status: "complete", ownerSessionId: "owner", nodes: [{
    node: { id: "deliver_report", dependsOn: [], outputContract: { artifacts: ["results/missing.pdf"] } }, status: "complete",
    attempts: [{ artifacts: [{ path: "results/report.md" }], outputs: { status: "partial" } }],
  }] });
  render(<ConversationWorkflowActivity sessionId="owner" onArtifact={onArtifact} />);
  await userEvent.click(await screen.findByText("Preview output files (1)"));
  await userEvent.click(screen.getByRole("button", { name: "report.md" }));
  expect(onArtifact).toHaveBeenCalledWith(expect.objectContaining({ path: "results/report.md", tool: "workflow" }));
  expect(screen.queryByText("missing.pdf")).not.toBeInTheDocument();
});

it("folds forked workflow lineages into one card and opens sub-conversations for agent nodes", async () => {
  const failedParent: TaskSummary = { ...task, id: "workflow:old", runId: "old", status: "failed", updatedAt: 100 };
  const forkedChild: TaskSummary = { ...task, id: "workflow:new", runId: "new", parentRunId: "old", status: "complete", updatedAt: 200 };
  useTaskStore.setState({ tasks: [forkedChild, failedParent] });
  const onPreviewSession = vi.fn();
  host.inspect.mockResolvedValue({
    runId: "new",
    revisionId: "rev_1",
    sequence: 4,
    status: "complete",
    ownerSessionId: "owner",
    nodes: [
      {
        node: { id: "present_study_brief", kind: "agent", dependsOn: [] },
        status: "complete",
        attempts: [{ sessionId: "ses_child_1", artifacts: [] }],
      },
    ],
  });
  render(<ConversationWorkflowActivity sessionId="owner" onPreviewSession={onPreviewSession} />);
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(await screen.findByText("Previous attempts (1)")).toBeInTheDocument();
  await userEvent.click(await screen.findByRole("button", { name: "View sub-conversation" }));
  expect(onPreviewSession).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: "ses_child_1", runId: "new", nodeId: "present_study_brief" }),
    [expect.objectContaining({ sessionId: "ses_child_1" })],
  );
});

it("drills down to the clicked main workflow step when onInspectNode is provided", async () => {
  useTaskStore.setState({ tasks: [{ ...task, status: "running" }] });
  const onInspectNode = vi.fn();
  host.inspect.mockResolvedValue({
    runId: "one",
    status: "running",
    ownerSessionId: "owner",
    nodes: [
      { node: { id: "design_candidates", dependsOn: [] }, status: "complete", attempts: [] },
      { node: { id: "simulate_screen", dependsOn: ["design_candidates"] }, status: "running", attempts: [] },
    ],
  });
  render(<ConversationWorkflowActivity sessionId="owner" onInspectNode={onInspectNode} />);
  await userEvent.click(await screen.findByRole("button", { name: "Relax, phonon & screen" }));
  expect(onInspectNode).toHaveBeenCalledWith("one", "simulate_screen");
});

it("renders step sub-steps and logs directly inside the conversation workflow card", async () => {
  useTaskStore.setState({ tasks: [{ ...task, status: "failed" }] });
  host.inspect.mockResolvedValue({
    runId: "one",
    status: "failed",
    ownerSessionId: "owner",
    nodes: [
      { node: { id: "simulate_screen", dependsOn: [] }, status: "failed", attempts: [] },
    ],
  });
  host.events.mockResolvedValueOnce([
    {
      schemaVersion: 1,
      runId: "one",
      sequence: 2,
      timestamp: 100,
      kind: "node.substep",
      nodeId: "simulate_screen",
      attemptId: "att-1",
      message: JSON.stringify({ phase: "relax", label: "MatterSim relaxation 1/2", detail: "fmax=0.03", status: "running" }),
    },
    {
      schemaVersion: 1,
      runId: "one",
      sequence: 3,
      timestamp: 101,
      kind: "node.log",
      nodeId: "simulate_screen",
      attemptId: "att-1",
      message: "Force residual 0.05 eV/A",
    },
  ] as never);
  render(<ConversationWorkflowActivity sessionId="owner" />);
  expect(await screen.findByText("MatterSim relaxation 1/2")).toBeInTheDocument();
  expect(screen.getByText("(fmax=0.03)")).toBeInTheDocument();
  expect(screen.getByText("Force residual 0.05 eV/A")).toBeInTheDocument();
});

it("opens the workflow run in the right preview panel when clicking the card header while keeping collapse independent", async () => {
  useTaskStore.setState({ tasks: [{ ...task, status: "running" }] });
  const onInspectNode = vi.fn();
  host.inspect.mockResolvedValue({
    runId: "one",
    status: "running",
    ownerSessionId: "owner",
    nodes: [{ node: { id: "design_candidates", dependsOn: [] }, status: "running", attempts: [] }],
  });
  render(<ConversationWorkflowActivity sessionId="owner" onInspectNode={onInspectNode} />);
  expect(await screen.findByText("Workflow running in background · Main process synced")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: /Thermal design/i }));
  expect(onInspectNode).toHaveBeenCalledWith("one");

  const collapseBtn = screen.getByRole("button", { name: "Collapse step summary" });
  expect(collapseBtn).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(collapseBtn);
  expect(collapseBtn).toHaveAttribute("aria-expanded", "false");
  expect(onInspectNode).toHaveBeenCalledTimes(1);
});
