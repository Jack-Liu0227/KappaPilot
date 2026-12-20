"""Run review stages in the configured workspace with the shared science interpreter."""
import argparse
from importlib.util import find_spec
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
    options, args = parser.parse_known_args()
    if options.action == "doctor":
        packages = ("pypdf", "docx", "reportlab", "openpyxl")
        missing = [name for name in packages if find_spec(name) is None]
        print(json.dumps({"operation": options.operation, "status": "partial" if missing else "ready",
                          "missing_optional": missing, "local_text_supported": True}))
        return 3 if missing else 0
    return subprocess.call([sys.executable, "-B", str(HERE / OPS[options.operation]["script"]), *args])


if __name__ == "__main__":
    raise SystemExit(main())
