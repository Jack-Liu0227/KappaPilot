"""Compose an auditable report from checked screening and preparation artifacts."""
from pathlib import Path
import math
import sys
from common import execute, output_parser, read_json, file_identity, workspace_path

sys.path.append(str(Path(__file__).resolve().parents[2] / "thermal-evaluation/modules/thermal-screening" / "scripts"))
from phonon_checks import phonon_rows
from screening import experiment_review, replay
from thermal_target import assessment, rank_key, target_spec
from thermal_publish import deliver


def checked_plans(plans, selected, screening):
    origins = {row["candidate_id"]: row["origin_type"] for row in selected}
    structures = {row["candidate_id"]: row.get("relaxed_structure") for row in selected}
    by_id = {}
    for checked in plans:
        if checked.get("schema_version") != 1 or checked.get("status") not in {"completed", "partial"} or "checks" not in checked:
            raise ValueError("Preparation plans must first pass synthesis-planning checks")
        candidate = checked["plan"]["candidate_id"]
        if candidate not in origins or checked["plan"].get("origin_type") != origins[candidate]:
            raise ValueError("Preparation plan does not belong to this candidate and origin")
        if screening.get("workflow") == "inverse-design" and "summary" not in checked.get("inputs", {}):
            raise ValueError("Inverse design requires a plan checked against this screening review")
        if "screening" in checked.get("inputs", {}):
            for artifact in checked["inputs"].values():
                if file_identity(artifact["path"]) != artifact:
                    raise ValueError("Preparation plan inputs changed after checking")
            if (checked["plan"].get("target") != screening["target"]
                    or checked["plan"].get("temperature_K") != screening["temperature_K"]
                    or checked["plan"].get("relaxed_structure") != structures[candidate]):
                raise ValueError("Preparation objective or structure differs from screening")
        if candidate in by_id:
            raise ValueError("Duplicate preparation plan for a candidate")
        for source in checked.get("source_artifacts", {}).values():
            if file_identity(source["path"]) != source:
                raise ValueError("Preparation source text changed after its check")
        for parameter in checked["plan"].get("parameters", []):
            if parameter.get("basis") not in {"published", "analogue"}:
                continue
            source = checked.get("sources", {}).get(parameter.get("evidence_id"))
            if not source or source.get("access") != "fulltext":
                raise ValueError("Preparation citation metadata is missing")
            text = workspace_path(source["content_file"]).read_text(encoding="utf-8-sig")
            excerpt = text[source["start"]:source["end"]]
            values = parameter["value"] if isinstance(parameter["value"], list) else [parameter["value"]]
            if any(str(value) not in excerpt for value in values) or parameter["unit"] not in excerpt:
                raise ValueError("Preparation parameter differs from the located source")
        by_id[candidate] = checked
    return by_id


def validate_legacy(screening, plans, reflection, phonons):
    if screening.get("schema_version") != 1 or screening.get("ranking_method") != "kappa_p":
        raise ValueError("Use the versioned thermal-screening output")
    target = target_spec(screening)
    shortlist = screening.get("shortlist", [])
    if sorted(shortlist, key=lambda row: rank_key(target, row["predictions_W_mK"]["kappa_p"])) != shortlist:
        raise ValueError("The shortlist is out of order for the requested objective")
    selected = [*shortlist, *screening.get("generated_alternatives", [])]
    if len({row["candidate_id"] for row in selected}) != len(selected):
        raise ValueError("Report candidates must be unique across shortlist and alternatives")
    checked_plans(plans, selected, screening)
    phonon_by_id, missing_phonons = phonon_rows(phonons, selected)
    enriched = []
    for row in selected:
        prediction, relaxed, relaxation = (row.get(key) for key in ("prediction", "relaxed_structure", "relaxation"))
        if not all(ref and file_identity(ref["path"]) == ref for ref in (prediction, relaxed, relaxation)):
            raise ValueError("Report structure, relaxation or prediction evidence changed or is missing")
        original = row.get("structure") or read_json(relaxation["path"]).get("input_identity")
        if not original or file_identity(original["path"]) != original:
            raise ValueError("Report structure or relaxation evidence changed or is missing")
        raw = read_json(prediction["path"])
        values = {item["method"]: item["thermal_conductivity_W_mK"] for item in raw.get("rows", [])
                  if item.get("input_identity") == relaxed}
        if values != row["predictions_W_mK"]:
            raise ValueError("Report values differ from the actual prediction output")
        distance, match, eligible = assessment(target, values["kappa_p"])
        stored = row["distance_W_mK"]
        if (not eligible or row["match"] != match or (stored is None) != (distance is None)
                or (distance is not None and not math.isclose(distance, stored, rel_tol=1e-10, abs_tol=1e-12))):
            raise ValueError("Report target deviation or match label differs from actual values")
        enriched.append({**row, "structure": original, "phonon": phonon_by_id.get(row["candidate_id"], {}).get("artifact")})
    for item in reflection.get("items", []):
        if not item.get("observation") or not item.get("action") or not item.get("evidence"):
            raise ValueError("Reflection items need an observation, supporting artifacts and an action")
        for artifact in item["evidence"]:
            if file_identity(artifact["path"]) != artifact:
                raise ValueError("Reflection evidence changed or is missing")
    recommendations = [row for row in enriched[:len(shortlist)]
                       if row["phonon"] and phonon_by_id[row["candidate_id"]]["negative_count"] == 0
                       and row["match"] != "predicted_outside_range"]
    return enriched, recommendations, phonon_by_id, missing_phonons


