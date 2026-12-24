import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { useTaskStore, type TaskSummary } from "@/lib/tasks";
import { ConversationWorkflowActivity } from "./ConversationWorkflowActivity";

const host = vi.hoisted(() => ({ inspect: vi.fn(), inspectPrepared: vi.fn() }));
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
