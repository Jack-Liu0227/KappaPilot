import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WorkflowNode, WorkflowNodeExecution } from "@ai4s/sdk";
import { DagPreview } from "./DagPreview";
import { layoutDag } from "./dagLayout";

const nodes: WorkflowNode[] = [
  { kind: "agent", id: "literature_search", expertId: "literature-researcher", goal: "Read evidence", model: { kind: "inherit-expert" }, dependsOn: [], inputs: [], viewpoint: null, outputContract: { artifacts: [], requireEvidence: true } },
  { kind: "template", id: "data_join", template: "join", dependsOn: ["literature_search"] },
];

describe("the DAG preview reads actual definitions and run status", () => {
  it("renders dependencies, readable labels, and node selection without dispatch", () => {
    const onSelect = vi.fn();
    const { container } = render(<DagPreview title="Editable graph" nodes={nodes} onSelectNode={onSelect} />);
    expect(screen.getByRole("img", { name: /Editable graph/ })).toBeInTheDocument();
    expect(container.querySelector('[data-dependency="literature_search:data_join"]')).toBeInTheDocument();
    screen.getByRole("button", { name: "Go to assignment Literature search" }).click();
    expect(onSelect).toHaveBeenCalledWith("literature_search");
  });

  it("renders native receipt states and safely flags malformed draft dependencies", () => {
    const executions: WorkflowNodeExecution[] = nodes.map((node) => ({ node, status: node.kind === "agent" ? "complete" : "queued", binding: null, attempts: [], error: null, reusedFrom: null }));
    render(<DagPreview title="Run graph" nodes={nodes} executions={executions} />);
    expect(screen.getByText("Complete")).toBeInTheDocument();
    expect(screen.getByText("Queued")).toBeInTheDocument();
    const broken: WorkflowNode[] = [{ ...nodes[0], dependsOn: ["missing"] }];
    expect(layoutDag(broken).invalid).toBe(true);
    expect(layoutDag([{ ...nodes[0], dependsOn: ["data_join"] }, nodes[1]]).invalid).toBe(true);
  });
});
