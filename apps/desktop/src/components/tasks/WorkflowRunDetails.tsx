import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { WorkflowControl, WorkflowEvent, WorkflowNodeExecution, WorkflowSnapshot } from "@ai4s/sdk";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Circle,
  Loader2,
  RotateCcw,
  SkipForward,
  XCircle,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  describeWorkflowNodeSummary,
  formatWorkflowTemplateText,
} from "@/components/workflow/DagPreview";
import { WorkflowCanvas } from "@/components/workflow/WorkflowCanvas";
import { cn } from "@/lib/cn";
import { extOf, extToKind } from "@/lib/artifacts";
import { useRuntimeStore } from "@/lib/runtime";
import { conversationTaskUrl, refreshTasks, useTaskStore, workflowUrl } from "@/lib/tasks";
import { downloadWorkflowJson, getWorkflowClient, newWorkflowRequestId } from "@/lib/workflow";
import { scopeBuiltinOutputs } from "@/lib/workflowOutputPaths";
import { workflowNodeTitle } from "@/lib/workflowPresentation";
import { currentApproval, latestAttempt, type WorkflowReviewRequest } from "./ConversationWorkflowDialogs";
import { workflowButton, workflowPrimary } from "./WorkflowTaskDialog";
import { WorkflowConversationPicker } from "./WorkflowConversationPicker";
import type { ExpertPreviewTarget } from "@/components/thread/SubagentPane";

const dialogScope = "pane";
const retryableStatus = (status: WorkflowNodeExecution["status"]) =>
  status === "failed" || status === "blocked" || status === "interrupted";
const activeNodeStatus = (status: WorkflowNodeExecution["status"]) =>
  status === "preparing" || status === "dispatching" || status === "running";

function statusToneBadge(status: WorkflowSnapshot["status"] | WorkflowNodeExecution["status"]): string {
  if (status === "complete") return "bg-ok/15 text-ok";
  if (status === "running" || status === "preparing" || status === "dispatching") return "bg-accent/15 text-accent";
  if (status === "awaiting_approval" || status === "recovery_required") return "bg-warn/15 text-warn";
  if (status === "failed" || status === "blocked" || status === "interrupted") return "bg-error/15 text-error";
  return "bg-surface-2 text-muted";
}

function NodeStatusIcon({ status }: { status: WorkflowNodeExecution["status"] }) {
  if (status === "complete") return <CheckCircle2 size={14} className="shrink-0 text-ok" aria-hidden />;
  if (activeNodeStatus(status)) return <Loader2 size={14} className="shrink-0 animate-spin text-accent" aria-hidden />;
  if (status === "awaiting_approval" || status === "recovery_required") {
    return <AlertTriangle size={14} className="shrink-0 text-warn" aria-hidden />;
  }
  if (status === "failed" || status === "blocked" || status === "interrupted") {
    return <XCircle size={14} className="shrink-0 text-error" aria-hidden />;
  }
  if (status === "skipped") return <SkipForward size={14} className="shrink-0 text-muted" aria-hidden />;
  return <Circle size={13} className="shrink-0 text-muted/60" aria-hidden />;
}

