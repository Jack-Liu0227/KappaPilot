import { MemoryRouter } from "react-router-dom";
import { researchCatalogFixture } from "@/test/researchCatalogFixture";
import { CORE_RESEARCH_CATALOG } from "@/lib/research";
import type { WorkflowDefinition } from "@ai4s/sdk";
import { prepareStarter } from "@/lib/prepareStarter";
import { withStarterInputs } from "@/lib/starterInputs";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { thermalStarterIntent, buildStarterPrompt, thermalDesignIntent, DEFAULT_THERMAL_SCOPE, WORKFLOW_STARTERS } from "@/extensions/thermal-transport/Starters";
import { WorkflowStarters } from "./WorkflowStarters";

const native = vi.hoisted(() => ({
  prepareRun: vi.fn(async (definition: WorkflowDefinition) => definition),
  installExample: vi.fn(async () => "ag-chalcogenide-thermal"),
  thermalEnvStatus: vi.fn(async () => ({ installed: true, python: "/env/bin/python", env_dir: "/env" })),
  mcpServers: vi.fn(async () => [{ name: "materials-project", status: "connected" }]),
}));
vi.mock("@/lib/workflow", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/workflow")>(),
  getWorkflowClient: () => ({
    researchCatalog: async () => researchCatalogFixture(),
    engineStatus: async () => ({ ready: true }),
    prepareRun: native.prepareRun,
  }),
}));
vi.mock("@/lib/tauri", () => ({
  isTauri: true,
  installExample: native.installExample,
  thermalEnvStatus: native.thermalEnvStatus,
}));
vi.mock("@/lib/runtime", () => ({
  getClient: () => ({ listMcpServers: native.mcpServers }),
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const titles = [
  "Run inverse design & experiments (300 K)",
  "Literature survey & conductivity analysis",
  "Generate crystals & stability hull (Ehull)",
  "AI4Kappa 300 K lattice conductivity screening",
  "Phonon spectrum & dynamical stability",
  "BTE lattice thermal conductivity",
  "Recommend experiments & check evidence",
  "Experimental feedback & active learning",
];

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  native.mcpServers.mockResolvedValue([{ name: "materials-project", status: "connected" }]);
});
afterEach(async () => { await i18n.changeLanguage("en"); });

async function openThermalTab() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("tab", { name: /Thermal transport|热输运/ }));
  const analyses = screen.getByRole("button", { name: /Individual analyses|单项分析/ });
  expect(analyses).toHaveAttribute("aria-expanded", "false");
  await user.click(analyses);
}

