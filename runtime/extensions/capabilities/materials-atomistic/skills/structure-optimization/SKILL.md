---
name: structure-optimization
description: Validate periodic CIF inputs and use a pinned MatterSim potential for energies, forces, and fixed-cell or variable-cell structure relaxation.
metadata:
  version: "2.1"
  extension: materials-atomistic
---

# Structure checks and relaxation

Use `materials.structure` (registered under `materials-atomistic`):

- `mode="relax"`: perform MatterSim + ASE BFGS relaxation (`fmax`, `max-steps`, `relax-cell`, `pressure-gpa`, `device`). Emits two distinct typed artifacts: `relaxed_cif` (`structure/cif`) and `relaxation_report` (`energy/relaxation`).
- `mode="energy"`: compute single-point potential energy (eV, eV/atom) and atomic forces (eV/A).

Preserve original CIFs untouched. Default to `fmax=0.03` and `max-steps=500`; check `converged: true` before downstream property or hull calculations (reaching `max-steps` is not convergence). Model energies are machine-learning interatomic potential estimates, not DFT; compare energies only under identical model checkpoints and convergence settings.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run materials.structure --inputs '{"mode":"relax","input":"structures/cand.cif"}'` from the workspace root after approval.
