import type { ComponentType, ReactNode } from "react";
import type { ResearchCatalog } from "@ai4s/sdk";
import { thermalUI } from "./thermal-transport/Starters";

export interface PanelProps {
  workspace?: string;
  onPick: (prompt: string, example?: string) => void | Promise<void>;
  showCards?: boolean;
  inConversation?: boolean;
}

export interface PaletteStarter {
  id: string;
  titleKey: string;
  icon: ReactNode;
  prepare(): Promise<string | null>;
}

interface ExtensionUI {
  id: string;
  Panel: ComponentType<PanelProps>;
  quickLinks: Array<{ id: string; label: string }>;
  palette: PaletteStarter[];
}

const views: readonly ExtensionUI[] = [thermalUI];

export function activeViews(catalog: ResearchCatalog | null) {
  return views.filter((view) => catalog?.packages.some((p) => p.id === view.id && p.enabled));
}
