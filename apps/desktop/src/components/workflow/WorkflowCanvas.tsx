import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  ArrowDownUp,
  ArrowLeftRight,
  Check,
  Eye,
  FileCheck2,
  LayoutGrid,
  Maximize2,
  Minus,
  MousePointerClick,
  Pin,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  getBezierPath,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type XYPosition,
} from "@xyflow/react";
import type { WorkflowDefinition, WorkflowNode, WorkflowNodeExecution, WorkflowNodeStatus, WorkflowNodeTestResult } from "@ai4s/sdk";
import { layoutDag } from "./dagLayout";
import { describeWorkflowNodeSummary, describeWorkflowNodeTitle } from "./DagPreview";
import { getHttpMethodStyle, getWorkflowNodeVisual } from "./nodeVisuals";
import { workflowNodeBadge, workflowNodeTitle } from "@/lib/workflowPresentation";
import { cn } from "@/lib/cn";
import "@xyflow/react/dist/style.css";
import "./workflowCanvas.css";

export const WORKFLOW_PALETTE_TYPE = "application/x-scimesh-workflow";
export type WorkflowPaletteNodeKind =
  | "agent"
  | "llm"
  | "code"
  | "tool"
  | "http"
  | "join"
  | "jinja"
  | "json_extract"
  | "if_else"
  | "loop"
  | "human_gate"
  | "subworkflow";
export type WorkflowPaletteItem = { kind: WorkflowPaletteNodeKind } | { kind: "module"; id: string };
export type CanvasOrientation = "LR" | "TB";

let currentDraggedPaletteItem: WorkflowPaletteItem | null = null;
export function setActivePaletteDragItem(item: WorkflowPaletteItem | null) {
  currentDraggedPaletteItem = item;
}
export function getActivePaletteDragItem(): WorkflowPaletteItem | null {
  return currentDraggedPaletteItem;
}

type CanvasNode = Node<{
  definition: WorkflowNode;
  label: string;
  orientation: CanvasOrientation;
  disabled: boolean;
  executionStatus?: WorkflowNodeStatus;
  debugResult?: WorkflowNodeTestResult;
  pinned?: boolean;
  preview?: boolean;
}, "workflow">;

function statusCardRing(status?: WorkflowNodeStatus, debugResult?: WorkflowNodeTestResult): string {
  if (status === "complete") return "border-ok/65 ring-2 ring-ok/20";
  if (status === "running" || status === "preparing" || status === "dispatching") {
    return "border-accent ring-2 ring-accent/35 animate-pulse";
  }
  if (status === "failed" || status === "blocked") return "border-error ring-2 ring-error/25";
  if (status === "awaiting_approval" || status === "recovery_required") return "border-warn ring-2 ring-warn/30";
  if (status === "skipped") return "opacity-55 border-dashed";
  if (!status && debugResult?.status === "complete") return "border-ok/55 ring-1 ring-ok/20";
  if (!status && debugResult?.status === "failed") return "border-error/70 ring-1 ring-error/25";
  return "";
}

type WorkflowEdgeData = {
  branchLabel?: string;
  onRemove?: (edgeId: string) => void;
  disabled?: boolean;
};

function defaultCanvasPosition(
  rank: number,
  column: number,
  orientation: CanvasOrientation,
  compact = false,
): XYPosition {
  if (orientation === "LR") {
    return compact
      ? { x: rank * 260 + 24, y: column * 140 + 24 }
      : { x: rank * 336 + 56, y: column * 176 + 56 };
  }
  return compact
    ? { x: column * 252 + 24, y: rank * 132 + 24 }
    : { x: column * 308 + 56, y: rank * 196 + 56 };
}

