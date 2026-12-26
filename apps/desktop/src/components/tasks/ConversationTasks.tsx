import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import type { WorkflowDraft } from "@ai4s/sdk";
import { ArrowLeft, ChevronDown, GitBranch, Sparkles, X } from "lucide-react";
import { PANE_HEADER, PANE_ICON_BUTTON, PaneTitlebarInset } from "@/components/inspector/RightPane";
import { WorkflowCanvas } from "@/components/workflow/WorkflowCanvas";
import {
  describeWorkflowNodeSummary,
  formatWorkflowTemplateText,
} from "@/components/workflow/DagPreview";
import { cn } from "@/lib/cn";
import { conversationTaskUrl, foldWorkflowLineage, refreshTasks, type TaskLane, useTaskStore } from "@/lib/tasks";
import { getWorkflowClient } from "@/lib/workflow";
import { workflowNodeTitle } from "@/lib/workflowPresentation";
import { WorkflowStarters } from "@/components/thread/WorkflowStarters";
import type { ExpertPreviewTarget } from "@/components/thread/SubagentPane";
import type { PanelProps } from "@/extensions/registry";
import { TaskCard } from "./TaskCards";
import { WorkflowRunDetails } from "./WorkflowRunDetails";
import { WorkflowDecisionForm } from "./WorkflowTaskDialog";
import type { WorkflowReviewRequest } from "./ConversationWorkflowDialogs";

// eslint-disable-next-line i18next/no-literal-string -- task lane ids are internal enums translated where shown
const conversationLanes = ["attention", "upcoming", "active", "ended"] as const;

export function ConversationTaskTabs({ sessionId, page, subagentCount = 0, onChat, onTasks, onAgents, onFiles, onTrajectory }: {
  sessionId: string;
  page: "chat" | "tasks" | "agents" | "files" | "trajectory";
  subagentCount?: number;
  onChat: () => void;
  onTasks: (lane?: TaskLane) => void;
  onAgents?: () => void;
  onFiles: () => void;
  onTrajectory: () => void;
}) {
  const { t } = useTranslation("pages");
  const counts = useTaskStore(useShallow((state) => {
    const result = { attention: 0, upcoming: 0, active: 0 };
    for (const task of state.tasks) {
      if (task.sessionId === sessionId && task.kind === "workflow" && task.lane !== "ended") result[task.lane]++;
    }
    return result;
  }));
  const tabClass = "min-h-8 rounded-input px-2 text-xs font-medium text-muted hover:bg-surface-2 aria-pressed:bg-accent/10 aria-pressed:text-accent";
  return <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-border px-2 pb-0.5 sm:px-3">
    <div className="flex flex-wrap gap-0.5" role="group" aria-label={t("tasks.conversationViews")}>
      <button type="button" className={tabClass} aria-pressed={page === "chat"} onClick={onChat}>{t("tasks.chat")}</button>
      <button type="button" className={tabClass} aria-pressed={page === "tasks"} onClick={() => onTasks()}>{t("tasks.workflowsTab")}</button>
      {subagentCount > 0 && onAgents && (
        <button type="button" className={tabClass} aria-pressed={page === "agents"} onClick={onAgents}>
          {t("subagents.title", { ns: "session" })} ({subagentCount})
        </button>
      )}
      <button type="button" className={tabClass} aria-pressed={page === "trajectory"} onClick={onTrajectory}>{t("tasks.trajectory")}</button>
      <button type="button" className={tabClass} aria-pressed={page === "files"} onClick={onFiles}>{t("tasks.filesResults")}</button>
    </div>
    <div className="flex flex-wrap gap-0.5">
      {/* eslint-disable-next-line i18next/no-literal-string -- task lane ids are translated below */}
      {(["attention", "upcoming", "active"] as const).filter((lane) => counts[lane] > 0).map((lane) => (
        <button key={lane} type="button" className={tabClass} onClick={() => onTasks(lane)}>
          {t(`tasks.lane.${lane}`)} {counts[lane]}
        </button>
      ))}
    </div>
  </div>;
}

