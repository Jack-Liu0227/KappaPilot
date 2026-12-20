---
name: phonon-analysis
description: Calculate harmonic phonon dispersion with MatterSim forces and Phonopy finite displacements for a converged periodic crystal.
metadata:
  version: "2.1"
---

# Harmonic phonon checks

Use calculate-phonon with a converged --input CIF, --supercell and --amplitude. Defaults are 2 2 2 and 0.01 angstrom. Optional --relax-first performs a preliminary fixed-cell relaxation and rejects nonconvergence. It writes dispersion.png, dispersion.csv and phonon.json; frequencies are THz.

Report actual negative frequencies and sampled path locations. Near-zero modes require numerical sensitivity checks rather than a universal cutoff. The sampled harmonic dispersion does not establish all-wavevector, finite-temperature or thermodynamic stability and does not calculate conductivity. Phonons remain optional during initial screening, but the final materials report requires a checked analysis for each selected candidate; only candidates with no negative frequencies on the sampled path may be recommended. If none qualify or the environment cannot provide the analysis, make no final recommendation and keep the report partial.

See [model provenance and platform requirements](references/model.md) when preparing the environment or citing the method.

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
