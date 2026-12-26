import type { WorkflowRunSummary, WorkflowTaskWorkspace } from "@ai4s/sdk";
import type { RunRecord } from "@ai4s/shared";
import { create } from "zustand";
import { projectIdForPath } from "./projectScope";
import { rootSessionOf, useRuntimeStore } from "./runtime";
import { hideRunRecord, queryRuns, useLiveCalculations, type LiveCalculation } from "./runs";
import { isTauri } from "./tauri";
import { isGatewayWeb, signedInAccount } from "./webMode";
import { getWorkflowClient } from "./workflow";
import { pathKey } from "./workspacePath";

const CALCULATION_ARCHIVE_KEY = "kappapilot.calculationArchive.v1";

function loadArchivedCalculations(): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(CALCULATION_ARCHIVE_KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([, value]) => typeof value === "number" && Number.isFinite(value)),
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

function saveArchivedCalculations(map: Record<string, number>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CALCULATION_ARCHIVE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage quota failures */
  }
}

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
  archivedAt?: number | null;
  runId?: string;
  parentRunId?: string | null;
  originMessageId?: string | null;
  draftId?: string;
  workflowSessionIds?: string[];
  calculationId?: string;
  host?: string;
  jobId?: string;
  surface?: RunRecord["surface"];
  progress?: { step: string | null; completed: number; total: number };
}

export { workflowUrl } from "./workflow";

export function conversationTaskUrl(sessionId: string, selection: { run?: string; node?: string; draft?: string; review?: string } = {}): string {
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
  const archivedCalculations = loadArchivedCalculations();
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
      const ownerExists = Boolean(run.ownerSessionId && sessions.has(run.ownerSessionId));
      tasks.push({
        id: `workflow:${run.runId}`, kind: "workflow", title: run.title, runId: run.runId,
        parentRunId: run.parentRunId ?? null,
        originMessageId: run.originMessageId ?? null,
        updatedAt: run.updatedAt,
        archivedAt: run.archivedAt ?? null,
        workflowSessionIds: run.ownerSessionId && state.lane !== "ended" ? run.childSessionIds : undefined,
        href: run.ownerSessionId && ownerExists ? conversationTaskUrl(run.ownerSessionId, {
          run: run.runId, review: state.status === "approval" || state.status === "recovery" || state.status === "question" ? "1" : undefined,
        }) : workflowRecordUrl(run.runId, workspace),
        progress: { step: run.activeStep, completed: run.completedSteps, total: run.totalSteps },
        ...ownership(run.ownerSessionId, workspace), ...state,
      });
    }
    for (const draft of drafts) {
      if (!sessions.has(draft.ownerSessionId)) continue;
      tasks.push({
        id: `draft:${draft.draftId}`, draftId: draft.draftId, kind: "workflow", title: draft.title,
        originMessageId: draft.originMessageId ?? null,
        lane: "upcoming", status: "draft", updatedAt: draft.updatedAt,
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
    const calculationQuery = new URLSearchParams({ type: "calculation" });
    if (sid) calculationQuery.set("session", sid);
    tasks.push({
      id: `calculation:${calculation.id}`, kind: "calculation", title: calculation.title, updatedAt: calculation.updatedAt,
      calculationId: calculation.id, host: calculation.host, jobId: calculation.jobId,
      lane: finished ? "ended" : calculation.status === "queued" ? "upcoming" : "active", status: calculation.status,
      href: `/tasks?${calculationQuery}`,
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
      archivedAt: archivedCalculations[run.runId] ?? null,
      href: `/tasks?${new URLSearchParams({ view: "records", run: run.runId })}`, surface: run.surface ?? "local", ...ownership(sid, run.workspace),
    });
  }
  return tasks.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || left.id.localeCompare(right.id));
}

export interface WorkflowLineageGroup {
  latest: TaskSummary;
  history: TaskSummary[];
}

/**
 * Fold forked workflow runs (linked via `parentRunId`) into one primary entry
 * showing the latest run, keeping superseded parent runs in `history`.
 * Drafts and unrelated runs remain separate entries.
 */
