---
name: thermal-conductivity-research
description: Coordinate reproducible thermal conductivity research from actual crystal structures or transport datasets, including evidence search, method selection, approved computation, convergence checks and reporting.
---

# Thermal conductivity research

Use this workflow for KappaPilot thermal transport studies. Keep the current workspace, approval policy and configured model providers. Discover available skills, specialists, engines and compute before choosing a method.

1. Define the material, structure or dataset paths, temperature range, direction or conductivity tensor, requested lattice/electronic/total contribution, and units. Preserve actual source files and candidate IDs. A composition alone is insufficient for a structure calculation.
2. Audit cell, species, occupancies, dimensionality, stability and source provenance. Use materials-data for inspection and literature-researcher for cited evidence when delegation is available. Record missing prerequisites before calculation.
3. Choose only methods supported by the installed environment and the physical question. Distinguish phonon BTE, molecular dynamics, empirical or machine-learned predictions and measurements. Record engine/version, potential, force constants, supercell, q mesh, tolerances, sampling duration, seeds and normalization as applicable.
4. Have materials-simulation run bounded calculations only with validated structures, configured resources and required approval. Do not silently install engines, create remote connections, substitute structures or fabricate results. Preserve raw logs and failed runs; submitted jobs are not completed results.
5. Validate stability and convergence. Preserve tensor components and temperature/direction labels. Use W/(m K) for three-dimensional conductivity. For two-dimensional systems state the thickness convention; do not compare differently normalized results without conversion evidence.
6. Analyze actual completed results using data-analyst. Produce reproducible plots, traceable tables and a report under `workflows/thermal-conductivity/`. Compare literature only at matched conditions and separate computed, measured and estimated values.

Return actual artifact paths, methods, effective parameters, units, evidence, limitations and unresolved jobs. Missing software or inputs produce a blocked handoff and an unexecuted plan. Use workflow-composer when the user requests an editable DAG; generation alone does not authorize execution.

## Full research cycle

Use the built-in `inverse-design` workflow or compose an equivalent DAG from
the current capability catalog. The thermal-conductivity specialist owns property
applicability and checked predictions, while the primary owns coordination.
Initialize material system, target, temperature, contribution, direction, candidate
budget and approved compute scope before any calculation.

1. Collect data and literature in independent output directories. Use
   materials-search, literature-search and paper-analysis when installed. Preserve
   full-text access, actual passages, phase identifiers, source paths and hashes.
2. Evaluate known-material baselines using thermal-conductivity only where its
   preflight and physical applicability pass. AI4Kappa estimates ordered periodic
   crystals at 300 K. Kappa-P and Kappa-MTP remain separate estimates.
3. Have materials-designer consume the baseline and evidence for bounded
   crystal-generation or documented transformations. Save actual candidate CIFs,
   seeds, parent IDs and validation. A formula alone is not a generated structure.
   materials-novelty records search coverage, not proof of universal novelty.
4. Use structure-optimization for checked relaxation, then phonon-analysis and
   phase-stability for supported checks. Preserve rejected structures, model
   identity, convergence, reference coverage and unperformed checks.
5. Use thermal-conductivity for supported prediction or transport. MatterSim
   forces with Phono3py BTE RTA are model-based simulations. Report tensor,
   temperature, imaginary modes and mesh/supercell convergence; do not label them
   as DFT. A submitted or unconverged run is not a successful calculation.
6. Use thermal-screening for supported 300 K lattice comparisons. Keep candidate
   IDs stable, retain failures, and report point-target tolerances, unknowns and
   out-of-range alternatives. A nearest estimate is not measured target success.
7. Have experiment-planner use synthesis-planning with source-linked parameters,
   controls, equipment, phase identification, thermal measurements and decision
   criteria. Generated candidates require conditional analogue or hypothesis
   routes. Check exact evidence passages before accepting published parameters.
8. Read actual outputs and use available research-report operations for final
   delivery. Separate measured values, estimates, simulations and proposals.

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
