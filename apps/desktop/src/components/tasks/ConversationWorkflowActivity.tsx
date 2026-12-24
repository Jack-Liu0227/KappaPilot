import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, GitBranch } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { WorkflowNodeExecution } from "@ai4s/sdk";
import type { ArtifactBlock } from "@ai4s/shared";
import type { WorkflowReviewRequest } from "./ConversationWorkflowDialogs";
import { refToArtifactBlock } from "@/lib/artifacts";
import { useTaskStore, type TaskSummary } from "@/lib/tasks";
import { getWorkflowClient } from "@/lib/workflow";
import { workflowNodeTitle } from "@/lib/workflowPresentation";

type Step = { id: string; status?: WorkflowNodeExecution["status"]; error?: string | null };

type Review = (request: WorkflowReviewRequest) => void;
type OpenArtifact = (artifact: ArtifactBlock) => void;

function Activity({ task, latest, onReview, onArtifact }: { task: TaskSummary; latest: boolean; onReview?: Review; onArtifact?: OpenArtifact }) {
  const { t } = useTranslation("pages");
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? latest;
  const [detail, setDetail] = useState<{ steps: Step[]; partial?: boolean; files?: string[] }>();
  const [unavailable, setUnavailable] = useState(false);
  const { runId, draftId, workspace, sessionId, status, updatedAt } = task;
  useEffect(() => {
    if (!open || !workspace || !sessionId) return;
    const client = getWorkflowClient(workspace);
    if (!client) return;
    let active = true;
    const load = async () => {
      if (runId) {
        const run = await client.inspect(runId);
        if (!active || run.ownerSessionId !== sessionId) return;
        const deps = new Set(run.nodes.flatMap(({ node }) => node.dependsOn));
        setDetail({ steps: run.nodes.map(({ node, status, error, attempts }) => ({ id: node.id, status, error: error ?? attempts[attempts.length - 1]?.error })),
          files: [...new Set([...run.nodes].reverse().filter(node => node.status === "complete").flatMap(({ attempts }) => attempts[attempts.length - 1]?.artifacts?.map(receipt => receipt.path) ?? []))],
          partial: run.status === "complete" && run.nodes.some(node => !deps.has(node.node.id) && node.attempts[node.attempts.length - 1]?.outputs?.status === "partial") });
      } else if (draftId) {
        const { draft } = await client.inspectPrepared(draftId);
        if (!active || draft.preparedRun?.ownerSessionId !== sessionId) return;
        setDetail({ steps: draft.definition.nodes.map(node => ({ id: node.id })) });
      }
      if (active) setUnavailable(false);
    };
    void load().catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; };
  }, [open, runId, draftId, workspace, sessionId, status, updatedAt]);
  return <article className="min-w-0 rounded-card border border-border bg-surface text-xs">
    <button type="button" aria-expanded={open} onClick={() => setExpanded(!open)} className="flex w-full min-w-0 flex-wrap items-center gap-2 p-3 text-left">
      <GitBranch size={15} aria-hidden className="shrink-0 text-accent" /><span className="min-w-0 flex-1 break-words font-medium text-text">{task.title}</span>
      <span className={status === "failed" ? "text-error" : "text-muted"}>{t(`tasks.status.${status}`)}</span><ChevronDown size={14} aria-hidden className={open ? "rotate-180" : ""} />
    </button>
    {open && <div className="border-t border-faint px-3 py-2">
      {task.progress && <p className="mb-1 text-muted">{t("tasks.progress", task.progress)}</p>}
      {detail && <ol className="space-y-1.5">{detail.steps.map((step, index) => <li key={step.id}>
        <div className="flex items-baseline gap-2"><span className="text-muted">{index + 1}.</span><span className="min-w-0 flex-1 break-words">{workflowNodeTitle(t, step)}</span>
          {step.status && <span className={step.status === "failed" ? "text-error" : "text-muted"}>{t(`workflows.status.${step.status}`)}</span>}</div>
        {step.error && <p className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-error">{step.error}</p>}
      </li>)}</ol>}
      {detail?.partial && <p className="mt-2 text-warn">{t("tasks.partialResult")}</p>}
      {onArtifact && !unavailable && !!detail?.files?.length && <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-accent">{t("tasks.outputFiles", { count: detail.files.length })}</summary>
        <div className="mt-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">{detail.files.map(path => <button type="button" key={path} title={path}
          className="max-w-full break-all rounded-input border border-border px-2 py-1 text-left text-accent hover:bg-surface-2"
          onClick={() => onArtifact({ ...refToArtifactBlock(path), tool: "workflow" })}>{path.split(/[\\/]/).pop()}</button>)}</div>
      </details>}
      {unavailable && <p className="text-warn">{t("tasks.stale")}</p>}
      {onReview && !unavailable && detail && (draftId || (runId && ["approval", "recovery", "question"].includes(status))) &&
        <button type="button" className="mt-2 rounded-input border border-border px-2 py-1 text-accent hover:bg-surface-2" onClick={() => onReview(draftId ? { draftId } : { runId: runId! })}>
          {t(draftId ? "tasks.reviewDraft" : "tasks.viewBlockers")}
        </button>}
    </div>}
  </article>;
}

export function ConversationWorkflowActivity({ sessionId, onReview, onArtifact }: { sessionId: string; onReview?: Review; onArtifact?: OpenArtifact }) {
  const { t } = useTranslation("pages");
  const tasks = useTaskStore(useShallow(state => state.tasks.filter(task => task.kind === "workflow" && task.sessionId === sessionId)));
  if (!tasks.length) return null;
  return <section aria-label={t("tasks.threadActivity")} className="my-3 w-full min-w-0 space-y-2">
    <h3 className="text-xs font-medium text-muted">{t("tasks.threadActivity")}</h3>
    {tasks.map((task, index) => <Activity key={task.id} task={task} latest={index === 0} onReview={onReview} onArtifact={onArtifact} />)}
  </section>;
}
