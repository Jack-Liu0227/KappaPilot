import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import i18n from "@/i18n";
import type { CatalogTier, ResearchCatalog } from "@ai4s/sdk";
import { CatalogBrowser, type CatalogKind } from "./CatalogBrowser";
import { defaultSkillClassification } from "./skillCatalog";

it("keeps a domain-provided skill with its actual owner when a second domain references it", () => {
  const packages = ["crystals", "transport"].map((id) => ({ id, enabled: true, version: 1, title: id, tier: "domain" as const, templates: [], skills: ["crystal-review"], providedSkills: id === "crystals" ? ["crystal-review"] : [] }));
  expect(defaultSkillClassification("crystal-review", "builtin", { schemaVersion: 1, packages, tools: [], workflows: [] })).toEqual({ tier: "domain", packageId: "crystals" });
});

it.each(["skills", "tools"] as const)("browses %s by owner and domain-local research area without duplicating shared entries", async (kind: CatalogKind) => {
  await i18n.changeLanguage("en");
  const user = userEvent.setup();
  const domains = ["climate", "materials"].map((id) => ({ id, title: id, tier: "domain" as const, enabled: true, version: 1, templates: [], requires: ["shared"], catalogSections: [{ id: "evaluation", title: id + " validation", [kind]: [id + "-validator"] }] }));
  const catalog: ResearchCatalog = { schemaVersion: 1, packages: domains, tools: [], workflows: [] };
  const entries = [["shared", "capability", "shared"], ["climate-validator", "domain", "climate"], ["materials-validator", "domain", "materials"], ["unsorted", "domain", "materials"]].map(([id, tier, packageId]) => ({ id, tier: tier as CatalogTier, packageId }));
  render(<CatalogBrowser entries={entries} catalog={catalog} kind={kind} sourceOf={() => "test"} sourceLabel={(id) => id} renderEntry={(entry) => <article key={entry.id}>{entry.id}</article>} onClear={vi.fn()} />);
  expect(screen.getAllByRole("article")).toHaveLength(4);
  expect(screen.queryByLabelText("Assigned domain")).toBeNull();
  await user.click(screen.getByRole("button", { name: /L3 Domain/ }));
  expect(screen.queryByText("shared")).toBeNull();
  const domainsField = screen.getByLabelText("Assigned domain");
  await user.selectOptions(domainsField, "materials");
  const sections = screen.getByLabelText("Research area");
  expect(within(sections).queryByText("climate validation")).toBeNull();
  await user.selectOptions(sections, "evaluation");
  expect(screen.getAllByRole("article").map((el) => el.textContent)).toEqual(["materials-validator"]);
  await user.selectOptions(domainsField, "climate");
  expect(sections).toHaveValue("");
  expect(screen.getAllByRole("article").map((el) => el.textContent)).toEqual(["climate-validator"]);
  await user.click(screen.getByRole("button", { name: /L2 Capability/ }));
  expect(screen.getByRole("article")).toHaveTextContent("shared");
  expect(screen.queryByLabelText("Research area")).toBeNull();
});

it("filters and groups by vertical domain while surfacing domain model assets", async () => {
  await i18n.changeLanguage("en");
  const user = userEvent.setup();
  const catalog: ResearchCatalog = {
    schemaVersion: 1,
    tools: [],
    workflows: [],
    packages: [
      { id: "shared", title: "Shared L2", tier: "capability", enabled: true, version: 1, templates: [] },
      {
        id: "thermal-transport",
        title: "Thermal transport",
        tier: "domain",
        enabled: true,
        version: 1,
        requires: ["shared"],
        templates: [],
        catalogSections: [{ id: "screening", title: "Conductivity screening", tools: ["kappa-screen"] }],
        modelAssets: [
          {
            id: "ai4kappa-kappap",
            title: "AI4Kappa Kappa-P",
            bundled: true,
            ready: true,
            totalBytes: 1_377_524,
            missingFiles: [],
            tools: ["kappa-screen"],
            files: [{ path: "kappa/atom_init.json", exists: true, size: 28_392 }],
          },
        ],
      },
    ],
  };
  const entries = [
    { id: "shared", tier: "capability" as CatalogTier, packageId: "shared" },
    { id: "kappa-screen", tier: "domain" as CatalogTier, packageId: "thermal-transport" },
  ];
  render(
    <CatalogBrowser
      entries={entries}
      catalog={catalog}
      kind="tools"
      sourceOf={() => "research-cli"}
      sourceLabel={(id) => id}
      renderEntry={(entry) => <article key={entry.id}>{entry.id}</article>}
      onClear={vi.fn()}
    />,
  );
  await user.selectOptions(screen.getByLabelText("Vertical domain"), "thermal-transport");
  expect(screen.getByText("Bundled domain model weights")).toBeInTheDocument();
  expect(screen.getByText("AI4Kappa Kappa-P")).toBeInTheDocument();
  expect(screen.getAllByRole("article").map((el) => el.textContent)).toEqual(["kappa-screen", "shared"]);
});

it("classifies materials/synthesis vertical skills under thermal-transport while keeping literature/infra universal", () => {
  const catalog: ResearchCatalog = {
    schemaVersion: 1,
    tools: [],
    workflows: [],
    packages: [
      { id: "core", title: "Core", tier: "core", enabled: true, version: 1, templates: [] },
      { id: "literature-deep", title: "Literature", tier: "capability", enabled: true, version: 1, templates: [], providedSkills: ["literature-search", "paper-analysis"] },
      { id: "research-infra", title: "Infra", tier: "capability", enabled: true, version: 1, templates: [], providedSkills: ["workflow-composer", "remote-compute"] },
      { id: "materials-atomistic", title: "Materials", tier: "capability", enabled: true, version: 1, templates: [], providedSkills: ["structure-optimization", "crystal-generation"] },
      { id: "synthesis-core", title: "Synthesis", tier: "capability", enabled: true, version: 1, templates: [], providedSkills: ["synthesis-planning"] },
      { id: "thermal-transport", title: "Thermal", tier: "domain", enabled: true, version: 1, templates: [], requires: ["materials-atomistic", "synthesis-core"] },
    ],
  };
  expect(defaultSkillClassification("structure-optimization", "builtin", catalog)).toEqual({ tier: "domain", packageId: "thermal-transport" });
  expect(defaultSkillClassification("crystal-generation", "builtin", catalog)).toEqual({ tier: "domain", packageId: "thermal-transport" });
  expect(defaultSkillClassification("synthesis-planning", "builtin", catalog)).toEqual({ tier: "domain", packageId: "thermal-transport" });
  expect(defaultSkillClassification("literature-search", "builtin", catalog)).toEqual({ tier: "capability", packageId: "literature-deep" });
  expect(defaultSkillClassification("remote-compute", "builtin", catalog)).toEqual({ tier: "capability", packageId: "research-infra" });
});