describe("WorkflowStarters", () => {
  it("launches the featured inverse-design and literature-review starters directly into conversation from the default welcome", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<MemoryRouter><WorkflowStarters workspace="/project with spaces" onPick={onPick} /></MemoryRouter>);
    expect(screen.queryByRole("link", { name: "My workflows" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: (name) => name.includes("Run inverse design & experiments (300 K)") }));
    expect(onPick).toHaveBeenCalledWith(expect.stringContaining("Run inverse design"), undefined, thermalDesignIntent());

    await user.click(screen.getByRole("button", { name: (name) => name.includes("Batch literature review") }));
    expect(onPick).toHaveBeenCalledWith(expect.stringContaining("literature review"), undefined, thermalStarterIntent("literature-review"));
    await prepareStarter("/project with spaces", "ses_review", onPick.mock.lastCall![2], "e".repeat(32));
    const definition = native.prepareRun.mock.lastCall![0];
    const output = "results/literature-review/run-" + "e".repeat(32);
    expect(definition.nodes.find((node) => node.id === "revise_manuscript")).toMatchObject({
      goal: expect.stringContaining(output + "/assessment/depth_report.json"),
    });
    expect(definition.nodes[definition.nodes.length - 1]).toMatchObject({
      script: expect.stringContaining("--publication-review"),
      outputContract: { artifacts: expect.arrayContaining([output + "/depth_report.json", output + "/Literature_Review.pdf"]) },
    });
    expect(native.mcpServers).not.toHaveBeenCalled();
  });

  it.each(["en", "zh-Hans"])("requests only approved literature retrieval and a cited review in %s", async (language) => {
    await i18n.changeLanguage(language);
    const scope = { ...DEFAULT_THERMAL_SCOPE, useDemoData: true, materialSystem: "Ag8GeTe6" };
    const prompt = buildStarterPrompt("literature-review", scope);
    expect(prompt).toContain("Ag8GeTe6");
    expect(prompt).toMatch(/full text|全文/);
    expect(prompt).toMatch(/Confirm|确认/);
    expect(prompt).toMatch(/eight pages|8 页/);
    expect(prompt).not.toMatch(/candidate|候选|CIF|声子|phonon|experimental plan|实验方案|synthetic_demo|inputs\/papers|present_artifact/i);
    expect(thermalStarterIntent("literature-review", scope).inputs).toEqual({
      materialSystem: "Ag8GeTe6 lattice thermal conductivity", language: language === "en" ? "en" : "zh", searchPublic: true, searchLimit: 20, literatureInput: "",
    });
  });

  it("launches general workflows directly in the current conversation", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<MemoryRouter><WorkflowStarters workspace="/project" sessionId="ses_research" onPick={onPick} inConversation /></MemoryRouter>);
    for (const flow of CORE_RESEARCH_CATALOG.workflows) {
      await user.click(screen.getByRole("button", { name: flow.title }));
      expect(onPick).toHaveBeenLastCalledWith(expect.stringContaining(`flow-${flow.id}`), undefined, withStarterInputs({ packageId: "core", templateId: "flow-" + flow.id, inputs: {} }));
    }
  });

  it("carries the selected thermal scope into a direct conversation prompt without redirecting", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<MemoryRouter><WorkflowStarters workspace="/project" sessionId="ses_research" onPick={onPick} /></MemoryRouter>);
    await openThermalTab();
    await user.click(screen.getByRole("button", { name: /Parameters/i }));
    fireEvent.change(screen.getByLabelText("Material scope"), { target: { value: "Si" } });
    await user.click(screen.getByRole("button", { name: (name) => name.includes("Run inverse design & experiments (300 K)") }));
    expect(onPick).toHaveBeenCalledWith(expect.stringContaining("Si"), undefined, expect.objectContaining({ inputs: expect.objectContaining({ materialSystem: "Si" }) }));
  });

  it("uses the thermal subheading and a readable objective label on the thermal tab", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><WorkflowStarters onPick={() => {}} /></MemoryRouter>);
    await openThermalTab();
    expect(screen.getByRole("heading", { name: "Thermal transport" })).toBeInTheDocument();
    expect(screen.getByText(i18n.t("session:starters.subheading"))).toBeInTheDocument();
    expect(screen.queryByText("minimize", { exact: true })).not.toBeInTheDocument();
    expect(screen.getByText("Low conductivity", { exact: true })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Parameters/i }));
    fireEvent.change(screen.getByLabelText("Lattice conductivity objective"), { target: { value: "maximize" } });
    expect(screen.getByText("High conductivity", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("maximize", { exact: true })).not.toBeInTheDocument();
  });

  it("keeps the two featured direct-launch buttons available in compact welcome layouts", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<MemoryRouter><WorkflowStarters workspace="/project" onPick={onPick} showCards={false} /></MemoryRouter>);
    await user.click(screen.getByRole("button", { name: "Run inverse design & experiments (300 K)" }));
    expect(onPick).toHaveBeenLastCalledWith(expect.stringContaining("Run inverse design"), undefined, thermalDesignIntent());
    await user.click(screen.getByRole("button", { name: "Batch literature review" }));
    expect(onPick).toHaveBeenLastCalledWith(expect.stringContaining("literature review"), undefined, thermalStarterIntent("literature-review"));
  });

  it("renders the domain-neutral research workbench and core stage starters by default", async () => {
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    expect(screen.getByRole("heading", { name: "What scientific problem are you investigating?" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "General Research & Capabilities", selected: true })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Thermal transport", selected: false })).toBeInTheDocument();
    expect(native.mcpServers).not.toHaveBeenCalled();
    const user = userEvent.setup();
    const flowMap = {
      "research-planning": "flow-research-planning",
      "literature-research": "flow-review-report",
      "data-modeling": "flow-model-predict",
      "experiment-design": "flow-select-experiment",
    } as const;
    for (const id of ["research-planning", "literature-research", "data-modeling", "experiment-design"] as const) {
      const title = i18n.t(`pages:skills.research.${id}.title`);
      await user.click(screen.getByRole("button", { name: (name) => name.startsWith(title) }));
      expect(onPick).toHaveBeenLastCalledWith(
        expect.stringContaining(flowMap[id]),
        undefined,
        expect.objectContaining({
          packageId: "core",
          templateId: flowMap[id],
          ...(id === "literature-research" || id === "research-planning"
            ? { inputs: expect.objectContaining({ s0_papers: "", s0_searchPublic: "true" }) }
            : {}),
        }),
      );
    }
  });

  it.each(WORKFLOW_STARTERS.filter(({ id }) => id !== "literature-review"))("preserves custom material, temperature and budget in $id", ({ id }) => {
    const prompt = buildStarterPrompt(id, { ...DEFAULT_THERMAL_SCOPE, useDemoData: true, materialSystem: "Ag8GeTe6", temperatureK: 500, candidateBudget: 7 });
    expect(prompt).toContain("Ag8GeTe6");
    expect(prompt).not.toContain("Scope: Ag + S/Se/Te");
    expect(prompt).toContain("500 K");
    expect(prompt).toMatch(/(?:budget <= 7|up to 7|--num-samples 7)/);
    expect(prompt).toContain("present_artifact");
    expect(prompt).toContain("synthetic_demo");
  });
  it("offers separate phonon and BTE tasks with Ag-chalcogenide scope defaults", async () => {
    render(<WorkflowStarters onPick={() => {}} />);
    await openThermalTab();
    for (const title of titles) expect(screen.getByText(title)).toBeInTheDocument();
    expect(await screen.findByText("Thermal env ready")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Parameters/i }));
    expect(screen.getByDisplayValue("Ag-based chalcogenides (<= 4 elements: Ag + S/Se/Te)")).toBeInTheDocument();
  });

  it.each(WORKFLOW_STARTERS)("applies demo eligibility and sends the $id request", async (starter) => {
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    await openThermalTab();
    await screen.findByText("Thermal env ready");
    await userEvent.click(screen.getByRole("button", { name: /Parameters/i }));
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByText(i18n.t(starter.titleKey, { ns: "session" })));
    await waitFor(() => expect(onPick).toHaveBeenCalledExactlyOnceWith(buildStarterPrompt(starter.id, { ...DEFAULT_THERMAL_SCOPE, useDemoData: true }), ["experimental-feedback", "literature-review"].includes(starter.id) ? undefined : "ag-chalcogenide-thermal", thermalStarterIntent(starter.id, { ...DEFAULT_THERMAL_SCOPE, useDemoData: true })));
    expect(native.installExample).not.toHaveBeenCalled();
  });

  it.each(WORKFLOW_STARTERS)("sends the complete $id request in Chinese when the interface is Chinese", async (starter) => {
    await i18n.changeLanguage("zh-Hans");
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    await openThermalTab();
    await screen.findByText(i18n.t("starters.scope.envReady", { ns: "session" }));
    await userEvent.click(screen.getByRole("button", { name: i18n.t("starters.scope.configure", { ns: "session" }) }));
    expect(screen.getByLabelText("材料体系")).toHaveValue("Ag基硫族化物（最多四元：Ag + S/Se/Te）");
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByText(i18n.t(starter.titleKey, { ns: "session" })));
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    const [prompt, example] = onPick.mock.calls[0];
    if (starter.id === "inverse-design") expect(prompt).toMatch(/^逆向设计：.*Ag基硫族化物/);
    else if (starter.id === "literature-review") expect(prompt).toMatch(/^文献综述：.*Ag基硫族化物/);
    else if (starter.id === "experimental-feedback") expect(prompt).toContain("教学测量");
    else expect(prompt).toMatch(/^针对 Ag基硫族化物/);
    if (!["literature-review", "experimental-feedback"].includes(starter.id)) expect(prompt).toContain("候选数不超过 2");
    expect(prompt).toContain("请使用简体中文回复、汇报进度和解释结果");
    if (!["literature-review", "experimental-feedback"].includes(starter.id)) expect(prompt).toContain('present_artifact(display="panel", placement="right")');
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain("Ag-based chalcogenides");
    expect(example).toBe(["experimental-feedback", "literature-review"].includes(starter.id) ? undefined : "ag-chalcogenide-thermal");
  });

  it("updates the default example and request language immediately after switching languages", async () => {
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    await openThermalTab();
    await screen.findByText("Thermal env ready");
    await userEvent.click(screen.getByRole("button", { name: /Parameters/i }));
    await act(async () => { await i18n.changeLanguage("zh-Hans"); });
    await userEvent.click(screen.getByText(i18n.t("starters.ai4kappa-screen.title", { ns: "session" })));
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(onPick.mock.calls[0][0]).toContain("运行 300 K AI4Kappa 晶格热导率快筛");

    const user = userEvent.setup();
    await user.clear(screen.getByLabelText("材料体系"));
    await user.type(screen.getByLabelText("材料体系"), "Ag8GeTe6");
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(screen.getByLabelText("Material scope")).toHaveValue("Ag8GeTe6");
    await user.click(screen.getByText("AI4Kappa 300 K lattice conductivity screening"));
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(2));
    expect(onPick.mock.calls[1][0]).toMatch(/^Run fast 300 K AI4Kappa lattice thermal conductivity screening for Ag8GeTe6/);
    expect(onPick.mock.calls[1][0]).toContain("Use English for replies");
    expect(onPick.mock.calls[1][0]).not.toContain("请使用简体中文");
  });

  it.each(WORKFLOW_STARTERS.filter(({ id }) => id !== "literature-review"))("preserves custom Chinese $id scope and does not substitute demo inputs", async ({ id }) => {
    await i18n.changeLanguage("zh-Hans");
    const prompt = buildStarterPrompt(id, { materialSystem: "Ag8GeTe6", temperatureK: 500, candidateBudget: 7, useDemoData: false });
    expect(prompt).toContain("Ag8GeTe6");
    expect(prompt).toContain("500 K");
    expect(prompt).toContain("候选数不超过 7");
    expect(prompt).toContain("仅使用工作区输入");
    expect(prompt).not.toContain("ag-chalcogenide-thermal/");
    expect(prompt).not.toContain("Ag基硫族化物");
  });

  it("defaults to workspace data and passes a high conductivity constraint", async () => {
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    await openThermalTab();
    await screen.findByText("Thermal env ready");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Parameters/i }));
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    await user.selectOptions(screen.getByRole("combobox"), "maximize");
    await user.type(screen.getByLabelText(/Minimum ≥/), "100");
    const materialInput = screen.getByLabelText("Material scope");
    await user.clear(materialInput);
    await user.type(materialInput, "Ag8GeTe6");
    await user.click(screen.getByText("AI4Kappa 300 K lattice conductivity screening"));
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(native.installExample).not.toHaveBeenCalled();
    expect(onPick.mock.calls[0][0]).toContain("workspace inputs only");
    expect(onPick.mock.calls[0][0]).toContain("maximize >= 100");
    expect(onPick.mock.calls[0][1]).toBeUndefined();
    expect(onPick.mock.calls[0][0]).not.toContain("Ag + S/Se/Te");
  });

  it("supports keyboard selection and does not submit a surrounding form", async () => {
    const onPick = vi.fn();
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(<form onSubmit={onSubmit}><WorkflowStarters onPick={onPick} /></form>);
    await openThermalTab();
    await screen.findByText("Thermal env ready");
    const user = userEvent.setup();
    const firstCard = screen.getByRole("button", { name: /Run inverse design & experiments/ });
    firstCard.focus();
    expect(firstCard).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onPick).toHaveBeenCalledExactlyOnceWith(buildStarterPrompt("inverse-design"), undefined, thermalDesignIntent()));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps a compact invitation with featured quick-launch buttons when a split pane has no room for cards", () => {
    render(<WorkflowStarters onPick={() => {}} showCards={false} />);
    expect(screen.getByRole("heading", { name: "What scientific problem are you investigating?" })).toBeInTheDocument();
    expect(screen.getByText("Describe your research question, material system, or target properties, or add existing data and structures.")).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Run inverse design & experiments (300 K)",
      "Batch literature review",
    ]);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  it.each(["en", "zh-Hans"])("renders all tasks from the %s catalog without fallback keys", async (language) => {
    await i18n.changeLanguage(language);
    render(<WorkflowStarters onPick={() => {}} />);
    await openThermalTab();
    await screen.findByText(i18n.t("starters.scope.envReady", { ns: "session" }));
    for (const starter of WORKFLOW_STARTERS) {
      const title: unknown = i18n.getResource(language, "session", starter.titleKey);
      const description: unknown = i18n.getResource(language, "session", starter.descriptionKey);
      expect(typeof title).toBe("string");
      expect(typeof description).toBe("string");
      if (typeof title !== "string" || typeof description !== "string") throw new Error("Missing localized starter");
      expect(screen.getByText(title)).toBeInTheDocument();
      expect(screen.getByText(description)).toBeInTheDocument();
      if (language !== "en") expect(title).not.toBe(i18n.getResource("en", "session", starter.titleKey));
    }
    expect(screen.queryByText(/starters\./)).not.toBeInTheDocument();
  });

  it("opens bundled offline examples but keeps the connector prerequisite for custom inputs", async () => {
    native.mcpServers.mockResolvedValue([]);
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    await openThermalTab();
    await screen.findByText("MP offline · examples use local references");

    await userEvent.click(screen.getByText("Generate crystals & stability hull (Ehull)"));
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(onPick.mock.calls[0][2].example).toBe("ag-chalcogenide-thermal");
    await userEvent.click(screen.getByRole("button", { name: /Parameters/i }));
    await userEvent.click(screen.getByRole("button", { name: /Use example inputs/i }));
    await userEvent.click(screen.getByText("Generate crystals & stability hull (Ehull)"));
    expect(await screen.findByRole("alert")).toHaveTextContent("materials-project");

    await userEvent.click(screen.getByText("AI4Kappa 300 K lattice conductivity screening"));
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(2));

    const crystalPrompt = buildStarterPrompt("crystal-design", { ...DEFAULT_THERMAL_SCOPE, useExampleInputs: false });
    expect(crystalPrompt).toContain("materials-project MCP server");
    expect(crystalPrompt).toContain("--mp-phases");
    expect(crystalPrompt).not.toContain("requiring MP_API_KEY in .env");
  });
});


