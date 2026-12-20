"""Desktop stages shared by inverse design and screening of existing CIFs."""
from pathlib import Path
import re
from uuid import uuid4

from common import file_identity, read_json, workspace_path, write_csv, write_json
from literature_design import experiment_context, proposals, verified_review
from material_scope import composition, matches, scope_for
from phonon_checks import phonon_rows
from screening import reference
from thermal_target import PROPERTY, UNIT, assessment, describe, finite, rank_key, target_spec

DEMO = Path("ag-chalcogenide-thermal/precomputed/screening_300k_demo.json")


def demo_inputs(scope, budget):
    """Replay the original inputs only. Never rewrite an identity or invent a relaxation."""
    data = read_json(DEMO)
    groups = {}
    for row in data["rows"]:
        if not matches(scope, row["formula"]):
            continue
        identity = row["input_identity"]
        if (identity != file_identity(row["input"]) or row["temperature_K"] != 300
                or not finite(row["thermal_conductivity_W_mK"], positive=True)
                or set(composition(row["formula"])) != set(row["elements"])):
            raise ValueError("Demo input, temperature or value is inconsistent")
        cid = "demo-" + identity["sha256"][:12]
        item = groups.setdefault(cid, {"candidate_id": cid, "formula": row["formula"],
            "data_origin": "precomputed_demo", "structure": identity, "predictions_W_mK": {}})
        if item["formula"] != row["formula"] or row["method"] in item["predictions_W_mK"]:
            raise ValueError("Inconsistent demo prediction")
        item["predictions_W_mK"][row["method"]] = row["thermal_conductivity_W_mK"]
    return list(groups.values())[:budget]


def workspace_inputs(scope, budget, reviewed=None):
    paths = sorted(p for p in Path(".").rglob("*.cif") if not any(
        part.startswith(".") or part in {"results", "ag-chalcogenide-thermal"} for part in p.parts))
    if not paths:
        return []
    from pymatgen.core import Structure
    records = {}
    seeds = [composition(p["formula"]) for p in (reviewed or {}).get("proposals", [])]
    for path in paths:
        structure = Structure.from_file(workspace_path(path))
        formula = structure.composition.reduced_formula
        if not structure.is_ordered or not matches(scope, formula):
            continue
        identity = file_identity(path)
        cid = "ws-" + identity["sha256"][:16]
        records[cid] = {"candidate_id": cid, "formula": formula,
                        "elements": sorted(composition(formula)), "structure": identity,
                        "origin_type": "database", "structure_version": 1,
                        "origins": [{"source": "workspace", "source_id": identity["path"]}]}
        if not seeds and len(records) == budget:
            break
    def priority(row):
        formula = composition(row["formula"])
        return seeds.index(formula) if formula in seeds else len(seeds)
    return sorted(records.values(), key=priority)[:budget]


def design_inputs(scope, target, budget, folder, run, reviewed=None):
    proposal_path = Path("inputs/design_proposals.json")
    if reviewed and reviewed["proposals"]:
        choices = reviewed["proposals"]
    elif "formula" in scope:
        choices = [{"formula": scope["formula"], "basis": "user_specified"}]
    elif not reviewed and workspace_path(proposal_path).is_file():
        request = read_json(proposal_path)
        if target_spec(request) != target:
            raise ValueError("Formula proposals have a different design objective")
        choices = request["proposals"][:budget]
        for choice in choices:
            if (not matches(scope, choice["formula"]) or not choice.get("rationale", "").strip()
                    or not choice.get("evidence")):
                raise ValueError("Each proposal needs an in-scope formula, rationale and supporting artifacts")
            choice["evidence"] = [file_identity(reference(ref)) for ref in choice["evidence"]]
    else:
        choices = []
    rows = []
    for index, choice in enumerate(choices):
        amount = budget // len(choices) + (index < budget % len(choices))
        out = folder / f"generate-{index}"
        result = run("crystal-generation", "generate-crystals",
                     ["--formula", choice["formula"], "--num-samples", str(amount),
                      "--max-new-tokens", "800", "--out-dir", out.as_posix()], timeout=540)
        if not (out / "generation.json").is_file():
            raise RuntimeError(f"CrystaLLM generation failed for {choice['formula']}. Check {out}/execution.json.")
        if result.returncode not in (0, 3):
            # Rejection of one composition need not erase other valid compositions.
            if read_json(out / "generation.json").get("status") == "failed":
                continue
            raise RuntimeError(f"Generation failed. Inspect {out}/execution.json.")
        for row in read_json(out / "generation.json")["structures"][:amount]:
            if composition(row["formula"]) != composition(choice["formula"]) or not matches(scope, row["formula"]):
                raise ValueError("Generated CIF does not match the design composition")
            reference(row["structure"])
            rows.append({**row, "generation": {**row["generation"], "proposal": choice}})
    return rows


