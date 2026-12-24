"""Prioritize in-scope seeds for structure generation without declaring a discovery."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "thermal-evaluation/modules/thermal-screening/scripts"))
from common import execute, output_parser, write_json
from literature_design import proposals


def run():
    parser = output_parser(__doc__)
    parser.add_argument("--review", type=Path, required=True)
    parser.add_argument("--material-system", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--temperature", type=float, default=300)
    parser.add_argument("--candidate-budget", type=int, default=3)
    parser.add_argument("--evidence-type", choices=("measured", "calculated"), default="measured")
    parser.add_argument("--substitute", help="Optional explicit isostoichiometric hypothesis, e.g. Se=Te")
    args = parser.parse_args()
    result = proposals(args.review, args.material_system, args.target, args.temperature,
                       args.candidate_budget, args.evidence_type, args.substitute)
    write_json(args.out_dir / "design_proposals.json", result)
    return result


if __name__ == "__main__":
    raise SystemExit(execute(run))