const research = vi.hoisted(() => ({ enabled: true, withDeclarativeStarter: false, withPublication: false }));
vi.mock("@/lib/useResearchCatalog", () => ({
  useResearchCatalog: () => {
    const catalog = researchCatalogFixture(research.enabled);
    catalog.workflows = CORE_RESEARCH_CATALOG.workflows;
    if (research.withPublication) {
      catalog.packages.push({ id: "literature-deep", title: "Literature", enabled: true, version: 1,
        templates: ["publication-literature-review"] });
    }
    if (research.withDeclarativeStarter) {
      catalog.packages.push({
        id: "materials-atomistic",
        title: "Materials atomistic toolkit",
        enabled: true,
        version: 1,
        tier: "capability",
        templates: ["structure-relax-phonon"],
        starters: [{
          id: "structure-relax-phonon",
          title: "Relax crystal & check phonon stability",
          description: "Validate and relax CIF then check phonon dispersion.",
          template: "structure-relax-phonon",
          prompt: "Relax crystal structure at input.cif",
        }],
      });
    }
    return { catalog, error: "" };
  },
}));

it("does not probe a disabled extension or display its welcome cards", () => {
  research.enabled = false;
  try {
    render(<WorkflowStarters workspace="/general" onPick={vi.fn()} />);
    expect(screen.queryByText(titles[0])).not.toBeInTheDocument();
    expect(native.mcpServers).not.toHaveBeenCalled();
    expect(native.thermalEnvStatus).not.toHaveBeenCalled();
  } finally { research.enabled = true; }
});

