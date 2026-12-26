import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Folder,
  MoreHorizontal,
  Pencil,
  Pin,
  Search,
  Trash2,
} from "lucide-react";
import type { SessionMeta } from "@ai4s/sdk";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { cn } from "@/lib/cn";
import { useRuntimeStore } from "@/lib/runtime";
import { timeAgo } from "@/lib/relativeTime";
import { openProjectFolder, renameProject, type ProjectInfo } from "@/lib/tauri";
import { isGatewayWeb, signedInAccount } from "@/lib/webMode";
import { useOpenSession } from "@/lib/useOpenSession";
import { pathKey } from "@/lib/workspacePath";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { RemoveProjectDialog } from "@/components/sidebar/RemoveProjectDialog";

/** The last path segment (folder name) of an absolute workspace path. */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

interface Row extends ProjectInfo {
  updated: number;
  sessions: SessionMeta[];
}

type ArchiveTab = "active" | "archived" | "all";
const archiveTabs: readonly ArchiveTab[] = ["active", "archived", "all"];

export function ProjectsPage() {
  const { t } = useTranslation(["nav", "common"]);
  const openSession = useOpenSession();
  const projects = useRuntimeStore((s) => s.projects);
  const sessions = useRuntimeStore((s) => s.sessions);
  const webReadOnly = useRuntimeStore((s) => s.webReadOnly);
  const setProjectPinned = useRuntimeStore((s) => s.setProjectPinned);
  const setProjectArchived = useRuntimeStore((s) => s.setProjectArchived);
  const deleteProject = useRuntimeStore((s) => s.deleteProject);

  const [query, setQuery] = useState("");
  const [archiveTab, setArchiveTab] = useState<ArchiveTab>("active");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<ProjectInfo | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmBatchRemove, setConfirmBatchRemove] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const canArchive = !webReadOnly && signedInAccount() === null;

  // A stable "now" for the render pass so every row formats against one instant.
  const now = Date.now();

  // Top-level sessions grouped by their workspace path, newest first.
  const sessionsByPath = useMemo(() => {
    const map = new Map<string, SessionMeta[]>();
    for (const s of sessions) {
      if (s.parentId || !s.directory) continue;
      // Grouped by comparison key: on Windows the sidecar's `directory` and the
      // project's own path name one folder in two spellings (#76).
      const key = pathKey(s.directory);
      const list = map.get(key) ?? [];
      list.push(s);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
    }
    return map;
  }, [sessions]);

  const searchedRows: Row[] = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects
      .map((p) => {
        const projectSessions = sessionsByPath.get(pathKey(p.path)) ?? [];
        const latest = projectSessions[0]?.updated ?? 0;
        return { ...p, sessions: projectSessions, updated: Math.max(latest, p.createdAt) };
      })
      .filter((p) => !q || p.name.toLowerCase().includes(q))
      .sort((a, b) => b.updated - a.updated);
  }, [projects, sessionsByPath, query]);

  const activeCount = searchedRows.filter((p) => !p.archivedAt).length;
  const archivedCount = searchedRows.filter((p) => Boolean(p.archivedAt)).length;
  const rows = searchedRows.filter((p) =>
    archiveTab === "active" ? !p.archivedAt : archiveTab === "archived" ? Boolean(p.archivedAt) : true,
  );

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const visibleIds = new Set(rows.map((p) => p.id));
  const selectedRows = rows.filter((p) => selectedIds.includes(p.id));
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const archivableSelected = selectedRows.filter((p) => !p.archivedAt);
  const restorableSelected = selectedRows.filter((p) => Boolean(p.archivedAt));

  const toggleSelect = (id: string, checked: boolean) =>
    setSelectedIds((prev) =>
      checked
        ? [...new Set([...prev.filter((item) => visibleIds.has(item)), id])]
        : prev.filter((item) => item !== id && visibleIds.has(item)),
    );

  const toggleSelectAll = () =>
    setSelectedIds(allSelected ? [] : rows.map((p) => p.id));

  const runBatchArchive = async (archived: boolean) => {
    const targets = archived ? archivableSelected : restorableSelected;
    if (batchBusy || targets.length === 0) return;
    setBatchBusy(true);
    try {
      for (const p of targets) {
        await setProjectArchived(p.id, archived);
      }
      setSelectedIds([]);
    } finally {
      setBatchBusy(false);
    }
  };

  const runBatchRemove = async () => {
    if (batchBusy || selectedRows.length === 0) return;
    setConfirmBatchRemove(false);
    setBatchBusy(true);
    try {
      for (const p of selectedRows) {
        await deleteProject(p.id);
      }
      setSelectedIds([]);
    } finally {
      setBatchBusy(false);
    }
  };

  const submitRename = async (p: ProjectInfo, name: string) => {
    setRenamingId(null);
    const trimmed = name.trim();
    if (!trimmed || trimmed === p.name) return;
    try {
      await renameProject(p.id, trimmed);
      await useRuntimeStore.getState().refreshProjects();
    } catch {
      /* keep the old name on failure */
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-serif text-2xl leading-tight text-text">{t("projects.heading")}</h1>
          <div className="flex gap-1 rounded-input border border-border bg-surface p-0.5 text-xs" role="group" aria-label={t("projects.heading")}>
            {archiveTabs.map((tab) => {
              const label = tab === "active" ? t("projects.filterActive") : tab === "archived" ? t("projects.filterArchived") : t("projects.filterAll");
              const count = tab === "active" ? activeCount : tab === "archived" ? archivedCount : searchedRows.length;
              return (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={archiveTab === tab}
                  onClick={() => setArchiveTab(tab)}
                  className={cn(
                    "min-h-8 rounded-input px-2.5 font-medium transition-colors",
                    archiveTab === tab ? "bg-accent/10 text-accent" : "text-muted hover:bg-surface-2 hover:text-text",
                  )}
                >
                  {label} <span className="tabular-nums opacity-75">{count}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="relative mt-5">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("projects.pageSearch")}
            className="w-full rounded-full border border-border bg-surface py-2.5 pl-10 pr-4 text-sm text-text outline-none placeholder:text-muted focus:border-accent"
          />
        </div>

        {canArchive && rows.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={batchBusy}
              onClick={toggleSelectAll}
              className="rounded-input border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text hover:bg-surface-2 disabled:opacity-50"
            >
              {t(allSelected ? "projects.clearSelection" : "projects.selectAll", {
                count: allSelected ? selectedRows.length : rows.length,
              })}
            </button>
            {archivableSelected.length > 0 && (
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => void runBatchArchive(true)}
                className="inline-flex items-center gap-1 rounded-input border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text hover:bg-surface-2 disabled:opacity-50"
              >
                <Archive size={13} />
                {t("projects.archiveSelected", { count: archivableSelected.length })}
              </button>
            )}
            {restorableSelected.length > 0 && (
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => void runBatchArchive(false)}
                className="inline-flex items-center gap-1 rounded-input border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text hover:bg-surface-2 disabled:opacity-50"
              >
                <ArchiveRestore size={13} />
                {t("projects.restoreSelected", { count: restorableSelected.length })}
              </button>
            )}
            {!isGatewayWeb && selectedRows.length > 0 && (
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => setConfirmBatchRemove(true)}
                className="inline-flex items-center gap-1 rounded-input border border-error/30 bg-error/10 px-2.5 py-1 text-xs font-medium text-error hover:bg-error/20 disabled:opacity-50"
              >
                <Trash2 size={13} />
                {t("projects.removeSelected", { count: selectedRows.length })}
              </button>
            )}
          </div>
        )}

        {/* Column headers. The fixed 14rem Sources column would leave the name
            no width at all on a phone — below md it is dropped entirely. */}
        <div className="mt-6 grid grid-cols-[minmax(0,1fr)_4rem_auto] items-center gap-3 border-b border-border px-2 pb-2 text-xs font-medium text-muted md:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_5rem_6.5rem]">
          <span className="whitespace-nowrap">{t("projects.colName")}</span>
          <span className="hidden whitespace-nowrap md:block">{t("projects.colSources")}</span>
          <span className="whitespace-nowrap">{t("projects.colUpdated")}</span>
          <span />
        </div>

        {rows.length === 0 ? (
          <p className="px-2 py-10 text-center text-sm text-muted">{t("projects.noResults")}</p>
        ) : (
          <div className="divide-y divide-border">
            {rows.map((p) => {
              const open = expanded.has(p.id);
              const isArchived = Boolean(p.archivedAt);
              return (
                <div key={p.id}>
                  <div className="group grid grid-cols-[minmax(0,1fr)_4rem_auto] items-center gap-3 px-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_5rem_6.5rem]">
                    {/* Name (+ expand) */}
                    <div className="flex min-w-0 items-center gap-2">
                      {canArchive && (
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(p.id)}
                          aria-label={t("projects.selectRow", { name: p.name })}
                          onChange={(e) => toggleSelect(p.id, e.target.checked)}
                          className="h-3.5 w-3.5 shrink-0 accent-[var(--color-accent)]"
                        />
                      )}
                      <button
                        onClick={() => toggle(p.id)}
                        aria-label={p.name}
                        aria-expanded={open}
                        className="flex min-w-0 items-center gap-2 text-left outline-none"
                      >
                        {p.sessions.length > 0 ? (
                          open ? (
                            <ChevronDown size={14} className="shrink-0 text-muted" />
                          ) : (
                            <ChevronRight size={14} className="shrink-0 text-muted" />
                          )
                        ) : (
                          <Folder size={15} className="shrink-0 text-muted" />
                        )}
                        {renamingId === p.id ? null : (
                          <span className={cn("truncate text-sm font-medium", isArchived ? "text-muted" : "text-text")}>
                            {p.name}
                          </span>
                        )}
                      </button>
                      {renamingId === p.id && (
                        <RenameInput
                          defaultValue={p.name}
                          onSubmit={(v) => void submitRename(p, v)}
                          onCancel={() => setRenamingId(null)}
                        />
                      )}
                      {p.imported && (
                        <span
                          className="shrink-0 rounded bg-surface-2 px-1 text-[9px] uppercase tracking-wide text-muted"
                          title={p.importedFrom ?? p.path}
                        >
                          {t("projects.importedBadge")}
                        </span>
                      )}
                      {isArchived && (
                        <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted">
                          {t("projects.archivedBadge")}
                        </span>
                      )}
                    </div>

                    {/* Sources — click to open the folder in the OS file manager. */}
                    <div className="hidden min-w-0 md:block">
                      <button
                        onClick={() => void openProjectFolder(p.id)}
                        disabled={isGatewayWeb}
                        title={t("projects.openFolder", { path: p.path })}
                        className="inline-flex max-w-full items-center gap-1.5 truncate rounded-md border border-border bg-surface px-2 py-1 text-xs text-text outline-none enabled:hover:border-accent enabled:hover:bg-surface-2 disabled:cursor-default"
                      >
                        <Folder size={12} className="shrink-0 text-muted" />
                        <span className="truncate">{baseName(p.path)}</span>
                      </button>
                    </div>

                    {/* Updated */}
                    <span className="text-sm tabular-nums text-muted">{timeAgo(p.updated, now)}</span>

                    {/* Actions */}
                    <div className="flex items-center justify-end gap-0.5">
                      {canArchive && (
                        <button
                          type="button"
                          onClick={() => void setProjectArchived(p.id, !isArchived)}
                          aria-label={isArchived ? t("projects.unarchive") : t("projects.archive")}
                          title={isArchived ? t("projects.unarchive") : t("projects.archive")}
                          className="rounded p-1 text-muted opacity-0 outline-none hover:bg-surface-2 hover:text-text group-hover:opacity-100 max-md:opacity-100"
                        >
                          {isArchived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                        </button>
                      )}
                      {!isGatewayWeb && (
                        <>
                          <DropdownMenu.Root>
                            <DropdownMenu.Trigger asChild>
                              <button
                                aria-label={t("projects.more")}
                                title={t("projects.more")}
                                className="rounded p-1 text-muted opacity-0 outline-none hover:bg-surface-2 hover:text-text group-hover:opacity-100 data-[state=open]:opacity-100 max-md:opacity-100"
                              >
                                <MoreHorizontal size={15} />
                              </button>
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Portal>
                              <DropdownMenu.Content
                                align="end"
                                sideOffset={4}
                                className="z-50 min-w-[160px] rounded-card border border-border bg-surface p-1 text-[13px] text-text shadow-pop"
                              >
                                <DropdownMenu.Item
                                  onSelect={() => void setProjectArchived(p.id, !isArchived)}
                                  className="flex cursor-pointer items-center gap-2 rounded-input px-2 py-1.5 outline-none data-[highlighted]:bg-surface-2"
                                >
                                  {isArchived ? t("projects.unarchive") : t("projects.archive")}
                                </DropdownMenu.Item>
                                <DropdownMenu.Item
                                  onSelect={() => setConfirmRemove(p)}
                                  className="flex cursor-pointer items-center gap-2 rounded-input px-2 py-1.5 text-error outline-none data-[highlighted]:bg-surface-2"
                                >
                                  {t(p.importMode === "copy" ? "projects.removeCopy" : "projects.remove")}
                                </DropdownMenu.Item>
                              </DropdownMenu.Content>
                            </DropdownMenu.Portal>
                          </DropdownMenu.Root>
                          {!isArchived && (
                            <button
                              onClick={() => void setProjectPinned(p.id, !p.pinned)}
                              aria-label={p.pinned ? t("projects.unpin") : t("projects.pin")}
                              title={p.pinned ? t("projects.unpin") : t("projects.pin")}
                              className={cn(
                                "rounded p-1 outline-none hover:bg-surface-2",
                                p.pinned
                                  ? "text-accent opacity-100"
                                  : "text-muted opacity-0 hover:text-text group-hover:opacity-100 max-md:opacity-100",
                              )}
                            >
                              <Pin size={14} className={cn(p.pinned && "fill-current")} />
                            </button>
                          )}
                          <button
                            onClick={() => setRenamingId(p.id)}
                            aria-label={t("projects.rename")}
                            title={t("projects.rename")}
                            className="rounded p-1 text-muted opacity-0 outline-none hover:bg-surface-2 hover:text-text group-hover:opacity-100 max-md:opacity-100"
                          >
                            <Pencil size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Expanded sessions */}
                  {open && (
                    <div className="pb-2">
                      {p.sessions.length === 0 ? (
                        <p className="px-8 py-2 text-xs text-muted">{t("projects.noSessions")}</p>
                      ) : (
                        p.sessions.map((s) => (
                          <button
                            key={s.id}
                            onClick={() => openSession(s.id)}
                            className="grid w-full grid-cols-[minmax(0,1fr)_5rem_1.5rem] items-center gap-3 rounded-input py-1.5 pl-8 pr-2 text-left hover:bg-surface-2"
                          >
                            <span className="truncate text-sm text-text">{s.title}</span>
                            <span className="text-xs tabular-nums text-muted">{timeAgo(s.updated, now)}</span>
                            <ChevronRight size={14} className="justify-self-end text-muted" />
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {confirmRemove && (
        <RemoveProjectDialog project={confirmRemove} onClose={() => setConfirmRemove(null)} />
      )}
      {confirmBatchRemove && (
        <ConfirmDialog
          title={t("projects.batchRemoveTitle", { count: selectedRows.length })}
          body={t("projects.batchRemoveBody")}
          confirmLabel={t("projects.removeSelected", { count: selectedRows.length })}
          onConfirm={() => void runBatchRemove()}
          onCancel={() => setConfirmBatchRemove(false)}
        />
      )}
    </div>
  );
}

/** Inline rename input used in the Name cell. */
function RenameInput({
  defaultValue,
  onSubmit,
  onCancel,
}: {
  defaultValue: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <input
      ref={ref}
      autoFocus
      defaultValue={defaultValue}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter") onSubmit(e.currentTarget.value);
        else if (e.key === "Escape") onCancel();
      }}
      onBlur={(e) => onSubmit(e.currentTarget.value)}
      className="min-w-0 flex-1 rounded-input border border-accent/50 bg-surface px-2 py-0.5 text-sm text-text outline-none focus:border-accent"
    />
  );
}
