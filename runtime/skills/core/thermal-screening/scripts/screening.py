"""Check and rank 300 K lattice predictions or temperature-specific transport."""
import re
import csv
from fractions import Fraction
from pathlib import Path

from common import file_identity, read_json, workspace_path
from literature_design import verified_review
from material_scope import matches, composition
from thermal_target import assessment, finite, rank_key, target_spec

SUBSCRIPTS = str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789")
FORMULA_TOKEN = re.compile(r"\b(?:[A-Z][a-z]?(?:\d+(?:\.\d+)?)?){1,}\b")


def formula_key(formula):
    formula = str(formula).translate(SUBSCRIPTS)
    if not FORMULA_TOKEN.fullmatch(formula):
        return formula
    amounts = {}
    for element, amount in re.findall(r"([A-Z][a-z]?)(\d+(?:\.\d+)?)?", formula):
        amounts[element] = amounts.get(element, Fraction(0)) + Fraction(amount or 1)
    first = next(iter(sorted(amounts.items())))[1]
    return tuple((element, value / first) for element, value in sorted(amounts.items())) if first else formula


def reference(value):
    if isinstance(value, dict):
        identity = file_identity(value["path"])
        if not value.get("sha256") or identity["sha256"] != value["sha256"]:
            raise ValueError("Artifact hash changed or was not recorded: " + value["path"])
        return workspace_path(value["path"])
    if isinstance(value, str):
        return workspace_path(value)
    raise ValueError("Missing artifact reference")


def check_candidate(candidate, required, excluded):
    if candidate.get("failure"):
        raise ValueError(candidate["failure"])
    if candidate.get("data_origin") in ("synthetic_demo", "precomputed_demo"):
        raise ValueError("Demonstrations cannot enter a live shortlist")
    original = reference(candidate.get("structure"))
    if not isinstance(candidate.get("elements"), list) or not candidate["elements"]:
        raise ValueError("Candidate elements were not recorded")
    elements = set(candidate["elements"])
    if not set(required) <= elements or set(excluded) & elements:
        raise ValueError("Candidate violates the requested element constraints")
    if candidate.get("origin_type") not in {"database", "generated"}:
        raise ValueError("Candidate origin must be database or generated")
    if candidate.get("origin_type") == "database" and not candidate.get("origins"):
        raise ValueError("Database source identifiers are missing")
    if candidate.get("origin_type") == "generated":
        if not candidate.get("generation"):
            raise ValueError("Generation provenance is missing")
        if isinstance(candidate["generation"], dict):
            for ref in candidate["generation"].get("proposal", {}).get("evidence", []):
                reference(ref)
    relaxation_path = reference(candidate.get("relaxation"))
    relaxation = read_json(relaxation_path)
    if relaxation.get("converged") is not True:
        raise ValueError("Structure relaxation did not converge")
    if relaxation.get("input_identity") != file_identity(original):
        raise ValueError("Relaxation input does not match this candidate's original structure")
    relaxed = reference(relaxation.get("structure_identity"))
    if not finite(relaxation.get("final_max_force_eV_A")) or relaxation["final_max_force_eV_A"] < 0 or not finite(relaxation.get("fmax_eV_A"), positive=True):
        raise ValueError("Relaxation force evidence is missing or nonfinite")
    if relaxation["final_max_force_eV_A"] > relaxation["fmax_eV_A"] * (1 + 1e-8):
        raise ValueError("Final force exceeds the recorded convergence threshold")
    prediction_path = reference(candidate.get("prediction"))
    prediction = read_json(prediction_path)
    if prediction.get("status") not in {"completed", "partial"}:
        raise ValueError("Prediction has no completed usable result")
    if prediction.get("data_origin") in ("precomputed_demo", "synthetic_demo") or relaxation.get("data_origin") in ("precomputed_demo", "synthetic_demo"):
        raise ValueError("Demonstration data cannot be used for live evidence")
    models = prediction.get("model_identities")
    if not isinstance(models, dict) or not models or any(not isinstance(item, dict) or not re.fullmatch(r"[a-f0-9]{64}", str(item.get("sha256", ""))) for item in models.values()):
        raise ValueError("Prediction model hashes are missing")
    values = {}
    for row in prediction.get("rows", []):
        if workspace_path(row["input"]) != relaxed:
            continue
        if row.get("input_identity") != file_identity(relaxed):
            raise ValueError("Prediction structure changed or differs from the converged structure")
        if row.get("temperature_K") != 300 or set(row.get("elements", [])) != elements:
            raise ValueError("Prediction temperature or elements differ from the candidate")
        if any(not finite(row.get(key), positive=True) for key in ("bulk_GPa", "shear_GPa", "thermal_conductivity_W_mK")):
            raise ValueError("Prediction contains missing or nonphysical values")
        method = row.get("method")
        if method in {"kappa_p", "kappa_mtp"}:
            if method in values:
                raise ValueError("Duplicate prediction method for one structure")
            values[method] = row["thermal_conductivity_W_mK"]
    if "kappa_p" not in values:
        raise ValueError("The default Kappa-P comparison result is missing")
    return {"predictions_W_mK": values, "relaxed_structure": file_identity(relaxed),
            "relaxation": file_identity(relaxation_path), "prediction": file_identity(prediction_path)}


