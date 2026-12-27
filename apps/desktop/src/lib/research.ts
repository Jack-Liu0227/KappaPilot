import type {
  CatalogClassificationOverride,
  CatalogOverrides,
  CatalogTier,
  ResearchCatalog,
  ResearchFlow,
  ResearchOperation,
  RuntimeToolSourceKind,
  WorkflowDefinition,
  WorkflowInputField,
  WorkflowNode,
} from "@ai4s/sdk";
import coreManifest from "../../../../runtime/tools/catalog.json";

export const CORE_RESEARCH_CATALOG: ResearchCatalog = {
  schemaVersion: 1,
  packages: [{
    id: coreManifest.id,
    title: coreManifest.title,
    enabled: true,
    version: coreManifest.version,
    tier: "core",
    templates: [],
  }],
  tools: coreManifest.tools.map((tool) => ({ ...tool, package: coreManifest.id })) as unknown as ResearchOperation[],
  workflows: coreManifest.workflows as unknown as ResearchFlow[],
};

export function emptyCatalogOverrides(): CatalogOverrides {
  return { schemaVersion: 1, skills: {}, tools: {} };
}

export interface UnifiedToolEntry {
  id: string;
  title: string;
  description?: string;
  sourceKind: Exclude<RuntimeToolSourceKind, "mcp">;
  defaultTier: CatalogTier;
  defaultPackage: string;
  tier: CatalogTier;
  packageId: string;
  enabled: boolean;
  overridden: boolean;
  category?: string;
  skills: string[];
  operation?: ResearchOperation;
}

export interface ClassificationSuggestion {
  kind: "skill" | "tool";
  id: string;
  title: string;
  fromTier: CatalogTier;
  toTier: CatalogTier;
  fromPackage: string;
  toPackage: string;
}

const VERTICAL_THERMAL_PACKAGES = new Set(["materials-atomistic", "synthesis-core"]);

function resolveDefaultToolDomain(
  packageId: string,
  pkgTier: CatalogTier | undefined,
  catalog: ResearchCatalog | null,
): { tier: CatalogTier; packageId: string } {
  if (
    VERTICAL_THERMAL_PACKAGES.has(packageId) &&
    catalog?.packages.some((entry) => entry.id === "thermal-transport")
  ) {
    return { tier: "domain", packageId: "thermal-transport" };
  }
  return { tier: pkgTier ?? (packageId === "core" ? "core" : "domain"), packageId };
}

export function effectiveToolClassification(
  tool: ResearchOperation,
  catalog: ResearchCatalog | null,
): CatalogClassificationOverride & { overridden: boolean; enabled: boolean } {
  const pkg = catalog?.packages.find((entry) => entry.id === tool.package);
  const resolved = resolveDefaultToolDomain(tool.package, pkg?.tier, catalog);
  const override = catalog?.overrides?.tools?.[tool.id];
  if (override) {
    return {
      tier: override.tier,
      package: override.package ?? resolved.packageId,
      enabled: override.enabled !== false,
      overridden: true,
    };
  }
  return { tier: resolved.tier, package: resolved.packageId, enabled: true, overridden: false };
}

export function unifiedToolsCatalog(
  catalog: ResearchCatalog,
): UnifiedToolEntry[] {
  const overrides = catalog.overrides?.tools ?? {};
  const entries: UnifiedToolEntry[] = [];
  const seen = new Set<string>();

  const applyOverride = (
    id: string,
    defaultTier: CatalogTier,
    defaultPackage: string,
  ): { tier: CatalogTier; packageId: string; enabled: boolean; overridden: boolean } => {
    const override = overrides[id];
    if (!override) {
      return { tier: defaultTier, packageId: defaultPackage, enabled: true, overridden: false };
    }
    return {
      tier: override.tier,
      packageId: override.package ?? defaultPackage,
      enabled: override.enabled !== false,
      overridden: true,
    };
  };

  for (const op of catalog.tools) {
    const pkg = catalog.packages.find((entry) => entry.id === op.package);
    const resolved = resolveDefaultToolDomain(op.package, pkg?.tier, catalog);
    const cls = applyOverride(op.id, resolved.tier, resolved.packageId);
    seen.add(op.id);
    entries.push({
      id: op.id,
      title: op.title,
      description: op.description,
      sourceKind: "research-cli",
      defaultTier: resolved.tier,
      defaultPackage: resolved.packageId,
      ...cls,
      category: op.skill,
      skills: [...new Set([op.skill, ...(op.skills ?? [])])],
      operation: op,
    });
  }

  for (const rt of catalog.runtimeTools ?? []) {
    if (rt.sourceKind === "mcp" || seen.has(rt.id)) continue;
    const defaultPackage = rt.defaultPackage ?? (rt.defaultTier === "external" ? "external" : "core");
    const cls = applyOverride(rt.id, rt.defaultTier, defaultPackage);
    seen.add(rt.id);
    entries.push({
      id: rt.id,
      title: rt.title,
      description: rt.description,
      sourceKind: rt.sourceKind,
      defaultTier: rt.defaultTier,
      defaultPackage,
      ...cls,
      category: rt.category,
      skills: rt.skills ?? [],
    });
  }

  return entries;
}

const CORE_SKILL_SET = new Set([
  "research-planning",
  "literature-research",
  "data-modeling",
  "design-optimization",
  "experiment-design",
  "scientific-reporting",
]);

