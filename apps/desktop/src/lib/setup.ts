// App-lifetime owner of the long-running uv provisioning flows (isolated
// Jupyter env, science-MCP connectors). This state lived inside SettingsPage
// before, so navigating away — clicking a chat or a history session —
// unmounted the page, discarded the "setting up…" flags, and (worse) severed
// the setup-progress listener, making a still-running download look frozen and
// inviting a second click that collided on the same env dir. Owning it here
// means the download is unaffected by which page is open.
import { create } from "zustand";
import type { McpConfig } from "@ai4s/sdk";
import { getClient, useRuntimeStore } from "./runtime";
import {
  setupJupyter,
  startJupyter,
  setupScienceMcp,
  scienceMcpPython,
  setupThermalEnv,
  cancelSetup,
  detectCommands,
  watchSetupProgress,
  agentBrowserBin,
  browserMcpBin,
  detectChrome,
  closeAgentBrowser,
  getProxySetting,
  removeConfigEntry,
  openExternal,
} from "./tauri";
import { SCIENCE_CONNECTORS, connectorConfig } from "./scienceConnectors";
import {
  BROWSER_MCP_ID,
  LEGACY_BROWSER_MCP_IDS,
  buildBrowserMcpConfig,
} from "./browser";
import { toast } from "./toast";

/** What the browser settings page collects before enabling / applying. */
export interface EnableBrowserOptions {
  /** Chrome profile directory to reuse; empty ⇒ isolated fresh profile. */
  profileDir?: string;
  /** Show a visible browser window (default headless). */
  headed?: boolean;
  /** agent-browser tool profile(s), comma-separated (default "core"). */
  tools?: string;
  /** Domain allowlist; empty ⇒ unrestricted. */
  allowedDomains?: string[];
  /** Drive the detected system Chrome (true) vs a separate downloaded browser
   *  (false — never touches the user's Chrome). Default true. */
  useSystemChrome?: boolean;
}

interface SetupState {
  /** True while the isolated Jupyter env is being provisioned. */
  jupyterBusy: boolean;
  /** True while the shared Python 3.12 thermal science env is being provisioned. */
  thermalBusy: boolean;
  /** Derived first provisioning connector id (null = none), kept for compatibility. */
  connectorId: string | null;
  /** Per-connector provisioning state so isolated / npx / remote setups never block one another. */
  busyConnectors: Record<string, boolean>;
  /** Per-connector latest live progress line. */
  connectorLines: Record<string, string>;
  /** Per-MCP-server toggling state for quick enable/disable switches. */
  togglingMcp: Record<string, boolean>;
  /** Latest live uv output line — reassurance during a hundreds-of-MB download. */
  line: string | null;
  /** True while browser control is being enabled. */
  browserBusy: boolean;
  /** Bumped when any provisioning run finishes, so open pages re-read status. */
  generation: number;
  enableJupyter: () => Promise<void>;
  cancelJupyter: () => Promise<void>;
  enableThermalEnv: () => Promise<void>;
  enableConnector: (id: string, apiKey?: string) => Promise<void>;
  cancelConnector: (id: string) => Promise<void>;
  updateConnectorKey: (id: string, apiKey: string) => Promise<void>;
  toggleMcp: (name: string, enabled: boolean, config?: McpConfig) => Promise<void>;
  enableBrowser: (opts: EnableBrowserOptions) => Promise<void>;
  disableBrowser: (config?: McpConfig) => Promise<void>;
}

/** How long a remote connector's browser sign-in stays worth waiting for —
 *  matches the provider-login window in SettingsPage's own OAuth flow. */
const MCP_OAUTH_WAIT_MS = 5 * 60 * 1000;

const canceledConnectors = new Set<string>();
const oauthWaitCancels = new Map<string, () => void>();
let sharedEnvTail: Promise<void> = Promise.resolve();

function withSharedEnvLock<T>(work: () => Promise<T>): Promise<T> {
  const next = sharedEnvTail.then(work, work);
  sharedEnvTail = next.then(() => undefined, () => undefined);
  return next;
}

