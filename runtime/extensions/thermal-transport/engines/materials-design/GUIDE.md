---
name: materials-design
description: Select literature-backed formulas or explicit substitutions and generate or retrieve traceable candidate structures for high or low lattice thermal conductivity.
metadata:
  version: "1.0"
  role: core
---

# Materials design

Internal modules include `crystal-generation`, `materials-novelty`, `materials-research`, `materials-search`.
Read `modules/<name>/GUIDE.md` and resolve its scripts relative to that
module. Load only the modules needed for the current step.

Start with a material scope, property, temperature, objective, candidate budget
and available evidence. Use the workspace science Python and resolve the
installed skill path. Preserve user choices and approval limits.

```sh
python <skill>/scripts/runtime.py doctor prepare-design --json
python <skill>/scripts/runtime.py run prepare-design --review results/review/Evidence.json --material-system "Ag-based chalcogenides" --target "minimize <= 1" --temperature 300 --candidate-budget 3 --out-dir results/design
```

For high conductivity set a target such as `maximize >= 100` in W/(m K).
The operation verifies the review and original source hashes. It groups
comparable reference observations by formula, temperature and evidence class.
The least favorable reported point for each formula is a conservative seed
ordering. Inspect phase, direction, defects and method before interpreting it.
Measured references are the default. Select --evidence-type calculated for a
separate computational cohort. Use --substitute Se=Te only for an explicitly
intended substitution hypothesis. No measured value transfers to a new compound.

Inspect design_proposals.json. Missing evidence returns a gap. Use independent
user-specified formulas or ordered workspace CIFs when available. Treat bounds
on the baseline as context and apply final eligibility to the actual candidate.
Preserve rationale, parent structures, hashes, transformations, generation
settings and rejected samples. Check valence, composition, site occupancy,
geometry and phase feasibility. Use crystal-generation, materials-search and
materials-novelty only as needed. Never claim novelty from a missing match.

Hand the resulting CIFs and manifest to thermal-evaluation. Use the inverse-design
workflow for automated review intake, generation and evaluation at 300 K.
