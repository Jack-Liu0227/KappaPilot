"""Run review stages in the configured workspace with the shared science interpreter."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
OPS = json.loads((HERE.parent / "references/runtime.json").read_text(encoding="utf-8"))["operations"]
RESEARCH = (Path(os.environ["SCIMESH_RESEARCH_DIR"]) if os.environ.get("SCIMESH_RESEARCH_DIR") else
            next(parent for parent in HERE.parents if (parent / "core/document_environment.py").is_file()))
sys.path.insert(0, str(RESEARCH / "core"))
from document_environment import document_python, prepare, probe


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("doctor", "run"))
    parser.add_argument("operation", choices=OPS)
    parser.add_argument("--prepare-environment", action="store_true",
                        help="Approve preparation of missing document dependencies in the workspace")
    options, args = parser.parse_known_args()
    workspace = Path(os.environ.get("SCIMESH_WORKSPACE_ROOT") or Path.cwd()).resolve()
    python = document_python(workspace)
    if options.action == "doctor":
        environment = probe(python)
        missing = environment["missing"]
        print(json.dumps({"operation": options.operation, "status": "partial" if missing else "ready",
                          "missing_optional": missing, "local_text_supported": True,
                          "environment": environment, "repair_available": True}))
        return 3 if missing else 0
    if options.prepare_environment:
        environment = prepare(workspace, approved=True)
        python = environment["python"]
    return subprocess.call([python, "-B", str(HERE / OPS[options.operation]["script"]), *args])


if __name__ == "__main__":
    raise SystemExit(main())
