"""Bridge registered tools to the existing validated scientific engines."""
import json
import os
import subprocess
import sys
from pathlib import Path


def run(ctx):
    meta = ctx.tool
    engine = Path(__file__).resolve().parent / "engines" / meta["engine"] / "scripts/runtime.py"
    managed = os.environ.get("SCIMESH_EXTENSION_THERMAL_TRANSPORT_PYTHON")
    python = os.environ.get("SCIMESH_SCIENCE_PYTHON") or (
        managed if managed and Path(managed).is_file() else sys.executable)
    directory = ctx.out / "engine"
    args = [python, "-B", str(engine), "run", meta["operation"], "--out-dir", directory.relative_to(ctx.workspace).as_posix()]
    for key, value in ctx.inputs.items():
        if value is False:
            continue
        args.append("--" + key)
        if value is not True:
            args.append(str(value))
    proc = subprocess.run(args, cwd=ctx.workspace, encoding="utf-8", capture_output=True,
                          env={**os.environ, "SCIMESH_WORKSPACE_ROOT": str(ctx.workspace),
                               "SCIMESH_SCIENCE_PYTHON": python, "PYTHONUTF8": "1", "MPLBACKEND": "Agg"})
    if proc.returncode not in (0, 3):
        raise ValueError(f"{meta['operation']} failed. Check the input files, science environment and engine logs.")
    files = [name for name in meta["outputs"] if (ctx.out / name).is_file()]
    if not files:
        raise ValueError("No scientific artifacts were produced")
    partial = proc.returncode == 3
    gaps = []
    if (directory / "study.json").is_file():
        gaps = json.loads((directory / "study.json").read_text(encoding="utf-8")).get("incomplete_reasons", [])
    return {"status": "partial" if partial else "completed", "limitations": gaps,
            "summary": "# " + meta["title"] + "\n\n" + ("Partial evidence. Review limitations.\n\n" if partial else "")
                       + "\n".join(f"- [{name}]({name})" for name in files)}
