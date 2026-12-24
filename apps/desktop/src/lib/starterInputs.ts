import type { WorkflowStarterIntent } from "@ai4s/shared";
import presets from "../../../../examples/starter-inputs.json";

const examples: Record<string, Pick<WorkflowStarterIntent, "example" | "inputs">> = presets;

export function withStarterInputs(intent: WorkflowStarterIntent): WorkflowStarterIntent {
  const preset = examples[intent.packageId + "/" + intent.templateId];
  return preset ? { ...intent, example: preset.example, inputs: { ...preset.inputs, ...intent.inputs } } : intent;
}
