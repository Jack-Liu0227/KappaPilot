from pathlib import Path

from common import RESULTS_ROOT, execute, output_parser, workspace_path, write_csv
from literature.catalog import read_catalog


def run():
    parser = output_parser("Export a saved paper catalog as CSV")
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, help="Output file inside workspace results")
    parser.add_argument("--fields", nargs="+")
    args = parser.parse_args()
    args.output = workspace_path(args.output or (args.out_dir / "papers.csv"), output=True)
    records = read_catalog(args.input)
    output = write_csv(args.output, records, args.fields)
    return {"status": "completed", "rows": len(records), "csv": str(output.resolve())}


if __name__ == "__main__":
    raise SystemExit(execute(run))
