import { useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { taskLanes, type TaskKind, type TaskLane, type TaskSummary } from "@/lib/tasks";

const laneTones: Record<TaskLane, string> = {
  attention: "bg-warn/10 text-warn",
  upcoming: "bg-surface-2 text-muted",
  active: "bg-accent/10 text-accent",
  ended: "bg-surface-2 text-muted",
};

export const taskKinds: TaskKind[] = ["conversation", "workflow", "calculation"];

export function TaskTypeFilter({ value, onChange }: { value: TaskKind | ""; onChange: (kind: TaskKind | "") => void }) {
  const { t } = useTranslation("pages");
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label={t("tasks.filterType")}>
      {(["", ...taskKinds] as const).map((kind) => (
        <button
          key={kind}
          type="button"
          aria-pressed={kind === value}
          className={cn(
            "min-h-9 rounded-input border border-border px-2.5 text-xs font-medium sm:min-h-8",
            kind === value ? "bg-accent/10 text-accent" : "text-muted hover:bg-surface-2",
          )}
          onClick={() => onChange(kind)}
        >
          {kind ? t(`tasks.kind.${kind}`) : t("tasks.allTypes")}
        </button>
      ))}
    </div>
  );
}

export function TaskCard({
  task,
  showOwner = false,
  canManage = false,
  selectable = false,
  selected = false,
  onSelectChange,
  onArchive,
  onDelete,
}: {
  task: TaskSummary;
  showOwner?: boolean;
  canManage?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onSelectChange?: (checked: boolean) => void;
  onArchive?: (task: TaskSummary, archived: boolean) => void | Promise<void>;
  onDelete?: (task: TaskSummary) => void | Promise<void>;
}) {
  const { t, i18n } = useTranslation("pages");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const date = task.updatedAt ? new Date(task.updatedAt) : null;
  const dateLabel = date?.toLocaleString(i18n.language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const canArchive = canManage && Boolean(onArchive) && Boolean(task.runId) && (task.kind === "workflow" || task.kind === "calculation");
  const canDelete = canManage && Boolean(onDelete) && Boolean(task.runId || task.draftId || (task.kind === "conversation" && task.sessionId));

  const runAction = async (fn: () => void | Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
      setConfirmingDelete(false);
    }
  };

  return (
    <div className={cn(
      "min-w-0 rounded-card border border-border bg-surface text-text hover:border-accent/40 hover:bg-surface-2",
      selected && "border-accent/60 bg-accent/5",
      task.archivedAt && "opacity-85",
    )}>
      <div className="flex items-start gap-1.5 px-3 py-2.5">
        {selectable && onSelectChange && (
          <input
            type="checkbox"
            checked={selected}
            aria-label={t("tasks.selectTask", { title: task.title })}
            onChange={(event) => onSelectChange(event.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--color-accent)]"
          />
        )}
        <Link to={task.href} className="min-w-0 flex-1 block">
        <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-muted">{t(`tasks.kind.${task.kind}`)}</span>
            {task.archivedAt && (
              <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-muted">
                {t("tasks.archivedBadge")}
              </span>
            )}
          </div>
          <span
            className={cn(
              "rounded-md px-1.5 py-0.5 font-medium",
              task.status === "failed" ? "bg-error/10 text-error" : laneTones[task.lane],
            )}
          >
            {t(`tasks.status.${task.status}`)}
          </span>
        </div>
        <p className="mt-1 line-clamp-2 break-all text-sm font-medium leading-snug">{task.title}</p>
        {showOwner && (
          <p className="mt-1 truncate text-xs text-muted">
            {task.sessionTitle ?? task.sessionId ?? t("tasks.unassigned")}
          </p>
        )}
        <div className="mt-1 flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-xs text-muted">
          {task.progress && (
            <span className="min-w-0 break-all">
              {t("tasks.progress", task.progress)}
              {task.progress.step ? ` · ${task.progress.step}` : ""}
            </span>
          )}
          {task.surface && <span>{t(`tasks.surface.${task.surface}`)}</span>}
          {date && (
            <time className="ml-auto" dateTime={date.toISOString()}>
              {dateLabel}
            </time>
          )}
        </div>
        </Link>
      </div>
      {(canArchive || canDelete) && (
        <div className="flex flex-wrap items-center justify-end gap-1 border-t border-border/60 px-2.5 py-1.5">
          {confirmingDelete ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => onDelete && void runAction(() => onDelete(task))}
                className="rounded-input bg-error/10 px-2 py-1 text-xs font-medium text-error hover:bg-error/20 disabled:opacity-50"
              >
                {t("tasks.confirmDelete")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmingDelete(false)}
                className="rounded-input border border-border px-2 py-1 text-xs text-muted hover:bg-surface-2"
              >
                {t("tasks.cancel")}
              </button>
            </>
          ) : (
            <>
              {canArchive && onArchive && (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={task.archivedAt ? t("tasks.unarchive") : t("tasks.archive")}
                  title={task.archivedAt ? t("tasks.unarchive") : t("tasks.archive")}
                  onClick={() => void runAction(() => onArchive(task, !task.archivedAt))}
                  className="inline-flex items-center gap-1 rounded-input px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-text disabled:opacity-50"
                >
                  {task.archivedAt ? <ArchiveRestore size={13} aria-hidden /> : <Archive size={13} aria-hidden />}
                  <span>{task.archivedAt ? t("tasks.unarchive") : t("tasks.archive")}</span>
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={t("tasks.deleteTask")}
                  title={t("tasks.deleteTask")}
                  onClick={() => setConfirmingDelete(true)}
                  className="inline-flex items-center gap-1 rounded-input px-2 py-1 text-xs text-muted hover:bg-error/10 hover:text-error disabled:opacity-50"
                >
                  <Trash2 size={13} aria-hidden />
                  <span>{t("tasks.deleteTask")}</span>
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function TaskLaneSection({ lane, tasks, children }: { lane: TaskLane; tasks: TaskSummary[]; children: ReactNode }) {
  const { t } = useTranslation("pages");
  return (
    <section aria-label={t(`tasks.lane.${lane}`)} className="min-w-0 rounded-card border border-border bg-surface-2/50 p-2">
      <div className="mb-2 flex items-center justify-between gap-2 border-b border-border px-1 pb-2">
        <h2 className="text-sm font-semibold">{t(`tasks.lane.${lane}`)}</h2>
        <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", laneTones[lane])}>{tasks.length}</span>
      </div>
      {tasks.length ? children : <p className="px-1 py-2 text-xs text-muted">{t("tasks.emptyLane")}</p>}
    </section>
  );
}

export function TaskLaneButtons({ tasks, lane, onChange }: { tasks: TaskSummary[]; lane?: TaskLane; onChange: (lane: TaskLane) => void }) {
  const { t } = useTranslation("pages");
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("tasks.filterStatus")}>
      {taskLanes.map((key) => (
        <button
          type="button"
          key={key}
          aria-pressed={key === lane}
          className={cn(
            "min-h-9 rounded-input border border-border px-2 text-xs font-medium sm:min-h-7",
            key === lane ? laneTones[key] : "text-muted hover:bg-surface-2",
          )}
          onClick={() => onChange(key)}
        >
          {t(`tasks.lane.${key}`)} <span className="tabular-nums">{tasks.filter((task) => task.lane === key).length}</span>
        </button>
      ))}
    </div>
  );
}