def screen(manifest, *, rank=True):
    if manifest.get("review"):
        verified_review(manifest["review"])
        if manifest.get("design_proposals"):
            reference(manifest["design_proposals"])
    if manifest.get("schema_version") == 2:
        return screen_research(manifest, rank=rank)
    if manifest.get("schema_version") != 1:
        raise ValueError("Unsupported candidate manifest version")
    target = target_spec(manifest)
    limit = manifest.get("recommendation_limit", 3)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 20:
        raise ValueError("recommendation_limit must be an integer from 1 to 20")
    required = manifest.get("required_elements")
    if not isinstance(required, list) or not required or any(not isinstance(value, str) for value in required):
        raise ValueError("Record the normalized required elements")
    excluded = manifest.get("excluded_elements", [])
    if set(required) & set(excluded):
        raise ValueError("A required element is also excluded")
    candidates = manifest.get("candidates")
    if not isinstance(candidates, list):
        raise ValueError("Expected a candidate array")
    identifiers = [row.get("candidate_id") for row in candidates]
    if any(not isinstance(ident, str) or not ident for ident in identifiers) or len(set(identifiers)) != len(identifiers):
        raise ValueError("Candidate IDs must be present and unique")
    accepted, unresolved = [], []
    for candidate in candidates:
        try:
            if manifest.get("material_scope") and (
                    not matches(manifest["material_scope"], candidate["formula"])
                    or set(composition(candidate["formula"])) != set(candidate["elements"])):
                raise ValueError("Candidate formula is outside the requested material scope")
            result = check_candidate(candidate, required, excluded)
            value = result["predictions_W_mK"]["kappa_p"]
            distance, match, eligible = assessment(target, value)
            accepted.append({"candidate_id": candidate["candidate_id"], "formula": candidate.get("formula"),
                "elements": candidate["elements"], "additional_elements": sorted(set(candidate["elements"]) - set(required)),
                "origin_type": candidate["origin_type"], "origins": candidate.get("origins", []),
                "structure": file_identity(reference(candidate["structure"])),
                "structure_version": candidate.get("structure_version"),
                "novelty_status": "unverified" if candidate["origin_type"] == "generated" else "existing_record",
                "generation": candidate.get("generation"), "experimental_structure_record": candidate.get("experimental_structure_record", False),
                "synthesis_evidence": candidate.get("synthesis_evidence", []), "measurement_evidence": candidate.get("measurement_evidence", []),
                "validation": "accepted_for_model_screening", "match": match, "eligible": eligible, "distance_W_mK": distance,
                "relative_deviation": distance / target["value"] if target["kind"] == "point" else None,
                "prediction_type": "model_prediction", **result})
        except (ValueError, KeyError, TypeError, OSError) as exc:
            unresolved.append({"candidate_id": candidate["candidate_id"], "formula": candidate.get("formula"),
                               "origin_type": candidate.get("origin_type"), "generation": candidate.get("generation"),
                               "validation": "unresolved", "reason": str(exc)})
    if rank:
        accepted.sort(key=lambda row: (rank_key(target, row["predictions_W_mK"]["kappa_p"]),
                                       -len(row["synthesis_evidence"]), row["candidate_id"]))
    eligible_rows = [row for row in accepted if row["eligible"]]
    shortlist = eligible_rows[:limit] if rank else []
    generated_alternatives = []
    if rank and not any(row["origin_type"] == "generated" for row in shortlist):
        generated_alternatives = [row for row in eligible_rows if row["origin_type"] == "generated"][:1]
    status = "partial" if unresolved else "completed"
    if not accepted:
        status = "no_usable_results"
    elif not eligible_rows and not unresolved:
        status = "no_match"
    return {"schema_version": 1, "status": status, "eligible_count": len(eligible_rows),
            "review": manifest.get("review"), "recommendation_limit": limit, "workflow": manifest.get("workflow"), "run_id": manifest.get("run_id"),
            "target": target, "temperature_K": 300, "property": "lattice_thermal_conductivity", "unit": "W/(m K)",
            "ranking_method": "kappa_p", "candidates": accepted, "shortlist": shortlist,
            "generated_alternatives": generated_alternatives, "unresolved": unresolved,
            "range_hit_count": len(eligible_rows) if target["kind"] == "range" else None,
            "limitations": ["Predictions do not establish experimental performance, synthesizability, thermodynamic stability, or novelty.",
                            "Kappa-MTP is a separate sensitivity estimate, not a confidence interval."]}


