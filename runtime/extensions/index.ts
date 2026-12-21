// UI-only adapters for bundled, versioned workflows. Manifest workflows and
// individual operations are discovered at runtime without importing client code.
import type { WorkflowDefinition } from "@ai4s/sdk";
import { THERMAL_WORKFLOWS, OUTPUT_ROOTS } from "./thermal-transport/workflows.ts";

export interface WorkflowTemplate {
  id: string;
  version: number;
  definition: WorkflowDefinition;
}

export const bundledTemplates: readonly WorkflowTemplate[] = THERMAL_WORKFLOWS;
export const builtinOutputRoots = new Map(OUTPUT_ROOTS);
