import type { WorkflowSnapshot } from "@ai4s/sdk";
import type { TaskSummary } from "./tasks";
import type { WorkflowSettings } from "./tauri";
import { getWorkflowClient } from "./workflow";

const STORAGE_KEY = "ai4s.workflowAutoRepairs.v1";
const REPAIR_COOLDOWN_MS = 10_000;
export const AUTO_RECOVERY_PREFIX = "[Automatic Workflow Recovery]";
export const WORKFLOW_COMPLETION_PREFIX = "[Workflow Completed]";

export function isAutoRecoveryPrompt(text: string): boolean {
  return text.trimStart().startsWith(AUTO_RECOVERY_PREFIX);
}

export function isWorkflowCompletionPrompt(text: string): boolean {
  return text.trimStart().startsWith(WORKFLOW_COMPLETION_PREFIX);
}

interface ProgressRecord {
  signature: string;
  changedAt: number;
}

const observedProgress = new Map<string, ProgressRecord>();
const dispatchedSignatures = new Map<string, string>();
const inFlightRuns = new Set<string>();
const lastSessionTriggerAt = new Map<string, number>();

function loadPersistedCounts(): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: Record<string, number> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
        clean[key] = Math.trunc(val);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function savePersistedCounts(counts: Record<string, number>): void {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(counts).slice(-200);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* ignore storage quota failures */
  }
}

function progressSignature(task: TaskSummary): string {
  return JSON.stringify([
    task.status,
    task.progress?.step ?? null,
    task.progress?.completed ?? 0,
    task.progress?.total ?? 0,
    task.updatedAt ?? 0,
  ]);
}

function isRecoverableWorkflowStatus(task: TaskSummary, settings: WorkflowSettings, now: number): {
  recoverable: boolean;
  stalled: boolean;
} {
  if (task.kind !== "workflow" || !task.runId || !task.sessionId || !task.workspace) {
    return { recoverable: false, stalled: false };
  }
  if (task.status === "failed" || task.status === "recovery" || task.status === "scheduler") {
    return { recoverable: true, stalled: false };
  }
  if (
    (task.status === "running" || task.status === "queued" || task.status === "pausing") &&
    settings.nodeStallTimeoutSec > 0
  ) {
    const sig = progressSignature(task);
    const prev = observedProgress.get(task.runId);
    if (!prev || prev.signature !== sig) {
      observedProgress.set(task.runId, { signature: sig, changedAt: now });
      return { recoverable: false, stalled: false };
    }
    if (now - prev.changedAt >= settings.nodeStallTimeoutSec * 1000) {
      return { recoverable: true, stalled: true };
    }
  } else {
    observedProgress.delete(task.runId);
  }
  return { recoverable: false, stalled: false };
}