class ScreeningRejection(ValueError):
    """A checked result failed a scientific criterion."""


def research_evidence(row, brief):
    if row.get("failure"):
        raise ValueError(row["failure"])
    if row.get("origin_type") != "generated":
        raise ValueError("Database structures are comparison references")
    if brief.get("formula_mode") == "user_specified":
        if row.get("formula_novelty_status") != "user_specified":
            raise ValueError("An explicit user formula must retain its user-specified origin")
    elif (row.get("formula_novelty_status") != "novel_to_database"
          or not isinstance(row.get("formula_rationale"), str) or not row["formula_rationale"].strip()
          or not isinstance(row.get("formula_evidence"), list) or not row["formula_evidence"]):
        raise ValueError("An automatically proposed formula needs checked database novelty and evidence")
    generation_receipt = read_json(reference(row["generation_receipt"]))
    if (generation_receipt.get("skill"), generation_receipt.get("operation"), generation_receipt.get("usable")) != (
        "crystal-generation", "generate-crystals", True
    ):
        raise ValueError("A validated CrystaLLM execution receipt is required")
    generation_ref = next(ref for ref in generation_receipt["artifacts"] if ref["path"].endswith("/generation.json"))
    generation = read_json(reference(generation_ref))
    if not any(item["candidate_id"] == row["candidate_id"] and item["structure"] == row["structure"]
               for item in generation["structures"]):
        raise ValueError("Candidate is absent from the CrystaLLM output")
    if not set(brief["required_elements"]) <= set(row["elements"]) or set(brief.get("excluded_elements", [])) & set(row["elements"]):
        raise ValueError("Candidate violates the approved element constraints")
    original = file_identity(reference(row["structure"]))
    relaxed = file_identity(reference(row["relaxed_structure"]))
    relaxation = read_json(reference(row["relaxation"]))
    force = relaxation.get("final_max_force_eV_A")
    threshold = relaxation.get("fmax_eV_A")
    if (relaxation.get("input_identity") != original or relaxation.get("structure_identity") != relaxed
            or relaxation.get("converged") is not True or not finite(force) or force < 0
            or not finite(threshold, positive=True) or force > threshold
            or not relaxation.get("model_sha256")):
        raise ValueError("Converged MatterSim relaxation evidence is required")
    literature_complete = True
    for stage, identity in (("original", original), ("relaxed", relaxed)):
        novelty = read_json(reference(row[f"{stage}_novelty"]))
        coverage = novelty.get("coverage", {})
        gaps = set(novelty.get("gaps", []))
        unverified = novelty.get("unverified_records", [])
        literature_gap = (coverage.get("literature", {}).get("status") == "incomplete"
                          and novelty.get("novelty_status") == "incomplete" and gaps == {"literature"}
                          and all(item.get("source") == "literature" for item in unverified))
        complete = (coverage.get("literature", {}).get("status") == "complete"
                    and novelty.get("novelty_status") == "no_equivalent_found" and not gaps and not unverified)
        if (novelty.get("candidate_id") != row["candidate_id"] or novelty.get("stage") != stage
                or novelty.get("structure") != identity or novelty.get("matches") or not (complete or literature_gap)
                or any(coverage.get(source, {}).get("status") != "complete" for source in ("cod", "mp", "oqmd", "aflow"))):
            raise ValueError(f"{stage.capitalize()} novelty assessment did not pass the literature and four-source check")
        literature_complete &= complete
        reference(novelty["manifest"])
    phonon = read_json(reference(row["phonon"]))
    if phonon.get("input_identity") != relaxed or phonon.get("status") != "completed":
        raise ValueError("Sampled harmonic dispersion is missing or belongs to another structure")
    with reference(phonon["csv_identity"]).open(encoding="utf-8-sig", newline="") as stream:
        modes = [float(item["frequency_THz"]) for item in csv.DictReader(stream)]
    if not modes or any(not finite(mode) for mode in modes):
        raise ValueError("Sampled harmonic dispersion contains invalid or imaginary modes")
    if any(mode < 0 for mode in modes):
        raise ScreeningRejection("Sampled harmonic dispersion contains invalid or imaginary modes")
    for name in (["hull", "free_energy_hull"] if brief.get("finite_temperature") else ["hull"]):
        hull = read_json(reference(row[name]))
        temperature = brief["temperature_K"] if name == "free_energy_hull" else 0
        pressure = brief.get("pressure_GPa", 0) if name == "free_energy_hull" else 0
        if (hull.get("candidate_id") != row["candidate_id"]
                or hull.get("model_sha256") != relaxation["model_sha256"]
                or hull.get("temperature_K") != temperature or hull.get("pressure_GPa") != pressure
                or (name == "free_energy_hull" and hull.get("structure") != relaxed)
                or (name == "hull" and hull.get("phases", [{}])[0].get("relaxation") !=
                    row.get("zero_pressure_relaxation", row["relaxation"]))):
            raise ValueError(f"Phase stability did not pass {name}")
        reference(hull["manifest"])
        for phase in hull["phases"]:
            reference(phase["structure"])
            reference(phase["relaxation"])
        if hull.get("stable_on_hull") is False and finite(hull.get("energy_above_hull_eV_per_atom")):
            raise ScreeningRejection(f"Phase stability did not pass {name}")
        if hull.get("stable_on_hull") is not True:
            raise ValueError(f"Phase stability did not pass {name}")
    return relaxed, relaxation["model_sha256"], literature_complete


