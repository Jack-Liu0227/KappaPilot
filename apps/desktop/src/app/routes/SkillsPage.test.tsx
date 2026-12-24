import { researchCatalogFixture } from "@/test/researchCatalogFixture";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CatalogOverrides, ResearchOperation } from "@ai4s/sdk";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRuntimeStore } from "@/lib/runtime";
import i18n from "@/i18n";
import { SkillsPage } from "./SkillsPage";

const mode = vi.hoisted(() => ({ desktop: true, gateway: false, account: null as string | null }));
const setCatalogOverrides = vi.hoisted(() => vi.fn<(overrides: CatalogOverrides) => Promise<unknown>>(async (overrides) => ({
  ...researchCatalogFixture(true),
  overrides,
})));
vi.mock("@/lib/workflow", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/workflow")>(),
  getWorkflowClient: () => ({
    researchCatalog: async () => researchCatalogFixture(true),
    setCatalogOverrides: (overrides: CatalogOverrides) => setCatalogOverrides(overrides),
  }),
}));
vi.mock("@/lib/tauri", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/tauri")>(),
  get isTauri() { return mode.desktop; },
}));
vi.mock("@/lib/webMode", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/webMode")>(),
  get isGatewayWeb() { return mode.gateway; },
  signedInAccount: () => mode.account,
}));

const defaults = useRuntimeStore.getState();
beforeEach(async () => {
  mode.desktop = true;
  mode.gateway = false;
  mode.account = null;
  research.enabled = true;
  await i18n.changeLanguage("en");
  useRuntimeStore.setState({
    status: "ready", switching: false, skills: [], tools: [], workspace: "C:\\work\\project",
    loadCatalog: async () => {},
  });
});
afterEach(async () => {
  useRuntimeStore.setState(defaults, true);
  await i18n.changeLanguage("en");
});

function open() {
  return render(
    <MemoryRouter>
      <SkillsPage />
    </MemoryRouter>,
  );
}

