---
name: research-planning
description: Define research objects, variables, objectives, constraints and evidence.
metadata:
  version: "2.0"
  role: core
---

# Research planning

Use core.plan to record the question, study objects and their relations, decision variables, objectives and feasibility constraints. Identify which comparisons require matched conditions, controls and uncertainty estimates. Explicitly distinguish proposed work from observed results.

For a multi-stage request, inspect workflow_list_capabilities and select a registered workflow or assemble compatible steps using modules/workflow-composer/GUIDE.md. Bind downstream inputs to upstream artifacts and identify human decisions. For a single operation, use its own tool directly. Use modules/remote-compute, modal-run or computer-use only when the requested operation needs it and permission is granted.

## Execution

Inspect the current project's enabled tools with workflow_list_capabilities or `python "$SCIMESH_RESEARCH_DIR/core/research.py" list`. Use registered input names and versions. For a single approved operation use `python "$SCIMESH_RESEARCH_DIR/core/research.py" run TOOL_ID --inputs JSON` from the project root with properly quoted JSON and relative paths. Review the returned result.json, summary and files before reporting completion. If inputs, dependencies or approval are missing, state the gap. Do not start unrelated stages.
