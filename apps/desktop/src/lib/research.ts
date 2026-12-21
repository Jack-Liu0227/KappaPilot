import type { ResearchCatalog, ResearchFlow, ResearchOperation, WorkflowDefinition, WorkflowInputField, WorkflowNode } from "@ai4s/sdk";

// Pass all user values as argv. No generated source contains user text.
const runner = [
  "import importlib.util, json, os, sys",
  "from pathlib import Path",
  "root = Path(os.environ['SCIMESH_RESEARCH_DIR'])",
  "spec = importlib.util.spec_from_file_location('research', root / 'core/research.py')",
  "api = importlib.util.module_from_spec(spec)",
  "spec.loader.exec_module(api)",
  "tool, version, destination, keys, *values = sys.argv[1:]",
  "inputs = dict(zip(json.loads(keys), values, strict=True))",
  "result = api.invoke(tool, inputs, destination, int(version))",
  "Path(os.environ['SCIMESH_OUTPUT_JSON']).write_text(json.dumps(result), encoding='utf-8')",
  "print(json.dumps(result, ensure_ascii=True))",
].join("\n");

export function singleTool(tool: ResearchOperation): ResearchFlow {
  return { id: tool.id, title: tool.title, steps: [{ tool: tool.id }] };
}

export function researchDefinition(catalog: ResearchCatalog, flow: ResearchFlow, requestId: string, presets: Record<string, string> = {}): WorkflowDefinition {
  const fields: WorkflowInputField[] = [];
  const base = "results/research-tools/run-" + requestId;
  const nodes = flow.steps.map(({ tool: id, bindings = {} }, i): WorkflowNode => {
    const tool = catalog.tools.find((entry) => entry.id === id);
    if (!tool) throw new Error("Unavailable research tool " + id);
    const dependsOn = new Set<string>();
    const bound: Array<{ path: string; description: string }> = [];
    const args = tool.fields.map((field) => {
      const ref = bindings[field.key];
      if (ref) {
        const [index, ...parts] = ref.split("/");
        const source = Number(index);
        const prior = catalog.tools.find((t) => t.id === flow.steps[source]?.tool);
        const file = parts.join("/");
        if (!prior || !Number.isInteger(source) || source >= i || source < 0 ||
            !["result.json", "summary.md", ...prior.outputs].includes(file)) throw new Error("Invalid workflow binding " + ref);
        const path = base + "/step-" + source + "/" + file;
        dependsOn.add("step_" + source);
        bound.push({ path, description: field.label });
        return path;
      }
      const key = "s" + i + "_" + field.key.replace(/-/g, "_");
      const defaultValue = presets[field.key] ?? field.default ?? "";
      fields.push({ key, label: flow.steps.length === 1 ? field.label : tool.title + " · " + field.label,
        fieldType: "string", defaultValue, required: field.required, description: field.choices?.join(" / ") ?? field.kind });
      return "{{#inputs." + key + "#}}";
    });
    const destination = base + "/step-" + i;
    return { id: "step_" + i, kind: "code", language: "python", script: "# kappapilot-extension: " + tool.package + "\n" + runner, dependsOn: [...dependsOn],
      args: [tool.id, String(tool.version), destination, JSON.stringify(tool.fields.map((f) => f.key)), ...args],
      inputs: bound, timeoutSec: 3600, outputContract: { artifacts: [destination + "/result.json", destination + "/summary.md"], requireEvidence: true } };
  });
  return { schemaVersion: 2, title: flow.title, goal: flow.title, nodes, inputsSchema: fields,
    limits: { maxNodes: Math.max(nodes.length, 12), maxParallelNodes: 2, maxAttempts: 1, maxAssignments: Math.max(nodes.length, 24) } };
}

export function enabledTemplates(catalog: ResearchCatalog | null, templateId: string) {
  return catalog?.packages.some((p) => p.enabled && p.templates.includes(templateId)) ?? false;
}

/** Saved project workflows stay readable, including when a required package is unavailable. */
export function unavailablePackage(catalog: ResearchCatalog | null, definition: WorkflowDefinition): boolean {
  const inspect = (n: WorkflowNode): boolean => {
    if (n.kind === "loop") return n.bodyNodes.some(inspect);
    if (n.kind === "agent") return Boolean(catalog?.packages.some((p) => !p.enabled && p.specialists?.includes(n.expertId)));
    if (n.kind !== "code") return false;
    const script = n.script ?? "";
    const id = script.match(/^# kappapilot-extension: ([a-z0-9.-]+)(?:\r?\n|$)/)?.[1];
    if (id) return !catalog?.packages.some((p) => p.id === id && p.enabled);
    return Boolean(catalog?.packages.some((p) => !p.enabled && p.legacyScriptMarkers?.length &&
      p.legacyScriptMarkers.every((marker) => marker && script.includes(marker))));
  };
  return definition.nodes.some(inspect);
}