export function buildWorkflowRepairPrompt(snapshot: WorkflowSnapshot, stalled: boolean): string {
  const failing = snapshot.nodes
    .filter((n) => ["failed", "blocked", "interrupted", "recovery_required"].includes(n.status))
    .map((n) => {
      const latest = n.attempts[n.attempts.length - 1];
      const err = n.error ?? latest?.error ?? "unknown error";
      return `- ${n.node.id} (${n.status}): ${err}`;
    });
  const runningNodes = snapshot.nodes
    .filter((n) => ["preparing", "dispatching", "running"].includes(n.status))
    .map((n) => `- ${n.node.id} (${n.status})`);
  const detailLines = [
    ...failing,
    ...(stalled ? runningNodes : []),
    ...(snapshot.schedulerError ? [`- scheduler: ${snapshot.schedulerError}`] : []),
  ];

  return [
    `${AUTO_RECOVERY_PREFIX} Workflow "${snapshot.title}" (${snapshot.runId}) ${stalled ? "appears stalled" : `stopped with status "${snapshot.status}"`}.`,
    detailLines.length > 0 ? `Observed node states:\n${detailLines.join("\n")}` : "",
    "Please diagnose and automatically repair & re-run this workflow:",
    `1. Call \`workflow_inspect\` with runId "${snapshot.runId}" to inspect errors, inputs, and artifacts.`,
    "2. Identify and fix the root cause (e.g., missing/bad workspace files, parameters, Python environment, or node definition via `workflow_patch_node`).",
    "3. If a step is stalled, pause it or use `workflow_control` (`recover_and_continue`, `continue_from_failure`, `retry`, or `repair_fork` with updated `inputs`/`definition` and `wait: true`) to resume execution and monitor until completion.",
    "4. Once the repaired workflow completes, read the final deliverable artifacts (e.g. `executive_brief.md`, `report.md`, `study.json`, or the final node's handoff/outputs) and deliver ONE complete, unified final response fulfilling the user's original request (briefly noting the repair, followed by key conclusions, metrics, file links, and `present_artifact` where appropriate).",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export interface SupervisorRuntimeDeps {
  status: string;
  workflowSettings: WorkflowSettings;
  isSessionBusy: (sessionId: string) => boolean;
  hasSession?: (sessionId: string) => boolean;
  sendPrompt: (text: string, sessionId: string) => Promise<unknown>;
  inspectRun?: (workspace: string, runId: string) => Promise<WorkflowSnapshot>;
  now?: () => number;
}

export function resetWorkflowSupervisorForTest(): void {
  observedProgress.clear();
  dispatchedSignatures.clear();
  inFlightRuns.clear();
  lastSessionTriggerAt.clear();
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}

export async function superviseWorkflowTasks(
  tasks: readonly TaskSummary[],
  deps: SupervisorRuntimeDeps,
): Promise<boolean> {
  const settings = deps.workflowSettings;
  if (deps.status !== "ready" || !settings.autoRecover || settings.maxAutoRepairs <= 0) {
    return false;
  }
  const now = deps.now ? deps.now() : Date.now();
  const activeIds = new Set(tasks.map((t) => t.runId).filter((id): id is string => Boolean(id)));
  for (const runId of [...observedProgress.keys()]) {
    if (!activeIds.has(runId)) observedProgress.delete(runId);
  }

  let triggered = false;
  for (const task of tasks) {
    if (task.archivedAt) continue;
    const check = isRecoverableWorkflowStatus(task, settings, now);
    if (!check.recoverable || !task.runId || !task.sessionId || !task.workspace) {
      continue;
    }
    const runId = task.runId;
    const sessionId = task.sessionId;
    if (deps.hasSession && !deps.hasSession(sessionId)) {
      continue;
    }
    if (inFlightRuns.has(runId) || deps.isSessionBusy(sessionId)) {
      continue;
    }
    const lastSessionAt = lastSessionTriggerAt.get(sessionId) ?? 0;
    if (now - lastSessionAt < REPAIR_COOLDOWN_MS) {
      continue;
    }

    const triggerKey = `${task.status}:${task.updatedAt ?? 0}:${check.stalled ? "stalled" : "settled"}`;
    if (dispatchedSignatures.get(runId) === triggerKey) {
      continue;
    }

    const counts = loadPersistedCounts();
    const runRepairKey = `run:${runId}`;
    if ((counts[runRepairKey] ?? 0) >= settings.maxAutoRepairs) {
      continue;
    }

    inFlightRuns.add(runId);
    try {
      const client = getWorkflowClient(task.workspace);
      const snapshot = deps.inspectRun
        ? await deps.inspectRun(task.workspace, runId)
        : await client?.inspect(runId);
      if (!snapshot || snapshot.ownerSessionId !== sessionId) continue;
      if (snapshot.control === "cancelled") continue;
      if (!check.stalled && !["failed", "recovery_required"].includes(snapshot.status) && !snapshot.schedulerError) {
        continue;
      }

      if (!deps.inspectRun && client && typeof client.events === "function") {
        const events = await client.events(runId, 0).catch(() => []);
        const lastRecovery = [...events].reverse().find((e) => e.kind === "run.auto_recovery_dispatched");
        const lastFailure = [...events].reverse().find((e) =>
          e.kind.endsWith("failed") || e.kind.includes("interrupted") || e.kind === "run.scheduler_unavailable" || e.kind === "run.recovery_required",
        );
        if (lastRecovery && (!lastFailure || lastRecovery.sequence >= lastFailure.sequence)) {
          continue;
        }
      }

      const seqSignature = `${snapshot.status}:${snapshot.sequence}:${check.stalled ? "stalled" : "settled"}`;
      if (dispatchedSignatures.get(`${runId}:seq`) === seqSignature) continue;

      dispatchedSignatures.set(runId, triggerKey);
      dispatchedSignatures.set(`${runId}:seq`, seqSignature);
      lastSessionTriggerAt.set(sessionId, now);
      counts[runRepairKey] = (counts[runRepairKey] ?? 0) + 1;
      savePersistedCounts(counts);

      await deps.sendPrompt(buildWorkflowRepairPrompt(snapshot, check.stalled), sessionId);
      triggered = true;
    } catch {
      /* ignore transient inspection/dispatch errors; retry on next poll */
    } finally {
      inFlightRuns.delete(runId);
    }
  }
  return triggered;
}
