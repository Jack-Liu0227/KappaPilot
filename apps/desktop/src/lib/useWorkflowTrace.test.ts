import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkflowEvent } from "@ai4s/sdk";
import { useTaskStore, type TaskSummary } from "./tasks";
import { useWorkflowTrace } from "./useWorkflowTrace";

const events = vi.hoisted(() => vi.fn());
vi.mock("./workflow", () => ({ getWorkflowClient: () => ({ events }) }));
const initial = useTaskStore.getState().tasks;
afterEach(() => { useTaskStore.setState({ tasks: initial }); events.mockReset(); });
const task = (runId: string, sessionId: string): TaskSummary => ({ id: runId, runId, sessionId, kind: "workflow", status: "complete", lane: "ended", title: runId, workspace: "/work", sessionTitle: null, projectId: "project", projectName: null, href: "/", updatedAt: 2000 });
const entry = (sequence: number, kind = "node.complete", runId = "own"): WorkflowEvent => ({ runId, sequence, kind, timestamp: sequence, schemaVersion: 1, message: "", nodeId: null, attemptId: null });

it("keeps only the selected conversation's events and distinguishes a terminal snapshot from a ledger entry", async () => {
  useTaskStore.setState({ tasks: [task("own", "one"), task("other", "two")] });
  events.mockResolvedValue([entry(1), entry(1), entry(2, "run.complete", "other")]);
  const { result, rerender } = renderHook(({ owner }) => useWorkflowTrace(owner), { initialProps: { owner: "one" } });
  await waitFor(() => expect(result.current.events.map(({ kind, sequence }) => [kind, sequence])).toEqual([["node.complete", 1], ["run.complete", null]]));
  expect(events).toHaveBeenCalledExactlyOnceWith("own", 0);
  rerender({ owner: "empty" });
  expect(result.current.events).toEqual([]);
});

it("reads beyond the host page limit and never duplicates a recorded terminal event", async () => {
  useTaskStore.setState({ tasks: [task("own", "one")] });
  events.mockResolvedValueOnce(Array.from({ length: 1000 }, (_, index) => entry(index + 1))).mockResolvedValueOnce([entry(1001, "run.complete")]);
  const { result } = renderHook(() => useWorkflowTrace("one"));
  await waitFor(() => expect(result.current.events).toHaveLength(1001));
  expect(events.mock.calls).toEqual([["own", 0], ["own", 1000]]);
  expect(result.current.events[result.current.events.length - 1]).toMatchObject({ sequence: 1001, kind: "run.complete" });
});
