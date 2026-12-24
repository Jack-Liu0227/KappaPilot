---
name: research-report
description: Compose evidence-backed thermal research reports from checked screening, phonon, reflection, and preparation artifacts.
metadata:
  version: "2.2"
  extension: thermal-transport
---

# Research reporting and reflection

Use `thermal.report` (registered under `thermal-transport`) with checked `screening`, `phonons`, optional `reflection` (`decisions.json`), and `language` (`en` or `zh`). For general domain-agnostic receipt reporting, use `core.report` under `scientific-reporting`.

Keep prediction, simulation, and measurement labels distinct; keep `kappa_p` and `kappa_mtp` separate; surface incomplete coverage, soft phonon modes, and unexecuted proposal status honestly.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run thermal.report --inputs '{"screening":"screening.json","phonons":"phonon_index.json","language":"zh"}'` from the workspace root after approval.
