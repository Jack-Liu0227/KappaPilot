import type { ComponentType, ReactNode } from "react";
import type { WorkflowStarterIntent } from "@ai4s/shared";
import type { ResearchCatalog, WorkflowDefinition } from "@ai4s/sdk";
import { thermalUI } from "./thermal-transport/Starters";
import { withStarterInputs } from "@/lib/starterInputs";

export interface PanelProps {
  workspace?: string;
  sessionId?: string;
  onPick: (prompt: string, example?: string, workflow?: WorkflowStarterIntent) => void | Promise<void>;
  showCards?: boolean;
  inConversation?: boolean;
  embedded?: boolean;
}

export interface PaletteStarter {
  id: string;
  titleKey: string;
  icon: ReactNode;
  workflow?(): WorkflowStarterIntent;
  prepare(): Promise<string | null>;
}

export interface FeaturedStarterItem {
  id: string;
  packageId?: string;
  packageTitle?: string;
  title?: string;
  description?: string;
  titleKey?: string;
  descriptionKey?: string;
  workflow?(): WorkflowStarterIntent;
  prompt(): string;
  example?: string;
}

/**
 * Optional rich UI override for a ResearchPackage.
 * Domain packs without an entry here automatically render via the base
 * declarative `DomainStarterPanel` using their `extension.json` manifest.
 */
export interface ExtensionUI {
  id: string;
  Panel: ComponentType<PanelProps>;
  exampleDefinition?(intent: WorkflowStarterIntent, base: WorkflowDefinition): Promise<WorkflowDefinition>;
  palette: PaletteStarter[];
  featuredStarters?: FeaturedStarterItem[];
  subheadingKey?: string;
}

const views: ExtensionUI[] = [thermalUI];

export async function starterDefinition(intent: WorkflowStarterIntent, base: WorkflowDefinition) {
  const view = views.find(entry => entry.id === intent.packageId);
  return intent.example && view?.exampleDefinition ? view.exampleDefinition(intent, base) : base;
}

export function registerExtensionUI(extension: ExtensionUI): void {
  const index = views.findIndex((entry) => entry.id === extension.id);
  if (index >= 0) views[index] = extension;
  else views.push(extension);
}

export function activeViews(catalog: ResearchCatalog | null): readonly ExtensionUI[] {
  return views.filter((view) => catalog?.packages.some((p) => p.id === view.id && p.enabled));
}

export function featuredForCatalog(catalog: ResearchCatalog | null): FeaturedStarterItem[] {
  if (!catalog) return [];
  const items: FeaturedStarterItem[] = [];
  for (const pkg of catalog.packages) {
    if (!pkg.enabled || pkg.tier === "core") continue;
    const view = views.find((v) => v.id === pkg.id);
    if (view?.featuredStarters?.length) {
      const allowed = pkg.featuredStarters?.length ? new Set(pkg.featuredStarters) : null;
      for (const starter of view.featuredStarters) {
        if (allowed && !allowed.has(starter.id)) continue;
        items.push({ ...starter, packageId: pkg.id, packageTitle: pkg.title });
      }
      continue;
    }
    const manifestStarters = pkg.starters ?? [];
    if (manifestStarters.length > 0) {
      const ids = pkg.featuredStarters?.length ? new Set(pkg.featuredStarters) : null;
      const selected = ids
        ? manifestStarters.filter((s) => ids.has(s.id))
        : pkg.tier === "domain"
          ? manifestStarters.slice(0, 2)
          : [];
      for (const starter of selected) {
        items.push({
          id: starter.id,
          packageId: pkg.id,
          packageTitle: pkg.title,
          title: starter.title,
          description: starter.description,
          ...(starter.template ? { workflow: () => withStarterInputs({ packageId: pkg.id, templateId: starter.template!, inputs: {} }) } : {}),
          prompt: () =>
            starter.prompt?.trim()
            || `Carry out "${starter.title}" from ${pkg.title}.${starter.template ? ` If a multi-step workflow applies, inspect "${starter.template}" via workflow_list_templates and prepare concrete parameters with workflow_prepare_template for review.` : ""}`,
        });
      }
    }
  }
  return items;
}