function firstBusyConnector(map: Record<string, boolean>): string | null {
  for (const [id, active] of Object.entries(map)) {
    if (active) return id;
  }
  return null;
}

function isCanceledError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.toLowerCase().includes("canceled");
}

/** Poll `listMcpServers` (already-tested, already-polled-elsewhere) until
 *  `name` reports connected, instead of holding one request open across the
 *  whole login — see `startMcpOAuth`'s doc comment for why. */
async function waitForMcpConnected(name: string, signal?: { aborted: boolean }): Promise<boolean> {
  const deadline = Date.now() + MCP_OAUTH_WAIT_MS;
  for (;;) {
    if (signal?.aborted) return false;
    const servers = await getClient()!.listMcpServers().catch(() => []);
    const status = servers.find((s) => s.name === name)?.status;
    if (status === "connected") return true;
    if (status === "failed") return false;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

export const useSetupStore = create<SetupState>((set, get) => ({
  jupyterBusy: false,
  thermalBusy: false,
  connectorId: null,
  busyConnectors: {},
  connectorLines: {},
  togglingMcp: {},
  line: null,
  browserBusy: false,
  generation: 0,

  enableThermalEnv: async () => {
    if (get().thermalBusy) return;
    set({ thermalBusy: true, line: null });
    try {
      toast.success("Setting up thermal Python 3.12 environment — please wait…");
      await setupThermalEnv();
      toast.success("Thermal science Python environment is ready.");
    } catch (e) {
      if (!isCanceledError(e)) {
        toast.error(`Thermal environment setup failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      set((st) => ({ thermalBusy: false, line: null, generation: st.generation + 1 }));
    }
  },

  enableJupyter: async () => {
    // One provisioning run at a time: a second `uv venv` / `pip install` into
    // the same env dir races the first and fails.
    if (get().jupyterBusy) return;
    set({ jupyterBusy: true, line: null });
    try {
      toast.success("Setting up Jupyter — first run downloads a few hundred MB, please wait…");
      await setupJupyter();
      const s = await startJupyter();
      if (!s.url || !s.token || !s.mcp_command) throw new Error("setup finished incomplete");
      await getClient()!.addMcpServer("jupyter", {
        type: "local",
        command: [s.mcp_command],
        enabled: true,
        codemode: false,
        environment: { JUPYTER_URL: s.url, JUPYTER_TOKEN: s.token, ALLOW_IMG_OUTPUT: "true" },
      });
      toast.success("Jupyter MCP enabled — the agent can now drive notebooks.");
      void useRuntimeStore.getState().loadCatalog();
    } catch (e) {
      if (!isCanceledError(e)) {
        toast.error(`Jupyter setup failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      set((st) => ({ jupyterBusy: false, line: null, generation: st.generation + 1 }));
    }
  },

  cancelJupyter: async () => {
    await cancelSetup?.("jupyter").catch(() => false);
  },

  enableConnector: async (id, apiKey) => {
    if (get().busyConnectors[id]) return;
    const c = SCIENCE_CONNECTORS.find((x) => x.id === id);
    if (!c) return;
    if (c.type !== "remote" && c.apiKeyRequired && !(apiKey ?? "").trim()) {
      toast.error(`${c.label} requires ${c.apiKeyEnv ?? "an API key"} before enabling.`);
      return;
    }
    canceledConnectors.delete(id);
    set((st) => {
      const busyConnectors = { ...st.busyConnectors, [id]: true };
      return {
        busyConnectors,
        connectorId: firstBusyConnector(busyConnectors),
        line: null,
      };
    });
    const setConnLine = (msg: string) =>
      set((st) => ({
        connectorLines: { ...st.connectorLines, [id]: msg },
        line: msg,
      }));
    try {
      let wroteSecret = false;
      if (c.type === "remote") {
        setConnLine("Connecting remote MCP server…");
        await getClient()!.addMcpServer(c.id, connectorConfig(c));
        if (c.auth === "oauth") {
          const signal = { aborted: false };
          oauthWaitCancels.set(id, () => {
            signal.aborted = true;
          });
          try {
            const { authorizationUrl } = await getClient()!.startMcpOAuth(c.id);
            setConnLine("Waiting for browser sign-in…");
            await openExternal(authorizationUrl);
            if (!(await waitForMcpConnected(c.id, signal))) {
              throw new Error(signal.aborted ? "Setup canceled." : "Sign-in did not complete in time");
            }
          } catch (e) {
            await removeConfigEntry("mcp", c.id).catch(() => false);
            throw e;
          } finally {
            oauthWaitCancels.delete(id);
          }
        }
      } else if (c.type === "npx") {
        setConnLine("Checking Node.js (npx)…");
        const found = await detectCommands(["npx"]);
        if (!found.includes("npx")) {
          throw new Error(
            "Node.js (npx) was not found on PATH — install Node.js LTS from nodejs.org and restart the app.",
          );
        }
        wroteSecret = Boolean(c.apiKeyEnv && apiKey?.trim());
        await getClient()!.addMcpServer(c.id, connectorConfig(c, undefined, apiKey));
      } else {
        setConnLine(`Setting up ${c.label}…`);
        toast.success(`Setting up ${c.label} — please wait…`);
        const runProvision = () =>
          c.bin || c.module
            ? setupScienceMcp(c.pkg, c.isolated ? c.id : undefined, c.bin, c.module)
            : setupScienceMcp(c.pkg, c.isolated ? c.id : undefined);
        const python = c.isolated ? await runProvision() : await withSharedEnvLock(runProvision);
        if (canceledConnectors.has(id)) {
          throw new Error("Setup canceled.");
        }
        wroteSecret = Boolean(c.apiKeyEnv && apiKey?.trim());
        await getClient()!.addMcpServer(c.id, connectorConfig(c, python, apiKey));
      }
      toast.success(`${c.label} enabled — the agent can now use it from chat.`);
      if (wroteSecret) {
        void useRuntimeStore.getState().connectRetry();
      }
    } catch (e) {
      if (canceledConnectors.has(id) || isCanceledError(e)) {
        toast.success(`${c.label} setup canceled.`);
      } else {
        toast.error(`${c.label} setup failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      canceledConnectors.delete(id);
      set((st) => {
        const busyConnectors = { ...st.busyConnectors };
        delete busyConnectors[id];
        const connectorLines = { ...st.connectorLines };
        delete connectorLines[id];
        return {
          busyConnectors,
          connectorLines,
          connectorId: firstBusyConnector(busyConnectors),
          line: null,
          generation: st.generation + 1,
        };
      });
    }
  },

  cancelConnector: async (id) => {
    canceledConnectors.add(id);
    oauthWaitCancels.get(id)?.();
    const c = SCIENCE_CONNECTORS.find((x) => x.id === id);
    if (c && c.type !== "npx" && c.type !== "remote") {
      const task = c.isolated ? `science:${c.id}` : "science:shared";
      await cancelSetup?.(task).catch(() => false);
    }
  },

  updateConnectorKey: async (id, apiKey) => {
    if (get().busyConnectors[id]) return;
    const c = SCIENCE_CONNECTORS.find((x) => x.id === id);
    if (!c || c.type === "remote") return;
    const trimmed = apiKey.trim();
    if (!trimmed) {
      toast.error(`${c.label} requires a non-empty ${c.apiKeyEnv ?? "API key"}.`);
      return;
    }
    set((st) => {
      const busyConnectors = { ...st.busyConnectors, [id]: true };
      return { busyConnectors, connectorId: firstBusyConnector(busyConnectors), line: null };
    });
    try {
      let python: string | undefined;
      if (c.type !== "npx") {
        python = (await scienceMcpPython(c.isolated ? c.id : undefined)) ?? undefined;
        if (!python) {
          const runProvision = () =>
            c.bin || c.module
              ? setupScienceMcp(c.pkg, c.isolated ? c.id : undefined, c.bin, c.module)
              : setupScienceMcp(c.pkg, c.isolated ? c.id : undefined);
          python = c.isolated ? await runProvision() : await withSharedEnvLock(runProvision);
        }
      }
      await removeConfigEntry("mcp", c.id).catch(() => false);
      await getClient()!.addMcpServer(c.id, connectorConfig(c, python, trimmed));
      toast.success(`${c.label} key updated and reconnected.`);
      void useRuntimeStore.getState().connectRetry();
    } catch (e) {
      toast.error(`${c.label} key update failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      set((st) => {
        const busyConnectors = { ...st.busyConnectors };
        delete busyConnectors[id];
        return {
          busyConnectors,
          connectorId: firstBusyConnector(busyConnectors),
          line: null,
          generation: st.generation + 1,
        };
      });
    }
  },

  toggleMcp: async (name, enabled, config) => {
    if (get().togglingMcp[name] || !config) return;
    set((st) => ({ togglingMcp: { ...st.togglingMcp, [name]: true } }));
    try {
      if (name === BROWSER_MCP_ID && !enabled) {
        await closeAgentBrowser().catch(() => {});
      }
      await getClient()!.addMcpServer(name, {
        ...config,
        codemode: config.codemode ?? false,
        enabled,
      });
      toast.success(enabled ? `${name} enabled.` : `${name} disabled.`);
    } catch (e) {
      toast.error(`Could not update ${name}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      set((st) => {
        const togglingMcp = { ...st.togglingMcp };
        delete togglingMcp[name];
        return { togglingMcp, generation: st.generation + 1 };
      });
    }
  },

  enableBrowser: async (opts) => {
    if (get().browserBusy) return;
    set({ browserBusy: true, line: null });
    try {
      const bin = await agentBrowserBin();
      const proxyBin = await browserMcpBin();
      const chrome = opts.useSystemChrome === false ? null : await detectChrome();
      const proxy = (await getProxySetting())?.effective ?? null;
      const config = buildBrowserMcpConfig({
        proxyBin,
        bin,
        profileDir: opts.profileDir,
        executablePath: chrome?.path,
        headed: opts.headed,
        proxy,
        tools: opts.tools,
        allowedDomains: opts.allowedDomains,
      });
      await closeAgentBrowser();
      for (const id of [BROWSER_MCP_ID, ...LEGACY_BROWSER_MCP_IDS]) {
        await removeConfigEntry("mcp", id).catch(() => false);
      }
      await getClient()!.addMcpServer(BROWSER_MCP_ID, config);
      toast.success("Browser control enabled — the agent can now drive Chrome from chat.");
    } catch (e) {
      toast.error(`Browser control setup failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      set((st) => ({ browserBusy: false, line: null, generation: st.generation + 1 }));
    }
  },

  disableBrowser: async (config) => {
    if (get().browserBusy) return;
    set({ browserBusy: true, line: null });
    try {
      await closeAgentBrowser().catch(() => {});
      if (config) {
        await getClient()!.addMcpServer(BROWSER_MCP_ID, { ...config, enabled: false });
      } else {
        await removeConfigEntry("mcp", BROWSER_MCP_ID);
      }
      toast.success("Browser control disabled.");
    } catch (e) {
      toast.error(`Could not disable browser control: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      set((st) => ({ browserBusy: false, line: null, generation: st.generation + 1 }));
    }
  },
}));

let progressUnlisten: (() => void) | null = null;

/** Start the shared uv-progress listener (idempotent). Call once from AppShell. */
export function ensureSetupProgressListener(): void {
  if (progressUnlisten) return;
  progressUnlisten = () => {};
  void watchSetupProgress((p) => {
    useSetupStore.setState((st) => {
      const nextLines = { ...st.connectorLines };
      if (p.task.startsWith("science:")) {
        const envName = p.task.slice("science:".length);
        for (const id of Object.keys(st.busyConnectors)) {
          const c = SCIENCE_CONNECTORS.find((x) => x.id === id);
          if (c && c.type !== "remote" && c.type !== "npx") {
            const target = c.isolated ? c.id : "shared";
            if (target === envName) {
              nextLines[id] = p.line;
            }
          }
        }
      }
      return { line: p.line, connectorLines: nextLines };
    });
  }).then((u) => {
    progressUnlisten = u;
  });
}