def review_input(raw, base, material, run, language="zh"):
    source = workspace_path(raw)
    if source.is_file() and source.name == "Evidence.json":
        return source
    out = base / "review"
    result = run("literature-review", "build-review",
                 ["--input", str(source), "--topic", material, "--language", language, "--out-dir", out.as_posix()], timeout=900)
    if result.returncode not in (0, 3):
        raise RuntimeError("Literature intake failed. Inspect the source files and review logs.")
    receipt = read_json(out / "review_receipt.json")
    if receipt["status"] != ("partial" if result.returncode == 3 else "completed"):
        raise ValueError("The literature review receipt is inconsistent")
    return reference(receipt["evidence"])


def start(base, material, target, temperature, budget, demo, run, *, design=False, review_path=None,
          source="auto", language="zh", evidence_type="measured", substitute=None, bte=False):
    objective = target_spec({"target": target, "temperature_K": float(temperature)})
    if not float(budget).is_integer() or not 1 <= float(budget) <= 20:
        raise ValueError("Candidate budget must be an integer from 1 to 20")
    budget = int(float(budget))
    scope = scope_for(material)
    run_id = "thermal-" + uuid4().hex
    folder = base / run_id
    reviewed = None
    if source not in {"auto", "generate", "workspace"}:
        raise ValueError("Choose auto, generate or workspace for the candidate source")
    if substitute and (not review_path or source != "generate"):
        raise ValueError("A substitution requires a review and explicit generation")
    if review_path:
        if demo or not design:
            raise ValueError("Use live inverse design to link literature. Do not mix a demo with a review.")
        evidence = review_input(review_path, folder, material, run, language)
        reviewed = proposals(evidence, material, objective, float(temperature), budget, evidence_type, substitute)
        write_json(folder / "design_proposals.json", reviewed)
        if substitute and not reviewed["proposals"]:
            raise ValueError("No comparable literature seed supports the requested substitution")
    if demo:
        rows = demo_inputs(scope, budget)
        origin = "precomputed_demo"
    else:
        rows = workspace_inputs(scope, budget, reviewed) if source != "generate" else []
        origin = "workspace"
        if not rows and design and source != "workspace":
            rows = design_inputs(scope, objective, budget, folder, run, reviewed)
            origin = "generated_candidate"
    if not rows:
        raise ValueError(f"No in-scope candidates. Supply matching ordered CIFs or an exact formula, or inspect "
                         f"the review and generation rejections in {folder}. A family alone cannot identify a crystal.")
    manifest = {"schema_version": 1, "run_id": run_id, "material_system": material, "material_scope": scope,
                "required_elements": scope["required_elements"], "target": objective, "property": PROPERTY,
                "unit": UNIT, "temperature_K": 300, "candidate_budget": budget, "data_origin": origin,
                "structures": rows}
    if reviewed:
        manifest.update(review=reviewed["review"], design_proposals=file_identity(folder / "design_proposals.json"))
    if demo:
        manifest["demo_source"] = file_identity(DEMO)
    if design:
        manifest["workflow"] = "inverse-design"
        manifest["candidate_source"] = source
        manifest["language"] = language
        manifest["study_options"] = {"literature_input": str(review_path) if review_path else None,
                                     "evidence_type": evidence_type, "substitute": substitute, "bte": bte}
        write_json(base / "design/manifest.json", manifest)
    else:
        relax(base, manifest, run)
    return {"run_id": run_id, "candidate_count": len(rows), "data_origin": origin, "target": objective,
            "candidate_cifs": [row["structure"]["path"] for row in rows]}


def stage_dir(base, manifest):
    if not re.fullmatch(r"thermal-[a-f0-9]{32}", manifest["run_id"]):
        raise ValueError("Invalid run ID")
    folder = base / manifest["run_id"]
    workspace_path(folder, output=True)
    return folder


def relax(base, manifest, run):
    folder = stage_dir(base, manifest)
    if manifest["data_origin"] != "precomputed_demo":
        for i, row in enumerate(manifest["structures"]):
            out = folder / f"relax-{i}-{uuid4().hex[:8]}"
            reference(row["structure"])
            res = run("structure-optimization", "relax-structure",
                      ["--input", row["structure"]["path"], "--relax-cell", "--fmax", "0.03",
                       "--max-steps", "500", "--out-dir", out.as_posix()], timeout=480)
            if res.returncode != 0:
                row["failure"] = "Relaxation failed or did not converge"
                continue
            doc = read_json(out / "relaxation.json")
            if doc.get("converged") is not True or doc["input_identity"] != row["structure"]:
                row["failure"] = "Unverified relaxation"
                continue
            reference(doc["structure_identity"])
            row.update(relaxation=file_identity(out / "relaxation.json"), relaxed_structure=doc["structure_identity"])
    write_json(base / "relaxed_manifest.json", manifest)


