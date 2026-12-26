import { parseWorkflowDefinition, type ResearchCatalog, type WorkflowDefinition } from "@ai4s/sdk";

import { collectOutputRoots } from "../../../../runtime/extensions/index.ts";

// Keep in sync with runtime/osd-plugin/workflow.ts: agent template (`tpl-`) and
// composed (`agent-`) request IDs create run directories that must be rebased on replay.
const runDirectory = "/run-(?:(?:tpl-[0-9a-f]{32})|(?:agent-[0-9a-f]{64})|(?:[0-9a-f]{32})|(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Scope built-in outputs and keep the scripts, inputs, and output contracts in sync. */
export function scopeBuiltinOutputs(
  definition: WorkflowDefinition,
  templateId: string | undefined,
  requestId: string,
  catalog?: ResearchCatalog | null,
): WorkflowDefinition {
  const roots = collectOutputRoots(catalog);
  const root = templateId ? roots.get(templateId) : undefined;
  const original = JSON.stringify(definition);
  let scoped = original;
  if (root) {
    const path = new RegExp(`${escapeRegExp(root)}(?:${runDirectory})?(?![\\w-])`, "g");
    scoped = scoped.replace(path, `${root}/run-${requestId}`);
  } else {
    const allRoots = [...new Set(roots.values())].map(escapeRegExp);
    const previousRoot = allRoots.length
      ? new RegExp(`^(${allRoots.join("|")})${runDirectory}(?=/|$)`)
      : null;
    // Historical definitions already contain their run directory. Find it in the declared outputs
    // so a workflow that only reads a previous run's artifacts keeps those inputs.
    const priorRuns = new Map<string, string>();
    for (const node of definition.nodes) {
      if (!("outputContract" in node)) continue;
      for (const path of node.outputContract?.artifacts ?? []) {
        const match = previousRoot?.exec(path);
        if (match) priorRuns.set(match[0], `${match[1]}/run-${requestId}`);
      }
    }
    for (const [previous, next] of priorRuns) scoped = scoped.replaceAll(previous, next);
    const atomisticRoot = roots.get("structure-relax-phonon");
    // The first version of the atomistic template wrote to a fixed directory.
    if (atomisticRoot && definition.nodes.some((node) =>
      "outputContract" in node && node.outputContract?.artifacts.includes(atomisticRoot + "/relax/result.json"),
    )) {
      const path = new RegExp(`${escapeRegExp(atomisticRoot)}(?!${runDirectory})(?![\\w-])`, "g");
      scoped = scoped.replace(path, `${atomisticRoot}/run-${requestId}`);
    }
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
  // User inputs can reference an earlier run of any workflow. Only rebase generated paths.
  resolved.inputsSchema = structuredClone(definition.inputsSchema);
  resolved.defaultInputs = structuredClone(definition.defaultInputs);
  return parseWorkflowDefinition(resolved);
}
