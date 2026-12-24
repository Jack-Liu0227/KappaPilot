---
name: synthesis-planning
description: Prepare and check evidence-linked synthesis and validation proposals for existing or generated materials, distinguishing published routes, analogous routes, and hypotheses.
metadata:
  version: "2.1"
  extension: synthesis-core
---

# Preparation and validation proposals

Use `synthesis.plan` (registered under `synthesis-core`):

- `mode="template"`: draft a conditional, unexecuted preparation-plan template (`candidate-id`, `origin`: `database` or `generated`) marking unresolved facility, control, and validation constraints explicitly.
- `mode="check"`: verify a proposed `plan` JSON against traced `evidence` JSON (and optional `screening` and `phonons` evidence). Keeps published parameters separate from analogous routes and proposed screening ranges.

Never claim a generated candidate has been synthesized or that novelty is established without explicit verification. Missing controls, replicates, validation checks, or uncertainty keep `checked-plan.json` in `partial` status.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run synthesis.plan --inputs '{"mode":"check","plan":"plan.json","evidence":"evidence.json"}'` from the workspace root after approval.
