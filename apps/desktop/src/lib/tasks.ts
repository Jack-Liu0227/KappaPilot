import type { WorkflowRunSummary, WorkflowTaskWorkspace } from "@ai4s/sdk";
import type { RunRecord } from "@ai4s/shared";
import { create } from "zustand";
import { projectIdForPath } from "./projectScope";
import { rootSessionOf, useRuntimeStore } from "./runtime";
import { queryRuns, useLiveCalculations, type LiveCalculation } from "./runs";
import { isTauri } from "./tauri";
import { isGatewayWeb, signedInAccount } from "./webMode";
import { getWorkflowClient } from "./workflow";
import { pathKey } from "./workspacePath";

export const taskLanes = ["attention", "upcoming", "active", "ended"] as const;
export type TaskLane = typeof taskLanes[number];
export type TaskKind = "conversation" | "workflow" | "calculation";
export type TaskStatus = "approval" | "question" | "recovery" | "scheduler" | "draft" | "queued"
  | "running" | "pausing" | "paused" | "cancelling" | "complete" | "failed" | "cancelled" | "unknown";

export interface TaskSummary {
  id: string;
  kind: TaskKind;
  lane: TaskLane;
  status: TaskStatus;
  title: string;
  href: string;
  sessionId: string | null;
  sessionTitle: string | null;
  projectId: string;
  projectName: string | null;
  workspace: string | null;
  updatedAt?: number;
  runId?: string;
  draftId?: string;
  workflowSessionIds?: string[];
  calculationId?: string;
  host?: string;
  jobId?: string;
  surface?: RunRecord["surface"];
  progress?: { step: string | null; completed: number; total: number };
}

export function workflowUrl(ref: { run?: string; draft?: string; editRun?: string; workspace?: string; session?: string }): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(ref)) if (value) query.set(key, value);
  return query.size ? `/workflows?${query}` : "/workflows";
}

export function conversationTaskUrl(sessionId: string, selection: { run?: string; draft?: string; calculation?: string; review?: string } = {}): string {
  const query = new URLSearchParams({ tab: "tasks" });
  for (const [key, value] of Object.entries(selection)) if (value) query.set(key, value);
  return `/live/${encodeURIComponent(sessionId)}?${query}`;
}

export function workflowRecordUrl(runId: string, workspace?: string): string {
  const query = new URLSearchParams({ view: "records", recordType: "workflow", run: runId });
  if (workspace) query.set("workspace", workspace);
  return `/tasks?${query}`;
}

function workflowState(run: WorkflowRunSummary): Pick<TaskSummary, "lane" | "status"> {
  if (run.status === "complete" || run.status === "failed" || run.status === "cancelled") {
    return { lane: "ended", status: run.status };
  }
  if (run.awaitingApproval) return { lane: "attention", status: "approval" };
  if (run.status === "recovery_required") return { lane: "attention", status: "recovery" };
  if (run.schedulerError) return { lane: "attention", status: "scheduler" };
  if (run.status === "paused") return { lane: "upcoming", status: "paused" };
  if (run.status === "running" && run.assignmentsStarted === 0 && !run.activeStep) {
    return { lane: "upcoming", status: "queued" };
  }
  return { lane: "active", status: run.status };
}

interface TaskSources {
  workflows: WorkflowTaskWorkspace[];
  records: RunRecord[];
  calculations: LiveCalculation[];
}

type RuntimeActivity = Pick<ReturnType<typeof useRuntimeStore.getState>,
  "sessions" | "projects" | "sessionParents" | "runningSessions" | "questions" | "permissions" | "threads">;

