---
name: phonon-analysis
description: Calculate harmonic phonon dispersion with MatterSim forces and Phonopy finite displacements for a converged periodic crystal.
metadata:
  version: "2.1"
  extension: materials-atomistic
---

# Harmonic phonon checks

Use `materials.phonon` (registered under `materials-atomistic`) on a converged CIF with `supercell` (default `"2 2 2"`), `amplitude` (default `0.01` A), optional `relax-first`, and `device`. Emits `phonon_report` (`phonon/dispersion`), `dispersion_table` (`property/table`), and `relaxed_cif` (`structure/cif`) when `relax-first` is enabled.

Report actual `min_frequency_THz`, negative frequencies, and sampled q-path locations. Near-zero acoustic modes near Gamma require numerical sensitivity checks rather than a blind cutoff. Sampled harmonic dispersion does not establish all-wavevector or finite-temperature stability, and transport or domain recommendations require checking imaginary modes first.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run materials.phonon --inputs '{"input":"relaxed.cif","supercell":"2 2 2"}'` from the workspace root after approval.