export function WorkflowRunDetails({ runId, workspace, sessionId, initialNodeId, onReview, onContinue, onPreviewSession, canAttach }: {
  runId: string;
  workspace: string;
  sessionId?: string;
  initialNodeId?: string | null;
  onReview?: (request: WorkflowReviewRequest) => void;
  onContinue?: () => void;
  onPreviewSession?: (target: ExpertPreviewTarget, siblings: ExpertPreviewTarget[]) => void;
  canAttach?: boolean;
}) {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const client = useMemo(() => getWorkflowClient(workspace), [workspace]);
  const [run, setRun] = useState<WorkflowSnapshot | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialNodeId ?? null);
  const [events, setEvents] = useState<WorkflowEvent[] | null>(null);
  const lastEventSeq = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [acknowledgeNode, setAcknowledgeNode] = useState<string | null>(null);
  const [attach, setAttach] = useState(false);
  const questions = useRuntimeStore((state) => state.questions);
  const taskSyncKey = useTaskStore((state) => {
    const summary = state.tasks.find((task) => task.runId === runId && task.kind === "workflow");
    return summary ? `${summary.status}:${summary.updatedAt ?? 0}:${summary.progress?.completed ?? 0}` : "";
  });
  const action = useRef(false);
  const startRequestId = useRef<string | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const graph = useMemo(() => ({ nodes: run?.nodes.map((entry) => entry.node) ?? [], canvas: run?.canvas }), [run?.nodes, run?.canvas]);

  useEffect(() => {
    if (initialNodeId) setSelectedNodeId(initialNodeId);
  }, [initialNodeId]);

  useEffect(() => {
    lastEventSeq.current = 0;
    setEvents(null);
  }, [runId]);

  useEffect(() => {
    if (!client) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const snapshot = await client.inspect(runId, { includeCanvas: true });
        if (stopped) return;
        if (sessionId && snapshot.ownerSessionId !== sessionId) throw new Error(tRef.current("tasks.requestUnavailable"));
        setRun((current) => current && current.runId === runId && current.sequence > snapshot.sequence ? current : snapshot);
        if (typeof client.events === "function") {
          const incoming = await client.events(runId, lastEventSeq.current).catch(() => []);
          if (!stopped && incoming.length > 0) {
            lastEventSeq.current = incoming[incoming.length - 1].sequence;
            setEvents((prev) => {
              if (!prev?.length) return incoming;
              const seen = new Set(prev.map((item) => item.sequence));
              const merged = [...prev];
              for (const item of incoming) {
                if (!seen.has(item.sequence)) merged.push(item);
              }
              return merged;
            });
          }
        }
        setLoadError(null);
        if (["complete", "failed", "cancelled"].includes(snapshot.status)) return;
      } catch (reason) {
        if (!stopped) setLoadError(String(reason));
      }
      if (!stopped) timer = setTimeout(() => void load(), 1800);
    };
    void load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [client, runId, sessionId, taskSyncKey]);

  if (!client || !run) return <p role={loadError ? "alert" : "status"} className="break-words text-sm text-muted">{loadError ?? t("tasks.loading")}</p>;
  const canReview = Boolean(onReview && !loadError);
  const canControl = Boolean((onReview || (canAttach && !run.ownerSessionId)) && !loadError);
  const terminal = ["complete", "failed", "cancelled"].includes(run.status);
  const completed = run.nodes.filter((entry) => entry.status === "complete" || entry.status === "skipped").length;
  const hasRunningNode = run.nodes.some((entry) => activeNodeStatus(entry.status));
  const recoveryNodes = run.nodes.filter((entry) => entry.status === "recovery_required");
  const hasRecoveryRequired = run.status === "recovery_required" || recoveryNodes.length > 0;
  const selected = run.nodes.find((entry) => entry.node.id === selectedNodeId)
    ?? run.nodes.find((entry) => entry.status === "awaiting_approval" || entry.status === "recovery_required")
    ?? run.nodes.find((entry) => entry.status === "failed" || entry.status === "interrupted")
    ?? run.nodes.find((entry) => activeNodeStatus(entry.status))
    ?? run.nodes.find((entry) => entry.status === "blocked")
    ?? run.nodes[0];
  const canContinueInPlace = (run.status === "failed" || run.status === "paused")
    && run.nodes.some((entry) => retryableStatus(entry.status));
  const canForkResume = !hasRunningNode && !hasRecoveryRequired && (
    run.status === "cancelled"
    || (run.status === "failed" && !canContinueInPlace)
    || (run.status === "paused" && run.nodes.some((n) => retryableStatus(n.status) && n.attempts.length >= run.limits.maxAttempts))
  );
  const canEdit = (terminal || run.control === "paused") && !hasRecoveryRequired
    && !run.nodes.some((node) => activeNodeStatus(node.status) || node.status === "awaiting_approval" || node.status === "cancelling");
  const canRestartFromZero = !hasRunningNode && !hasRecoveryRequired
    && !run.nodes.some((node) => node.status === "awaiting_approval" || node.status === "cancelling");
  const dependencies = new Set(run.nodes.flatMap((entry) => entry.node.dependsOn));
  const partialResult = run.status === "complete" && run.nodes.some((entry) =>
    !dependencies.has(entry.node.id) && latestAttempt(entry)?.outputs?.status === "partial");
  const displayGoal = formatWorkflowTemplateText(run.goal, run.inputs);

  const act = async (operation: () => Promise<void>) => {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setError(null);
    try { await operation(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { action.current = false; setBusy(false); refreshTasks(); }
  };
  const control = (command: WorkflowControl) => void act(async () => {
    const next = await client.control(runId, command);
    setRun((current) => current && current.sequence > next.sequence ? current : { ...next, canvas: next.canvas ?? current?.canvas });
    if (command.kind === "continueFromFailure" || command.kind === "resume") onContinue?.();
  });
  const forkResume = () => void act(async () => {
    const forked = await client.fork({
      runId: run.runId,
      revisionId: run.revisionId,
      requestId: newWorkflowRequestId(),
      reuseSuccessful: true,
    });
    if (sessionId) {
      navigate(conversationTaskUrl(sessionId, { run: forked.runId }), { replace: true });
    } else {
      navigate(workflowUrl({ workspace, run: forked.runId }));
    }
    onContinue?.();
  });
  const recoverAndContinue = () => void act(async () => {
    let latest = run;
    for (const node of recoveryNodes) {
      latest = await client.control(latest.runId, { kind: "acknowledgeInterruption", nodeId: node.node.id });
    }
    setRun((current) => current && current.sequence > latest.sequence ? current : { ...latest, canvas: latest.canvas ?? current?.canvas });
    const canResumeSame = latest.nodes.some((n) => retryableStatus(n.status) && n.attempts.length < latest.limits.maxAttempts);
    if (canResumeSame && (latest.status === "paused" || latest.status === "failed")) {
      const resumed = await client.control(latest.runId, { kind: "continueFromFailure", expectedSequence: latest.sequence });
      setRun((current) => current && current.sequence > resumed.sequence ? current : { ...resumed, canvas: resumed.canvas ?? current?.canvas });
      onContinue?.();
    } else if (typeof client.fork === "function") {
      const forked = await client.fork({
        runId: latest.runId,
        revisionId: latest.revisionId,
        requestId: newWorkflowRequestId(),
        reuseSuccessful: true,
      });
      if (sessionId) {
        navigate(conversationTaskUrl(sessionId, { run: forked.runId }), { replace: true });
      }
      onContinue?.();
    }
  });
  const runFromStart = () => {
    if (!sessionId || !onReview) return;
    void act(async () => {
      const { revision, snapshot } = await client.export(runId);
      if (snapshot.ownerSessionId !== sessionId) throw new Error(t("tasks.requestUnavailable"));
      const requestId = (startRequestId.current ??= newWorkflowRequestId());
      const definition = scopeBuiltinOutputs(revision.definition, undefined, requestId);
      const draft = await client.prepareRun(definition, requestId, sessionId, snapshot.inputs);
      startRequestId.current = null;
      onReview({ draftId: draft.id });
    });
  };
  const rerunComplete = () => {
    if (!sessionId) return;
    void act(async () => {
      const { revision, snapshot } = await client.export(runId);
      if (snapshot.ownerSessionId !== sessionId) throw new Error(t("tasks.requestUnavailable"));
      const requestId = newWorkflowRequestId();
      const definition = scopeBuiltinOutputs(revision.definition, undefined, requestId);
      const preparedInputs = { ...definition.defaultInputs, ...snapshot.inputs };
      const missingRequired = (definition.inputsSchema ?? []).some(
        (field) => field.required && (preparedInputs[field.key] === undefined || String(preparedInputs[field.key]).trim() === ""),
      );
      const draft = await client.prepareRun(definition, requestId, sessionId, preparedInputs);
      if (missingRequired) {
        onReview?.({ draftId: draft.id });
        return;
      }
      const nextRun = await client.startPrepared(draft.id, preparedInputs);
      navigate(conversationTaskUrl(sessionId, { run: nextRun.runId }), { replace: true });
    });
  };
  const cancelRun = () => { setCancel(false); control({ kind: "cancel" }); };
  const acknowledgeInterruption = () => {
    if (!acknowledgeNode) return;
    const nodeId = acknowledgeNode;
    setAcknowledgeNode(null);
    control({ kind: "acknowledgeInterruption", nodeId });
  };
  const openArtifact = sessionId ? (path: string) => {
    const filename = path.split(/[\\/]/).pop() || path;
    const extension = extOf(filename);
    useRuntimeStore.getState().openArtifact({ kind: "artifact", path, filename, artifact: extToKind(extension), tool: "workflow" }, sessionId);
  } : undefined;
  const expertSiblings: ExpertPreviewTarget[] = run.nodes.flatMap((entry) => {
    const attemptSession = latestAttempt(entry)?.sessionId;
    return attemptSession ? [{ sessionId: attemptSession, title: workflowNodeTitle(t, entry.node), status: entry.status, runId: run.runId, nodeId: entry.node.id }] : [];
  });

  return <section className="min-w-0 space-y-3" aria-label={run.title}>
    <div className="space-y-2.5 rounded-card border border-border bg-bg/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 flex-1 break-words text-sm font-semibold text-text">{run.title}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", statusToneBadge(run.status))}>
            {t(`workflows.status.${run.status}`)}
          </span>
          {canReview && run.status === "complete" && (
            <button type="button" className={workflowButton} disabled={busy}
              onClick={() => onReview?.({ runId, save: true })}>{t("tasks.saveTemplate")}</button>
          )}
        </div>
      </div>
      {displayGoal && <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted">{displayGoal}</p>}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
          <span>{t("workflows.engine", { engine: run.engine })}</span>
          <span className="font-medium tabular-nums text-text">{t("tasks.progress", { completed, total: run.nodes.length })}</span>
        </div>
        {run.nodes.length > 0 && (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-300",
                run.status === "failed" ? "bg-error" : run.status === "complete" ? "bg-ok" : hasRecoveryRequired ? "bg-warn" : "bg-accent",
              )}
              style={{ width: `${Math.round((completed / run.nodes.length) * 100)}%` }}
            />
          </div>
        )}
      </div>
      {partialResult && <p role="status" className="break-words text-xs text-warn">{t("tasks.partialResult")}</p>}
      {run.schedulerError && <p role="alert" className="break-words text-xs text-error">{run.schedulerError}</p>}
      {(error || loadError) && <p role="alert" className="break-words text-xs text-error">{error ?? loadError}</p>}
      <div className="flex flex-wrap gap-1.5 pt-0.5">
        {canAttach && !run.ownerSessionId && (
          <button className={workflowPrimary} disabled={busy || !!loadError} onClick={() => setAttach(true)}>
            {t("tasks.attachConversation")}
          </button>
        )}
        {canControl && <>
          {!terminal && run.control === "running" && (
            <button className={workflowButton} disabled={busy} onClick={() => control({ kind: "pause" })}>
              {t("workflows.pause")}
            </button>
          )}
          {hasRecoveryRequired && (
            <button
              type="button"
              className={workflowPrimary}
              disabled={busy}
              title={t("tasks.recoverAndContinueHint")}
              onClick={recoverAndContinue}
            >
              <RotateCcw size={12} aria-hidden />
              {t("tasks.recoverAndContinue")}
            </button>
          )}
          {canContinueInPlace && (
            <button
              type="button"
              className={workflowPrimary}
              disabled={busy}
              title={t("tasks.retryWorkflowHint")}
              onClick={() => control({ kind: "continueFromFailure", expectedSequence: run.sequence })}
            >
              {t("tasks.retryWorkflow")}
            </button>
          )}
          {canForkResume && (
            <button
              type="button"
              className={workflowPrimary}
              disabled={busy}
              title={t("tasks.forkResumeHint")}
              onClick={forkResume}
            >
              <RotateCcw size={12} aria-hidden />
              {t("tasks.forkResume")}
            </button>
          )}
          {!canContinueInPlace && !terminal && run.control === "paused" && !hasRecoveryRequired && (
            <button className={workflowButton} disabled={busy} onClick={() => control({ kind: "resume" })}>
              {t("workflows.resume")}
            </button>
          )}
          {!terminal && run.control !== "cancelled" && (
            <button className={workflowButton} disabled={busy} onClick={() => setCancel(true)}>
              {t("workflows.cancel")}
            </button>
          )}
          {canRestartFromZero && sessionId && (
            <button
              type="button"
              className={terminal && !canContinueInPlace && !canForkResume ? workflowPrimary : workflowButton}
              disabled={busy}
              title={t("tasks.rerunCompleteHint")}
              onClick={rerunComplete}
            >
              {t("tasks.rerunComplete")}
            </button>
          )}
          {canRestartFromZero && canReview && sessionId && (
            <button
              type="button"
              className={workflowButton}
              disabled={busy}
              title={t("tasks.runFromStartHint")}
              onClick={runFromStart}
            >
              {t("tasks.runFromStart")}
            </button>
          )}
          {canEdit && (
            <Link className={workflowButton} to={workflowUrl({ workspace, session: sessionId, editRun: runId })}>
              {t("tasks.editWorkflow")}
            </Link>
          )}
        </>}
        {run.ownerSessionId && !sessionId && (
          <Link className={workflowButton} to={conversationTaskUrl(run.ownerSessionId, { run: runId })}>
            {t("workflows.openSession")}
          </Link>
        )}
        <button className={workflowButton} disabled={busy} onClick={() => void act(async () => downloadWorkflowJson(`workflow-${runId}.json`, await client.export(runId)))}>
          {t("workflows.export")}
        </button>
      </div>
    </div>

    {/* Step-by-step live node status pipeline */}
    <section aria-label={t("tasks.nodePipeline")} className="space-y-1.5 rounded-card border border-border bg-surface p-2.5">
      <div className="flex items-center justify-between px-1 pb-1 text-xs font-medium text-text">
        <span>{t("tasks.nodePipeline")}</span>
        <span className="text-[11px] tabular-nums text-muted">{completed}/{run.nodes.length}</span>
      </div>
      <div className="space-y-1">
        {run.nodes.map((entry, idx) => {
          const isSelected = selected?.node.id === entry.node.id;
          const nodeApproval = currentApproval(entry);
          const attemptCount = entry.attempts.length;
          return (
            <div
              key={entry.node.id}
              onClick={() => setSelectedNodeId(entry.node.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSelectedNodeId(entry.node.id);
                }
              }}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-input border px-2.5 py-2 text-xs transition-colors",
                isSelected
                  ? "border-accent/50 bg-accent/[0.06]"
                  : "border-faint bg-bg/50 hover:border-border hover:bg-surface-2/60",
              )}
            >
              <div className="mt-0.5 flex shrink-0 items-center gap-1.5">
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-surface-2 font-mono text-[10px] text-muted">
                  {idx + 1}
                </span>
                <NodeStatusIcon status={entry.status} />
              </div>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="truncate font-medium text-text">
                    {workflowNodeTitle(t, entry.node)}
                  </span>
                  <span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium", statusToneBadge(entry.status))}>
                    {t(`workflows.status.${entry.status}`)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted">
                  <code className="font-mono text-[10.5px]">{entry.node.id}</code>
                  {attemptCount > 0 && <span>· {t("tasks.attemptBadge", { count: attemptCount })}</span>}
                </div>
                {activeNodeStatus(entry.status) && (() => {
                  const list = events ? partitionNodeEvents(events.filter((e) => e.nodeId === entry.node.id)).substeps : [];
                  const nodeSub = list.length ? list[list.length - 1] : undefined;
                  return nodeSub ? (
                    <p className="flex items-center gap-1 truncate text-[11px] text-accent">
                      <ChevronRight size={10} className="shrink-0" aria-hidden />
                      <span className="truncate">{nodeSub.label}{nodeSub.detail ? ` (${nodeSub.detail})` : ""}</span>
                    </p>
                  ) : null;
                })()}
                {(entry.error || latestAttempt(entry)?.error) && (
                  <p className="line-clamp-2 break-words text-[11px] text-error">
                    {entry.error ?? latestAttempt(entry)?.error}
                  </p>
                )}
                {canControl && (nodeApproval || entry.status === "recovery_required" || (!canContinueInPlace && retryableStatus(entry.status) && entry.attempts.length < run.limits.maxAttempts)) && (
                  <div className="flex flex-wrap gap-1.5 pt-1" onClick={(e) => e.stopPropagation()}>
                    {nodeApproval && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onReview ? onReview({ runId, nodeId: entry.node.id }) : setAttach(true)}
                        className="rounded-input border border-warn/40 bg-warn/10 px-2 py-0.5 text-[11px] font-medium text-warn hover:bg-warn/20 disabled:opacity-50"
                      >
                        {t("tasks.approve")}
                      </button>
                    )}
                    {entry.status === "recovery_required" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onReview ? onReview({ runId, nodeId: entry.node.id }) : setAcknowledgeNode(entry.node.id)}
                        className="rounded-input border border-warn/40 bg-warn/10 px-2 py-0.5 text-[11px] font-medium text-warn hover:bg-warn/20 disabled:opacity-50"
                      >
                        {t("tasks.checkRecovery")}
                      </button>
                    )}
                    {!canContinueInPlace && retryableStatus(entry.status) && entry.attempts.length < run.limits.maxAttempts && run.control !== "cancelled" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => control({ kind: "retry", nodeId: entry.node.id })}
                        className="rounded-input border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-text hover:bg-surface-2 disabled:opacity-50"
                      >
                        {t("tasks.retryNode")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>

    <WorkflowCanvas preview definition={graph} executions={run.nodes} selectedNode={selected?.node.id ?? null} onSelectNode={setSelectedNodeId} />
    {selected && <NodeDetails key={selected.node.id} execution={selected} inputs={run.inputs} sessionId={sessionId} runId={run.runId} nodeEvents={events?.filter((e) => e.nodeId === selected.node.id) ?? []} onOpenArtifact={openArtifact}
      onPreviewSession={onPreviewSession ? (target) => onPreviewSession(target, expertSiblings) : undefined}>
      {canControl && currentApproval(selected) && <button className={workflowButton} disabled={busy} onClick={() => onReview ? onReview({ runId, nodeId: selected.node.id }) : setAttach(true)}>{t("tasks.approve")}</button>}
      {canReview && selected.status === "running" && questions?.some((question) => question.sessionId === latestAttempt(selected)?.sessionId)
        && <button className={workflowButton} disabled={busy} onClick={() => onReview?.({ runId, nodeId: selected.node.id })}>{t("tasks.status.question")}</button>}
      {canControl && !canContinueInPlace && retryableStatus(selected.status) && <button className={workflowButton}
        disabled={busy || run.control === "cancelled" || selected.attempts.length >= run.limits.maxAttempts}
        onClick={() => control({ kind: "retry", nodeId: selected.node.id })}>{t("workflows.retry")}</button>}
    </NodeDetails>}
    <details className="rounded-card border border-border p-3 text-xs" onToggle={(event) => {
      if (event.currentTarget.open && !events && typeof client.events === "function") void act(async () => setEvents(await client.events(runId)));
    }}>
      <summary className="cursor-pointer font-medium text-text">{t("workflows.events")}</summary>
      <ol className="mt-2 max-h-52 space-y-1 overflow-y-auto break-words text-muted">
        {events?.map((event) => <li key={event.sequence}>{event.nodeId && `${event.nodeId} · `}{event.message}</li>)}
      </ol>
    </details>
    {cancel && <ConfirmDialog scope={dialogScope} title={t("tasks.cancelWorkflowTitle")} body={t("workflows.pauseHint")}
      confirmLabel={t("workflows.cancel")} onCancel={() => setCancel(false)} onConfirm={cancelRun} />}
    {acknowledgeNode && <ConfirmDialog scope={dialogScope} title={t("tasks.checkRecovery")} body={t("workflows.acknowledgeBody")}
      confirmLabel={t("workflows.acknowledge")} onCancel={() => setAcknowledgeNode(null)} onConfirm={acknowledgeInterruption} />}
    {attach && <WorkflowConversationPicker workspace={workspace} title={run.title} action={t("tasks.attachConversation")} onClose={() => setAttach(false)}
      onSelect={async (owner) => {
        await client.attachConversation(runId, owner);
        refreshTasks();
        navigate(conversationTaskUrl(owner, terminal ? { run: runId } : { run: runId, review: "1" }), { replace: true });
      }} />}
  </section>;
}

interface ParsedSubstep {
  sequence: number;
  phase?: string;
  label: string;
  detail?: string;
  status: string;
}

function partitionNodeEvents(nodeEvents: WorkflowEvent[]): { substeps: ParsedSubstep[]; logs: string } {
  const substeps: ParsedSubstep[] = [];
  const logChunks: string[] = [];
  for (const event of nodeEvents) {
    if (event.kind === "node.substep") {
      try {
        const parsed = JSON.parse(event.message) as { phase?: string; label?: string; detail?: string; status?: string };
        substeps.push({
          sequence: event.sequence,
          phase: parsed.phase,
          label: parsed.label ?? event.message,
          detail: parsed.detail,
          status: parsed.status ?? "running",
        });
      } catch {
        substeps.push({ sequence: event.sequence, label: event.message, status: "running" });
      }
    } else if (event.kind === "node.log") {
      logChunks.push(event.message);
    }
  }
  return { substeps, logs: logChunks.join("\n") };
}

function NodeDetails({ execution, inputs, sessionId, runId, nodeEvents = [], onOpenArtifact, onPreviewSession, children }: {
  execution: WorkflowNodeExecution;
  inputs?: Record<string, unknown>;
  sessionId?: string;
  runId?: string;
  nodeEvents?: WorkflowEvent[];
  onOpenArtifact?: (path: string) => void;
  onPreviewSession?: (target: ExpertPreviewTarget) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("pages");
  const attempt = latestAttempt(execution);
  const nodeTitle = workflowNodeTitle(t, execution.node);
  const { substeps, logs } = useMemo(() => partitionNodeEvents(nodeEvents), [nodeEvents]);
  const sessionUrl = attempt?.sessionId
    ? sessionId
      ? `/live/${encodeURIComponent(attempt.sessionId)}?${new URLSearchParams({
          fromSession: sessionId,
          ...(runId ? { run: runId } : {}),
        })}`
      : `/live/${encodeURIComponent(attempt.sessionId)}`
    : null;
  return <article className="min-w-0 space-y-2 rounded-card border border-border p-2.5">
    <div className="flex flex-wrap items-baseline justify-between gap-1.5">
      <div className="min-w-0 flex-1">
        <h4 className="break-words text-xs font-semibold text-text">{nodeTitle}</h4>
        {nodeTitle !== execution.node.id && (
          <code className="block break-all font-mono text-[10px] text-muted">{execution.node.id}</code>
        )}
      </div>
      <span className={cn("rounded-full px-1.5 py-0.5 text-[11px] font-medium", statusToneBadge(execution.status))}>
        {t(`workflows.status.${execution.status}`)}
      </span>
    </div>
    <p className="break-words text-xs text-muted">{describeWorkflowNodeSummary(execution.node, t("workflows.joinHint"), inputs)}</p>
    {execution.binding && <p className="break-all font-mono text-xs text-muted">{execution.binding.expertId} · {execution.binding.modelId}</p>}
    {(execution.error || attempt?.error) && <p className="break-words text-xs text-error">{execution.error ?? attempt?.error}</p>}
    <div className="flex flex-wrap items-center gap-2">
      {children}
      {attempt?.sessionId && onPreviewSession && (
        <button
          type="button"
          className={workflowButton}
          onClick={() => onPreviewSession({ sessionId: attempt.sessionId!, title: nodeTitle, status: execution.status, runId, nodeId: execution.node.id })}
        >
          {t("workflows.previewSession")}
        </button>
      )}
      {sessionUrl && <Link className="text-xs text-link hover:underline" to={sessionUrl}>{t("workflows.openSession")}</Link>}
    </div>
    {(substeps.length > 0 || logs) && (
      <div className="space-y-2 rounded-input border border-faint bg-bg/60 p-2.5 text-xs">
        <div className="font-medium text-text">{t("workflows.nodeTrajectory")}</div>
        {substeps.length > 0 && (
          <ol className="space-y-1">
            {substeps.map((substep, idx) => {
              const isLast = idx === substeps.length - 1;
              const finished = execution.status === "complete" || !isLast || substep.status === "complete";
              const failed = execution.status === "failed" && isLast && substep.status !== "complete";
              // eslint-disable-next-line i18next/no-literal-string -- internal workflow node status values
              const status: WorkflowNodeExecution["status"] = failed ? "failed" : finished ? "complete" : "running";
              return (
                <li key={substep.sequence} className="flex items-start gap-1.5">
                  <span className="mt-0.5 shrink-0">
                    <NodeStatusIcon status={status} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="break-words text-text">{substep.label}</span>
                    {substep.detail && (
                      <span className="ml-1.5 break-all font-mono text-[10.5px] text-muted">({substep.detail})</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {logs && (
          <details open={execution.status === "running" || execution.status === "failed"}>
            <summary className="cursor-pointer font-medium text-muted hover:text-text">
              {t("workflows.liveLogs")}
            </summary>
            <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-surface-2 p-2 font-mono text-[11px] leading-relaxed text-text">
              {logs}
            </pre>
          </details>
        )}
      </div>
    )}
    {execution.attempts.map((item) => <details key={item.id} className="min-w-0 text-xs">
      <summary className="cursor-pointer text-muted">{t("workflows.attempt", { index: item.index })} · {t(`workflows.status.${item.status}`)}</summary>
      <div className="mt-2 space-y-2 border-l border-border pl-2">
        {item.handoff && <>
          <p className="whitespace-pre-wrap break-words text-text">{item.handoff.summary}</p>
          {item.handoff.limitations.map((limitation) => <p key={limitation} className="break-words text-muted">{limitation}</p>)}
          {item.handoff.evidence.map((evidence, index) => <p key={index} className="break-words text-muted">{evidence.description} · {evidence.kind === "artifact" ? evidence.path : evidence.url}</p>)}
        </>}
        {item.outputs && <pre className="max-h-40 overflow-auto rounded bg-surface-2 p-2 text-[11px] text-text">{JSON.stringify(item.outputs, null, 2)}</pre>}
        {[...item.inputReceipts, ...item.artifacts].map((artifact, index) => <div key={`${index}:${artifact.path}`} className="break-all font-mono" title={artifact.sha256}>
          {onOpenArtifact ? <button type="button" className="text-left text-link hover:underline" onClick={() => onOpenArtifact(artifact.path)}>{artifact.path}</button>
            : <span className="text-text">{artifact.path}</span>}
        </div>)}
        {item.error && <p className="break-words text-error">{item.error}</p>}
      </div>
    </details>)}
  </article>;
}
