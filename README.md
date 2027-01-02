<div align="center">

![KappaPilot](./docs/assets/banner.svg)

# KappaPilot

**Local-first, extensible research agent for macOS, Windows & Linux.**

Review papers, model data, compare designs and plan experiments in one workspace.
Thermal transport is the first bundled domain extension.

**English** · [简体中文](./README.zh-CN.md)

[Get started](#get-started) · [Three-tier management](#three-tier-management) · [Research workflow](#research-workflow) · [Usage guides](./docs/README.md)

</div>

## Current project

KappaPilot combines a Tauri desktop application, an OpenCode agent runtime, and
an authenticated browser gateway. The interface supports English and Simplified
Chinese. Bring your own model provider, compatible endpoint, or local model
server; configure research tools through MCP and skills.

**Workflows** lists the current project's saved workflows and the templates from enabled packages.
**Skills** lists [six research skills](./runtime/skills/core), standalone tools and custom specialists.
See [Three-tier management](#three-tier-management) for how skills, tools, capability packs and vertical domains are organized and governed.
Select a tool to run it independently, prepare a chat request or use it as a workflow step.
The [research interface](./runtime/skills/README.md#research-tools-and-extensions)
provides eleven general operations and five reusable workflows. The longest
workflow profiles and models data, predicts an independent candidate pool, screens
under constraints, prepares a controlled experiment and writes a report. Return
observations separately after running experiments.

Enable **Thermal transport** in a project for twelve specialist tools and the
existing thermal workflows. A folder of papers or the thermal batch review's
`Evidence.json` can supply sources for inverse design. Disabling the extension
leaves general tools, saved results and other projects intact. You can run
the general workflows without installing a domain model or setting up its Python
environment. The workspace or host Python still needs the dependencies of the
operations you choose. Example data requires an explicit selection.

The thermal research entry points cover literature and crystal-data review,
dataset analysis, candidate screening, structure generation, simulation checks,
and experimental proposals. An editable workflow connects these stages. The
bundled example focuses on Ag-based chalcogenides with at most four elements.
Choose an exact formula, chemical system or the example family. Select low or
high lattice conductivity and optionally set a ceiling or floor. The 300 K
templates accept targets such as `minimize <= 1` and `maximize >= 100` in
W/(m K). Demo replay is opt-in and excluded from experiment recommendations.
After experiments, copy `measurements_template.csv` to a new input file.
**Experimental feedback & active learning** checks lab records, fits a
residual model, preserves prediction history and proposes the next batch.
Use the last `round.json` and a filled copy of `next_measurements.csv` to continue.
See the [thermal research guide](./docs/guide/thermal-research.md).

This is research software under active development. A saved workflow does not
mean its calculations have run. Scientific operations need actual inputs, an
applicable method, and a prepared environment. Missing evidence and unavailable
calculations remain explicit gaps.

This project references <https://github.com/ai4s-research/open-science>; see
[Upstream references](#upstream-references) and [LICENSE](./LICENSE) for
attribution details.

## Interface

These screenshots were captured from the current application using an isolated
local gateway. They show research setup and configuration with no provider
credentials or completed research results.

![KappaPilot research session with thermal conductivity starters and study scope](./docs/assets/kappapilot-research.webp)

![Editable thermal conductivity workflow in KappaPilot](./docs/assets/kappapilot-workflow.webp)

![Workspace file explorer and interactive 3D crystal structure preview in KappaPilot](./docs/assets/kappapilot-files-crystal.webp)

<details>
<summary>Workflow library, tasks board, skills, model configuration, and phone layout</summary>

![KappaPilot built-in thermal research workflow library](./docs/assets/kappapilot-workflows-library.webp)

![KappaPilot cross-conversation tasks board](./docs/assets/kappapilot-tasks.webp)

![KappaPilot scientific skills and specialists](./docs/assets/kappapilot-skills.webp)

![KappaPilot model provider configuration](./docs/assets/kappapilot-models.webp)

<img src="./docs/assets/kappapilot-mobile.webp" width="360" alt="KappaPilot research session in a phone-width browser viewport">

</details>

## Three-tier management

KappaPilot organizes skills, tools, and workflow extensions into three explicit tiers so general research capabilities stay separate from swappable domain packs:

| Tier | Scope | Bundled packages |
| --- | --- | --- |
| **L1 Core Layer** (`core`) | Domain-agnostic planning, literature, modeling, optimization, experiment design, and reporting | 6 core skills (`research-planning`, `literature-research`, `data-modeling`, `design-optimization`, `experiment-design`, `scientific-reporting`), 11 `core.*` tools, 5 reusable workflows |
| **L2 Capability Layer** (`capability`) | Shared scientific and infrastructure packs reusable across domains | `literature-deep` (deep retrieval & publication review templates), `materials-atomistic` (crystal relaxation & phonon toolkit), `research-infra` (remote compute & workflow composition skills), `synthesis-core` (synthesis planning & checks) |
| **L3 Domain Layer** (`domain`) | Per-project vertical domain extensions with optional research-area subdivisions (`catalogSections`) | `thermal-transport` (12 specialist tools, 9 templates, requires `materials-atomistic` and `synthesis-core`; 5 areas: study planning & evidence, candidate & crystal design, conductivity screening, phonons & lattice transport, experiments & feedback) |

In **Skills → Classification**:

- **Separate catalogs, shared filters:** Manage skills and tools independently. Both lists start with all entries and share the same layer (`L1` / `L2` / `L3`) and source filters.
- **Subdivide only L3:** L1 and L2 entries only need a layer. L3 entries select an owning vertical domain and, optionally, one of that domain's research areas; entries without a section stay under **Domain-wide**.
- **Synchronized matrix & JSON preview:** Table edits and JSON preview reflect the same filtered rows (including unsaved edits), with bulk editing and an affected-domain preview before saving workspace overrides.
- **Per-project isolation:** Enabling or disabling an L3 domain pack writes only to the current project (`.kappapilot/research-extensions.json`), leaving L1/L2 capabilities, saved results, and other projects intact.

## Research workflow

| Entry point | Work performed | Evidence required |
| --- | --- | --- |
| Full thermal research | Run design, simulation, experiment checks and reporting | Material system, target, temperature, candidate and compute budgets |
| Literature and data review | Find papers and crystal records, compare reported conductivity | Source identifiers, retrieved passages, actual structure files |
| Analyze thermal data | Audit units and contributions; generate tables, figures, and a report | User data or explicitly labeled synthetic demo data |
| Screen candidates | Estimate conductivity and compare candidates within model limits | Valid CIFs, applicable model, verified model files |
| Design materials | Generate bounded candidates and check novelty coverage | Parent structures, generation settings, seeds, source coverage |
| Simulation and validation | Check relaxation, phonons, stability, and transport prerequisites | Configured engine, convergence evidence, stability checks |
| Experimental proposal | Draft and audit preparation and measurement plans | Published evidence, source offsets, explicit proposed parameters |

Start with a home-screen research card, `/thermal-conductivity`, or
`/thermal-workflow`. Review and start the generated workflow in the
conversation. The sidebar's **Tasks** board shows work across conversations,
and **Workflows** holds reusable templates. The host manages dependencies,
approvals, retries, and run records. Skills provide scientific procedures.

The default scope is Ag-based chalcogenides at 300 K with a small candidate
budget. The [bundled example](./examples/ag-chalcogenide-thermal/README.md)
contains illustrative CIFs, a synthetic conductivity CSV, and synthetic evidence
fixtures. Use it to exercise the workflow and file handling. It is not a source
of experimental findings.

Scientific checks preserve several distinctions:

- Total, lattice, and electronic thermal conductivity remain separate, with
  temperature, phase, direction, method, units, and uncertainty recorded.
- The released AI4Kappa estimator supports 300 K. A result from that model must
  not be presented as a prediction at another requested temperature.
- Generated candidates require structural and stability checks. Imaginary
  phonons or missing convergence evidence can block transport calculations.
- Model estimates, transport simulations, measurements, and unexecuted
  experimental proposals have different evidence requirements.
- Incomplete literature or novelty coverage stays visible in the report.

## Get started

1. Build and launch KappaPilot using the development commands below.
2. Open **Settings** and configure a model provider or compatible endpoint.
   Select an enabled model for research sessions.
3. Select a workspace or project. Add your CIFs, datasets, and paper evidence,
   or enable the built-in example for a trial run.
4. Enable the connectors needed for your sources. Review each connector's
   package, credentials, and data access before enabling it.
5. Pick a research card, set the scope, and inspect the plan and approval
   requests. Open generated files and receipts before accepting a conclusion.

For calculations, use the thermal environment setup offered by the desktop
research cards. Developer checks are also available:

```bash
python scripts/dev/setup-thermal-env.py --check
python scripts/dev/fetch-science-models.py --check
```

Run preparation after reviewing the required dependencies, model sources,
licenses, downloads, and compute requirements. Model weights are not included
in the source repository. A model connection alone does not prepare the science
environment.

## Models and research tools

**Settings** manages built-in provider adapters, custom OpenAI-compatible or
Anthropic-compatible endpoints, enabled models, and reasoning options. The
endpoint editor supports form and JSON views. Local model servers require a
reachable compatible endpoint and an explicit model ID.

Curated MCP connectors include literature search, OpenAlex, Materials Project,
Zotero, Docling, PubChem, DeepWiki, and Hugging Face. Availability depends on the
connector's runtime, credentials, network access, and service terms. Custom
local and remote MCP servers are also supported.

Scientific skills are bundled and discovered through the skill catalog.
Project and user skills can extend them; specialists can restrict models,
skills, and connectors. See [connect your tools](./docs/guide/connect-tools.md)
and the [skill layout](./runtime/skills/README.md).

## Desktop and browser access

The desktop application provides native file dialogs, local kernels, and
platform integration. The gateway serves the same React interface to desktop
and phone browsers, with authentication and workspace-scoped requests. Controls
that require unavailable native capabilities are hidden in browser mode.

`osd` is the terminal client and headless server. After building its binary and
staging runtime resources, start an isolated local instance with:

```bash
osd server --workspace /absolute/path/to/study --state-dir /absolute/path/to/state --resources /absolute/path/to/resources
```

Open the local URL printed by the server and sign in with its gateway token.
Keep the default loopback binding unless you intend to configure network access.
A headless instance has its own state and provider configuration. See the
[remote access guide](./docs/guide/remote-access.md) for authentication and
access modes.

Run and provenance recording differs by client: a headless host maintains
workspace Git snapshots, while desktop-driven provenance and run-index writes
require the corresponding client path. Check actual outputs before assuming
that a headless run has the same receipt files.

## Development

Prerequisites are Node.js 20 or later, pnpm 9, a Rust toolchain, and the
[Tauri 2 platform prerequisites](https://v2.tauri.app/start/prerequisites/).
Python scientific dependencies are prepared separately.

From this checkout:

```bash
pnpm install
pnpm setup:dev
pnpm dev
```

Other development modes:

```bash
# Gateway, agent runtime, and browser client
pnpm dev:web

# Frontend preview only, without an agent runtime
pnpm dev:ui

# Build the frontend and bundled ACP server
pnpm build

# Package the desktop application for the current platform
pnpm --filter @ai4s/desktop tauri build
```

Setup fetches pinned sidecars and skill packs when needed. The OpenCode version
is pinned in `OPENCODE_VERSION`. The pure Vite preview cannot execute research
sessions.

Validate changes with:

```bash
pnpm brand:check
pnpm typecheck
pnpm lint
pnpm test
cargo test -p osd-core
```

Run `pnpm brand:sync --name "New Name"` to update `brand.json` and synchronize
product text and packaging in one command. Use `pnpm brand:check --name "New Name"`
to preview the affected files, or `pnpm brand:assets` to regenerate icons from checked-in artwork.
Bundle ID `com.kappapilot.app`, `@ai4s/*` packages, `osd`, and persisted runtime
identifiers remain stable. Upstream source URLs and third-party copyright
notices identify their original authors.

## Safety and data handling

Workspace files and local history stay on the host by default. A model or
remote connector receives the content required by the selected operation;
local-first does not mean that a remote model runs offline.

Command execution, dependency installation, file deletion, and remote
connections require approval by default. API keys belong in the OS credential
store and must not be included in workspace files, Git history, provenance,
reports, screenshots, or exports. New session workspaces are local Git
repositories; the application does not configure a remote or push them.

Review numerical results, citations, structure validity, and convergence
before using a report for research decisions. Current automated checks do not
establish experimental validity, native parity on every operating system, or
successful unattended execution of an entire real-model research workflow.

## Repository

| Path | Responsibility |
| --- | --- |
| `apps/desktop/` | React interface, Tauri shell, native commands, packaging |
| `packages/sdk/` | OpenCodeClient, workflow client, agent protocol adapters |
| `packages/shared/` | Shared domain types and product name |
| `crates/osd-core/` | Workspace, runtime, gateway, workflow and evidence services |
| `crates/osd-cli/` | `osd` headless server and terminal client |
| `runtime/agent-profile/` | Research specialists and commands |
| `runtime/skills/` | Scientific and document skills with source notices |
| `runtime/extensions/` | L2 capability packs and L3 vertical domain extensions |
| `runtime/computer/`, `native/` | Computer-use host and platform providers |
| `examples/ag-chalcogenide-thermal/` | Synthetic thermal workflow fixtures |
| `scripts/` | Setup, branding, verification and release tooling |

See the [usage guides](./docs/README.md) for setup, research, and remote access.
Internal specifications, RFCs, historical material, and progress records stay
local and are not required to use or build the application.

## Upstream references

- This project references <https://github.com/ai4s-research/open-science>.
- Bundled scientific and office skills include
  [ai4s-skills](https://github.com/ai4s-research/ai4s-skills) and
  [anthropics/skills](https://github.com/anthropics/skills); thermal research
  skills and crystal viewer components include MIT-licensed adaptations from
  [MatScope](https://github.com/crjia111/MatScope). See [LICENSE](./LICENSE)
  and [runtime/skills/README.md](./runtime/skills/README.md) for details and
  original notices.
