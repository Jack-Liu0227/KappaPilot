"""Expose the screening engine without duplicating its objective or evidence rules."""
import os
from pathlib import Path
import sys

if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[2] not in ("rank-candidates", "check-results"):
        raise SystemExit("Use doctor or run with check-results or rank-candidates")
    engine = Path(__file__).resolve().parents[1] / "modules/thermal-screening/scripts/runtime.py"
    os.execv(sys.executable, [sys.executable, "-B", str(engine), *sys.argv[1:]])
