"""Run the local review-to-design adapter without any model downloads."""
from pathlib import Path
import sys

if __name__ == "__main__":
    if sys.argv[1:3] == ["doctor", "prepare-design"]:
        from prepare_design import run
        print('{"status":"ready","operation":"prepare-design"}')
    elif sys.argv[1:3] == ["run", "prepare-design"]:
        from prepare_design import run, execute
        del sys.argv[1:3]
        raise SystemExit(execute(run))
    else:
        raise SystemExit("Use doctor or run with prepare-design")
