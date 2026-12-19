"""Entry points for the research brief and experimental rounds."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
OPS = json.loads((HERE.parent / "references/runtime.json").read_text(encoding="utf-8"))["operations"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("doctor", "run"))
    parser.add_argument("operation", choices=OPS)
    options = parser.parse_args(sys.argv[1:3])
    operation = options.operation
    if options.action == "doctor":
        if operation == "init-research":
            import init_research
        else:
            import feedback
        print(json.dumps({"operation": operation, "status": "ready", "requires_model_weights": False}))
        return 0
    args = sys.argv[3:]
    if operation != "init-research":
        args = [operation, *args]
    return subprocess.call([sys.executable, "-B", str(HERE / OPS[operation]["script"]), *args])


if __name__ == "__main__":
    raise SystemExit(main())
