import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot, CheckCircle2, ChevronDown, CircleDashed, GitBranch, Loader2, PanelRightOpen, RotateCcw, XCircle } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { WorkflowEvent, WorkflowNodeExecution } from "@ai4s/sdk";
import type { ArtifactBlock } from "@ai4s/shared";
import type { WorkflowReviewRequest } from "./ConversationWorkflowDialogs";
import type { ExpertPreviewTarget } from "@/components/thread/SubagentPane";
import { SubagentActivity } from "@/components/thread/SubagentActivity";
import { refToArtifactBlock } from "@/lib/artifacts";
import { cn } from "@/lib/cn";
import { foldWorkflowLineage, refreshTasks, useTaskStore, type TaskSummary } from "@/lib/tasks";
import { getWorkflowClient, newWorkflowRequestId } from "@/lib/workflow";
import { partitionNodeEvents, workflowNodeTitle } from "@/lib/workflowPresentation";

type Step = {
  id: string;
  kind?: string;
  status?: WorkflowNodeExecution["status"];
  error?: string | null;
  sessionId?: string | null;
};

type Review = (request: WorkflowReviewRequest) => void;
type OpenArtifact = (artifact: ArtifactBlock) => void;
type PreviewSession = (target: ExpertPreviewTarget, siblings: ExpertPreviewTarget[]) => void;
type InspectNode = (runId: string, nodeId?: string) => void;

type ControlStatusKey =
  | "tasks.control.workflowRunning"
  | "tasks.control.mainRecovering"
  | "tasks.control.mainWaiting"
  | "tasks.control.mainTakeover"
  | "tasks.control.workflowComplete"
  | "tasks.control.draftReady";

function controlStatusKey(status: TaskSummary["status"]): ControlStatusKey | null {
  switch (status) {
    case "running":
    case "queued":
      return "tasks.control.workflowRunning";
    case "recovery":
      return "tasks.control.mainRecovering";
    case "approval":
    case "question":
      return "tasks.control.mainWaiting";
    case "failed":
      return "tasks.control.mainTakeover";
    case "complete":
      return "tasks.control.workflowComplete";
    case "draft":
      return "tasks.control.draftReady";
    default:
      return null;
  }
}

const activeNodeStatus = (status?: WorkflowNodeExecution["status"]) =>
  status === "preparing" || status === "dispatching" || status === "running";

