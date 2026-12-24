import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderAt } from "@/test/render";
import { makeLeaf, useLayoutStore } from "@/lib/layout";
import { useRuntimeStore } from "@/lib/runtime";
import { useUiStore } from "@/lib/store";
import { useTaskStore, type TaskSummary } from "@/lib/tasks";

const LAYOUT = useLayoutStore.getState();
const PANES = useRuntimeStore.getState().panes;
const TASKS = useTaskStore.getState();

afterEach(() => {
  useLayoutStore.setState(LAYOUT, true);
  useRuntimeStore.setState({ panes: PANES });
  useUiStore.setState({ inspectorMaximized: null });
  useTaskStore.setState(TASKS, true);
});

describe("the session right-panel toggle", () => {
  beforeEach(() => {
    const pane = makeLeaf("ses_right_pane");
    useLayoutStore.setState({
      groups: [{ id: "screen-a", name: "", tree: pane, focusedLeafId: pane.id, zoomedLeafId: null }],
      activeGroupId: "screen-a",
      tree: pane,
      focusedLeafId: pane.id,
      zoomedLeafId: null,
      ephemeralGroupId: null,
    });
    useRuntimeStore.setState({ panes: {} });
  });

  it("opens Files when no panel is selected", async () => {
    renderAt("/live");

    const toggle = await screen.findByRole("button", { name: "Show right panel" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);

    expect(await screen.findByRole("button", { name: "Close files" })).toBeInTheDocument();
    expect(toggle).toHaveAccessibleName("Hide right panel");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(useRuntimeStore.getState().panes.ses_right_pane?.showFiles).toBe(true);
  });

  it("hides and restores the selected panel without clearing it", async () => {
    renderAt("/live");

    await userEvent.click(await screen.findByRole("button", { name: "Trajectory" }));
    expect(await screen.findByRole("button", { name: "Close trajectory" })).toBeInTheDocument();

    const hide = screen.getByRole("button", { name: "Hide right panel" });
    await userEvent.click(hide);

    expect(screen.queryByRole("button", { name: "Close trajectory" })).toBeNull();
    expect(hide).toHaveAccessibleName("Show right panel");
    expect(hide).toHaveAttribute("aria-pressed", "false");
    expect(useRuntimeStore.getState().panes.ses_right_pane?.showTrajectory).toBe(true);

    await userEvent.click(hide);

    expect(await screen.findByRole("button", { name: "Close trajectory" })).toBeInTheDocument();
    expect(hide).toHaveAccessibleName("Hide right panel");
    expect(hide).toHaveAttribute("aria-pressed", "true");
  });

  it("does not reopen the requested run over chat when a file creates a split", async () => {
    renderAt("/live/ses_right_pane?tab=tasks&run=workflow-old");
    await screen.findByRole("button", { name: "Close tasks" });
    await userEvent.click(screen.getByRole("button", { name: "Conversation" }));
    act(() => useLayoutStore.getState().presentArtifact("ses_right_pane", { kind: "artifact", filename: "report.md", path: "results/report.md", tool: "output", artifact: "data" }, "right"));
    expect(screen.queryByRole("button", { name: "Close tasks" })).toBeNull();
    expect(screen.getByRole("button", { name: "Conversation", pressed: true })).toBeVisible();
  });

  it("reuses the file pane for workflow, trajectory and files without replacing the conversation", async () => {
    renderAt("/live/ses_right_pane");
    await screen.findByRole("button", { name: "Conversation" });
    act(() => useLayoutStore.getState().presentArtifact("ses_right_pane", { kind: "artifact", filename: "report.md", path: "results/report.md", tool: "output", artifact: "data" }, "right"));
    const [chat, preview] = Array.from(document.querySelectorAll<HTMLElement>("[data-leaf-id]"));
    const original = within(preview).getByText("report.md");
    const composer = chat.querySelector("textarea");
    expect(composer).toBeTruthy();
    for (const [label, close] of [["Workflows", "Close tasks"], ["Trajectory", "Close trajectory"], ["Files and results", "Close files"]]) {
      await userEvent.click(within(chat).getByRole("button", { name: label }));
      const dismiss = await within(preview).findByRole("button", { name: close });
      expect(chat.querySelector("textarea")).toBe(composer);
      expect(within(chat).getByRole("button", { name: "Conversation" })).toBeVisible();
      expect(document.querySelectorAll("[data-leaf-id]")).toHaveLength(2);
      await userEvent.click(dismiss);
      expect(original).toBeInTheDocument();
    }
  });

  it("opens a pending workflow draft once its screen becomes active", async () => {
    const target = makeLeaf("ses_draft_target");
    const other = makeLeaf("ses_other");
    useLayoutStore.setState({
      groups: [
        { id: "screen-a", name: "", tree: target, focusedLeafId: target.id, zoomedLeafId: null },
        { id: "screen-b", name: "", tree: other, focusedLeafId: other.id, zoomedLeafId: null },
      ],
      activeGroupId: "screen-b",
      tree: other,
      focusedLeafId: other.id,
      zoomedLeafId: null,
      ephemeralGroupId: null,
    });
    renderAt("/live");

    const draft: TaskSummary = {
      id: "draft:draft-1",
      kind: "workflow",
      lane: "upcoming",
      status: "draft",
      title: "Thermal design",
      href: "/live/ses_draft_target?tab=tasks&draft=draft-1",
      sessionId: "ses_draft_target",
      sessionTitle: null,
      projectId: "default",
      projectName: null,
      workspace: "/workspace",
      draftId: "draft-1",
    };
    act(() => useTaskStore.setState({ tasks: [draft] }));
    expect(screen.queryByRole("button", { name: "Close tasks" })).toBeNull();

    act(() => useLayoutStore.setState({ activeGroupId: "screen-a" }));

    expect(await screen.findByRole("button", { name: "Close tasks" })).toBeInTheDocument();
  });
});
