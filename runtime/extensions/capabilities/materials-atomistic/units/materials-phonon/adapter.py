"""Self-contained adapter for materials.phonon."""
import os
import sys
from pathlib import Path

_CORE = (Path(os.environ["SCIMESH_RESEARCH_DIR"]) / "core"
         if os.environ.get("SCIMESH_RESEARCH_DIR")
         else next(p / "core" for p in Path(__file__).resolve().parents if (p / "core/adapter_support.py").is_file()))
if str(_CORE) not in sys.path:
    sys.path.insert(0, str(_CORE))
from adapter_support import execute_engine, require_fields, science_python, split_tokens  # noqa: E402


def _extra_phonon_cif(_ctx, out_dir):
    if (out_dir / "relaxed.cif").is_file():
        return {"relaxed_cif": {"path": "engine/relaxed.cif", "artifactType": "structure/cif"}}
    return {}


def run(ctx):
    inp = ctx.inputs
    require_fields(inp, "input")
    args = ["--input", str(inp["input"])]
    if inp.get("supercell") not in (None, ""):
        parts = split_tokens(inp["supercell"])
        if len(parts) != 3:
            raise ValueError("supercell must contain 3 integers")
        args.extend(["--supercell", *parts])
    for flag in ("amplitude", "device"):
        if inp.get(flag) not in (None, ""):
            args.extend([f"--{flag}", str(inp[flag])])
    if inp.get("relax-first") is True:
        args.append("--relax-first")

    return execute_engine(
        ctx, __file__, "thermal-evaluation/modules/phonon-analysis", "calculate-phonon", args,
        {
            "phonon_report": {"path": "engine/phonon.json", "artifactType": "phonon/dispersion"},
            "dispersion_table": {"path": "engine/dispersion.csv", "artifactType": "property/table"},
        },
        python_exe=science_python(), extra_check=_extra_phonon_cif,
    )
