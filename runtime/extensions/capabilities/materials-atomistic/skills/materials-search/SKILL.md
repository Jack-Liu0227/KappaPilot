---
name: materials-search
description: Discover existing crystal structures from required elements or query exact formulas in COD, OQMD, AFLOW, Materials Project, Materials Cloud MC3D and NIST JARVIS-DFT, preserving source records and CIF provenance.
metadata:
  version: "2.1"
  extension: materials-atomistic
---

# Materials discovery

Use `materials.search` (registered under `materials-atomistic`) for element-driven discovery, formula lookup, and source-local ranking:

- `mode="discover"`: pass `elements` (space-separated required elements), optional `exclude-elements`, `sources` (`mp`, `cod`, `oqmd`, `aflow`), and `limit`.
- `mode="search"`: pass either `formula` (with `sources` such as `cod oqmd aflow mc3d jarvis`) or `chemical-system` (space-separated elements with `sources="mp"` and optional `include-structures=true` to export competing CIFs).
- `mode="recommend"`: ranks existing database records within each source by source metric (`energy_above_hull`, `delta_e`, `enthalpy_formation_atom`). This is not target-property screening; pair with `core.rank` or domain screening for target comparisons.

When the `materials-project` MCP connector is enabled, prefer its MCP tools (`fetch_full_material_data`, `get_structure_details`, `search_materials_by_property`) for interactive Materials Project queries instead of requiring `.env` `MP_API_KEY`. Preserve different phases, deduplicate equivalent structures while keeping all source IDs, and never equate database presence with experimental synthesis.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run materials.search --inputs '{"mode":"search","formula":"Ag2Se","sources":"cod oqmd aflow"}'` from the workspace root after approval. Review `artifact_manifest.json`, `engine/materials.json`, and exported CIFs before passing structures to simulation.
