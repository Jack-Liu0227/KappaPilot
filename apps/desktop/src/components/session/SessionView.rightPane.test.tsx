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
const THREADS = useRuntimeStore.getState().threads;
const SESSIONS = useRuntimeStore.getState().sessions;
const PARENTS = useRuntimeStore.getState().sessionParents;
const TASKS = useTaskStore.getState();

afterEach(() => {
  useLayoutStore.setState(LAYOUT, true);
  useRuntimeStore.setState({ panes: PANES, threads: THREADS, sessions: SESSIONS, sessionParents: PARENTS });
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

  it("restores the subagent panel when going back from an opened artifact", async () => {
    renderAt("/live/ses_right_pane");
    await screen.findByRole("button", { name: "Conversation" });
    act(() => {
      useRuntimeStore.setState({
        threads: {
          ses_right_pane: {
            blocks: [
              { kind: "tool-call", tool: "task", title: "Literature expert", status: "success", childSessionId: "ses_child_1" },
            ],
            index: {},
            loaded: true,
          },
          ses_child_1: {
            blocks: [{ kind: "agent", markdown: "See [summary.md](results/summary.md)." }],
            index: {},
            loaded: true,
          },
        },
      });
    });

    await userEvent.click(await screen.findByRole("button", { name: "Subagents (1)" }));
    expect(await screen.findByRole("button", { name: "Close the subagent panel" })).toBeInTheDocument();

    act(() => useRuntimeStore.getState().openArtifact({ kind: "artifact", filename: "summary.md", path: "results/summary.md", tool: "output", artifact: "report" }, "ses_right_pane"));
    const backBtn = await screen.findByRole("button", { name: "Back to list" });
    await userEvent.click(backBtn);

    expect(await screen.findByRole("button", { name: "Close the subagent panel" })).toBeInTheDocument();
  });

  it("shows a back bar and sibling switcher when viewing a child expert session", async () => {
    const leaf = makeLeaf("ses_child_a");
    useLayoutStore.setState({
      groups: [{ id: "screen-a", name: "", tree: leaf, focusedLeafId: leaf.id, zoomedLeafId: null }],
      activeGroupId: "screen-a",
      tree: leaf,
      focusedLeafId: leaf.id,
      zoomedLeafId: null,
      ephemeralGroupId: null,
    });
    useRuntimeStore.setState({
      sessions: [
        { id: "ses_parent", title: "Main thermal study", directory: "/workspace" },
        { id: "ses_child_a", title: "Literature expert", directory: "/workspace" },
        { id: "ses_child_b", title: "Synthesis expert", directory: "/workspace" },
      ],
      sessionParents: { ses_child_a: "ses_parent", ses_child_b: "ses_parent" },
      threads: {
        ses_parent: {
          blocks: [
            { kind: "tool-call", tool: "task", title: "Lit search", status: "success", childSessionId: "ses_child_a" },
            { kind: "tool-call", tool: "task", title: "Synth plan", status: "success", childSessionId: "ses_child_b" },
          ],
          index: {},
          loaded: true,
        },
        ses_child_a: { blocks: [{ kind: "agent", markdown: "Child A" }], index: {}, loaded: true },
        ses_child_b: { blocks: [{ kind: "agent", markdown: "Child B" }], index: {}, loaded: true },
      },
    });
    renderAt("/live/ses_child_a");

    expect(await screen.findByRole("button", { name: /Back to Main thermal study/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1. Lit search" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "2. Synth plan" })).toBeEnabled();
  });
});