export function summarizeTasks(sources: TaskSources, activity: RuntimeActivity): TaskSummary[] {
  const tasks: TaskSummary[] = [];
  const sessions = new Map(activity.sessions.map((session) => [session.id, session]));
  const projectNames = new Map(activity.projects.map((project) => [project.id, project.name]));
  const workflowChildren = new Set(sources.workflows.flatMap((source) => source.runs.flatMap((run) => run.childSessionIds)));
  for (const session of activity.sessions) {
    const metadata = session.metadata?.ai4s;
    if (typeof metadata === "object" && metadata !== null && "workflowRunId" in metadata && typeof metadata.workflowRunId === "string") {
      workflowChildren.add(session.id);
    }
  }
  const isWorkflowChild = (sid: string) => {
    for (let current = sid, hops = 0; current && hops < 10; current = activity.sessionParents[current], hops++) {
      if (workflowChildren.has(current)) return true;
    }
    return false;
  };
  const ownership = (sessionId: string | null, knownWorkspace?: string | null) => {
    const session = sessionId ? sessions.get(sessionId) : undefined;
    const workspace = knownWorkspace ?? session?.directory ?? null;
    const projectId = projectIdForPath(workspace, activity.projects);
    return { sessionId, sessionTitle: session?.title ?? null, workspace, projectId, projectName: projectNames.get(projectId) ?? null };
  };
  for (const { workspace, runs, drafts } of sources.workflows) {
    for (const run of runs) {
      const state = !["complete", "failed", "cancelled"].includes(run.status) && activity.questions.some((question) => run.childSessionIds.includes(question.sessionId))
        ? { lane: "attention", status: "question" } as const : workflowState(run);
      tasks.push({
        id: `workflow:${run.runId}`, kind: "workflow", title: run.title, runId: run.runId, updatedAt: run.updatedAt,
        workflowSessionIds: run.ownerSessionId && state.lane !== "ended" ? run.childSessionIds : undefined,
        href: run.ownerSessionId ? conversationTaskUrl(run.ownerSessionId, {
          run: run.runId, review: state.status === "approval" || state.status === "recovery" || state.status === "question" ? "1" : undefined,
        }) : workflowRecordUrl(run.runId, workspace),
        progress: { step: run.activeStep, completed: run.completedSteps, total: run.totalSteps },
        ...ownership(run.ownerSessionId, workspace), ...state,
      });
    }
    for (const draft of drafts) {
      tasks.push({
        id: `draft:${draft.draftId}`, draftId: draft.draftId, kind: "workflow", title: draft.title, lane: "upcoming", status: "draft", updatedAt: draft.updatedAt,
        href: conversationTaskUrl(draft.ownerSessionId, { draft: draft.draftId }),
        ...ownership(draft.ownerSessionId, workspace),
      });
    }
  }
  const pending = new Map<string, { requestId: string; status: "approval" | "question" }>();
  for (const request of [...activity.questions, ...activity.permissions]) {
    if (isWorkflowChild(request.sessionId)) continue;
    const root = rootSessionOf(activity.sessionParents, request.sessionId);
    if (!pending.has(root)) pending.set(root, { requestId: request.requestId, status: request.type === "question.asked" ? "question" : "approval" });
  }
  const roots = new Set(pending.keys());
  for (const sid of Object.keys(activity.runningSessions)) {
    if (!isWorkflowChild(sid)) roots.add(rootSessionOf(activity.sessionParents, sid));
  }
  for (const sid of roots) {
    const request = pending.get(sid);
    const openTools = activity.threads[sid]?.blocks.filter((block) => block.kind === "tool-call" && block.status === "running");
    if (!request && tasks.some((task) => task.sessionId === sid && task.kind === "workflow" && task.lane !== "ended")
        && openTools?.length && openTools.every((block) => block.kind === "tool-call" && block.tool === "workflow_run")) continue;
    const query = request ? `?${new URLSearchParams({ request: request.requestId })}` : "";
    tasks.push({
      id: `conversation:${sid}`, kind: "conversation", href: `/live/${encodeURIComponent(sid)}${query}`,
      title: sessions.get(sid)?.title ?? sid, updatedAt: sessions.get(sid)?.updated,
      lane: request ? "attention" : "active", status: request?.status ?? "running", ...ownership(sid),
    });
  }
  const archivedJobs = new Set(sources.records.filter((run) => run.host && run.jobId && run.sessionId)
    .map((run) => JSON.stringify([run.sessionId, run.surface, run.host, run.jobId])));
  const archivedExecutions = new Set(sources.records.map((run) => run.executionId).filter(Boolean));
  for (const calculation of sources.calculations) {
    if (calculation.sessionId && isWorkflowChild(calculation.sessionId)) continue;
    const key = JSON.stringify([calculation.sessionId, calculation.surface, calculation.host, calculation.jobId]);
    if (archivedJobs.has(key) || archivedExecutions.has(calculation.id)) continue;
    const sid = calculation.sessionId ? rootSessionOf(activity.sessionParents, calculation.sessionId) : null;
    const finished = calculation.status === "complete" || calculation.status === "failed" || calculation.status === "cancelled";
    tasks.push({
      id: `calculation:${calculation.id}`, kind: "calculation", title: calculation.title, updatedAt: calculation.updatedAt,
      calculationId: calculation.id, host: calculation.host, jobId: calculation.jobId,
      lane: finished ? "ended" : calculation.status === "queued" ? "upcoming" : "active", status: calculation.status,
      href: sid ? conversationTaskUrl(sid, { calculation: calculation.id }) : "/tasks?type=calculation",
      surface: calculation.surface, ...ownership(sid, calculation.workspace),
    });
  }
  const displayedExecutions = new Set<string>();
  for (const run of sources.records) {
    if (run.sessionId && isWorkflowChild(run.sessionId)) continue;
    if (run.executionId) {
      if (displayedExecutions.has(run.executionId)) continue;
      displayedExecutions.add(run.executionId);
    }
    const sid = run.sessionId ? rootSessionOf(activity.sessionParents, run.sessionId) : null;
    tasks.push({
      id: run.executionId ? `calculation:${run.executionId}` : `record:${run.runId}`, kind: "calculation", title: run.command, runId: run.runId,
      calculationId: run.executionId, host: run.host, jobId: run.jobId,
      lane: "ended", status: run.status === "ok" ? "complete" : "failed", updatedAt: run.ts * 1000 + (run.wallMs ?? 0),
      href: `/tasks?${new URLSearchParams({ view: "records", run: run.runId })}`, surface: run.surface ?? "local", ...ownership(sid, run.workspace),
    });
  }
  return tasks.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || left.id.localeCompare(right.id));
}

