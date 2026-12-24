"""Self-contained adapter for materials.crystal."""
import os
import sys
from pathlib import Path

_CORE = (Path(os.environ["SCIMESH_RESEARCH_DIR"]) / "core"
         if os.environ.get("SCIMESH_RESEARCH_DIR")
         else next(p / "core" for p in Path(__file__).resolve().parents if (p / "core/adapter_support.py").is_file()))
if str(_CORE) not in sys.path:
    sys.path.insert(0, str(_CORE))
from adapter_support import execute_engine, require_fields, science_python  # noqa: E402


def run(ctx):
    inp = ctx.inputs
    mode = inp.get("mode")
    stdout_file = None
    if mode == "generate":
        require_fields(inp, "formula")
        args = ["--formula", str(inp["formula"])]
        for flag in ("num-samples", "max-new-tokens", "spacegroup", "known-manifest", "device"):
            if inp.get(flag) not in (None, ""):
                args.extend([f"--{flag}", str(inp[flag])])
        rel, op = "materials-design/modules/crystal-generation", "generate-crystals"
        typed = {"generation_manifest": {"path": "engine/generation.json", "artifactType": "structure/manifest"}}
    elif mode == "novelty":
        require_fields(inp, "manifest")
        rel, op, args = "materials-design/modules/materials-novelty", "check-novelty", ["--manifest", str(inp["manifest"])]
        typed = {"novelty_report": {"path": "engine/novelty.json", "artifactType": "structure/novelty"}}
    elif mode == "validate":
        require_fields(inp, "input")
        rel, op, args = "materials-design/modules/crystal-generation", "validate-cif", ["--input", str(inp["input"])]
        typed = {"validation_report": {"path": "engine/validation.json", "artifactType": "structure/validation"}}
        stdout_file = "validation.json"
    else:
        raise ValueError(f"Unsupported materials.crystal mode: {mode}")

    return execute_engine(ctx, __file__, rel, op, args, typed, python_exe=science_python(), stdout_file=stdout_file)
