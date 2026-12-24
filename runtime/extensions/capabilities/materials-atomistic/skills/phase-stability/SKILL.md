---
name: phase-stability
description: Compare MatterSim-relaxed candidate and competing phases on a consistent energy or harmonic free-energy convex hull, or compute Mode B energy_above_hull directly from a single CIF using Materials Project competing phases.
metadata:
  version: "2.1"
  extension: materials-atomistic
---

# Phase stability and convex hull

Use `materials.stability` (registered under `materials-atomistic`):

- `mode="ehull"`: Mode B single-CIF `energy_above_hull_eV_per_atom` over Materials Project competing phases (`--mp-phases` exported from `materials-project` MCP `fetch_full_material_data` across chemical subsystems, including elemental endpoints) evaluated under the identical MatterSim checkpoint alongside MP DFT `energy_above_hull` benchmarks. Emits `stability_report` (`thermo/hull`) and `competing_phases` (`property/table`).
- `mode="hull"`: static 0 K convex hull from a pre-relaxed phase `manifest`.
- `mode="free_energy_hull"`: adds harmonic vibrational free energies at specified temperature and pressure; unstable harmonic references leave the assessment unresolved.

Never mix DFT and MatterSim raw energies on the same convex hull.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run materials.stability --inputs '{"mode":"ehull","input":"relaxed.cif","mp-phases":"mp_phases.json"}'` from the workspace root after approval.
