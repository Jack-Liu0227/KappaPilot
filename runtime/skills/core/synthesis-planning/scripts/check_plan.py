import sys
from pathlib import Path
from common import execute, output_parser, read_json, write_json, file_identity
from planning import check_plan


def bind_screening(args, result):
    sys.path.append(str(Path(__file__).resolve().parents[2] / "thermal-screening" / "scripts"))
    from phonon_checks import phonon_rows
    from screening import experiment_review, replay

    plan = result["plan"]
    document = read_json(args.screening)
    if not document.get("manifest") or document.get("data_origin") in {"precomputed_demo", "synthetic_demo"}:
        raise ValueError("Use a verified live ranking with its original manifest")
    _, checked = replay(document)
    allowed = experiment_review(args.screening, checked)
    if plan.get("execution", "unexecuted") != "unexecuted":
        raise ValueError("The screening workflow only checks unexecuted proposals")
    if allowed is not None:
        if plan["candidate_id"] not in allowed:
            raise ValueError("This candidate has not passed the experimental review")
        result["inputs"]["summary"] = file_identity(args.screening.with_name("summary.json"))
    candidate = next((r for r in checked["shortlist"] if r["candidate_id"] == plan["candidate_id"]), None)
    if not candidate or any(plan.get(key) != candidate[key] for key in ("origin_type", "relaxed_structure")):
        raise ValueError("The proposed structure is outside the verified shortlist")
    if any(plan.get(key) != checked[key] for key in ("target", "temperature_K")):
        raise ValueError("Preparation plan must match the screening objective and temperature")
    result["inputs"]["screening"] = file_identity(args.screening)
    if checked.get("review"):
        result["inputs"]["review"] = checked["review"]
        from literature_design import verified_review, experiment_context
        context = experiment_context(verified_review(checked["review"]), candidate)
        if plan.get("analogue_sources", []) != context["analogue_sources"]:
            raise ValueError("Retain the reviewed literature links for the selected candidate")
    if checked["schema_version"] == 1:
        if not args.phonons:
            raise ValueError("Supply the phonon index for the model-screened candidate")
        selected = checked["shortlist"] + checked["generated_alternatives"]
        modes, _ = phonon_rows(read_json(args.phonons), selected)
        if modes.get(plan["candidate_id"], {}).get("negative_count") != 0:
            raise ValueError("Sampled phonon evidence is missing or has negative modes")
        result["inputs"]["phonons"] = file_identity(args.phonons)
    for field in ("controls", "replicates", "lattice_validation", "uncertainty"):
        if not plan.get(field):
            result["unresolved"].append(field)
    if result["unresolved"]:
        result["status"] = "partial"


def run():
    parser = output_parser("Check a preparation proposal and its full-text evidence")
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--screening", type=Path, help="Bind the plan to a verified ranked structure")
    parser.add_argument("--phonons", type=Path, help="Phonon evidence index for model screening")
    args = parser.parse_args()
    if args.phonons and not args.screening:
        raise ValueError("--phonons requires --screening")
    result = check_plan(read_json(args.plan), read_json(args.evidence))
    result["inputs"] = {"plan": file_identity(args.plan), "evidence": file_identity(args.evidence)}
    if args.screening:
        bind_screening(args, result)
    write_json(args.out_dir / "checked-plan.json", result)
    return result


if __name__ == "__main__":
    raise SystemExit(execute(run))
