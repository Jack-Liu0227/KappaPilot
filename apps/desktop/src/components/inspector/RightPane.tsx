import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { INSPECTOR_MAX, INSPECTOR_MIN, TASKS_PANE_WIDTH, useOverlayTitlebar, useUiStore } from "@/lib/store";
import { cn } from "@/lib/cn";
import { useIsMobile } from "@/lib/useIsMobile";
import { useDragDivider } from "@/lib/useDragDivider";
import { TITLEBAR_HEIGHT_PX, TRAFFIC_LIGHT_INSET_PX } from "@/lib/titlebar";

/** Dragging the divider below this pane width closes the pane — the same
 *  snap-shut behaviour as the sidebar. Sits below INSPECTOR_MIN for a clear snap. */
const COLLAPSE_BELOW = 280;

/** The pane may never squeeze the conversation out on small windows. */
const MAX_FRACTION = 0.7;
const subscribeWidth = (notify: () => void) => {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
};
const windowWidth = () => window.innerWidth;

/** The id of the pane a panel sits in, for its MaximizePaneButton. */
const PaneIdContext = createContext<string | null>(null);

/**
 * Pane hosting an inspector or the session Files browser. Beside a solo
 * conversation it is a resizable side column: the left-edge divider drags
 * within [INSPECTOR_MIN, INSPECTOR_MAX] (persisted), and dragging it far right
 * snaps the pane closed. In a tiled pane (`fill`) it fills that pane instead.
 * Maximized, it covers the whole window — sidebar and conversations stay
 * mounted underneath.
 */
export function RightPane({
  paneId,
  fill = false,
  tasks = false,
  children,
  onClose,
}: {
  /** The layout pane this panel belongs to; names it as the maximized one. */
  paneId: string;
  fill?: boolean;
  tasks?: boolean;
  children: React.ReactNode;
  onClose: () => void;
}) {
  const preferredWidth = useUiStore((s) => tasks ? s.tasksPaneWidth : s.inspectorWidth);
  const setWidth = useUiStore((s) => tasks ? s.setTasksPaneWidth : s.setInspectorWidth);
  const sidebarWidth = useUiStore((s) => tasks && !s.sidebarCollapsed ? s.sidebarWidth : 0);
  const maximized = useUiStore((s) => s.inspectorMaximized === paneId);
  const isMobile = useIsMobile();
  const { t } = useTranslation("inspector");
  const pane = useRef<HTMLDivElement>(null);
  const dragStart = useRef({ x: 0, width: 0 });
  const viewportWidth = useSyncExternalStore(subscribeWidth, windowWidth, () => 1440);
  const minWidth = tasks ? TASKS_PANE_WIDTH.min : INSPECTOR_MIN;
  const preferredMax = tasks ? TASKS_PANE_WIDTH.max : INSPECTOR_MAX;
  const available = tasks ? (viewportWidth - sidebarWidth) * 0.52 : viewportWidth * MAX_FRACTION;
  const maxWidth = Math.max(minWidth, Math.min(preferredMax, Math.round(available)));

  // Maximized never outlives the panel — closing it returns the next panel
  // (possibly for a different artifact or session) to the normal layout.
  useEffect(
    () => () => {
      const ui = useUiStore.getState();
      if (ui.inspectorMaximized === paneId) ui.setInspectorMaximized(null);
    },
    [paneId],
  );

  const clamp = (w: number) =>
    Math.max(
      minWidth,
      Math.min(w, maxWidth),
    );

  // Measure movement from the grabbed position so a wider hit target does not
  // make the panel jump. Dragging below COLLAPSE_BELOW snaps it closed.
  const { dragging, dragValue, handleProps } = useDragDivider({
    value: clamp(preferredWidth),
    compute: ({ x }) => {
      const w = dragStart.current.width + dragStart.current.x - x;
      return w < COLLAPSE_BELOW ? null : clamp(w);
    },
    onCommit: setWidth,
    onCollapse: onClose,
  });

  const body = <PaneIdContext.Provider value={paneId}>{children}</PaneIdContext.Provider>;

  const overlay = maximized || isMobile;

  return (
    <div
      ref={pane}
      // The left rule is the same 1px line as the sidebar's and a split's
      // divider. The column draws it, so the panes inside it don't.
      className={overlay ? "fixed inset-0 z-40 bg-surface" : fill ? "h-full" : "relative h-full shrink-0 border-l border-border"}
      style={overlay || fill ? undefined : { width: dragValue ?? clamp(preferredWidth) }}
    >
      {/* Keep the editor mounted across maximize and phone breakpoints. */}
      <div className="h-full"><PaneHeaderClearsLights.Provider value={overlay}>{body}</PaneHeaderClearsLights.Provider></div>
      {/* Resize the pane, or drag past the minimum to close it. */}
      {!overlay && !fill && <div
        {...handleProps}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          dragStart.current = { x: event.clientX, width: pane.current?.getBoundingClientRect().width ?? clamp(preferredWidth) };
          handleProps.onPointerDown?.(event);
        }}
        role="separator"
        aria-orientation="vertical"
        aria-label={t(tasks ? "shell.resizeTasks" : "shell.resizePanel")}
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={Math.round(dragValue ?? clamp(preferredWidth))}
        tabIndex={0}
        title={t("shell.resizePanelHint")}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 64 : 16;
          if (event.key === "ArrowLeft") setWidth(clamp(clamp(preferredWidth) + step));
          else if (event.key === "ArrowRight") setWidth(clamp(clamp(preferredWidth) - step));
          else if (event.key === "Home") setWidth(minWidth);
          else if (event.key === "End") setWidth(maxWidth);
          else return;
          event.preventDefault();
        }}
        className="group absolute inset-y-0 -left-2 z-10 flex w-4 touch-none cursor-col-resize items-center justify-center outline-none focus-visible:bg-accent/10"
      >
        <div className="h-10 w-1 rounded-full bg-muted/35 group-hover:bg-accent group-focus-visible:bg-accent" />
        <div
          className={cn(
            "pointer-events-none absolute inset-y-0 left-1/2 w-[2px] transition-colors",
            dragging ? "bg-accent/60" : "bg-transparent group-hover:bg-accent/40",
          )}
        />
      </div>}
    </div>
  );
}

