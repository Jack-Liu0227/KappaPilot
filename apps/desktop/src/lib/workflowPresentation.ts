import type { TFunction } from "i18next";
import type { WorkflowNode } from "@ai4s/sdk";

const NODE_KIND_BADGE_KEYS: Record<string, string> = {
  agent: "workflows.dag.expert",
  llm: "workflows.v2.llm",
  code: "workflows.v2.code",
  tool: "workflows.v2.tool",
  http: "workflows.v2.http",
  if_else: "workflows.v2.ifElse",
  loop: "workflows.v2.loop",
  human_gate: "workflows.v2.humanGate",
  subworkflow: "workflows.v2.subworkflow",
  join: "workflows.dag.join",
  jinja: "workflows.v2.jinja",
  json_extract: "workflows.v2.jsonExtract",
};

export function researchLabelSlug(id: string): string {
  return id.replaceAll(".", "_");
}

export function workflowFieldLabelSlug(label: string): string {
  return label
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{ASCII}]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function researchLabel(
  t: TFunction<"pages">,
  id: string,
  fallback?: string,
): string {
  return t("skills.research.labels." + researchLabelSlug(id), {
    defaultValue: fallback ?? id,
  });
}

export function packageTitle(
  t: TFunction<"pages">,
  id: string,
  fallback?: string,
): string {
  return researchLabel(t, id, fallback);
}

export function tierShortLabel(
  t: TFunction<"pages">,
  tier: string,
): string {
  return t("skills.tierShort." + tier, { defaultValue: tier });
}

export function workflowNodeTitle(
  t: TFunction<"pages">,
  node: { id: string },
  fallback?: string,
): string {
  return t(`workflows.steps.${node.id}`, {
    defaultValue: fallback ?? node.id,
  });
}

export function workflowFieldLabel(
  t: TFunction<"pages">,
  label: string,
): string {
  const slug = workflowFieldLabelSlug(label);
  if (!slug) return label;
  return t(`workflows.fieldLabels.${slug}`, { defaultValue: label });
}

export function workflowNodeBadge(
  t: TFunction<"pages">,
  node: WorkflowNode,
  fallback: string,
): string {
  const key = NODE_KIND_BADGE_KEYS[node.kind === "template" ? node.template : node.kind];
  return key ? t(key, { defaultValue: fallback }) : fallback;
}

/** A template ID selects shipped copy. Saved and user-edited text belongs to its author. */
export function workflowPresentation(
  t: TFunction<"pages">,
  templateId: string | null,
  source: { title: string; goal?: string },
) {
  const { title, goal = "" } = source;
  if (!templateId) return { title, description: goal };

  const templateKey = "workflows.templates." + templateId;
  const researchItem = /^(?:flow|tool)-(.+)$/.exec(templateId)?.[1];
  const titleKey = researchItem
    ? "skills.research.labels." + researchLabelSlug(researchItem)
    : templateKey + ".title";
  // A future package can supply plain text even before its translations ship.
  const summary = goal !== title && !goal.includes("{{#") ? goal : "";
  return {
    title: t(titleKey, { defaultValue: title }),
    description: t(templateKey + ".description", { defaultValue: summary }),
  };
}