function Activity({
  task,
  history,
  latest,
  onReview,
  onArtifact,
  onPreviewSession,
  onInspectNode,
}: {
  task: TaskSummary;
  history: TaskSummary[];
  latest: boolean;
  onReview?: Review;
  onArtifact?: OpenArtifact;
  onPreviewSession?: PreviewSession;
  onInspectNode?: InspectNode;
}) {
  const { t } = useTranslation("pages");
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? latest;
  const [detail, setDetail] = useState<{
    steps: Step[];
    partial?: boolean;
    files?: string[];
    sequence?: number;
    revisionId?: string;
  }>();
  const [unavailable, setUnavailable] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [events, setEvents] = useState<WorkflowEvent[]>([]);
  const lastEventSeq = useRef(0);
  const { runId, draftId, workspace, sessionId, status, updatedAt } = task;
  useEffect(() => {
    lastEventSeq.current = 0;
    setEvents([]);
  }, [runId]);
  useEffect(() => {
    if (!open || !workspace || !sessionId) return;
    const client = getWorkflowClient(workspace);
    if (!client) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      if (runId) {
        const run = await client.inspect(runId);
        if (!active || run.ownerSessionId !== sessionId) return;
        const deps = new Set(run.nodes.flatMap(({ node }) => node.dependsOn));
        setDetail({
          sequence: run.sequence,
          revisionId: run.revisionId,
          steps: run.nodes.map(({ node, status: nodeStatus, error, attempts }) => {
            const latestAttempt = attempts[attempts.length - 1];
            return {
              id: node.id,
              kind: node.kind,
              status: nodeStatus,
              error: error ?? latestAttempt?.error,
              sessionId: latestAttempt?.sessionId ?? null,
            };
          }),
          files: [
            ...new Set(
              [...run.nodes]
                .reverse()
                .filter((node) => node.status === "complete")
                .flatMap(({ attempts }) => attempts[attempts.length - 1]?.artifacts?.map((receipt) => receipt.path) ?? []),
            ),
          ],
          partial:
            run.status === "complete" &&
            run.nodes.some(
              (node) => !deps.has(node.node.id) && node.attempts[node.attempts.length - 1]?.outputs?.status === "partial",
            ),
        });
        if (typeof client.events === "function") {
          const incoming = await client.events(runId, lastEventSeq.current).catch(() => []);
          if (active && incoming.length > 0) {
            lastEventSeq.current = incoming[incoming.length - 1].sequence;
            setEvents((prev) => {
              if (!prev.length) return incoming;
              const seen = new Set(prev.map((item) => item.sequence));
              const merged = [...prev];
              for (const item of incoming) {
                if (!seen.has(item.sequence)) merged.push(item);
              }
              return merged;
            });
          }
        }
        if (active && !["complete", "failed", "cancelled"].includes(run.status)) {
          timer = setTimeout(() => void load().catch(() => undefined), 1800);
        }
      } else if (draftId) {
        const { draft } = await client.inspectPrepared(draftId);
        if (!active || draft.preparedRun?.ownerSessionId !== sessionId) return;
        setDetail({ steps: draft.definition.nodes.map((node) => ({ id: node.id, kind: node.kind })) });
      }
      if (active) setUnavailable(false);
    };
    void load().catch(() => {
      if (active) setUnavailable(true);
    });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, runId, draftId, workspace, sessionId, status, updatedAt]);

  const expertSiblings: ExpertPreviewTarget[] = (detail?.steps ?? [])
    .filter((step): step is Step & { sessionId: string } => Boolean(step.sessionId))
    .map((step) => ({
      sessionId: step.sessionId,
      title: workflowNodeTitle(t, step),
      status: step.status,
      runId,
      nodeId: step.id,
    }));

  const canRecoverInline = Boolean(
    onReview && !unavailable && detail && runId && workspace && ["failed", "recovery", "paused"].includes(status),
  );

  const handleRecover = async () => {
    if (!runId || !workspace || recovering) return;
    const client = getWorkflowClient(workspace);
    if (!client) return;
    setRecovering(true);
    setActionError(null);
    try {
      const current = await client.inspect(runId);
      const hasRecovery = current.nodes.some((n) => n.status === "recovery_required");
      try {
        await client.control(
          runId,
          hasRecovery
            ? { kind: "recoverAndContinue", expectedSequence: current.sequence, forceInterrupt: true }
            : { kind: "continueFromFailure", expectedSequence: current.sequence },
        );
      } catch {
        if (typeof client.fork === "function") {
          await client.fork({
            runId: current.runId,
            revisionId: current.revisionId,
            requestId: newWorkflowRequestId(),
            reuseSuccessful: true,
          });
        } else {
          throw new Error(t("tasks.requestUnavailable"));
        }
      }
      refreshTasks();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setRecovering(false);
    }
  };

  const progressPct =
    task.progress && task.progress.total > 0
      ? Math.min(100, Math.round((task.progress.completed / task.progress.total) * 100))
      : null;

  const controlKey = controlStatusKey(status);
  const canOpenInPanel = Boolean(runId && onInspectNode);

  return (
    <article className="min-w-0 rounded-card border border-border bg-surface text-xs">
      {canOpenInPanel ? (
        <div className="flex w-full min-w-0 items-start gap-1 p-2.5">
          <button
            type="button"
            onClick={() => onInspectNode!(runId!)}
            title={t("workflows.openRunInPanel")}
            className="flex min-w-0 flex-1 flex-col gap-1 rounded-input px-1 py-0.5 text-left transition-colors hover:bg-surface-2"
          >
            <div className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <GitBranch size={15} aria-hidden className="shrink-0 text-accent" />
              <span className="min-w-0 flex-1 break-words font-medium text-text">{task.title}</span>
              {history.length > 0 && (
                <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted">
                  {t("tasks.repairedFrom")}
                </span>
              )}
              <span className={status === "failed" ? "text-error" : status === "complete" ? "text-ok" : "text-muted"}>
                {t(`tasks.status.${status}`)}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-input border border-border/80 bg-surface-2/70 px-1.5 py-0.5 text-[11px] font-medium text-link">
                <PanelRightOpen size={11} aria-hidden />
                <span>{t("workflows.openPanel")}</span>
              </span>
            </div>
            {controlKey && (
              <span className="flex items-center gap-1.5 pl-5 text-[11px] text-muted">
                <span
                  aria-hidden
                  className={cn(
                    "h-1.5 w-1.5 shrink-0 rounded-full",
                    status === "failed"
                      ? "bg-error"
                      : status === "complete"
                        ? "bg-ok"
                        : status === "recovery" || status === "approval" || status === "question"
                          ? "bg-warn"
                          : "bg-accent",
                  )}
                />
                <span className="min-w-0 break-words">{t(controlKey)}</span>
              </span>
            )}
          </button>
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? t("tasks.collapseSteps") : t("tasks.expandSteps")}
            title={open ? t("tasks.collapseSteps") : t("tasks.expandSteps")}
            onClick={() => setExpanded(!open)}
            className="mt-0.5 shrink-0 rounded-input p-1 text-muted transition-colors hover:bg-surface-2 hover:text-text"
          >
            <ChevronDown size={14} aria-hidden className={cn("transition-transform", open && "rotate-180")} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
          className="flex w-full min-w-0 flex-wrap items-center gap-2 p-3 text-left"
        >
          <GitBranch size={15} aria-hidden className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1 break-words font-medium text-text">{task.title}</span>
          {history.length > 0 && (
            <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted">
              {t("tasks.repairedFrom")}
            </span>
          )}
          <span className={status === "failed" ? "text-error" : status === "complete" ? "text-ok" : "text-muted"}>
            {t(`tasks.status.${status}`)}
          </span>
          <ChevronDown size={14} aria-hidden className={open ? "rotate-180" : ""} />
        </button>
      )}
      {open && (
        <div className="border-t border-faint px-3 py-2">
          {task.progress && (
            <div className="mb-2 space-y-1">
              <p className="text-muted">{t("tasks.progress", task.progress)}</p>
              {progressPct !== null && (
                <div className="h-1 w-full overflow-hidden rounded-full bg-surface-2">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all duration-300",
                      status === "failed"
                        ? "bg-error"
                        : status === "complete"
                          ? "bg-ok"
                          : status === "recovery" || status === "approval"
                            ? "bg-warn"
                            : "bg-accent",
                    )}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              )}
            </div>
          )}
          {detail && (
            <ol className="space-y-1.5">
              {detail.steps.map((step, index) => {
                const target = step.sessionId
                  ? expertSiblings.find((item) => item.sessionId === step.sessionId)
                  : undefined;
                const openChild =
                  target && onPreviewSession ? () => onPreviewSession(target, expertSiblings) : undefined;
                const { substeps, logs } = runId
                  ? partitionNodeEvents(events.filter((e) => e.nodeId === step.id))
                  : { substeps: [], logs: "" };
                const latestSubstep = substeps.length ? substeps[substeps.length - 1] : undefined;
                return (
                  <li key={step.id}>
                    <div className="flex items-baseline gap-2">
                      <span className="text-muted">{index + 1}.</span>
                      {runId && onInspectNode ? (
                        <button
                          type="button"
                          onClick={() => onInspectNode(runId, step.id)}
                          className="min-w-0 flex-1 break-words text-left text-text transition-colors hover:text-link hover:underline"
                          title={t("workflows.inspectNode")}
                        >
                          {workflowNodeTitle(t, step)}
                        </button>
                      ) : (
                        <span className="min-w-0 flex-1 break-words">{workflowNodeTitle(t, step)}</span>
                      )}
                      {openChild && (
                        <button
                          type="button"
                          onClick={openChild}
                          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-link hover:bg-surface-2 hover:underline"
                          title={t("tasks.inspectSubagent")}
                        >
                          <Bot size={11} aria-hidden />
                          <span>{t("tasks.inspectSubagent")}</span>
                        </button>
                      )}
                      {step.status && (
                        <span
                          className={
                            step.status === "failed"
                              ? "text-error"
                              : step.status === "complete"
                                ? "text-ok"
                                : "text-muted"
                          }
                        >
                          {t(`workflows.status.${step.status}`)}
                        </span>
                      )}
                    </div>
                    {step.sessionId && activeNodeStatus(step.status) && (
                      <div className="mt-0.5 pl-4">
                        <SubagentActivity
                          childId={step.sessionId}
                          onOpen={openChild}
                          openLabel={t("tasks.inspectSubagent")}
                        />
                      </div>
                    )}
                    {(substeps.length > 0 || logs) && (
                      <details
                        open={activeNodeStatus(step.status) || step.status === "failed"}
                        className="mt-1 pl-4 text-[11px]"
                      >
                        <summary className="cursor-pointer select-none text-muted hover:text-text">
                          {substeps.length > 0
                            ? t("workflows.substepsCount", { count: substeps.length })
                            : t("workflows.liveLogs")}
                          {activeNodeStatus(step.status) && latestSubstep ? ` · ${latestSubstep.label}` : ""}
                        </summary>
                        <div className="mt-1 space-y-1 border-l border-border/70 pl-2.5">
                          {substeps.length > 0 && (
                            <ol className="space-y-0.5">
                              {substeps.map((sub, subIdx) => {
                                const isLast = subIdx === substeps.length - 1;
                                const done = step.status === "complete" || !isLast || sub.status === "complete";
                                const failed = step.status === "failed" && isLast && sub.status !== "complete";
                                return (
                                  <li key={sub.sequence} className="flex items-start gap-1.5">
                                    <span className="mt-0.5 shrink-0">
                                      {failed ? (
                                        <XCircle size={11} className="text-error" aria-hidden />
                                      ) : done ? (
                                        <CheckCircle2 size={11} className="text-ok" aria-hidden />
                                      ) : activeNodeStatus(step.status) ? (
                                        <Loader2 size={11} className="animate-spin text-accent" aria-hidden />
                                      ) : (
                                        <CircleDashed size={11} className="text-muted" aria-hidden />
                                      )}
                                    </span>
                                    <span className="min-w-0 flex-1 break-words text-text">
                                      {sub.label}
                                      {sub.detail && (
                                        <span className="ml-1 font-mono text-[10px] text-muted">({sub.detail})</span>
                                      )}
                                    </span>
                                  </li>
                                );
                              })}
                            </ol>
                          )}
                          {logs && (
                            <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all rounded bg-surface-2 p-1.5 font-mono text-[10.5px] leading-relaxed text-muted">
                              {logs}
                            </pre>
                          )}
                        </div>
                      </details>
                    )}
                    {step.error && (
                      <p className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-error">
                        {step.error}
                      </p>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {detail?.partial && <p className="mt-2 text-warn">{t("tasks.partialResult")}</p>}
          {actionError && (
            <p role="alert" className="mt-2 break-words text-error">
              {actionError}
            </p>
          )}
          {onArtifact && !unavailable && !!detail?.files?.length && (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer text-accent">
                {t("tasks.outputFiles", { count: detail.files.length })}
              </summary>
              <div className="mt-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                {detail.files.map((path) => (
                  <button
                    type="button"
                    key={path}
                    title={path}
                    className="max-w-full break-all rounded-input border border-border px-2 py-1 text-left text-accent hover:bg-surface-2"
                    onClick={() => onArtifact({ ...refToArtifactBlock(path), tool: "workflow" })}
                  >
                    {path.split(/[\\/]/).pop()}
                  </button>
                ))}
              </div>
            </details>
          )}
          {history.length > 0 && (
            <details className="mt-2 text-xs text-muted">
              <summary className="cursor-pointer hover:text-text">
                {t("tasks.previousAttempts", { count: history.length })}
              </summary>
              <ul className="mt-1 space-y-1 border-l border-border pl-2.5">
                {history.map((prev) => (
                  <li key={prev.id} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate font-mono">{prev.runId ?? prev.id}</span>
                    <span className={prev.status === "failed" ? "text-error" : "text-muted"}>
                      {t(`tasks.status.${prev.status}`)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {unavailable && <p className="text-warn">{t("tasks.stale")}</p>}
          {(canRecoverInline ||
            (onReview && !unavailable && detail && (draftId || (runId && ["approval", "recovery", "question"].includes(status))))) && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {canRecoverInline && (
                <button
                  type="button"
                  disabled={recovering}
                  onClick={() => void handleRecover()}
                  className="inline-flex items-center gap-1 rounded-input border border-accent/40 bg-accent/10 px-2 py-1 text-accent hover:bg-accent/15 disabled:opacity-50"
                >
                  <RotateCcw size={11} aria-hidden />
                  {t("tasks.recoverAndContinue")}
                </button>
              )}
              {onReview &&
                !unavailable &&
                detail &&
                (draftId || (runId && ["approval", "recovery", "question"].includes(status))) && (
                  <button
                    type="button"
                    className="rounded-input border border-border px-2 py-1 text-accent hover:bg-surface-2"
                    onClick={() => onReview(draftId ? { draftId } : { runId: runId! })}
                  >
                    {t(draftId ? "tasks.reviewDraft" : "tasks.viewBlockers")}
                  </button>
                )}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export function ConversationWorkflowActivity({
  sessionId,
  onReview,
  onArtifact,
  onPreviewSession,
  onInspectNode,
}: {
  sessionId: string;
  onReview?: Review;
  onArtifact?: OpenArtifact;
  onPreviewSession?: PreviewSession;
  onInspectNode?: InspectNode;
}) {
  const { t } = useTranslation("pages");
  const tasks = useTaskStore(
    useShallow((state) => state.tasks.filter((task) => task.kind === "workflow" && task.sessionId === sessionId)),
  );
  const lineages = foldWorkflowLineage(tasks);
  if (!lineages.length) return null;
  return (
    <section aria-label={t("tasks.threadActivity")} className="my-3 w-full min-w-0 space-y-2">
      <h3 className="text-xs font-medium text-muted">{t("tasks.threadActivity")}</h3>
      {lineages.map(({ latest, history }, index) => (
        <Activity
          key={latest.id}
          task={latest}
          history={history}
          latest={index === 0}
          onReview={onReview}
          onArtifact={onArtifact}
          onPreviewSession={onPreviewSession}
          onInspectNode={onInspectNode}
        />
      ))}
    </section>
  );
}
