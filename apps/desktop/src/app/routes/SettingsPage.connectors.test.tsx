import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServer, ModelSettingsClient, ModelSettingsSnapshot } from "@ai4s/sdk";
import * as modelSettings from "@/lib/modelSettings";
import * as runtime from "@/lib/runtime";
import { useRuntimeStore } from "@/lib/runtime";
import { useSetupStore } from "@/lib/setup";
import i18n from "@/i18n";
import { SettingsPage } from "./SettingsPage";

const {
  removeConfigEntryMock,
  jupyterStatusMock,
  detectChromeMock,
  agentBrowserProfilesMock,
} = vi.hoisted(() => ({
  removeConfigEntryMock: vi.fn(async (_section: "provider" | "mcp", _name: string) => {}),
  jupyterStatusMock: vi.fn(async () => ({ installed: false, pythonPath: null })),
  detectChromeMock: vi.fn(async () => null),
  agentBrowserProfilesMock: vi.fn(async () => []),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@/lib/tauri", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tauri")>()),
  isTauri: true,
  workspaceBase: async () => "/base",
  pythonInterpreter: async () => null,
  jupyterStatus: () => jupyterStatusMock(),
  detectChrome: () => detectChromeMock(),
  agentBrowserProfiles: () => agentBrowserProfilesMock(),
  getProxySetting: async () => ({ mode: "system", url: "", bypass: [] }),
  getMirrorSetting: async () => ({ pypi: "", python: "" }),
  removeConfigEntry: (section: "provider" | "mcp", name: string) =>
    removeConfigEntryMock(section, name),
  listAgentModelCatalog: async () => ({ providers: {}, models: [], defaultModel: null }),
  listAgentSettings: async () => ({}),
  getJournalKeyStatus: async () => ({ configured: false }),
}));

vi.mock("@/lib/zenModels", () => ({
  listProvidersWithAvailability: vi.fn(async (client: { listProviders: () => Promise<{ all: unknown[] }> }) => {
    const res = await client.listProviders();
    return res.all;
  }),
}));

function renderSettingsAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/settings/:section" element={<SettingsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const initialRuntime = useRuntimeStore.getState();
const initialSetup = useSetupStore.getState();

