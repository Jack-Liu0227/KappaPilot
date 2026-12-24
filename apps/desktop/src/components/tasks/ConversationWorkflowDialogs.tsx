import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import type { QuestionAskedEvent, WorkflowDraft, WorkflowNodeExecution, WorkflowSnapshot } from "@ai4s/sdk";
import { describeWorkflowNodeSummary, formatWorkflowTemplateText } from "@/components/workflow/DagPreview";
import { WorkflowCanvas } from "@/components/workflow/WorkflowCanvas";
import { InteractionPrompt } from "@/components/thread/InteractionPrompt";
import { getClient, useRuntimeStore } from "@/lib/runtime";
import { conversationTaskUrl, refreshTasks, useTaskStore } from "@/lib/tasks";
import { getWorkflowClient } from "@/lib/workflow";
import { workflowNodeTitle } from "@/lib/workflowPresentation";
import { WorkflowDecisionForm, WorkflowTaskDialog, workflowPrimary } from "./WorkflowTaskDialog";

export type WorkflowReviewRequest =
  | { draftId: string }
  | { runId: string; nodeId?: string; save?: boolean };

export function latestAttempt(execution: WorkflowNodeExecution) {
  return execution.attempts[execution.attempts.length - 1];
}

export function currentApproval(execution: WorkflowNodeExecution) {
  const attempt = latestAttempt(execution);
  return execution.status === "awaiting_approval" && attempt?.status === "awaiting_approval" && attempt.pendingApproval
    ? { pending: attempt.pendingApproval, sessionId: attempt.sessionId, attemptId: attempt.id }
    : null;
}

type Review = (
  | { kind: "draft"; draft: WorkflowDraft }
  | { kind: "approval"; run: WorkflowSnapshot; node: WorkflowNodeExecution; approval: NonNullable<ReturnType<typeof currentApproval>> }
  | { kind: "question"; run: WorkflowSnapshot; node: WorkflowNodeExecution; question: QuestionAskedEvent }
  | { kind: "recovery"; run: WorkflowSnapshot; node: WorkflowNodeExecution; attemptId?: string }
  | { kind: "save"; run: WorkflowSnapshot }
) & { key: string };

function runReviews(run: WorkflowSnapshot, questions: readonly QuestionAskedEvent[]): Review[] {
  return run.nodes.flatMap((node): Review[] => {
    const prefix = `${run.runId}:${node.node.id}`;
    const approval = currentApproval(node);
    if (approval) return [{ kind: "approval", run, node, approval, key: `${prefix}:${approval.pending.requestId}` }];
    if (node.status === "recovery_required") {
      const attempt = latestAttempt(node);
      return [{ kind: "recovery", run, node, attemptId: attempt?.id, key: `${prefix}:recovery:${attempt?.generation}` }];
    }
    const attempt = latestAttempt(node);
    if (node.status === "running" && attempt?.sessionId) {
      return questions.filter((question) => question.sessionId === attempt.sessionId)
        .map((question) => ({ kind: "question", run, node, question, key: `${prefix}:${question.requestId}` }));
    }
    return [];
  });
}

