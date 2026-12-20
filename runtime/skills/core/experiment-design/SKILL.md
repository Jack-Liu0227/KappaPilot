---
name: experiment-design
description: Plan controls and replicates, prepare recording sheets and verify feedback.
metadata:
  version: "2.0"
  role: core
---

# Experiment design

Use core.experiment to propose a comparison with a separate control, matched conditions, a measurement unit and independent replicates. Review feasibility, confounders, randomization, uncertainty and stopping criteria. Return the protocol and blank sheet for human review. Planning does not authorize execution.

Use core.feedback only for a supplied sheet and source files. Check sample identifiers, conditions, units, replicate completeness, provenance and prior rounds. Keep failed trials visible. Record which observations support the next decision. For detailed protocols and measurement design, inspect relevant guides under modules/.

## Execution

Inspect the current project's enabled tools with workflow_list_capabilities or `python "$SCIMESH_RESEARCH_DIR/core/research.py" list`. Use registered input names and versions. For a single approved operation use `python "$SCIMESH_RESEARCH_DIR/core/research.py" run TOOL_ID --inputs JSON` from the project root with properly quoted JSON and relative paths. Review the returned result.json, summary and files before reporting completion. If inputs, dependencies or approval are missing, state the gap. Do not start unrelated stages.
