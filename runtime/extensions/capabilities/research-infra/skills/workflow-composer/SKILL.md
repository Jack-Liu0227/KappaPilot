---
name: workflow-composer
description: Compose, validate, and connect multi-stage scientific DAG workflows using registered capability/domain tools, MCP tools, and deterministic/agent nodes.
metadata:
  version: "2.0"
  extension: research-infra
---

# Scientific workflow composer

Follow the canonical workflow guide and schemas in `research-planning/modules/workflow-composer/GUIDE.md`, `references/node-schemas.md`, and `references/patterns.md`:

1. Discover live capabilities with `workflow_list_capabilities` or `python "$SCIMESH_RESEARCH_DIR/core/research.py" list` before drafting nodes.
2. Prefer deterministic `code` or registered `tool` nodes for calculations, parsing, and artifact formatting; bind `agent` nodes only for literature synthesis, judgment, or reporting.
3. Connect downstream inputs to upstream `typedArtifacts` / `outputContract.artifacts`, and validate with `workflow_validate` or `validate_workflow.py` before saving or running.
