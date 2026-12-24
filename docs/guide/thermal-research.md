# Run a thermal conductivity study

## Choose a task

The Thermal transport panel highlights three workflows: full inverse design, batch literature review, and experimental feedback. Expand **Individual analyses** for the six focused calculations. Every thermal card (and its command palette entry) opens an editable workflow draft in the source conversation; nothing runs until you start it and approve the requested operations. The full design has four stages. Ordinary chat and general skill requests can call tools without creating a workflow.

The conversation itself shows the prepared steps, approvals, progress, failures and partial results for its own workflows. Expand a run in the chat to inspect it. Under **Preview output files**, select a file from a completed step to open it beside the conversation; planned files that have not been produced are not listed.

**Trajectory** shows that conversation's tool calls and recorded workflow events. Select a workflow event to open its run. On a desktop-width screen, clicking a file link in an answer opens or updates the conversation's right-hand preview without replacing the chat. With a file open, Workflows, Trajectory and Files use that same right-hand pane; returning to Conversation restores the file. On a phone, close the preview to return to the conversation.

Enable **Thermal transport** in **Skills → Project extensions**. The setting is local to the current workspace. In a KappaPilot conversation, set the material scope, temperature in K, and
maximum number of candidates. The default scope is Ag-based chalcogenides with
at most four elements at 300 K. Use the command palette or **Run a research
example in this conversation** to continue a study in the same transcript.
Choose **Follow system**, **English**, or **Simplified Chinese** in **Settings →
General** to set the language of the interface and new example requests.

| Research card | Intended output |
| --- | --- |
| Run inverse design & experiments (300 K) | Candidate generation, screening, and a checked experiment plan |
| Batch literature review | Search, read and export a cited literature review with explicit full-text coverage |
| Literature survey & conductivity analysis | Source-linked literature review, summary tables, and figures |
| Generate crystals & stability hull (Ehull) | Candidate CIFs, relaxed structures, and stability against competing phases |
| AI4Kappa 300 K lattice conductivity screening | Separate Kappa-P and Kappa-MTP estimates |
| Phonon spectrum & dynamical stability | Harmonic dispersion and imaginary-mode check |
| BTE lattice thermal conductivity | Phono3py RTA conductivity tensor and convergence evidence |
| Recommend experiments & check evidence | Unexecuted preparation and measurement proposals |
| Experimental feedback & active learning | Frozen round history, updated estimates and the next experiment batch |

The default welcome examples copy their input pack from the bundled `examples/` collection into the destination workspace without overwriting edited files. The default inverse-design study starts from a named public Ag₂Se CIF; relaxation and screening run again, not from replayed predictions. Clear the candidate path for a workspace search or de novo generation with an explicit composition. The review starts with a local bibliography and optionally searches online. Metadata does not count as full text.

Without a Materials Project connection, the two database-dependent examples offer a local table analysis or limited-reference hull, labeled as such. The feedback example uses synthetic measurements and produces a practice comparison only. Choose **Use my workspace inputs** in Parameters for a real experimental round; it still requires a verified screening and original lab records.

The standalone BTE example computes a diamond-silicon benchmark from its two-site CIF, including fresh displacement forces; it is not a silver-chalcogenide prediction. For another material, choose your workspace inputs and supply its CIF or matched Phono3py files. Low-symmetry structures can exceed the local calculation time budget.

You can also use `/thermal-conductivity` for the research specialist or
`/thermal-workflow` to initialize a workflow. A model must be selected and the
agent runtime must be connected. The frontend-only preview cannot run a study.

![Current research session and task cards](../assets/kappapilot-research.webp)

## Review a batch of papers

Open **Skills → Literature research → View tools**. Choose `thermal.review` for
the thermal evidence contract, or open the batch literature workflow. A Materials
Project connection is unnecessary. The general `core.review` indexes cited
passages across disciplines. Its `evidence.json` has a different schema and
cannot replace the thermal review's verified `Evidence.json`.

1. From the welcome screen, choose **Batch literature review**. Review the topic,
   public-search switch, per-source limit and report language before starting.
   Public search works without local files. To stay offline, turn search off and
   supply a workspace folder such as `inputs/papers/` or a `papers.json` catalog.
   Use a directory containing only source papers. The reader accepts PDF,
   DOCX, text, Markdown, HTML and XML. Provide transcripts for scans. Catalog
   records may use `content_file` relative to the catalog. Label abstract-only
   files with `"evidence": "abstract"`. Citations and abstracts without files
   remain background material. After approval, public intake searches Europe PMC,
   Crossref, arXiv and DataCite, and attempts open full texts. A DOI or abstract
   alone is not full-text evidence.
