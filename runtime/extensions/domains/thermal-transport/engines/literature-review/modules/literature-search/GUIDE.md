---
name: literature-search
description: Find papers by topic, author or arXiv ID; import, select and export a source-linked paper catalog for scientific evidence discovery.
metadata:
  version: "2.1"
---

# Literature discovery and catalogs

Use search-papers with query, sources and limit, or search-by-author with an author. Available adapters are arXiv, Semantic Scholar and configured Tavily, plus Crossref and DataCite for DOI-linked literature discovery without an API key. Tavily web/news results remain web evidence. Preserve stable IDs, queries, access limits and source failures. Do not infer full-text methods from metadata.

Use `--offset` with Crossref alone for bounded follow-up pages. For materials, search formula, chemical name, and sourced mineral or structure-family terms as separate queries. A related-material hit needs composition and phase verification before use as evidence for the target material.

Use the configured OpenCode agent to plan searches. The separate plan-search operation is disabled. Catalog selection, import, filtering and CSV operations can use existing local files. Pass actual returned papers.json paths to later tasks. Full-text reading belongs to paper-analysis. For thermal research, collect reported materials, composition/phase, 300 K conductivity definition and preparation sources; distinguish total and lattice conductivity.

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