describe("skill source filters", () => {
  beforeEach(() => {
    useRuntimeStore.setState({
      skills: [
        { name: "bundled", description: "Research evidence", location: "/app/runtime/agent/skills/bundled/SKILL.md" },
        { name: "project-root", description: "Project notes", location: "C:\\work\\project\\skills\\project-root\\SKILL.md" },
        { name: "project-profile", description: "Project analysis", location: "C:\\work\\project\\.agents\\skills\\project-profile\\SKILL.md" },
        { name: "global", description: "Research citations", location: "C:\\Users\\user\\.agents\\skills\\global\\SKILL.md" },
        { name: "installed", description: "Custom tools", location: "/app/runtime/agent/skills/user/installed/SKILL.md" },
      ],
    });
  });

  it("filters skills by source and counts both project roots", async () => {
    const user = userEvent.setup();
    open();
    const filters = within(screen.getByRole("group", { name: "Filter skills by source" }));
    expect(filters.getByRole("button", { name: "All 5", pressed: true })).toBeInTheDocument();
    await user.click(filters.getByRole("button", { name: "built-in 1" }));
    expect(screen.getByText("Research evidence")).toBeInTheDocument();
    expect(screen.queryByText("Research citations")).not.toBeInTheDocument();
    await user.click(filters.getByRole("button", { name: "project 2" }));
    expect(screen.getByText("Project notes")).toBeInTheDocument();
    expect(screen.getByText("Project analysis")).toBeInTheDocument();
    expect(screen.queryByText("Research evidence")).not.toBeInTheDocument();
    await user.click(filters.getByRole("button", { name: "user 2" }));
    expect(screen.getByText("Research citations")).toBeInTheDocument();
    expect(screen.getByText("Custom tools")).toBeInTheDocument();
    expect(screen.queryByText("Project notes")).not.toBeInTheDocument();
  });

  it("combines search with source filters and lets empty results be cleared", async () => {
    const user = userEvent.setup();
    open();
    const search = screen.getByRole("textbox", { name: "Search tools and skills" });
    await user.type(search, "research");
    const filters = within(screen.getByRole("group", { name: "Filter skills by source" }));
    expect(filters.getByRole("button", { name: "All 2" })).toBeInTheDocument();
    await user.click(filters.getByRole("button", { name: "user 1" }));
    expect(screen.getByText("Research citations")).toBeInTheDocument();
    expect(screen.queryByText("Research evidence")).not.toBeInTheDocument();
    await user.click(filters.getByRole("button", { name: "project 0" }));
    expect(screen.getByRole("status")).toHaveTextContent("No skills match these filters.");
    await user.clear(search);
    await user.type(search, "unmatched-query");
    expect(filters.getByRole("button", { name: "All 0" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(search).toHaveValue("");
    expect(filters.getByRole("button", { name: "All 5", pressed: true })).toBeInTheDocument();
    expect(screen.getByText("Research evidence")).toBeInTheDocument();
    expect(screen.getByText("Research citations")).toBeInTheDocument();
  });

  it("expands only the selected source and folds again when changing source", async () => {
    const user = userEvent.setup();
    useRuntimeStore.setState({
      skills: ["builtin", "user"].flatMap((source) => Array.from({ length: 10 }, (_, index) => ({
        name: `${source}-${index}`, description: `${source} guide ${index}`,
        location: `/app/runtime/agent/skills/${source === "user" ? "user/" : ""}${source}-${index}/SKILL.md`,
      }))),
    });
    open();
    const filters = within(screen.getByRole("group", { name: "Filter skills by source" }));
    await user.click(filters.getByRole("button", { name: "built-in 10" }));
    expect(screen.queryByText("builtin guide 9")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all 10" }));
    expect(screen.getByText("builtin guide 9")).toBeInTheDocument();
    expect(screen.queryByText("user guide 0")).not.toBeInTheDocument();
    await user.click(filters.getByRole("button", { name: "user 10" }));
    expect(screen.queryByText("builtin guide 9")).not.toBeInTheDocument();
    expect(screen.getByText("user guide 0")).toBeInTheDocument();
    expect(screen.queryByText("user guide 9")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all 10" }));
    expect(screen.getByText("user guide 9")).toBeInTheDocument();
  });

  it("supports the same source filters in the Chinese gateway client", async () => {
    const user = userEvent.setup();
    mode.desktop = false;
    mode.gateway = true;
    await i18n.changeLanguage("zh-Hans");
    open();
    const filters = within(screen.getByRole("group", { name: "按来源筛选技能" }));
    expect(filters.getByRole("button", { name: "全部 5", pressed: true })).toBeInTheDocument();
    await user.click(filters.getByRole("button", { name: "内置 1" }));
    expect(screen.getByText("Research evidence")).toBeInTheDocument();
    expect(screen.queryByText("Research citations")).not.toBeInTheDocument();
  });
});

describe("skills page scope", () => {
  it("exposes specialists and classification without unrelated controls", () => {
    open();
    const tabs = within(screen.getByRole("tablist", { name: "Workspace capabilities view" }));
    expect(tabs.getAllByRole("tab")).toHaveLength(5);
    expect(tabs.getByRole("tab", { name: "Specialists" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "My workflows" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "MCP Connectors" })).not.toBeInTheDocument();
  });
});
describe("research skills and tools", () => {
  it.each(["en", "zh-Hans"])("keeps workflow templates and MCP controls out of skills management in %s", async (language) => {
    await i18n.changeLanguage(language);
    useRuntimeStore.setState({ skills: [{ name: "data-modeling", description: "Fits tabular models", location: "<built-in>" }] });
    open();
    expect(screen.getByRole("heading", { name: i18n.t("skills.research.tools", { ns: "pages" }) })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: new RegExp(i18n.t("skills.skillsListSection.heading", { ns: "pages" })) }).length).toBeGreaterThan(0);
    const tabs = within(screen.getByRole("tablist", { name: i18n.t("skills.views.label", { ns: "pages" }) }));
    expect(tabs.getAllByRole("tab")).toHaveLength(5);
    expect(screen.queryByRole("heading", { name: /My workflows|我的工作流/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /MCP Connectors|MCP 连接器/ })).not.toBeInTheDocument();
    expect(screen.queryByText("literature-researcher")).not.toBeInTheDocument();
  });

  it("searches standalone tools without loaded runtime skills", async () => {
    const user = userEvent.setup();
    useRuntimeStore.setState({ status: "offline" });
    open();
    const search = screen.getByRole("textbox", { name: "Search tools and skills" });
    await user.type(search, "sample.measure");
    expect(screen.getByRole("combobox", { name: "Choose a tool" })).toHaveValue("sample.measure");
  });

  it("hides project tool management for signed-in gateway accounts", () => {
    mode.gateway = true;
    mode.desktop = false;
    mode.account = "guest";
    open();
    expect(screen.queryByRole("heading", { name: "Standalone tools" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Classification" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Specialists" })).toBeInTheDocument();
  });
  it("keeps a shared skill visible when one of its domains is disabled", () => {
    research.enabled = false;
    useRuntimeStore.setState({ skills: [
      { name: "shared-check", description: "Shared verification", location: "<built-in>" },
      { name: "thermal-only", description: "Exclusive verification", location: "<built-in>" },
    ] });
    open();
    expect(screen.getByText("Shared verification")).toBeVisible();
    expect(screen.queryByText("Exclusive verification")).toBeNull();
  });

  it("keeps unavailable tasks visible without enabling a dead launch action", () => {
    useRuntimeStore.setState({ skills: [{ name: "literature-research", description: "Catalog", location: "<built-in>" }] });
    open();
    const actions = screen.getAllByRole("button", { name: "Prepare request" });
    expect(actions).toHaveLength(6);
    expect(actions[0]).toBeDisabled();
    expect(actions[1]).toBeEnabled();
  });

  it("shows linked standalone tools in a skill detail dialog and opens the selected tool form", async () => {
    const user = userEvent.setup();
    useRuntimeStore.setState({ skills: [{ name: "data-modeling", description: "Fits tabular models", location: "<built-in>" }] });
    open();
    const card = screen.getByText("Data and modeling").closest("article")!;
    await user.click(within(card).getByRole("button", { name: "Data and modeling" }));
    const dialog = screen.getByRole("dialog", { name: "Data and modeling" });
    expect(within(dialog).getByText(/Registered tools \(\d+\)/)).toBeInTheDocument();
    expect(within(dialog).getByText("sample.measure")).toBeInTheDocument();
    const openTools = within(dialog).getAllByRole("button", { name: "Open tool form" });
    await user.click(openTools[openTools.length - 1]!);
    expect(screen.queryByRole("dialog", { name: "Data and modeling" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Evaluate measurements/, pressed: true })).toBeVisible();
  });

  it("groups multi-tier skills cleanly and saves config-override reclassifications", async () => {
    const user = userEvent.setup();
    setCatalogOverrides.mockClear();
    useRuntimeStore.setState({
      skills: [
        { name: "research-planning", description: "Plan projects", location: "<built-in>" },
        { name: "thermal-conductivity", description: "Thermal BTE", location: "<built-in>" },
        { name: "docx", description: "Word files", location: "<built-in>" },
      ],
    });
    open();
    expect(screen.getByRole("heading", { name: /L1 Core workbench/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /L3 Domain extensions/ })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Skills" }));
    const docxCard = screen.getByText("Word documents").closest("article")!;
    await user.click(within(docxCard).getByRole("button", { name: "Word documents" }));
    const dialog = screen.getByRole("dialog", { name: "Word documents" });
    await user.click(within(dialog).getByRole("button", { name: "Skill classification" }));
    await user.selectOptions(screen.getByLabelText("docx Tier"), "capability");
    expect(screen.queryByLabelText("docx Assigned domain")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(setCatalogOverrides).toHaveBeenCalledWith({
      schemaVersion: 1,
      skills: { docx: { tier: "capability" } },
      tools: {},
    }));
  });

  it("displays the three-tier architecture overview, skill enable toggle, and auto-classify action", async () => {
    const user = userEvent.setup();
    setCatalogOverrides.mockClear();
    useRuntimeStore.setState({
      skills: [
        { name: "research-planning", description: "Plan projects", location: "<built-in>" },
        { name: "thermal-conductivity", description: "Thermal BTE", location: "<built-in>" },
        { name: "docx", description: "Word files", location: "<built-in>" },
      ],
    });
    open();
    expect(screen.getByRole("region", { name: "Three-tier research agent foundation" })).toBeInTheDocument();
    expect(screen.getByText("L1 Core Layer (1)")).toBeInTheDocument();
    expect(screen.getByText("L2 Capability Layer (1)")).toBeInTheDocument();
    expect(screen.getByText("L3 Domain Layer (1)")).toBeInTheDocument();

    // Toggling off Research planning records enabled: false in overrides.
    await user.click(screen.getByRole("switch", { name: "Toggle skill Research planning" }));
    await waitFor(() => expect(setCatalogOverrides).toHaveBeenCalledWith({
      schemaVersion: 1,
      skills: { "research-planning": { tier: "core", package: "core", enabled: false } },
      tools: {},
    }));

    // Switching to Tools view hides Skills section cleanly while keeping governance visible.
    await user.click(screen.getByRole("tab", { name: "Tools" }));
    expect(screen.queryByRole("heading", { name: /^Skills \d/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Tool classification" }));
    expect(screen.getByRole("button", { name: "Auto-classify" })).toBeInTheDocument();
  });
});

const research = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/useResearchCatalog", () => ({
  useResearchCatalog: () => {
    const catalog = researchCatalogFixture(research.enabled);
    const tool: ResearchOperation = { id: "sample.measure", title: "Evaluate measurements", package: "sample", skill: "data-modeling",
      version: 1, environment: "python", permission: "approval", fields: [], outputs: [] };
    catalog.packages.push({
      id: "sample", title: "Fixture extension", enabled: true, version: 1, tier: "capability", templates: [], skills: ["shared-check"],
    });
    const thermalPkg = catalog.packages.find((pkg) => pkg.id === "thermal-transport");
    if (thermalPkg) {
      thermalPkg.tier = "domain";
      thermalPkg.skills = ["thermal-conductivity", "thermal-screening", "research-report", "shared-check", "thermal-only"];
    }
    catalog.tools.push(tool);
    return { catalog, error: "" };
  },
}));