export function ConversationWorkflowDialogs({ sessionId, workspace, active, request, onClearRequest }: {
  sessionId: string;
  workspace: string;
  active: boolean;
  request: WorkflowReviewRequest | null;
  onClearRequest: () => void;
}) {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const client = useMemo(() => getWorkflowClient(workspace), [workspace]);
  const questions = useRuntimeStore((state) => state.questions);
  // Draft launch proposals stay in the right sidebar by default so they never block chat;
  // explicit `request.draftId` still supports modal inspection when requested directly.
  const candidates = useTaskStore(useShallow((state) => state.tasks.filter((task) => task.sessionId === sessionId
    && task.kind === "workflow" && (task.status === "approval" || task.status === "recovery" || task.status === "question"))
    .flatMap((task) => task.runId ? [`run:${task.runId}`] : []).reverse()));
  const dismissed = useRef(new Set<string>());
  const pinned = useRef<string | null>(null);
  const inFlight = useRef(false);
  const [review, setReview] = useState<Review | null>(null);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ key: string; message: string; saved?: boolean } | null>(null);

  useEffect(() => {
    const visibility = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, []);

  useEffect(() => {
    if (!active || !pageVisible || !client) {
      setReview(null);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const targets = request ? ["draftId" in request ? `draft:${request.draftId}` : `run:${request.runId}`] : candidates;
      const eligible: Review[] = [];
      for (const target of targets) {
        const id = target.slice(target.indexOf(":") + 1);
        try {
          if (target.startsWith("draft:")) {
            const { draft, runId } = await client.inspectPrepared(id);
            if (stopped) return;
            if (draft.preparedRun?.ownerSessionId !== sessionId) continue;
            if (runId && request) {
              onClearRequest();
              navigate(conversationTaskUrl(sessionId, { run: runId }), { replace: true });
              return;
            }
            if (!runId && draft.discardedAt === undefined) eligible.push({ kind: "draft", draft, key: target });
          } else {
            const run = await client.inspect(id);
            if (stopped) return;
            if (run.ownerSessionId !== sessionId) continue;
            if (request && "runId" in request && request.save && run.status === "complete") {
              eligible.push({ kind: "save", run, key: `save:${id}` });
            } else {
              const nodeId = request && "runId" in request ? request.nodeId : undefined;
              eligible.push(...runReviews(run, questions ?? []).filter((entry) => !nodeId || ("node" in entry && entry.node.node.id === nodeId)));
            }
          }
        } catch {
          // Retry inspection on the next refresh. A failed read grants no action.
        }
      }
      if (!stopped && !inFlight.current) {
        const next = request ? eligible[0] : eligible.find((entry) => entry.key === pinned.current)
          ?? eligible.find((entry) => !dismissed.current.has(entry.key));
        pinned.current = next?.key ?? null;
        setReview(next ?? null);
        if (request && !next && targets.length) onClearRequest();
      }
      if (!stopped && targets.length) timer = setTimeout(() => void load(), 1800);
    };
    void load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [active, candidates, client, navigate, onClearRequest, pageVisible, questions, request, sessionId]);

  const dismiss = () => {
    if (review) dismissed.current.add(review.key);
    pinned.current = null;
    setReview(null);
    setResult(null);
    onClearRequest();
  };

  if (!active || !pageVisible || !client || !review) return null;
  if (request && ("draftId" in request ? review.kind !== "draft" || review.draft.id !== request.draftId
    : review.kind === "draft" || review.run.runId !== request.runId || (request.save && review.kind !== "save")
      || (request.nodeId && (!("node" in review) || review.node.node.id !== request.nodeId)))) return null;
  const error = result?.key === review.key && !result.saved ? result.message : null;
  const templateFields = [{ key: "title", label: t("workflows.name"), required: true, fieldType: "string" }] as const;
  const submit = async (approved: boolean, values?: Record<string, unknown>, leaseScope?: "run", answers?: string[][]) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setResult(null);
    try {
      if (review.kind === "draft") {
        const { draft, runId } = await client.inspectPrepared(review.draft.id);
        if (draft.preparedRun?.ownerSessionId !== sessionId || draft.discardedAt !== undefined) throw new Error(t("tasks.requestUnavailable"));
        if (runId || approved) {
          const run = runId ? { runId } : await client.startPrepared(draft.id, values);
          navigate(conversationTaskUrl(sessionId, { run: run.runId }), { replace: true });
        } else await client.discardPrepared(draft.id);
      } else {
        const current = await client.inspect(review.run.runId);
        if (current.ownerSessionId !== sessionId) throw new Error(t("tasks.requestUnavailable"));
        if (review.kind === "save") {
          if (current.status !== "complete") throw new Error(t("tasks.requestUnavailable"));
          const { revision } = await client.export(current.runId);
          const title = typeof values?.title === "string" ? values.title.trim() : "";
          await client.save({ scope: "project", definition: { ...revision.definition, title } });
          setResult({ key: review.key, message: t("workflows.saved"), saved: true });
          return;
        }
        const nodeId = review.node.node.id;
        const node = current.nodes.find((entry) => entry.node.id === nodeId);
        if (review.kind === "question") {
          const native = getClient();
          const { requestId, sessionId: worker } = review.question;
          if (!native || node?.status !== "running" || latestAttempt(node)?.sessionId !== worker) throw new Error(t("tasks.requestUnavailable"));
          const available = await native.listQuestions(worker);
          if (!available.some((question) => question.sessionId === worker && question.requestId === requestId)) throw new Error(t("tasks.requestUnavailable"));
          if (approved && answers) await native.answerQuestion(requestId, answers);
          else await native.rejectQuestion(requestId);
        } else if (review.kind === "recovery") {
          if (node?.status !== "recovery_required" || latestAttempt(node)?.id !== review.attemptId) {
            throw new Error(t("tasks.requestUnavailable"));
          }
          await client.control(current.runId, { kind: "acknowledgeInterruption", nodeId });
        } else {
          const approval = node && currentApproval(node);
          const requestId = review.approval.pending.requestId;
          if (!approval || approval.pending.requestId !== requestId || approval.attemptId !== review.approval.attemptId) {
            throw new Error(t("tasks.requestUnavailable"));
          }
          if (approval.sessionId) {
            const native = getClient();
            if (!native) throw new Error(t("workflows.nativeRequired"));
            const pending = await native.listPermissions(approval.sessionId);
            if (!pending.some((entry) => entry.requestId === requestId && entry.sessionId === approval.sessionId)) {
              throw new Error(t("workflows.approvalUnavailable"));
            }
            await native.replyPermission(requestId, approved ? "once" : "reject");
          } else {
            await client.replyApproval({ runId: current.runId, nodeId, requestId, approved,
              payload: approval.pending.kind === "human_gate" && approved ? values : null, leaseScope });
          }
        }
      }
      dismiss();
    } catch (reason) {
      setResult({ key: review.key, message: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      refreshTasks();
      inFlight.current = false;
      setBusy(false);
    }
  };
  const approveForRun = () => void submit(true, undefined, "run");

  if (review.kind === "draft") {
    const resolvedInputs = { ...review.draft.definition.defaultInputs, ...review.draft.preparedRun?.inputs };
    return <WorkflowTaskDialog title={t("tasks.launchTitle")} description={review.draft.definition.title} busy={busy} onClose={dismiss}>
      <p className="mt-3 whitespace-pre-wrap break-words text-sm text-muted">
        {formatWorkflowTemplateText(review.draft.definition.goal, resolvedInputs)}
      </p>
      <DraftWorkflowGraph key={review.key} definition={review.draft.definition} inputs={resolvedInputs} />
      <WorkflowDecisionForm key={review.key} busy={busy} error={error} fields={review.draft.definition.inputsSchema}
        defaults={resolvedInputs} confirm={t("tasks.start")} reject={t("tasks.reject")}
        onConfirm={(values) => {
          const inputs = { ...review.draft.preparedRun?.inputs };
          for (const field of review.draft.definition.inputsSchema ?? []) delete inputs[field.key];
          void submit(true, { ...inputs, ...values });
        }} onReject={() => void submit(false)} />
    </WorkflowTaskDialog>;
  }

  if (review.kind === "save") return <WorkflowTaskDialog title={t("tasks.saveTemplate")} description={review.run.title} busy={busy} onClose={dismiss}>
    {result?.key === review.key && result.saved ? <div className="mt-4 space-y-3">
      <p role="status" className="text-sm text-text">{result.message}</p>
      <Link className={workflowPrimary} to={`/workflows?${new URLSearchParams({ workspace })}`}>{t("workflows.title")}</Link>
    </div> : <WorkflowDecisionForm key={review.key} busy={busy} error={error}
      fields={templateFields}
      defaults={{ title: review.run.title }} confirm={t("tasks.saveTemplate")} onConfirm={(values) => void submit(true, values)} />}
  </WorkflowTaskDialog>;

  const description = `${review.run.title} · ${workflowNodeTitle(t, review.node.node)}`;
  const attemptSessionId = latestAttempt(review.node)?.sessionId;
  if (review.kind === "recovery") return <WorkflowTaskDialog title={t("tasks.checkRecovery")} description={description} busy={busy} onClose={dismiss}>
    <p className="mt-3 break-words text-sm text-muted">{t("workflows.acknowledgeBody")}</p>
    {attemptSessionId && <Link className="mt-2 inline-block text-sm text-link" to={`/live/${encodeURIComponent(attemptSessionId)}`}>{t("workflows.openSession")}</Link>}
    <WorkflowDecisionForm key={review.key} busy={busy} error={error} confirm={t("workflows.acknowledge")} onConfirm={() => void submit(true)} />
  </WorkflowTaskDialog>;

  if (review.kind === "question") return <WorkflowTaskDialog title={t("tasks.status.question")} description={description} busy={busy} onClose={dismiss}>
    <fieldset disabled={busy} className="mt-3 min-w-0">
      <InteractionPrompt question={review.question} onAnswer={(_, answers) => void submit(true, undefined, undefined, answers)}
        onReject={() => void submit(false)} onPermission={() => {}} />
    </fieldset>
    {error && <p role="alert" className="mt-2 break-words text-xs text-error">{error}</p>}
  </WorkflowTaskDialog>;

  const { approval } = review;
  return <WorkflowTaskDialog title={t("tasks.approvalTitle")} description={description} busy={busy} onClose={dismiss}>
    {approval.pending.prompt && <p className="mt-3 whitespace-pre-wrap break-words text-sm text-text">{approval.pending.prompt}</p>}
    {approval.pending.kind !== "human_gate" && <p className="mt-3 break-all font-mono text-xs text-muted">{approval.pending.action}</p>}
    {approval.pending.resources.length > 0 && <ul className="mt-1 max-h-36 overflow-y-auto text-xs text-text">
      {approval.pending.resources.map((resource, index) => <li key={`${index}:${resource}`} className="break-all font-mono">{resource}</li>)}
    </ul>}
    <WorkflowDecisionForm key={review.key} busy={busy} error={error} fields={approval.pending.formFields}
      confirm={t("tasks.approve")} reject={t("tasks.reject")} onConfirm={(values) => void submit(true, values)}
      onReject={() => void submit(false)} secondary={!approval.sessionId && approval.pending.kind !== "human_gate" ? t("workflows.studio.allowForRun") : undefined}
      onSecondary={approveForRun} />
  </WorkflowTaskDialog>;
}

function DraftWorkflowGraph({ definition, inputs }: { definition: WorkflowDraft["definition"]; inputs?: Record<string, unknown> }) {
  const { t } = useTranslation("pages");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = definition.nodes.find((node) => node.id === selectedId) ?? definition.nodes[0];
  return <div className="mt-3 space-y-2">
    <WorkflowCanvas preview definition={definition} selectedNode={selected?.id ?? null} onSelectNode={setSelectedId} />
    {selected && (
      <p className="whitespace-pre-wrap break-words text-sm text-muted">
        {describeWorkflowNodeSummary(selected, t("workflows.joinHint"), inputs)}
      </p>
    )}
  </div>;
}
