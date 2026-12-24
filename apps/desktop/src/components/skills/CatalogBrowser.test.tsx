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
