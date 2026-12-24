---
name: literature-search
description: Find papers by topic or identifier; import, filter, and export a source-linked paper catalog for scientific evidence discovery.
metadata:
  version: "2.1"
  extension: literature-deep
---

# Literature discovery and catalogs

Use `literature.deep` (registered under `literature-deep`):

- `mode="search"`: query `arxiv`, `semantic_scholar`, `crossref`, `datacite`, or configured `tavily` with `query`, `sources`, `limit`, and optional `year-from`. Keep web/news evidence separate from peer-reviewed or preprint literature.
- `mode="import"`: ingest local PDF, DOCX, HTML, Markdown, or text files (`input`) into a traceable `papers.json` + `papers.csv` catalog.
- `mode="filter"` / `mode="export"`: filter a saved catalog by `topic`, `paper-id`, or selected `fields`, or export to CSV.

Preserve stable paper IDs, queries, access limits, and source failures. Never infer full-text experimental methods or conditions from titles or abstracts alone.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run literature.deep --inputs '{"mode":"search","query":"Ag2Se thermal conductivity","sources":"arxiv crossref","limit":10}'` from the workspace root after approval.
