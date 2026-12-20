---
name: design-optimization
description: Screen alternatives under constraints and compare trade-offs across objectives.
metadata:
  version: "2.0"
  role: core
---

# Design and optimization

Define variables, allowed values, constraints, objective directions, units and operating conditions. For a supplied table use core.rank with a unique identifier, numeric objectives and optional closed bounds. Report excluded candidates, ties and the non-dominated set. Keep observed and predicted quantities distinct. Explain the trade-offs and state which candidates still need verification.

Generating new objects requires an enabled generator appropriate to the design space. Never label ranked rows as new discoveries. Use an installed extension when its prerequisites are met.

## Execution

Inspect the current project's enabled tools with workflow_list_capabilities or `python "$SCIMESH_RESEARCH_DIR/core/research.py" list`. Use registered input names and versions. For a single approved operation use `python "$SCIMESH_RESEARCH_DIR/core/research.py" run TOOL_ID --inputs JSON` from the project root with properly quoted JSON and relative paths. Review the returned result.json, summary and files before reporting completion. If inputs, dependencies or approval are missing, state the gap. Do not start unrelated stages.
