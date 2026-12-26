import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CatalogOverrides, ResearchCatalog } from "@ai4s/sdk";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { emptyCatalogOverrides } from "@/lib/research";
import { CatalogMatrix, domainReferences } from "./CatalogMatrix";

const host = vi.hoisted(() => ({ researchCatalog: vi.fn(), setCatalogOverrides: vi.fn() }));
vi.mock("@/lib/workflow", () => ({ getWorkflowClient: () => host }));
const base: ResearchCatalog = { schemaVersion: 1, workflows: [], tools: [], runtimeTools: [
  { id: "shared-tool", title: "Shared measurement", sourceKind: "host-plugin", defaultTier: "capability", defaultPackage: "shared" },
], packages: [
  { id: "shared", title: "Shared instruments", tier: "capability", enabled: true, version: 1, templates: [] },
  ...["materials", "climate"].map((id) => ({ id, title: id, tier: "domain" as const, enabled: true, version: 1, templates: [], requires: ["shared"] })),
] };
beforeEach(async () => { vi.clearAllMocks(); await i18n.changeLanguage("en"); });
it("previews a shared entry in both domains and commits only its draft delta", async () => {
  let persisted: CatalogOverrides = { ...emptyCatalogOverrides(), skills: { private: { tier: "external", enabled: false } } };
  host.researchCatalog.mockImplementation(async () => ({ ...base, overrides: persisted }));
  host.setCatalogOverrides.mockImplementation(async (value) => { persisted = value; });
  const draw = (workspace: string) => <CatalogMatrix initialKind="tools" key={workspace} workspace={workspace} query="" editable skills={[]} catalog={{ ...base, overrides: persisted }} />;
  const view = render(draw("/workspace/a"));
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "JSON preview" }));
  expect(JSON.parse(screen.getByLabelText("JSON preview").textContent!)).toEqual({ tools: { "shared-tool": { title: "Shared measurement", tier: "capability", source: "host-plugin", domain: null, section: null, usedBy: ["materials", "climate"], enabled: true } } });
  await user.click(screen.getByRole("button", { name: "Matrix" }));
  const row = screen.getByRole("row", { name: /shared-tool/ });
  expect(row).toHaveTextContent("materials · climate");
  await user.click(within(row).getByRole("checkbox", { name: "Select shared-tool" }));
  await user.click(screen.getByRole("button", { name: "Disabled" }));
  await user.click(screen.getByRole("button", { name: "JSON preview" }));
  const json = () => JSON.parse(screen.getByLabelText("JSON preview").textContent!);
  expect(json().tools["shared-tool"]).toMatchObject({ enabled: false });
  await user.click(screen.getByRole("button", { name: "Skill classification" }));
  expect(json()).toEqual({ skills: {} });
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /Tool classification/ }));
  expect(json().tools["shared-tool"].enabled).toBe(false);
  await user.click(screen.getByRole("button", { name: "Domain preview" }));
  expect(screen.getAllByRole("article")).toHaveLength(2);
  expect(screen.queryByText("Shared measurement")).toBeNull();
  expect(host.setCatalogOverrides).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  await user.click(screen.getByRole("button", { name: "Matrix" }));
  expect(screen.getByRole("checkbox", { name: "shared-tool Enabled" })).toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "shared-tool Enabled" }));
  persisted = { ...persisted, skills: { ...persisted.skills, concurrent: { tier: "core" } } };
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(host.setCatalogOverrides).toHaveBeenCalledTimes(1));
  expect(persisted.skills).toHaveProperty("concurrent");
  view.rerender(draw("/workspace/a"));
  expect(screen.getByRole("checkbox", { name: "shared-tool Enabled" })).not.toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "shared-tool Enabled" }));
  view.rerender(draw("/workspace/b"));
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  expect(domainReferences(base).every((domain) => domain.dependencies.has("shared"))).toBe(true);
});
it("stores a section only within its chosen domain and preserves other catalog entries", async () => {
  const catalog = { ...base, packages: base.packages.map((pkg) => pkg.tier === "domain" ? { ...pkg, catalogSections: [{ id: "evaluation", title: pkg.id + " evaluation" }] } : pkg) };
  host.researchCatalog.mockResolvedValue(catalog);
  host.setCatalogOverrides.mockResolvedValue({});
  const user = userEvent.setup();
  render(<CatalogMatrix initialKind="tools" workspace="/a" catalog={catalog} skills={[]} query="shared-tool" editable />);
  await user.selectOptions(screen.getByLabelText("shared-tool Tier"), "domain");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("shared-tool Assigned domain"), "materials");
  await user.selectOptions(screen.getByLabelText("shared-tool Research area"), "evaluation");
  await user.selectOptions(screen.getByLabelText("shared-tool Assigned domain"), "climate");
  expect(screen.getByLabelText("shared-tool Research area")).toHaveValue("");
  await user.selectOptions(screen.getByLabelText("shared-tool Research area"), "evaluation");
  await user.click(screen.getByRole("button", { name: "JSON preview" }));
  expect(JSON.parse(screen.getByLabelText("JSON preview").textContent!).tools["shared-tool"]).toMatchObject({ domain: "climate", section: "evaluation" });
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(host.setCatalogOverrides).toHaveBeenCalledWith({ schemaVersion: 1, skills: {}, tools: { "shared-tool": { tier: "domain", package: "climate", section: "evaluation" } } });
});
it("keeps unsaved edits on a write failure", async () => {
  host.researchCatalog.mockResolvedValue(base);
  host.setCatalogOverrides.mockRejectedValue(new Error("Disk unavailable"));
  render(<CatalogMatrix initialKind="tools" workspace="/a" catalog={base} skills={[]} query="" editable />);
  await userEvent.click(screen.getByRole("checkbox", { name: "shared-tool Enabled" }));
  await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Disk unavailable");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
});

