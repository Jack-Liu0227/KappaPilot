// Foundation registry for bundled TypeScript extension modules.
// New domains should prefer declarative `extension.json` + `workflows/*.json`
// (which are discovered automatically at runtime without touching this file);
// legacy or code-generated workflow modules register here under one contract.
import type { ResearchCatalog, WorkflowDefinition } from "@ai4s/sdk";
import { THERMAL_WORKFLOWS, OUTPUT_ROOTS as THERMAL_OUTPUT_ROOTS } from "./domains/thermal-transport/workflows.ts";

export interface WorkflowTemplate {
  id: string;
  version: number;
  definition: WorkflowDefinition;
}

export interface ExtensionModuleSpec {
  packageId: string;
  templates: readonly WorkflowTemplate[];
  outputRoots: readonly [string, string][];
}

export const extensionModules: readonly ExtensionModuleSpec[] = [
  {
    packageId: "thermal-transport",
    templates: THERMAL_WORKFLOWS,
    outputRoots: THERMAL_OUTPUT_ROOTS,
  },
];

export const bundledTemplates: readonly WorkflowTemplate[] = extensionModules.flatMap((mod) => mod.templates);

export const builtinOutputRoots = new Map<string, string>([
  ...extensionModules.flatMap((mod) => mod.outputRoots),
  ["structure-relax-phonon", "results/materials-relax-phonon"],
  ["deep-literature-index", "results/deep-literature"],
  ["publication-literature-review", "results/pub-review"],
]);

/** Collect all known output roots from bundled modules and any enabled declarative packages. */
export function collectOutputRoots(catalog?: ResearchCatalog | null): Map<string, string> {
  const roots = new Map(builtinOutputRoots);
  for (const pkg of catalog?.packages ?? []) {
    if (!pkg.enabled || !pkg.outputRoots) continue;
    for (const [templateId, rootPath] of Object.entries(pkg.outputRoots)) {
      roots.set(templateId, rootPath);
    }
  }
  return roots;
}

export function resolveOutputRoot(templateId: string | undefined, catalog?: ResearchCatalog | null): string | undefined {
  if (!templateId) return undefined;
  return collectOutputRoots(catalog).get(templateId);
}

export function resolveBundledTemplate(id: string): { packageId: string; template: WorkflowTemplate } | undefined {
  for (const mod of extensionModules) {
    const found = mod.templates.find((item) => item.id === id);
    if (found) return { packageId: mod.packageId, template: found };
  }
  return undefined;
}
