---
name: thermal-screening
description: Screen low or high lattice thermal conductivity, bounds, or target windows from verified 300 K Kappa-P evidence or converged transport manifests.
metadata:
  version: "2.0"
  extension: thermal-transport
---

# Thermal target screening

Use `thermal.rank` (registered under `thermal-transport`) with a verified screening `manifest` JSON (`schema_version: 1` for 300 K Kappa-P or `schema_version: 2` for converged Phono3py RTA transport).

Supports `minimize`, `maximize`, `lower_bound`, `upper_bound`, `range`, and `point` targets in `W/(m K)`. Requires converged relaxation, matching original/relaxed CIF hashes, positive finite values, and recorded model hashes. Keep rejected or incomplete candidates visible in `unresolved`; never backfill an empty shortlist or fabricate replacement values.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run thermal.rank --inputs '{"manifest":"results/screening_manifest.json"}'` from the workspace root after approval.