2. Set the topic, optional local path and report language (`zh` or `en`). Intake deduplicates
   by DOI or matching content, tracks unreadable pages and stores reusable
   text and analysis in `results/literature-review-cache/`. Keep this cache
   with the workspace. Adding more papers reuses unchanged extractions.
3. The literature specialist compares passages and writes `notes.json`.
   Publication reads the frozen intake without searching again and verifies
   exact quotes, text hashes and offsets. Check that
   interpretations follow from the quoted passages. The rule-based pass can
   miss complex tables, figures, ranges, OCR errors and unstated conditions.
   Review the unresolved rows before using a value.

Open the workflow output directory under `results/literature-review/`.
`Literature_Review.md`, DOCX and PDF contain the synthesis. The workbook
`Literature_Summary.xlsx`, materials and synthesis CSVs, `References.bib`,
mechanism and gap notes accompany `Evidence.json` and `review_receipt.json`.
A partial receipt lists unavailable exports or reading gaps. Document packages
are checked and prepared within the approved workflow step. If a download
fails, retry that step after resolving the reported package-index connection.

## Run one study from a batch

In **Skills → Workflow templates → Thermal transport**, open **Run inverse design & experiments (300 K)**.
To continue editing a saved project version, select its name under **My workflows**.
Set the scope, budget and objective, turn demo replay off, review the
workflow and start it. The four code nodes run the same study as the CLI.

To use the registered interface from the project root, point `SCIMESH_RESEARCH_DIR`
at the repository's absolute `runtime` directory or the deployed profile's
`research` directory. With an approved science interpreter, run

```sh
python "$SCIMESH_RESEARCH_DIR/core/research.py" run thermal.review --inputs '{"input":"inputs/papers","topic":"thermal conductivity","language":"en"}'
python "$SCIMESH_RESEARCH_DIR/core/research.py" run thermal.study --inputs '{"material-system":"Si","target":"maximize","candidate-source":"workspace","candidate-budget":2}'
```

For engine diagnostics from a prepared workspace, set `CORE` to
`$SCIMESH_RESEARCH_DIR/extensions/domains/thermal-transport/engines`. Use the
prepared science Python with the verified weights. For example, put papers in
`inputs/papers/` and ordered Si structures in `inputs/cifs/`, then run

```sh
STUDY="$CORE/thermal-conductivity-research/scripts/runtime.py"
python "$STUDY" doctor run-study --candidate-source workspace --json
python "$STUDY" run run-study --material-system Si --target maximize --candidate-source workspace --candidate-budget 2 --language en --out-dir results/si-high
python "$STUDY" run run-study --material-system Si --target minimize --candidate-source workspace --candidate-budget 2 --language en --out-dir results/si-low
```

For generation use `--candidate-source generate` with an exact formula or
supported design proposals. Specify `--literature-input` to select a paper
folder, catalog or verified review. The default reads `inputs/papers/` when
present. Use `--evidence-type calculated` to switch from measured references.
An explicit substitution such as `--substitute Se=Te` requires review input
and generation. Automatic mode prefers matching workspace CIFs, then falls
back to generation. Optional `--bte` requests additional transport checks.

Open `report.md` for the comparison, evidence and limits, `experiment-plan.md`
for unexecuted proposals and `study.json` for artifact identities. A study
with incomplete evidence returns exit code 3 and reports the gaps. A failed
stage returns 1. To resume an interrupted study, keep its inputs unchanged
and use `--stage screen`, `--stage plan` and `--stage report` in sequence from
the first unfinished step. Use a fresh directory for a different objective.

Inspect the original `raw_frequency_THz` column alongside `frequency_THz`.
Only isolated near-zero triplets at Gamma (absolute frequency at most
1e-5 THz) verified as rigid translations by mass-weighted projection are
zeroed for selection. All other negative modes remain disqualifying.
Passing a sampled path alone does not establish dynamical stability.

Open a relaxed CIF from the conversation to compare its original and final
structures in the right pane. The viewer checks both structures against the
relaxation record before showing energy or force changes. For a historical CIF
without a matching record, the viewer looks for an initial CIF by name (for example,
`cmcm_relaxed.cif` and `cmcm.cif`). A unique filename match is labeled as unverified;
if multiple files match, choose one. A manual reference is also available.
These comparisons show geometry only and do not certify a relaxation.

