import { researchCatalogFixture } from "@/test/researchCatalogFixture";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { useUiStore } from "@/lib/store";
import { buildStarterPrompt, thermalStarterIntent, WORKFLOW_STARTERS } from "@/extensions/thermal-transport/Starters";
import { CommandPalette } from "./CommandPalette";

const runtime = vi.hoisted(() => ({
  startDraft: vi.fn(),
  currentId: null as string | null,
  sendPrompt: vi.fn(async (_prompt: string) => "session-starter"),
  listMcpServers: vi.fn(async () => [{ name: "materials-project", status: "connected" }]),
}));
const layout = vi.hoisted(() => ({ openInNewGroup: vi.fn(() => "starter-leaf"), bindSession: vi.fn() }));
const viewport = vi.hoisted(() => ({ mobile: false }));
const native = vi.hoisted(() => ({ installExample: vi.fn(async () => "ag-chalcogenide-thermal") }));
vi.mock("@/lib/runtime", () => ({
  openDraftScreen: vi.fn(),
  getClient: () => ({ listMcpServers: runtime.listMcpServers }),
  useRuntimeStore: { getState: () => runtime },
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/layout", () => ({ DEFAULT_PROJECT: "Default", useLayoutStore: { getState: () => layout } }));
vi.mock("@/lib/useIsMobile", () => ({ useIsMobile: () => viewport.mobile }));
vi.mock("@/lib/tauri", () => ({ isTauri: true, installExample: native.installExample, thermalEnvStatus: vi.fn(async () => null) }));

function Location() { return <output data-testid="route">{useLocation().pathname}</output>; }
function showPalette() {
  useUiStore.setState({ paletteOpen: true });
  return render(<MemoryRouter><CommandPalette /><Location /></MemoryRouter>);
}
beforeEach(async () => {
  vi.clearAllMocks();
  runtime.listMcpServers.mockResolvedValue([{ name: "materials-project", status: "connected" }]);
  viewport.mobile = false;
  runtime.currentId = "session-starter";
  useUiStore.setState({ paletteOpen: false });
  await i18n.changeLanguage("en");
});
afterEach(async () => { useUiStore.setState({ paletteOpen: false }); await i18n.changeLanguage("en"); });

describe("research requests in the command palette", () => {
  it.each(WORKFLOW_STARTERS)("sends the $id task to the current conversation", async (starter) => {
    showPalette();
    await userEvent.click(screen.getByText(i18n.t(starter.titleKey, { ns: "session" })));
    await waitFor(() => expect(runtime.sendPrompt).toHaveBeenCalledExactlyOnceWith(buildStarterPrompt(starter.id), "session-starter", undefined, undefined, undefined, thermalStarterIntent(starter.id)));
    expect(runtime.startDraft).not.toHaveBeenCalled();
    expect(layout.openInNewGroup).not.toHaveBeenCalled();
    expect(layout.bindSession).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("route")).toHaveTextContent("/live/session-starter"));
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });

  it("starts the requested study on a phone without creating a desktop pane", async () => {
    viewport.mobile = true;
    showPalette();
    await userEvent.click(screen.getByText("Literature survey & conductivity analysis"));
    await waitFor(() => expect(runtime.sendPrompt).toHaveBeenCalledTimes(1));
    expect(layout.openInNewGroup).not.toHaveBeenCalled();
    expect(layout.bindSession).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("route")).toHaveTextContent("/live/session-starter"));
  });

  it("shows the same Chinese task titles as the welcome cards", async () => {
    await i18n.changeLanguage("zh-Hans");
    showPalette();
    for (const starter of WORKFLOW_STARTERS) expect(screen.getByText(i18n.t(starter.titleKey, { ns: "session" }))).toBeInTheDocument();
    expect(screen.queryByText("Run inverse design & experiments (300 K)")).not.toBeInTheDocument();
  });

  it.each(WORKFLOW_STARTERS)("sends the full $id request in the current Chinese language", async (starter) => {
    await i18n.changeLanguage("zh-Hans");
    showPalette();
    await userEvent.click(screen.getByText(i18n.t(starter.titleKey, { ns: "session" })));
    await waitFor(() => expect(runtime.sendPrompt).toHaveBeenCalledTimes(1));
    const prompt = runtime.sendPrompt.mock.calls[0][0];
    if (starter.id === "phono3py-bte") expect(prompt).toContain(i18n.t("session:starters.phono3py-bte.benchmark"));
    else if (starter.id !== "experimental-feedback") expect(prompt).toContain("Ag基硫族化物");
    expect(prompt).toMatch(starter.id === "inverse-design" ? /^逆向设计：/ : starter.id === "literature-review" ? /^文献综述：/ : starter.id === "experimental-feedback" ? /教学测量/ : /^针对 /);
    expect(prompt).toContain("请使用简体中文回复、汇报进度和解释结果");
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain("Run ");
  });

  it("uses the language selected after the palette was opened", async () => {
    showPalette();
    await act(async () => { await i18n.changeLanguage("zh-Hans"); });
    await userEvent.click(screen.getByText(i18n.t("starters.ai4kappa-screen.title", { ns: "session" })));
    await waitFor(() => expect(runtime.sendPrompt).toHaveBeenCalledTimes(1));
    expect(runtime.sendPrompt.mock.calls[0][0]).toContain("运行 300 K AI4Kappa 晶格热导率快筛");
    expect(runtime.sendPrompt.mock.calls[0][0]).toContain("请使用简体中文回复");
  });

  it("filters and selects a focused calculation plan with the keyboard", async () => {
    showPalette();
    const user = userEvent.setup();
    await user.type(screen.getByRole("combobox"), "BTE lattice");
    expect(screen.getByText("BTE lattice thermal conductivity")).toBeInTheDocument();
    expect(screen.queryByText("AI4Kappa 300 K lattice conductivity screening")).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(runtime.sendPrompt).toHaveBeenCalledExactlyOnceWith(buildStarterPrompt("phono3py-bte"), "session-starter", undefined, undefined, undefined, thermalStarterIntent("phono3py-bte")));
  });

  it("prepares a local reference example instead of redirecting a disconnected user", async () => {
    runtime.listMcpServers.mockResolvedValue([]);
    showPalette();
    await userEvent.click(screen.getByText("Generate crystals & stability hull (Ehull)"));
    await waitFor(() => expect(screen.getByTestId("route")).toHaveTextContent("/live/session-starter"));
    expect(runtime.sendPrompt).toHaveBeenCalledWith(expect.any(String), "session-starter", undefined, undefined, undefined, expect.objectContaining({ example: "ag-chalcogenide-thermal" }));
  });
});


const research = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/useResearchCatalog", () => ({
  useResearchCatalog: () => ({ catalog: researchCatalogFixture(research.enabled), error: "" }),
}));

it("omits disabled extension commands from the palette", () => {
  research.enabled = false;
  try {
    showPalette();
    expect(screen.queryByText("BTE lattice thermal conductivity")).not.toBeInTheDocument();
    expect(runtime.listMcpServers).not.toHaveBeenCalled();
  } finally { research.enabled = true; }
});
