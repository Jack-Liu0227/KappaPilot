---
description: Run or compose a simple, reproducible 4-stage 300 K thermal inverse-design and experimental planning workflow using existing skills.
---

Use thermal-conductivity-research and workflow-composer for this research goal:

$ARGUMENTS

Keep the workflow as simple and linear as possible (prefer 4 sequential stages rather than complex branching or nested loops):
1. `thermal.design` (`code` Python node or bounded CLI step): run `crystal-generation` (`--num-samples <= 2`, `--max-new-tokens 800`, using local known-structure deduplication; fall back to `ag-chalcogenide-thermal/precomputed/design_demo/` only if labeled `precomputed_demo` when generation is unavailable).
2. `thermal.simulate` (`code` Python node): loop inside Python over valid candidates to run `structure-optimization` (`relax-structure`), optionally `phase-stability` (`evaluate-ehull`), `phonon-analysis` (`calculate-phonon --supercell 2 2 2`), `thermal-conductivity` (`predict-conductivity --method both --temperature 300`), and `thermal-screening` (`rank-candidates` schema_version 1). Keep `thermal-conductivity` (`calculate-transport`, MatterSim + Phono3py BTE) separate and invoke only when explicitly requested on a dynamically stable candidate.
3. `thermal.experiment` (`experiment-planner` agent): draft and `synthesis-planning check-plan` a testable preparation and XRD/LFA/Hall validation plan with explicit `published`/`analogue`/`proposed`/`unresolved` parameter bases.
4. `thermal.report` (`data-analyst` agent): save `report.md` and present relaxed CIF (`relaxed.cif`), phonon `dispersion.png`, conductivity table/plot (`comparison.csv`, `transport_summary.png`), and `report.md` inline via `present_artifact(display="inline")`.

Validate with `workflow_validate` and reuse existing workspace evidence and approvals.