## From evidence to experiments

In **Run inverse design & experiments**, leave the demo off and enter the
workspace path to the review's `Evidence.json` in `literatureInput`. A folder
or catalog at this step runs direct extraction without the interpretation
stage. An empty field checks the default paper directory when present.

The template orders measured full-text lattice references at 300 K within
the requested scope. With several reports for the same formula, it orders
by the least favorable observation for the objective. Inspect phases and
orientations before interpreting that ordering. For a separate calculated
cohort select `calculated`. For a substitution hypothesis select `generate` and specify the substitution. A reference
is a starting formula. Each actual structure needs independent evaluation.

Read `experiment_matrix.json` in the screening directory. The conditional
matrix records the objective, structure, controls, measurement checks and
decision criteria. A matching formula only provides a lead to a preparation
passage. The planner checks applicability, proposes a route, records unresolved
values and checks the plan against the screening result. If the source changes,
rebuild the review and downstream steps. No candidate passing the checks means
an empty matrix and a gap report.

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

The literature-review workflow and the literature intake in a thermal study
check document dependencies when the approved step starts. The approval lists
the packages, isolated workspace environment and package-index connection.
When packages are missing, the step prepares
`.kappapilot/environments/documents/`, verifies imports, and continues with
that interpreter. Subsequent steps reuse the prepared environment. Installation
failures retain the earlier workflow outputs so the step can be retried.
The review receipt records the interpreter and package versions.

For direct CLI use, pass `--prepare-environment` to `run-study`,
`literature-review/scripts/runtime.py run build-review`, or
`runtime/core/research.py run thermal.review` to authorize this preparation.

Use a dedicated workspace for each study. Add actual CIFs, conductivity CSVs,
paper text, and source records where available. Keep raw files unchanged.
Record composition, phase, temperature, units, measurement or calculation
method, sample identity, and uncertainty. Separate total, lattice, and
electronic conductivity.

Use **AI4Kappa** to screen existing ordered workspace CIFs. The selector
checks a formula such as `SnSe` or `BAs`, a system such as `Ag-Te`, or
the built-in Ag family before applying the budget. The inverse-design workflow
can generate structures from an exact formula. For a family without linked literature, prepare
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

With the demo disabled, supply workspace paths in the draft: a CIF for phonons or BTE, a paper folder for an offline review, a plan and its evidence JSON for synthesis checks, or a filled measurement sheet and screening or previous round for feedback. Materials Project must be connected for the two cards marked MP MCP. Inputs outside the selected material scope must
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
tries the ranked stable structures until a converged result meets the target.
The phonon and relaxation records must identify the same potential checkpoint.
Recompute earlier phonon records that lack the checkpoint digest before
using them to support an experiment recommendation.
Check phase stability separately before acting on a proposal. An empty selection
or demo produces no experimental recommendation. Keep controls, replicates,
uncertainty, phase evidence and lattice separation in the unexecuted plan.

An empty live selection triggers one recovery round by default. Set
**Recovery rounds (0-2)** in the workflow, or `--recovery-rounds` on `run-study`.
The first recheck tightens the relaxation threshold from 0.03 to 0.01 eV/angstrom
and increases the phonon supercell from 2x2x2 to 3x3x3. A second optional
recheck uses 0.003 eV/angstrom and 4x4x4. Negative frequencies retain their
recorded values and continue to prevent an experiment recommendation.

Recovery can fill unused candidate budget from the chosen source. Workspace
mode uses additional local CIFs. Auto and generate modes can request new
CrystaLLM samples while excluding attempted structures. The total distinct
candidate count stays within **Candidate budget**. All approved candidates
within the prediction target receive phonon checks, including candidates
below the first three ranks.

Inspect `recovery.json` and `recovery/round-*/` beside the screening directory
for the retained round summaries, numerical settings, intake rejections and
stop reason. Resuming screening reuses verified completed rounds. If recovery
ends with an empty selection, the study delivers a partial report with reasons
and next actions. The run details display an incomplete-results message.

## Return measurements and choose the next batch

Start with a completed live screening. The inverse workflow writes
`measurements_template.csv` beside `screening.json`. For an earlier or
standalone screening use `prepare-feedback` with the verified phonon index
when applicable. Only shortlisted structures that pass the experiment checks
are available. Demo workflows have an empty measurement sheet.

