import type { CatalogTier, ResearchCatalog, SkillInfo } from "@ai4s/sdk";
import type { TFunction } from "i18next";
import {
  BookOpen, Bot, Boxes, Bug, ClipboardCheck, Compass, FilePenLine, FileSpreadsheet, FileText,
  FlaskConical, Gauge, Globe, Network, Presentation, Puzzle, Route, Settings2,
  type LucideIcon,
} from "lucide-react";

export const RESEARCH_SKILLS = [
  { id: "research-planning", icon: Route },
  { id: "literature-research", icon: BookOpen },
  { id: "data-modeling", icon: Gauge },
  { id: "design-optimization", icon: Boxes },
  { id: "experiment-design", icon: FlaskConical },
  { id: "scientific-reporting", icon: FileText },
] as const;

export const CORE_SKILL_IDS = new Set<string>(RESEARCH_SKILLS.map((s) => s.id));

const bundledIcons = new Map<string, LucideIcon>([
  ...RESEARCH_SKILLS.map(({ id, icon }) => [id, icon] as const),
  ["ai4s-agent", Bot], ["experiment-suite", FlaskConical], ["integrity-auditor", ClipboardCheck],
  ["literature-survey", BookOpen], ["mindmap-render", Network], ["paper-writer", FilePenLine],
  ["research-explorer", Compass], ["kappapilot-browser", Globe], ["customize-opencode", Settings2],
  ["browser", Globe], ["opencode", Settings2], ["report", Bug],
  ["docx", FileText], ["pdf", FileText], ["pptx", Presentation], ["xlsx", FileSpreadsheet],
]);

export type SkillSource = "builtin" | "project" | "user";

function comparablePath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  return /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("//") ? normalized.toLowerCase() : normalized;
}

function sourceOf(location: string | undefined, workspace: string | null): SkillSource | undefined {
  if (!location) return undefined;
  const path = comparablePath(location);
  if (workspace) {
    const root = comparablePath(workspace).replace(/\/+$/, "");
    if (path.startsWith(root + "/skills/") || path.startsWith(root + "/.agents/skills/")) return "project";
  }
  if (path.includes("/.agents/skills/") || path.includes("/.claude/skills/")) return "user";
  for (const root of ["/runtime/agent/skills/", "/xdg-config/opencode/skills/"]) {
    if (path.includes(root)) return path.includes(root + "user/") ? "user" : "builtin";
  }
  return path === "<built-in>" || path.startsWith("/builtin/") ? "builtin" : "user";
}

const VERTICAL_THERMAL_PACKAGES = new Set(["materials-atomistic", "synthesis-core"]);

export function defaultSkillClassification(
  id: string,
  source: SkillSource | undefined,
  catalog: ResearchCatalog | null,
): { tier: CatalogTier; packageId: string } {
  if (CORE_SKILL_IDS.has(id) && source === "builtin") {
    return { tier: "core", packageId: "core" };
  }
  const owners = catalog?.packages.filter((pkg) => (pkg.providedSkills ?? pkg.skills)?.includes(id)) ?? [];
  const capabilities = owners.filter((pkg) => pkg.tier === "capability");
  const owner = owners.length === 1 ? owners[0] : capabilities.length === 1 ? capabilities[0] : undefined;
  if (owner) {
    if (
      VERTICAL_THERMAL_PACKAGES.has(owner.id) &&
      catalog?.packages.some((pkg) => pkg.id === "thermal-transport")
    ) {
      return { tier: "domain", packageId: "thermal-transport" };
    }
    return { tier: owner.tier ?? "domain", packageId: owner.id };
  }
  if (CORE_SKILL_IDS.has(id)) {
    return { tier: "core", packageId: "core" };
  }
  return { tier: "external", packageId: source === "builtin" ? "external" : (source ?? "external") };
}

export function resolveSkillClassification(
  id: string,
  source: SkillSource | undefined,
  catalog: ResearchCatalog | null,
): { tier: CatalogTier; packageId: string; overridden: boolean; enabled: boolean } {
  const base = defaultSkillClassification(id, source, catalog);
  const override = catalog?.overrides?.skills?.[id];
  if (!override) {
    return { ...base, overridden: false, enabled: true };
  }
  return {
    tier: override.tier,
    packageId: override.package ?? base.packageId,
    overridden: true,
    enabled: override.enabled !== false,
  };
}

export interface CatalogSkill extends SkillInfo {
  id: string;
  title: string;
  summary: string;
  icon: LucideIcon;
  source?: SkillSource;
  available: boolean;
  draft: string;
  tier: CatalogTier;
  packageId: string;
  overridden: boolean;
  enabled: boolean;
}

function describe(
  skill: SkillInfo,
  workspace: string | null,
  t: TFunction<"pages">,
  catalog: ResearchCatalog | null,
  available = true,
): CatalogSkill {
  const id = skill.id ?? skill.name;
  const source = sourceOf(skill.location, workspace);
  const icon = source === "builtin" ? bundledIcons.get(id) : undefined;
  const words = id.replace(/[-_]+/g, " ");
  const title = skill.name !== id ? skill.name : words.charAt(0).toUpperCase() + words.slice(1);
  const bundled = source === "builtin";
  const prefix = "skills.research." + id;
  const classification = resolveSkillClassification(id, source, catalog);
  return {
    ...skill, id, source, available, icon: icon ?? Puzzle,
    ...classification,
    title: bundled ? t(prefix + ".title", { defaultValue: title }) : title,
    summary: bundled ? t(prefix + ".description", { defaultValue: skill.description }) : skill.description,
    draft: bundled ? t(prefix + ".draft", { defaultValue: "" }) : "",
  };
}

/** Only the effective skill from the runtime may supply instructions or a slash command. */
export function catalogSkills(
  skills: SkillInfo[],
  workspace: string | null,
  t: TFunction<"pages">,
  catalog: ResearchCatalog | null = null,
): CatalogSkill[] {
  const live = new Map(skills.map((skill) => {
    const entry = describe(skill, workspace, t, catalog);
    return [entry.id, entry] as const;
  }));
  const core: CatalogSkill[] = [];
  if (RESEARCH_SKILLS.some(({ id }) => live.get(id)?.source === "builtin")) {
    for (const { id } of RESEARCH_SKILLS) {
      const entry = live.get(id);
      if (entry && entry.source !== "builtin") continue;
      core.push(entry ?? describe({ name: id, description: "", location: "<built-in>" }, workspace, t, catalog, false));
      live.delete(id);
    }
  }
  return [...core, ...[...live.values()].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))];
}
