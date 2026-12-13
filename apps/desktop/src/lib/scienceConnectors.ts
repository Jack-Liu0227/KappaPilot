// Curated science MCP connectors (P1-2). Existing, maintained open-source MCP
// servers that we one-click provision into a shared isolated env (bundled uv)
// and register — we do not reimplement literature/database access ourselves.
// Keep this list small and vetted.
//
// ORDER IS THE POLICY: open source first. A `type: "remote"` entry points at a
// vendor's own hosted server (OAuth, closed, often commercial) instead of a
// package we install, and belongs at the END of this list — a user scanning it
// should reach everything they can run and audit themselves before they reach
// anything they can only rent. Remote entries are for capabilities with no
// installable equivalent, not for saving a vendor the packaging work.
import type { McpConfig } from "@ai4s/sdk";

interface ScienceConnectorBase {
  /** MCP server name written into OpenCode's config. */
  id: string;
  label: string;
  /** Short discipline chip, e.g. "materials", "economics". */
  discipline: string;
  description: string;
  /** Optional note shown beside `source` (install size, setup or privacy caveat). */
  installNote?: string;
  /** Upstream project, shown so users can vet it before enabling. */
  source: string;
}

export interface LocalScienceConnector extends ScienceConnectorBase {
  type?: "local";
  /** PyPI package installed into the shared science-MCP env. */
  pkg: string;
  /** Console script the package installs (resolved next to the managed python).
   *  Preferred when set — many MCP servers ship a script, not a `-m` module. */
  bin?: string;
  /** Fallback: Python `-m` module the server runs as, plus any args. */
  module?: string;
  args?: string[];
  /** Provision in `<appData>/runtime/science-mcp-envs/<id>` instead of the
   *  shared `science-mcp-env`, isolating heavy/pinned dependency trees. */
  isolated?: boolean;
  /** Static environment variables always passed to the MCP process. */
  env?: Record<string, string>;
  /** Env var the server reads its API key from (free keys; never logged). */
  apiKeyEnv?: string;
  /** Where the user gets a free key. */
  apiKeyUrl?: string;
  /** True when `apiKeyEnv` is a hard requirement to run at all (e.g. a
   *  contact email NCBI's E-utils rejects requests without) rather than an
   *  optional rate-limit key — changes the field's hint text, not whether
   *  Enable is disabled (that already keys off `apiKeyEnv` alone). */
  apiKeyRequired?: boolean;
}

export interface NpxScienceConnector extends ScienceConnectorBase {
  type: "npx";
  /** npm package launched via `npx -y <pkg>` (requires Node.js / npx on PATH). */
  pkg: string;
  args?: string[];
  env?: Record<string, string>;
  apiKeyEnv?: string;
  apiKeyUrl?: string;
  apiKeyRequired?: boolean;
}

export interface RemoteScienceConnector extends ScienceConnectorBase {
  type: "remote";
  /** The vendor's own hosted MCP endpoint — nothing installed locally. */
  url: string;
  /** How OpenCode authenticates to `url`: OAuth browser login or unauthenticated. */
  auth: "oauth" | "none";
}

export type ScienceConnector =
  | LocalScienceConnector
  | NpxScienceConnector
  | RemoteScienceConnector;

