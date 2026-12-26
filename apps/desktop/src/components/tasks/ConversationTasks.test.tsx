import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useSearchParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { useTaskStore, type TaskSummary } from "@/lib/tasks";
import { ConversationTasks } from "./ConversationTasks";

vi.mock("./WorkflowRunDetails", () => ({
  WorkflowRunDetails: ({ runId }: { runId: string }) => <div data-testid="run-details">{runId}</div>,
}));

function makeRun(runId: string, title: string, updatedAt: number): TaskSummary {
  return {
    id: `workflow:${runId}`,
    kind: "workflow",
    lane: "ended",
    status: "complete",
    title,
    href: `/live/ses_multi?tab=tasks&run=${runId}`,
    sessionId: "ses_multi",
    sessionTitle: "Multi workflow session",
    projectId: "proj-1",
    projectName: "Thermoelectrics",
    workspace: "/workspace",
    runId,
    updatedAt,
    archivedAt: null,
  };
}

function Harness() {
  const [params, setParams] = useSearchParams();
  return (
    <ConversationTasks
      sessionId="ses_multi"
      workspace="/workspace"
      canStart={false}
      onLane={() => {}}
      selectedRun={params.get("run")}
      onBack={() => setParams({ tab: "tasks" }, { replace: true })}
      onClose={() => {}}
    />
  );
}

describe("ConversationTasks multi-workflow switching", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("shows summary cards by default for multiple runs and switches between summary and individual runs", async () => {
    const user = userEvent.setup();
    useTaskStore.setState({
      loading: false,
      stale: false,
      tasks: [
        makeRun("wf-new", "Inverse design 300 K", 2000),
        makeRun("wf-old", "Literature review", 1000),
      ],
    });

    render(
      <MemoryRouter initialEntries={["/live/ses_multi?tab=tasks"]}>
        <Routes>
          <Route path="/live/:sessionId" element={<Harness />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "Summary (2)" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Inverse design 300 K")).toBeInTheDocument();
    expect(screen.getByText("Literature review")).toBeInTheDocument();
    expect(screen.queryByTestId("run-details")).not.toBeInTheDocument();

    await user.selectOptions(screen.getByRole("combobox", { name: "Select workflow run" }), "wf-old");
    expect(screen.getByTestId("run-details")).toHaveTextContent("wf-old");
    expect(screen.getByRole("button", { name: "Single run" })).toHaveAttribute("aria-pressed", "true");

    await user.selectOptions(screen.getByRole("combobox", { name: "Select workflow run" }), "wf-new");
    expect(screen.getByTestId("run-details")).toHaveTextContent("wf-new");

    await user.click(screen.getByRole("button", { name: "Summary (2)" }));
    expect(screen.queryByTestId("run-details")).not.toBeInTheDocument();
    expect(screen.getByText("Literature review")).toBeInTheDocument();
  });

  it("expands a single workflow run automatically without showing the multi-run switcher", () => {
    useTaskStore.setState({
      loading: false,
      stale: false,
      tasks: [makeRun("wf-only", "Solo study", 1000)],
    });

    render(
      <MemoryRouter initialEntries={["/live/ses_multi?tab=tasks"]}>
        <Routes>
          <Route path="/live/:sessionId" element={<Harness />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByRole("combobox", { name: "Select workflow run" })).not.toBeInTheDocument();
    expect(screen.getByTestId("run-details")).toHaveTextContent("wf-only");
  });

  it("never shows another conversation's workflow run even when selectedRun points to it", () => {
    useTaskStore.setState({
      loading: false,
      stale: false,
      tasks: [
        makeRun("wf-mine", "My session workflow", 2000),
        { ...makeRun("wf-other", "Other session workflow", 3000), sessionId: "ses_other" },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/live/ses_multi?tab=tasks&run=wf-other"]}>
        <Routes>
          <Route path="/live/:sessionId" element={<Harness />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByText("Other session workflow")).not.toBeInTheDocument();
    expect(screen.getByTestId("run-details")).toHaveTextContent("wf-mine");
  });
});
