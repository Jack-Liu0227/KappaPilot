"""Initialize an artifact-only thermal research brief without running science."""
import argparse
import json
import math
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "thermal-evaluation/modules/thermal-screening" / "scripts"))
from material_scope import scope_for
from thermal_target import PROPERTY, UNIT, target_spec

STAGES = [
    ("literature", "literature-researcher", []),
    ("data", "materials-data", []),
    ("baseline", "thermal-conductivity", ["literature", "data"]),
    ("candidates", "materials-designer", ["baseline"]),
    ("relaxation", "materials-simulation", ["candidates"]),
    ("validation", "materials-simulation", ["relaxation"]),
    ("calculations", "thermal-conductivity", ["validation"]),
    ("recommendation", "materials-recommender", ["calculations"]),
    ("experiments", "experiment-planner", ["recommendation", "literature"]),
    ("report", "data-analyst", ["experiments"]),
]


def initialize(workspace, run_id, material_system, target, temperature, candidate_budget):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", run_id):
        raise ValueError("Use a run ID of 1 to 80 letters, digits, underscores or hyphens")
    if not material_system.strip() or not target.strip():
        raise ValueError("Material system and research target are required")
    if not math.isfinite(temperature) or temperature <= 0:
        raise ValueError("Temperature must be finite and positive")
    if not 1 <= candidate_budget <= 20:
        raise ValueError("Candidate budget must be between 1 and 20")
    root = Path(workspace).resolve(strict=True)
    if not root.is_dir():
        raise ValueError("The active workspace must be a directory")
    directory = (root / "results/research" / run_id).resolve()
    if not directory.is_relative_to(root):
        raise ValueError("Research output must stay inside the workspace")
    try:
        scope = scope_for(material_system)
    except ValueError:
        scope = {}
    try:
        objective = target_spec({"target": target, "temperature_K": temperature}, transport=True)
    except ValueError:
        # A free-form question may still be useful for planning and literature retrieval.
        objective = None
    brief = {
        "schema_version": 1, "workflow_id": run_id, "query": target.strip(),
        "required_elements": scope.get("required_elements", []), "material_scope": scope,
        "property": PROPERTY if objective else None, "temperature_K": temperature,
        "objective_status": "resolved" if objective else "unresolved",
        "schemaVersion": 1, "runId": run_id, "materialSystem": material_system.strip(),
        "target": objective, "temperatureK": temperature,
        "candidateBudget": candidate_budget, "status": "initialized",
        "propertyContribution": "lattice" if objective else "unresolved", "direction": "unresolved", "unit": UNIT,
        "computeReadiness": "unchecked", "modelAssets": "unchecked",
        "screeningApplicability": "300 K ordered periodic lattice screening only",
    }
    directory.mkdir(parents=True, exist_ok=True)
    marker = directory / ".initialize.lock"
    try:
        descriptor = os.open(marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        raise ValueError("Another initializer holds the lock; inspect it before retrying") from None
    os.close(descriptor)
    try:
        path = directory / "brief.json"
        if not path.resolve().is_relative_to(root):
            raise ValueError("Research brief link escapes the workspace")
        if path.exists() and json.loads(path.read_text(encoding="utf-8")) != brief:
            raise ValueError("The run has a different brief; use a new run ID")
        # This manifest describes expected artifacts. The existing workflow host
        # owns execution and status, so initialization never resets a live run.
        manifest = {
            "schemaVersion": 1, "runId": run_id, "executionOwner": "workflow-host",
            "stages": [{"id": stage, "expertId": expert, "dependsOn": dependencies,
                        "outputDirectory": f"results/research/{run_id}/{stage}",
                        "status": "pending", "artifacts": []}
                       for stage, expert, dependencies in STAGES],
        }
        for name, value in [("brief.json", brief), ("stage-manifest.json", manifest)]:
            destination = directory / name
            if not destination.resolve().is_relative_to(root):
                raise ValueError("Research output link escapes the workspace")
            if destination.exists():
                continue
            with NamedTemporaryFile(dir=directory, delete=False) as temporary:
                temporary.write((json.dumps(value, indent=2, allow_nan=False) + "\n").encode())
                staged = Path(temporary.name)
            try:
                os.replace(staged, destination)
            finally:
                staged.unlink(missing_ok=True)
        return {"status": "initialized", "artifacts": [
            (directory / name).relative_to(root).as_posix()
            for name in ("brief.json", "stage-manifest.json")
        ], "executedCalculations": 0}
    finally:
        marker.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--material-system", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--temperature", type=float, default=300)
    parser.add_argument("--candidate-budget", type=int, default=10)
    args = parser.parse_args()
    workspace = os.environ.get("SCIMESH_WORKSPACE_ROOT", os.getcwd())
    try:
        result = initialize(workspace, args.run_id, args.material_system, args.target,
                            args.temperature, args.candidate_budget)
    except (OSError, ValueError) as exc:
        print(json.dumps({"status": "blocked", "reason": str(exc)}))
        return 2
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
