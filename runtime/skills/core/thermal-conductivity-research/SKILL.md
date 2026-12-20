---
name: thermal-conductivity-research
description: Coordinate end-to-end low or high lattice thermal conductivity design, from scope and evidence through verified candidates, experiment planning, reporting, experimental feedback and multi-round active learning.
metadata:
  role: core
  version: "3.0"
---

# Thermal conductivity research

Internal modules include `computer-use`, `modal-run`, `osd-agents`, `remote-compute`, `workflow-composer`.
Read `modules/<name>/GUIDE.md` and resolve its scripts relative to that
module. Load only the modules needed for the current step.

For an approved 300 K lattice study, run the current inverse-design starter
or invoke the coordinator from the workspace with the prepared science Python.

```sh
python <skill>/scripts/runtime.py doctor run-study --json
python <skill>/scripts/runtime.py run run-study --material-system Si --target maximize --candidate-budget 2 --candidate-source auto --out-dir results/si-high
```

Use a fresh output directory. Set `--target minimize` to reverse the direction.
Pass `--literature-input` for a verified Evidence.json or direct batch extraction
(default folder `inputs/papers/` when present). Automatic intake prefers matching
CIFs in the workspace. Use `--candidate-source generate` for explicit generation
and optional `--substitute Se=Te` with a review. Select `--evidence-type calculated`
only for a calculated cohort. Use `--language en` for English. Optional `--bte`
requests extra transport calculations. Preserve the same inputs across separate
`--stage design`, `screen`, `plan` and `report` calls. Exit 3 signals partial
evidence. Read study.json, experiment-plan.md and report.md before answering.
A failed stage or unverified experiment must remain visible.

Use this single entry point for integrated thermal research. For a focused
calculation or standalone evidence check, call the corresponding specialist
directly. Preserve the current workspace, approval policy and configured models.

Record material scope, contribution (lattice, electronic or total), temperature,
tensor direction, pressure, dimensions, units and budget. Resolve the optimization
objective separately from crystal direction. Use `minimize` for low κL and
`maximize` for high κL. Optional limits are inclusive. Use the target contract
in `thermal-screening`. Do not guess a target from a temperature or budget.
For a total or electronic target, collect matching measurements or choose a
supported method before ranking. Keep 2D thickness conventions explicit.

## Full research cycle

Use the built-in `inverse-design` workflow or compose an equivalent DAG from
the current capability catalog. The thermal-conductivity specialist owns property
applicability and checked predictions, while the primary owns coordination.
Initialize material system, target, temperature, contribution, direction, candidate
budget and approved compute scope before any calculation.

1. Use literature-review for batches. For an interpreted review, run the
   batch workflow first and supply its Evidence.json to inverse design. For
   direct extraction, set literatureInput to a folder or catalog. Turn off
   demo mode. Verify the receipt and preserve paper IDs and offsets. Use
   materials-search, literature-search and paper-analysis when installed. Preserve
   full-text access, actual passages, phase identifiers, source paths and hashes.
2. Evaluate known-material baselines using thermal-conductivity only where its
   preflight and physical applicability pass. AI4Kappa estimates ordered periodic
   crystals at 300 K. Kappa-P and Kappa-MTP remain separate estimates.
3. Have materials-designer use materials-design to consume the baseline and evidence for bounded
   crystal-generation or documented transformations. Save actual candidate CIFs,
   seeds, parent IDs and validation. A formula alone is insufficient for simulation.
   For a family without a review, prepare `inputs/design_proposals.json` before generation. Record
   `target`, `temperature_K` and a `proposals` array of `formula`, `rationale`
   and nonempty `evidence` arrays of workspace paths or hashed references.
   Compare to a matched baseline. For low κL test evidence for enhanced scattering
   or low group velocities. For high κL test evidence for high velocities and
   long lifetimes. Treat each mechanism as a hypothesis requiring validation.
   An exact user formula is its own input. Existing CIF screening needs no generator.
   materials-novelty records search coverage, not proof of universal novelty.
4. Use structure-optimization for checked relaxation, then phonon-analysis and
   phase-stability for supported checks. Preserve rejected structures, model
   identity, convergence, reference coverage and unperformed checks.
5. Use thermal-conductivity for supported prediction or transport. MatterSim
   forces with Phono3py BTE RTA are model-based simulations. Report tensor,
   temperature, imaginary modes and mesh/supercell convergence; do not label them
   as DFT. A submitted or unconverged run is not a successful calculation.
