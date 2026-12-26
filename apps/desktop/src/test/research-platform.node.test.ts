// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parseWorkflowDefinition, type ResearchCatalog } from "@ai4s/sdk";
import { enabledTemplates, researchDefinition, singleTool, unavailablePackage } from "../lib/research";
import { scopeBuiltinOutputs } from "../lib/workflowOutputPaths";
import { insertWorkflowModule, WORKFLOW_TEMPLATES } from "../lib/workflowTemplates";

const runtime = fileURLToPath(new URL("../../../../runtime", import.meta.url));
const python = process.env.SCIMESH_SCIENCE_PYTHON || (process.platform === "win32" ? "python" : "python3");
const ready = spawnSync(python, ["-c", "import sys; sys.exit(sys.version_info < (3, 11))"]).status === 0;
const core = JSON.parse(readFileSync(join(runtime, "tools/catalog.json"), "utf8"));
const catalog: ResearchCatalog = {
  schemaVersion: 1, packages: [{ id: core.id, title: core.title, enabled: true, version: core.version, templates: [] }],
  tools: core.tools.map((tool: { id: string }) => ({ ...tool, package: core.id })), workflows: core.workflows,
};

it("declares document installation in the approved review and study runners", () => {
  const manifest = JSON.parse(readFileSync(join(runtime, "extensions/domains/thermal-transport/extension.json"), "utf8"));
  const active = { ...catalog, tools: [...catalog.tools, ...manifest.tools.map((tool: object) => ({ ...tool, package: manifest.id }))] } as ResearchCatalog;
  for (const id of ["core.review", "thermal.review", "thermal.study"]) {
    const tool = active.tools.find((entry) => entry.id === id)!;
    const node = researchDefinition(active, singleTool(tool), "documents").nodes[0];
    expect(node).toMatchObject({ kind: "code", script: expect.stringContaining("# kappapilot-dependencies: documents") });
  }
  expect(researchDefinition(catalog, singleTool(catalog.tools[0]), "core").nodes[0]).toMatchObject({
    script: expect.not.stringContaining("# kappapilot-dependencies: documents"),
  });
});

it("does not offer extension templates before catalog resolution or in a core-only installation", () => {
  const manifest = JSON.parse(readFileSync(join(runtime, "extensions/domains/thermal-transport/extension.json"), "utf8"));
  const off = { ...catalog, packages: [...catalog.packages, { ...manifest, enabled: false }] };
  for (const template of WORKFLOW_TEMPLATES) {
    expect(enabledTemplates(null, template.id)).toBe(false);
    expect(enabledTemplates(catalog, template.id)).toBe(false);
    expect(unavailablePackage(catalog, template.definition)).toBe(true);
    expect(unavailablePackage(off, template.definition)).toBe(true);
  }
  for (const flow of catalog.workflows) {
    const definition = researchDefinition(catalog, flow, "preview");
    expect(unavailablePackage(catalog, definition)).toBe(false);
    expect(definition.nodes.every((node) => node.kind === "code" && node.script?.startsWith("# kappapilot-extension: core\n"))).toBe(true);
  }
});

it("keeps standalone data out of executable source and refreshes only local run paths", () => {
  const tool = catalog.tools.find((t) => t.id === "core.report")!;
  const old = "results/research-tools/run-" + "1".repeat(32) + "/step-0/result.json";
  const title = "Quoted / bilingual '报告' = $HOME";
  const definition = researchDefinition(catalog, singleTool(tool), "1".repeat(32), { title, receipt: old });
  const next = scopeBuiltinOutputs(definition, undefined, "2".repeat(32));
  expect(next.nodes[0]).toMatchObject({ kind: "code", args: ["core.report", "1",
    "results/research-tools/run-" + "2".repeat(32) + "/step-0", '["receipt","title"]', "{{#inputs.s0_receipt#}}", "{{#inputs.s0_title#}}"] });
  expect(next.inputsSchema?.[0].defaultValue).toBe(old);
  expect(JSON.stringify(next.nodes)).not.toContain(title);
  expect(enabledTemplates(catalog, "inverse-design")).toBe(false);
  expect(() => researchDefinition(catalog, { id: "bad", title, steps: [{tool:tool.id, bindings:{receipt:"0/result.json"}}] }, "a")).toThrow();
  const combined = insertWorkflowModule({ ...definition, nodes: [], inputsSchema: [] }, definition);
  const rebased = scopeBuiltinOutputs(combined, undefined, "3".repeat(32));
  expect(JSON.stringify(rebased.nodes)).toContain("/research-tools/run-" + "3".repeat(32));
});

it.skipIf(!ready)("executes the UI's selected six-stage recipe and verifies each declared artifact", () => {
  const dir = mkdtempSync(join(tmpdir(), "kappapilot-catalog-"));
  try {
    const response = spawnSync(python, [join(runtime, "core/research.py"), "list"], { cwd: dir, encoding: "utf8" });
    expect(response.status, response.stderr).toBe(0);
    const active = JSON.parse(response.stdout) as ResearchCatalog;
    for (const op of active.tools) parseWorkflowDefinition(researchDefinition(active, singleTool(op), "a".repeat(32)));
    const flow = active.workflows.find((item) => item.id === "model-screen-experiment")!;
    const graph = scopeBuiltinOutputs(researchDefinition(active, flow, "a".repeat(32)), flow.id, "b".repeat(32));
    writeFileSync(join(dir, "training.csv"), "x,y\n1,2\n2,4\n3,6\n4,8\n5,10\n6,12\n");
    writeFileSync(join(dir, "pool.csv"), "id,x,cost\na,2,1\nb,4,2\nc,3,3\n");
    const fields: Record<string, string> = {
      ...Object.fromEntries((graph.inputsSchema ?? []).map((field) => [field.key, String(field.defaultValue ?? "")])),
      s0_table: "training.csv",
      s1_table: "training.csv", s1_features: "x", s1_target: "y", s1_unit: "points",
      s2_table: "pool.csv", s3_objectives: '{"prediction":"max","cost":"min"}',
      s4_control: "reference", s4_property: "y", s4_unit: "points", s4_conditions: '{"scenario":"control"}',
      s5_title: "Test protocol",
    };
    expect(graph.nodes).toHaveLength(6);
    for (const [index, node] of graph.nodes.entries()) {
      if (node.kind !== "code" || !node.script) throw new Error("Expected script");
      if (index > 1) expect(node.dependsOn).toEqual(["step_" + (index - 1)]);
      const args = (node.args ?? []).map((value) => value.replace(/\{\{#inputs\.(\w+)#\}\}/g, (_, name: string) => fields[name]));
      const output = join(dir, index + ".json");
      const run = spawnSync(python, ["-B", "-c", node.script, ...args], { cwd: dir, encoding: "utf8",
        env: { ...process.env, SCIMESH_OUTPUT_JSON: output, SCIMESH_RESEARCH_DIR: runtime } });
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(readFileSync(output, "utf8")).status).toBe("completed");
      for (const path of node.outputContract?.artifacts ?? []) expect(existsSync(join(dir, path))).toBe(true);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60000);
