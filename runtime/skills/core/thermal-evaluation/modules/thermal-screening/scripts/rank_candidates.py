from pathlib import Path
from common import execute, file_identity, output_parser, read_json, write_csv, write_json
from screening import screen


def run():
    parser = output_parser("Check and rank a candidate manifest against a lattice-conductivity target")
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--target", help="Re-rank the full manifest, e.g. 'maximize >= 100' or 'minimize'")
    args = parser.parse_args()
    identity = file_identity(args.manifest)
    manifest = read_json(args.manifest)
    if args.target is not None:
        manifest["target"] = args.target
    result = screen(manifest)
    if file_identity(args.manifest) != identity:
        raise ValueError("Candidate manifest changed during ranking")
    result["manifest"] = identity
    if args.target is not None:
        result["target_override"] = args.target
    write_json(args.out_dir / "screening.json", result)
    write_csv(args.out_dir / "comparison.csv", result["candidates"])
    return result


if __name__ == "__main__":
    raise SystemExit(execute(run))
