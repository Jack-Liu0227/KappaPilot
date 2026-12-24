---
name: materials-novelty
description: Compare a generated CIF with literature, four material databases, and generated peers, with explicit coverage and versioned structural evidence.
metadata:
  version: "2.1"
  extension: materials-atomistic
---

# Structural novelty check

Use `materials.crystal` with `mode="novelty"` and a comparison `manifest` JSON on both original and relaxed generated CIFs. The manifest identifies `candidate_id`, `stage` (`original` or `relaxed`), candidate `structure` (`path` + `sha256`), source `coverage` (`literature`, `cod`, `mp`, `oqmd`, `aflow`, optional `mc3d`/`jarvis`), and `comparisons`.

Report the recorded search scope alongside the finding (`equivalent`, `incomplete`, or `no_equivalent_found`). A missing, truncated, or unreadable source leaves `novelty_status: incomplete`.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run materials.crystal --inputs '{"mode":"novelty","manifest":"results/novelty_manifest.json"}'` from the workspace root after approval.
