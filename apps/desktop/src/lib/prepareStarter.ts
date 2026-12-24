import type { WorkflowStarterIntent } from "@ai4s/shared";
import i18n from "@/i18n";
import { starterDefinition } from "@/extensions/registry";
import { researchDefinition } from "./research";
import { getWorkflowClient } from "./workflow";
import { availableWorkflowTemplates } from "./workflowTemplates";
import { scopeBuiltinOutputs } from "./workflowOutputPaths";

export async function prepareStarter(workspace: string | undefined, sessionId: string, intent: WorkflowStarterIntent, requestId: string) {
  const client = workspace && getWorkflowClient(workspace);
  if (!client) throw new Error(i18n.t("pages:tasks.requestUnavailable"));
  const [catalog, engine] = await Promise.all([client.researchCatalog(), client.engineStatus()]);
  const warming = engine.installationState === "installing" && engine.installationPhase === "warmingSdk";
  if (!engine.ready && !warming) throw new Error(engine.error || i18n.t("session:starters.scope.engineMissing", { engine: engine.engine }));
  const template = availableWorkflowTemplates(catalog).find((entry) => entry.packageId === intent.packageId && entry.id === intent.templateId);
  if (!template) throw new Error(i18n.t("pages:tasks.templateUnavailable", { id: intent.templateId }));
  const definition = "steps" in template.source ? researchDefinition(catalog, template.source, requestId) : structuredClone(template.source);
  definition.title = i18n.t("workflows.templates." + template.id + ".title", { ns: "pages", defaultValue: definition.title });
  definition.goal = i18n.t("workflows.templates." + template.id + ".goal", { ns: "pages", defaultValue: definition.goal, interpolation: { skipOnVariables: true } });
  const example = await starterDefinition(intent, definition);
  const scoped = "steps" in template.source ? example : scopeBuiltinOutputs(example, template.id, requestId, catalog);
  const fields = scoped.inputsSchema ?? [];
  const inputs = Object.fromEntries(fields.flatMap((field) => {
    const value = intent.inputs[field.key] ?? scoped.defaultInputs?.[field.key] ?? field.defaultValue;
    return value === undefined ? [] : [[field.key, value]];
  }));
  return client.prepareRun(scoped, requestId, sessionId, inputs);
}
