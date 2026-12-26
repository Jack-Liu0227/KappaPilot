import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowSnapshot } from "@ai4s/sdk";
import type { TaskSummary } from "./tasks";
import {
  buildWorkflowRepairPrompt,
  resetWorkflowSupervisorForTest,
  superviseWorkflowTasks,
} from "./workflowSupervisor";

function failedTask(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: "workflow:wf_1",
    kind: "workflow",
    lane: "ended",
    status: "failed",
    title: "Thermal screening",
    href: "/live/ses_1?tab=tasks&run=wf_1",
    sessionId: "ses_1",
    sessionTitle: "Study 1",
    projectId: "proj_1",
    projectName: "Default",
    workspace: "/workspace",
    updatedAt: 1000,
    runId: "wf_1",
    ...overrides,
  };
}

function snapshotOf(overrides: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
  return {
    schemaVersion: 1,
    engine: "langgraph",
    runId: "wf_1",
    revisionId: "rev_1",
    parentRunId: null,
    ownerSessionId: "ses_1",
    title: "Thermal screening",
    goal: "Screen candidates",
    status: "failed",
    control: "running",
    limits: { maxParallelNodes: 2, maxNodes: 12, maxAttempts: 2, maxAssignments: 24 },
    assignmentsStarted: 1,
    nodes: [
      {
        node: { kind: "code", id: "screen", language: "python", dependsOn: [], inputs: [], outputContract: { artifacts: [], requireEvidence: false } },
        status: "failed",
        binding: null,
        attempts: [],
        error: "Missing candidate file",
        reusedFrom: null,
      },
    ],
    sequence: 3,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

describe("workflowSupervisor", () => {
  beforeEach(() => {
    resetWorkflowSupervisorForTest();
  });

  it("triggers agent repair once for a failed workflow and respects maxAutoRepairs", async () => {
    const sendPrompt = vi.fn<(text: string, sessionId: string) => Promise<string>>(async () => "ses_1");
    const settings = { approvalMode: "approve" as const, autoRecover: true, maxAutoRepairs: 1, nodeStallTimeoutSec: 600 };

    const first = await superviseWorkflowTasks([failedTask()], {
      status: "ready",
      workflowSettings: settings,
      isSessionBusy: () => false,
      sendPrompt,
      inspectRun: async () => snapshotOf(),
      now: () => 20_000,
    });
    expect(first).toBe(true);
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    expect(sendPrompt.mock.calls[0][0]).toContain("Missing candidate file");
    expect(sendPrompt.mock.calls[0][1]).toBe("ses_1");

    const second = await superviseWorkflowTasks([failedTask({ updatedAt: 2000 })], {
      status: "ready",
      workflowSettings: settings,
      isSessionBusy: () => false,
      sendPrompt,
      inspectRun: async () => snapshotOf({ sequence: 4 }),
      now: () => 40_000,
    });
    expect(second).toBe(false);
    expect(sendPrompt).toHaveBeenCalledTimes(1);
  });

  it("skips cancelled runs, awaiting-approval runs, and busy sessions", async () => {
    const sendPrompt = vi.fn(async () => "ses_1");
    const settings = { approvalMode: "approve" as const, autoRecover: true, maxAutoRepairs: 2, nodeStallTimeoutSec: 600 };

    await superviseWorkflowTasks([failedTask({ status: "approval" })], {
      status: "ready",
      workflowSettings: settings,
      isSessionBusy: () => false,
      sendPrompt,
      inspectRun: async () => snapshotOf({ status: "running" }),
      now: () => 20_000,
    });
    await superviseWorkflowTasks([failedTask()], {
      status: "ready",
      workflowSettings: settings,
      isSessionBusy: () => true,
      sendPrompt,
      inspectRun: async () => snapshotOf(),
      now: () => 20_000,
    });
    await superviseWorkflowTasks([failedTask()], {
      status: "ready",
      workflowSettings: settings,
      isSessionBusy: () => false,
      sendPrompt,
      inspectRun: async () => snapshotOf({ control: "cancelled", status: "cancelled" }),
      now: () => 20_000,
    });
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("detects stalled active workflows after nodeStallTimeoutSec", async () => {
    const sendPrompt = vi.fn(async () => "ses_1");
    const settings = { approvalMode: "auto" as const, autoRecover: true, maxAutoRepairs: 2, nodeStallTimeoutSec: 60 };
    const runningTask = failedTask({
      lane: "active",
      status: "running",
      progress: { step: "design", completed: 0, total: 4 },
    });

    // First observation records baseline progress timestamp.
    expect(await superviseWorkflowTasks([runningTask], {
      status: "ready",
      workflowSettings: settings,
      isSessionBusy: () => false,
      sendPrompt,
      inspectRun: async () => snapshotOf({ status: "running" }),
      now: () => 10_000,
    })).toBe(false);

    // After 65s with identical progress signature, triggers repair prompt.
    expect(await superviseWorkflowTasks([runningTask], {
      status: "ready",
      workflowSettings: settings,
      isSessionBusy: () => false,
      sendPrompt,
      inspectRun: async () => snapshotOf({
        status: "running",
        nodes: [{
          node: { kind: "agent", id: "design", expertId: "research", goal: "Design", viewpoint: null, dependsOn: [], model: { kind: "inherit-expert" }, inputs: [], outputContract: { artifacts: [], requireEvidence: false } },
          status: "running",
          binding: null,
          attempts: [],
          error: null,
          reusedFrom: null,
        }],
      }),
      now: () => 75_000,
    })).toBe(true);
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    expect(buildWorkflowRepairPrompt(snapshotOf({ status: "running" }), true)).toContain("appears stalled");
  });

  it("skips archived tasks and tasks whose owner session does not exist", async () => {
    const sendPrompt = vi.fn(async () => "ses_1");
    const settings = { approvalMode: "approve" as const, autoRecover: true, maxAutoRepairs: 2, nodeStallTimeoutSec: 600 };

    const archivedTriggered = await superviseWorkflowTasks(
      [failedTask({ archivedAt: 1_700_000_000 })],
      {
        status: "ready",
        workflowSettings: settings,
        hasSession: () => true,
        isSessionBusy: () => false,
        sendPrompt,
        inspectRun: async () => snapshotOf(),
        now: () => 20_000,
      },
    );
    const missingSessionTriggered = await superviseWorkflowTasks(
      [failedTask({ sessionId: "ses_deleted" })],
      {
        status: "ready",
        workflowSettings: settings,
        hasSession: (sid) => sid !== "ses_deleted",
        isSessionBusy: () => false,
        sendPrompt,
        inspectRun: async () => snapshotOf(),
        now: () => 25_000,
      },
    );

    expect(archivedTriggered).toBe(false);
    expect(missingSessionTriggered).toBe(false);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it("allows auto-recovery on a manually retried/forked child run instead of sharing parent repair count", async () => {
    const sendPrompt = vi.fn(async () => "ses_1");
    const settings = { approvalMode: "approve" as const, autoRecover: true, maxAutoRepairs: 1, nodeStallTimeoutSec: 600 };

    expect(await superviseWorkflowTasks([failedTask({ runId: "run_parent" })], {
      status: "ready",
      workflowSettings: settings,
      isSessionBusy: () => false,
      sendPrompt,
      inspectRun: async () => snapshotOf({ runId: "run_parent" }),
      now: () => 20_000,
    })).toBe(true);

    expect(await superviseWorkflowTasks([failedTask({ runId: "run_fork" })], {
      status: "ready",
      workflowSettings: settings,
      isSessionBusy: () => false,
      sendPrompt,
      inspectRun: async () => snapshotOf({ runId: "run_fork", parentRunId: "run_parent" }),
      now: () => 35_000,
    })).toBe(true);
    expect(sendPrompt).toHaveBeenCalledTimes(2);
  });
});
