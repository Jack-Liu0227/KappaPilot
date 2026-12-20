# runtime/skills

Scientific skills, layered:

```text
skills/
  core/      # six first-party skills, each with private modules
  external/  # third-party skill packs, fetched by script — git-ignored
```

Core skills are bundled as the `skills-core/` app resource and deployed next to
the external pack on every sidecar start; directories without a `SKILL.md` are
skipped.

Custom skills are separate from these bundled sources:

| Scope | Location | Management |
| --- | --- | --- |
| Project | `<workspace>/skills/<name>/SKILL.md` | Edit the project files |
| Project fallback | `<workspace>/.agents/skills/<name>/SKILL.md` | Edit the project files |
| User | `~/.agents/skills/<name>/SKILL.md` | Edit the user's global files |
| Installed in the app | `<app-data>/runtime/agent/skills/user/<name>/SKILL.md` | Skills page installer |
| Bundled | `<app-data>/runtime/agent/skills/<name>/SKILL.md` | Replaced from app resources on startup |

The installer reserves bundled names and preserves the `user/` tree during
upgrades. A project copy or a home `.agents/skills` copy can override a bundled
skill by directory name. The page labels the effective file as `project`,
`user`, or `built-in`. Use Advanced to filter by source, inspect the complete
catalog and configure specialist access. Search covers the full catalog.

Invoke a loaded skill with `/<directory-name> <request>` in chat. The SDK merges
the skill IDs into the slash-command catalog and attaches the chosen skill to
the prompt. A same-named command takes precedence over a skill. The model can
also choose a skill from its description; set `disable-model-invocation: true`
in its YAML frontmatter to require explicit invocation. The Markdown body is
the instructions, and relative helper paths resolve from its skill directory.

Specialists are agents with their own instructions, model selection, and skill
and connector restrictions. The page lists and edits them separately from skill
files. Desktop installation can promote skills from an installation session to
the app's private `user/` tree; gateway installation stays workspace-scoped.

## Default pack: ai4s-skills (bundled into the installer)

