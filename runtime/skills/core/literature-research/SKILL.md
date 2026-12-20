---
name: literature-research
description: Review a corpus, trace evidence and compare findings and gaps.
metadata:
  version: "2.0"
  role: core
---

# Literature research

Use core.review for a folder of papers. Capture scope, inclusion criteria and date range. Inspect the extraction log, duplicates, missing text, abstracts and inaccessible papers before claiming coverage. Verify each cited claim in the source using its locator. Avoid counting repeated versions as independent evidence.

Group comparable observations by question, method and conditions. Summarize agreements, contradictions, gaps, limitations and possible experiments with citations. Distinguish your interpretation from exact excerpts. Supply the report, evidence table and bibliography. A request for a review ends here unless further work was requested.

## Execution

Inspect the current project's enabled tools with workflow_list_capabilities or `python "$SCIMESH_RESEARCH_DIR/core/research.py" list`. Use registered input names and versions. For a single approved operation use `python "$SCIMESH_RESEARCH_DIR/core/research.py" run TOOL_ID --inputs JSON` from the project root with properly quoted JSON and relative paths. Review the returned result.json, summary and files before reporting completion. If inputs, dependencies or approval are missing, state the gap. Do not start unrelated stages.
