import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { ResearchCatalog } from "@ai4s/sdk";
import i18n from "@/i18n";
import { useUiStore } from "@/lib/store";
import { ResearchTools } from "./ResearchTools";

const host = vi.hoisted(() => ({ testNode: vi.fn(), setResearchExtension: vi.fn(), setCatalogOverrides: vi.fn() }));
vi.mock("@/lib/workflow", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/workflow")>(),
  getWorkflowClient: () => host, newWorkflowRequestId: () => "f".repeat(32),
}));

const catalog: ResearchCatalog = { schemaVersion: 1, workflows: [], packages: [
  { id:"core", title:"Core", enabled:true, version:1, templates:[] },
  { id:"sample", title:"Sample package", enabled:true, version:1, templates:[] },
], tools: [
  { id:"sample.count", title:"Count", package:"sample", permission:"approval", skill:"data-modeling", version:1, environment:"python",
    fields:[{key:"table", label:"File", kind:"file", required:true}], outputs:["summary.csv"] },
] };
function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search + JSON.stringify(location.state)}</output>;
}
beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("en");
  render(<MemoryRouter><ResearchTools workspace="/project" category="" setCategory={vi.fn()} catalog={catalog} /><Location /></MemoryRouter>);
});
it("only executes the approved definition with the reviewed inputs", async () => {
  const user = userEvent.setup();
  host.testNode.mockResolvedValueOnce({status:"needs_approval"}).mockResolvedValueOnce({status:"complete",outputs:{summary:"Rows counted"}});
  await user.type(screen.getByRole("textbox"), "source.csv");
  await user.click(screen.getByRole("button", { name: "Run independently" }));
  expect(host.testNode).toHaveBeenCalledWith(expect.objectContaining({approved:false, inputs:{s0_table:"source.csv"}}));
  expect(screen.getByRole("textbox")).toBeDisabled();
  await user.click(screen.getByRole("button", { name:"Approve this run" }));
  expect(host.testNode.mock.calls[1][0]).toEqual({...host.testNode.mock.calls[0][0], approved:true});
  expect(await screen.findByText("Rows counted")).toBeInTheDocument();
});
it("passes values to an editable workflow or chat without executing them", async () => {
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox"), "inputs.csv");
  await user.click(screen.getByRole("button", {name:"Add to workflow"}));
  expect(screen.getByTestId("location")).toHaveTextContent("/workflows?template=tool-sample.count");
  expect(screen.getByTestId("location")).toHaveTextContent("workspace=%2Fproject");
  expect(screen.getByTestId("location")).toHaveTextContent("inputs.csv");
  await user.click(screen.getByRole("button", {name:"Send to chat"}));
  expect(useUiStore.getState().composerDraft).toContain("sample.count");
  expect(host.testNode).not.toHaveBeenCalled();
  useUiStore.getState().setComposerDraft(null);
});
it("updates an extension for the selected project", async () => {
  await userEvent.setup().click(screen.getByRole("checkbox", {name:"Sample package"}));
  await waitFor(() => expect(host.setResearchExtension).toHaveBeenCalledWith("sample",false));
});

it("filters fields dynamically using when conditions and exposes executionProfile", async () => {
  const user = userEvent.setup();
  const modeCatalog: ResearchCatalog = {
    schemaVersion: 1,
    workflows: [],
    packages: [
      { id: "core", title: "Core", enabled: true, version: 1, templates: [] },
      { id: "cap", title: "Atomistic", enabled: true, tier: "capability", version: 1, templates: [] },
    ],
    tools: [
      {
        id: "cap.multi",
        title: "Multi-mode tool",
        package: "cap",
        permission: "approval",
        skill: "data-modeling",
        version: 1,
        environment: "science",
        executionProfile: "local-gpu",
        fields: [
          { key: "mode", label: "Mode", kind: "choice", required: true, default: "alpha", choices: ["alpha", "beta"] },
          { key: "alpha-arg", label: "Alpha input", kind: "text", required: false, when: { mode: ["alpha"] } },
          { key: "beta-arg", label: "Beta input", kind: "text", required: false, when: { mode: ["beta"] } },
        ],
        outputs: ["artifact_manifest.json"],
      },
    ],
  };
  render(<MemoryRouter><ResearchTools workspace="/project" category="" setCategory={vi.fn()} catalog={modeCatalog} /></MemoryRouter>);
  expect(screen.getByText("local-gpu")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Alpha input" })).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Beta input" })).not.toBeInTheDocument();

  await user.type(screen.getByRole("textbox", { name: "Alpha input" }), "stale");
  await user.selectOptions(screen.getByRole("combobox", { name: "Mode *" }), "beta");
  expect(screen.queryByRole("textbox", { name: "Alpha input" })).not.toBeInTheDocument();
  const betaBox = screen.getByRole("textbox", { name: "Beta input" });
  await user.type(betaBox, "fresh");

  host.testNode.mockResolvedValueOnce({ status: "needs_approval" });
  await user.click(screen.getAllByRole("button", { name: "Run independently" })[1]);
  const call = host.testNode.mock.calls[host.testNode.mock.calls.length - 1]?.[0];
  expect(call.inputs).toEqual({ s0_mode: "beta", "s0_alpha_arg": "", "s0_beta_arg": "fresh" });
});
