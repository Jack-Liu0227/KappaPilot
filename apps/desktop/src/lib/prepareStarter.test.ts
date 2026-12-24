import { beforeEach, expect, it, vi } from "vitest";
import { researchCatalogFixture } from "@/test/researchCatalogFixture";
import { thermalStarterIntent, WORKFLOW_STARTERS } from "@/extensions/thermal-transport/Starters";
import { CORE_RESEARCH_CATALOG } from "./research";
import { prepareStarter } from "./prepareStarter";

const host = vi.hoisted(() => ({ researchCatalog: vi.fn(), engineStatus: vi.fn(), prepareRun: vi.fn(), startPrepared: vi.fn() }));
vi.mock("./workflow", () => ({ getWorkflowClient: () => host }));
const intent = { packageId: "thermal-transport", templateId: "inverse-design", inputs: { materialSystem: "Ag2Se", candidateBudget: 1 } };
const requestId = "e".repeat(32);
beforeEach(() => { vi.clearAllMocks(); host.researchCatalog.mockResolvedValue(researchCatalogFixture(true)); host.engineStatus.mockResolvedValue({ ready: true }); });
it("only persists the scoped four-stage definition, inputs and owner on an explicit launch", async () => {
  await prepareStarter("/source", "chat", intent, requestId);
  const [definition, request, owner, inputs] = host.prepareRun.mock.calls[0];
  expect(definition.nodes).toHaveLength(4);
  expect(definition.goal).toContain("{{#inputs.materialSystem#}}");
  expect(JSON.stringify(definition.nodes)).toContain("results/thermal-conductivity/run-" + requestId);
  expect([request, owner]).toEqual([requestId, "chat"]);
  expect(inputs).toMatchObject({ ...intent.inputs, temperatureK: 300, useDemoData: false });
  expect(host.startPrepared).not.toHaveBeenCalled();
});
it.each(WORKFLOW_STARTERS)("resolves the $id card into its own reviewable schema without executing", async ({ id }) => {
  const intent = thermalStarterIntent(id, { materialSystem: "Si", temperatureK: 300, candidateBudget: 3, useDemoData: false });
  await prepareStarter("/scope", "owner", intent, requestId);
  const [definition, , owner, inputs] = host.prepareRun.mock.calls[0];
  const keys = definition.inputsSchema.map((field: { key: string }) => field.key);
  expect(Object.keys(intent.inputs).every((key) => keys.includes(key))).toBe(true);
  expect(inputs).toMatchObject(intent.inputs);
  expect(owner).toBe("owner");
  expect(host.startPrepared).not.toHaveBeenCalled();
});
it.each(CORE_RESEARCH_CATALOG.workflows)("prepares core recipe $id in the requesting chat", async (flow) => {
  host.researchCatalog.mockResolvedValue(CORE_RESEARCH_CATALOG);
  await prepareStarter("/scope", "owner", { packageId: "core", templateId: "flow-" + flow.id, inputs: {} }, requestId);
  expect(host.prepareRun.mock.calls[0][0].nodes).toHaveLength(flow.steps.length);
  expect(host.prepareRun.mock.calls[0][2]).toBe("owner");
  expect(host.startPrepared).not.toHaveBeenCalled();
});
it("allows reviewing a draft while the installed engine warms up", async () => {
  host.engineStatus.mockResolvedValueOnce({ ready: false, installationState: "installing", installationPhase: "warmingSdk" });
  await prepareStarter("/source", "chat", intent, requestId);
  expect(host.prepareRun).toHaveBeenCalledTimes(1);
  expect(host.startPrepared).not.toHaveBeenCalled();
});
it("fails closed when the template or engine is unavailable", async () => {
  host.researchCatalog.mockResolvedValueOnce(researchCatalogFixture(false));
  await expect(prepareStarter("/source", "chat", intent, requestId)).rejects.toThrow();
  host.engineStatus.mockResolvedValue({ ready: false, installationState: "failed", installationPhase: "warmingSdk", error: "engine offline" });
  await expect(prepareStarter("/source", "chat", intent, requestId)).rejects.toThrow("engine offline");
  expect(host.prepareRun).not.toHaveBeenCalled();
  expect(host.startPrepared).not.toHaveBeenCalled();
});
