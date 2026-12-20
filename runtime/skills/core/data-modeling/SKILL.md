---
name: data-modeling
description: Profile data, analyze correlations, fit a baseline and make predictions.
metadata:
  version: "2.0"
  role: core
---

# Data and modeling

Start with core.profile or core.correlation when asked for diagnostics. Check missing values, duplicates, units and sample identity. Correlations describe associations only.

Use core.fit for an explicit numeric baseline and core.predict for a saved model. Record features, target, units, split, version, holdout metrics and applicability limits. Check group, batch and time leakage. Use a domain-specific validation procedure for dependent records. Do not invent uncertainty intervals or convert predictions into measurements.

## Execution

Inspect the current project's enabled tools with workflow_list_capabilities or `python "$SCIMESH_RESEARCH_DIR/core/research.py" list`. Use registered input names and versions. For a single approved operation use `python "$SCIMESH_RESEARCH_DIR/core/research.py" run TOOL_ID --inputs JSON` from the project root with properly quoted JSON and relative paths. Review the returned result.json, summary and files before reporting completion. If inputs, dependencies or approval are missing, state the gap. Do not start unrelated stages.
