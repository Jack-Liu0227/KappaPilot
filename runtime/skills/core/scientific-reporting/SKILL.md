---
name: scientific-reporting
description: Plot results and prepare an evidence-backed report with limitations.
metadata:
  version: "2.0"
  role: core
---

# Scientific reporting

Use core.report on an existing result receipt and core.plot for a numeric comparison. Verify each upstream source and artifact before drawing conclusions. Use the relevant writing or visualization guide under modules/ as needed.

Provide the question, methods and conditions, results with units and uncertainty where available, limitations and next steps. Separate literature claims, computed predictions, measurements and proposals. Cite identifiers and locators. Include machine-readable sources and state what remains unverified.

## Execution

Inspect the current project's enabled tools with workflow_list_capabilities or `python "$SCIMESH_RESEARCH_DIR/core/research.py" list`. Use registered input names and versions. For a single approved operation use `python "$SCIMESH_RESEARCH_DIR/core/research.py" run TOOL_ID --inputs JSON` from the project root with properly quoted JSON and relative paths. Review the returned result.json, summary and files before reporting completion. If inputs, dependencies or approval are missing, state the gap. Do not start unrelated stages.