export const useTaskStore = create<{ tasks: TaskSummary[]; loading: boolean; stale: boolean }>(() => ({ tasks: [], loading: true, stale: false }));

let refreshFeed: (() => void) | undefined;
export function refreshTasks(): void { refreshFeed?.(); }

export function startTaskFeed(): () => void {
  let sources: TaskSources = { workflows: [], records: [], calculations: [] };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let requested = false;
  let stopped = false;
  let stale = false;
  let slurm: LiveCalculation[] = [];
  const publish = () => useTaskStore.setState({ tasks: summarizeTasks(sources, useRuntimeStore.getState()), stale });
  const unsubscribeRuntime = useRuntimeStore.subscribe((state, previous) => {
    if (state.sessions !== previous.sessions || state.projects !== previous.projects || state.sessionParents !== previous.sessionParents
        || state.permissions !== previous.permissions || state.questions !== previous.questions || state.runningSessions !== previous.runningSessions) publish();
    if ((state.status === "ready" && previous.status !== "ready") || state.workspace !== previous.workspace
        || previous.permissions !== state.permissions || previous.questions !== state.questions) refresh();
  });
  const unsubscribeCalculations = useLiveCalculations.subscribe(({ rows }) => {
    sources = { ...sources, calculations: [...rows, ...slurm] };
    publish();
  });

  const load = async () => {
    running = true;
    const state = useRuntimeStore.getState();
    const client = isGatewayWeb && (state.webUser !== null || signedInAccount() !== null) ? null : getWorkflowClient();
    const workspaces = new Map<string, string>();
    for (const path of [state.workspace, ...state.sessions.map((session) => session.directory)]) {
      if (path) workspaces.set(pathKey(path), path);
    }
    const [workflows, records] = await Promise.allSettled([
      client?.taskSummaries([...workspaces.values()].slice(0, isGatewayWeb ? 32 : undefined)),
      queryRuns({ sinceTs: Math.floor(Date.now() / 1000) - 7 * 86400, limit: 200, includeLive: true }, { strict: true }),
    ]);
    if (stopped) return;
    stale = workflows.status === "rejected" || records.status === "rejected";
    if (workflows.status === "fulfilled" && workflows.value) {
      const unavailable = new Set(workflows.value.unavailableWorkspaces.map(pathKey));
      stale ||= unavailable.size > 0;
      sources.workflows = [
        ...workflows.value.workspaces,
        ...sources.workflows.filter((workspace) => unavailable.has(pathKey(workspace.workspace))),
      ];
    }
    if (!client) sources.workflows = [];
    if (records.status === "fulfilled") {
      sources.records = records.value.rows;
      const outdated = Date.now() - 120_000;
      slurm = (records.value.slurmJobs ?? []).map((job) => ({ ...job, surface: "hpc",
        status: (job.status === "queued" || job.status === "running") && job.updatedAt < outdated ? "unknown" : job.status,
      }));
      sources.calculations = [...useLiveCalculations.getState().rows, ...slurm];
    }
    publish();
    useTaskStore.setState({ loading: false });
    running = false;
    if (requested) {
      requested = false;
      void load();
    } else if (isTauri || isGatewayWeb) timer = setTimeout(() => void load(), 4000);
  };
  function refresh() {
    clearTimeout(timer);
    if (running) requested = true;
    else void load();
  }

  refreshFeed = refresh;
  sources.calculations = useLiveCalculations.getState().rows;
  useTaskStore.setState({ tasks: [], loading: true, stale: false });
  publish();
  refresh();
  return () => {
    stopped = true;
    clearTimeout(timer);
    unsubscribeRuntime();
    unsubscribeCalculations();
    if (refreshFeed === refresh) refreshFeed = undefined;
  };
}
