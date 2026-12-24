---
name: thermal-conductivity
description: Predict 300 K ordered-crystal lattice thermal conductivity with AI4Kappa and compute temperature-dependent MatterSim + Phono3py BTE RTA transport under explicit applicability gates.
metadata:
  version: "2.2"
  extension: thermal-transport
---

# Thermal conductivity predictions & transport

This skill owns the thermal-transport property methods in `thermal-transport` and keeps their applicability, prerequisites, and metrics strictly separate:

1. **Fast 300 K screening (`thermal.predict` — AI4Kappa)**: ordered periodic crystals at `300 K` only. Reports `kappa_p` and `kappa_mtp` separately in `W/(m K)`; never average them or treat their spread as an error bar.
2. **Phonon BTE transport (`thermal.transport` — Phono3py RTA)**: requires a converged structure (`materials.structure`) and harmonic stability check (`materials.phonon` with no imaginary modes on the sampled path) before solving transport at the requested temperature. Reports `[xx, yy, zz, yz, xz, xy]` tensor, force source, and mesh convergence.

Distinguish ML screening estimates, BTE calculations, imported force constants, and experimental measurements.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run thermal.predict --inputs '{"input":"relaxed.cif","temperature":300,"method":"both"}'` or `thermal.transport` after approval.
