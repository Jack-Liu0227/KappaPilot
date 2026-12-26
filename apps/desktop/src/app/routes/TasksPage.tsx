import { useDeferredValue, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Archive, Search, Trash2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { isHostOwnedSession } from "@/lib/autoReview";
import { projectIdForPath } from "@/lib/projectScope";
import { useRuntimeStore } from "@/lib/runtime";
import {
  archiveEndedTasks,
  deleteTask,
  setTaskArchived,
  taskLanes,
  useTaskStore,
  type TaskLane,
  type TaskSummary,
} from "@/lib/tasks";
import { toast } from "@/lib/toast";
import { pathKey } from "@/lib/workspacePath";
import { TaskCalendarFilter, toLocalDateKey, type TaskDateRange } from "@/components/tasks/TaskCalendarFilter";
import { TaskCard, TaskLaneButtons, TaskLaneSection, TaskTypeFilter, taskKinds } from "@/components/tasks/TaskCards";
import { WorkflowRunDetails } from "@/components/tasks/WorkflowRunDetails";
import { isTauri } from "@/lib/tauri";
import { isGatewayWeb, signedInAccount } from "@/lib/webMode";
import { RunsView } from "./RunsPage";

const tabClass =
  "min-h-9 rounded-input px-3 text-xs font-medium text-muted hover:bg-surface-2 aria-pressed:bg-accent/10 aria-pressed:text-accent";

type ArchiveView = "active" | "archived" | "all";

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
  const [confirmDeleteArchived, setConfirmDeleteArchived] = useState(false);
  const [confirmDeleteSelected, setConfirmDeleteSelected] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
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
  const archiveView: ArchiveView =
    params.get("archive") === "archived"
      ? "archived"
      : params.get("archive") === "all"
        ? "all"
        : "active";
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "") ? (params.get("date") ?? "") : "";
  const dateRange: TaskDateRange =
    params.get("range") === "30d" ? "30d" : params.get("range") === "all" ? "all" : "7d";
  const recordRun = records && workflowRecords ? params.get("run") : null;
  const projectWorkspace = projects.find((entry) => entry.id === project)?.path;
  const recordWorkspace = recordRun
    ? (params.get("workspace") ?? tasks.find((task) => task.runId === recordRun)?.workspace ?? projectWorkspace ?? null)
    : null;
  const canManageTasks = !webReadOnly && signedInAccount() === null;
  const conversationOptions = sessions.filter(
    (entry) =>
      !entry.parentId &&
      !isHostOwnedSession(entry) &&
      (!project || projectIdForPath(entry.directory, projects) === project),
  );

  const setFilter = (key: string, value: string) => {
    setConfirmDeleteArchived(false);
    setConfirmDeleteSelected(false);
    setSelectedIds([]);
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set(key, value);
        else next.delete(key);
        if (["view", "recordType", "project", "session"].includes(key)) {
          next.delete("run");
          next.delete("workspace");
        }
        if (key === "project") next.delete("session");
        return next;
      },
      { replace: key === "q" },
    );
  };
  const setKind = (next: string) => setFilter("type", next);
  const handleSelectDate = (date: string) => setFilter("date", date);
  const handleSelectRange = (nextRange: TaskDateRange) => setFilter("range", nextRange === "7d" ? "" : nextRange);

  const scoped = tasks.filter(
    (task) =>
      (!project || task.projectId === project) &&
      (!session || task.sessionId === session) &&
      (records || !kind || task.kind === kind) &&
      (records ||
        !blockers.length ||
        (!!task.runId && blockers.includes(JSON.stringify([pathKey(task.workspace ?? ""), task.runId])))) &&
      (!search ||
        [task.title, task.sessionTitle, task.projectName, task.workspace].some((value) =>
          value?.toLowerCase().includes(search),
        )),
  );

  const activeCount = scoped.filter((task) => !task.archivedAt).length;
  const archivedCount = scoped.filter((task) => Boolean(task.archivedAt)).length;
  const calendarTasks = scoped.filter((task) =>
    archiveView === "active" ? !task.archivedAt : archiveView === "archived" ? Boolean(task.archivedAt) : true,
  );
  const filtered = calendarTasks.filter(
    (task) => !selectedDate || (Boolean(task.updatedAt) && toLocalDateKey(task.updatedAt!) === selectedDate),
  );
  const workflowRows = records && workflowRecords ? filtered.filter((task) => task.kind === "workflow" && task.runId) : [];

  const cutoffMs =
    dateRange === "all" || selectedDate || archiveView === "archived"
      ? 0
      : Date.now() - (dateRange === "30d" ? 30 : 7) * 86_400_000;
  const boardTasks = filtered.filter((task) => cutoffMs === 0 || task.lane !== "ended" || (task.updatedAt ?? 0) >= cutoffMs);
  const currentLane = mobileLane ?? taskLanes.find((lane) => boardTasks.some((task) => task.lane === lane)) ?? "active";

  const archivableEnded = boardTasks.filter(
    (task) => task.lane === "ended" && !task.archivedAt && Boolean(task.runId) && (task.kind === "workflow" || task.kind === "calculation"),
  );
  const deletableArchived = filtered.filter(
    (task) => Boolean(task.archivedAt) && Boolean(task.runId || task.draftId),
  );
  const visibleSelectable = (records && workflowRecords ? workflowRows : boardTasks).filter(
    (task) => Boolean(task.runId || task.draftId || (task.kind === "conversation" && task.sessionId)),
  );
  const visibleIds = new Set(visibleSelectable.map((task) => task.id));
  const selectedTasks = visibleSelectable.filter((task) => selectedIds.includes(task.id));
  const allVisibleSelected = visibleSelectable.length > 0 && selectedTasks.length === visibleSelectable.length;
  const archivableSelected = selectedTasks.filter(
    (task) => !task.archivedAt && (Boolean(task.runId) || (task.kind === "conversation" && Boolean(task.sessionId))),
  );
  const restorableSelected = selectedTasks.filter(
    (task) => Boolean(task.archivedAt) && Boolean(task.runId),
  );

  const toggleSelectTask = (id: string, checked: boolean) => {
    setConfirmDeleteSelected(false);
    setSelectedIds((prev) =>
      checked
        ? [...new Set([...prev.filter((item) => visibleIds.has(item)), id])]
        : prev.filter((item) => item !== id && visibleIds.has(item)),
    );
  };

  const toggleSelectAllTasks = () => {
    setConfirmDeleteSelected(false);
    setSelectedIds(allVisibleSelected ? [] : visibleSelectable.map((task) => task.id));
  };

  const handleBatchArchiveSelected = async (archived: boolean) => {
    const targets = archived ? archivableSelected : restorableSelected;
    if (batchBusy || targets.length === 0) return;
    setBatchBusy(true);
    try {
      let count = 0;
      for (const task of targets) {
        if (task.kind === "conversation" && task.sessionId) {
          if (await useRuntimeStore.getState().setSessionArchived(task.sessionId, archived)) count += 1;
        } else {
          await setTaskArchived(task, archived);
          count += 1;
        }
      }
      setSelectedIds([]);
      toast.success(t(archived ? "tasks.archivedSelectedToast" : "tasks.unarchivedSelectedToast", { count }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDeleteSelected = async () => {
    if (batchBusy || selectedTasks.length === 0) return;
    setBatchBusy(true);
    try {
      let count = 0;
      for (const task of selectedTasks) {
        if (task.kind === "conversation" && task.sessionId) {
          await useRuntimeStore.getState().deleteSession(task.sessionId);
          count += 1;
        } else {
          await deleteTask(task);
          count += 1;
        }
      }
      setSelectedIds([]);
      setConfirmDeleteSelected(false);
      toast.success(t("tasks.deletedSelectedToast", { count }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleArchiveTask = async (task: TaskSummary, archived: boolean) => {
    try {
      await setTaskArchived(task, archived);
      toast.success(t(archived ? "tasks.archivedToast" : "tasks.unarchivedToast"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteTask = async (task: TaskSummary) => {
    try {
      if (task.kind === "conversation" && task.sessionId) {
        await useRuntimeStore.getState().deleteSession(task.sessionId);
      } else {
        await deleteTask(task);
      }
      toast.success(t("tasks.deletedToast"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleArchiveEnded = async () => {
    if (batchBusy || archivableEnded.length === 0) return;
    setBatchBusy(true);
    try {
      const count = await archiveEndedTasks(archivableEnded);
      toast.success(t("tasks.archivedEndedToast", { count }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleDeleteArchived = async () => {
    if (batchBusy || deletableArchived.length === 0) return;
    setBatchBusy(true);
    try {
      let deleted = 0;
      for (const task of deletableArchived) {
        await deleteTask(task);
        deleted += 1;
      }
      setConfirmDeleteArchived(false);
      toast.success(t("tasks.deletedArchivedToast", { count: deleted }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-bg px-3 py-4 text-text sm:px-5 sm:py-5">
      <div className="mx-auto max-w-[1500px] space-y-3">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="font-serif text-xl font-semibold sm:text-2xl">{t("tasks.title")}</h1>
          <div className="flex flex-wrap items-center gap-2">
            {(!records || workflowRecords) && (
              <div
                className="flex gap-1 rounded-input border border-border bg-surface p-0.5"
                role="group"
                aria-label={t("tasks.archiveFilterLabel")}
              >
                <button
                  type="button"
                  className={tabClass}
                  aria-pressed={archiveView === "active"}
                  onClick={() => setFilter("archive", "")}
                >
                  {t("tasks.archiveActive")} <span className="tabular-nums opacity-75">{activeCount}</span>
                </button>
                <button
                  type="button"
                  className={tabClass}
                  aria-pressed={archiveView === "archived"}
                  onClick={() => setFilter("archive", "archived")}
                >
                  {t("tasks.archiveArchived")} <span className="tabular-nums opacity-75">{archivedCount}</span>
                </button>
                <button
                  type="button"
                  className={tabClass}
                  aria-pressed={archiveView === "all"}
                  onClick={() => setFilter("archive", "all")}
                >
                  {t("tasks.archiveAll")} <span className="tabular-nums opacity-75">{scoped.length}</span>
                </button>
              </div>
            )}
            <div className="flex gap-1 rounded-input border border-border bg-surface p-0.5" role="group" aria-label={t("tasks.title")}>
              <button type="button" className={tabClass} aria-pressed={!records} onClick={() => setFilter("view", "")}>
                {t("tasks.board")}
              </button>
              <button type="button" className={tabClass} aria-pressed={records} onClick={() => setFilter("view", "records")}>
                {t("tasks.records")}
              </button>
            </div>
          </div>
        </header>

        {records && (
          <div className="flex flex-wrap gap-1" role="group" aria-label={t("tasks.records")}>
            <button type="button" className={tabClass} aria-pressed={workflowRecords} onClick={() => setFilter("recordType", "workflow")}>
              {t("tasks.workflowRecords")}
            </button>
            <button type="button" className={tabClass} aria-pressed={!workflowRecords} onClick={() => setFilter("recordType", "")}>
              {t("tasks.calculationRecords")}
            </button>
          </div>
        )}

        {recordRun && recordWorkspace ? (
          <>
            <button type="button" className={tabClass} onClick={() => setFilter("recordType", "workflow")}>
              {t("tasks.backToTasks")}
            </button>
            <WorkflowRunDetails
              key={JSON.stringify([recordRun, recordWorkspace])}
              runId={recordRun}
              workspace={recordWorkspace}
              canAttach={isTauri || (isGatewayWeb && !webReadOnly && signedInAccount() === null)}
            />
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {(!records || workflowRecords) && (
                <label className="flex min-w-0 flex-[1_1_12rem] items-center gap-2 rounded-input border border-border bg-surface px-2.5 text-muted focus-within:border-accent">
                  <Search size={15} className="shrink-0" aria-hidden />
                  <input
                    type="search"
                    className="h-9 w-full min-w-0 bg-transparent text-sm text-text outline-none placeholder:text-muted"
                    value={term}
                    onChange={(event) => setFilter("q", event.target.value)}
                    aria-label={t("tasks.search")}
                    placeholder={t("tasks.search")}
                  />
                </label>
              )}
              <select
                value={project}
                aria-label={t("tasks.filterProject")}
                onChange={(event) => setFilter("project", event.target.value)}
                className="h-9 min-w-0 max-w-full rounded-input border border-border bg-surface px-2 text-xs sm:max-w-[14rem]"
              >
                <option value="">{t("tasks.allProjects")}</option>
                {projects.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <select
                value={session}
                aria-label={t("tasks.filterConversation")}
                onChange={(event) => setFilter("session", event.target.value)}
                className="h-9 min-w-0 max-w-full flex-[1_1_10rem] rounded-input border border-border bg-surface px-2 text-xs sm:flex-initial sm:max-w-[16rem]"
              >
                <option value="">{t("tasks.allConversations")}</option>
                {session && !conversationOptions.some((entry) => entry.id === session) && (
                  <option value={session}>{session}</option>
                )}
                {conversationOptions.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.title || entry.id}
                  </option>
                ))}
              </select>
              {(!records || workflowRecords) && (
                <TaskCalendarFilter
                  tasks={calendarTasks}
                  selectedDate={selectedDate}
                  range={dateRange}
                  onSelectDate={handleSelectDate}
                  onSelectRange={handleSelectRange}
                />
              )}
            </div>

            {records && !workflowRecords ? (
              <RunsView
                key={JSON.stringify([session, projectWorkspace])}
                sessionId={session || undefined}
                workspace={projectWorkspace}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {!records && <TaskTypeFilter value={kind} onChange={setKind} />}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canManageTasks && visibleSelectable.length > 0 && (
                      <button
                        type="button"
                        disabled={batchBusy}
                        onClick={toggleSelectAllTasks}
                        className="inline-flex items-center gap-1 rounded-input border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text hover:bg-surface-2 disabled:opacity-50"
                      >
                        <span>
                          {t(allVisibleSelected ? "tasks.clearSelection" : "tasks.selectAll", {
                            count: allVisibleSelected ? selectedTasks.length : visibleSelectable.length,
                          })}
                        </span>
                      </button>
                    )}
                    {canManageTasks && archivableSelected.length > 0 && (
                      <button
                        type="button"
                        disabled={batchBusy}
                        onClick={() => void handleBatchArchiveSelected(true)}
                        className="inline-flex items-center gap-1 rounded-input border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text hover:bg-surface-2 disabled:opacity-50"
                      >
                        <Archive size={13} aria-hidden />
                        <span>{t("tasks.archiveSelected", { count: archivableSelected.length })}</span>
                      </button>
                    )}
                    {canManageTasks && restorableSelected.length > 0 && (
                      <button
                        type="button"
                        disabled={batchBusy}
                        onClick={() => void handleBatchArchiveSelected(false)}
                        className="inline-flex items-center gap-1 rounded-input border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text hover:bg-surface-2 disabled:opacity-50"
                      >
                        <span>{t("tasks.unarchiveSelected", { count: restorableSelected.length })}</span>
                      </button>
                    )}
                    {canManageTasks && selectedTasks.length > 0 && (
                      confirmDeleteSelected ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => void handleBatchDeleteSelected()}
                            className="rounded-input bg-error/10 px-2.5 py-1.5 text-xs font-medium text-error hover:bg-error/20 disabled:opacity-50"
                          >
                            {t("tasks.confirmDelete")}
                          </button>
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => setConfirmDeleteSelected(false)}
                            className="rounded-input border border-border px-2 py-1.5 text-xs text-muted hover:bg-surface-2"
                          >
                            {t("tasks.cancel")}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => setConfirmDeleteSelected(true)}
                          className="inline-flex items-center gap-1 rounded-input border border-error/30 bg-error/10 px-2.5 py-1.5 text-xs font-medium text-error hover:bg-error/20 disabled:opacity-50"
                        >
                          <Trash2 size={13} aria-hidden />
                          <span>{t("tasks.deleteSelected", { count: selectedTasks.length })}</span>
                        </button>
                      )
                    )}
                    {canManageTasks && !records && archiveView === "active" && archivableEnded.length > 0 && (
                      <button
                        type="button"
                        disabled={batchBusy}
                        onClick={() => void handleArchiveEnded()}
                        className="inline-flex items-center gap-1 rounded-input border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text hover:bg-surface-2 disabled:opacity-50"
                      >
                        <Archive size={13} aria-hidden />
                        <span>{t("tasks.archiveEnded", { count: archivableEnded.length })}</span>
                      </button>
                    )}
                    {canManageTasks && archiveView === "archived" && deletableArchived.length > 0 && (
                      confirmDeleteArchived ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => void handleDeleteArchived()}
                            className="rounded-input bg-error/10 px-2.5 py-1.5 text-xs font-medium text-error hover:bg-error/20 disabled:opacity-50"
                          >
                            {t("tasks.confirmDelete")}
                          </button>
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => setConfirmDeleteArchived(false)}
                            className="rounded-input border border-border px-2 py-1.5 text-xs text-muted hover:bg-surface-2"
                          >
                            {t("tasks.cancel")}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => setConfirmDeleteArchived(true)}
                          className="inline-flex items-center gap-1 rounded-input border border-error/30 bg-error/10 px-2.5 py-1.5 text-xs font-medium text-error hover:bg-error/20 disabled:opacity-50"
                        >
                          <Trash2 size={13} aria-hidden />
                          <span>{t("tasks.deleteArchived", { count: deletableArchived.length })}</span>
                        </button>
                      )
                    )}
                    {session && (
                      <button
                        type="button"
                        className="rounded-input border border-border px-2 py-1.5 text-xs"
                        onClick={() => setFilter("session", "")}
                      >
                        {t("tasks.clearConversation", {
                          name: sessions.find((item) => item.id === session)?.title ?? session,
                        })}
                      </button>
                    )}
                    {blockers.length > 0 && !records && (
                      <button
                        type="button"
                        className="rounded-input border border-warn/30 bg-warn/10 px-2 py-1.5 text-xs text-warn"
                        onClick={() => setFilter("blocker", "")}
                      >
                        {t("tasks.clearBlockers")}
                      </button>
                    )}
                  </div>
                </div>

                {stale && (
                  <p role="status" className="rounded-input bg-warn/10 px-3 py-2 text-xs text-warn">
                    {t("tasks.stale")}
                  </p>
                )}

                {loading && tasks.length === 0 ? (
                  <p role="status" className="text-sm text-muted">
                    {t("tasks.loading")}
                  </p>
                ) : records ? (
                  <div className="space-y-2">
                    {workflowRows.slice(0, workflowRecordLimit).map((task) => (
                      <TaskCard
                        key={task.id}
                        task={task}
                        showOwner
                        canManage={canManageTasks}
                        selectable={canManageTasks && visibleIds.has(task.id)}
                        selected={selectedIds.includes(task.id)}
                        onSelectChange={(checked) => toggleSelectTask(task.id, checked)}
                        onArchive={handleArchiveTask}
                        onDelete={handleDeleteTask}
                      />
                    ))}
                    {workflowRows.length === 0 && <p className="text-sm text-muted">{t("tasks.emptyLane")}</p>}
                    {workflowRows.length > workflowRecordLimit && (
                      <button
                        type="button"
                        className={tabClass}
                        onClick={() => setWorkflowRecordLimit((limit) => limit + 50)}
                      >
                        {t("tasks.moreRecords")}
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="sm:hidden">
                      <TaskLaneButtons tasks={boardTasks} lane={currentLane} onChange={setMobileLane} />
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 min-[1100px]:grid-cols-4">
                      {taskLanes.map((lane) => {
                        const rows = boardTasks.filter((task) => task.lane === lane);
                        return (
                          <div className={cn("min-w-0", lane !== currentLane && "hidden sm:block")} key={lane}>
                            <TaskLaneSection lane={lane} tasks={rows}>
                              <div className="space-y-3">
                                {groupByConversation(rows).map(([id, group]) => {
                                  const owner = group[0];
                                  if (!owner) return null;
                                  const title = owner.sessionTitle ?? owner.sessionId ?? t("tasks.unassigned");
                                  return (
                                    <div key={id} className="min-w-0 space-y-1.5">
                                      <div className="px-1">
                                        <p className="truncate text-[11px] text-muted">{owner.projectName ?? t("tasks.workspace")}</p>
                                        {owner.sessionId ? (
                                          <button
                                            type="button"
                                            className="block max-w-full truncate text-left text-xs font-semibold hover:underline"
                                            onClick={() => setFilter("session", owner.sessionId ?? "")}
                                          >
                                            {title}
                                          </button>
                                        ) : (
                                          <p className="truncate text-xs font-semibold">{title}</p>
                                        )}
                                      </div>
                                      {group.map((task) => (
                                        <TaskCard
                                          key={task.id}
                                          task={task}
                                          canManage={canManageTasks}
                                          selectable={canManageTasks && visibleIds.has(task.id)}
                                          selected={selectedIds.includes(task.id)}
                                          onSelectChange={(checked) => toggleSelectTask(task.id, checked)}
                                          onArchive={handleArchiveTask}
                                          onDelete={handleDeleteTask}
                                        />
                                      ))}
                                    </div>
                                  );
                                })}
                                {lane === "ended" && (
                                  <Link className="px-1 text-xs text-link hover:underline" to="/tasks?view=records">
                                    {t("tasks.records")}
                                  </Link>
                                )}
                              </div>
                            </TaskLaneSection>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
