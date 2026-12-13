import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { ArrowLeft, ListTodo, X } from "lucide-react";
import { PANE_HEADER, PANE_ICON_BUTTON, PaneTitlebarInset } from "@/components/inspector/RightPane";
import { conversationTaskUrl, type TaskKind, type TaskLane, useTaskStore, workflowUrl } from "@/lib/tasks";
import { TaskCard, TaskLaneButtons, TaskTypeFilter } from "./TaskCards";
import { WorkflowRunDetails } from "./WorkflowRunDetails";
import type { WorkflowReviewRequest } from "./ConversationWorkflowDialogs";

const conversationLanes = ["attention", "upcoming", "active"] as const;

export function ConversationTaskTabs({ sessionId, page, onChat, onTasks, onFiles }: {
  sessionId: string;
  page: "chat" | "tasks" | "files";
  onChat: () => void;
  onTasks: (lane?: TaskLane) => void;
  onFiles: () => void;
}) {
  const { t } = useTranslation("pages");
  const counts = useTaskStore(useShallow((state) => {
    const result = { attention: 0, upcoming: 0, active: 0 };
    for (const task of state.tasks) {
      if (task.sessionId === sessionId && task.lane !== "ended") result[task.lane]++;
    }
    return result;
  }));
  const tabClass = "min-h-8 rounded-input px-2 text-xs font-medium text-muted hover:bg-surface-2 aria-pressed:bg-accent/10 aria-pressed:text-accent";
  return <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-border px-2 pb-0.5 sm:px-3">
    <div className="flex flex-wrap gap-0.5" role="group" aria-label={t("tasks.conversationViews")}>
      <button type="button" className={tabClass} aria-pressed={page === "chat"} onClick={onChat}>{t("tasks.chat")}</button>
      <button type="button" className={tabClass} aria-pressed={page === "tasks"} onClick={() => onTasks()}>{t("tasks.title")}</button>
      <button type="button" className={tabClass} aria-pressed={page === "files"} onClick={onFiles}>{t("tasks.filesResults")}</button>
    </div>
    <div className="flex flex-wrap gap-0.5">
      {conversationLanes.filter((lane) => counts[lane] > 0).map((lane) => (
        <button key={lane} type="button" className={tabClass} onClick={() => onTasks(lane)}>
          {t(`tasks.lane.${lane}`)} {counts[lane]}
        </button>
      ))}
    </div>
  </div>;
}

export function ConversationTasks({ sessionId, conversationTitle, workspace, lane, onLane, canStart, selectedRun, selectedCalculation, onBack, onReview, controls, onClose }: {
  sessionId: string;
  conversationTitle?: string;
  workspace?: string;
  lane?: TaskLane;
  onLane: (lane?: TaskLane) => void;
  canStart: boolean;
  selectedRun?: string | null;
  selectedCalculation?: string | null;
  onBack?: () => void;
  onReview?: (request: WorkflowReviewRequest) => void;
  controls?: ReactNode;
  onClose: () => void;
}) {
  const { t } = useTranslation("pages");
  const [kind, setKind] = useState<TaskKind | "">("");
  const navigate = useNavigate();
  const tasks = useTaskStore((state) => state.tasks);
  const inConversation = tasks.filter((task) => task.sessionId === sessionId && (!kind || task.kind === kind));
  const detailWorkspace = tasks.find((task) => task.sessionId === sessionId && task.runId === selectedRun && task.kind === "workflow")?.workspace ?? workspace;
  const calculation = selectedCalculation ? tasks.find((task) => task.sessionId === sessionId && task.calculationId === selectedCalculation) : undefined;
  const visible = lane ? inConversation.filter((task) => task.lane === lane) : inConversation;
  const onlyRun = kind === "workflow" && visible.length === 1 ? visible[0] : undefined;
  const onlyRunWorkspace = onlyRun?.workspace ?? workspace;
  const recordsUrl = `/tasks?${new URLSearchParams({ view: "records", session: sessionId })}`;
  const title = conversationTitle ? t("tasks.conversationTitle", { name: conversationTitle }) : t("tasks.title");
  return <section className="flex h-full min-w-0 flex-col bg-surface" aria-label={title}>
    <header className={PANE_HEADER}>
      <PaneTitlebarInset />
      <ListTodo className="shrink-0 text-muted" size={14} aria-hidden />
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>{title}</h2>
      {controls}
      <button type="button" onClick={onClose} className={PANE_ICON_BUTTON} aria-label={t("tasks.closePanel")}><X size={14} /></button>
    </header>
    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2.5">
      {((selectedRun && detailWorkspace) || calculation) ? <>
        <button type="button" className="flex min-h-8 items-center gap-1.5 text-xs text-link hover:underline" onClick={onBack}>
          <ArrowLeft size={13} aria-hidden />{t("tasks.backToTasks")}
        </button>
        {selectedRun && detailWorkspace ? <WorkflowRunDetails key={JSON.stringify([detailWorkspace, selectedRun])} runId={selectedRun} workspace={detailWorkspace} sessionId={sessionId} onReview={onReview} />
          : calculation && <section className="space-y-2 rounded-card border border-border px-3 py-2.5">
            <h3 className="break-words font-mono text-sm text-text">{calculation.title}</h3>
            <p className="text-xs text-muted">{t(`tasks.status.${calculation.status}`)}{calculation.host && ` · ${calculation.host}`}{calculation.jobId && ` · ${calculation.jobId}`}</p>
            {calculation.runId && <Link className="text-xs text-link hover:underline" to={calculation.href}>{t("tasks.records")}</Link>}
          </section>}
      </> : <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        {canStart && workspace && <Link className="rounded-input bg-accent px-2.5 py-1.5 font-medium text-accent-fg" to={workflowUrl({ session: sessionId, workspace })}>{t("tasks.startWorkflow")}</Link>}
        <Link className="text-link hover:underline" to={recordsUrl}>{t("tasks.records")}</Link>
      </div>
      <TaskTypeFilter value={kind} onChange={setKind} />
      <TaskLaneButtons tasks={inConversation} lane={lane} onChange={(next) => onLane(lane === next ? undefined : next)} />
      {onlyRun?.runId && onlyRunWorkspace ? <WorkflowRunDetails key={onlyRun.id} runId={onlyRun.runId}
        workspace={onlyRunWorkspace} sessionId={sessionId} onReview={onReview}
        onContinue={() => navigate(conversationTaskUrl(sessionId, { run: onlyRun.runId }), { replace: true })} />
        : visible.length ? visible.map((task) => <TaskCard task={task} key={task.id} />)
        : <p className="py-2 text-sm text-muted">{t("tasks.emptyLane")}</p>}
      </>}
    </div>
  </section>;
}