def evidence_failure(error):
    if isinstance(error, KeyError):
        return f"Required evidence is missing: {error.args[0]}"
    return str(error) or "Required screening evidence is incomplete"


def screen_research(manifest, *, rank):
    temperature = manifest["temperature_K"]
    target = target_spec(manifest, transport=True)
    limit = manifest.get("transport_limit", 3)
    if type(limit) is not int or not 1 <= limit <= 3:
        raise ValueError("Transport limit must be from 1 to 3")
    identifiers = [row.get("candidate_id") for row in manifest["candidates"]]
    if any(not isinstance(ident, str) or not ident for ident in identifiers) or len(set(identifiers)) != len(identifiers):
        raise ValueError("Candidate IDs must be present and unique")
    rows, shortlist, leads, evidence_gap_ids = [], [], [], []
    known_formula_keys = {formula_key(value) for value in manifest.get("known_formulas", [])}
    explicit_formulas = manifest.get("formula_mode") == "user_specified"
    for row in manifest["candidates"]:
        if row.get("origin_type") != "generated":
            continue
        record = {key: row.get(key) for key in ("candidate_id", "formula", "origin_type", "structure",
                  "relaxed_structure", "original_novelty", "relaxed_novelty", "phonon", "hull",
                  "free_energy_hull", "hull_assessments", "transport", "transport_status", "prediction",
                  "formula_novelty_status", "formula_rationale", "formula_evidence")}
        try:
            formula_key_value = formula_key(row["formula"])
            if explicit_formulas:
                if row.get("formula_novelty_status") != "user_specified":
                    raise ValueError("Explicit formula provenance is missing")
            elif (row.get("formula_novelty_status") != "novel_to_database"
                  or formula_key_value in known_formula_keys
                  or not isinstance(row.get("formula_rationale"), str)
                  or not row["formula_rationale"].strip()
                  or not isinstance(row.get("formula_evidence"), list)
                  or not row["formula_evidence"]):
                raise ValueError("Generated candidate does not have a checked novel formula")
            relaxed, model, literature_complete = research_evidence(row, manifest)
            if temperature == 300:
                prediction = read_json(reference(row["prediction"]))
                if not any(p.get("method") == "kappa_p" and p.get("temperature_K") == 300
                           and p.get("input_identity") == relaxed
                           and finite(p.get("thermal_conductivity_W_mK"), positive=True)
                           for p in prediction["rows"]):
                    raise ValueError("Required 300 K AI4Kappa screening is missing")
            if row.get("transport_budget_exhausted") and row.get("transport") is None:
                raise ScreeningRejection("Candidate was outside the approved transport budget")
            state = row.get("transport_status") or {}
            if state.get("status") in {"blocked", "failed", "timed_out", "not_converged"}:
                raise ValueError(state["reason"])
            transport = read_json(reference(row["transport"]))
            value = transport["thermal_conductivity_W_mK"]
            if (transport.get("method") != "phono3py_rta" or transport.get("temperature_K") != temperature
                    or transport.get("input_identity") != relaxed or transport.get("unit") != "W/(m K)"
                    or transport.get("model_sha256") != model or transport.get("converged") is not True
                    or not finite(value, positive=True)):
                raise ValueError("Converged MatterSim–Phono3py transport for this structure and temperature is required")
            distance, match, in_scope = assessment(target, value)
            recommend = in_scope and literature_complete
            reason = None if in_scope else "Computed conductivity falls outside the target"
            if not literature_complete:
                record["literature_status"] = "incomplete"
                reason = "Literature evidence is incomplete. Novelty remains unverified."
                evidence_gap_ids.append(row["candidate_id"])
            record.update(thermal_conductivity_W_mK=value, distance_W_mK=distance, match=match,
                          validation="eligible" if recommend else "conditional", reason=reason)
            (shortlist if recommend else leads).append(record)
        except (OSError, ValueError, TypeError, KeyError, StopIteration) as error:
            reason = evidence_failure(error)
            excluded = bool(row.get("failure") and "matches" in row["failure"])
            if not (excluded or isinstance(error, ScreeningRejection)):
                evidence_gap_ids.append(row["candidate_id"])
            record.update(validation="excluded" if excluded else "unresolved", reason=reason)
        rows.append(record)
    if rank:
        for group in (shortlist, leads):
            group.sort(key=lambda row: (rank_key(target, row["thermal_conductivity_W_mK"]), row["candidate_id"]))
    references = manifest.get("references", [])
    known_ids = {ref.get("candidate_id") for ref in references}
    references = [*references, *[ref for ref in manifest.get("phase_references", []) if ref.get("candidate_id") not in known_ids]]
    status = "partial" if evidence_gap_ids or manifest.get("generation_gaps") else "completed"
    if status == "completed" and not shortlist:
        status = "no_match"
    return {"schema_version": 2, "status": status, "ranking_method": "phono3py_rta",
            "review": manifest.get("review"),
            "temperature_K": temperature, "target": target, "unit": "W/(m K)", "candidates": rows,
            "eligible_count": len(shortlist), "shortlist": shortlist[:limit] if rank else [],
            "generated_alternatives": leads[:1] if rank else [],
            "unresolved": [row for row in rows if row["validation"] != "eligible"], "evidence_gap_ids": evidence_gap_ids,
            "references": references, "formula_mode": manifest.get("formula_mode"),
            "known_formulas": manifest.get("known_formulas", []),
            "formula_checks": manifest.get("formula_checks", []),
            "generation_gaps": manifest.get("generation_gaps", []), "limitations": [
                "Novelty is limited to the recorded literature and database search scope.",
                "Conductivity and stability describe the selected model, convergence tests and phase references."
            ]}


