import { useDeferredValue, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { cn } from "@/lib/cn";
import { isHostOwnedSession } from "@/lib/autoReview";
import { projectIdForPath } from "@/lib/projectScope";
import { useRuntimeStore } from "@/lib/runtime";
import { taskLanes, useTaskStore, type TaskLane, type TaskSummary } from "@/lib/tasks";
import { pathKey } from "@/lib/workspacePath";
import { TaskCard, TaskLaneButtons, TaskLaneSection, TaskTypeFilter, taskKinds } from "@/components/tasks/TaskCards";
import { WorkflowRunDetails } from "@/components/tasks/WorkflowRunDetails";
import { isTauri } from "@/lib/tauri";
import { isGatewayWeb, signedInAccount } from "@/lib/webMode";
import { RunsView } from "./RunsPage";

const tabClass = "min-h-9 rounded-input px-3 text-xs font-medium text-muted hover:bg-surface-2 aria-pressed:bg-accent/10 aria-pressed:text-accent";

function groupByConversation(tasks: TaskSummary[]) {
  const groups = new Map<string, TaskSummary[]>();
  for (const task of tasks) {
    const key = JSON.stringify([task.projectId, task.sessionId]);
    const group = groups.get(key);
    if (group) group.push(task);
    else groups.set(key, [task]);
  }
  return [...groups.entries()];
}

export function TasksPage() {
  const { t } = useTranslation("pages");
  const [params, setParams] = useSearchParams();
  const [mobileLane, setMobileLane] = useState<TaskLane>();
  const [workflowRecordLimit, setWorkflowRecordLimit] = useState(50);
  const { tasks, loading, stale } = useTaskStore();
  const projects = useRuntimeStore((state) => state.projects);
  const sessions = useRuntimeStore((state) => state.sessions);
  const webReadOnly = useRuntimeStore((state) => state.webReadOnly);
  const project = params.get("project") ?? "";
  const session = params.get("session") ?? "";
  const term = params.get("q") ?? "";
  const search = useDeferredValue(term.trim().toLowerCase());
  const kind = taskKinds.find((value) => value === params.get("type")) ?? "";
  const blockers = params.getAll("blocker");
  const records = params.get("view") === "records";
  const workflowRecords = params.get("recordType") === "workflow";
  const recordRun = records && workflowRecords ? params.get("run") : null;
  const recordWorkspace = recordRun ? params.get("workspace") : null;
  const projectWorkspace = projects.find((entry) => entry.id === project)?.path;
  const conversationOptions = sessions.filter((entry) => !entry.parentId && !isHostOwnedSession(entry)
    && (!project || projectIdForPath(entry.directory, projects) === project));
  const setFilter = (key: string, value: string) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set(key, value);
      else next.delete(key);
      if (["view", "recordType", "project", "session"].includes(key)) {
        next.delete("run");
        next.delete("workspace");
      }
      if (key === "project") next.delete("session");
      return next;
    }, { replace: key === "q" });
  };
  const setKind = (next: string) => setFilter("type", next);
  const filtered = tasks.filter((task) => (!project || task.projectId === project) && (!session || task.sessionId === session)
    && (records || !kind || task.kind === kind)
    && (records || !blockers.length || (!!task.runId && blockers.includes(JSON.stringify([pathKey(task.workspace ?? ""), task.runId]))))
    && (!search || [task.title, task.sessionTitle, task.projectName, task.workspace].some((value) => value?.toLowerCase().includes(search))));
  const workflowRows = records && workflowRecords ? filtered.filter((task) => task.kind === "workflow" && task.runId) : [];
  const recent = Date.now() - 7 * 86_400_000;
  const boardTasks = filtered.filter((task) => task.lane !== "ended" || (task.updatedAt ?? 0) >= recent);
  const currentLane = mobileLane ?? taskLanes.find((lane) => boardTasks.some((task) => task.lane === lane)) ?? "active";

  return <div className="h-full overflow-y-auto bg-bg px-3 py-4 text-text sm:px-5 sm:py-5">
    <div className="mx-auto max-w-[1500px] space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-serif text-xl font-semibold sm:text-2xl">{t("tasks.title")}</h1>
        <div className="flex gap-1 rounded-input border border-border bg-surface p-0.5" role="group" aria-label={t("tasks.title")}>
          <button type="button" className={tabClass} aria-pressed={!records} onClick={() => setFilter("view", "")}>{t("tasks.board")}</button>
          <button type="button" className={tabClass} aria-pressed={records} onClick={() => setFilter("view", "records")}>{t("tasks.records")}</button>
        </div>
      </header>
      {records && <div className="flex flex-wrap gap-1" role="group" aria-label={t("tasks.records")}>
        <button type="button" className={tabClass} aria-pressed={workflowRecords} onClick={() => setFilter("recordType", "workflow")}>{t("tasks.workflowRecords")}</button>
        <button type="button" className={tabClass} aria-pressed={!workflowRecords} onClick={() => setFilter("recordType", "")}>{t("tasks.calculationRecords")}</button>
      </div>}
      {recordRun && recordWorkspace ? <>
        <button type="button" className={tabClass} onClick={() => setFilter("recordType", "workflow")}>{t("tasks.backToTasks")}</button>
        <WorkflowRunDetails key={JSON.stringify([recordRun, recordWorkspace])} runId={recordRun} workspace={recordWorkspace}
          canAttach={isTauri || (isGatewayWeb && !webReadOnly && signedInAccount() === null)} />
      </> : <>
        <div className="flex flex-wrap items-center gap-2">
          {(!records || workflowRecords) && <label className="flex min-w-0 flex-[1_1_12rem] items-center gap-2 rounded-input border border-border bg-surface px-2.5 text-muted focus-within:border-accent">
            <Search size={15} className="shrink-0" aria-hidden />
            <input type="search" className="h-9 w-full min-w-0 bg-transparent text-sm text-text outline-none placeholder:text-muted"
              value={term} onChange={(event) => setFilter("q", event.target.value)} aria-label={t("tasks.search")} placeholder={t("tasks.search")} />
          </label>}
          <select value={project} aria-label={t("tasks.filterProject")} onChange={(event) => setFilter("project", event.target.value)}
            className="h-9 max-w-full rounded-input border border-border bg-surface px-2 text-xs">
            <option value="">{t("tasks.allProjects")}</option>
            {projects.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select>
          <select value={session} aria-label={t("tasks.filterConversation")} onChange={(event) => setFilter("session", event.target.value)}
            className="h-9 max-w-full rounded-input border border-border bg-surface px-2 text-xs">
            <option value="">{t("tasks.allConversations")}</option>
            {session && !conversationOptions.some((entry) => entry.id === session) && <option value={session}>{session}</option>}
            {conversationOptions.map((entry) => <option key={entry.id} value={entry.id}>{entry.title || entry.id}</option>)}
          </select>
        </div>
        {records && !workflowRecords ? <RunsView key={JSON.stringify([session, projectWorkspace])} sessionId={session || undefined} workspace={projectWorkspace} /> : <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!records && <TaskTypeFilter value={kind} onChange={setKind} />}
          <div className="flex flex-wrap gap-1.5">
            {session && <button type="button" className="rounded-input border border-border px-2 py-1.5 text-xs" onClick={() => setFilter("session", "")}>
              {t("tasks.clearConversation", { name: sessions.find((item) => item.id === session)?.title ?? session })}
            </button>}
            {blockers.length > 0 && !records && <button type="button" className="rounded-input border border-warn/30 bg-warn/10 px-2 py-1.5 text-xs text-warn" onClick={() => setFilter("blocker", "")}>
              {t("tasks.clearBlockers")}
            </button>}
          </div>
        </div>
        {stale && <p role="status" className="rounded-input bg-warn/10 px-3 py-2 text-xs text-warn">{t("tasks.stale")}</p>}
        {loading && tasks.length === 0 ? <p role="status" className="text-sm text-muted">{t("tasks.loading")}</p> : records ? <div className="space-y-2">
          {workflowRows.slice(0, workflowRecordLimit).map((task) => <TaskCard key={task.id} task={task} showOwner />)}
          {workflowRows.length === 0 && <p className="text-sm text-muted">{t("tasks.emptyLane")}</p>}
          {workflowRows.length > workflowRecordLimit && <button type="button" className={tabClass} onClick={() => setWorkflowRecordLimit((limit) => limit + 50)}>{t("tasks.moreRecords")}</button>}
        </div> : <>
          <div className="sm:hidden"><TaskLaneButtons tasks={boardTasks} lane={currentLane} onChange={setMobileLane} /></div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 min-[1100px]:grid-cols-4">
            {taskLanes.map((lane) => {
              const rows = boardTasks.filter((task) => task.lane === lane);
              return <div className={cn("min-w-0", lane !== currentLane && "hidden sm:block")} key={lane}>
                <TaskLaneSection lane={lane} tasks={rows}>
                  <div className="space-y-3">
                    {groupByConversation(rows).map(([id, group]) => {
                      const owner = group[0];
                      if (!owner) return null;
                      const title = owner.sessionTitle ?? owner.sessionId ?? t("tasks.unassigned");
                      return <div key={id} className="min-w-0 space-y-1.5">
                        <div className="px-1">
                          <p className="truncate text-[11px] text-muted">{owner.projectName ?? t("tasks.workspace")}</p>
                          {owner.sessionId ? <button type="button" className="block max-w-full truncate text-left text-xs font-semibold hover:underline"
                            onClick={() => setFilter("session", owner.sessionId ?? "")}>{title}</button> : <p className="truncate text-xs font-semibold">{title}</p>}
                        </div>
                        {group.map((task) => <TaskCard key={task.id} task={task} />)}
                      </div>;
                    })}
                    {lane === "ended" && <Link className="px-1 text-xs text-link hover:underline" to="/tasks?view=records">{t("tasks.records")}</Link>}
                  </div>
                </TaskLaneSection>
              </div>;
            })}
          </div>
        </>}
        </>}
      </>}
    </div>
  </div>;
}