const EXTERNAL_SKILL_RE = /(?:^|[-_])(docx|pdf|pptx|xlsx|office|browser|playwright|zotero|computer|humanizer)(?:$|[-_])/i;

export function suggestCatalogOverrides(
  skills: Array<{
    id: string;
    title: string;
    source?: string;
    tier: CatalogTier;
    packageId: string;
    enabled?: boolean;
  }>,
  tools: UnifiedToolEntry[],
  catalog: ResearchCatalog,
): { next: CatalogOverrides; changes: ClassificationSuggestion[] } {
  const existing = catalog.overrides ?? emptyCatalogOverrides();
  const nextSkills: Record<string, CatalogClassificationOverride> = { ...existing.skills };
  const nextTools: Record<string, CatalogClassificationOverride> = { ...existing.tools };
  const changes: ClassificationSuggestion[] = [];
  const enabledPackages = catalog.packages.filter((p) => p.enabled);

  for (const skill of skills) {
    if (existing.skills?.[skill.id]) continue;
    let targetTier: CatalogTier = skill.tier;
    let targetPkg = skill.packageId;

    if (CORE_SKILL_SET.has(skill.id) && skill.source === "builtin") {
      targetTier = "core";
      targetPkg = "core";
    } else {
      const declared = enabledPackages.filter((pkg) => (pkg.providedSkills ?? pkg.skills)?.includes(skill.id));
      const shared = declared.filter((pkg) => pkg.tier === "capability");
      const explicitPkg = declared.length === 1 ? declared[0] : shared.length === 1 ? shared[0] : undefined;
      if (explicitPkg) {
        targetTier = explicitPkg.tier ?? "domain";
        targetPkg = explicitPkg.id;
      } else {
        const linked = new Set(catalog.tools.filter((tool) => tool.skill === skill.id || tool.skills?.includes(skill.id)).map((tool) => tool.package));
        const linkedPkg = !declared.length && linked.size === 1 ? enabledPackages.find((pkg) => linked.has(pkg.id)) : undefined;
        if (linkedPkg && !CORE_SKILL_SET.has(skill.id)) {
          targetTier = linkedPkg.tier ?? "domain";
          targetPkg = linkedPkg.id;
        } else if (EXTERNAL_SKILL_RE.test(skill.id)) {
          targetTier = "external";
          targetPkg = "external";
        }
      }
    }

    if (targetTier !== skill.tier || targetPkg !== skill.packageId) {
      const prevEntry = existing.skills?.[skill.id];
      const pkgField = targetPkg && targetPkg !== "external" ? { package: targetPkg } : {};
      const enabledField = prevEntry?.enabled === false ? { enabled: false } : {};
      nextSkills[skill.id] = { tier: targetTier, ...pkgField, ...enabledField };
      changes.push({
        kind: "skill",
        id: skill.id,
        title: skill.title,
        fromTier: skill.tier,
        toTier: targetTier,
        fromPackage: skill.packageId,
        toPackage: targetPkg,
      });
    }
  }

  for (const tool of tools) {
    if (existing.tools?.[tool.id]) continue;
    const targetTier = tool.defaultTier;
    const targetPkg = tool.defaultPackage;
    if (tool.tier !== targetTier || tool.packageId !== targetPkg) {
      const prevEntry = existing.tools?.[tool.id];
      const pkgField = targetPkg && targetPkg !== "external" ? { package: targetPkg } : {};
      const enabledField = prevEntry?.enabled === false ? { enabled: false } : {};
      if (Object.keys(enabledField).length === 0) {
        delete nextTools[tool.id];
      } else {
        nextTools[tool.id] = { tier: targetTier, ...pkgField, ...enabledField };
      }
      changes.push({
        kind: "tool",
        id: tool.id,
        title: tool.title,
        fromTier: tool.tier,
        toTier: targetTier,
        fromPackage: tool.packageId,
        toPackage: targetPkg,
      });
    }
  }

  return {
    next: { schemaVersion: 1, skills: nextSkills, tools: nextTools },
    changes,
  };
}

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
  "approved = bool(os.environ.get('SCIMESH_APPROVED_DEPENDENCY_PROFILES')) or os.environ.get('SCIMESH_APPROVED_DOCUMENT_INSTALL') == '1'",
  "result = api.invoke(tool, inputs, destination, int(version), prepare_environment=approved)",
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
    const dependencies = tool.dependencies?.length ? "# kappapilot-dependencies: " + tool.dependencies.join(",") + "\n" : "";
    return { id: "step_" + i, kind: "code", language: "python", script: "# kappapilot-extension: " + tool.package + "\n" + dependencies + runner, dependsOn: [...dependsOn],
      args: [tool.id, String(tool.version), destination, JSON.stringify(tool.fields.map((f) => f.key)), ...args],
      inputs: bound, timeoutSec: 3600, outputContract: { artifacts: [destination + "/result.json", destination + "/summary.md"], requireEvidence: true } };
  });
  return { schemaVersion: 2, title: flow.title, goal: flow.title, nodes, inputsSchema: fields,
    limits: { maxNodes: Math.max(nodes.length, 12), maxParallelNodes: 2, maxAttempts: 3, maxAssignments: Math.max(nodes.length, 24) } };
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
    return false;
  };
  return definition.nodes.some(inspect);
}
