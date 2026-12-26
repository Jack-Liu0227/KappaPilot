// @vitest-environment node
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { scopeBuiltinOutputs } from "../lib/workflowOutputPaths";
import { WORKFLOW_TEMPLATES } from "../lib/workflowTemplates";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const python = process.env.SCIMESH_SCIENCE_PYTHON || (process.platform === "win32" ? "python" : "python3");
const ready = spawnSync(python, ["-c", "import sys; sys.exit(sys.version_info < (3, 11))"]).status === 0;

// Run the actual serialized code with the same arguments, files and environment as the native host.
it.runIf(ready)("executes all four scoped starter nodes and never promotes demo data to a lab plan", () => {
  const workspace = mkdtempSync(join(tmpdir(), "kappa-study-"));
  try {
    const example = "ag-chalcogenide-thermal";
    cpSync(join(repo, "examples", example), join(workspace, example), { recursive: true });
    const template = WORKFLOW_TEMPLATES.find((entry) => entry.id === "inverse-design")!;
    const run = "0123456789abcdef0123456789abcdef";
    const study = scopeBuiltinOutputs(template.definition, template.id, run);
    const fields = new Map(study.inputsSchema?.map((field) => [field.key, String(field.defaultValue ?? "")]));
    fields.set("materialSystem", "Ag-based chalcogenides");
    fields.set("target", "maximize");
    fields.set("useDemoData", "true");
    const output = join(workspace, "receipt.json");
    let reportReceipt: Record<string, unknown> | null = null;
    for (const node of study.nodes) {
      if (node.kind === "agent") continue;
      if (node.kind !== "code" || !node.script) throw new Error("Expected a code node");
      const file = join(workspace, node.id + ".py");
      writeFileSync(file, node.script);
      rmSync(output, { force: true });
      const args = (node.args ?? []).map((arg) => {
        const name = /^\{\{#inputs\.(\w+)#\}\}$/.exec(arg)?.[1];
        if (!name || !fields.has(name)) throw new Error("Missing input " + arg);
        return fields.get(name)!;
      });
      const result = spawnSync(python, ["-B", file, ...args], {
        cwd: workspace, encoding: "utf8", timeout: 15000,
        env: { ...process.env, SCIMESH_SKILLS_DIR: "", SCIMESH_SKILLS_CORE_DIR: join(repo, "runtime/skills/core"),
          SCIMESH_RESEARCH_DIR: join(repo, "runtime"),
          SCIMESH_WORKSPACE_ROOT: workspace, SCIMESH_OUTPUT_JSON: output, PYTHONUTF8: "1" },
      });
      expect(result.status, result.stderr || result.error?.message).toBe(0);
      expect(existsSync(output)).toBe(true);
      if (node.id === "deliver_report") reportReceipt = JSON.parse(readFileSync(output, "utf8"));
      for (const path of node.outputContract?.artifacts ?? []) {
        expect(path).toContain("/run-" + run + "/");
        expect(existsSync(join(workspace, path)), path).toBe(true);
      }
    }
    expect(reportReceipt).toMatchObject({
      data_origin: "precomputed_demo", target: { kind: "maximize" }, plans: [], experiment_candidates: [],
    });
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}, 30000);