**Copy the sheet** to an input file such as `inputs/round-1.csv`. Keep the
original sheet and every completed input unchanged. Preserve the columns
through `prior_W_mK`. Use UTF-8 CSV, one independent specimen per row.
Copy a candidate row when returning replicate specimens in the same round.

| Lab field | What to enter |
| --- | --- |
| `status` | `measured`, `failed`, `excluded`, or `pending` for an untouched row |
| `sample_id` | A new identifier for each independent specimen or failed attempt |
| `orientation` and `method` | A consistent orientation and the method used to obtain the lattice contribution |
| `value_W_mK` | Positive, finite measured lattice conductivity in W/(m K) at the recorded temperature |
| `uncertainty_W_mK` | Positive standard uncertainty in the same units, blank if unknown |
| `evidence_path` | Workspace-relative path to a separate raw record or failure log |
| `reason` | Required for failed and excluded trials. Leave both numeric fields blank for them |

Review sample identity, phase, uncertainty and the separation of electronic
and lattice contributions against the raw records. File checks verify identity
and consistency. The operator remains responsible for the physical meaning of
the submitted values. Never enter predictions or total conductivity as labels.

In **Experimental feedback & active learning** choose the filled sheet and
the initial `screening.json`. Set the next batch size and exploration weight.
In later rounds choose the last `round.json` and a separately filled copy of
`next_measurements.csv`. The workflow inherits the objective, temperature and
predictor. A fresh screening can replace the selection pool under matching
conditions. To replenish an exhausted pool, supply the previous round and the
new screening, leaving the measurements path blank. This records selection
only and preserves every prior observation.

For direct runs from the workspace, resolve the installed coordinator directory
and use the configured science interpreter. The same operations are available
through the six existing research tasks.

```sh
python <coordinator>/scripts/runtime.py run prepare-feedback --screening results/study/screening.json --out-dir results/intake
python <coordinator>/scripts/runtime.py run advance-round --screening results/study/screening.json --measurements inputs/round-1.csv --batch-size 2 --language en --out-dir results/round-1
python <coordinator>/scripts/runtime.py run advance-round --previous results/round-1/round.json --measurements inputs/round-2.csv --language en --out-dir results/round-2
```

### Read the learning results

- `history.csv` pairs each observation with the original estimate and the
  estimate frozen before that trial. `metrics.csv` reports per-round sample
  MAE for both, mean observed minus prior error and the best structure mean
  so far. A one-standard-uncertainty interval crossing a limit is flagged.
- `round.json` records the exact inputs, parent, model settings, training
  means and selection. The receipt and hashes bind earlier artifacts to
  each subsequent round. Keep these directories together in the workspace.
- `predictions.csv` includes updated estimates, log-scale uncertainty and
  exclusion reasons. `experiment_matrix.json` contains only selected plans.
  Verify each using `check-plan --round <round.json>` and the screening and
  phonon references in `next_pool`. `feedback_report.md` summarizes progress.

The original models stay fixed. A Gaussian process fits the log ratio of
the structure's mean measured conductivity to the original prediction.
The squared exponential kernel uses element fractions and the log baseline,
with length scales 0.5 and 1 respectively and log signal SD 0.5. For independent
replicates, noise uses the larger of the empirical standard error and propagated
standard uncertainty of the mean, divided by that mean. The log noise floor
is 0.01. Missing uncertainty uses a 0.25 relative noise assumption and remains
marked missing in the measurement record.

High and low objectives maximize the positive or negative log of the updated
central estimate plus an exploration weight times conditional log SD. A weight
of zero orders strictly by the goal. The default is 1. The batch reduces the
exploration bonus for similar structures after each pick without adding labels.
The estimate has no calibrated interval guarantee. Hard bounds apply to both
original and updated central estimates. Attempted structure hashes, failed
checks and demo data cannot re-enter the batch. If no eligible rows remain,
the workflow leaves the proposed experiment matrix empty.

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

Under **Skills → Skills** or **Skills → Tools**, choose **L3 Domain → Thermal transport** to browse planning and evidence, candidate and crystal design, conductivity screening, lattice transport, or experiments and feedback. Shared capabilities stay in L2 even when several domains use them. Choose the classification button in either list to preview that catalog's changes before saving.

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
