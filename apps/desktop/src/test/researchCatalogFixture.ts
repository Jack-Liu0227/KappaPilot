import type { ResearchCatalog } from "@ai4s/sdk";
import { WORKFLOW_TEMPLATES } from "@/lib/workflowTemplates";

export function researchCatalogFixture(enabled = true): ResearchCatalog {
  return {
    schemaVersion: 1, tools: [], workflows: [],
    packages: [
      { id: "core", title: "General", enabled: true, version: 1, templates: [] },
      { id: "thermal-transport", title: "Thermal transport", enabled, version: 1, templates: WORKFLOW_TEMPLATES.map((t) => t.id) },
    ],
  };
}
