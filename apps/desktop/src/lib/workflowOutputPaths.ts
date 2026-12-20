import { parseWorkflowDefinition, type WorkflowDefinition } from "@ai4s/sdk";

const builtinOutputRoots = new Map([
  ["inverse-design", "results/thermal-conductivity"],
  ["literature-review", "results/literature-review"],
  ["literature-data", "results/research-analysis"],
  ["crystal-design", "results/crystal-design"],
  ["ai4kappa-screen", "results/ai4kappa-screening"],
  ["synthesis-plan", "results/synthesis-plan"],
  ["experimental-feedback", "results/experimental-feedback"],
]);
const runDirectory = "/run-(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})";
const previousRoot = new RegExp(`^(${[...builtinOutputRoots.values()].join("|")})${runDirectory}(?=/|$)`);

/** Scope built-in outputs and keep the scripts, inputs, and output contracts in sync. */
export function scopeBuiltinOutputs(definition: WorkflowDefinition, templateId: string | undefined, requestId: string): WorkflowDefinition {
  const root = templateId ? builtinOutputRoots.get(templateId) : undefined;
  const original = JSON.stringify(definition);
  let scoped = original;
  if (root) {
    const path = new RegExp(`${root}(?:${runDirectory})?(?![\\w-])`, "g");
    scoped = scoped.replace(path, `${root}/run-${requestId}`);
  } else {
    // Historical definitions already contain their run directory. Find it in the declared outputs
    // so a workflow that only reads a previous run's artifacts keeps those inputs.
    const priorRuns = new Map<string, string>();
    for (const node of definition.nodes) {
      if (!("outputContract" in node)) continue;
      for (const path of node.outputContract?.artifacts ?? []) {
        const match = previousRoot.exec(path);
        if (match) priorRuns.set(match[0], `${match[1]}/run-${requestId}`);
      }
    }
    for (const [previous, next] of priorRuns) scoped = scoped.replaceAll(previous, next);
  }
  // Only relocate paths owned by this definition. External receipts remain pinned.
  const toolRoot = new RegExp(`^(results/(?:modules/[^/]+/)*research-tools)${runDirectory}(?=/)`);
  for (const node of definition.nodes) {
    if (!("outputContract" in node)) continue;
    for (const path of node.outputContract?.artifacts ?? []) {
      const found = toolRoot.exec(path);
      if (found) scoped = scoped.replaceAll(found[0], found[1] + "/run-" + requestId);
    }
  }
  if (scoped === original) return structuredClone(definition);
  const resolved = JSON.parse(scoped);
  // A review, previous round or filled sheet can be under a previous run of this same template.
  if (original.includes("research-tools/run-") || templateId === "experimental-feedback" || templateId === "inverse-design" ||
      definition.nodes.some((node) => node.id === "advance_round" || node.id === "design_candidates")) {
    resolved.inputsSchema = structuredClone(definition.inputsSchema);
    resolved.defaultInputs = structuredClone(definition.defaultInputs);
  }
  return parseWorkflowDefinition(resolved);
}
