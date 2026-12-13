---
name: structure-optimization
description: Validate periodic CIF inputs and use a pinned MatterSim potential for energies, forces and fixed-cell or variable-cell structure relaxation.
metadata:
  version: "2.1"
---

# Structure checks and relaxation

Use validate-cif for periodicity, positive volume, finite coordinates, ordered occupancy and coincident-site checks. Disorder requires an explicitly documented ordered model; do not silently choose species.

calculate-energy writes total eV, per-atom eV/atom and forces eV/angstrom. relax-structure writes relaxed.cif, relaxation.json and logs with actual convergence, force threshold, steps, cell setting, original and output hashes. Options are --input, --device, --fmax, --max-steps and --relax-cell. The host uses the selected skill's pinned MatterSim asset.

For thermal screening default to fmax=0.03 and max-steps=500; known structures use fixed cells, generated structures use variable-cell relaxation unless the research brief overrides this. Preserve original structures. A step limit is not convergence. Model energy is not DFT, and comparison across compositions needs compatible references before inferring thermodynamic stability.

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