function AssignmentNode({ data, selected }: NodeProps<CanvasNode>) {
  const { t } = useTranslation("pages");
  const flow = useReactFlow<CanvasNode>();
  const node = data.definition;
  const preview = Boolean(data.preview);
  const orientation = data.orientation;
  const horizontal = orientation === "LR";
  const isAgent = node.kind === "agent";
  const execStatus = data.executionStatus;
  const debugResult = data.debugResult;
  const execRing = statusCardRing(execStatus, debugResult);
  const visual = getWorkflowNodeVisual(node, 14);
  const httpPreviewUrl = node.kind === "http" ? (node.url || "https://…") : "";
  const codeLines =
    node.kind === "code"
      ? (node.script || "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && !line.startsWith("# kappapilot-"))
      : [];
  const codeExt = node.kind === "code" ? node.script?.match(/^#\s*kappapilot-extension:\s*([a-z0-9.-]+)/m)?.[1] : undefined;
  const codeCli = node.kind === "code" && node.args?.[0] && /^[a-z0-9.-]+\.[a-z0-9.-]+$/i.test(node.args[0]) ? node.args[0] : undefined;
  const codeOutputs =
    node.kind === "code"
      ? (node.outputContract?.artifacts ?? []).map((p) => p.split(/[\\/]/).pop() || p)
      : [];
  const hasFooterChips = Boolean(
    execStatus ||
      debugResult ||
      data.pinned ||
      node.when ||
      ("onError" in node && node.onError === "continue") ||
      (isAgent && node.viewpoint) ||
      ("model" in node && node.model.kind === "pinned") ||
      ("outputContract" in node &&
        node.outputContract &&
        (node.outputContract.artifacts.length > 0 || node.outputContract.requireEvidence)),
  );
  const titleText = describeWorkflowNodeTitle(node, t("workflows.dag.join"), t("workflows.selectExpert"));
  const displayTitle = workflowNodeTitle(t, node, data.label);
  const summaryText = describeWorkflowNodeSummary(node, t("workflows.joinHint"));
  const badgeText = workflowNodeBadge(t, node, visual.badgeText);

  const branchHandles =
    node.kind === "if_else"
      ? [
          ...node.branches.map((b, index) => ({
            id: b.id,
            label: b.label || b.id,
            condition: b.condition,
            isElse: false,
            index,
          })),
          {
            id: node.defaultBranchId,
            label: t("workflows.v2.elseBranch", { defaultValue: "Else" }),
            condition: "",
            isElse: true,
            index: node.branches.length,
          },
        ]
      : null;

  const branchRows = branchHandles ? (
    <div className={preview ? "space-y-1" : "space-y-1.5"}>
      {branchHandles.map((b) => (
        <div
          key={b.id}
          className={cn(
            "relative flex items-center justify-between gap-2 rounded-xl border border-border-faint bg-surface-2/65",
            preview ? "px-2 py-1 text-[10px]" : "px-2.5 py-1.5 text-[11px]",
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: b.isElse ? "var(--muted)" : "var(--warn)" }}
            />
            <span className="truncate font-medium text-text">{b.label}</span>
          </div>
          {!preview && b.condition && (
            <code className="max-w-[115px] truncate rounded bg-surface px-1.5 py-0.5 font-mono text-[9px] text-muted">
              {b.condition}
            </code>
          )}
          {horizontal ? (
            <Handle
              type="source"
              id={b.id}
              position={Position.Right}
              style={{
                top: "50%",
                right: -12,
                backgroundColor: b.isElse ? "var(--muted)" : "var(--warn)",
              }}
              aria-label={`${node.id} branch ${b.id}`}
            />
          ) : (
            <Handle
              type="source"
              id={b.id}
              position={Position.Bottom}
              style={{
                left: `${((b.index + 0.5) / branchHandles.length) * 100}%`,
                bottom: -6,
                backgroundColor: b.isElse ? "var(--muted)" : "var(--warn)",
              }}
              aria-label={`${node.id} branch ${b.id}`}
            />
          )}
        </div>
      ))}
    </div>
  ) : null;

  return (
    <div
      style={selected || execStatus ? undefined : visual.cardTintStyle}
      className={`group relative ${preview ? "w-[224px]" : "w-[272px]"} rounded-2xl border bg-surface/95 text-text backdrop-blur-xs transition-all duration-150 ${
        selected
          ? "border-accent ring-2 ring-accent/30 shadow-[0_12px_28px_-10px_color-mix(in_srgb,var(--accent)_35%,transparent)]"
          : execRing ||
            "shadow-[0_2px_10px_-3px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-8px_rgba(0,0,0,0.14)]"
      }`}
    >
      <Handle
        type="target"
        position={horizontal ? Position.Left : Position.Top}
        aria-label={t("workflows.canvas.inputHandle", { node: node.id })}
        style={{ backgroundColor: visual.accentColor }}
      />

      {/* Dify-style Header */}
      <div
        className={cn(
          "flex items-center gap-2.5",
          preview ? "px-3 py-2.5" : "px-3.5 pt-3 pb-2",
        )}
      >
        <span
          style={visual.iconBoxStyle}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl"
        >
          {visual.icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-semibold leading-tight text-text">{displayTitle}</span>
          </div>
          <span className="block truncate font-mono text-[10px] leading-tight text-muted" title={titleText}>
            {node.id}
            {displayTitle !== node.id && !preview ? ` · ${titleText}` : ""}
          </span>
        </div>
        <span
          style={visual.badgeStyle}
          className="shrink-0 rounded-md border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider"
        >
          {badgeText}
        </span>
        {!data.disabled && (
          <button
            type="button"
            title={t("workflows.removeNode")}
            aria-label={t("workflows.removeNode")}
            onClick={(event) => {
              event.stopPropagation();
              void flow.deleteElements({ nodes: [{ id: node.id }] });
            }}
            className={`nodrag nopan flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted transition-opacity hover:bg-error/10 hover:text-error ${
              selected ? "opacity-100" : "opacity-0 group-hover:opacity-100"
            }`}
          >
            <X size={12} />
          </button>
        )}
      </div>

      {preview ? (
        (branchRows || execStatus || debugResult) ? (
          <div className="px-2.5 pb-2">
            {branchRows}
            {!branchHandles && (execStatus || debugResult) && (
              <div className="flex flex-wrap items-center gap-1">
                {execStatus && (
                  <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-text">
                    {t(`workflows.status.${execStatus}`, { defaultValue: execStatus })}
                  </span>
                )}
                {!execStatus && debugResult && debugResult.status !== "needs_approval" && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-mono text-[9px] font-medium",
                      debugResult.status === "complete" ? "bg-ok/15 text-ok" : "bg-error/15 text-error",
                    )}
                  >
                    {debugResult.status === "complete" ? <Check size={9} /> : <AlertCircle size={9} />}
                    <span>{typeof debugResult.durationMs === "number" ? `${debugResult.durationMs}ms` : debugResult.status}</span>
                  </span>
                )}
              </div>
            )}
          </div>
        ) : null
      ) : (
      /* Rich Typed Body Preview */
      <div className="px-3 pb-3">
        {branchRows ?? (
          <div className="rounded-xl border border-border-faint bg-surface-2/60 px-2.5 py-2">
            {node.kind === "http" ? (
              <div className="flex items-center gap-1.5">
                <span
                  style={getHttpMethodStyle(node.method)}
                  className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold"
                >
                  {node.method}
                </span>
                <span className="truncate font-mono text-[11px] text-text">{httpPreviewUrl}</span>
              </div>
            ) : node.kind === "code" ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="inline-block rounded bg-ok/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase text-ok">
                    {node.language}
                  </span>
                  <div className="flex items-center gap-1 font-mono text-[9px] text-muted">
                    {node.args && node.args.length > 0 && (
                      <span className="rounded bg-surface px-1 py-0.2">
                        {t("workflows.canvas.argsCount", { count: node.args.length, defaultValue: "{{count}} args" })}
                      </span>
                    )}
                    {codeLines.length > 0 && (
                      <span className="rounded bg-surface px-1 py-0.2">{codeLines.length}L</span>
                    )}
                  </div>
                </div>
                <div className="truncate rounded-lg border border-border-faint/80 bg-surface px-2 py-1 font-mono text-[9.5px] leading-[1.45] text-text/85">
                  {node.scriptPath
                    ? node.scriptPath
                    : codeCli
                      ? `${codeCli}${codeOutputs.length ? ` -> ${codeOutputs.join(", ")}` : ""}`
                      : codeExt
                        ? `${codeExt}${codeOutputs.length ? ` -> ${codeOutputs.join(", ")}` : ""}`
                        : codeOutputs.length > 0
                          ? `-> ${codeOutputs.join(", ")}`
                          : codeLines.slice(0, 2).join(" · ") || summaryText || data.label}
                </div>
              </div>
            ) : node.kind === "tool" ? (
              <div className="space-y-1">
                <div className="flex items-center gap-1 font-mono text-[10px] font-medium text-accent">
                  <span className="truncate rounded bg-surface px-1.5 py-0.5">{node.serverId}</span>
                  <span className="text-muted">/</span>
                  <span className="truncate text-text">{node.toolName}</span>
                </div>
                {node.arguments && Object.keys(node.arguments).length > 0 && (
                  <p className="truncate font-mono text-[9.5px] text-muted">
                    {Object.keys(node.arguments).join(", ")}
                  </p>
                )}
              </div>
            ) : node.kind === "template" ? (
              <div className="space-y-1">
                <span className="inline-block rounded bg-surface px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase text-accent">
                  {node.template}
                </span>
                <p className="line-clamp-2 font-mono text-[10px] leading-snug text-muted">
                  {node.source || summaryText || data.label}
                </p>
              </div>
            ) : node.kind === "loop" ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="rounded bg-surface px-1.5 py-0.5 font-mono font-medium text-warn">
                    {node.mode}
                  </span>
                  <span className="font-mono text-muted">
                    {t("workflows.canvas.loopSummary", {
                      count: node.bodyNodes.length,
                      max: node.maxIterations,
                      defaultValue: "{{count}} step · max {{max}}",
                    })}
                  </span>
                </div>
                <p className="truncate font-mono text-[10px] text-muted">
                  {node.itemsExpr || node.conditionExpr || summaryText || data.label}
                </p>
              </div>
            ) : (
              <p className="line-clamp-2 text-[11px] leading-relaxed text-text/90">{summaryText || data.label}</p>
            )}
          </div>
        )}

        {/* Compact Capability / Status / Wiring Chips */}
        {hasFooterChips && (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            {execStatus && (
              <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-text">
                {t(`workflows.status.${execStatus}`, { defaultValue: execStatus })}
              </span>
            )}
            {!execStatus && debugResult && debugResult.status !== "needs_approval" && (
              <span
                className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-mono text-[9px] font-medium ${
                  debugResult.status === "complete"
                    ? "bg-ok/15 text-ok"
                    : "bg-error/15 text-error"
                }`}
              >
                {debugResult.status === "complete" ? <Check size={9} /> : <AlertCircle size={9} />}
                <span>
                  {typeof debugResult.durationMs === "number"
                    ? `${debugResult.durationMs}ms`
                    : debugResult.status}
                </span>
              </span>
            )}
            {data.pinned && (
              <span className="inline-flex items-center gap-0.5 rounded-md bg-ok/15 px-1.5 py-0.5 text-[9px] font-medium text-ok">
                <Pin size={9} />
                {t("workflows.studio.pinnedTag", { defaultValue: "Pinned" })}
              </span>
            )}
            {"onError" in node && node.onError === "continue" && (
              <span className="rounded-md bg-warn/15 px-1.5 py-0.5 font-mono text-[9px] text-warn">
                {t("workflows.studio.onErrorContinueTag", { defaultValue: "onError:continue" })}
              </span>
            )}
            {node.when && (
              <span className="rounded-md bg-warn/15 px-1.5 py-0.5 font-mono text-[9px] font-medium text-warn">
                {node.when.branchId}
              </span>
            )}
            {"model" in node && node.model.kind === "pinned" && (
              <span className="max-w-[140px] truncate rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[9px] text-muted">
                {node.model.modelId.split("/").pop()}
              </span>
            )}
            {isAgent && node.viewpoint && (
              <span
                className="inline-flex items-center gap-0.5 rounded-md bg-surface-2 px-1.5 py-0.5 text-[9px] text-muted"
                title={node.viewpoint}
              >
                <Eye size={9} />
                {t("workflows.canvas.viewpointTag", { defaultValue: "Viewpoint" })}
              </span>
            )}
            {"outputContract" in node &&
              node.outputContract &&
              (node.outputContract.artifacts.length > 0 || node.outputContract.requireEvidence) && (
                <span className="inline-flex items-center gap-0.5 rounded-md bg-accent/10 px-1.5 py-0.5 text-[9px] text-accent">
                  <FileCheck2 size={9} />
                  {node.outputContract.artifacts.length > 0
                    ? `${node.outputContract.artifacts.length}`
                    : t("workflows.canvas.evidenceTag", { defaultValue: "Evidence" })}
                </span>
              )}
          </div>
        )}
      </div>
      )}

      {!branchHandles && (
        <Handle
          type="source"
          position={horizontal ? Position.Right : Position.Bottom}
          aria-label={t("workflows.canvas.outputHandle", { node: node.id })}
          style={{ backgroundColor: visual.accentColor }}
        />
      )}
    </div>
  );
}

function WorkflowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  selected,
  data,
}: EdgeProps<Edge<WorkflowEdgeData>>) {
  const { t } = useTranslation("pages");
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  const branchLabel = data?.branchLabel;
  const strokeStyle = branchLabel
    ? { ...style, stroke: selected ? "var(--accent)" : "var(--warn)" }
    : style;

  return (
    <>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={strokeStyle} />
      {(branchLabel || (selected && !data?.disabled)) && (
        <EdgeLabelRenderer>
          <div
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)` }}
            className="nodrag nopan pointer-events-auto absolute flex items-center gap-1"
          >
            {branchLabel && (
              <span className="rounded-full border border-warn/40 bg-surface/95 px-2 py-0.5 font-mono text-[10px] font-medium text-warn shadow-xs backdrop-blur-xs">
                {branchLabel}
              </span>
            )}
            {selected && !data?.disabled && data?.onRemove && (
              <button
                type="button"
                title={t("workflows.canvas.removeEdge")}
                aria-label={t("workflows.canvas.removeEdge")}
                onClick={(event) => {
                  event.stopPropagation();
                  data.onRemove?.(id);
                }}
                className="flex h-5 w-5 items-center justify-center rounded-full border border-error/40 bg-surface text-error shadow-sm hover:bg-error hover:text-accent-fg"
              >
                <X size={10} />
              </button>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { workflow: AssignmentNode };
const edgeTypes = { workflow: WorkflowEdge };
const deleteKeys = ["Backspace", "Delete"];
const PANEL_TOP_LEFT = "top-left" as const;
const PANEL_BOTTOM_CENTER = "bottom-center" as const;

export function connectWorkflowNodes(
  definition: WorkflowDefinition,
  source: string,
  target: string,
  sourceHandle?: string | null,
): WorkflowDefinition {
  if (source === target) throw new Error("self");
  const destination = definition.nodes.find((node) => node.id === target);
  const srcNode = definition.nodes.find((node) => node.id === source);
  if (!destination || !srcNode) throw new Error("missing");
  if (destination.dependsOn.includes(source)) throw new Error("duplicate");
  const when = srcNode.kind === "if_else" && sourceHandle ? { sourceNode: source, branchId: sourceHandle } : destination.when;
  const nodes = definition.nodes.map((node) =>
    node.id === target
      ? { ...node, dependsOn: [...node.dependsOn, source], ...(when ? { when } : {}) }
      : node,
  );
  if (layoutDag(nodes).invalid) throw new Error("cycle");
  return { ...definition, nodes };
}

type WorkflowGraph = Pick<WorkflowDefinition, "nodes" | "canvas" | "inputsSchema">;

type WorkflowCanvasProps = {
  selectedNode: string | null;
  executions?: readonly WorkflowNodeExecution[];
  onSelectNode: (id: string | null) => void;
} & (
  | { preview: true; definition: WorkflowGraph }
  | {
    preview?: false;
    definition: WorkflowDefinition;
    disabled: boolean;
    debugResults?: Record<string, WorkflowNodeTestResult>;
    pinnedNodeIds?: readonly string[];
    onChange: (definition: WorkflowDefinition) => void;
    onAdd: (item: WorkflowPaletteItem, position: XYPosition) => void;
    onError: (message: string) => void;
  }
);

/** Use the direction of the saved connections for layouts written without an orientation. */
export function previewOrientation({ canvas, nodes }: WorkflowGraph): CanvasOrientation {
  const positions = canvas?.positions;
  if (!positions) return "TB";
  let horizontal = 0;
  let vertical = 0;
  for (const node of nodes) {
    const to = positions[node.id];
    if (!to) continue;
    for (const source of node.dependsOn) {
      const from = positions[source];
      if (!from) continue;
      horizontal += Math.abs(to.x - from.x);
      vertical += Math.abs(to.y - from.y);
    }
  }
  return vertical > horizontal ? "TB" : "LR";
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

function Canvas(props: WorkflowCanvasProps) {
  const { definition, selectedNode, executions, onSelectNode, preview } = props;
  const editor = props.preview ? undefined : props;
  const editorDefinition = editor?.definition;
  const { debugResults, pinnedNodeIds, onChange } = editor ?? {};
  const disabled = editor?.disabled ?? true;
  const { t } = useTranslation("pages");
  const selectNodeLabel = t(preview ? "workflows.canvas.viewNode" : "workflows.canvas.selectNode");
  const flow = useReactFlow<CanvasNode>();
  const { zoom } = useViewport();
  const canvasRef = useRef<HTMLDivElement>(null);
  const graph = useMemo(() => layoutDag(definition.nodes), [definition.nodes]);
  const [nodes, setNodes] = useState<CanvasNode[]>([]);
  const [edges, setEdges] = useState<Edge<WorkflowEdgeData>[]>([]);
  const [selectedEdge, setSelectedEdge] = useState<Edge | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [editorOrientation, setOrientation] = useState<CanvasOrientation>("LR");
  const orientation = preview ? previewOrientation(definition) : editorOrientation;

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    let width = element.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? width;
      if (width > 0 && next > 0 && Math.abs(next - width) > 1) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            void flow.fitView({ padding: preview ? 0.12 : 0.2, maxZoom: 1 });
          });
        });
      }
      width = next;
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [flow, preview]);

  const removeEdges = useCallback(
    (removed: { source: string; target: string }[]) => {
      if (!onChange || !editorDefinition) return;
      onChange({
        ...editorDefinition,
        nodes: editorDefinition.nodes.map((node) => ({
          ...node,
          dependsOn: node.dependsOn.filter(
            (source) => !removed.some((edge) => edge.source === source && edge.target === node.id),
          ),
          ...(node.when && removed.some((edge) => edge.source === node.when?.sourceNode && edge.target === node.id)
            ? { when: null }
            : {}),
        })),
      });
      setSelectedEdge(null);
      setConnectionError(null);
    },
    [editorDefinition, onChange],
  );

  useEffect(() => {
    const statusMap = new Map(executions?.map((e) => [e.node.id, e.status]));
    const pinnedSet = new Set(pinnedNodeIds ?? []);
    setNodes(
      graph.positions.map(({ node, rank, column }) => ({
        id: node.id,
        type: "workflow",
        position: definition.canvas?.positions[node.id] ?? defaultCanvasPosition(rank, column, orientation, Boolean(preview)),
        selected: selectedNode === node.id,
        data: {
          definition: node,
          orientation,
          disabled,
          executionStatus: statusMap.get(node.id),
          debugResult: debugResults?.[node.id],
          pinned: pinnedSet.has(node.id),
          preview: Boolean(preview),
          label: workflowNodeTitle(t, node),
        },
      })),
    );
    setEdges(
      definition.nodes.flatMap((node) =>
        node.dependsOn.map((source) => {
          const branchLabel = node.when?.sourceNode === source ? node.when.branchId : undefined;
          const targetStatus = statusMap.get(node.id);
          const sourceStatus = statusMap.get(source);
          const animated = Boolean(
            executions &&
              (targetStatus === "running" ||
                targetStatus === "preparing" ||
                targetStatus === "dispatching" ||
                (sourceStatus === "complete" && targetStatus === "queued")),
          );
          const id = `${source}->${node.id}`;
          return {
            id,
            type: "workflow",
            source,
            ...(branchLabel ? { sourceHandle: branchLabel } : {}),
            target: node.id,
            animated,
            markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
            selected: selectedEdge?.id === id,
            data: {
              branchLabel,
              disabled,
              onRemove: () => removeEdges([{ source, target: node.id }]),
            },
          };
        }),
      ),
    );
  }, [debugResults, definition, disabled, executions, graph, orientation, pinnedNodeIds, preview, removeEdges, selectedEdge?.id, selectedNode, t]);

  const applyAutoLayout = useCallback(
    (nextOrientation: CanvasOrientation) => {
      if (!onChange || !editorDefinition) return;
      const positions = Object.fromEntries(
        graph.positions.map(({ node, rank, column }) => [
          node.id,
          defaultCanvasPosition(rank, column, nextOrientation, Boolean(preview)),
        ]),
      );
      onChange({ ...editorDefinition, canvas: { positions } });
      requestAnimationFrame(() => void flow.fitView({ padding: 0.22, maxZoom: 1, duration: 240 }));
    },
    [editorDefinition, flow, graph.positions, onChange, preview],
  );

  const connect = (connection: Connection) => {
    if (!onChange || !editorDefinition || disabled) return;
    try {
      onChange(connectWorkflowNodes(editorDefinition, connection.source, connection.target, connection.sourceHandle));
      setConnectionError(null);
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : "missing";
      setConnectionError(
        code === "self"
          ? t("workflows.canvas.errors.self")
          : code === "duplicate"
            ? t("workflows.canvas.errors.duplicate")
            : code === "cycle"
              ? t("workflows.canvas.errors.cycle")
              : t("workflows.canvas.errors.missing"),
      );
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as globalThis.Node | null)) return;
    setIsDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    if (!editor || disabled) return;
    try {
      let item: unknown = getActivePaletteDragItem();
      if (!item) {
        const raw =
          event.dataTransfer.getData(WORKFLOW_PALETTE_TYPE) || event.dataTransfer.getData("text/plain");
        if (raw) item = JSON.parse(raw);
      }
      if (typeof item !== "object" || item === null || !("kind" in item)) return;
      const paletteItem = item as WorkflowPaletteItem;
      const position = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      if (paletteItem.kind === "module" && "id" in paletteItem && typeof paletteItem.id === "string") {
        editor.onAdd({ kind: "module", id: paletteItem.id }, position);
      } else if (paletteItem.kind !== "module") {
        editor.onAdd({ kind: paletteItem.kind }, position);
      }
    } catch {
      editor.onError(t("workflows.canvas.errors.module"));
    } finally {
      setActivePaletteDragItem(null);
    }
  };

  const nodePicker = <select
    aria-label={selectNodeLabel}
    disabled={!preview && disabled}
    className={cn(
      "min-w-0 bg-transparent text-[11px] text-text outline-none focus:text-accent",
      preview ? "max-w-[260px] flex-1" : "max-w-[168px] font-mono",
    )}
    value={selectedNode ?? ""}
    onChange={(event) => {
      setSelectedEdge(null);
      const id = event.target.value || null;
      onSelectNode(id);
      const node = preview && id ? flow.getNode(id) : undefined;
      const canvas = canvasRef.current;
      if (!node || !canvas) return;
      const view = flow.getViewport();
      const width = node.measured?.width ?? (preview ? 224 : 272);
      const height = node.measured?.height ?? 0;
      const left = view.x + node.position.x * view.zoom;
      const top = view.y + node.position.y * view.zoom;
      if (left < 0 || top < 0 || left + width * view.zoom > canvas.clientWidth
          || top + height * view.zoom > canvas.clientHeight) {
        void flow.setCenter(node.position.x + width / 2, node.position.y + height / 2, { zoom: view.zoom, duration: 150 });
      }
    }}>
    <option value="">{selectNodeLabel}</option>
    {definition.nodes.map((node) => {
      const title = workflowNodeTitle(t, node);
      return <option key={node.id} value={node.id}>{title === node.id ? node.id : `${title} · ${node.id}`}</option>;
    })}
  </select>;

  const zoomButtons = <>
    <button type="button" onClick={() => void flow.zoomOut({ duration: 150 })}
      title={t("workflows.canvas.zoomOut")} aria-label={t("workflows.canvas.zoomOut")}
      className="flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-text">
      <Minus size={13} />
    </button>
    <button type="button" onClick={() => void flow.zoomTo(1, { duration: 150 })}
      title={t("workflows.canvas.resetZoom")}
      className="min-w-[44px] rounded-full px-1.5 py-1 text-center font-mono text-[11px] font-medium text-text hover:bg-surface-2">
      {Math.round(zoom * 100)}%
    </button>
    <button type="button" onClick={() => void flow.zoomIn({ duration: 150 })}
      title={t("workflows.canvas.zoomIn")} aria-label={t("workflows.canvas.zoomIn")}
      className="flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-text">
      <Plus size={13} />
    </button>
  </>;

  const fitButton = <button type="button" disabled={definition.nodes.length === 0}
    onClick={() => void flow.fitView({ padding: preview ? 0.12 : 0.22, maxZoom: 1, duration: 200 })}
    title={t("workflows.canvas.fitView")} aria-label={t("workflows.canvas.fitView")}
    className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-text hover:bg-surface-2 disabled:opacity-40">
    <Maximize2 size={12} />
    {!preview && <span className="hidden sm:inline">{t("workflows.canvas.fitView")}</span>}
  </button>;

  return (
    <section
      aria-label={t("workflows.canvas.title")}
      className={preview
        ? "relative flex h-[min(60dvh,540px)] min-h-[320px] min-w-0 flex-col overflow-hidden rounded-card border border-border bg-bg"
        : "relative flex min-h-[480px] lg:min-h-0 lg:h-full min-w-0 flex-1 flex-col overflow-hidden bg-bg"}
    >
      {preview && <div className="flex shrink-0 items-center justify-between gap-1 border-b border-border bg-surface px-2 py-1.5">
        {nodePicker}
        <div className="flex shrink-0 items-center">{zoomButtons}{fitButton}</div>
      </div>}
      <div
        ref={canvasRef}
        className={`workflow-canvas relative ${preview ? "min-h-0" : "min-h-[420px]"} flex-1 w-full min-w-0 transition-all ${
          isDragOver ? "ring-2 ring-inset ring-accent/60 bg-accent/5" : ""
        }`}
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {definition.nodes.length === 0 && !isDragOver && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6">
            <div className="max-w-sm rounded-2xl border border-dashed border-border bg-surface/90 px-6 py-5 text-center shadow-sm backdrop-blur-xs">
              <MousePointerClick size={22} className="mx-auto mb-2 text-accent/80" />
              <p className="text-xs font-medium leading-relaxed text-text">{t("workflows.canvas.empty")}</p>
            </div>
          </div>
        )}

        {isDragOver && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-accent/5 backdrop-blur-[1px]">
            <div className="flex items-center gap-2.5 rounded-2xl border-2 border-dashed border-accent bg-surface px-5 py-3.5 shadow-xl">
              <Plus size={18} className="animate-pulse text-accent" />
              <span className="text-xs font-medium text-text">
                {t("workflows.canvas.dropHere", { defaultValue: "Release to place component at cursor" })}
              </span>
            </div>
          </div>
        )}

        <ReactFlow<CanvasNode, Edge<WorkflowEdgeData>>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={(changes) => setNodes((current) => applyNodeChanges(changes, current))}
          onEdgesChange={(changes) => setEdges((current) => applyEdgeChanges(changes, current))}
          onConnect={preview ? undefined : connect}
          onDelete={({ nodes: removed, edges: removedEdges }) => {
            if (!onChange || !editorDefinition) return;
            const ids = new Set(removed.map((node) => node.id));
            onChange({
              ...editorDefinition,
              nodes: editorDefinition.nodes
                .filter((node) => !ids.has(node.id))
                .map((node) => ({
                  ...node,
                  dependsOn: node.dependsOn.filter(
                    (id) => !ids.has(id) && !removedEdges.some((edge) => edge.source === id && edge.target === node.id),
                  ),
                  ...(node.when &&
                  (ids.has(node.when.sourceNode) ||
                    removedEdges.some((edge) => edge.source === node.when?.sourceNode && edge.target === node.id))
                    ? { when: null }
                    : {}),
                })),
              canvas: {
                positions: Object.fromEntries(
                  Object.entries(definition.canvas?.positions ?? {}).filter(([id]) => !ids.has(id)),
                ),
              },
            });
            if (removed.length) onSelectNode(null);
            setSelectedEdge(null);
          }}
          onNodeClick={(_, node) => {
            setSelectedEdge(null);
            onSelectNode(node.id);
          }}
          onEdgeClick={preview ? undefined : (_, edge) => {
            setSelectedEdge(edge);
            onSelectNode(null);
          }}
          onPaneClick={preview ? undefined : () => {
            setSelectedEdge(null);
            onSelectNode(null);
          }}
          onNodeDragStop={editorDefinition && onChange ? (_, node) =>
            onChange({
              ...editorDefinition,
              canvas: { positions: { ...definition.canvas?.positions, [node.id]: node.position } },
            }) : undefined
          }
          nodesDraggable={!disabled}
          nodesConnectable={!disabled}
          edgesFocusable={!disabled}
          deleteKeyCode={disabled ? null : deleteKeys}
          fitView
          fitViewOptions={{ maxZoom: 1, padding: preview ? 0.12 : 0.22 }}
          minZoom={preview ? 0.1 : 0.25}
          maxZoom={2}
          connectOnClick={!disabled}
          zoomOnScroll={!preview}
          preventScrolling={!preview}
          proOptions={{ hideAttribution: true }}
          aria-label={t("workflows.canvas.title")}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />

          {!preview && <>
          <Panel position={PANEL_TOP_LEFT} className="!m-3">
            <div className="flex flex-wrap items-center gap-2 rounded-full border border-border/80 bg-surface/90 px-3 py-1.5 shadow-sm backdrop-blur-md">
              <span className="rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] font-medium text-muted">
                {t("workflows.dag.nodeCount", { count: definition.nodes.length })}
              </span>
              {(definition.inputsSchema?.length ?? 0) > 0 && (
                <span className="rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 font-mono text-[10px] font-medium text-accent">
                  {t("workflows.studio.inputsCountBadge", {
                    count: definition.inputsSchema?.length ?? 0,
                    defaultValue: "{{count}} inputs",
                  })}
                </span>
              )}
              {nodePicker}
            </div>
          </Panel>

          <Panel position={PANEL_BOTTOM_CENTER} className="!mb-3">
            <div className="flex flex-wrap items-center gap-1 rounded-full border border-border/80 bg-surface/92 px-2 py-1 shadow-lg backdrop-blur-md">
              {zoomButtons}
              <span className="mx-1 h-4 w-px bg-border" aria-hidden={true} />
              <button
                type="button"
                disabled={disabled || definition.nodes.length === 0}
                onClick={() => {
                  const next = orientation === "LR" ? "TB" : "LR";
                  setOrientation(next);
                  applyAutoLayout(next);
                }}
                title={t("workflows.canvas.toggleDirection", { defaultValue: "Toggle horizontal / vertical flow" })}
                aria-label={t("workflows.canvas.toggleDirection", { defaultValue: "Toggle horizontal / vertical flow" })}
                className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-muted hover:bg-surface-2 hover:text-text disabled:opacity-40"
              >
                {orientation === "LR" ? <ArrowLeftRight size={12} /> : <ArrowDownUp size={12} />}
                <span className="hidden md:inline font-mono text-[10px]">{orientation}</span>
              </button>
              <button
                type="button"
                disabled={disabled || definition.nodes.length === 0}
                onClick={() => applyAutoLayout(orientation)}
                title={t("workflows.canvas.autoLayout", { defaultValue: "Auto layout" })}
                className="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-text hover:bg-surface-2 disabled:opacity-40"
              >
                <LayoutGrid size={12} />
                <span className="hidden sm:inline">{t("workflows.canvas.autoLayout", { defaultValue: "Auto layout" })}</span>
              </button>
              {fitButton}
              <button
                type="button"
                disabled={disabled || !selectedEdge}
                onClick={() => {
                  if (selectedEdge) removeEdges([selectedEdge]);
                }}
                title={t("workflows.canvas.removeEdge")}
                className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors disabled:opacity-35 ${
                  selectedEdge ? "bg-error/12 text-error hover:bg-error/20" : "text-muted hover:bg-surface-2 hover:text-text"
                }`}
              >
                <Trash2 size={12} />
                <span className="hidden sm:inline">{t("workflows.canvas.removeEdge")}</span>
              </button>
            </div>
          </Panel>

          <MiniMap
            pannable
            zoomable
            className="hidden sm:block !m-3 !h-24 !w-36"
            aria-label={t("workflows.canvas.minimap", { defaultValue: "Workflow minimap" })}
          />
          </>}
        </ReactFlow>
      </div>

      {connectionError && (
        <p role="alert" className="shrink-0 border-t border-error/30 bg-error/5 px-4 py-2 text-xs text-error">
          {connectionError}
        </p>
      )}
      {graph.invalid && (
        <p role="alert" className="shrink-0 border-t border-warn/30 bg-warn/5 px-4 py-2 text-xs text-warn">
          {t("workflows.dag.invalid")}
        </p>
      )}
    </section>
  );
}
