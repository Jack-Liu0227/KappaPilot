"""Recheck the eligible experiment pool, then bind every observation to the frozen prediction."""
import csv
import math
from pathlib import Path
import re

from common import file_identity, read_json, workspace_path, write_csv
from feedback_model import outcome
from material_scope import composition
from phonon_checks import phonon_rows
from screening import experiment_review, reference, replay
from thermal_target import PROPERTY, UNIT

LOCKED = ["round", "screening_sha256", "candidate_id", "formula", "structure_sha256",
          "temperature_K", "property", "unit", "baseline_W_mK", "prior_W_mK"]
LAB = ["status", "sample_id", "orientation", "method", "value_W_mK", "uncertainty_W_mK",
       "evidence_path", "reason"]
STATES = {"measured", "failed", "excluded"}


def candidate(row, round_number, screening, temperature):
    value = row.get("thermal_conductivity_W_mK")
    if value is None:
        value = row["predictions_W_mK"]["kappa_p"]
    return {"round": round_number, "screening_sha256": screening["sha256"],
            "candidate_id": row["candidate_id"], "formula": row["formula"],
            "structure_sha256": row["relaxed_structure"]["sha256"],
            "temperature_K": temperature, "property": PROPERTY, "unit": UNIT,
            "baseline_W_mK": value, "prior_W_mK": value}


def safe(value):
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "@", "-")):
        return "'" + value
    return value


def spreadsheet(path, rows, columns):
    return write_csv(path, [{k: safe(r.get(k)) for k in columns} for r in rows], columns)


def template(path, rows, orientation=""):
    prepared = [{**row, "status": "pending", "orientation": orientation} for row in rows]
    return spreadsheet(path, prepared, LOCKED + LAB)


def pool(path, phonons=None):
    """Only consume checked shortlist entries. Replaying the manifest also validates the review."""
    path = workspace_path(path)
    identity = file_identity(path)
    document = read_json(path)
    if not document.get("manifest") or document.get("status") == "demo":
        raise ValueError("Feedback requires a live ranking with its original manifest")
    manifest, checked = replay(document)
    if manifest.get("data_origin") in ("precomputed_demo", "synthetic_demo"):
        raise ValueError("Demonstrations cannot train an experimental round")
    links = {"screening": identity, "manifest": document["manifest"]}
    allowed = experiment_review(path, checked)
    shortlist = checked["shortlist"]
    if allowed is not None:
        links["summary"] = file_identity(path.with_name("summary.json"))
        summary = read_json(links["summary"]["path"])
        if phonons and file_identity(phonons) != file_identity(summary["phonon_index"]):
            raise ValueError("Use the original phonon index for this run")
        phonons = summary["phonon_index"]
        shortlist = [r for r in shortlist if r["candidate_id"] in allowed]
    if checked["schema_version"] == 1:
        links["phonons"] = file_identity(phonons or path.with_name("phonon_index.json"))
        modes, _ = phonon_rows(read_json(links["phonons"]["path"]),
                               checked["shortlist"] + checked["generated_alternatives"])
        shortlist = [r for r in shortlist if modes.get(r["candidate_id"], {}).get("negative_count") == 0]
    elif phonons:
        raise ValueError("Transport screening already includes its phonon evidence")
    if not shortlist:
        raise ValueError("No verified experiment candidates. Review screening, phonons and transport first.")
    models = []
    seen, unique = {}, []
    for row in shortlist:
        if not row.get("formula") or not composition(row["formula"]):
            raise ValueError("Each experiment requires a formula")
        if checked["schema_version"] == 1:
            records = read_json(reference(row["prediction"]))["model_identities"]
            model = {name: ref["sha256"] for name, ref in records.items()}
        else:
            model = {"transport": read_json(reference(row["transport"]))["model_sha256"]}
        if models and model != models[0]:
            raise ValueError("Do not combine baselines from different model versions")
        models.append(model)
        key = row["relaxed_structure"]["sha256"]
        if key in seen:
            if composition(row["formula"]) != composition(seen[key]):
                raise ValueError("Conflicting formulas for one relaxed structure")
            continue
        seen[key] = row["formula"]
        unique.append(row)
    context = {"target": checked["target"], "temperature_K": checked["temperature_K"],
               "unit": UNIT, "property": PROPERTY, "ranking_method": checked["ranking_method"],
               "material_scope": manifest.get("material_scope"),
               "required_elements": sorted(manifest.get("required_elements", [])),
               "excluded_elements": sorted(manifest.get("excluded_elements", [])), "models": models[0]}
    return links, context, checked, unique


