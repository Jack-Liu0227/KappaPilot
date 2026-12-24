"""Self-contained adapter for materials.structure."""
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
    require_fields(inp, "input")
    args = ["--input", str(inp["input"])]
    if inp.get("device") not in (None, ""):
        args.extend(["--device", str(inp["device"])])
    if mode == "relax":
        for flag in ("fmax", "max-steps", "pressure-gpa"):
            if inp.get(flag) not in (None, ""):
                args.extend([f"--{flag}", str(inp[flag])])
        if inp.get("relax-cell", True) is True:
            args.append("--relax-cell")
        op = "relax-structure"
        typed = {
            "relaxed_cif": {"path": "engine/relaxed.cif", "artifactType": "structure/cif"},
            "relaxation_report": {"path": "engine/relaxation.json", "artifactType": "energy/relaxation"},
        }
    elif mode == "energy":
        op = "calculate-energy"
        typed = {"energy_report": {"path": "engine/energy.json", "artifactType": "energy/singlepoint"}}
    else:
        raise ValueError(f"Unsupported materials.structure mode: {mode}")

    return execute_engine(
        ctx, __file__, "thermal-evaluation/modules/structure-optimization", op, args, typed,
        python_exe=science_python(),
    )
