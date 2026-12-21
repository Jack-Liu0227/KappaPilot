import { researchCatalogFixture } from "@/test/researchCatalogFixture";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { buildStarterPrompt, DEFAULT_THERMAL_SCOPE, WORKFLOW_STARTERS } from "@/extensions/thermal-transport/Starters";
import { WorkflowStarters } from "./WorkflowStarters";

const native = vi.hoisted(() => ({
  installExample: vi.fn(async () => "ag-chalcogenide-thermal"),
  thermalEnvStatus: vi.fn(async () => ({ installed: true, python: "/env/bin/python", env_dir: "/env" })),
  mcpServers: vi.fn(async () => [{ name: "materials-project", status: "connected" }]),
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

describe("WorkflowStarters", () => {
  it.each(WORKFLOW_STARTERS)("preserves custom material, temperature and budget in $id", ({ id }) => {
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
    expect(screen.getAllByRole("button")).toHaveLength(WORKFLOW_STARTERS.length);
    for (const title of titles) expect(screen.getByText(title)).toBeInTheDocument();
    expect(await screen.findByText("Thermal env ready")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Ag-based chalcogenides (<= 4 elements: Ag + S/Se/Te)")).toBeInTheDocument();
  });

  it.each(WORKFLOW_STARTERS)("applies demo eligibility and sends the $id request", async (starter) => {
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    await screen.findByText("Thermal env ready");
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByText(i18n.t(starter.titleKey, { ns: "session" })));
    await waitFor(() => expect(onPick).toHaveBeenCalledExactlyOnceWith(buildStarterPrompt(starter.id, { ...DEFAULT_THERMAL_SCOPE, useDemoData: true }), starter.id === "experimental-feedback" ? undefined : "ag-chalcogenide-thermal"));
    expect(native.installExample).not.toHaveBeenCalled();
  });

  it.each(WORKFLOW_STARTERS)("sends the complete $id request in Chinese when the interface is Chinese", async (starter) => {
    await i18n.changeLanguage("zh-Hans");
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    await screen.findByText(i18n.t("starters.scope.envReady", { ns: "session" }));
    expect(screen.getByLabelText("材料体系")).toHaveValue("Ag基硫族化物（最多四元：Ag + S/Se/Te）");
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByText(i18n.t(starter.titleKey, { ns: "session" })));
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    const [prompt, example] = onPick.mock.calls[0];
    expect(prompt).toMatch(/^针对 Ag基硫族化物/);
    expect(prompt).toContain("候选数不超过 2");
    expect(prompt).toContain("请使用简体中文回复、汇报进度和解释结果");
    expect(prompt).toContain('present_artifact(display="inline")');
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain("Ag-based chalcogenides");
    expect(example).toBe(starter.id === "experimental-feedback" ? undefined : "ag-chalcogenide-thermal");
  });

  it("updates the default example and request language immediately after switching languages", async () => {
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    await screen.findByText("Thermal env ready");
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

  it.each(WORKFLOW_STARTERS)("preserves custom Chinese $id scope and does not substitute demo inputs", async ({ id }) => {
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
    await screen.findByText("Thermal env ready");
    const user = userEvent.setup();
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
    await screen.findByText("Thermal env ready");
    const user = userEvent.setup();
    const firstCard = screen.getByRole("button", { name: /Run inverse design & experiments/ });
    firstCard.focus();
    expect(firstCard).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onPick).toHaveBeenCalledExactlyOnceWith(buildStarterPrompt("inverse-design"), undefined));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps a compact invitation when a split pane has no room for cards", () => {
    render(<WorkflowStarters onPick={() => {}} showCards={false} />);
    expect(screen.getByRole("heading", { name: "What thermal transport question are you studying?" })).toBeInTheDocument();
    expect(screen.getByText("Describe your material, target conductivity and research goal, or add your data and structures.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it.each(["en", "zh-Hans"])("renders all tasks from the %s catalog without fallback keys", async (language) => {
    await i18n.changeLanguage(language);
    render(<WorkflowStarters onPick={() => {}} />);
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

  it("blocks MP-dependent starters until materials-project MCP is connected and routes via MCP prompt", async () => {
    native.mcpServers.mockResolvedValue([]);
    const onPick = vi.fn();
    render(<WorkflowStarters onPick={onPick} />);
    await screen.findByText("MP MCP required");

    await userEvent.click(screen.getByText("Generate crystals & stability hull (Ehull)"));
    expect(onPick).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toHaveTextContent("materials-project");

    // Non-MP starters remain clickable
    await userEvent.click(screen.getByText("AI4Kappa 300 K lattice conductivity screening"));
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));

    const crystalPrompt = buildStarterPrompt("crystal-design");
    expect(crystalPrompt).toContain("materials-project MCP server");
    expect(crystalPrompt).toContain("--mp-phases");
    expect(crystalPrompt).not.toContain("requiring MP_API_KEY in .env");
  });
});


const research = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/useResearchCatalog", () => ({
  useResearchCatalog: () => ({ catalog: researchCatalogFixture(research.enabled), error: "" }),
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
