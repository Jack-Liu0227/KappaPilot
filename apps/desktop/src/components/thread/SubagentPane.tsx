import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Bot, CheckCircle2, ChevronLeft, ChevronRight, CircleDashed, ExternalLink, PanelRight, X, XCircle } from "lucide-react";
import type { ArtifactBlock, ThreadBlock, ToolCallStatus } from "@ai4s/shared";
import { cn } from "@/lib/cn";
import { subagentActivity, useRuntimeStore } from "@/lib/runtime";
import { PaneTitlebarInset, PANE_HEADER, PANE_ICON_BUTTON } from "@/components/inspector/RightPane";
import { BlockList } from "./BlockList";
import { RunningDot } from "./RunningDot";
import { TrajectoryPane } from "./TrajectoryPane";

const EMPTY_BLOCKS: ThreadBlock[] = [];
// eslint-disable-next-line i18next/no-literal-string -- internal tab identifiers
const PREVIEW_TABS = ["messages", "trajectory"] as const;

/** An expert/subagent session that can be previewed in-pane without leaving the conversation. */
export interface ExpertPreviewTarget {
  sessionId: string;
  title: string;
  status?: string;
  runId?: string;
  nodeId?: string;
}

/** One subagent this conversation spawned. */
interface Row {
  /** The task tool's own title — what the subagent was asked to do. */
  task: string;
  status: ToolCallStatus;
  childSessionId?: string;
  startedAt?: number;
  endedAt?: number;
}

