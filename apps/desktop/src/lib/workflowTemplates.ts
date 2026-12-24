import type { ResearchCatalog, WorkflowDefinition, WorkflowExpert, WorkflowNode } from "@ai4s/sdk";
import { bundledTemplates, type WorkflowTemplate } from "../../../../runtime/extensions/index.ts";
export type { WorkflowTemplate };
export type WorkflowTemplateId = WorkflowTemplate["id"];

export const WORKFLOW_TEMPLATES = bundledTemplates;

/** Recipes come from the host. Rich bundled and declarative extension templates are available when their owner is enabled. */
export function availableWorkflowTemplates(catalog: ResearchCatalog | null) {
  if (!catalog) return [];
  const recipes = catalog.workflows.map((flow) => ({
    id: "flow-" + flow.id, title: flow.title, packageId: flow.package ?? "core", source: flow,
  }));
  const declarative = (catalog.templateDefinitions ?? []).flatMap((item) => {
    const owner = catalog.packages.find((pkg) => pkg.enabled && pkg.id === item.package);
    return owner ? [{ id: item.id, title: item.definition.title, packageId: owner.id, source: item.definition }] : [];
  });
  const seen = new Set(declarative.map((item) => item.id));
  const bundled = WORKFLOW_TEMPLATES.flatMap((template) => {
    if (seen.has(template.id)) return [];
    const owner = catalog.packages.find((pkg) => pkg.enabled && pkg.templates.includes(template.id));
    return owner ? [{ id: template.id, title: template.definition.title, packageId: owner.id, source: template.definition }] : [];
  });
  return [...recipes, ...declarative, ...bundled];
}

export function requiredConnectors(definition: WorkflowDefinition): string[] {
  // Built-in tools run directly on the host without an MCP server.
  return [...new Set(workflowNodes(definition.nodes).flatMap(
    (node) => node.kind === "tool" && node.serverId && node.serverId !== "scimesh" ? [node.serverId] : [],
  ))];
}

export function instantiateWorkflowTemplate(template: WorkflowTemplate): WorkflowDefinition {
  return structuredClone(template.definition);
}