def compose_legacy(args, screening, plans, result):
    allowed = None
    if "manifest" in screening:
        _, checked = replay(screening)
        result["inputs"].append(screening["manifest"])
        allowed = experiment_review(args.screening, checked)
        if allowed is not None:
            result["inputs"].append(file_identity(args.screening.with_name("summary.json")))
    reflection = read_json(args.reflection) if args.reflection else {"items": []}
    phonons = read_json(args.phonons) if args.phonons else None
    selected, recommendations, phonon_by_id, missing_phonons = validate_legacy(screening, plans, reflection, phonons)
    if allowed is not None:
        recommendations = [row for row in recommendations if row["candidate_id"] in allowed]
    downgraded = [row for row in selected if row not in recommendations]
    missing, incomplete = preparation_gaps(args, recommendations, plans)
    if screening.get("status") not in {"completed", "no_match"}:
        incomplete.append("unresolved_screening")
    if not reflection.get("items"):
        incomplete.append("missing_reflection")
    if missing_phonons and selected:
        incomplete.append("missing_phonon_analysis")
    result.update(status="partial" if incomplete else "completed",
                  missing_preparation_plans=missing, incomplete_reasons=incomplete,
                  recommendations=[row["candidate_id"] for row in recommendations],
                  recommendation_rule="zero_negative_frequencies_in_sampled_harmonic_dispersion",
                  downgraded_candidates=[row["candidate_id"] for row in downgraded],
                  downgrade_reasons={row["candidate_id"]: legacy_downgrade(row, phonon_by_id) for row in downgraded},
                  reflection=reflection)
    return deliver(args, screening, {"candidates": selected}, recommendations, downgraded[:1], plans, result)


def legacy_downgrade(row, phonons):
    if not row["phonon"]:
        return "missing_phonon_analysis"
    if phonons[row["candidate_id"]]["negative_count"]:
        return "sampled_imaginary_modes"
    return "outside_target" if row["match"] == "predicted_outside_range" else "exploratory_alternative"


def preparation_gaps(args, recommendations, plans):
    if not args.experiment_requested:
        return [], []
    if not recommendations:
        return [], ["no_eligible_experiment"]
    by_id = {item["plan"]["candidate_id"]: item for item in plans}
    missing = sorted({row["candidate_id"] for row in recommendations} - by_id.keys())
    incomplete = ["missing_preparation_plans"] if missing else []
    if any(by_id.get(row["candidate_id"], {}).get("status") == "partial" for row in recommendations):
        incomplete.append("unresolved_preparation_conditions")
    return missing, incomplete


def compose_research(args, screening, plans, result):
    manifest, validated = replay(screening)
    result["inputs"].append(screening["manifest"])
    if any(screening.get(key) != validated[key] for key in (
        "references",
        "formula_mode", "known_formulas", "formula_checks", "generation_gaps"
    )):
        raise ValueError("The screening document differs from the validated candidate manifest")
    recommendations = validated["shortlist"]
    checked_plans(plans, [*recommendations, *validated["generated_alternatives"]], validated)
    missing, incomplete = preparation_gaps(args, recommendations, plans)
    if validated.get("evidence_gap_ids") or manifest.get("generation_gaps"):
        incomplete.append("unresolved_screening")
    result.update(status="partial" if incomplete else "completed",
                  recommendations=[row["candidate_id"] for row in recommendations],
                  missing_preparation_plans=missing, incomplete_reasons=incomplete,
                  limitations=validated["limitations"])
    return deliver(args, validated, manifest, recommendations, validated["generated_alternatives"], plans, result)


def run():
    parser = output_parser(__doc__)
    parser.add_argument("--screening", type=Path, required=True)
    parser.add_argument("--plans", type=Path, nargs="+", default=[])
    parser.add_argument("--reflection", type=Path)
    parser.add_argument("--experiment-requested", action="store_true")
    parser.add_argument("--phonons", type=Path)
    parser.add_argument("--language", choices=("en", "zh"))
    parser.add_argument("--bundle", action="store_true")
    parser.add_argument("--literature", type=Path, nargs="+", default=[])
    parser.add_argument("--literature-review", type=Path)
    args = parser.parse_args()
    screening = read_json(args.screening)
    if screening.get("review"):
        from literature_design import verified_review
        review = verified_review(screening["review"])
        if args.literature_review and file_identity(args.literature_review) != screening["review"]:
            raise ValueError("The report must use the review linked to the screening result")
        args.literature_review = Path(screening["review"]["path"])
        search = review["search_summary"]
        if search not in [file_identity(path) for path in args.literature]:
            args.literature.append(Path(search["path"]))
    paths = [args.screening, *args.plans, *args.literature,
             *(path for path in (args.reflection, args.phonons, args.literature_review) if path)]
    result = {"schema_version": screening.get("schema_version"), "inputs": [file_identity(path) for path in paths],
              "limitations": screening.get("limitations", [])}
    plans = [read_json(path) for path in args.plans]
    if screening.get("schema_version") == 2:
        return compose_research(args, screening, plans, result)
    return compose_legacy(args, screening, plans, result)


if __name__ == "__main__":
    raise SystemExit(execute(run))