/** Human-readable elapsed time for a subagent: "12s", "3m 04s". */
function elapsed(row: Row, now: number): string {
  if (row.startedAt == null) return "";
  const end = row.endedAt ?? now;
  const s = Math.max(0, Math.round((end - row.startedAt) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/**
 * In-pane preview for a single expert or subagent session with back navigation
 * and previous/next switching when multiple experts exist.
 */
export function ExpertSessionPreview({
  parentSessionId,
  target,
  siblings = [],
  onSelectSibling,
  onBack,
  backLabel,
  onClose,
  onArtifactOpen,
  controls,
}: {
  parentSessionId?: string;
  target: ExpertPreviewTarget;
  siblings?: readonly ExpertPreviewTarget[];
  onSelectSibling?: (next: ExpertPreviewTarget) => void;
  onBack: () => void;
  backLabel?: string;
  onClose: () => void;
  onArtifactOpen?: (artifact: ArtifactBlock) => void;
  controls?: React.ReactNode;
}) {
  const { t } = useTranslation(["session", "pages"]);
  const [tab, setTab] = useState<"messages" | "trajectory">("messages");
  const blocks = useRuntimeStore((s) => s.threads[target.sessionId]?.blocks ?? EMPTY_BLOCKS);
  const loadHistory = useRuntimeStore((s) => s.loadHistory);
  useEffect(() => {
    void loadHistory(target.sessionId);
  }, [target.sessionId, loadHistory]);
  const index = siblings.findIndex((item) => item.sessionId === target.sessionId);
  const canSwitch = siblings.length > 1 && Boolean(onSelectSibling);
  const openUrl = parentSessionId
    ? `/live/${encodeURIComponent(target.sessionId)}?${new URLSearchParams({
        fromSession: parentSessionId,
        ...(target.runId ? { run: target.runId } : {}),
      })}`
    : `/live/${encodeURIComponent(target.sessionId)}`;

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className={PANE_HEADER}>
        <PaneTitlebarInset />
        <button
          type="button"
          className="mr-1 flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-link transition-colors hover:bg-surface-2"
          onClick={onBack}
          aria-label={backLabel ?? t("subagents.backToList")}
          title={backLabel ?? t("subagents.backToList")}
        >
          <ArrowLeft size={13} strokeWidth={1.75} />
          <span className="max-w-[96px] truncate">{backLabel ?? t("subagents.backToList")}</span>
        </button>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-text" title={target.title}>
          {target.title}
        </span>
        {canSwitch && (
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              className={PANE_ICON_BUTTON}
              disabled={index <= 0}
              aria-label={t("subagents.previousExpert")}
              title={t("subagents.previousExpert")}
              onClick={() => index > 0 && onSelectSibling?.(siblings[index - 1])}
            >
              <ChevronLeft size={13} />
            </button>
            <span className="px-1 text-[11px] tabular-nums text-muted">
              {index >= 0 ? `${index + 1}/${siblings.length}` : siblings.length}
            </span>
            <button
              type="button"
              className={PANE_ICON_BUTTON}
              disabled={index < 0 || index >= siblings.length - 1}
              aria-label={t("subagents.nextExpert")}
              title={t("subagents.nextExpert")}
              onClick={() => index >= 0 && index < siblings.length - 1 && onSelectSibling?.(siblings[index + 1])}
            >
              <ChevronRight size={13} />
            </button>
          </div>
        )}
        <Link
          to={openUrl}
          className={PANE_ICON_BUTTON}
          aria-label={t("pages:workflows.openSession")}
          title={t("pages:workflows.openSession")}
        >
          <ExternalLink size={12} strokeWidth={1.5} />
        </Link>
        {controls}
        <button
          type="button"
          className={PANE_ICON_BUTTON}
          aria-label={t("subagents.closeAria")}
          onClick={onClose}
        >
          <X size={13} strokeWidth={1.5} />
        </button>
      </div>
      {canSwitch && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-faint px-3 py-1.5">
          {siblings.map((item, idx) => {
            const active = item.sessionId === target.sessionId;
            return (
              <button
                key={item.sessionId}
                type="button"
                onClick={() => onSelectSibling?.(item)}
                className={cn(
                  "shrink-0 rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                  active
                    ? "border-accent/50 bg-accent/10 font-medium text-accent"
                    : "border-border/70 text-muted hover:bg-surface-2 hover:text-text",
                )}
                title={item.title}
              >
                {idx + 1}. {item.title}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex shrink-0 items-center gap-1 border-b border-faint px-3 py-1.5" role="tablist">
        {PREVIEW_TABS.map((key) => {
          const active = tab === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(key)}
              className={cn(
                "rounded-input px-2.5 py-1 text-xs font-medium transition-colors",
                active ? "bg-accent/15 text-accent" : "text-muted hover:bg-surface-2 hover:text-text",
              )}
            >
              {key === "messages" ? t("subagents.messagesTab") : t("subagents.trajectoryTab")}
            </button>
          );
        })}
      </div>
      {tab === "trajectory" ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <TrajectoryPane
            embedded
            blocks={blocks}
            onArtifact={onArtifactOpen}
            onClose={onClose}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <Transcript childId={target.sessionId} onArtifactOpen={onArtifactOpen} conversation />
        </div>
      )}
    </div>
  );
}

/**
 * What the subagents are doing (#63). A multi-agent turn otherwise only shows
 * as a collapsed tool row in the transcript: you cannot see which subagent is
 * running, on what, or how long it has been going. This panel lists them all —
 * finished ones included, so a finished run can still be reviewed.
 *
 * Each row opens into the subagent's OWN transcript. Collapsed by default and
 * fetched on first open: a subagent's thread is usually tool-heavy, and
 * mounting several of them at once is exactly the cost that made switching
 * panes slow (#92).
 */
export function SubagentPane({
  sessionId,
  onClose,
  onArtifactOpen,
  controls,
  focus,
}: {
  sessionId: string;
  onClose: () => void;
  onArtifactOpen?: (artifact: ArtifactBlock) => void;
  controls?: React.ReactNode;
  /** A subagent the transcript asked this panel to show, expanded. The counter
   *  makes each ask distinct, so clicking the same task row again re-opens the
   *  row the reader collapsed in between. */
  focus?: { childSessionId: string; nonce: number };
}) {
  const { t } = useTranslation(["session", "common"]);
  const blocks = useRuntimeStore((s) => s.threads[sessionId]?.blocks);
  const [focusedChildId, setFocusedChildId] = useState<string | null>(null);
  const now = Date.now();

  // Subagents are the task-tool rows of this conversation, newest last. A tool
  // row updates in place, so the list stays one entry per subagent.
  const rows: Row[] = (blocks ?? [])
    .filter((b) => b.kind === "tool-call" && (b.tool === "task" || !!b.childSessionId))
    .map((b) => {
      const tool = b as Extract<typeof b, { kind: "tool-call" }>;
      return {
        task: tool.title,
        status: tool.status,
        childSessionId: tool.childSessionId,
        startedAt: tool.startedAt,
        endedAt: tool.endedAt,
      };
    });

  const siblings: ExpertPreviewTarget[] = rows
    .filter((row): row is Row & { childSessionId: string } => Boolean(row.childSessionId))
    .map((row) => ({ sessionId: row.childSessionId, title: row.task, status: row.status }));
  const previewTarget = focusedChildId
    ? siblings.find((item) => item.sessionId === focusedChildId) ?? null
    : null;

  if (previewTarget) {
    return (
      <ExpertSessionPreview
        parentSessionId={sessionId}
        target={previewTarget}
        siblings={siblings}
        onSelectSibling={(next) => setFocusedChildId(next.sessionId)}
        onBack={() => setFocusedChildId(null)}
        backLabel={t("subagents.backToList")}
        onClose={onClose}
        onArtifactOpen={onArtifactOpen}
        controls={controls}
      />
    );
  }

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className={PANE_HEADER}>
        <PaneTitlebarInset />
        <Bot size={13} strokeWidth={1.5} className="shrink-0 text-muted" />
        <span className="text-sm font-medium text-text">{t("subagents.title")}</span>
        <span className="text-xs text-muted">
          {t("subagents.count", { count: rows.length })}
        </span>
        <div className="flex-1" />
        {controls}
        <button
          className={PANE_ICON_BUTTON}
          aria-label={t("subagents.closeAria")}
          onClick={onClose}
        >
          <X size={13} strokeWidth={1.5} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {rows.length === 0 ? (
          <p className="px-1 py-6 text-center text-xs text-muted">{t("subagents.empty")}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {rows.map((row, i) => (
              <SubagentRow
                key={`${row.childSessionId ?? "row"}:${i}`}
                row={row}
                now={now}
                onArtifactOpen={onArtifactOpen}
                onFocusPreview={row.childSessionId ? () => setFocusedChildId(row.childSessionId!) : undefined}
                focusNonce={
                  focus && focus.childSessionId === row.childSessionId ? focus.nonce : undefined
                }
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * One subagent: the summary line, and its full transcript once opened. A row
 * without a child session (the task never started) stays a plain summary —
 * there is nothing to open.
 */
function SubagentRow({
  row,
  now,
  onArtifactOpen,
  onFocusPreview,
  focusNonce,
}: {
  row: Row;
  now: number;
  onArtifactOpen?: (artifact: ArtifactBlock) => void;
  onFocusPreview?: () => void;
  /** Set (and bumped) when the transcript asks for THIS subagent. */
  focusNonce?: number;
}) {
  const { t } = useTranslation("session");
  const [open, setOpen] = useState(focusNonce !== undefined);
  // The ask arrives as a prop, so it is answered during render rather than in
  // an effect — the row is already expanded on the frame the panel appears.
  const [seenNonce, setSeenNonce] = useState(focusNonce);
  if (focusNonce !== seenNonce) {
    setSeenNonce(focusNonce);
    if (focusNonce !== undefined) setOpen(true);
  }
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // A conversation with a dozen subagents can have the asked-for one below
    // the fold; opening a row the reader cannot see reads as a dead click.
    if (focusNonce !== undefined) ref.current?.scrollIntoView({ block: "nearest" });
  }, [focusNonce]);
  const childId = row.childSessionId;
  return (
    <li ref={ref} className="rounded-card bg-surface-2">
      {/* The WHOLE row toggles, not just the title: aiming at the words was a
          target most people miss, and clicking the icon or the elapsed time
          looked like the row simply did not respond. */}
      {childId ? (
        <div className="flex items-center gap-1 pr-2">
          <button
            className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <StatusIcon status={row.status} />
            <ChevronRight
              size={12}
              className={cn("shrink-0 text-muted transition-transform", open && "rotate-90")}
            />
            <span className="min-w-0 flex-1 truncate text-[13px] text-text">{row.task}</span>
            <span className="shrink-0 text-[11px] tabular-nums text-muted">{elapsed(row, now)}</span>
          </button>
          {onFocusPreview && (
            <button
              type="button"
              onClick={onFocusPreview}
              aria-label={t("subagents.focusPreview")}
              title={t("subagents.focusPreview")}
              className={PANE_ICON_BUTTON}
            >
              <PanelRight size={12} strokeWidth={1.5} />
            </button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2 px-2.5 py-2">
          <StatusIcon status={row.status} />
          <span className="min-w-0 flex-1 truncate text-[13px] text-text">{row.task}</span>
          <span className="shrink-0 text-[11px] tabular-nums text-muted">{elapsed(row, now)}</span>
        </div>
      )}
      <div className="px-2.5 pb-2">
      {/* The one-line "current step" is what the collapsed row can say; once the
          transcript is open it would just repeat the last line of it. */}
        {childId && row.status === "running" && !open && <Activity childId={childId} />}
        {childId && open && <Transcript childId={childId} onArtifactOpen={onArtifactOpen} />}
      </div>
    </li>
  );
}

interface ParsedWorkflowAssignment {
  goal: string;
  assignmentId?: string;
  inputPaths: string[];
  rawJson: string;
}

/** Extract the first balanced JSON object from a text payload. */
function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Extract the readable goal and input receipts from a workflow expert dispatch packet. */
function parseWorkflowAssignment(text: string): ParsedWorkflowAssignment | null {
  const jsonSlice = extractFirstJsonObject(text);
  if (!jsonSlice) return null;
  try {
    const parsed = JSON.parse(jsonSlice) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const goal = typeof parsed.goal === "string" ? parsed.goal.trim() : "";
    const assignmentId = typeof parsed.assignmentId === "string" ? parsed.assignmentId : undefined;
    if (!goal || (!assignmentId && !text.includes("workflow assignment"))) return null;
    const inputPaths = Array.isArray(parsed.inputReceipts)
      ? parsed.inputReceipts
          .map((item) => (item && typeof item === "object" && typeof (item as { path?: unknown }).path === "string"
            ? (item as { path: string }).path
            : null))
          .filter((p): p is string => Boolean(p))
      : [];
    return {
      goal,
      assignmentId,
      inputPaths,
      rawJson: JSON.stringify(parsed, null, 2),
    };
  } catch {
    return null;
  }
}

/** The subagent's own thread, fetched on first open. `loadHistory` is session-
 *  scoped, so it needs no workspace switch and is a no-op once loaded. */
function Transcript({
  childId,
  onArtifactOpen,
  conversation = false,
}: {
  childId: string;
  onArtifactOpen?: (artifact: ArtifactBlock) => void;
  conversation?: boolean;
}) {
  const { t } = useTranslation(["session", "common"]);
  const thread = useRuntimeStore((s) => s.threads[childId]);
  const loadHistory = useRuntimeStore((s) => s.loadHistory);
  // Idempotent: it returns immediately once the thread is loaded, and a live
  // subagent's blocks are already being folded in by the event stream.
  useEffect(() => {
    void loadHistory(childId);
  }, [childId, loadHistory]);
  const blocks = thread?.blocks;
  if (!blocks?.length) {
    // Distinguish "still fetching" from "there is genuinely nothing" — an
    // endless spinner is indistinguishable from a dead click.
    return (
      <p className="py-2 text-center text-[11px] text-muted">
        {thread?.loaded ? t("subagents.noDetail") : t("subagents.loadingDetail")}
      </p>
    );
  }

  if (conversation) {
    const first = blocks[0];
    const parsedAssignment = first?.kind === "user" ? parseWorkflowAssignment(first.text) : null;
    const rest = parsedAssignment ? blocks.slice(1) : blocks;
    return (
      <div className="flex flex-col gap-4">
        {parsedAssignment && (
          <div className="flex flex-col items-end">
            <div className="w-fit max-w-[90%] select-text rounded-card bg-surface-2 px-4 py-2.5 text-[14px] leading-relaxed text-text">
              <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-muted">
                <span>{t("subagents.assignmentLabel")}</span>
                {parsedAssignment.inputPaths.length > 0 && (
                  <span className="rounded-full bg-surface px-1.5 py-0.5 text-[10px] tabular-nums">
                    {t("subagents.assignmentInputs", { count: parsedAssignment.inputPaths.length })}
                  </span>
                )}
              </div>
              <p className="whitespace-pre-wrap break-words">{parsedAssignment.goal}</p>
              <details className="mt-2 border-t border-border/60 pt-1.5 text-[11px] text-muted">
                <summary className="cursor-pointer select-none hover:text-text">
                  {t("subagents.assignmentDetails")}
                </summary>
                {parsedAssignment.inputPaths.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5 font-mono text-[10px]">
                    {parsedAssignment.inputPaths.map((p) => (
                      <li key={p} className="truncate" title={p}>{p}</li>
                    ))}
                  </ul>
                )}
                <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-input bg-surface p-2 font-mono text-[10px] leading-relaxed text-muted">
                  {parsedAssignment.rawJson}
                </pre>
              </details>
            </div>
          </div>
        )}
        {rest.length > 0 && <BlockList blocks={rest} handlers={onArtifactOpen ? { onArtifactOpen } : undefined} />}
      </div>
    );
  }

  // The leading user block is not the user talking — it is the brief the parent
  // handed this subagent. Rendered as the chat's own user message it came out as
  // a right-aligned 85%-wide bubble whose surface matches the row behind it, so
  // in a narrow panel it read as text randomly indented into a ragged column.
  // It belongs at the top, full width and quiet, as the task it is.
  const firstAgentStep = blocks.findIndex((b) => b.kind !== "user");
  const brief = (firstAgentStep === -1 ? blocks : blocks.slice(0, firstAgentStep))
    .map((b) => (b.kind === "user" ? b.text : ""))
    .filter(Boolean)
    .join("\n\n");
  const rest = firstAgentStep === -1 ? [] : blocks.slice(firstAgentStep);

  return (
    // A rail marks the whole expansion as this row's content rather than a
    // sibling of the rows around it.
    <div className="nested-transcript mt-1.5 border-l border-border pl-2.5">
      {brief && (
        <p className="select-text whitespace-pre-wrap break-words pb-2 text-[11px] leading-relaxed text-muted">
          {brief}
        </p>
      )}
      {rest.length > 0 && <BlockList blocks={rest} handlers={onArtifactOpen ? { onArtifactOpen } : undefined} />}
    </div>
  );
}

/** The running subagent's current step. Subscribes to its OWN child thread so
 *  a fast-folding subagent repaints this line alone, not the whole panel. */
function Activity({ childId }: { childId: string }) {
  const activity = useRuntimeStore((s) => subagentActivity(s.threads[childId]?.blocks));
  if (!activity) return null;
  return <p className="mt-1 truncate pl-6 font-mono text-[11px] text-muted">{activity}</p>;
}

function StatusIcon({ status }: { status: ToolCallStatus }) {
  const common = "shrink-0";
  if (status === "running")
    return <RunningDot className={cn(common, "text-accent")} />;
  if (status === "success") return <CheckCircle2 size={13} className={cn(common, "text-ok")} />;
  if (status === "failed") return <XCircle size={13} className={cn(common, "text-error")} />;
  return <CircleDashed size={13} className={cn(common, "text-muted")} />;
}