def replay(screening):
    manifest = read_json(reference(screening["manifest"]))
    if "target_override" in screening:
        manifest["target"] = screening["target_override"]
    validated = screen(manifest)
    if screening.get("review") != validated.get("review"):
        raise ValueError("Screening and review evidence differ")
    if any(screening.get(key) != validated[key] for key in (
            "schema_version", "ranking_method", "shortlist", "candidates", "temperature_K", "target",
            "unit", "status", "unresolved", "generated_alternatives")):
        raise ValueError("The screening document differs from the validated candidate manifest")
    return manifest, validated


def experiment_review(screening_path, screening):
    """Honor the more restrictive validation decision from the inverse workflow."""
    if screening.get("workflow") != "inverse-design":
        return None
    path = Path(screening_path).with_name("summary.json")
    review = read_json(path)
    if (review["screening_identity"] != file_identity(screening_path)
            or review["run_id"] != screening["run_id"] or review["target"] != screening["target"]):
        raise ValueError("Experiment review belongs to a different screening run")
    if review.get("experiment_matrix"):
        matrix = read_json(reference(review["experiment_matrix"]))
        if (matrix["screening"] != review["screening_identity"] or matrix["review"] != screening.get("review")
                or matrix["target"] != screening["target"] or matrix["run_id"] != screening["run_id"]
                or matrix["plans"] != review["plan_inputs"]
                or [p["candidate_id"] for p in matrix["plans"]] != review["experiment_candidates"]):
            raise ValueError("Experiment matrix differs from the verified selection")
    allowed = set(review["experiment_candidates"])
    if not allowed <= {row["candidate_id"] for row in screening["shortlist"]}:
        raise ValueError("Experiment review includes an unranked candidate")
    if review["bte_mode"] == "live_mattersim_phono3py":
        transport = read_json(reference(review["transport"]))
        row = next(r for r in screening["shortlist"] if r["candidate_id"] == review["bte_candidate"])
        value = transport["thermal_conductivity_W_mK"]
        if (transport["input_identity"] != row["relaxed_structure"] or transport["converged"] is not True
                or transport["temperature_K"] != screening["temperature_K"] or value != review["bte_value_W_mK"]
                or transport["unit"] != screening["unit"] or transport["method"] != "phono3py_rta"
                or transport["model_sha256"] != read_json(reference(row["relaxation"]))["model_sha256"]):
            raise ValueError("Transport review differs from the verified calculation")
        allowed &= {row["candidate_id"]} if assessment(screening["target"], value)[2] else set()
    elif review["bte_mode"] != "skipped":
        allowed.clear()
    return allowed
