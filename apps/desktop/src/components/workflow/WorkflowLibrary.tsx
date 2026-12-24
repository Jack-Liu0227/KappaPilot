import { useCallback, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AlertCircle, ArrowUpRight, BookOpen, Box, Pencil, Play, Plus, Search, Sparkles, X } from "lucide-react";
import type { SavedWorkflow, WorkflowDefinition } from "@ai4s/sdk";
import { cn } from "@/lib/cn";
import { requiredConnectors, workflowNodes } from "@/lib/workflowTemplates";
import { workflowPresentation } from "@/lib/workflowPresentation";
import { DagThumbnail } from "./DagPreview";

export interface WorkflowLibraryEntry { id: string; definition: WorkflowDefinition; saved: SavedWorkflow | null }
const buttonClass = "inline-flex items-center gap-1.5 whitespace-nowrap rounded-input border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40 transition-colors";

export function WorkflowLibrary({
  builtin,
  featured = [],
  project,
  busy,
  loaded,
  missingConnectors = () => [],
  canRun,
  onEdit,
  onRun,
  onPromote,
  onNewWorkflow,
}: {
  builtin: WorkflowLibraryEntry[];
  featured?: string[];
  project: SavedWorkflow[];
  busy: boolean;
  loaded: boolean;
  missingConnectors?: (definition: WorkflowDefinition) => string[];
  canRun?: (definition: WorkflowDefinition) => boolean;
  onEdit: (entry: WorkflowLibraryEntry) => void;
  onRun?: (definition: WorkflowDefinition, title: string) => void;
  onPromote: (saved: SavedWorkflow) => void;
  onNewWorkflow?: () => void;
}) {
  const { t } = useTranslation("pages");
  const [showAll, setShowAll] = useState(false);
  const [activeTab, setActiveTab] = useState<"builtin" | "custom">("builtin");
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();

  function visibleRows(entries: WorkflowLibraryEntry[]) {
    return entries.flatMap((entry) => {
      const { definition, id, saved } = entry;
      const { title, description } = workflowPresentation(t, saved ? null : id, definition);
      const nodes = workflowNodes(definition.nodes);
      const experts = [...new Set(nodes.flatMap((node) => node.kind === "agent" ? [node.expertId] : []))];
      if (needle) {
        const values = [title, description, definition.title, definition.goal, id, ...experts];
        for (const node of nodes) {
          values.push(node.kind);
          if (node.kind === "tool") values.push(node.serverId + "/" + node.toolName);
        }
        if (!values.some((value) => value.toLowerCase().includes(needle))) return [];
      }
      return [{ entry, title, description, experts }];
    });
  }
  const curated = builtin.filter((entry) => featured.includes(entry.id));
  const filteredBuiltin = visibleRows(needle || showAll || !curated.length ? builtin : curated);
  const missing = [...new Set(filteredBuiltin.flatMap(({ entry }) => missingConnectors(entry.definition)))];
  const customRows = visibleRows(project.map((saved) => ({ id: saved.id, definition: saved.definition, saved })));

  const openEntryOnDoubleClick = useCallback(
    (entry: WorkflowLibraryEntry, event: MouseEvent<HTMLTableRowElement>) => {
      if (busy) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("button, a, input, select, textarea")) return;
      onEdit(entry);
    },
    [busy, onEdit],
  );

  return (
    <div className="min-w-0 space-y-4">
      {/* Segmented Switcher Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface px-4 py-3 shadow-xs">
        <div
          role="tablist"
          aria-label={t("workflows.title")}
          className="inline-flex rounded-lg border border-border bg-surface-2/70 p-1"
        >
          <button
            type="button"
            role="tab"
            id="tab-builtin"
            aria-selected={activeTab === "builtin"}
            aria-controls="panel-builtin"
            onClick={() => setActiveTab("builtin")}
            className={cn(
              "inline-flex items-center gap-2 rounded-md px-4 py-1.5 text-xs font-medium transition-all",
              activeTab === "builtin"
                ? "bg-surface text-text shadow-sm"
                : "text-muted hover:text-text",
            )}
          >
            <BookOpen size={14} className={activeTab === "builtin" ? "text-accent" : "text-muted"} />
            <span>{t("workflows.library.builtin")}</span>
            <span
              className={cn(
                "rounded-full px-1.5 py-0.2 font-mono text-[10px]",
                activeTab === "builtin" ? "bg-accent/15 text-accent" : "bg-surface text-muted",
              )}
            >
              {builtin.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            id="tab-custom"
            aria-selected={activeTab === "custom"}
            aria-controls="panel-custom"
            onClick={() => setActiveTab("custom")}
            className={cn(
              "inline-flex items-center gap-2 rounded-md px-4 py-1.5 text-xs font-medium transition-all",
              activeTab === "custom"
                ? "bg-surface text-text shadow-sm"
                : "text-muted hover:text-text",
            )}
          >
            <Box size={14} className={activeTab === "custom" ? "text-accent" : "text-muted"} />
            <span>{t("workflows.library.custom")}</span>
            <span
              className={cn(
                "rounded-full px-1.5 py-0.2 font-mono text-[10px]",
                activeTab === "custom" ? "bg-accent/15 text-accent" : "bg-surface text-muted",
              )}
            >
              {project.length}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1 sm:w-56 sm:flex-initial">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden={true} />
            <input
              type="search"
              aria-label={t("workflows.library.search", { defaultValue: "Filter workflows" })}
              placeholder={t("workflows.library.searchPlaceholder", { defaultValue: "Filter by name, goal, expert…" })}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="w-full rounded-input border border-border bg-surface-2/50 py-1.5 pl-8 pr-7 text-xs text-text outline-none placeholder:text-muted focus:border-accent focus:bg-surface"
            />
            {query && (
              <button
                type="button"
                aria-label={t("workflows.library.clearSearch", { defaultValue: "Clear filter" })}
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-text"
              >
                <X size={12} />
              </button>
            )}
          </div>
          {onNewWorkflow && (
            <button
              type="button"
              disabled={busy}
              onClick={onNewWorkflow}
              className="inline-flex items-center gap-1.5 rounded-input bg-accent px-3.5 py-2 text-xs font-medium text-accent-fg shadow-xs hover:bg-accent/90 disabled:opacity-40 transition-colors"
            >
              <Plus size={14} />
              {t("workflows.new")}
            </button>
          )}
        </div>
      </div>

      {/* Built-in Workflows View */}
      <div
        role="tabpanel"
        id="panel-builtin"
        aria-labelledby="tab-builtin"
        className={cn("min-w-0 space-y-3", activeTab !== "builtin" && "hidden")}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
          <div>
            <h2 className="font-serif text-xl text-text">{t("workflows.library.builtin")}</h2>
            <p className="mt-0.5 text-xs text-muted">{t("workflows.library.builtinHint")}</p>
          </div>
        </div>
        {!!curated.length && <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("workflows.library.scope")}>
          {[false, true].map((all) => <button type="button" key={String(all)} disabled={Boolean(needle)} aria-pressed={(showAll || Boolean(needle)) === all} className={buttonClass + " aria-pressed:border-accent/50 aria-pressed:bg-accent/10 aria-pressed:text-accent"} onClick={() => setShowAll(all)}>{t(all ? "workflows.library.allTemplates" : "workflows.library.recommended")} ({all ? builtin.length : curated.length})</button>)}
        </div>}
        {missing.length > 0 && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-warn/40 bg-warn/5 px-3.5 py-2.5 text-xs text-text"
          >
            <span className="inline-flex items-center gap-1.5">
              <AlertCircle size={14} className="shrink-0 text-warn" />
              <span>{t("workflows.mcpMissing", { names: missing.join(", ") })}</span>
            </span>
            <Link
              to="/settings/connectors"
              className="shrink-0 rounded-input border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-surface-2"
            >
              {t("workflows.configureMcp")}
            </Link>
          </div>
        )}

        <div className="min-w-0 overflow-x-auto rounded-card border border-border bg-surface shadow-xs">
          <table
            aria-label={t("workflows.library.builtin")}
            className="w-full border-collapse text-left text-xs"
          >
            <thead className="border-b border-border bg-surface-2/60 text-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t("workflows.name")}
                </th>
                <th scope="col" className="hidden px-4 py-3 font-medium sm:table-cell">
                  {t("workflows.templates.experts")}
                </th>
                <th scope="col" className="hidden px-4 py-3 font-medium sm:table-cell">
                  {t("workflows.nodes")}
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  {t("workflows.library.actions")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/80">
              {filteredBuiltin.map(({ entry, title, description, experts }) => {
                return (
                  <tr
                    key={entry.id}
                    onDoubleClick={(event) => openEntryOnDoubleClick(entry, event)}
                    title={t("workflows.library.doubleClickHint", { defaultValue: "Double-click row to edit workflow" })}
                    className="cursor-pointer transition-colors hover:bg-surface-2/40"
                  >
                    <th scope="row" className="max-w-sm px-4 py-3.5 font-medium text-text">
                      <div className="flex items-start gap-3">
                        <div className="hidden w-16 shrink-0 overflow-hidden rounded border border-border/70 bg-bg/60 p-1 sm:block">
                          <DagThumbnail nodes={entry.definition.nodes} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="break-words text-sm font-medium">{title}</span>
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-normal text-muted">
                              <Sparkles size={10} className="text-accent" />
                              {t(entry.saved ? "workflows.library.saved" : "workflows.library.shipped")}
                            </span>
                            {requiredConnectors(entry.definition).length > 0 && (
                              <span
                                className={cn(
                                  "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-medium",
                                  !missingConnectors(entry.definition).length
                                    ? "bg-surface-2 text-muted"
                                    : "bg-warn/15 text-warn",
                                )}
                              >
                                {requiredConnectors(entry.definition).join(", ")}
                              </span>
                            )}
                          </div>
                          {description && (
                            <p className="mt-1 line-clamp-2 font-normal text-[11px] leading-relaxed text-muted">
                              {description}
                            </p>
                          )}
                          <p className="mt-1 break-words text-[11px] font-normal text-muted sm:hidden">
                            {t("workflows.dag.nodeCount", { count: entry.definition.nodes.length })} · {experts.join(", ") || t("workflows.library.noExperts")}
                          </p>
                        </div>
                      </div>
                    </th>
                    <td className="hidden max-w-xs px-4 py-3.5 sm:table-cell">
                      <div className="flex flex-wrap gap-1">
                        {experts.map((expert) => (
                          <span
                            key={expert}
                            className="inline-block rounded-md border border-border bg-surface-2/70 px-1.5 py-0.5 font-mono text-[10px] text-text/80"
                          >
                            {expert}
                          </span>
                        ))}
                        {experts.length === 0 && (
                          <span className="text-xs text-muted">
                            {t("workflows.library.noExperts")}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="hidden px-4 py-3.5 sm:table-cell">
                      <span className="inline-flex items-center rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-text">
                        {entry.definition.nodes.length}
                      </span>
                    </td>
                    <td className="px-2 py-3.5 sm:px-4">
                      <div className="flex flex-col items-end gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                        <button
                          type="button"
                          className={buttonClass}
                          disabled={busy}
                          onClick={() => onEdit(entry)}
                        >
                          <Pencil size={12} />
                          {t("workflows.edit")}
                        </button>
                        {onRun && (
                          <button
                            type="button"
                            className={cn(
                              buttonClass,
                              canRun?.(entry.definition) && "border-accent/40 bg-accent/5 text-accent hover:bg-accent/10",
                            )}
                            disabled={busy || !(canRun?.(entry.definition) ?? true)}
                            onClick={() => onRun(entry.definition, title)}
                          >
                            <Play size={12} />
                            {t("tasks.sendToConversation")}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {loaded && filteredBuiltin.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-muted">
                    {needle
                      ? t("workflows.library.noMatch", { defaultValue: "No workflows match the current filter." })
                      : t("workflows.noSavedBuiltins")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Custom Workflows View */}
      <div
        role="tabpanel"
        id="panel-custom"
        aria-labelledby="tab-custom"
        className={cn("min-w-0 space-y-3", activeTab !== "custom" && "hidden")}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
          <div>
            <h2 className="font-serif text-xl text-text">{t("workflows.library.custom")}</h2>
            <p className="mt-0.5 text-xs text-muted">{t("workflows.library.customHint")}</p>
          </div>
        </div>

        <div className="min-w-0 overflow-x-auto rounded-card border border-border bg-surface shadow-xs">
          <table
            aria-label={t("workflows.library.custom")}
            className="w-full border-collapse text-left text-xs"
          >
            <thead className="border-b border-border bg-surface-2/60 text-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t("workflows.name")}
                </th>
                <th scope="col" className="hidden px-4 py-3 font-medium sm:table-cell">
                  {t("workflows.templates.experts")}
                </th>
                <th scope="col" className="hidden px-4 py-3 font-medium sm:table-cell">
                  {t("workflows.nodes")}
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  {t("workflows.library.actions")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/80">
              {customRows.map(({ entry, title, description, experts }) => {
                return (
                  <tr
                    key={entry.id}
                    onDoubleClick={(event) => openEntryOnDoubleClick(entry, event)}
                    title={t("workflows.library.doubleClickHint", { defaultValue: "Double-click row to edit workflow" })}
                    className="cursor-pointer transition-colors hover:bg-surface-2/40"
                  >
                    <th scope="row" className="max-w-sm px-4 py-3.5 font-medium text-text">
                      <div className="flex items-start gap-3">
                        <div className="hidden w-16 shrink-0 overflow-hidden rounded border border-border/70 bg-bg/60 p-1 sm:block">
                          <DagThumbnail nodes={entry.definition.nodes} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="break-words text-sm font-medium">{title}</span>
                            <span className="inline-flex shrink-0 items-center rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-normal text-accent">
                              {t("workflows.library.saved")}
                            </span>
                          </div>
                          {description && (
                            <p className="mt-1 line-clamp-2 font-normal text-[11px] leading-relaxed text-muted">
                              {description}
                            </p>
                          )}
                          <p className="mt-1 break-words text-[11px] font-normal text-muted sm:hidden">
                            {t("workflows.dag.nodeCount", { count: entry.definition.nodes.length })} · {experts.join(", ") || t("workflows.library.noExperts")}
                          </p>
                        </div>
                      </div>
                    </th>
                    <td className="hidden max-w-xs px-4 py-3.5 sm:table-cell">
                      <div className="flex flex-wrap gap-1">
                        {experts.map((expert) => (
                          <span
                            key={expert}
                            className="inline-block rounded-md border border-border bg-surface-2/70 px-1.5 py-0.5 font-mono text-[10px] text-text/80"
                          >
                            {expert}
                          </span>
                        ))}
                        {experts.length === 0 && (
                          <span className="text-xs text-muted">
                            {t("workflows.library.noExperts")}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="hidden px-4 py-3.5 sm:table-cell">
                      <span className="inline-flex items-center rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-text">
                        {entry.definition.nodes.length}
                      </span>
                    </td>
                    <td className="px-2 py-3.5 sm:px-4">
                      <div className="flex flex-col items-end gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                        <button
                          type="button"
                          className={buttonClass}
                          disabled={busy}
                          onClick={() => onEdit(entry)}
                        >
                          <Pencil size={12} />
                          {t("workflows.edit")}
                        </button>
                        {onRun && (
                          <button
                            type="button"
                            className={cn(
                              buttonClass,
                              canRun?.(entry.definition) && "border-accent/40 bg-accent/5 text-accent hover:bg-accent/10",
                            )}
                            disabled={busy || !(canRun?.(entry.definition) ?? true)}
                            onClick={() => onRun(entry.definition, title)}
                          >
                            <Play size={12} />
                            {t("tasks.sendToConversation")}
                          </button>
                        )}
                        {entry.saved && (
                          <button
                            type="button"
                            className={buttonClass}
                            disabled={busy}
                            onClick={() => {
                              if (entry.saved) onPromote(entry.saved);
                            }}
                          >
                            <ArrowUpRight size={12} />
                            {t("workflows.promote")}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {loaded && customRows.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-6 py-10 text-center text-muted">
                    <div className="mx-auto max-w-sm space-y-2">
                      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-muted">
                        <Box size={20} />
                      </div>
                      <p className="text-xs leading-relaxed text-muted">{t(needle ? "workflows.library.noMatch" : "workflows.noSavedProject")}</p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
