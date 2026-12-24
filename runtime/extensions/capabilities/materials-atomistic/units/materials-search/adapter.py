"""Self-contained adapter for materials.search."""
import os
import sys
from pathlib import Path

_CORE = (Path(os.environ["SCIMESH_RESEARCH_DIR"]) / "core"
         if os.environ.get("SCIMESH_RESEARCH_DIR")
         else next(p / "core" for p in Path(__file__).resolve().parents if (p / "core/adapter_support.py").is_file()))
if str(_CORE) not in sys.path:
    sys.path.insert(0, str(_CORE))
from adapter_support import execute_engine, require_fields, science_python, split_tokens  # noqa: E402


def run(ctx):
    inp = ctx.inputs
    mode = inp.get("mode")
    if mode in ("search", "recommend"):
        if mode == "recommend":
            require_fields(inp, "formula")
            if inp.get("chemical-system"):
                raise ValueError("recommend mode accepts formula only")
        elif bool(inp.get("formula")) == bool(inp.get("chemical-system")):
            raise ValueError("search mode requires exactly one of formula or chemical-system")
        op = "recommend-materials" if mode == "recommend" else "search-materials"
    elif mode == "discover":
        require_fields(inp, "elements")
        op = "discover-materials"
    else:
        raise ValueError(f"Unsupported materials.search mode: {mode}")

    args = []
    for flag in ("formula", "limit"):
        if inp.get(flag) not in (None, ""):
            args.extend([f"--{flag}", str(inp[flag])])
    for flag in ("chemical-system", "elements", "exclude-elements", "sources"):
        if inp.get(flag) not in (None, ""):
            args.extend([f"--{flag}", *split_tokens(inp[flag])])
    if inp.get("include-structures") is True:
        args.append("--include-structures")
    out_file = "engine/recommendations.json" if mode == "recommend" else "engine/materials.json"
    return execute_engine(
        ctx, __file__, "materials-design/modules/materials-search", op, args,
        {"materials_catalog": {"path": out_file, "artifactType": "structure/manifest"}},
        python_exe=science_python(),
    )