/** Expand a reusable workflow into independent, namespaced nodes. */
export function insertWorkflowModule(target: WorkflowDefinition, source: WorkflowDefinition, predecessor: string | null = null): WorkflowDefinition {
  if (workflowNodes(target.nodes).length + workflowNodes(source.nodes).length > target.limits.maxNodes) throw new Error("The module exceeds this workflow's node limit.");
  if (predecessor && !target.nodes.some((node) => node.id === predecessor)) throw new Error("The module predecessor is unavailable.");
  const base = source.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "workflow";
  let index = 1;
  let namespace = `module-${base}-${index}`;
  while (target.nodes.some((node) => node.id.startsWith(`${namespace}.`)) || target.inputsSchema?.some((field) => field.key.startsWith(`${namespace}_`))) namespace = `module-${base}-${++index}`;
  const encoder = new TextEncoder();
  const ids = new Map<string, string>(source.nodes.map((node, position) => {
    let localId = node.id;
    if (encoder.encode(localId).length > 70) {
      localId = "";
      for (const character of node.id) {
        if (encoder.encode(localId + character).length > 60) break;
        localId += character;
      }
      localId += `-${position + 1}`;
    }
    return [node.id, `${namespace}.${localId}`];
  }));
  const inputKeys = new Map([...new Set([...(source.inputsSchema ?? []).map((field) => field.key), ...Object.keys(source.defaultInputs ?? {})])].map((key, position) => [key, `${namespace}_input_${position + 1}`]));
  const path = (value: string) => value.startsWith("results/") ? `results/modules/${namespace}/${value.slice(8)}` : `workflows/modules/${namespace}/${value}`;
  const paths = [...new Set(workflowNodes(source.nodes).flatMap((node) => {
    const inputs = "inputs" in node && Array.isArray(node.inputs) ? node.inputs.map((input) => input.path) : [];
    const artifacts = "outputContract" in node && node.outputContract ? node.outputContract.artifacts : [];
    return [...inputs, ...artifacts];
  }))].sort((first, second) => second.length - first.length);
  // A single pass rewrites Unicode directories and prevents rewriting inserted paths again.
  const references = new RegExp([...paths.filter(Boolean).map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "(?:workflows|results)/[^\\s\"'<>(),;!?]+"].join("|"), "g");
  const text = (value: string, mapping: ReadonlyMap<string, string>): string => value.replace(references, path)
    .replace(/nodes\.([A-Za-z0-9_.-]+)/g, (token, reference: string) => {
      const id = [...mapping.keys()].sort((a, b) => b.length - a.length).find((candidate) => reference === candidate || reference.startsWith(`${candidate}.`));
      return id ? `nodes.${mapping.get(id)}${reference.slice(id.length)}` : token;
    }).replace(/inputs\.([A-Za-z0-9_-]+)/g, (token, key: string) => inputKeys.has(key) ? `inputs.${inputKeys.get(key)}` : token);
  function rewriteValue(value: unknown, mapping: ReadonlyMap<string, string>): unknown {
    if (typeof value === "string") return text(value, mapping);
    if (Array.isArray(value)) return value.map((item) => rewriteValue(item, mapping));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewriteValue(item, mapping)]));
    return value;
  }
  const rewriteNode = (node: WorkflowNode, mapping: ReadonlyMap<string, string>, connectPredecessor: boolean): WorkflowNode => {
    const id = mapping.get(node.id);
    if (!id) throw new Error("The module contains an invalid node identity.");
    const dependsOn = node.dependsOn.map((dependency) => {
      const mapped = mapping.get(dependency);
      if (!mapped) throw new Error("The module contains an unavailable dependency.");
      return mapped;
    });
    if (connectPredecessor && predecessor && dependsOn.length === 0) dependsOn.push(predecessor);
    const when = node.when ? { ...node.when, sourceNode: mapping.get(node.when.sourceNode) ?? node.when.sourceNode } : node.when;
    const base = { ...node, id, dependsOn, ...(when !== undefined ? { when } : {}) };
    const inputs = "inputs" in node && node.inputs ? node.inputs.map((input) => ({ ...input, path: path(input.path), description: input.description ? text(input.description, mapping) : input.description })) : [];
    const outputContract = "outputContract" in node && node.outputContract ? { ...node.outputContract, artifacts: node.outputContract.artifacts.map(path) } : undefined;
    switch (node.kind) {
      case "agent": return { ...node, ...base, kind: "agent", goal: text(node.goal, mapping), inputs, outputContract: outputContract ?? node.outputContract };
      case "llm": return { ...node, ...base, kind: "llm", userPrompt: text(node.userPrompt, mapping), systemPrompt: node.systemPrompt ? text(node.systemPrompt, mapping) : node.systemPrompt, inputs, outputContract };
      case "code": return { ...node, ...base, kind: "code", script: node.script ? text(node.script, mapping) : node.script, scriptPath: node.scriptPath ? path(node.scriptPath) : node.scriptPath, args: node.args?.map((value) => text(value, mapping)), inputs, outputContract };
      case "tool": return { ...node, ...base, kind: "tool", arguments: Object.fromEntries(Object.entries(node.arguments ?? {}).map(([key, value]) => [key, rewriteValue(value, mapping)])), outputContract };
      case "http": return { ...node, ...base, kind: "http", url: text(node.url, mapping), body: rewriteValue(node.body, mapping), headers: Object.fromEntries(Object.entries(node.headers ?? {}).map(([key, value]) => [key, text(value, mapping)])), query: Object.fromEntries(Object.entries(node.query ?? {}).map(([key, value]) => [key, text(value, mapping)])), outputContract };
      case "template": return { ...node, ...base, kind: "template", source: node.source ? text(node.source, mapping) : node.source };
      case "if_else": return { ...node, ...base, kind: "if_else", branches: node.branches.map((branch) => ({ ...branch, condition: text(branch.condition, mapping) })) };
      case "human_gate": return { ...node, ...base, kind: "human_gate", prompt: text(node.prompt, mapping), reviewArtifacts: node.reviewArtifacts?.map(path) };
      case "subworkflow": return { ...node, ...base, kind: "subworkflow", inputMapping: Object.fromEntries(Object.entries(node.inputMapping ?? {}).map(([key, value]) => [key, text(value, mapping)])) };
      case "loop": {
        const nested = new Map([...mapping, ...node.bodyNodes.map((child) => [child.id, child.id] satisfies [string, string])]);
        return { ...node, ...base, kind: "loop", itemsExpr: node.itemsExpr ? text(node.itemsExpr, mapping) : node.itemsExpr, conditionExpr: node.conditionExpr ? text(node.conditionExpr, mapping) : node.conditionExpr, bodyNodes: node.bodyNodes.map((child) => rewriteNode(child, nested, false)), outputContract };
      }
    }
  };
  const nodes = source.nodes.map((node) => rewriteNode(node, ids, true));
  const inputsSchema = [...(target.inputsSchema ?? []), ...(source.inputsSchema ?? []).map((field) => ({ ...structuredClone(field), key: inputKeys.get(field.key) ?? field.key }))];
  const defaultInputs = { ...target.defaultInputs, ...Object.fromEntries(Object.entries(source.defaultInputs ?? {}).map(([key, value]) => [inputKeys.get(key) ?? key, structuredClone(value)])) };
  return { ...target, schemaVersion: target.schemaVersion === 2 || source.schemaVersion === 2 ? 2 : 1, title: target.title || source.title, goal: target.goal || text(source.goal, ids), nodes: [...target.nodes, ...nodes], ...(inputsSchema.length ? { inputsSchema } : {}), ...(Object.keys(defaultInputs).length ? { defaultInputs } : {}) };
}

export function missingWorkflowExperts(definition: WorkflowDefinition, experts: readonly WorkflowExpert[]): string[] {
  const loaded = new Set(experts.map((expert) => expert.id));
  return [...new Set(workflowNodes(definition.nodes).flatMap((node) => node.kind === "agent" && !loaded.has(node.expertId) ? [node.expertId || "?"] : []))];
}

export function workflowNodes(nodes: readonly WorkflowNode[]): WorkflowNode[] {
  return nodes.flatMap((node) => node.kind === "loop" ? [node, ...workflowNodes(node.bodyNodes)] : [node]);
}
