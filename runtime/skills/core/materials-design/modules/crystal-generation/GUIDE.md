---
name: crystal-generation
description: Generate bounded candidate crystal structures with CrystaLLM from explicit compositions, validate CIFs and reject known or repeated structures.
metadata:
  version: "2.1"
---

# Crystal candidate generation

Use generate-crystals with --formula, --num-samples, --seed and --device. Optional --spacegroup is checked against actual parsed symmetry. Pass --known-structures paths from the retrieved pool to reject equivalent structures. The pinned local ckpt.pt must pass SHA-256 verification; there is no silent model installation.

The generator uses composition and symmetry, not a target conductivity. Explain composition choices from chemical constraints, cited hypotheses or documented substitutions. Output generation.json records actual accepted CIFs, stable candidate IDs, structure hashes, model hash, parameters and rejection reasons. Preserve origin_type=generated and novelty_status=unverified. Reduced formula matching does not enforce a requested atom count; check it separately if needed.

validate-cif checks parseability, coordinates, composition and volume. Further ordered-site and periodic checks are required before simulation. Generation and plausibility do not establish stability, synthesizability, target performance or novelty. All-rejected output means no usable candidate was generated.

See [model provenance and platform requirements](references/model.md) when preparing the environment or citing the method.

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
