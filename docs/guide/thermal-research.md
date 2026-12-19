# Run a thermal conductivity study

## Choose a task

In a KappaPilot conversation, set the material scope, temperature in K, and
maximum number of candidates. The default scope is Ag-based chalcogenides with
at most four elements at 300 K. Use the command palette or **Run a research
example in this conversation** to continue a study in the same transcript.
Choose **Follow system**, **English**, or **Simplified Chinese** in **Settings →
General** to set the language of the interface and new example requests.

| Research card | Intended output |
| --- | --- |
| Run inverse design & experiments (300 K) | Candidate generation, screening, and a checked experiment plan |
| Literature survey & conductivity analysis | Source-linked literature review, summary tables, and figures |
| Generate crystals & stability hull (Ehull) | Candidate CIFs, relaxed structures, and stability against competing phases |
| AI4Kappa 300 K lattice conductivity screening | Separate Kappa-P and Kappa-MTP estimates |
| Phonon spectrum & dynamical stability | Harmonic dispersion and imaginary-mode check |
| BTE lattice thermal conductivity | Phono3py RTA conductivity tensor and convergence evidence |
| Recommend experiments & check evidence | Unexecuted preparation and measurement proposals |

You can also use `/thermal-conductivity` for the research specialist or
`/thermal-workflow` to initialize a workflow. A model must be selected and the
agent runtime must be connected. The frontend-only preview cannot run a study.

![Current research session and task cards](../assets/kappapilot-research.webp)

## Choose a screening objective

Select **Low conductivity** or **High conductivity** in the starter. The optional
limit is inclusive. Leave it blank to rank without a cutoff. The workflow editor
also accepts the following target expressions in W/(m K).

| Research goal | Target | First eligible row |
| --- | --- | --- |
| Low lattice conductivity | `minimize` | Lowest Kappa-P |
| High lattice conductivity | `maximize` | Highest Kappa-P |
| Low with a ceiling | `minimize <= 1` | Lowest value at or below 1 |
| High with a floor | `maximize >= 100` | Highest value at or above 100 |
| Filter only | `>= 100` or `1..3` | Evidence tie-break within bounds |
| Match a specified value | `5 +/- 0.2` | Smallest absolute deviation within tolerance |

These numbers illustrate the syntax. Set limits for the intended application.
Both AI4Kappa workflows require 300 K. Kappa-MTP is a separate estimate.
For another temperature choose the BTE workflow and check convergence there.
For total conductivity provide a matching measurement or method.

## Supply inputs

Use a dedicated workspace for each study. Add actual CIFs, conductivity CSVs,
paper text, and source records where available. Keep raw files unchanged.
Record composition, phase, temperature, units, measurement or calculation
method, sample identity, and uncertainty. Separate total, lattice, and
electronic conductivity.

Use **AI4Kappa** to screen existing ordered workspace CIFs. The selector
checks a formula such as `SnSe` or `BAs`, a system such as `Ag-Te`, or
the built-in Ag family before applying the budget. The inverse-design workflow
can generate structures from an exact formula. For a family, prepare
`inputs/design_proposals.json` with the same target and temperature. Each
proposal needs a rationale and real evidence in the current workspace.
For example, replace the illustrative path below with a reviewed local source.

```json
{
  "temperature_K": 300,
  "target": "maximize",
  "proposals": [
    {
      "formula": "Ag2Se",
      "rationale": "Compare an ordered reference phase with the scoped candidates.",
      "evidence": ["inputs/baseline.md"]
    }
  ]
}
```

The **Include built-in Ag-chalcogenide demo data** option is off by default.
Enabling it stages fixtures in
the destination session workspace. They contain illustrative structures,
synthetic conductivity data, and synthetic evidence excerpts. They test the
workflow and artifact handling. They are not verified experimental results
or published full-text evidence. See the [example description](../../examples/ag-chalcogenide-thermal/README.md).