6. Use thermal-evaluation to rank the full pool with thermal-screening. For v1 use 300 K
   Kappa-P. For v2 use converged transport at the specified temperature.
   Keep IDs, failed checks and near misses. Never promote a demo, a missed hard
   bound or a failed phonon check. With zero eligible candidates, deliver a
   gap report and the next discriminating calculation.
7. Have experiment-planner use synthesis-planning with source-linked parameters,
   controls, equipment, phase identification, thermal measurements and decision
   criteria. Generated candidates require conditional analogue or hypothesis
   routes. Check exact evidence passages before accepting published parameters.
8. Read actual outputs and use available research-report operations for final
   delivery. Separate measured values, estimates, simulations and proposals.
   Link candidate IDs, source and relaxed hashes, target, method and unexecuted
   preparation plans. With new measurements, preserve the previous round,
   reconcile sample IDs and conditions, retain negative results, and re-rank
   comparable data under a new run ID. Do not replace predictions with measurements.

## Experimental feedback and active learning

Use the experimental-feedback workflow or this coordinator's scripts/runtime.py
for an explicit new round. Keep the raw files, previous round and original
predictions unchanged. Only observed lattice conductivity can be a label.
The approved workspace and configured science Python apply to every step.

1. Use the live screening/measurements_template.csv or run `prepare-feedback
   --screening <screening.json> --out-dir results/intake`. For a standalone
   model screening supply --phonons when the index is elsewhere. Copy the CSV
   to a fresh input file. A demonstration or empty matrix has no eligible rows.
2. Fill status, sample_id, orientation, method, value_W_mK, uncertainty_W_mK
   and evidence_path from laboratory records. Keep one row per independent
   specimen and leave unknown uncertainty empty. Preserve the locked fields.
   Mark failures and exclusions with reason and evidence, leaving values blank.
   Keep pending records pending. Never manufacture data to start a round.
3. Run `advance-round --screening <screening.json> --measurements <filled.csv>
   --batch-size 1 --exploration 1 --out-dir results/round-1`. Use --previous
   with the last round.json instead of --screening on subsequent rounds. Use
   a copy of next_measurements.csv and a unique output directory each time.
   Use --next-screening with a new, comparable screened pool when needed.
   An exhausted pool permits a selection-only step without new measurements.
4. Inspect history.csv, metrics.csv, predictions.csv, round.json and
   feedback_report.md. Explain the baseline, pre-measurement error and model
   uncertainty separately. The residual Gaussian process is a fixed-prior
   selection aid, with no empirical interval coverage guarantee. The original
   models remain frozen. Check applicability, phase, orientation and raw data.
5. Use the new experiment_matrix.json for conditional plans. Preserve selection,
   feedback_round and orientation. Use synthesis-planning check-plan with
   --round, --screening and the recorded --phonons when present. With an empty
   batch deliver the identified gaps. Never execute experiments automatically.

Resolve installed skill paths and operations at runtime. MatScope's
run_science_skill tool and fixed thermal executor are not included. Use the
existing approved OpenCode commands or workflow code nodes. Optional checkpoints
under results/research/<run-id>/ use thermal-screening init-workflow, update-task
and inspect-workflow. They record hashes and dependency signatures; the existing
workflow host retains scheduling and approvals. Inspect running jobs and changed
inputs before reusing a stage. Never resubmit a live calculation blindly.

The curated source pack has no model weights or automatic installers. Scientific
operations need a verified workspace .venv and prepared model assets. Missing
capabilities produce a bounded plan and explicit gaps. The client receives
workspace artifacts on desktop and Gateway, including phone-width views, without
requiring a native viewer, local dialog or client-side kernel.

To initialize only the brief and expected artifact directories, invoke this
skill's scripts/init_research.py from the workspace with --run-id,
--material-system and --target. Optional --temperature defaults to 300 and
--candidate-budget defaults to 10. Read its returned paths. It creates pending
stage records without research or calculation; repeating the same brief preserves
existing stage artifacts. A different brief requires a new run ID.

The host treats partial or blocked expert handoffs as a stop for dependent nodes.
When an assignment only asks for a capability audit, a completed audit can record
missing compute without claiming computation. A calculation assignment with
missing inputs remains blocked. The primary can reuse completed branches and
revise the DAG for a plan-only synthesis. Do not mark a failed scientific stage
complete just to unlock downstream recommendation or experiments.