it("groups by vertical domain and supports batch assigning L2 tools into a domain", async () => {
  const catalog: ResearchCatalog = {
    ...base,
    packages: base.packages.map((pkg) =>
      pkg.id === "materials"
        ? {
            ...pkg,
            catalogSections: [{ id: "evaluation", title: "Evaluation", tools: [] }],
            modelAssets: [
              {
                id: "mattersim-1m",
                title: "MatterSim 1M",
                bundled: true,
                ready: true,
                totalBytes: 17_932_943,
                missingFiles: [],
                tools: ["shared-tool"],
                files: [{ path: "mattersim-v1.0.0-1M.pth", exists: true, size: 17_932_943 }],
              },
            ],
          }
        : pkg,
    ),
  };
  const user = userEvent.setup();
  render(<CatalogMatrix initialKind="tools" workspace="/a" catalog={catalog} skills={[]} query="" editable />);
  await user.click(screen.getByRole("button", { name: "Group by vertical domain" }));
  expect(screen.getByText(/Shared L1\/L2 dependencies/i)).toBeInTheDocument();

  await user.click(screen.getByRole("checkbox", { name: "Select shared-tool" }));
  await user.selectOptions(screen.getByLabelText("Assign to domain"), "materials");
  await user.selectOptions(screen.getByLabelText("Research area"), "evaluation");
  await user.click(screen.getByRole("button", { name: "Domain preview" }));
  expect(screen.getByText("MatterSim 1M")).toBeInTheDocument();
});

it("domain filter shows only entries owned by that domain in table view while keeping shared deps in Domain preview", async () => {
  const user = userEvent.setup();
  render(<CatalogMatrix initialKind="tools" workspace="/a" catalog={base} skills={[]} query="" editable />);
  await user.selectOptions(screen.getByLabelText("Filter by domain"), "materials");
  expect(screen.queryByRole("row", { name: /shared-tool/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Domain preview" }));
  expect(screen.getByText("Shared measurement")).toBeInTheDocument();
});
