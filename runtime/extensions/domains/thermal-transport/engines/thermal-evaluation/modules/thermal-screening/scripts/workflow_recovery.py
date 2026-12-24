"""Bounded numerical rechecks and candidate intake, retaining each round's evidence."""
from copy import deepcopy
from pathlib import Path
import shutil
import subprocess

from common import file_identity, read_json, workspace_path, write_json
from literature_design import verified_review
from phonon_checks import phonon_rows
from screening import experiment_review, reference, replay


def checked_round(base, design):
    summary = read_json(base / "screening/summary.json")
    if summary["design_manifest"] != file_identity(base / "design/manifest.json"):
        raise ValueError("Recovery round design changed")
    manifest = read_json(reference(summary["design_manifest"]))
    if manifest.get("recovery_design") != design:
        raise ValueError("Recovery round belongs to another study")
    screening = read_json(reference(summary["screening_identity"]))
    _, checked = replay(screening)
    index = read_json(base / "screening/phonon_index.json")
    selected = {row["candidate_id"]: row for row in checked["shortlist"] + checked["generated_alternatives"]}
    modes, _ = phonon_rows(index, list(selected.values()))
    if summary["negative_modes"] != {cid: row["negative_count"] for cid, row in modes.items()}:
        raise ValueError("Recovery round phonon decisions changed")
    allowed = experiment_review(base / "screening/screening.json", checked)
    if (allowed != set(summary["experiment_candidates"])
            or not allowed <= {cid for cid, row in modes.items() if row["negative_count"] == 0}):
        raise ValueError("Recovery round experiment selection changed")
    for key in ("experiment_matrix", "measurement_template"):
        reference(summary[key])
    for row in manifest["structures"]:
        reference(row["structure"])
    for attempt in summary.get("transport_attempts", []):
        if attempt.get("artifact"):
            reference(attempt["artifact"])
    return summary


def verify_recovery(identity, design):
    history = read_json(reference(identity))
    if history["design_manifest"] != design:
        raise ValueError("Recovery history belongs to another study")
    for item in history["rounds"]:
        summary_path = reference(item["summary"])
        checked_round(summary_path.parent.parent, design)
    for item in history.get("intake_rejections", []):
        if item.get("structure"):
            reference(item["structure"])
    return history


def retry_candidates(summary, screening):
    return {row["candidate_id"] for row in screening["unresolved"]} | set(summary["phonon_gaps"]) | {
        cid for cid, count in summary["negative_modes"].items() if count
    } | {row["candidate_id"] for row in summary.get("transport_attempts", []) if row["status"] == "unverified"}


