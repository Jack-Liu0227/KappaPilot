---
name: materials-novelty
description: Compare a generated CIF with literature, four material databases and generated peers, with explicit coverage and versioned structural evidence.
---

Run `check-novelty --manifest <path>` on both the original and relaxed generated CIF. The manifest identifies the candidate, structure, check stage, formula-matched sources and comparable CIFs with workspace paths and SHA-256 digests. The result records matcher settings, evidence and equivalent records. COD, Materials Project, OQMD, AFLOW and the literature survey must all be checked to qualify for the thermal workflow's shortlist.

Report the recorded search scope alongside the finding. A missing, truncated or unreadable source is incomplete coverage.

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