export const SCIENCE_CONNECTORS: ScienceConnector[] = [
  {
    id: "paper-search",
    label: "Literature search",
    discipline: "all fields",
    description:
      "arXiv · PubMed · Crossref · Semantic Scholar · bioRxiv/medRxiv — search & fetch papers",
    pkg: "paper-search-mcp",
    module: "paper_search_mcp.server",
    source: "github.com/openags/paper-search-mcp",
  },
  {
    id: "biomcp",
    label: "Biomedical databases",
    discipline: "biology",
    description: "PubMed articles, ClinicalTrials.gov, and genomic variants (MyVariant/ClinVar)",
    pkg: "biomcp-python",
    module: "biomcp",
    args: ["run"],
    source: "github.com/genomoncology/biomcp",
  },
  {
    id: "geo-mcp",
    label: "GEO (Gene Expression Omnibus)",
    discipline: "biology",
    description:
      "Search and retrieve gene expression / functional genomics datasets, series, samples, and platforms from NCBI GEO via E-utils",
    pkg: "geo-mcp",
    bin: "geo-mcp",
    apiKeyEnv: "GEOMCP_EMAIL",
    apiKeyRequired: true,
    apiKeyUrl: "https://ncbiinsights.ncbi.nlm.nih.gov/2017/11/02/new-api-keys-for-the-e-utilities/",
    source: "github.com/MCPmed/geomcp",
  },
  {
    id: "materials-project",
    label: "Materials Project",
    discipline: "materials",
    description:
      "Query material properties, crystal structures, and phase diagrams from the Materials Project database",
    pkg: "mcp-materials-project",
    bin: "mcp-materials-project",
    isolated: true,
    apiKeyEnv: "MP_API_KEY",
    apiKeyRequired: true,
    apiKeyUrl: "https://next-gen.materialsproject.org/api",
    installNote: "large — installs pymatgen + mp-api into its own env; free MP_API_KEY required",
    source: "github.com/luffysolution-svg/mcp-materials-project",
  },
  {
    id: "zotero",
    label: "Zotero library",
    discipline: "all fields",
    description:
      "Search your local Zotero 7+ library, read PDF full text, annotations, and BibTeX (zero-key local mode)",
    pkg: "zotero-mcp-server",
    bin: "zotero-mcp",
    isolated: true,
    env: { ZOTERO_LOCAL: "true" },
    installNote: "44 deps · enable Local API in Zotero 7+ Settings › Advanced",
    source: "github.com/54yyyu/zotero-mcp",
  },
  {
    id: "docling",
    label: "Docling (PDF tables & formulas)",
    discipline: "all fields",
    description:
      "Structured PDF parsing with table reconstruction, formulas, and Markdown export for experimental data extraction",
    pkg: "docling-mcp[local]",
    bin: "docling-mcp-server",
    args: ["--transport", "stdio"],
    isolated: true,
    env: { DOCLING_MCP_CONVERSION_MODE: "local" },
    installNote: "large — installs docling into its own env & downloads models on first use",
    source: "github.com/docling-project/docling-mcp",
  },
  {
    id: "fred",
    label: "FRED economic data",
    discipline: "economics",
    description:
      "Federal Reserve (FRED) economic time series — GDP, inflation, unemployment, rates, and more",
    pkg: "fred-mcp",
    bin: "fred-mcp",
    apiKeyEnv: "FRED_API_KEY",
    apiKeyUrl: "https://fred.stlouisfed.org/docs/api/api_key.html",
    source: "github.com/tosin2013/fred-mcp",
  },
  {
    id: "spaceweather",
    label: "Space weather",
    discipline: "physics",
    description:
      "Solar wind, solar flares, Kp/Dst geomagnetic indices, radiation storms, and aurora forecasts (NOAA SWPC · NASA DONKI · USGS)",
    pkg: "spaceweather-mcp",
    bin: "spaceweather-mcp",
    source: "github.com/hoon1983/spaceweather-mcp",
  },
  {
    id: "open-meteo",
    label: "Weather & climate (Open-Meteo)",
    discipline: "earth/climate",
    description:
      "Current & historical weather, air quality, and timezones from Open-Meteo — free, no key",
    pkg: "mcp-weather-server",
    module: "mcp_weather_server",
    source: "github.com/isdaniel/mcp_weather_server",
  },
  {
    id: "usgs-water",
    label: "USGS water data",
    discipline: "earth/climate",
    description:
      "USGS Water Services — streamflow, flood stages, peak events, and monitoring sites across the US",
    pkg: "usgs-mcp",
    bin: "usgs-mcp",
    source: "github.com/mansurjisan/ocean-mcp",
  },
  {
    type: "npx",
    id: "openalex",
    label: "OpenAlex literature graph",
    discipline: "all fields",
    description:
      "240M+ scholarly works, citation graphs, authors, institutions, and topic taxonomy — no API key required",
    pkg: "openalex-mcp",
    installNote: "requires Node.js (npx) on PATH",
    source: "github.com/reetp14/openalex-mcp",
  },
  {
    type: "npx",
    id: "pubchem",
    label: "PubChem",
    discipline: "chemistry",
    description:
      "Search compounds by name, formula, or SMILES for physicochemical properties, GHS safety data, and 3D structures",
    pkg: "@cyanheads/pubchem-mcp-server",
    installNote: "requires Node.js (npx) on PATH",
    source: "github.com/cyanheads/pubchem-mcp-server",
  },
  {
    type: "remote",
    id: "elicit",
    label: "Elicit",
    discipline: "all fields",
    description:
      "Semantic search over 138M+ papers, systematic reviews, and evidence reports — official Elicit connector, sign in with your Elicit account",
    url: "https://elicit.com/api/mcp",
    auth: "oauth",
    source: "elicit.com (official, docs.elicit.com)",
  },
  {
    type: "remote",
    id: "deepwiki",
    label: "DeepWiki",
    discipline: "all fields",
    description:
      "Ask architecture and API usage questions against public GitHub repositories (e.g. phono3py, pymatgen, LAMMPS, SciPy)",
    url: "https://mcp.deepwiki.com/mcp",
    auth: "none",
    installNote: "remote · no login · do not send unpublished structures",
    source: "mcp.deepwiki.com (official)",
  },
  {
    type: "remote",
    id: "huggingface",
    label: "Hugging Face",
    discipline: "all fields",
    description:
      "Search models, datasets, papers, and Spaces on Hugging Face Hub — official connector, sign in with your HF account",
    url: "https://huggingface.co/mcp",
    auth: "oauth",
    installNote: "remote · OAuth · requires access to huggingface.co",
    source: "huggingface.co/mcp (official)",
  },
];