def recover(base, manifest, run, run_bte):
    import thermal_workflow as workflow

    design = file_identity(base / "design/manifest.json")
    limit = manifest.get("study_options", {}).get("recovery_rounds", 0)
    if type(limit) is not int or not 0 <= limit <= 2:
        raise ValueError("Recovery rounds must be an integer from 0 to 2")
    reviewed = None
    if manifest.get("review"):
        verified_review(manifest["review"])
        reviewed = read_json(reference(manifest["design_proposals"]))
    candidates = deepcopy(manifest["structures"])
    history = {"schema_version": 1, "design_manifest": design, "max_recovery_rounds": limit,
               "candidate_budget": manifest["candidate_budget"], "candidate_source": manifest["candidate_source"],
               "rounds": [], "intake_rejections": list(manifest.get("intake_rejections", []))}
    retry = set()
    for number in range(limit + 1):
        folder = base / "recovery" / f"round-{number}"
        settings = {"fmax_eV_A": [0.03, 0.01, 0.003][number], "supercell": [number + 2] * 3}
        round_design = folder / "design/manifest.json"
        added = []
        if round_design.is_file():
            current = read_json(round_design)
            if (current.get("recovery_design") != design or current.get("recovery_bte") != run_bte
                    or current.get("convergence") != settings
                    or any(current.get(key) != value for key, value in manifest.items()
                           if key not in {"structures", "intake_rejections"})
                    or current["structures"][:len(candidates)] != candidates):
                raise ValueError("Recovery inputs changed. Start a fresh study.")
            candidates = current["structures"]
            history["intake_rejections"] = current.get("intake_rejections", [])
        else:
            if number:
                remaining = manifest["candidate_budget"] - len(candidates)
                if remaining > 0:
                    excluded = {row["structure"]["sha256"] for row in candidates}
                    source = manifest["candidate_source"]
                    if source != "generate":
                        added = workflow.workspace_inputs(manifest["material_scope"], remaining, reviewed,
                            excluded=excluded, rejections=history["intake_rejections"], candidate_path=manifest.get("candidate_path"))
                    if len(added) < remaining and source != "workspace" and not manifest.get("candidate_path"):
                        try:
                            added.extend(workflow.design_inputs(manifest["material_scope"], manifest["target"],
                                remaining - len(added), folder, run, reviewed, known=[*candidates, *added], seed=1337 + number))
                        except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
                            history["intake_rejections"].append({"stage": "generation", "reason": str(exc)})
                    added = [row for row in added if row["structure"]["sha256"] not in excluded]
                    candidates.extend(added)
                if not retry and not added:
                    history["stop_reason"] = ("candidate_budget_exhausted" if remaining == 0
                                              else "candidate_source_exhausted")
                    break
            current = {**manifest, "structures": deepcopy(candidates), "recovery_design": design,
                       "recovery_bte": run_bte, "convergence": settings,
                       "intake_rejections": history["intake_rejections"]}
            write_json(round_design, current)
        ids = [row["candidate_id"] for row in candidates]
        hashes = [row["structure"]["sha256"] for row in candidates]
        if (len(ids) > manifest["candidate_budget"] or len(ids) != len(set(ids))
                or len(hashes) != len(set(hashes))):
            raise ValueError("Recovery candidates exceed the budget or repeat a previous candidate")
        if not (folder / "screening/summary.json").is_file():
            workflow.simulate_once(folder, manifest["target"], run, run_bte,
                                   fmax=settings["fmax_eV_A"], supercell=number + 2)
        summary = checked_round(folder, design)
        screening = read_json(reference(summary["screening_identity"]))
        previous = set(history["rounds"][-1]["candidate_ids"]) if history["rounds"] else set()
        history["rounds"].append({"round": number, "convergence": settings, "candidate_ids": ids,
            "added_candidates": [cid for cid in ids if cid not in previous] if number else [],
            "summary": file_identity(folder / "screening/summary.json"),
            "experiment_candidates": summary["experiment_candidates"], "negative_modes": summary["negative_modes"]})
        retry = retry_candidates(summary, screening)
        if summary["experiment_candidates"]:
            history["stop_reason"] = "eligible_candidates_found"
            break
    history.setdefault("stop_reason", "recovery_limit_reached" if limit else "recovery_disabled")
    history["evaluated_candidates"] = len(candidates)
    history["remaining_candidate_budget"] = manifest["candidate_budget"] - len(candidates)
    history["next_actions"] = []
    if not summary["experiment_candidates"]:
        if any(summary["negative_modes"].values()):
            history["next_actions"].append("Review the retained negative-frequency samples and convergence evidence before preparation.")
        if screening["unresolved"] or summary["phonon_gaps"] or summary["bte_mode"] == "unverified":
            history["next_actions"].append("Resolve the recorded calculation or environment failures, then start a new study with the checked inputs.")
        history["next_actions"].append("Supply additional in-scope structures or approve a new candidate budget and study after reviewing these results.")
    recovery = file_identity(write_json(base / "recovery.json", history))

    # Keep round receipts immutable and rebuild the public selection against its published identity.
    out = base / "screening"
    workspace_path(out, output=True).mkdir(parents=True, exist_ok=True)
    final = Path(history["rounds"][-1]["summary"]["path"]).parent.parent
    for name in ("screening.json", "screening_input.json", "comparison.csv", "phonon_index.json"):
        shutil.copyfile(final / "screening" / name, out / name)
    for name in ("relaxed_manifest.json", "predictions_manifest.json"):
        shutil.copyfile(final / name, base / name)
    summary.update(design_manifest=design, screening_json=(out / "screening.json").as_posix(),
                   comparison_csv=(out / "comparison.csv").as_posix(),
                   screening_identity=file_identity(out / "screening.json"),
                   phonon_index=(out / "phonon_index.json").as_posix(), recovery=recovery,
                   stop_reason=history["stop_reason"], next_actions=history["next_actions"])
    matrix = read_json(reference(summary["experiment_matrix"]))
    matrix["screening"] = summary["screening_identity"]
    summary["experiment_matrix"] = file_identity(write_json(out / "experiment_matrix.json", matrix))
    from feedback_data import candidate, template
    selected = [row for row in screening["shortlist"] if row["candidate_id"] in summary["experiment_candidates"]]
    intake = [candidate(row, 1, summary["screening_identity"], screening["temperature_K"]) for row in selected]
    summary["measurement_template"] = file_identity(template(out / "measurements_template.csv", intake))
    write_json(out / "summary.json", summary)
    return summary
