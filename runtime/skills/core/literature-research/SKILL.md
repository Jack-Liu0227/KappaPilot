---
name: literature-research
description: Conduct publication-grade literature reviews by mining published exemplar reviews, expanding a verified corpus, generating all-English survey figures, drafting thematic sections, and exporting clean MD/PDF (and optional LaTeX) manuscripts separate from provenance audits.
metadata:
  version: "3.1"
  role: core
---

# Publication-grade literature research

Agent-driven workflow for complete review papers (or fast evidence reviews when only a brief synthesis is asked). You can run every stage directly with `literature.deep` (and `core.review` for quick local extraction), or delegate a repeatable multi-step run via workflow tools when appropriate.

## Publication workflow

1. For a full review, inspect a relevant published review before choosing the outline. Use `literature.deep` in `exemplars` mode. Supply a workspace PDF through `exemplar-pdf` when the user has a benchmark. Set `offline` for a local-only run. An approved online run also searches open reviews. Inspect the full-text count and the observed headings in `style_blueprint.json`. Treat word and reference counts as descriptive estimates. Use the scientific organizing principle in original prose.
2. Search across the mechanisms, materials, methods or outcomes needed to answer the review question. Use the configured scholarly providers and freeze the intake before drafting. Record search limits, exclusions, inaccessible texts and evidence tiers in the audit. Match the breadth of the claims to the available sources. A systematic review additionally needs its actual selection criteria and screening methods in the paper.
3. Write `notes.json` with a self-contained abstract, keywords, `manuscript.sections`, and a conclusion or outlook. Put the scientific question first. Build comparisons around a specific control or competing explanation. For physical topics, introduce the governing relation, define its symbols and state where it applies. Each section can contain nested `subsections`, cited paragraphs, tables and figures. Use inline `$...$` or a display paragraph such as `{"equation":"zT=\\frac{S^2\\sigma T}{\\kappa}"}`. Numbers are assigned in reading order. Use a byline only when the user supplies authors.
4. Place citations beside the claims they support. Use `{"paper_id":"P...","quote":"verbatim passage"}` and use inline paper IDs in comparison-table cells. Keep the specimen, temperature, units, observable, and measurement or calculation method together. Preserve qualifiers, missing measurements and conflicting results. Quantitative benchmark rows need a matching full-text passage. Use references for scientific content independently of style exemplars.
5. For a full manuscript, plan at least eight pages of analytical body prose. Give each section a question, a comparison it can answer, the passages that support the answer, and the remaining uncertainty. Follow a result through its control, method, plausible mechanism and limits of transfer to another study. Save sections incrementally and assemble them in reading order. Include distinct null or conflicting results where available. Keep retrieval statistics in the evidence audit.
6. Run `literature.deep` in `assess_depth` mode with the frozen `evidence` and current `notes`. Read `depth_report.json`. It measures original sentences in body paragraphs with exact, located passages, using the journal font and column width. Front matter, display objects, bibliography, duplicate sentences and uncited prose receive no page credit. Compare per-section measurements with the scientific outline. Re-read the relevant sources, add missing comparisons and evaluate the revised file again. If the intake cannot support the requested scope, retain the draft and identify the missing studies or measurements. Additional retrieval uses the approved scope and a fresh intake.
7. Run `verify_notes`, inspect the evidence tiers, then publish from the frozen `intake`, verified `notes` and exemplar blueprint with `publication-review` enabled. The final check measures the supplied text again and records the physical pages containing body paragraphs in the requested PDF. Select `latex` for editable journal source or `docx` for Word. Inspect units, equation labels, captions and references at page size. A short extraction or a requested brief can use the normal publish operation.

Save the draft and revision at the paths in the current assignment. A body paragraph has the shape `{"text":"Original analysis of the comparison.","citations":[{"paper_id":"P...","quote":"verbatim supporting passage"}]}`. Nest paragraphs in `manuscript.sections` with `id` and `heading`, optionally using `subsections`. Store evidence quotations in citations and use original wording in the prose. For quantitative comparisons, put the observable, units, specimen, conditions, control and inline paper IDs in a section table with `caption`, `headers`, `rows` and `notes`. Introduce the table in the text. The generated scientific illustrations use the semantic section IDs `introduction` and `mechanisms`.

## Execution

Inspect enabled tools with `workflow_list_capabilities` or `python "$SCIMESH_RESEARCH_DIR/core/research.py" list`, then invoke `literature.deep` or `core.review` via `python "$SCIMESH_RESEARCH_DIR/core/research.py" run TOOL_ID --inputs JSON` from the workspace root after approval.
