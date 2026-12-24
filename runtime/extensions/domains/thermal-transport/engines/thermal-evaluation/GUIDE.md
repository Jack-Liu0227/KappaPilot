---
name: thermal-evaluation
description: Evaluate traceable crystal structures and screen for high or low lattice thermal conductivity with objective, convergence, phonon and applicability checks.
metadata:
  version: "1.0"
  role: core
---

# Thermal evaluation

Internal modules include `phase-stability`, `phonon-analysis`, `structure-optimization`, `thermal-conductivity`, `thermal-screening`.
Read `modules/<name>/GUIDE.md` and resolve its scripts relative to that
module. Load only the modules needed for the current step.

For known CIFs start with the screening workflow. For proposed structures
preserve the design manifest and parent evidence. Use structure-optimization
for validation and relaxation, phase-stability for supported hull checks,
thermal-conductivity for applicable property calculations, and phonon-analysis
for dynamical evidence. Record model identity, failed checks, convergence,
temperature, direction, structure hash and units. Keep unperformed checks visible.

Use the shared thermal-screening operations through this skill's scripts/runtime.py
with the configured workspace Python. Inspect `doctor rank-candidates --json`
and `run rank-candidates --help` before running with the checked manifest.
Use `run check-results --help` for stage-specific validation. Keep each run
under a distinct results directory. Preserve the original evidence for replay.

For v1 use Kappa-P at 300 K and retain Kappa-MTP separately. For v2 use
converged transport at the requested temperature. Never treat total or electronic
conductivity as lattice conductivity. Use `minimize` or `maximize` with optional
inclusive bounds in W/(m K). Preserve all failures and near misses. Keep a
demo, a failed hard bound, unverified relaxation and missing or negative phonon
evidence out of the experimental shortlist. If none pass, report gaps.

Give synthesis-planning screening.json, the phonon index, the experiment
matrix and the original review when present. Let research-report assemble
the verified evidence and distinguish estimates from measurements.