def predict(base, run):
    manifest = read_json(base / "relaxed_manifest.json")
    folder = stage_dir(base, manifest)
    if manifest["data_origin"] != "precomputed_demo":
        for i, row in enumerate(manifest["structures"]):
            if row.get("failure"):
                continue
            reference(row["relaxed_structure"])
            out = folder / f"kappa-{i}-{uuid4().hex[:8]}"
            res = run("thermal-conductivity", "predict-conductivity",
                      ["--input", row["relaxed_structure"]["path"], "--method", "both", "--temperature", "300",
                       "--out-dir", out.as_posix()], timeout=240)
            if res.returncode != 0:
                row["failure"] = "Prediction failed"
                continue
            row["prediction"] = file_identity(out / "thermal_conductivity.json")
    write_json(base / "predictions_manifest.json", manifest)
    return {"predicted_count": sum("prediction" in row for row in manifest["structures"]),
            "data_origin": manifest["data_origin"]}


def rank(base, target, run, *, design=False):
    manifest = read_json(base / "predictions_manifest.json")
    out = base / "screening"
    objective = target_spec({"target": target, "temperature_K": manifest["temperature_K"]})
    rows = manifest.pop("structures")
    if manifest["data_origin"] == "precomputed_demo":
        reference(manifest["demo_source"])
        if demo_inputs(manifest["material_scope"], manifest["candidate_budget"]) != rows:
            raise ValueError("Demo provenance changed")
        for row in rows:
            value = row["predictions_W_mK"]["kappa_p"]
            row["distance_W_mK"], row["match"], row["eligible"] = assessment(objective, value)
        rows.sort(key=lambda r: (rank_key(objective, r["predictions_W_mK"]["kappa_p"]), r["candidate_id"]))
        screening = {**manifest, "target": objective, "status": "demo", "ranking_method": "kappa_p",
                     "candidates": rows, "shortlist": [], "generated_alternatives": [],
                     "demo_selection": [r for r in rows if r["eligible"]]}
        write_json(out / "screening.json", screening)
        write_csv(out / "comparison.csv", rows)
    else:
        path = out / "screening_input.json"
        write_json(path, {**manifest, "target": objective, "recommendation_limit": 3 if design else 5,
                          "candidates": rows})
        res = run("thermal-screening", "rank-candidates",
                  ["--manifest", path.as_posix(), "--out-dir", out.as_posix()], timeout=120)
        if res.returncode not in (0, 3):
            raise RuntimeError("No usable screening results. Inspect ranking and calculation logs.")
        screening = read_json(out / "screening.json")
        expected = {"partial"} if res.returncode == 3 else {"completed", "no_match"}
        if screening["manifest"] != file_identity(path) or screening["status"] not in expected:
            raise ValueError("Screening result is stale or inconsistent")
    return screening


