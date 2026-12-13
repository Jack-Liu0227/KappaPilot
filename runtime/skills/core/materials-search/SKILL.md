---
name: materials-search
description: Discover existing material structures from required elements or query exact formulas in COD, OQMD, AFLOW, Materials Project, Materials Cloud MC3D and NIST JARVIS-DFT, preserving source records and CIF provenance.
metadata:
  version: "2.1"
---

# Materials discovery

Use `discover-materials --elements <names-or-symbols> --limit 30` for an element-driven request. Every required element must occur; additional elements are allowed. Use `--exclude-elements` for explicit exclusions. The adapter uses configured Materials Project element queries. Public exact-query adapters can instead use `--formulas <cited-formulas> --sources cod oqmd aflow`. Literature supplies those formulas; do not invent a source record. Unsupported element querying, service errors and zero hits are distinct outcomes.

Use `search-materials --formula <formula> --sources mc3d jarvis` for public three-dimensional computed structures. The thermal workflow queries MC3D first and uses JARVIS-DFT if MC3D yields no usable structure. Both use public OPTIMADE endpoints and preserve links to the original records.

`search-materials --formula <formula>` retains exact lookup. `recommend-materials` ranks existing fields within each source; this is not thermal-target ranking. Use thermal-screening for actual conductivity results. Preserve different phases, and deduplicate equivalent structures while keeping all source IDs.

When the `materials-project` MCP connector is enabled, prefer its MCP tools (`fetch_full_material_data` / `materials-project_fetch_full_material_data`, `get_structure_details`, `search_materials_by_property`) for interactive Materials Project queries instead of requiring a workspace `.env` `MP_API_KEY`. Note `fetch_full_material_data(chemsys=...)` queries one exact chemical system per call; for full phase stability endpoints iterate across subsystems/elements.

Use `search-materials --chemical-system Ag Se Sn --sources mp --include-structures --limit 100`
to export Materials Project phases from a system and its subsystems when using direct CLI adapters. The result
records page coverage, source IDs, and structures that could not be exported.

The operation writes materials.json and actual CIFs. Discovery records include stable candidate IDs, element constraints, source metadata, original structure hashes and separate experimental/synthesis evidence fields. Database presence alone does not establish synthesis or measurement. Resolve legacy CIF references relative to their materials.json file.

## Workbench integration

Discover this skill's actual path and available operations in
`references/runtime.json`. The MatScope host tool is not included.
Use the existing OpenCode agent, approved command execution, and hybrid workflow
host. From the workspace root, invoke `<python> <skill>/scripts/runtime.py
doctor <operation> --json`, then `run <operation> <arguments>` only after the
doctor succeeds. Missing packages or models block computation. Never install
dependencies, download assets, or switch to a remote service automatically.

Use `.venv/Scripts/python.exe` on Windows and `.venv/bin/python` on macOS/Linux
for scientific operations. Standard-library operations can run their operation
script with the available Python interpreter directly. Keep input paths inside
the active workspace and pass a distinct `--out-dir results/<run>/<stage>`.
Preserve result.json, execution.json when present, logs, hashes, and failures.
The existing workflow host owns scheduling, approval, retries, and run identity;
optional thermal checkpoints are artifact records, not another scheduler.

Reasoning uses the configured OpenCode model. Upstream operations requiring a
separate chat provider or Google embedding are excluded from this integration.
Use the available literature specialist for interpretation and search planning.
Model weights are not bundled; verify their source terms and pinned hashes
before an approved preparation action. An upstream reference to a bundled model
does not mean its weights are present in this workbench. All results must distinguish
measurements, model estimates, transport simulations, and proposals.
