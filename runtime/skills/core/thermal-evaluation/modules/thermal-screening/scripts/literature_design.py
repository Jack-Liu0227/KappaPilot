"""Join first-party reviews to design, screening, experimental planning and reporting."""
from collections import defaultdict
from pathlib import Path
import re

from common import file_identity, read_json, workspace_path
from material_scope import SYMBOLS, composition, matches, scope_for
from thermal_target import assessment, rank_key, target_spec, UNIT, PROPERTY


def verify(ref):
    if not isinstance(ref, dict) or file_identity(ref["path"]) != ref:
        raise ValueError("Literature evidence changed. Rebuild the review and dependent stages.")
    return workspace_path(ref["path"])


def verified_review(ref):
    path = verify(ref)
    if read_json(path.with_name("review_receipt.json"))["evidence"] != ref:
        raise ValueError("The review differs from the recorded receipt")
    data = read_json(path)
    if data["schema_version"] != 1 or data["status"] not in ("complete", "partial"):
        raise ValueError("Use a versioned literature review")
    summary = read_json(verify(data["search_summary"]))
    for entry in summary["coverage"]:
        verify(entry["catalogue"])
    for group in summary["catalogues"]:
        verify(group["catalogue"])
    for paper in data["papers"]:
        if paper.get("source"):
            verify(paper["source"])
        if paper.get("text"):
            verify(paper["text"])
    return data


def proposals(path, material, target, temperature, budget, kind="measured", substitute=None):
    objective = target_spec({"target": target, "temperature_K": temperature}, transport=True)
    scope = scope_for(material)
    if not 1 <= budget <= 20 or kind not in ("measured", "calculated"):
        raise ValueError("Check candidate budget and evidence class")
    review_ref = file_identity(path)
    review = verified_review(review_ref)
    papers = {p["paper_id"]: p for p in review["papers"]}
    grouped = defaultdict(list)
    if substitute:
        parts = substitute.split("=")
        if len(parts) != 2 or len(set(parts)) != 2 or not set(parts) <= SYMBOLS:
            raise ValueError("A substitution needs two different elements")
        old, new = parts
    for row in review["thermal_benchmarks"]:
        ident, formula = row["paper_id"], row["formula"]
        if (row["temperature_K"] != temperature or row["evidence_type"] != kind
                or row["property"] != "lattice" or "fulltext" not in papers[ident] or not row["point_value"]):
            continue
        if substitute:
            if old not in composition(formula) or new in composition(formula):
                continue
            formula = re.sub(old + r"(?![a-z])", new, formula)
        if matches(scope, formula):
            grouped[formula].append(row)
    choices = []
    for formula, rows in grouped.items():
        # Prefer the least favorable observed value to avoid cherry-picking a single extreme.
        worst = max(rows, key=lambda r: rank_key(objective, r["conductivity_W_mK"]))
        refs = [papers[i]["fulltext"] for i in sorted({r["paper_id"] for r in rows})]
        baseline = worst["conductivity_W_mK"]
        reason = f"Test a structure against the {kind} baseline for {worst['formula']} at {temperature:g} K."
        if substitute:
            reason += f" Test {old} to {new} substitution as a hypothesis. Recheck valence and phase feasibility."
        choices.append({"formula": formula, "rationale": reason, "evidence": [review_ref, *refs],
                        "basis": "substitution_hypothesis" if substitute else "literature_seed",
                        "reference_formula": worst["formula"], "baseline_W_mK": baseline,
                        "baseline_in_bounds": assessment(objective, baseline)[2], "observations": rows,
                        "novelty_status": "unverified"})
    choices.sort(key=lambda c: (rank_key(objective, c["baseline_W_mK"]), c["formula"]))
    return {"schema_version": 1, "review": review_ref, "search_summary": review["search_summary"],
            "status": "completed" if choices and review["status"] == "complete" else "partial",
            "material_scope": scope, "property": PROPERTY, "unit": UNIT, "target": objective,
            "temperature_K": temperature, "evidence_type": kind, "proposals": choices[:budget],
            "limitations": ["Seeds are hypotheses. Confirm phase, direction, comparability and synthesis feasibility."],
            "gaps": [] if choices else ["No matching full-text baseline at the requested temperature and evidence type."]}


def experiment_context(review, row):
    if not review:
        return {}
    # The same formula does not establish the same phase, microstructure or synthesis route.
    formula = row["formula"]
    ids = {p["paper_id"]: p for p in review["papers"] if p.get("fulltext")}
    sources = []
    for item in review["synthesis"]:
        if item["formula"] and item["paper_id"] in ids and composition(item["formula"]) == composition(formula):
            paper = ids[item["paper_id"]]
            sources.append({"paper_id": item["paper_id"], "doi": paper["doi"], "basis": "analogue",
                            "fulltext": paper["fulltext"], "start": item["start"], "end": item["end"],
                            "page": item["page"], "process": item["process"],
                            "conditions_for_review": item.get("conditions", []),
                            "characterization": item.get("characterization", [])})
    return {"analogue_sources": sources, "review_status": review["status"]}
