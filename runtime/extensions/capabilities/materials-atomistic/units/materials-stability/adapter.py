"""Self-contained adapter for materials.stability."""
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
    if mode == "ehull":
        require_fields(inp, "input", "mp-phases")
        args = ["--input", str(inp["input"]), "--mp-phases", str(inp["mp-phases"])]
        for flag in ("mp-cutoff-ev", "device"):
            if inp.get(flag) not in (None, ""):
                args.extend([f"--{flag}", str(inp[flag])])
        op = "evaluate-ehull"
        typed = {
            "stability_report": {"path": "engine/stability.json", "artifactType": "thermo/hull"},
            "competing_phases": {"path": "engine/competing_phases.csv", "artifactType": "property/table"},
        }
    elif mode in ("hull", "free_energy_hull"):
        require_fields(inp, "manifest")
        op = "calculate-hull" if mode == "hull" else "calculate-free-energy-hull"
        args = ["--manifest", str(inp["manifest"])]
        typed = {"hull_report": {"path": "engine/stability.json", "artifactType": "thermo/hull"}}
    else:
        raise ValueError(f"Unsupported materials.stability mode: {mode}")

    return execute_engine(
        ctx, __file__, "thermal-evaluation/modules/phase-stability", op, args, typed,
        python_exe=science_python(),
    )
