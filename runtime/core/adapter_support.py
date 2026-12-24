"""Shared helper functions for capability extension adapters."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path


def engines_root(adapter_file, engine_rel=""):
    """Locate a unit's local engine directory or fall back to installed extension engines."""
    adapter_dir = Path(adapter_file).resolve().parent
    for candidate in (adapter_dir / "engine", adapter_dir / "engines"):
        if candidate.is_dir() and (not engine_rel or (candidate / engine_rel / "scripts/runtime.py").is_file()):
            return candidate
    research = Path(os.environ["SCIMESH_RESEARCH_DIR"]) if os.environ.get("SCIMESH_RESEARCH_DIR") else Path(__file__).resolve().parents[1]
    ext_root = research / "extensions"
    search = [
        *sorted(ext_root.glob("capabilities/*/engines")),
        *sorted(ext_root.glob("domains/*/engines")),
        *sorted(ext_root.glob("*/engines")),
    ]
    for candidate in search:
        if candidate.is_dir() and (not engine_rel or (candidate / engine_rel / "scripts/runtime.py").is_file()):
            return candidate
    return ext_root / "domains/thermal-transport/engines"


def science_python():
    """Pick the configured scientific Python interpreter when available."""
    for var in (
        "SCIMESH_SCIENCE_PYTHON",
        "SCIMESH_EXTENSION_MATERIALS_ATOMISTIC_PYTHON",
        "SCIMESH_EXTENSION_THERMAL_TRANSPORT_PYTHON",
    ):
        candidate = os.environ.get(var)
        if candidate and Path(candidate).is_file():
            return candidate
    return sys.executable


def split_tokens(value):
    return [part for part in re.split(r"[\s,]+", str(value).strip()) if part]


def require_fields(inputs, *keys):
    missing = [key for key in keys if inputs.get(key) in (None, "")]
    if missing:
        raise ValueError(f"Missing required input(s) for mode '{inputs.get('mode', '')}': {', '.join(missing)}")


def execute_engine(ctx, adapter_file, engine_rel, op, cli_args, expected_typed, *,
                   python_exe=None, stdout_file=None, allow_empty=False, extra_check=None):
    """Run one engine operation and register typed artifacts plus artifact_manifest.json."""
    engine = engines_root(adapter_file, engine_rel) / engine_rel / "scripts/runtime.py"
    if not engine.is_file():
        raise FileNotFoundError(f"Engine entrypoint missing: {engine}")
    python = python_exe or sys.executable
    out_dir = ctx.out / "engine"
    out_dir.mkdir(parents=True, exist_ok=True)
    args = [python, "-B", str(engine), "run", op, "--out-dir", out_dir.relative_to(ctx.workspace).as_posix(), *cli_args]
    proc = subprocess.run(
        args,
        cwd=ctx.workspace,
        encoding="utf-8",
        capture_output=True,
        env={**os.environ, "SCIMESH_WORKSPACE_ROOT": str(ctx.workspace),
             "SCIMESH_SCIENCE_PYTHON": python, "PYTHONUTF8": "1", "MPLBACKEND": "Agg"},
    )
    if proc.returncode not in (0, 3):
        detail = (proc.stderr or proc.stdout).strip()[-600:]
        raise ValueError(f"{ctx.tool['id']} ({op}) failed: {detail}")

    if stdout_file and proc.stdout.strip():
        last_line = proc.stdout.strip().splitlines()[-1]
        (out_dir / stdout_file).write_text(
            json.dumps(json.loads(last_line), ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )

    typed_artifacts = {
        key: spec for key, spec in expected_typed.items() if (ctx.out / spec["path"]).is_file()
    }
    if extra_check:
        typed_artifacts.update(extra_check(ctx, out_dir))

    if not typed_artifacts and not allow_empty:
        execution = out_dir / "execution.json"
        if execution.is_file():
            record = json.loads(execution.read_text(encoding="utf-8"))
            if record.get("status") == "failed":
                raise ValueError(f"{ctx.tool['id']} ({op}): {str(record.get('reason') or 'engine failed')[-800:]}")
        if proc.returncode == 0:
            raise ValueError(f"{ctx.tool['id']} ({op}) produced no expected artifacts")

    ctx.save("artifact_manifest.json", {
        "schemaVersion": 1,
        "tool": ctx.tool["id"],
        "operation": op,
        "mode": ctx.inputs.get("mode"),
        "typedArtifacts": typed_artifacts,
    })

    partial = proc.returncode == 3
    lines = "\n".join(
        f"- `{name}` ({item['artifactType']}): [{item['path']}]({item['path']})"
        for name, item in typed_artifacts.items()
    )
    return {
        "status": "partial" if partial else "completed",
        "typedArtifacts": typed_artifacts,
        "summary": f"# {ctx.tool['title']}\n\nOperation `{op}`.\n\n" + (lines or "Completed."),
    }
