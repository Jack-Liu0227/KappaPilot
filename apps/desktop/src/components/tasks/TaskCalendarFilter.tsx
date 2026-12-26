import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import type { TaskSummary } from "@/lib/tasks";

export type TaskDateRange = "7d" | "30d" | "all";
const presetRanges: readonly TaskDateRange[] = ["7d", "30d", "all"];

export function toLocalDateKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function monthGridDays(year: number, monthIndex: number, todayKey: string) {
  const firstOfMonth = new Date(year, monthIndex, 1);
  const startOffset = firstOfMonth.getDay();
  const gridStart = new Date(year, monthIndex, 1 - startOffset);
  const cells: Array<{ dateKey: string; day: number; inMonth: boolean; isToday: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const dateKey = toLocalDateKey(cellDate.getTime());
    cells.push({
      dateKey,
      day: cellDate.getDate(),
      inMonth: cellDate.getMonth() === monthIndex,
      isToday: dateKey === todayKey,
    });
  }
  return cells;
}

export function TaskCalendarFilter({
  tasks,
  selectedDate,
  range,
  onSelectDate,
  onSelectRange,
}: {
  tasks: readonly TaskSummary[];
  selectedDate: string;
  range: TaskDateRange;
  onSelectDate: (dateKey: string) => void;
  onSelectRange: (range: TaskDateRange) => void;
}) {
  const { t, i18n } = useTranslation("pages");
  const containerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 640,
  );
  const [popoverLeft, setPopoverLeft] = useState(0);
  const now = new Date();
  const todayKey = toLocalDateKey(now.getTime());
  const yesterdayKey = toLocalDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime());

  const initialCursor = selectedDate ? new Date(`${selectedDate}T00:00:00`) : now;
  const [cursorYear, setCursorYear] = useState(initialCursor.getFullYear());
  const [cursorMonth, setCursorMonth] = useState(initialCursor.getMonth());

  const countsByDate = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (!task.updatedAt) continue;
      const key = toLocalDateKey(task.updatedAt);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [tasks]);

  const monthCells = useMemo(
    () => monthGridDays(cursorYear, cursorMonth, todayKey),
    [cursorYear, cursorMonth, todayKey],
  );

  const monthLabel = new Date(cursorYear, cursorMonth, 1).toLocaleDateString(i18n.language, {
    year: "numeric",
    month: "long",
  });

  const weekdays = useMemo(() => {
    // 2024-01-07 is a Sunday.
    return Array.from({ length: 7 }, (_, idx) =>
      new Date(2024, 0, 7 + idx).toLocaleDateString(i18n.language, { weekday: "narrow" }),
    );
  }, [i18n.language]);

  const shiftMonth = (delta: number) => {
    const moved = new Date(cursorYear, cursorMonth + delta, 1);
    setCursorYear(moved.getFullYear());
    setCursorMonth(moved.getMonth());
  };

  const buttonLabel = selectedDate
    ? selectedDate
    : range === "7d"
      ? t("tasks.date7d")
      : range === "30d"
        ? t("tasks.date30d")
        : t("tasks.dateAll");

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const vw = window.innerWidth;
      const mobile = vw < 640;
      setIsMobileViewport(mobile);
      if (mobile) {
        setPopoverLeft(0);
        return;
      }
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const margin = 12;
      const width = Math.min(288, Math.max(220, vw - margin * 2));
      const idealLeft = rect.left + width <= vw - margin ? 0 : rect.width - width;
      const minLeft = margin - rect.left;
      const maxLeft = vw - margin - width - rect.left;
      setPopoverLeft(Math.round(Math.max(minLeft, Math.min(maxLeft, idealLeft))));
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          aria-label={t("tasks.calendarFilter")}
          onClick={() => setOpen((prev) => !prev)}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 rounded-input border px-2.5 text-xs font-medium",
            selectedDate || range !== "7d"
              ? "border-accent/40 bg-accent/10 text-accent"
              : "border-border bg-surface text-text hover:bg-surface-2",
          )}
        >
          <CalendarDays size={14} aria-hidden />
          <span>{buttonLabel}</span>
        </button>
        {selectedDate && (
          <button
            type="button"
            aria-label={t("tasks.clearDate")}
            title={t("tasks.clearDate")}
            onClick={() => onSelectDate("")}
            className="inline-flex h-9 w-8 items-center justify-center rounded-input border border-border bg-surface text-muted hover:bg-surface-2 hover:text-text"
          >
            <X size={13} aria-hidden />
          </button>
        )}
      </div>

      {open && (
        <>
          {isMobileViewport && (
            <div
              aria-hidden
              onClick={() => setOpen(false)}
              className="fixed inset-0 z-40 bg-black/35 backdrop-blur-[1px]"
            />
          )}
          <div
            role="dialog"
            aria-modal={isMobileViewport || undefined}
            aria-label={t("tasks.calendarFilter")}
            style={isMobileViewport ? undefined : { left: `${popoverLeft}px` }}
            className={cn(
              "rounded-card border border-border bg-surface shadow-xl",
              isMobileViewport
                ? "fixed inset-x-3 top-1/2 z-50 mx-auto max-w-sm -translate-y-1/2 p-4"
                : "absolute z-30 mt-1.5 w-72 max-w-[calc(100vw-1.5rem)] p-3",
            )}
          >
            {isMobileViewport && (
              <div className="mb-3 flex items-center justify-between border-b border-border/70 pb-2">
                <span className="flex items-center gap-1.5 text-sm font-semibold text-text">
                  <CalendarDays size={15} className="text-accent" aria-hidden />
                  {t("tasks.calendarFilter")}
                </span>
                <button
                  type="button"
                  aria-label={t("tasks.cancel")}
                  onClick={() => setOpen(false)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-input text-muted hover:bg-surface-2 hover:text-text"
                >
                  <X size={16} aria-hidden />
                </button>
              </div>
            )}
            <div className={cn("mb-2.5 flex flex-wrap", isMobileViewport ? "gap-1.5" : "gap-1")}>
              <button
                type="button"
                aria-pressed={selectedDate === todayKey}
                onClick={() => {
                  onSelectDate(selectedDate === todayKey ? "" : todayKey);
                  setOpen(false);
                }}
                className={cn(
                  "rounded-input border text-xs font-medium",
                  isMobileViewport ? "min-h-9 px-3 py-1.5" : "px-2 py-1",
                  selectedDate === todayKey
                    ? "border-accent bg-accent/10 text-accent"
                    : "border-border text-muted hover:bg-surface-2",
                )}
              >
                {t("tasks.dateToday")}
              </button>
              <button
                type="button"
                aria-pressed={selectedDate === yesterdayKey}
                onClick={() => {
                  onSelectDate(selectedDate === yesterdayKey ? "" : yesterdayKey);
                  setOpen(false);
                }}
                className={cn(
                  "rounded-input border text-xs font-medium",
                  isMobileViewport ? "min-h-9 px-3 py-1.5" : "px-2 py-1",
                  selectedDate === yesterdayKey
                    ? "border-accent bg-accent/10 text-accent"
                    : "border-border text-muted hover:bg-surface-2",
                )}
              >
                {t("tasks.dateYesterday")}
              </button>
              {presetRanges.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={!selectedDate && range === preset}
                  onClick={() => {
                    onSelectDate("");
                    onSelectRange(preset);
                    setOpen(false);
                  }}
                  className={cn(
                    "rounded-input border text-xs font-medium",
                    isMobileViewport ? "min-h-9 px-3 py-1.5" : "px-2 py-1",
                    !selectedDate && range === preset
                      ? "border-accent bg-accent/10 text-accent"
                      : "border-border text-muted hover:bg-surface-2",
                  )}
                >
                  {preset === "7d"
                    ? t("tasks.date7d")
                    : preset === "30d"
                      ? t("tasks.date30d")
                      : t("tasks.dateAll")}
                </button>
              ))}
            </div>

            <div className="mb-2 flex items-center justify-between">
              <button
                type="button"
                aria-label={t("tasks.prevMonth")}
                onClick={() => shiftMonth(-1)}
                className={cn("rounded-input text-muted hover:bg-surface-2 hover:text-text", isMobileViewport ? "p-2" : "p-1")}
              >
                <ChevronLeft size={isMobileViewport ? 17 : 15} aria-hidden />
              </button>
              <span className={cn("font-semibold text-text", isMobileViewport ? "text-sm" : "text-xs")}>{monthLabel}</span>
              <button
                type="button"
                aria-label={t("tasks.nextMonth")}
                onClick={() => shiftMonth(1)}
                className={cn("rounded-input text-muted hover:bg-surface-2 hover:text-text", isMobileViewport ? "p-2" : "p-1")}
              >
                <ChevronRight size={isMobileViewport ? 17 : 15} aria-hidden />
              </button>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-muted">
              {weekdays.map((wd, idx) => (
                <div key={idx} className="py-1 font-medium">
                  {wd}
                </div>
              ))}
              {monthCells.map((cell) => {
                const count = countsByDate.get(cell.dateKey) ?? 0;
                const isSelected = selectedDate === cell.dateKey;
                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    aria-label={t("tasks.dayTasksCount", { date: cell.dateKey, count })}
                    aria-pressed={isSelected}
                    onClick={() => {
                      onSelectDate(isSelected ? "" : cell.dateKey);
                      setOpen(false);
                    }}
                    className={cn(
                      "relative flex flex-col items-center justify-center rounded-input tabular-nums transition-colors",
                      isMobileViewport ? "h-10 text-sm" : "h-8 text-xs",
                      !cell.inMonth && "text-muted/40",
                      cell.inMonth && "text-text hover:bg-surface-2",
                      cell.isToday && !isSelected && "ring-1 ring-accent/40",
                      isSelected && "bg-accent text-white hover:bg-accent",
                    )}
                  >
                    <span>{cell.day}</span>
                    {count > 0 && (
                      <span
                        className={cn(
                          "mt-0.5 h-1.5 w-1.5 rounded-full",
                          isSelected ? "bg-white" : "bg-accent",
                        )}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