With the demo disabled, provide the necessary files or answer the agent's
request for missing inputs. Inputs outside the selected material scope must
not be substituted silently.

## Read the screening result

Under `results/thermal-conductivity/screening/`, inspect `comparison.csv`
and `screening.json` for the full checked comparison. The separate quick
screen writes to `results/ai4kappa-screening/screening/`. To change direction,
run the thermal-screening operation `rank-candidates` with the original
`--manifest <screening_input.json>`, a new `--target` and a separate
`--out-dir`. It rechecks evidence without repeating the simulations.

A successful calculation can yield `no_match`. Check unresolved rows on a
partial result. The inverse workflow records `experiment_candidates` in
`summary.json` after reviewing the sampled phonons. Optional BTE validation
applies to the first passing structure and requires a converged in-scope result.
Check phase stability separately before acting on a proposal. An empty selection
or demo produces no experimental recommendation. Keep controls, replicates,
uncertainty, phase evidence and lattice separation in the unexecuted plan.

## Review a workflow

Review the plan and inputs in the conversation's start dialog. When a node
needs a decision, the same conversation shows **Approve** and **Reject**.
Open **Tasks** in that conversation to see node states, inspect outputs, or
return to a pending approval. Select a node in the graph to inspect its results.
Drag the panel divider to adjust its width. The sidebar's **Tasks** board
groups work by conversation and links to calculation and workflow run records.

Choose **Edit workflow** to open the recorded graph in the editor. Choose
**Run from start** to review the previous inputs in the conversation and
start a new run. The new run starts at the first workflow nodes.

If the run fails, choose **Retry** in its details. The host keeps completed
results and retries the failed steps that are still eligible. If a step's
execution is uncertain, check its existing session before acknowledging the
interruption. The checkpoint is the workflow node. Choose **Resume** to
continue a paused run.

Use **Workflows** to edit reusable templates and send them to a conversation.
After a workflow completes, choose **Save as template** from its run details
to reuse that definition in the project.

![Thermal workflow editor](../assets/kappapilot-workflow.webp)

The host manages dependencies, approvals, run identity, retries, and receipts.
Keep separate output directories for candidate structures and repeated runs.
An interrupted or failed stage should retain its evidence and error state.

## Prepare calculations

Configure the model and tools as described in [connect tools](./connect-tools.md).
Use the desktop thermal environment setup when available. Scientific
dependencies, engines, and model weights are prepared separately from the
conversation model. Review downloads, licenses, storage, and compute needs
before approving preparation.

The released AI4Kappa estimator supports 300 K. For a study at another
temperature, any 300 K screening result must remain separately labeled.
Transport calculations need applicable engines and convergence evidence.
An unstable structure, imaginary phonons, or missing prerequisites can block
that stage.

For BTE, select a CIF and supply matching relaxation or phonon records when
available. To solve from existing force constants, provide the matching CIF,
Phono3py YAML, `fc2.hdf5`, and `fc3.hdf5`. A single imported supercell supports
a mesh check, while supercell convergence needs additional calculations.

## Inspect outputs

Open generated structures, tables, plots, scripts, and reports from the file
view or session. Check the actual input paths and hashes, model identity,
conditions, logs, failures, and references. Figures generated by the research
procedures use English labels.

Open `relaxed.cif` in the right panel to compare the crystal before and after
relaxation. The same view retains its orientation and zoom as you switch.
Expand **Cell, energy and force changes** to see the recorded values.

Treat these result classes separately:

- Experimental measurements, with source and measurement conditions.
- Learned estimates, with model applicability and uncertainty limits.
- Simulations, with engine, parameters, stability, and convergence checks.
- Proposed experiments, with published, analogue, proposed, and unresolved
  parameter classes. A proposal does not mean an experiment was performed.

Partial literature or novelty coverage must remain visible. A completed
workflow does not establish that a conductivity target was achieved. Accept a
recommendation only when its checked evidence supports it.