/** Resolve a console script that sits next to the managed python interpreter
 *  (unix: `<env>/bin/<script>`; Windows: `<env>/Scripts/<script>.exe`). */
function scriptBeside(python: string, bin: string): string {
  const sep = python.includes("\\") ? "\\" : "/";
  const dir = python.slice(0, python.lastIndexOf(sep));
  const exe = python.toLowerCase().endsWith(".exe") ? ".exe" : "";
  return `${dir}${sep}${bin}${exe}`;
}

function mergeEnvironment(
  c: LocalScienceConnector | NpxScienceConnector,
  apiKey?: string,
): Record<string, string> | undefined {
  const env: Record<string, string> = { ...(c.env ?? {}) };
  if (c.apiKeyEnv && apiKey && apiKey.trim()) {
    env[c.apiKeyEnv] = apiKey.trim();
  }
  return Object.keys(env).length > 0 ? env : undefined;
}

/** MCP config for a connector. `python` (the managed interpreter path) applies
 *  to PyPI `local` connectors; `npx` runs via the host's Node.js toolchain;
 *  `remote` points at the vendor's URL (with OAuth via `startMcpOAuth` when needed). */
export function connectorConfig(
  c: ScienceConnector,
  python?: string,
  apiKey?: string,
): McpConfig {
  if (c.type === "remote") {
    return { type: "remote", url: c.url, enabled: true, codemode: false };
  }
  const command =
    c.type === "npx"
      ? ["npx", "-y", c.pkg, ...(c.args ?? [])]
      : c.bin
        ? [scriptBeside(python ?? "", c.bin), ...(c.args ?? [])]
        : [python ?? "", "-m", c.module ?? "", ...(c.args ?? [])];
  const config: McpConfig = { type: "local", command, enabled: true, codemode: false };
  const environment = mergeEnvironment(c, apiKey);
  if (environment) {
    config.environment = environment;
  }
  return config;
}