/**
 * Inline review & launch acceptance card for an Agent-proposed workflow draft.
 * Lets the user inspect clean step summaries, toggle the DAG, review Agent-prefilled
 * parameters, and confirm or reject launch directly inside the right sidebar.
 */
function InlineDraftCard({
  draftId,
  workspace,
  sessionId,
}: {
  draftId: string;
  workspace: string;
  sessionId: string;
}) {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const client = useMemo(() => getWorkflowClient(workspace), [workspace]);
  const [draft, setDraft] = useState<WorkflowDraft | null>(null);
  const [showGraph, setShowGraph] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!client) return;
    let active = true;
    void client.inspectPrepared(draftId)
      .then(({ draft: loaded, runId }) => {
        if (!active) return;
        if (runId || loaded.discardedAt !== undefined || loaded.preparedRun?.ownerSessionId !== sessionId) {
          setDraft(null);
          return;
        }
        setDraft(loaded);
      })
      .catch(() => {
        if (active) setDraft(null);
      });
    return () => { active = false; };
  }, [client, draftId, sessionId]);

  if (!client || !draft) return null;
  const mergedDefaults = { ...draft.definition.defaultInputs, ...draft.preparedRun?.inputs };
  const resolvedGoal = formatWorkflowTemplateText(draft.definition.goal, mergedDefaults);
  const selectedNode = draft.definition.nodes.find((node) => node.id === selectedNodeId) ?? draft.definition.nodes[0];

  const submit = async (approved: boolean, values?: Record<string, unknown>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const { draft: latest, runId } = await client.inspectPrepared(draft.id);
      if (latest.preparedRun?.ownerSessionId !== sessionId || latest.discardedAt !== undefined) {
        throw new Error(t("tasks.requestUnavailable"));
      }
      if (runId || approved) {
        const merged = { ...latest.preparedRun?.inputs };
        for (const field of latest.definition.inputsSchema ?? []) delete merged[field.key];
        const run = runId ? { runId } : await client.startPrepared(draft.id, { ...merged, ...values });
        setDraft(null);
        navigate(conversationTaskUrl(sessionId, { run: run.runId }), { replace: true });
      } else {
        await client.discardPrepared(draft.id);
        setDraft(null);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      refreshTasks();
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <section
      aria-label={draft.definition.title}
      className="space-y-2.5 rounded-card border border-accent/40 bg-accent/[0.04] p-3 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
          <Sparkles size={11} />
          {t("tasks.agentProposed")}
        </span>
        <span className="rounded-md bg-warn/15 px-1.5 py-0.5 text-[11px] font-medium text-warn">
          {t("tasks.status.draft")}
        </span>
      </div>
      <div className="space-y-1">
        <h3 className="break-words text-sm font-semibold text-text">{draft.definition.title}</h3>
        {resolvedGoal && <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted">{resolvedGoal}</p>}
      </div>
      <div className="space-y-1 rounded-input border border-border/70 bg-surface/80 p-2">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted">
          <span>{t("tasks.stepsOverview")} ({draft.definition.nodes.length})</span>
          <button
            type="button"
            onClick={() => setShowGraph((open) => !open)}
            aria-expanded={showGraph}
            className="inline-flex items-center gap-1 font-medium text-link hover:underline"
          >
            <GitBranch size={11} />
            <span>{t("tasks.showGraph")}</span>
            <ChevronDown size={11} className={cn("transition-transform", showGraph && "rotate-180")} />
          </button>
        </div>
        <ol className="space-y-1">
          {draft.definition.nodes.map((node, index) => (
            <li key={node.id} className="flex items-baseline gap-1.5 text-[11px] leading-snug text-text">
              <span className="font-mono text-[10px] text-muted">{index + 1}.</span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {workflowNodeTitle(t, node)}
              </span>
              <code className="shrink-0 font-mono text-[10px] text-muted">{node.id}</code>
            </li>
          ))}
        </ol>
        {showGraph && (
          <div className="mt-2 space-y-1.5 border-t border-faint pt-2">
            <WorkflowCanvas
              preview
              definition={draft.definition}
              selectedNode={selectedNode?.id ?? null}
              onSelectNode={setSelectedNodeId}
            />
            {selectedNode && (
              <p className="whitespace-pre-wrap break-words text-xs text-muted">
                {describeWorkflowNodeSummary(selectedNode, t("workflows.joinHint"), mergedDefaults)}
              </p>
            )}
          </div>
        )}
      </div>
      <WorkflowDecisionForm
        key={`${draft.id}:${draft.revision}`}
        busy={busy}
        error={error}
        fields={draft.definition.inputsSchema}
        defaults={mergedDefaults}
        confirm={t("tasks.start")}
        reject={t("tasks.reject")}
        onConfirm={(values) => void submit(true, values)}
        onReject={() => void submit(false)}
      />
    </section>
  );
}

export function ConversationTasks({ onPickStarter, sessionId, conversationTitle, workspace, lane, onLane, canStart, selectedRun, selectedNode, onBack, onReview, onPreviewSession, controls, onClose, onTrajectory, hideHeader = false }: {
  onPickStarter?: PanelProps["onPick"];
  sessionId: string;
  conversationTitle?: string;
  workspace?: string;
  lane?: TaskLane;
  onLane: (lane?: TaskLane) => void;
  canStart: boolean;
  selectedRun?: string | null;
  selectedNode?: string | null;
  onBack?: () => void;
  onReview?: (request: WorkflowReviewRequest) => void;
  onPreviewSession?: (target: ExpertPreviewTarget, siblings: ExpertPreviewTarget[]) => void;
  controls?: ReactNode;
  onClose: () => void;
  onTrajectory?: () => void;
  hideHeader?: boolean;
}) {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const { t: sessionText } = useTranslation("session");
  const starterLabel = sessionText("starters.inConversation");
  const [choosing, setChoosing] = useState(false);
  const tasks = useTaskStore((state) => state.tasks);
  const loading = useTaskStore((state) => state.loading);
  const stale = useTaskStore((state) => state.stale);
  // Right sidebar intentionally focuses strictly on workflows & their node execution state.
  const allWorkflows = tasks.filter((task) => task.sessionId === sessionId && task.kind === "workflow");
  const pendingDrafts = canStart
    ? allWorkflows.filter((task) => task.status === "draft" && task.draftId)
    : [];
  const pendingDraftIds = new Set(pendingDrafts.map((task) => task.id));
  const detailWorkspace = allWorkflows.find((task) => task.runId === selectedRun)?.workspace ?? workspace;
  const laneFiltered = (lane ? allWorkflows.filter((task) => task.lane === lane) : allWorkflows)
    .filter((task) => !pendingDraftIds.has(task.id));
  const workflowRuns = foldWorkflowLineage(laneFiltered.filter((task) => task.runId)).map((entry) => entry.latest);
  const switchableRuns = useMemo(() => {
    const base = allWorkflows.filter((task) => task.runId);
    const ordered = foldWorkflowLineage(base).map((entry) => entry.latest);
    if (selectedRun && !ordered.some((task) => task.runId === selectedRun)) {
      const active = base.find((task) => task.runId === selectedRun);
      if (active) return [active, ...ordered];
    }
    return ordered;
  }, [allWorkflows, selectedRun]);
  const featuredRun = !lane && pendingDrafts.length === 0 && workflowRuns.length === 1
    ? workflowRuns[0]
    : undefined;
  const featuredRunWorkspace = featuredRun?.workspace ?? workspace;
  const extraRuns = featuredRun ? workflowRuns.slice(1) : workflowRuns;
  const recordsUrl = `/tasks?${new URLSearchParams({ view: "records", recordType: "workflow", session: sessionId })}`;
  const title = conversationTitle ? `${t("tasks.workflowsTab")} · ${conversationTitle}` : t("tasks.workflowsTab");
  const laneCounts = Object.fromEntries(
    conversationLanes.map((l) => [l, allWorkflows.filter((task) => task.lane === l).length]),
  ) as Record<TaskLane, number>;
  const nonZeroLanes = conversationLanes.filter((l) => laneCounts[l] > 0 || lane === l);

  return <section className="flex h-full min-w-0 flex-col bg-surface" aria-label={title}>
    {!hideHeader && (
      <header className={PANE_HEADER}>
        <PaneTitlebarInset />
        <GitBranch className="shrink-0 text-muted" size={14} aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>{title}</h2>
        <Link className="shrink-0 rounded-input px-1.5 py-0.5 text-xs text-link hover:bg-surface-2 hover:underline" to={recordsUrl}>
          {t("tasks.records")}
        </Link>
        {controls}
        <button type="button" onClick={onClose} className={PANE_ICON_BUTTON} aria-label={t("tasks.closePanel")}><X size={14} /></button>
      </header>
    )}
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
      {switchableRuns.length > 1 && (
        <div
          role="toolbar"
          aria-label={t("tasks.workflowViewSwitcher")}
          className="flex flex-wrap items-center gap-1.5 rounded-input border border-border/80 bg-bg/60 p-1.5"
        >
          <div className="flex shrink-0 items-center gap-1" role="group" aria-label={t("tasks.workflowViewSwitcher")}>
            <button
              type="button"
              aria-pressed={!selectedRun}
              onClick={() => (onBack ? onBack() : navigate(conversationTaskUrl(sessionId), { replace: true }))}
              className={cn(
                "min-h-7 rounded-input px-2 text-[11px] font-medium transition-colors",
                !selectedRun ? "bg-accent/15 text-accent" : "text-muted hover:bg-surface-2 hover:text-text",
              )}
            >
              {t("tasks.summaryView", { count: switchableRuns.length })}
            </button>
            <button
              type="button"
              aria-pressed={Boolean(selectedRun)}
              onClick={() => {
                const targetRun = selectedRun ?? switchableRuns[0]?.runId;
                if (targetRun) navigate(conversationTaskUrl(sessionId, { run: targetRun }), { replace: true });
              }}
              className={cn(
                "min-h-7 rounded-input px-2 text-[11px] font-medium transition-colors",
                selectedRun ? "bg-accent/15 text-accent" : "text-muted hover:bg-surface-2 hover:text-text",
              )}
            >
              {t("tasks.singleRunView")}
            </button>
          </div>
          <select
            aria-label={t("tasks.selectWorkflowRun")}
            value={selectedRun ?? ""}
            onChange={(event) => {
              const nextRun = event.target.value;
              if (!nextRun) {
                if (onBack) onBack();
                else navigate(conversationTaskUrl(sessionId), { replace: true });
                return;
              }
              navigate(conversationTaskUrl(sessionId, { run: nextRun }), { replace: true });
            }}
            className="h-7 min-w-0 flex-1 rounded-input border border-border bg-surface px-2 text-xs text-text outline-none focus:border-accent"
          >
            <option value="">{t("tasks.allWorkflowRunsOption", { count: switchableRuns.length })}</option>
            {switchableRuns.map((run, index) => (
              <option key={run.id} value={run.runId ?? ""}>
                {`#${index + 1} · ${run.title} (${t(`tasks.status.${run.status}`)})`}
              </option>
            ))}
          </select>
        </div>
      )}

      {selectedRun && detailWorkspace ? <>
        {switchableRuns.length <= 1 && (
          <button type="button" className="flex min-h-7 items-center gap-1.5 text-xs font-medium text-link hover:underline" onClick={onBack}>
            <ArrowLeft size={13} aria-hidden />{t("tasks.backToTasks")}
          </button>
        )}
        <WorkflowRunDetails
          key={JSON.stringify([detailWorkspace, selectedRun])}
          runId={selectedRun}
          workspace={detailWorkspace}
          sessionId={sessionId}
          initialNodeId={selectedNode}
          onReview={onReview}
          onPreviewSession={onPreviewSession}
        />
      </> : <>
        {canStart && onPickStarter && <div>
          <button type="button" aria-expanded={choosing} onClick={() => setChoosing(!choosing)} className="flex min-h-8 items-center gap-2 rounded-input border border-border px-3 py-1.5 text-xs text-accent hover:bg-surface-2"><GitBranch size={13} aria-hidden />{starterLabel}</button>
          {choosing && <WorkflowStarters workspace={workspace} sessionId={sessionId} inConversation onPick={(prompt, example, workflow) => { setChoosing(false); return onPickStarter(prompt, example, workflow); }} />}
        </div>}
        {pendingDrafts.map((task) => {
          const draftWorkspace = task.workspace ?? workspace;
          if (!task.draftId || !draftWorkspace) return null;
          return (
            <InlineDraftCard
              key={task.draftId}
              draftId={task.draftId}
              workspace={draftWorkspace}
              sessionId={sessionId}
            />
          );
        })}

        {allWorkflows.length > 0 && (nonZeroLanes.length > 1 || lane) && (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("tasks.filterStatus")}>
            <button
              type="button"
              aria-pressed={!lane}
              onClick={() => onLane(undefined)}
              className={cn(
                "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                !lane ? "border-accent/40 bg-accent/10 text-accent" : "border-border/80 text-muted hover:bg-surface-2 hover:text-text",
              )}
            >
              {t("tasks.allTypes")} <span className="tabular-nums">{allWorkflows.length}</span>
            </button>
            {nonZeroLanes.map((l) => (
              <button
                key={l}
                type="button"
                aria-pressed={lane === l}
                onClick={() => onLane(lane === l ? undefined : l)}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                  lane === l
                    ? l === "attention" ? "border-warn/40 bg-warn/15 text-warn" : "border-accent/40 bg-accent/10 text-accent"
                    : "border-border/80 text-muted hover:bg-surface-2 hover:text-text",
                )}
              >
                {t(`tasks.lane.${l}`)} <span className="tabular-nums">{laneCounts[l]}</span>
              </button>
            ))}
          </div>
        )}

        {featuredRun?.runId && featuredRunWorkspace && (
          <WorkflowRunDetails
            key={featuredRun.id}
            runId={featuredRun.runId}
            workspace={featuredRunWorkspace}
            sessionId={sessionId}
            onReview={onReview}
            onPreviewSession={onPreviewSession}
            onContinue={() => navigate(conversationTaskUrl(sessionId, { run: featuredRun.runId }), { replace: true })}
          />
        )}

        {extraRuns.length > 0 && (
          <div className="space-y-1.5">
            {featuredRun && (
              <h3 className="px-0.5 text-[11px] font-medium uppercase tracking-wide text-muted">
                {t("tasks.recentRuns")} ({extraRuns.length})
              </h3>
            )}
            <div className="space-y-2">
              {extraRuns.map((task) => <TaskCard task={task} key={task.id} />)}
            </div>
          </div>
        )}

        {!featuredRun && extraRuns.length === 0 && pendingDrafts.length === 0 && (
          <div className="rounded-card border border-dashed border-border bg-bg/50 px-3.5 py-5 text-center">
            <GitBranch size={18} className="mx-auto text-muted/60" aria-hidden />
            <p className="mt-2 text-xs leading-relaxed text-muted">{t(lane && allWorkflows.length ? "tasks.emptyLane" : loading ? "tasks.loading" : stale ? "tasks.stale" : "tasks.noManagedWorkflow")}</p>
            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-3">
              {onTrajectory && !lane && <button type="button" className="text-xs font-medium text-link hover:underline" onClick={onTrajectory}>{t("tasks.trajectory")}</button>}
              {lane && allWorkflows.length > 0 && (
                <button
                  type="button"
                  onClick={() => onLane(undefined)}
                  className="text-xs font-medium text-accent hover:underline"
                >
                  {t("tasks.showAllWorkflows", { count: allWorkflows.length })}
                </button>
              )}
              <Link className="text-xs font-medium text-link hover:underline" to={recordsUrl}>
                {t("tasks.records")}
              </Link>
            </div>
          </div>
        )}
      </>}
    </div>
  </section>;
}