The default scientific skills come from
[ai4s-research/ai4s-skills](https://github.com/ai4s-research/ai4s-skills)
(research-explorer, literature-survey, experiment-suite, paper-writer,
integrity-auditor, mindmap-render, ai4s-agent).

How they ship, end to end:

1. `scripts/dev/fetch-skills.sh` (run locally and in CI) downloads the pack at a
   pinned commit into `external/ai4s-skills/`.
2. `tauri.conf.json` bundles that directory as an app resource (`resources/skills/`).
3. On every sidecar start, `runtime.rs::deploy_bundled_skills` syncs the pack into
   the app-private profile's skill directory
   (`<app-data>/runtime/agent/skills/`, or `<state-dir>/runtime/agent/skills/`
   for an isolated server). Bundled skill directories are replaced on app
   upgrade. The trusted plugin loads skills in this order: `<workspace>/skills/`,
   `<workspace>/.agents/skills/`, `~/.agents/skills/`, then this private profile.
   The first skill with a given directory name wins. The app config disables
   `opencode.config.skill` and `opencode.config.compatibility` to prevent their
   later scans from overriding this order.
   Each root accepts `<name>/SKILL.md`; loose Markdown files are ignored. Listing is
   scoped to the active workspace through the SDK's directory option.

The application owns `runtime/agent/agent.json` under its data or state directory.
The project's `.agents/agent.json` requires `schemaVersion: 1` and accepts only
`model`, per-agent `model`/`variant` overrides under `agent`, and a `connectors`
allowlist. It cannot define MCP processes, plugins, credentials, or permissions.
MCP servers must first be configured globally in application Settings; a project
can only restrict that set. Project roles and commands live in `.agents/agents/`
and `.agents/commands/` and are also loaded by the trusted plugin.

To bump the pack version, update `AI4S_SKILLS_COMMIT` in `fetch-skills.sh`.

## Office pack: Anthropic document skills (bundled into the installer)

The docx / pdf / pptx / xlsx skills come from Anthropic's open-source
[anthropics/skills](https://github.com/anthropics/skills) repo (Apache-2.0;
each skill directory keeps its own `LICENSE.txt`). Same pipeline as above:
`fetch-skills.sh` pins them into `external/anthropic-skills/`, bundled as the
`skills-office/` app resource, deployed by `deploy_bundled_skills`. Bump via
`ANTHROPIC_SKILLS_COMMIT` in `fetch-skills.sh`.

## Browser skill: official agent-browser core guide

`scripts/dev/fetch-agent-browser.sh` fetches both the pinned sidecar and the
official `skill-data/core` directory from the same agent-browser tag. The build
adds only a small KappaPilot MCP/lifecycle adapter, bundles the result
as `skills-agent-browser/`, and deploys it as `kappapilot-browser`. This keeps
the browser workflow version-matched without copying an upstream guide into git.
While the connector is configured, the runtime hides the unrelated legacy
`browser-control` user skill so OpenCode cannot select the wrong transport.

## Third-party skills

Do **not** enable large third-party collections (e.g. ~148 K-Dense skills) by
default. Use curated install, enable by domain, and always surface each skill's
license, dependencies, and risk.

Each skill directory must contain a `SKILL.md`.

## Thermal research routing

The core directory contains exactly six registered skills. Each has a
`metadata.role` of `core`. The UI registry in `ResearchSkills.tsx` maps these
IDs to related operations, with availability taken from the live catalog.
Add a specialized operation under an existing task when possible. Keep the
runtime scripts, input contracts, tests and provenance checks with the tool.

| Entry point | Responsibility | Main handoff |
| --- | --- | --- |
| `thermal-conductivity-research` | Coordinate the study, experimental feedback and active learning | Run brief, measurement sheet and frozen rounds |
| `literature-review` | Read, deduplicate, compare and cite a batch | Evidence.json, review receipt and reports |
| `materials-design` | Prioritize formulas and obtain structures | Design proposals and candidate manifest |
| `thermal-evaluation` | Validate, simulate and rank high or low conductivity | Screening, phonons and experimental eligibility |
| `synthesis-planning` | Check conditional routes and controls | Candidate-specific checked plans |
| `research-report` | Revalidate evidence and explain limitations | Final report and evidence chain |

The only registration files are `core/<task>/SKILL.md`. Specialized operations
live in `core/<task>/modules/<module>/`. Read the module's `GUIDE.md` and call
its scripts relative to that directory. Module names are internal and have no
slash commands. Add new operations to the relevant owner. Extend the registry
and test discovery, deployment and evidence handoffs when introducing a task.
Advanced shows the full installed catalog, including third-party and user skills.

The research coordinator opens the current four-stage starter for review.
The desktop and command line both use `run-study`. Old saved workflows are
preserved. Open a fresh starter to use the current paths and stage contracts.

## MatScope thermal research integration

The curated source integration uses
[MatScope 50840c3](https://github.com/crjia111/MatScope/tree/50840c3fa7e6b994e6cfa3444aa1f350d985db50/runtime/skills).
`matscope-source.json` records the pinned commit, upstream Git blobs and adapted
SHA-256 hashes. `MATSCOPE-LICENSE.txt` retains the upstream MIT notice; the
CrystaLLM and CGCNN subdirectories retain their own notices. Model weights are
excluded, including the CrystaLLM Git LFS pointer. Their source terms and hashes
must be checked during an approved preparation action.
Adapted source hashes normalize CRLF to LF for Windows checkouts; upstream Git
blob verification remains byte-exact.
Every integrated skill also carries LICENSE.txt so the notice travels with the
existing core-skill resource bundle.

| Research stage | Integrated operations | Acceptance gate |
| --- | --- | --- |
| Data and literature | materials-search, literature-search, paper-analysis | Real records, structure hashes, cited passages and explicit source coverage |
| Baseline and candidates | thermal-conductivity, crystal-generation, materials-novelty | Applicable method, actual CIFs, stable IDs, parents, seeds and novelty coverage |
| Simulation and checks | structure-optimization, phonon-analysis, phase-stability | Verified environment, model identity, relaxation, reference coverage and convergence |
| Target recommendation | thermal-screening | Compatible units and conditions, failures retained, estimates separated from measurements |
| Experimental proposals | synthesis-planning | Published/analogue/proposed/unresolved parameter bases and actual evidence passages |
| Delivery | research-report | Checked source artifacts, conditional proposals and explicit limitations |

The sources are bundled through the existing `skills-core/` resource and deployed
through the existing skill catalog. MatScope's fixed thermal host executor and run_science_skill
tool are excluded. The existing OpenCode SDK, hybrid workflow host, model policy,
workspace boundaries, approvals and both scheduling engines keep their ownership.
Upstream independent chat operations are disabled; the configured OpenCode agent
performs interpretation and planning. Google embedding operations are disabled
until a provider-independent embedding connector exists. literature-knowledge
remains an instructions-only capability for now.

The `/thermal-workflow` command coordinates the research. The editable
`inverse-design` template has four nodes for candidate intake or design,
simulation and ranking, experiment planning, and reporting. The ten pending
stages in the optional research manifest track evidence at finer granularity.
The two representations share the objective and budget.

The 300 K templates use `minimize` or `maximize` with optional limits.
For a different temperature use converged transport at that temperature.
Workspace evidence is the default. A demonstration replays only matching
fixture inputs and cannot populate a live shortlist. See the
[thermal research guide](../../docs/guide/thermal-research.md) for examples.

For an artifact-only initialization, run the discovered
`thermal-conductivity-research/scripts/init_research.py --run-id <id>
--material-system <system> --target <question>` from the active workspace.
It creates a versioned brief and pending stage manifest under
`results/research/<id>/`. It performs no research, installation, model download or
calculation. Repeating an identical brief preserves existing artifacts; a changed
brief requires a new ID. Optional thermal-screening checkpoints verify artifact
hashes and upstream signatures before reuse. They do not schedule work.

Verification and maintenance use `python scripts/dev/sync-matscope-skills.py`
and `python scripts/dev/test_matscope_skills.py`. Refresh sources with
`sync-matscope-skills.py --refresh` only when changing the integration intentionally;
downloads must match pinned blobs and adapted hashes before any files are written.
Source refresh and application startup never install scientific dependencies.
The installer build matrix verifies source hashes and offline contracts with
Python 3.12 before packaging on Windows, macOS and Linux.

Prepare weights explicitly with `python scripts/dev/fetch-science-models.py`.
This downloads the pinned AI4Kappa bulk/shear checkpoints and atom features into `thermal-evaluation/modules/thermal-conductivity/models/`, MatterSim into both
`thermal-evaluation/modules/structure-optimization/models/` and
`thermal-evaluation/modules/phonon-analysis/models/`, and the official
CrystaLLM v1 Small checkpoint into `materials-design/modules/crystal-generation/models/`. The thermal
transport and phase-stability operations reuse the structure-optimization copy.
The downloader checks SHA-256 before placing a file, validates the official
CrystaLLM archive checksum, and records receipts in
`.cache/science-models/download-receipts.json`. If the official transfer fails, the pinned MatScope mirror must pass the same checkpoint SHA-256. Downloaded model directories are
Git-ignored. No Python environment, ML dependency or simulation is installed or
executed. Use `python scripts/dev/fetch-science-models.py --check` for a read-only
verification of all six asset locations.

The remaining enablement sequence is environment preparation, model provenance
review, a small real-material validation, then supported transport convergence and
experimental proposal review. Validate against actual reference data before any
accuracy claim. CPU/GPU scientific execution and native smoke tests on all three
platforms require those prepared environments; an offline contract test does not
establish scientific accuracy or platform compatibility. Gateway clients use host
execution and ordinary workspace artifacts, with no client-side kernel or native
dialog requirement.
