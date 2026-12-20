---
description: Coordinate low or high lattice conductivity design, screening and evidence-linked experiment planning.
---

Use thermal-conductivity-research for the following request.

$ARGUMENTS

Resolve the contribution, material scope, temperature, direction, budget and
objective. Translate low or high lattice conductivity into `minimize` or
`maximize` with any stated bounds. Collect baseline records and prepare
evidence-backed formula proposals before starting the editable workflow.
For a batch review, use literature-review and pass its Evidence.json through
literatureInput. A folder triggers direct intake without specialist interpretation.
Use the current inverse-design starter or run the coordinator's `run-study`
operation after approval. Its stages design, screen, plan and report share
one new output directory. For custom graphs read the coordinator's
`modules/workflow-composer/GUIDE.md` and use workflow_validate.

1. Use materials-design within the approved budget. Supply an exact formula, scoped CIFs or
   `inputs/design_proposals.json`. Keep identifiers, source files and hashes.
2. Use thermal-evaluation to check relaxation, model provenance, rank-candidates, sampled phonons and
   available phase evidence. Use AI4Kappa only at 300 K. At other temperatures
   use separately converged transport at the requested conditions. Record gaps.
3. Give experiment-planner the verified selection, target and evidence. Check
   unexecuted plans with synthesis-planning. When no candidates qualify, report
   the gap. Demo data is opt-in and cannot justify a preparation proposal.
4. Deliver the comparison, checked plans, limitations and next measurements
   under `results/thermal-conductivity/`. Present available outputs inline.
5. When lab results arrive, use the experimental-feedback workflow. Check
   independently recorded measurements, failures, sample IDs and the frozen
   screening or previous round. Return the next conditional batch and a blank
   measurement sheet. Do not create a measurement from a prediction.
