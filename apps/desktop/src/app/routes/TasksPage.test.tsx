import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { useRuntimeStore } from "@/lib/runtime";
import { toLocalDateKey } from "@/components/tasks/TaskCalendarFilter";
import { archiveEndedTasks, deleteTask, setTaskArchived, useTaskStore, type TaskSummary } from "@/lib/tasks";
import { TasksPage } from "./TasksPage";

vi.mock("@/lib/tasks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tasks")>();
  return {
    ...actual,
    setTaskArchived: vi.fn(async () => undefined),
    deleteTask: vi.fn(async () => undefined),
    archiveEndedTasks: vi.fn(async (tasks: readonly TaskSummary[]) => tasks.length),
  };
});

function sampleTask(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: "workflow:wf-1",
    kind: "workflow",
    lane: "ended",
    status: "complete",
    title: "Phonon screening",
    href: "/live/ses_1?tab=tasks&run=wf-1",
    sessionId: "ses_1",
    sessionTitle: "Ag2Se run",
    projectId: "proj-1",
    projectName: "Thermoelectrics",
    workspace: "/projects/thermo",
    updatedAt: Date.now(),
    archivedAt: null,
    runId: "wf-1",
    ...overrides,
  };
}

describe("TasksPage", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.clearAllMocks();
    useRuntimeStore.setState({
      projects: [{ id: "proj-1", name: "Thermoelectrics", path: "/projects/thermo", createdAt: 1, imported: false, pinned: false }],
      sessions: [{ id: "ses_1", title: "Ag2Se run", directory: "/projects/thermo", updated: Date.now() }],
      webReadOnly: false,
    });
    useTaskStore.setState({
      loading: false,
      stale: false,
      tasks: [
        sampleTask(),
        sampleTask({
          id: "workflow:wf-archived",
          runId: "wf-archived",
          title: "Old archived workflow",
          archivedAt: 1_700_000_000,
          updatedAt: Date.now() - 20 * 86_400_000,
        }),
      ],
    });
  });

  it("filters active vs archived tasks and supports archive, delete, and batch ended cleanup", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/tasks"]}>
        <TasksPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Phonon screening")).toBeInTheDocument();
    expect(screen.queryByText("Old archived workflow")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Archive task" }));
    expect(setTaskArchived).toHaveBeenCalledWith(expect.objectContaining({ id: "workflow:wf-1" }), true);

    await user.click(screen.getByRole("button", { name: "Delete task" }));
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(deleteTask).toHaveBeenCalledWith(expect.objectContaining({ id: "workflow:wf-1" }));

    await user.click(screen.getByRole("button", { name: /Archive ended \(1\)/i }));
    expect(archiveEndedTasks).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /^Archived/i }));
    expect(screen.getByText("Old archived workflow")).toBeInTheDocument();
    expect(screen.queryByText("Phonon screening")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Delete archived \(1\)/i }));
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => {
      expect(deleteTask).toHaveBeenCalledWith(expect.objectContaining({ id: "workflow:wf-archived" }));
    });
  });

  it("filters tasks by calendar date including older dates", async () => {
    const user = userEvent.setup();
    const olderDate = new Date();
    olderDate.setDate(olderDate.getDate() - 12);
    const olderKey = toLocalDateKey(olderDate.getTime());
    const todayKey = toLocalDateKey(Date.now());

    useTaskStore.setState({
      loading: false,
      stale: false,
      tasks: [
        sampleTask({ id: "workflow:today", runId: "wf-today", title: "Today study", updatedAt: Date.now() }),
        sampleTask({
          id: "workflow:older",
          runId: "wf-older",
          title: "Older calendar study",
          updatedAt: olderDate.getTime(),
        }),
      ],
    });

    render(
      <MemoryRouter initialEntries={["/tasks?archive=all"]}>
        <TasksPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Today study")).toBeInTheDocument();
    expect(screen.queryByText("Older calendar study")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Calendar filter" }));
    const dialog = screen.getByRole("dialog", { name: "Calendar filter" });
    await user.click(within(dialog).getByRole("button", { name: "All dates" }));
    expect(screen.getByText("Older calendar study")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Calendar filter" }));
    const dialog2 = screen.getByRole("dialog", { name: "Calendar filter" });
    await user.click(within(dialog2).getByRole("button", { name: "Today" }));
    expect(screen.getByText("Today study")).toBeInTheDocument();
    expect(screen.queryByText("Older calendar study")).not.toBeInTheDocument();
    expect(todayKey).not.toBe(olderKey);
  });

  it("supports one-click select all, batch archive, and batch delete", async () => {
    const user = userEvent.setup();
    useTaskStore.setState({
      loading: false,
      stale: false,
      tasks: [
        sampleTask({ id: "workflow:wf-1", runId: "wf-1", title: "Task One" }),
        sampleTask({ id: "workflow:wf-2", runId: "wf-2", title: "Task Two", lane: "upcoming", status: "queued" }),
      ],
    });
    render(
      <MemoryRouter initialEntries={["/tasks"]}>
        <TasksPage />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: "Select all (2)" }));
    await user.click(screen.getByRole("button", { name: "Archive selected (2)" }));
    expect(setTaskArchived).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "Select all (2)" }));
    await user.click(screen.getByRole("button", { name: "Delete selected (2)" }));
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(deleteTask).toHaveBeenCalledTimes(2);
  });
});
