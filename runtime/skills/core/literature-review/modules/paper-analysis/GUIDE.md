---
name: paper-analysis
description: Download, extract and read specified scientific papers, locate source passages and optionally analyze accessible evidence with a configured compatible model.
metadata:
  version: "2.1"
---

# Paper reading and evidence

Use download-paper with a public URL or `--doi` to look up an open copy. Extract-text accepts local papers or a catalog and writes text plus papers.json. For downloaded PDFs and article XML, pass `--expected-doi` and `--expected-title` when available to check paper identity. Require full text with --require-fulltext when needed. Batch text paths are the returned content_file values.

read-segment takes input, start and length and returns next_start; find-in-text takes input and term and returns literal offsets. Offsets count Unicode characters. These local operations do not need a remote chat service. The separate analyze-paper operation is disabled; the current OpenCode agent reads the extracted evidence directly.

Keep abstract, excerpt and full-text evidence distinct. Check truncation and per-paper failures. For preparation parameters, preserve the actual passage, paper ID, URL, content_file and offsets; do not infer numerical methods from an abstract.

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