def check_source(ref):
    if file_identity(ref["path"]) != ref:
        raise ValueError("Frozen experimental evidence changed: " + ref["path"])
    return workspace_path(ref["path"])


def number(value, field):
    parsed = float(value)
    if not math.isfinite(parsed) or parsed <= 0:
        raise ValueError(f"{field} must be finite and positive")
    return parsed


def read_sheet(path, expected, previous, target):
    """A file may contain replicate rows. Never average a failed trial as a zero."""
    lookup = {safe(row["candidate_id"]): row for row in expected}
    ids = {row["sample_id"] for row in previous}
    orientations = {row["orientation"] for row in previous if row["status"] == "measured"}
    records = []
    identity = file_identity(path)
    with workspace_path(path).open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        if sorted(reader.fieldnames or []) != sorted(LOCKED + LAB):
            raise ValueError("Use the original measurement template columns exactly once")
        for i, raw in enumerate(reader, 2):
            if None in raw or None in raw.values():
                raise ValueError(f"Invalid column count on line {i}")
            row = {k: v.strip() for k, v in raw.items()}
            prior = lookup.get(row["candidate_id"])
            if prior is None:
                raise ValueError(f"Unknown or unselected candidate on line {i}")
            for key in LOCKED:
                matches = str(safe(prior[key])) == row[key]
                if key in {"temperature_K", "baseline_W_mK", "prior_W_mK"}:
                    matches = math.isclose(float(row[key]), prior[key], rel_tol=1e-12)
                if not matches:
                    raise ValueError(f"Line {i} changed locked field {key}")
            if row["status"] == "pending":
                if any(row[k] for k in LAB if k not in ("status", "orientation")):
                    raise ValueError(f"Line {i} has data but is still pending")
                continue
            if row["status"] not in STATES:
                raise ValueError(f"Invalid experiment status on line {i}")
            sid = row["sample_id"]
            if not re.fullmatch(r"[\w][\w.:-]{0,119}", sid) or sid in ids:
                raise ValueError(f"Each independent specimen needs a unique sample_id on line {i}")
            ids.add(sid)
            attachment = workspace_path(row["evidence_path"])
            if (not row["evidence_path"] or not attachment.is_file() or not attachment.stat().st_size
                    or attachment == workspace_path(path)):
                raise ValueError("Provide the original measurement or failure record separately")
            entry = {**prior, **{k: row[k] for k in ("status", "sample_id", "orientation", "method", "reason")},
                     "evidence": file_identity(attachment)}
            if row["status"] == "measured":
                if not row["orientation"] or not row["method"]:
                    raise ValueError("Record the measurement method and orientation")
                orientations.add(row["orientation"])
                if len(orientations) > 1:
                    raise ValueError("Do not pool observations from different orientations")
                value = number(row["value_W_mK"], "Lattice conductivity")
                error = number(row["uncertainty_W_mK"], "Standard uncertainty") if row["uncertainty_W_mK"] else None
                entry.update(value_W_mK=value, uncertainty_W_mK=error,
                             residual_W_mK=value - prior["prior_W_mK"],
                             assessment=outcome(target, value, error))
            elif row["value_W_mK"] or row["uncertainty_W_mK"] or not row["reason"]:
                raise ValueError("Failed and excluded trials need a reason and no numerical label")
            records.append(entry)
    if not records:
        raise ValueError("The measurement sheet contains no completed trials")
    check_source(identity)
    return identity, records
