"""Self-contained adapter for synthesis.plan."""
import os
import sys
from pathlib import Path

_CORE = (Path(os.environ["SCIMESH_RESEARCH_DIR"]) / "core"
         if os.environ.get("SCIMESH_RESEARCH_DIR")
         else next(p / "core" for p in Path(__file__).resolve().parents if (p / "core/adapter_support.py").is_file()))
if str(_CORE) not in sys.path:
    sys.path.insert(0, str(_CORE))
from adapter_support import execute_engine, require_fields  # noqa: E402


def run(ctx):
    inp = ctx.inputs
    mode = inp["mode"]
    if mode == "check":
        require_fields(inp, "plan", "evidence")
        op = "check-plan"
        cli_args = ["--plan", str(inp["plan"]), "--evidence", str(inp["evidence"])]
        for flag in ("screening", "phonons"):
            if inp.get(flag) not in (None, ""):
                cli_args.extend([f"--{flag}", str(inp[flag])])
        expected_typed = {
            "checked_plan": {"path": "engine/checked-plan.json", "artifactType": "experiment/checked-plan"}
        }
    elif mode == "template":
        require_fields(inp, "candidate-id", "origin")
        op = "draft-template"
        cli_args = ["--candidate-id", str(inp["candidate-id"]), "--origin", str(inp["origin"])]
        expected_typed = {
            "plan_template": {"path": "engine/plan-template.json", "artifactType": "experiment/plan-template"}
        }
    else:
        raise ValueError(f"Unsupported synthesis.plan mode: {mode}")

    return execute_engine(ctx, __file__, "synthesis-planning", op, cli_args, expected_typed)
