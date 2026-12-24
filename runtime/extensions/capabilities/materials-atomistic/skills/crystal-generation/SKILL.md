---
name: crystal-generation
description: Generate bounded candidate crystal structures with CrystaLLM from explicit compositions, validate CIFs, and reject known or repeated structures.
metadata:
  version: "2.1"
  extension: materials-atomistic
---

# Crystal candidate generation

Use `materials.crystal` (registered under `materials-atomistic`):

- `mode="generate"`: generate candidate CIFs with CrystaLLM from an explicit `formula`, bounded `num-samples`, optional `spacegroup`, `known-manifest`, and `device` (`cpu` or `cuda`). Pinned `ckpt.pt` must pass SHA-256 verification.
- `mode="validate"`: run periodic CIF validation (parseability, coordinates, composition, ordered occupancy, positive volume, coincident sites) before queuing simulations.

The generator uses composition and symmetry only—never a target physical property. Explain composition choices from chemical constraints, cited hypotheses, or documented substitutions. Preserve `origin_type=generated`, stable `candidate_id`, `structure` SHA-256 hashes, `model_sha256`, and rejection reasons. Generation and geometric plausibility do not establish thermodynamic stability, synthesizability, or novelty; chain valid CIFs into `materials.crystal(mode="novelty")`, `materials.structure(mode="relax")`, and `materials.stability(mode="ehull")`.

## Execution

Run `python "$SCIMESH_RESEARCH_DIR/core/research.py" run materials.crystal --inputs '{"mode":"generate","formula":"Ag2Se","num-samples":2}'` or `mode="validate"` from the workspace root after approval.