export function foldWorkflowLineage(tasks: readonly TaskSummary[]): WorkflowLineageGroup[] {
  const byRunId = new Map<string, TaskSummary>();
  for (const task of tasks) {
    if (task.runId) byRunId.set(task.runId, task);
  }
  const superseded = new Set<string>();
  for (const task of tasks) {
    if (task.parentRunId && byRunId.has(task.parentRunId)) {
      superseded.add(task.parentRunId);
    }
  }
  const groups: WorkflowLineageGroup[] = [];
  for (const task of tasks) {
    if (task.runId && superseded.has(task.runId)) continue;
    const history: TaskSummary[] = [];
    const seen = new Set<string>(task.runId ? [task.runId] : []);
    let parentId = task.parentRunId ?? null;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byRunId.get(parentId);
      if (!parent) break;
      history.push(parent);
      parentId = parent.parentRunId ?? null;
    }
    groups.push({ latest: task, history });
  }
  return groups;
}

export const useTaskStore = create<{ tasks: TaskSummary[]; loading: boolean; stale: boolean }>(() => ({ tasks: [], loading: true, stale: false }));

let refreshFeed: (() => void) | undefined;
export function refreshTasks(): void { refreshFeed?.(); }

export async function setTaskArchived(task: TaskSummary, archived: boolean): Promise<void> {
  if (task.kind === "workflow" && task.runId) {
    const client = getWorkflowClient(task.workspace ?? undefined);
    if (!client) return;
    await client.archiveRun(task.runId, archived);
    refreshTasks();
    return;
  }
  if (task.kind === "calculation" && task.runId) {
    const map = loadArchivedCalculations();
    if (archived) map[task.runId] = Date.now();
    else delete map[task.runId];
    saveArchivedCalculations(map);
    useTaskStore.setState((state) => ({
      tasks: state.tasks.map((item) =>
        item.id === task.id ? { ...item, archivedAt: archived ? map[task.runId!] : null } : item,
      ),
    }));
  }
}

export async function deleteTask(task: TaskSummary): Promise<void> {
  if (task.kind === "workflow") {
    const client = getWorkflowClient(task.workspace ?? undefined);
    if (!client) return;
    if (task.runId) {
      await client.deleteRun(task.runId, task.lane !== "ended");
    } else if (task.draftId) {
      await client.discardPrepared(task.draftId);
    }
    refreshTasks();
    return;
  }
  if (task.kind === "calculation" && task.runId) {
    await hideRunRecord(task.runId);
    const map = loadArchivedCalculations();
    delete map[task.runId];
    saveArchivedCalculations(map);
    refreshTasks();
  }
}

export async function archiveEndedTasks(tasks: readonly TaskSummary[]): Promise<number> {
  const candidates = tasks.filter(
    (task) => task.lane === "ended" && !task.archivedAt && Boolean(task.runId),
  );
  if (candidates.length === 0) return 0;
  let count = 0;
  const calcMap = loadArchivedCalculations();
  let calcChanged = false;
  for (const task of candidates) {
    if (task.kind === "workflow" && task.runId) {
      const client = getWorkflowClient(task.workspace ?? undefined);
      if (!client) continue;
      await client.archiveRun(task.runId, true);
      count += 1;
    } else if (task.kind === "calculation" && task.runId) {
      calcMap[task.runId] = Date.now();
      calcChanged = true;
      count += 1;
    }
  }
  if (calcChanged) saveArchivedCalculations(calcMap);
  refreshTasks();
  return count;
}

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
    for (const path of [
      state.workspace,
      ...state.projects.map((project) => project.path),
      ...state.sessions.map((session) => session.directory),
    ]) {
      if (path) workspaces.set(pathKey(path), path);
    }
    const [workflows, records] = await Promise.allSettled([
      client?.taskSummaries([...workspaces.values()].slice(0, isGatewayWeb ? 32 : undefined)),
      queryRuns({ sinceTs: Math.floor(Date.now() / 1000) - 90 * 86400, limit: 200, includeLive: true }, { strict: true }),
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
    if (workflows.status === "fulfilled") {
      const runtimeState = useRuntimeStore.getState();
      void import("./workflowSupervisor").then(({ superviseWorkflowTasks }) =>
        superviseWorkflowTasks(useTaskStore.getState().tasks, {
          status: runtimeState.status,
          workflowSettings: runtimeState.workflowSettings,
          hasSession: (sid) => runtimeState.sessionsLoaded && runtimeState.sessions.some((s) => s.id === sid),
          isSessionBusy: (sid) =>
            Boolean(runtimeState.runningSessions[sid] || runtimeState.sendingSessions[sid]),
          sendPrompt: async (text, sid) => {
            await runtimeState.loadHistory(sid);
            return runtimeState.sendPrompt(text, sid);
          },
        }),
      );
    }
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
