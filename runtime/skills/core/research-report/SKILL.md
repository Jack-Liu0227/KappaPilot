---
name: research-report
description: Compose reports from checked material screening, preparation and reflection artifacts, or synthesize an explicitly selected paper catalog with source-linked citations.
metadata:
  role: core
  version: "2.2"
---

# Research reporting and reflection

Internal modules include `large-file`, `publication-figures`, `stats-integrity`, `traceability-review`.
Read `modules/<name>/GUIDE.md` and resolve its scripts relative to that
module. Load only the modules needed for the current step.

For thermal research, use `compose-research-report --screening <screening.json>`.
Supply `--language en|zh` for the user's report language. Pass `--literature`
with checked search-stage summaries and `--literature-review` with the checked
review when available. For the legacy prediction route pass the checked
`--phonons` index and optional `--reflection`. Pass optional `--plans` with
checked preparation files and `--experiment-requested` only when the user
requests the experimental section.

Use five body sections: research objective and key findings; research basis
and methods; results and evidence quality; material recommendations and
validation plan; limitations and next steps. Follow with references. Aim for
about 1,500 Chinese characters of prose, normally at most 2,000, excluding
tables, figures, references and supplements. Use comparable brevity in English;
shorten partial reports rather than padding them. Preserve required evidence
even when a complex study needs more space.

Use one candidate comparison table and at most three evidence-supported figures
in the body. Report prediction, simulation and measurement labels, conditions,
target deviation, sampled negative modes, phase stability and convergence.
Keep Kappa-P and Kappa-MTP separate. Retain key methods and convergence criteria
in the body; put detailed structure, parameter, candidate and preparation records
in the checked `supplementary.md` attachment. Keep logs and hashes in the
internal evidence chain. Do not repeat numerical tables in prose or generate
unsupported mechanism explanations. Experimental proposals are optional and
unexecuted; summarize route basis, measurements, controls and acceptance criteria.

Publish the report, supplement, paired relaxed CIF and Pymatgen JSON and checked
figures through `delivery_files`. Use the checked ranking and report-level
status. Report no validated recommendation when the evidence does not support
one. Report completion and target achievement are separate. Use tables for
single temperatures and describe the limits of the sampled phonon path.

For another formal research report, publish an authored Markdown draft with
`publish-report --input <draft.md>`. Organize the draft as objective, key
findings, topic-specific evidence, limitations, and references. Keep working
paths, operation names, execution diagnostics and process reflection in
workspace records. Use `--status partial` when evidence is missing.
Repeat `--attachment` for checked files named in the draft under
`structures/` or `figures/`, and `--evidence` for supporting workspace files.
Use report-relative attachment links and cite external sources. Both report
paths publish UTF-8 `report.md` and write `evidence_chain.json` and the
delivery manifest in `report.json`. Present only checked `delivery_files`.
Use `--bundle` when requested, or `publish-report --report-json <report.json>`
to package a previous delivery. Report ZIPs contain only the public files.

Reflection JSON contains items with observation, action and evidence references {path,sha256}. Keep only observations supported by actual artifacts; interpretive causes remain hypotheses. The data-analyst owns report/reflection production. The primary reviews lessons before updating shared memory. This output is not the independent reviewer report.

Replay the full input manifest and any recorded override before ranking.
Describe the objective, bounds, temperature, method and evidence gaps. Include
checked preparation proposals only for experiment-eligible candidates. Keep
generated alternatives and out-of-window values exploratory. Empty shortlists
require an explicit explanation and no substitute recommendation.

The evidence chain retains the original structure, generation provenance and
relaxation evidence. Missing checks or unresolved requested preparation
conditions produce a partial report with explicit incomplete reasons. Put all
evidence gaps, unavailable calculations, range deviations, and process issues
under the dedicated `Limitations and next steps` section rather than repeating failure wording
in the summary or recommendation sections. A completed materials report
must state the sampled imaginary-frequency count and locations for every
selected candidate. Read the phonon dispersion CSV. Report negative frequencies
and their q-path locations under `Limitations and next steps`; require a sensitivity rerun when
negative modes are close to zero, without imposing a universal cutoff. A sampled
harmonic dispersion does not establish all-wavevector, finite-temperature or
thermodynamic stability. Final recommendations may include only candidates with
zero negative frequencies in the supplied sampled dispersion. Keep candidates
with negative or missing phonon results in a downgraded research-lead section.
If formal criteria are not yet met, retain the best supported candidates as
exploratory possible materials and state their evidence level. For the legacy
workflow, a missing reflection or missing required phonon evidence still makes
the report partial; describe those items under `Limitations`.

The phonon index schema is `{"schema_version":1,"analyses":[{"candidate_id":"...","artifact":{"path":".../phonon.json","sha256":"..."}}]}`.
The phonon result must identify its input structure, `dispersion.csv` and
`dispersion.png` by path and SHA-256. The input hash must match the selected
candidate's relaxed structure.

For literature-only work use literature-review and its build-review operation.
For a linked inverse-design run, compose-research-report resolves the recorded
search summary and review from the screening manifest. Include the original
review and experiment matrix as separate deliverables. Preserve unresolved
conditions, failed source checks and incomplete coverage in the limitations.

## Workbench integration

Discover this skill's actual path and available operations in
`references/runtime.json`. The MatScope host tool is not included.
Use the existing OpenCode agent, approved command execution, and hybrid workflow
host. From the workspace root, invoke `<python> <skill>/scripts/runtime.py
doctor <operation> --json`, then `run <operation> <arguments>` only after the
doctor succeeds. Missing packages or models block computation. Never install
dependencies, download assets, or switch to a remote service automatically.

Use `.venv/Scripts/python.exe` on Windows and `.venv/bin/python` on macOS/Linux
for scientific operations. Standard-library operations can run their operation
script with the available Python interpreter directly. Keep input paths inside
the active workspace and pass a distinct `--out-dir results/<run>/<stage>`.
Preserve result.json, execution.json when present, logs, hashes, and failures.
The existing workflow host owns scheduling, approval, retries, and run identity;
optional thermal checkpoints are artifact records, not another scheduler.

Reasoning uses the configured OpenCode model. Upstream operations requiring a
separate chat provider or Google embedding are excluded from this integration.
Use the available literature specialist for interpretation and search planning.
Model weights are not bundled; verify their source terms and pinned hashes
before an approved preparation action. An upstream reference to a bundled model
does not mean its weights are present in this workbench. All results must distinguish
measurements, model estimates, transport simulations, and proposals.