it.each(["en", "zh-Hans"])("launches the publication template from the general literature card in %s", async (lang) => {
  research.withPublication = true;
  const onPick = vi.fn();
  try {
    await i18n.changeLanguage(lang);
    render(<WorkflowStarters workspace="/project" onPick={onPick} />);
    const title = i18n.t("pages:skills.research.literature-research.title");
    await userEvent.click(screen.getByRole("button", { name: (name) => name.startsWith(title) }));
    expect(onPick).toHaveBeenCalledWith(expect.stringMatching(/eight pages|8 页/), undefined, {
      packageId: "literature-deep", templateId: "publication-literature-review", inputs: { language: lang === "en" ? "en" : "zh" },
    });
  } finally { research.withPublication = false; }
});

it("renders declarative starters from extension packages without custom UI views", async () => {
  research.withDeclarativeStarter = true;
  const onPick = vi.fn();
  try {
    render(
      <MemoryRouter>
        <WorkflowStarters workspace="/project" sessionId="ses_research" onPick={onPick} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("link", { name: "Open workflow" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: (name) => name.includes("Relax crystal & check phonon stability") }));
    expect(onPick).toHaveBeenCalledWith(expect.stringContaining("research-starters/structures/silicon.cif"), undefined, withStarterInputs({ packageId: "materials-atomistic", templateId: "structure-relax-phonon", inputs: {} }));
  } finally {
    research.withDeclarativeStarter = false;
  }
});
it("keeps the live BTE benchmark, material label and supplied crystal in agreement", () => {
  const intent = thermalStarterIntent("phono3py-bte");
  expect(intent).toMatchObject({ example: "research-starters", inputs: { materialSystem: "Si", structurePath: "research-starters/structures/silicon.cif", useDemoData: false } });
  expect(buildStarterPrompt("phono3py-bte")).toContain(i18n.t("session:starters.phono3py-bte.benchmark"));
  const own = thermalStarterIntent("phono3py-bte", { ...DEFAULT_THERMAL_SCOPE, materialSystem: "Ag2Se", useExampleInputs: false });
  expect(own.example).toBeUndefined();
  expect(own.inputs.materialSystem).toBe("Ag2Se");
  expect(own.inputs.structurePath).toBeUndefined();
});