def simulate(base, target, run, run_bte, *, material=None, temperature=300, demo=None, budget=None):
    manifest = read_json(base / "design/manifest.json")
    if (target_spec({"target": target, "temperature_K": float(temperature)}) != manifest["target"]
            or (material is not None and scope_for(material) != manifest["material_scope"])
            or (demo is not None and demo != (manifest["data_origin"] == "precomputed_demo"))
            or (budget is not None and float(budget) != manifest["candidate_budget"])):
        raise ValueError("Design inputs changed. Re-run the design stage.")
    review = verified_review(manifest["review"]) if manifest.get("review") else None
    relax(base, manifest, run)
    predict(base, run)
    screening = rank(base, target, run, design=True)
    out = base / "screening"
    folder = stage_dir(base, manifest) / uuid4().hex[:8]
    shortlist = screening["shortlist"]
    summary = {"design_manifest": file_identity(base / "design/manifest.json"),
               "run_id": manifest["run_id"], "status": screening["status"], "target": screening["target"],
               "data_origin": manifest["data_origin"], "top_candidate": shortlist[0]["candidate_id"] if shortlist else None,
               "screening_json": (out / "screening.json").as_posix(), "comparison_csv": (out / "comparison.csv").as_posix(),
               "screening_identity": file_identity(out / "screening.json"),
               "experiment_candidates": [], "phonon_gaps": [], "negative_modes": {}, "bte_mode": "skipped",
               "phonon_index": (out / "phonon_index.json").as_posix(), "transport_json": None}
    index = {"schema_version": 1, "analyses": []}
    stable = []
    for i, row in enumerate(shortlist + screening["generated_alternatives"]):
        path = folder / f"phonon-{i}"
        res = run("phonon-analysis", "calculate-phonon",
                  ["--input", row["relaxed_structure"]["path"], "--supercell", "2", "2", "2",
                   "--out-dir", path.as_posix()], timeout=480)
        cid = row["candidate_id"]
        if res.returncode != 0:
            summary["phonon_gaps"].append(cid)
            continue
        item = {"candidate_id": cid, "artifact": file_identity(path / "phonon.json")}
        index["analyses"].append(item)
        modes, _ = phonon_rows({"schema_version": 1, "analyses": [item]}, [row])
        summary["negative_modes"][cid] = modes[cid]["negative_count"]
        if modes[cid]["negative_count"] == 0 and row in shortlist:
            stable.append(row)
    write_json(out / "phonon_index.json", index)
    summary["experiment_candidates"] = [row["candidate_id"] for row in stable]
    if run_bte and stable:
        selected = stable[0]
        path = folder / "transport"
        summary.update(bte_candidate=selected["candidate_id"], bte_mode="unverified", experiment_candidates=[])
        res = run("thermal-conductivity", "calculate-transport",
                  ["--input", selected["relaxed_structure"]["path"], "--temperature", "300",
                   "--timeout-seconds", "900", "--out-dir", path.as_posix()], timeout=960)
        if res.returncode == 0:
            doc = read_json(path / "transport.json")
            value = doc.get("thermal_conductivity_W_mK")
            if (doc.get("status") == "completed" and doc.get("converged") is True
                    and doc.get("method") == "phono3py_rta" and doc.get("temperature_K") == 300
                    and doc.get("unit") == UNIT and doc.get("input_identity") == selected["relaxed_structure"]
                    and doc.get("model_sha256") == read_json(reference(selected["relaxation"]))["model_sha256"]
                    and finite(value, positive=True)):
                eligible = assessment(screening["target"], value)[2]
                summary.update(bte_mode="live_mattersim_phono3py", bte_value_W_mK=value,
                               transport_json=(path / "transport.json").as_posix(), transport=file_identity(path / "transport.json"),
                               experiment_candidates=[selected["candidate_id"]] if eligible else [])
    if summary["phonon_gaps"] or summary["bte_mode"] == "unverified":
        summary["status"] = "partial"
    if review:
        summary.update(review=manifest["review"], search_summary=review["search_summary"],
                       design_proposals=manifest["design_proposals"], review_status=review["status"])
        if review["status"] != "complete":
            summary["status"] = "partial"
    summary["plan_inputs"] = [
        plan_input(row, screening, review)
        for row in stable if row["candidate_id"] in summary["experiment_candidates"]
    ]
    write_json(out / "experiment_matrix.json", {
        "run_id": manifest["run_id"], "status": "unexecuted" if summary["plan_inputs"] else "no_candidates",
        "target": screening["target"], "plans": summary["plan_inputs"],
        "screening": summary["screening_identity"], "review": manifest.get("review")})
    summary["experiment_matrix"] = file_identity(out / "experiment_matrix.json")
    from feedback_data import candidate, template
    intake = [candidate(row, 1, summary["screening_identity"], screening["temperature_K"])
              for row in stable if row["candidate_id"] in summary["experiment_candidates"]]
    summary["measurement_template"] = file_identity(template(out / "measurements_template.csv", intake))
    write_json(out / "summary.json", summary)
    return summary


def plan_input(row, screening, review):
    """Seed a conditional experiment matrix, leaving unsupported preparation details open."""
    target = screening["target"]
    direction = target["kind"]
    controls = ["Compare a phase-matched reference sample at the same temperature and orientation."]
    if direction == "minimize":
        controls.append("Match porosity and quantify secondary phases before interpreting suppression.")
    elif direction == "maximize":
        controls.append("Check purity, contact resistance and grain boundaries before interpreting enhancement.")
    bounded = direction not in ("minimize", "maximize", "point") or any(k in target for k in ("min", "max", "tolerance"))
    rule = f"Assess {describe(target)} W/(m K) with uncertainty. Flag boundary overlap for review."
    if not bounded:
        rule = f"Compare {describe(target)} against the reference with uncertainty. No pass/fail cutoff was specified."
    return {"schema_version": 1, "candidate_id": row["candidate_id"], "origin_type": row["origin_type"],
            "formula": row["formula"], "relaxed_structure": row["relaxed_structure"],
            "temperature_K": screening["temperature_K"], "target": target,
            "route_basis": "hypothesis", "parameters": [], "equipment": [], "precursors": [], "steps": [],
            "controls": controls, "replicates": None, "execution": "unexecuted",
            "lattice_validation": ["Record diffusivity, density and heat capacity on matched samples.",
                                   "Justify electronic and other contributions before isolating lattice conductivity."],
            "uncertainty": ["Propagate measurement and separation uncertainty. Report independent batches separately."],
            "verification": ["Confirm the target phase by XRD. Record texture, sample geometry and density."],
            "decision_criteria": [rule],
            "limitations": ["Review phase stability, facility constraints and sources before specifying a route."],
            **experiment_context(review, row)}