describe("SettingsPage connectors & browser controls", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    removeConfigEntryMock.mockClear();
    jupyterStatusMock.mockClear();
    detectChromeMock.mockClear();
    agentBrowserProfilesMock.mockClear();
    useRuntimeStore.setState({
      status: "ready",
      serverUrl: "http://127.0.0.1:4096",
      providers: [],
      defaultModel: null,
      loadCatalog: vi.fn(async () => {}),
      connectRetry: vi.fn(async () => true),
      reloadRuntimeConfig: vi.fn(async () => {}),
    });
    useSetupStore.setState(
      {
        ...initialSetup,
        busyConnectors: {},
        connectorLines: {},
        togglingMcp: {},
        jupyterBusy: false,
        browserBusy: false,
        generation: 0,
      },
      true,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useRuntimeStore.setState(initialRuntime, true);
    useSetupStore.setState(initialSetup, true);
  });

  it("keeps other connectors interactive and renders inline progress + Cancel while one sets up", async () => {
    const listMcpServers = vi.fn(async (): Promise<McpServer[]> => []);
    const listProviders = vi.fn(async () => ({ all: [] }));
    vi.spyOn(runtime, "getClient").mockReturnValue({
      listProviders,
      listMcpServers,
    } as unknown as NonNullable<ReturnType<typeof runtime.getClient>>);

    const cancelConnector = vi.fn(async () => {});
    useSetupStore.setState({
      busyConnectors: { "materials-project": true },
      connectorLines: { "materials-project": "Downloading pymatgen wheel..." },
      cancelConnector,
    });

    renderSettingsAt("/settings/connectors");

    expect(await screen.findByText("Downloading pymatgen wheel...")).toBeInTheDocument();
    const cancelBtn = screen.getByRole("button", { name: "Cancel" });
    const enableButtons = screen.getAllByRole("button", { name: "Enable" });
    // First curated card (`paper-search`) does not require an API key and stays enabled.
    expect(enableButtons[0]).toBeEnabled();

    await userEvent.click(cancelBtn);
    expect(cancelConnector).toHaveBeenCalledWith("materials-project");
  });

  it("renders enable/disable switches on all configured connectors and skips provider reloads on setupGeneration", async () => {
    const mpConfig = {
      type: "local" as const,
      command: ["python", "-m", "mp_mcp"],
      environment: { MP_API_KEY: "secret" },
      enabled: true,
    };
    const customConfig = {
      type: "remote" as const,
      url: "https://example.com/mcp",
      enabled: false,
    };
    const servers: McpServer[] = [
      { name: "materials-project", status: "connected", config: mpConfig },
      { name: "custom-api", status: "disabled", config: customConfig },
    ];
    const listMcpServers = vi.fn(async () => servers);
    const listProviders = vi.fn(async () => ({ all: [] }));
    vi.spyOn(runtime, "getClient").mockReturnValue({
      listProviders,
      listMcpServers,
    } as unknown as NonNullable<ReturnType<typeof runtime.getClient>>);

    const toggleMcp = vi.fn(async () => {});
    useSetupStore.setState({ toggleMcp });

    renderSettingsAt("/settings/connectors");

    const mpSwitch = await screen.findByRole("switch", { name: "Enable Materials Project" });
    const customSwitch = screen.getByRole("switch", { name: "Enable custom-api" });

    expect(mpSwitch).toHaveAttribute("aria-checked", "true");
    expect(customSwitch).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(/remote · disabled/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update key" })).toBeEnabled();

    await userEvent.click(mpSwitch);
    expect(toggleMcp).toHaveBeenCalledWith("materials-project", false, mpConfig);

    // Triggering setupGeneration refreshes MCP state only, without re-fetching model providers.
    expect(listProviders).toHaveBeenCalledTimes(1);
    await act(async () => {
      useSetupStore.setState({ generation: 1 });
    });
    await waitFor(() => expect(listMcpServers).toHaveBeenCalledTimes(2));
    expect(listProviders).toHaveBeenCalledTimes(1);

    // Removing a custom MCP entry skips full runtime reconnect/restart.
    const removeButtons = screen.getAllByRole("button", { name: "Remove" });
    await userEvent.click(removeButtons[1]!);
    await waitFor(() => expect(removeConfigEntryMock).toHaveBeenCalledWith("mcp", "custom-api"));
    expect(useRuntimeStore.getState().connectRetry).not.toHaveBeenCalled();
  });

  it("shows disabled status on Browser control while preserving saved options when enabled=false", async () => {
    const browserConfig = {
      type: "local" as const,
      command: ["npx", "agent-browser-mcp", "--tools", "core,network"],
      environment: {
        AGENT_BROWSER_HEADED: "true",
        AGENT_BROWSER_ALLOWED_DOMAINS: "example.com,*.nature.com",
      },
      enabled: false,
    };
    const listMcpServers = vi.fn(async (): Promise<McpServer[]> => [
      { name: "kappapilot-browser", status: "disabled", config: browserConfig },
    ]);
    const listProviders = vi.fn(async () => ({ all: [] }));
    vi.spyOn(runtime, "getClient").mockReturnValue({
      listProviders,
      listMcpServers,
    } as unknown as NonNullable<ReturnType<typeof runtime.getClient>>);

    renderSettingsAt("/settings/browser");

    await waitFor(() => {
      expect(screen.getByLabelText("Capabilities")).toHaveValue("core,network");
    });
    expect(screen.getByText("Not enabled")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disable" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enable" })).toBeEnabled();
    expect(screen.getByRole("switch", { name: "Show the browser window" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByLabelText("Allowed domains")).toHaveValue("example.com\n*.nature.com");
  });

  it("skips sidecar reload and provider refresh when toggling model availability in ModelConfigurationCard", async () => {
    const snapshot: ModelSettingsSnapshot = {
      revision: "rev-1",
      applyState: "applied",
      providers: [
        {
          id: "openai",
          name: "OpenAI",
          npm: "@ai-sdk/openai",
          baseURL: "https://api.openai.com/v1",
          hasCredential: true,
          source: "custom",
          models: [
            {
              id: "gpt-5",
              name: "GPT-5",
              context: null,
              output: null,
              reasoning: null,
              modalities: null,
              variants: null,
              source: "custom",
            },
          ],
        },
      ],
      disabledModels: [],
      disabledProviders: [],
      deletedProviders: [],
      defaultModel: "openai/gpt-5",
      agentModels: {},
      agentVariants: {},
      references: [],
      modelTests: [],
    };
    const save = vi.fn(async ({ change }: { change: { kind: string; model?: string; disabled?: boolean } }) => ({
      ...snapshot,
      revision: "rev-2",
      disabledModels:
        change.kind === "setDisabled" && change.disabled && change.model ? [change.model] : [],
    }));
    const clientStub = {
      list: vi.fn(async () => snapshot),
      save,
      discover: vi.fn(async () => ({ models: [], checkedAt: 0 })),
      test: vi.fn(),
    } as unknown as ModelSettingsClient;
    vi.spyOn(modelSettings, "getModelSettingsClient").mockReturnValue(clientStub);
    vi.spyOn(modelSettings, "refreshModelSelectionPolicy").mockResolvedValue(undefined);

    const listProviders = vi.fn(async () => ({ all: [] }));
    vi.spyOn(runtime, "getClient").mockReturnValue({
      listProviders,
      listMcpServers: vi.fn(async () => []),
      listAuthMethods: vi.fn(async () => ({})),
      listProviderCatalog: vi.fn(async () => ({ all: [] })),
    } as unknown as NonNullable<ReturnType<typeof runtime.getClient>>);

    renderSettingsAt("/settings/agents");

    const modelSwitch = await screen.findByRole("switch", {
      name: /Enable .*gpt-5.* for chats and workflows/i,
    });
    await waitFor(() => expect(listProviders).toHaveBeenCalledTimes(1));

    await userEvent.click(modelSwitch);

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(modelSettings.refreshModelSelectionPolicy).toHaveBeenCalledWith(false);
    expect(useRuntimeStore.getState().reloadRuntimeConfig).not.toHaveBeenCalled();
    expect(listProviders).toHaveBeenCalledTimes(1);
    expect(useRuntimeStore.getState().loadCatalog).toHaveBeenCalledTimes(1);
  });
});
