---
name: phase-stability
description: Compare MatterSim-relaxed candidate and competing phases on a consistent energy or harmonic free-energy convex hull, or compute Mode B energy_above_hull directly from a single CIF using Materials Project competing phases.
---

Run `evaluate-ehull --input <candidate.cif> [--mp-phases <phases.json>]` for single-CIF phase stability (`energy_above_hull_eV_per_atom`, decomposition, `phase_hull.png`, and `stability.json`) in Mode B: prefer passing competing phases and elemental endpoints fetched via the `materials-project` MCP server (`--mp-phases <phases.json>` exported from `fetch_full_material_data` across each chemical subsystem), or query Materials Project with `MP_API_KEY` (`<phase-stability>/.env`, workspace `.env`, or process env) and evaluate all structures under the same local `mattersim-v1.0.0-1M.pth` energy reference alongside MP DFT `energy_above_hull` benchmarks. Do not mix DFT and MatterSim raw energies on the same hull.

Run `calculate-hull --manifest <path>` for pre-relaxed artifact manifests (`stability.json`), or `calculate-free-energy-hull` to add harmonic vibrational free energies at a specified temperature and pressure. An unstable harmonic reference or incomplete reference set leaves the stability assessment unresolved.

## Workbench integration

Discover this skill's actual path and available operations in
`references/runtime.json`. The MatScope host tool is not included.
Use the existing OpenCode agent, approved command execution, and hybrid workflow
host. From the workspace root, invoke `<python> <skill>/scripts/runtime.py
doctor <operation> --json`, then `run <operation> <arguments>` only after the
doctor succeeds. Missing packages or models block computation. Never install
dependencies, download assets, or switch to a remote service automatically.

Use `.venv/Scripts/python.exe` on Windows and `.venv/bin/python` on macOS/Linux
for scientific operations. Standard-library operations can run their operation
script with the available Python interpreter directly. Keep input paths inside
the active workspace and pass a distinct `--out-dir results/<run>/<stage>`.
Preserve result.json, execution.json when present, logs, hashes, and failures.
The existing workflow host owns scheduling, approval, retries, and run identity;
optional thermal checkpoints are artifact records, not another scheduler.

Reasoning uses the configured OpenCode model. Upstream operations requiring a
separate chat provider or Google embedding are excluded from this integration.
Use the available literature specialist for interpretation and search planning.
Model weights are not bundled; verify their source terms and pinned hashes
before an approved preparation action. An upstream reference to a bundled model
does not mean its weights are present in this workbench. All results must distinguish
measurements, model estimates, transport simulations, and proposals.
