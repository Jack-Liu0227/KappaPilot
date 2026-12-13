import { describe, expect, it } from "vitest";
import { SCIENCE_CONNECTORS, connectorConfig } from "./scienceConnectors";

const byId = (id: string) => {
  const c = SCIENCE_CONNECTORS.find((x) => x.id === id);
  if (!c) throw new Error(`no connector ${id}`);
  return c;
};

describe("connectorConfig", () => {
  it("launches a `-m module` connector (paper-search)", () => {
    const cfg = connectorConfig(byId("paper-search"), "/env/bin/python");
    expect(cfg).toMatchObject({
      type: "local",
      command: ["/env/bin/python", "-m", "paper_search_mcp.server"],
      enabled: true,
    });
    expect(cfg.type === "local" && cfg.environment).toBeUndefined();
  });

  it("keeps a module connector's extra args (biomcp run)", () => {
    const cfg = connectorConfig(byId("biomcp"), "/env/bin/python");
    expect(cfg.type === "local" && cfg.command).toEqual([
      "/env/bin/python",
      "-m",
      "biomcp",
      "run",
    ]);
  });

  it("launches a console-script connector beside the interpreter (unix)", () => {
    const cfg = connectorConfig(byId("materials-project"), "/env/bin/python");
    expect(cfg.type === "local" && cfg.command).toEqual([
      "/env/bin/mcp-materials-project",
    ]);
  });

  it("launches GEOmcp as a console script and passes NCBI's required email", () => {
    const c = byId("geo-mcp");
    if (c.type === "remote") throw new Error("geo-mcp should be a local connector");
    expect(c.apiKeyRequired).toBe(true); // NCBI E-utils rejects requests with none
    const cfg = connectorConfig(c, "/env/bin/python", "me@example.org");
    expect(cfg).toEqual({
      type: "local",
      command: ["/env/bin/geo-mcp"],
      enabled: true,
      codemode: false,
      environment: { GEOMCP_EMAIL: "me@example.org" },
    });
  });

  it("marks API-key-required connectors accurately (materials-project required, fred optional)", () => {
    const mp = byId("materials-project");
    if (mp.type === "remote") throw new Error("materials-project should be a local connector");
    expect(mp.apiKeyRequired).toBe(true);
    const fred = byId("fred");
    if (fred.type === "remote") throw new Error("fred should be a local connector");
    expect(fred.apiKeyRequired).toBeFalsy();
  });

  it("resolves the console script on Windows with .exe", () => {
    const cfg = connectorConfig(byId("fred"), "C:\\env\\Scripts\\python.exe", "KEY");
    expect(cfg.type === "local" && cfg.command).toEqual([
      "C:\\env\\Scripts\\fred-mcp.exe",
    ]);
  });

  it("passes an API key via environment, trimmed", () => {
    const cfg = connectorConfig(byId("materials-project"), "/env/bin/python", "  mp-secret  ");
    expect(cfg.type === "local" && cfg.environment).toEqual({ MP_API_KEY: "mp-secret" });
  });

  it("omits environment when the key is blank", () => {
    const cfg = connectorConfig(byId("fred"), "/env/bin/python", "   ");
    expect(cfg.type === "local" && cfg.environment).toBeUndefined();
  });

  it("every local connector declares an id, discipline, package, and a launch path", () => {
    for (const c of SCIENCE_CONNECTORS) {
      if (c.type === "remote" || c.type === "npx") continue;
      expect(c.id && c.discipline && c.pkg && c.source).toBeTruthy();
      expect(Boolean(c.bin) || Boolean(c.module)).toBe(true);
      if (c.apiKeyEnv) expect(c.apiKeyUrl).toBeTruthy(); // key-needing → tell users where to get one
    }
  });

  it("every npx connector declares an id, discipline, npm package, and source", () => {
    for (const c of SCIENCE_CONNECTORS) {
      if (c.type !== "npx") continue;
      expect(c.id && c.discipline && c.pkg && c.source).toBeTruthy();
      if (c.apiKeyEnv) expect(c.apiKeyUrl).toBeTruthy();
    }
  });

  it("every remote connector declares an id, discipline, https url, and source", () => {
    for (const c of SCIENCE_CONNECTORS) {
      if (c.type !== "remote") continue;
      expect(c.id && c.discipline && c.source).toBeTruthy();
      expect(c.url.startsWith("https://")).toBe(true);
      expect(["oauth", "none"]).toContain(c.auth);
    }
  });

  it("registers Elicit as a remote, OAuth-authenticated connector", () => {
    const c = byId("elicit");
    if (c.type !== "remote") throw new Error("elicit should be a remote connector");
    expect(c.url).toBe("https://elicit.com/api/mcp");
    const cfg = connectorConfig(c);
    expect(cfg).toEqual({ type: "remote", url: "https://elicit.com/api/mcp", enabled: true, codemode: false });
  });

  it("registers DeepWiki as a remote, no-auth connector", () => {
    const c = byId("deepwiki");
    if (c.type !== "remote") throw new Error("deepwiki should be a remote connector");
    expect(c.auth).toBe("none");
    expect(c.url).toBe("https://mcp.deepwiki.com/mcp");
    expect(connectorConfig(c)).toEqual({
      type: "remote",
      url: "https://mcp.deepwiki.com/mcp",
      enabled: true,
      codemode: false,
    });
  });

  it("ships at least two non-bio disciplines (P1-2 breadth)", () => {
    const disciplines = new Set(SCIENCE_CONNECTORS.map((c) => c.discipline));
    expect(disciplines.has("materials")).toBe(true);
    expect(disciplines.has("economics")).toBe(true);
  });

  it("covers physics and earth/climate — the two previously-empty disciplines", () => {
    const disciplines = new Set(SCIENCE_CONNECTORS.map((c) => c.discipline));
    expect(disciplines.has("physics")).toBe(true);
    expect(disciplines.has("earth/climate")).toBe(true);
  });

  it("launches the space-weather connector as a console script (physics)", () => {
    const cfg = connectorConfig(byId("spaceweather"), "/env/bin/python");
    expect(cfg.type === "local" && cfg.command).toEqual(["/env/bin/spaceweather-mcp"]);
  });

  it("launches Open-Meteo weather as a `-m module` connector (earth, no key)", () => {
    const c = byId("open-meteo");
    if (c.type === "remote") throw new Error("open-meteo should be a local connector");
    expect(c.apiKeyEnv).toBeUndefined(); // Open-Meteo is free, no key
    const cfg = connectorConfig(c, "/env/bin/python");
    expect(cfg.type === "local" && cfg.command).toEqual([
      "/env/bin/python",
      "-m",
      "mcp_weather_server",
    ]);
  });

  it("launches USGS water data as a console script (earth, no key)", () => {
    const cfg = connectorConfig(byId("usgs-water"), "/env/bin/python");
    expect(cfg.type === "local" && cfg.command).toEqual(["/env/bin/usgs-mcp"]);
  });

  it("launches Zotero in local zero-key mode with an isolated env", () => {
    const c = byId("zotero");
    if (c.type === "remote" || c.type === "npx") throw new Error("zotero should be a local connector");
    expect(c.isolated).toBe(true);
    expect(c.apiKeyEnv).toBeUndefined();
    const cfg = connectorConfig(c, "/env/bin/python");
    expect(cfg).toEqual({
      type: "local",
      command: ["/env/bin/zotero-mcp"],
      enabled: true,
      codemode: false,
      environment: { ZOTERO_LOCAL: "true" },
    });
  });

  it("launches Docling over stdio in local conversion mode with an isolated env", () => {
    const c = byId("docling");
    if (c.type === "remote" || c.type === "npx") throw new Error("docling should be a local connector");
    expect(c.isolated).toBe(true);
    expect(c.pkg).toBe("docling-mcp[local]");
    const cfg = connectorConfig(c, "C:\\env\\Scripts\\python.exe");
    expect(cfg).toEqual({
      type: "local",
      command: ["C:\\env\\Scripts\\docling-mcp-server.exe", "--transport", "stdio"],
      enabled: true,
      codemode: false,
      environment: { DOCLING_MCP_CONVERSION_MODE: "local" },
    });
  });

  it("isolates heavy Materials Project dependencies into their own env", () => {
    const c = byId("materials-project");
    if (c.type === "remote" || c.type === "npx") {
      throw new Error("materials-project should be a local connector");
    }
    expect(c.isolated).toBe(true);
  });

  it("places all local open-source connectors before any remote connector", () => {
    const firstRemote = SCIENCE_CONNECTORS.findIndex((c) => c.type === "remote");
    if (firstRemote !== -1) {
      expect(SCIENCE_CONNECTORS.slice(firstRemote).every((c) => c.type === "remote")).toBe(true);
    }
  });

  it("launches OpenAlex and PubChem via npx -y", () => {
    const openalex = byId("openalex");
    expect(openalex.type).toBe("npx");
    expect(connectorConfig(openalex)).toEqual({
      type: "local",
      command: ["npx", "-y", "openalex-mcp"],
      enabled: true,
      codemode: false,
    });
    const pubchem = byId("pubchem");
    expect(pubchem.type).toBe("npx");
    expect(connectorConfig(pubchem)).toEqual({
      type: "local",
      command: ["npx", "-y", "@cyanheads/pubchem-mcp-server"],
      enabled: true,
      codemode: false,
    });
  });

  it("registers Hugging Face as a remote OAuth connector", () => {
    const hf = byId("huggingface");
    if (hf.type !== "remote") throw new Error("huggingface should be a remote connector");
    expect(hf.auth).toBe("oauth");
    expect(connectorConfig(hf)).toEqual({
      type: "remote",
      url: "https://huggingface.co/mcp",
      enabled: true,
      codemode: false,
    });
  });
});
