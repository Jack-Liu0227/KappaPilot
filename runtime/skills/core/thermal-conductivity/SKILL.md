---
name: thermal-conductivity
description: Predict 300 K ordered-crystal lattice thermal conductivity with AI4Kappa (predict-conductivity) and compute temperature-dependent MatterSim + Phono3py BTE RTA transport (calculate-transport) under one unified skill.
metadata:
  version: "2.2"
---

# Thermal conductivity predictions & transport

This skill owns both supported lattice thermal conductivity methods and keeps their applicability, prerequisites, and metrics strictly separate:

## Method 1: Fast 300 K screening (`predict-conductivity` — AI4Kappa)
- Run `predict-conductivity --input <relaxed.cif> --method both --temperature 300` for ordered periodic crystals at `300 K` only.
- Uses pinned CGCNN bulk/shear modulus checkpoints and `atom_init.json` to emit separate `kappa_p` and `kappa_mtp` estimates in `W/(m K)` (`thermal_conductivity.json`, CSV). Never average them or treat their spread as an error bar.
- These are ML model screening estimates, not BTE simulations or experimental measurements. Pair with `thermal-screening` (`rank-candidates`, schema v1) for 300 K target comparison.

## Method 2: Phonon BTE transport (`run-lattice-workflow`)
- Run `run-lattice-workflow --mode bte --input <cif> --temperature <K>` to prepare and compute one structure. Use `--mode phonons` to stop after evaluating harmonic dispersion and imaginary modes.
- The default BTE route uses finite-displacement MatterSim forces with Phono3py RTA. Pass `--relaxation <relaxation.json>` and `--phonons <phonon.json>` to reuse records that match the input geometry, checkpoint, and stability requirements. The workflow fills in missing preparation and checks for imaginary modes before solving transport.
- For compatible external force constants, pass `--force-constants <phono3py.yaml> <fc2.hdf5> <fc3.hdf5>` with the matching CIF. The solver checks stability on the BTE mesh and estimates mesh convergence. A single imported supercell does not establish supercell convergence.
- Each workflow call saves its own `summary.json` and evidence. Completed runs record the source, temperature, tensor `[xx, yy, zz, yz, xz, xy]`, and convergence status in `transport.json`, plus `transport_summary.csv` and `transport_summary.png`. The MatterSim route also saves its final `force_constants.npz`.
- The low-level `calculate-transport` operation accepts an already prepared structure and `--timeout-seconds` (1–86400, default `7200`). Distinguish force-field calculations, imported force constants, measurements, AI4Kappa predictions, and labeled precomputed examples.

See [model provenance and transport requirements](references/model.md) before preparing weights or citing methods.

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