/** Spacer at the start of a pane header row: when the pane is maximized on
 *  macOS its header becomes the window's top row, so this clears the native
 *  traffic lights (keeping everything on one line) and lets them drag the
 *  window. Renders nothing otherwise. */
/**
 * One height for every pane header.
 *
 * A pane beside a conversation has to line up with that conversation's own
 * header, or the two read as different planes of the app; they used to be 48px
 * against 32px, and the seam was visible across the whole window. 32px is also
 * what the Screen strip above them uses, so the three agree.
 */
export const PANE_HEADER =
  "flex h-8 shrink-0 select-none items-center gap-1 border-b border-faint px-2.5 has-[[data-titlebar-inset]]:h-auto";

/** A header that stays out of sight until it is needed: shown while hovered or
 *  focused, or while one of its menus is open (so it does not fade from under
 *  the pointer). Touch screens cannot hover — always shown there. For the
 *  header of a Screen's ONLY pane, where nothing beside it needs telling
 *  apart. */
export const HOVER_REVEAL =
  "opacity-0 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100";

/** Every icon button in a pane header — the conversation header's own look
 *  (13px glyph, muted until hovered, a soft hover fill), so a panel opened
 *  beside or over a conversation carries the same controls as it. */
export const PANE_ICON_BUTTON =
  "flex shrink-0 items-center rounded-md p-1 text-muted transition-colors hover:bg-surface-2 hover:text-text disabled:opacity-40";
/** A pane-header toggle while it is on (history shown, and so on). */
export const PANE_ICON_BUTTON_ON = "bg-surface-2 text-text";

/** True when a pane header is the window's top row: a maximized panel, or a
 *  panel that fills a tiled pane in the window's top-left corner with the
 *  sidebar collapsed — it stands where the conversation header was, and that
 *  header was the one clearing the traffic lights. */
export const PaneHeaderClearsLights = createContext(false);

export function PaneTitlebarInset() {
  const clearsLights = useContext(PaneHeaderClearsLights);
  const overlayTitlebar = useOverlayTitlebar();
  if (!clearsLights || !overlayTitlebar) return null;
  // The same geometry as every other strip that clears the lights (see
  // lib/titlebar): the row is TITLEBAR_HEIGHT_PX tall — the lights are
  // positioned for that centre — and TRAFFIC_LIGHT_INSET_PX clear on the left,
  // less the header's own px-2.5; both counter-scaled by page zoom. The header
  // lets this set its height (`has-[[data-titlebar-inset]]:h-auto`).
  return (
    <div
      data-tauri-drag-region
      data-titlebar-inset
      className="shrink-0 self-stretch"
      style={{
        minHeight: `calc(${TITLEBAR_HEIGHT_PX}px / var(--zoom))`,
        width: `calc(${TRAFFIC_LIGHT_INSET_PX}px / var(--zoom) - 0.625rem)`,
      }}
    />
  );
}

/** Maximize / restore toggle for the pane's header row (session pages only —
 *  full-page viewers like the Files page have nothing to maximize over). */
export function MaximizePaneButton() {
  const { t } = useTranslation(["inspector", "common"]);
  const paneId = useContext(PaneIdContext);
  const maximized = useUiStore((s) => paneId !== null && s.inspectorMaximized === paneId);
  const setInspectorMaximized = useUiStore((s) => s.setInspectorMaximized);
  // Outside a RightPane there is no pane to maximize.
  if (paneId === null) return null;
  const label = maximized ? t("shell.restorePanel") : t("shell.maximizePanel");
  return (
    <button
      className={PANE_ICON_BUTTON}
      aria-label={label}
      title={label}
      onClick={() => setInspectorMaximized(maximized ? null : paneId)}
    >
      {maximized ? (
        <Minimize2 size={13} strokeWidth={1.5} />
      ) : (
        <Maximize2 size={13} strokeWidth={1.5} />
      )}
    </button>
  );
}
