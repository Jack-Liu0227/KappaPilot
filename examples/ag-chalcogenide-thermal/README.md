# Ag-based chalcogenide thermal workflow demo

This workspace contains synthetic and precomputed demonstration fixtures for testing the 300 K Ag-chalcogenide thermal workflow and starters. The CSV conductivity values and unexecuted hypothesis plans are illustrative, not primary-source experimental measurements.

- `structures/`: constructed ordered CIFs for software and model execution checks. Their coordinates and phases are not validated experimental records.
  - `Ag2Se_cubic.cif`: 3-atom primitive ordered anti-fluorite (`Fm-3m`-type) test cell exported in `'P 1'` for crystal-editor compatibility. It exhibits imaginary phonon modes at 0 K and is used to exercise fast CPU relaxation and imaginary-mode gating; do not interpret unstable harmonic BTE output as validated transport.
  - `AgCrSe2_trigonal.cif`: 4-atom primitive rhombohedral cell of `R3m` `AgCrSe2`, exported in `'P 1'` for crystal-editor compatibility.
  - `Ag2Se_orthorhombic.cif`: 12-atom conventional `P2_12_12_1` (`beta-Ag2Se`) structure.
- `data/ag_chalcogenide_kappa_measurements.csv`: synthetic 300–600 K conductivity values covering 8 Ag-chalcogenide compositions across multiple temperatures with `direction` (`polycrystalline_isotropic`). Each row records `data_origin=synthetic_demo`, has no DOI, and must be labeled as demonstration data.
- `evidence/`:
  - `analogue_open_access_excerpt.txt`, `analogue_evidence_sample.json`, `analogue_plan_sample.json`: **primary `check-plan` fixture** using a verbatim open-access analogue preparation passage (`PMC13471529`, DOI `10.1039/d6na00307a`, CC-BY) with exact Unicode offsets so `synthesis-planning check-plan` verifies `analogue` parameters alongside `proposed` parameters.
  - `ag2se_literature_excerpt.txt`, `ag2se_synthesis_evidence.json`, `ag2se_plan_sample.json`: minimal synthetic comparison fixture with empty `sources: []` (shows that synthetic prose stays `proposed` and is never marked `published`).
- `references/`: offline snapshot (`crystal_pool/` CIFs and `materials_snapshot.json`) retrieved from COD, MC3D, Crossref, and arXiv for fast known-structure deduplication and literature checks when network sources are slow or unavailable.
- `precomputed/`: pre-executed baseline artifacts marked `precomputed_demo` for fast 5-minute runs, offline fallbacks, and inline display (`relaxed.cif`, `dispersion.png`, `transport_summary.png`, `transport.json`):
  - `design_demo/`: 2 pre-generated `Ag2Se` CIFs (`candidates/001.cif` `P4/mmm`, `candidates/002.cif` `P-3m1`) and `generation.json` from CrystaLLM (`--num-samples 2 --max-new-tokens 800`), used as `precomputed_demo` fallback if `crystal-generation` checkpoints are unavailable.
  - `relaxed/`: pre-executed MatterSim relaxations for `Ag2Se_cubic`, `Ag2Se_orthorhombic`, and `AgCrSe2_trigonal`.
  - `screening_300k_demo.json` & `.csv`: 300 K AI4Kappa baseline (`Kappa-P` and `Kappa-MTP`).
  - `transport_demo/`: MatterSim + Phonopy + Phono3py BTE baseline for the dynamically stable 6-atom `Cmcm` `Ag2Se` primitive cell (`min_frequency_THz = -3.48e-8`, 300 K `0.193 W/(m K)` at `3x3x3 / 13x13x13`), used as `[Precomputed Demo]` comparison alongside live 3-atom checks (`Ag2Se_cubic.cif`).

- `feedback/`: synthetic predictions and teaching measurements for a residual comparison. They cannot train a live feedback round or authorize experiments.
- `references/endpoints/` and `references/hull-inputs.json`: idealized elemental Ag and Se endpoints plus one public compound for a limited local MatterSim hull. These are not a complete Materials Project phase diagram.

Keep original inputs read-only and write workflow outputs under `results/`. The default inverse-design starter uses the named public MC3D CIF for live calculations; copying example files does not authorize replaying a prediction.
