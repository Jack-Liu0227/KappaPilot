"""Deliver checked proposals and reports. Never convert a prediction into a lab result."""
import os
from pathlib import Path
from urllib.parse import quote

from common import file_identity, read_json, workspace_path, write_json, write_text
from literature_design import verified_review
from screening import experiment_review, reference, replay
from thermal_target import describe


def inputs(base):
    manifest = read_json(base / "design/manifest.json")
    summary = read_json(base / "screening/summary.json")
    if (summary["design_manifest"] != file_identity(base / "design/manifest.json")
            or summary["run_id"] != manifest["run_id"] or summary["target"] != manifest["target"]
            or summary["data_origin"] != manifest["data_origin"]
            or summary["screening_identity"] != file_identity(base / "screening/screening.json")):
        raise ValueError("Screening and design belong to different runs")
    screening = read_json(reference(summary["screening_identity"]))
    for field in ("experiment_matrix", "measurement_template"):
        reference(summary[field])
    if manifest.get("review"):
        verified_review(manifest["review"])
        reference(manifest["design_proposals"])
        if summary.get("review_receipt"):
            reference(summary["review_receipt"])
    if manifest["data_origin"] == "precomputed_demo":
        if screening["status"] != "demo" or summary["experiment_candidates"] or summary["plan_inputs"]:
            raise ValueError("Demo data cannot authorize experiments")
    else:
        _, checked = replay(screening)
        allowed = experiment_review(base / "screening/screening.json", checked)
        if allowed is None or allowed != set(summary["experiment_candidates"]):
            raise ValueError("The experiment selection changed after screening")
        if summary.get("recovery"):
            from workflow_recovery import verify_recovery
            verify_recovery(summary["recovery"], summary["design_manifest"])
    return manifest, summary, screening


def link(base, ref):
    return quote(Path(os.path.relpath(reference(ref), workspace_path(base))).as_posix(), safe="/.-_")


def proposed_plan(seed):
    """Propose a verification design. Leave candidate-specific synthesis conditions open."""
    return {**seed, "replicates": 3,
            "replicate_basis": "Proposed independent preparations per arm for an initial variance estimate. "
                               "Reassess the sample size from pilot variability before drawing conclusions.",
            "equipment": ["XRD", "density measurement", "thermal diffusivity and heat capacity instruments",
                          "electrical transport measurement"],
            "steps": ["Check the proposed structure against phase and facility constraints. "
                      "Approve precursors and processing conditions before any preparation.",
                      "Prepare independent candidate and phase-matched reference specimens only after review.",
                      "Check phase, density and orientation. Quarantine mismatched specimens.",
                      "Measure thermal and electrical transport at the target temperature. "
                      "Report total and electronic contributions separately before calculating lattice conductivity."],
            "limitations": [*seed["limitations"], "The replicate count and equipment list are proposals. "
                            "No candidate-specific processing conditions have been established."]}


def plan_text(base, plan, verified, zh, prediction):
    heading = f"## {plan['formula']} · {plan['candidate_id']}"
    label = describe(plan["target"], zh)
    lines = [heading, "", f"{label} W/(m K) · {plan['temperature_K']} K", ""]
    lines += [f"[{'目标结构' if zh else 'Target structure'}]({link(base, plan['relaxed_structure'])}) · "
              f"AI4Kappa Kappa-P {'预测' if zh else 'prediction'} {prediction:.4g} W/(m K)", ""]
    if zh:
        lines += ["1. 核对目标晶相、相稳定性和设备条件。前驱体及制备参数待审定，暂不执行制备。",
                  "2. 建议候选组和同相参照组各独立制备 3 批，依据初测方差重新评估样本量。",
                  "3. 用 XRD 核对晶相，记录密度、孔隙率和取向。偏离目标晶相的样品单独记录。",
                  "4. 在相同温度和方向测量热扩散率、密度、比热和电输运。分离电子贡献，传播测量和分离误差。",
                  "5. 依据上述目标与参照组比较。若不确定度跨越阈值，暂缓判定。"]
        if plan["target"]["kind"] == "minimize":
            lines.append("低热导率组需匹配孔隙率，排查第二相造成的表观降低。")
        elif plan["target"]["kind"] == "maximize":
            lines.append("高热导率组需核对纯度、晶界和接触热阻。")
        lines += ["", "待核实项 " + ", ".join(verified["unresolved"])]
    else:
        lines += [f"{i}. {step}" for i, step in enumerate(plan["steps"], 1)]
        lines += ["", "Propose three independent batches per arm. Reassess the sample size after the pilot.",
                  *plan["controls"], *plan["decision_criteria"], "Unresolved " + ", ".join(verified["unresolved"])]
    for src in plan.get("analogue_sources", []):
        terms = [*src.get("conditions_for_review", []), *src.get("characterization", [])]
        lines.append(("类比文献，须核对晶相与适用性" if zh else "Analogue only. Check phase and applicability") +
                     f" · [{src['paper_id']}]({link(base, src['fulltext'])}) · {src['process']} " +
                     f"[{src['start']}, {src['end']})")
        if terms:
            lines.append(("原文中待复核的条件和表征，不能直接采用 " if zh else
                          "Conditions and methods in this passage, pending review only ") + ", ".join(terms))
    return lines


def prepare(base, run):
    manifest, summary, screening = inputs(base)
    predictions = {row["candidate_id"]: row["predictions_W_mK"]["kappa_p"] for row in screening["shortlist"]}
    zh = manifest["language"] == "zh"
    lines = ["# 待审核的实验验证方案" if zh else "# Proposed experiments for review", ""]
    checked = []
    for index, seed in enumerate(summary["plan_inputs"], 1):
        out = base / "experiment" / f"candidate-{index}"
        plan = proposed_plan(seed)
        plan_path = write_json(out / "plan.json", plan)
        evidence = write_json(out / "evidence.json", {"schema_version": 1, "sources": []})
        result = run("synthesis-planning", "check-plan",
                     ["--plan", plan_path, "--evidence", evidence, "--out-dir", out,
                      "--screening", base / "screening/screening.json", "--phonons", base / "screening/phonon_index.json"])
        if result.returncode not in (0, 3) or not (out / "checked-plan.json").is_file():
            raise RuntimeError(f"Plan check failed. Inspect {out}/execution.json")
        ref = file_identity(out / "checked-plan.json")
        verification = read_json(ref["path"])
        if (verification["plan"] != plan or verification["inputs"]["screening"] != summary["screening_identity"]
                or verification["status"] != ("partial" if result.returncode == 3 else "completed")):
            raise ValueError("Plan check output differs from the current proposal")
        checked.append(ref)
        lines.extend(plan_text(base, plan, verification, zh, predictions[seed["candidate_id"]]))
        lines.extend(["", f"[{plan['candidate_id']}](experiment/candidate-{index}/checked-plan.json)", ""])
    if not checked:
        lines += ["没有候选通过当前筛选及验证门槛，未生成制备方案。" if zh else
                  "No candidate cleared the experiment gates. No preparation is proposed.",
                  f"\n{summary['status']} · {summary['bte_mode']} · [screening](screening/summary.json)"]
    note = file_identity(write_text(base / "experiment-plan.md", "\n".join(lines) + "\n"))
    result = {"execution": "unexecuted", "plans": checked, "plan_report": note,
              "summary": file_identity(base / "screening/summary.json"),
              "design": file_identity(base / "design/manifest.json"),
              "phonons": file_identity(base / "screening/phonon_index.json")}
    write_json(base / "experiment/checked.json", result)
    return result


def evidence_review(summary, checked, screening, zh):
    items = []
    for row in screening["shortlist"]:
        cid = row["candidate_id"]
        negative = summary["negative_modes"].get(cid)
        if negative is None:
            finding, action = (("缺少声子结果", "补算并检查输出") if zh else
                               ("Missing phonon data", "Repeat the phonon calculation and verify its output"))
        elif negative:
            finding, action = ((f"采样负频数 {negative}", "暂缓制备，检查弛豫和超胞收敛性") if zh else
                               (f"{negative} negative samples", "Withhold preparation. Check relaxation and supercell convergence"))
        elif cid not in summary["experiment_candidates"]:
            finding, action = (("未通过输运或目标约束", "核对输运结果及目标限制") if zh else
                               ("Transport or objective gate unmet", "Check transport evidence and target bounds"))
        else:
            finding, action = (("已入选实验验证", "先核实制备路线、目标晶相和参照组") if zh else
                               ("Selected for validation", "Review preparation route, target phase and control first"))
        items.append({"observation": f"{row['formula']} ({cid}) · {finding}", "action": action,
                      "evidence": [checked["summary"], checked["phonons"], row["prediction"]]})
    if not items:
        items.append({"observation": "无符合条件的候选" if zh else "Empty shortlist",
                      "action": "核查输入和筛选限制" if zh else "Review inputs and constraints",
                      "evidence": [summary["screening_identity"]]})
    for row in screening.get("unresolved", []):
        items.append({"observation": f"{row['candidate_id']} · {row['reason']}",
                      "action": "Resolve the recorded calculation or input failure before another study.",
                      "evidence": [summary["screening_identity"]]})
    if summary.get("review_export_gaps"):
        items.append({"observation": "Literature exports are incomplete. " + str(summary["review_export_gaps"]),
                      "action": "Prepare the missing document dependencies and rerun the review exports.",
                      "evidence": [summary["review_receipt"]]})
    if summary.get("recovery"):
        history = read_json(reference(summary["recovery"]))
        items.append({"observation": f"{len(history['rounds'])} screening rounds, "
                     f"{history['evaluated_candidates']} / {history['candidate_budget']} candidates. "
                     f"Stopped with {history['stop_reason']}.",
                     "action": " ".join(history["next_actions"]) or "Review the selected candidate evidence and proposed experiment.",
                     "evidence": [summary["recovery"]]})
    return {"schema_version": 1, "items": items}


def deliver(base, run):
    manifest, summary, screening = inputs(base)
    checked = read_json(base / "experiment/checked.json")
    for ref in [checked["summary"], checked["design"], checked["phonons"], checked["plan_report"], *checked["plans"]]:
        reference(ref)
    if (checked["summary"] != file_identity(base / "screening/summary.json")
            or checked["design"] != file_identity(base / "design/manifest.json")
            or [read_json(r["path"])["plan"]["candidate_id"] for r in checked["plans"]] != summary["experiment_candidates"]):
        raise ValueError("Rerun the experiment stage for the current screening")
    zh = manifest["language"] == "zh"
    report = {"schema_version": 1, "run_id": manifest["run_id"], "target": manifest["target"],
              "data_origin": summary["data_origin"], "screening": summary["screening_identity"],
              "review": manifest.get("review"), "design_proposals": manifest.get("design_proposals"),
              "checked": file_identity(base / "experiment/checked.json"), "plans": checked["plans"],
              "experiment_candidates": summary["experiment_candidates"],
              "comparison": file_identity(base / "screening/comparison.csv"),
              "measurements": summary["measurement_template"], "status": summary["status"]}
    if summary.get("recovery"):
        report.update(recovery=summary["recovery"], stop_reason=summary["stop_reason"],
                      next_actions=summary["next_actions"])
    if screening["status"] == "demo":
        text = ("# 演示回放，不能用于实验推荐" if zh else "# Demo replay only. No experiment recommendation.")
    else:
        out = base / "verified"
        audit = evidence_review(summary, checked, screening, zh)
        audit_path = write_json(base / "screening/decisions.json", audit)
        report["decisions"] = file_identity(audit_path)
        args = ["--screening", report["screening"]["path"], "--phonons", checked["phonons"]["path"],
                "--language", manifest["language"], "--reflection", audit_path, "--experiment-requested", "--out-dir", out]
        if checked["plans"]:
            args.extend(["--plans", *[ref["path"] for ref in checked["plans"]]])
        proc = run("research-report", "compose-research-report", args)
        if proc.returncode not in (0, 3) or not (out / "report.json").is_file():
            raise RuntimeError(f"Report verification failed. Inspect {out}/execution.json")
        delivery = read_json(out / "report.json")
        if (report["screening"] not in delivery["inputs"] or delivery["recommendations"] != report["experiment_candidates"]
                or delivery["status"] != ("partial" if proc.returncode == 3 else "completed")):
            raise ValueError("Verified report does not match the current study")
        for ref in [*delivery["inputs"], *delivery["delivery_files"], delivery["evidence_chain"]]:
            reference(ref)
        report.update(verified_report=delivery["report"], evidence_chain=delivery["evidence_chain"],
                      incomplete_reasons=delivery["incomplete_reasons"])
        if delivery["status"] == "partial":
            report["status"] = "partial"
        text = reference(delivery["report"]).read_text(encoding="utf-8")
        text = text.replace("](figures/", "](verified/figures/").replace("](supplementary.md)", "](verified/supplementary.md)")
        text += "\n\n" + ("## 实验入选依据与下一步" if zh else "## Experiment decisions and next steps") + "\n\n"
        text += "\n".join(f"- {item['observation']}. {item['action']}." for item in audit["items"]) + "\n"
        if report.get("recovery"):
            history = read_json(reference(report["recovery"]))
            text += "\n" + ("### 复核记录" if zh else "### Recovery history") + "\n\n"
            text += ("| 轮次 | 力阈值 (eV/angstrom) | 声子超胞 | 负频采样数 | 实验候选数 |\n" if zh else
                     "| Round | Force threshold (eV/angstrom) | Phonon supercell | Negative samples | Experiment candidates |\n")
            text += "| --- | --- | --- | --- | --- |\n"
            for item in history["rounds"]:
                settings = item["convergence"]
                counts = ", ".join(f"{cid} ({count})" for cid, count in item["negative_modes"].items()) or "-"
                text += (f"| [{item['round']}]({link(base, item['summary'])}) | {settings['fmax_eV_A']} | "
                         f"{'x'.join(map(str, settings['supercell']))} | {counts} | {len(item['experiment_candidates'])} |\n")
        if summary["negative_modes"]:
            text += ("\n声子判据见各候选的 dispersion.csv。仅对 Γ 点振型确认为整体平移、与其他模分离且频率绝对值不超过 10⁻⁵ THz 的三支声学模归零。原始频率保存在 raw_frequency_THz。"
                     if zh else "\nSee each dispersion.csv for raw_frequency_THz. Only isolated triplets at Gamma "
                     "verified as rigid translations within 1e-5 THz of zero are set to zero for screening.")
    if summary.get("review_receipt"):
        report.update(review_receipt=summary["review_receipt"], review_export_gaps=summary["review_export_gaps"])
        if summary["review_export_gaps"]:
            report["status"] = "partial"
            report.setdefault("incomplete_reasons", []).append("literature_export_gaps")
    links = ["[Comparison](screening/comparison.csv)", "[Experiment plan](experiment-plan.md)"]
    if report.get("evidence_chain"):
        links.append("[Evidence](verified/evidence_chain.json)")
    if report["experiment_candidates"]:
        links.append("[Measurement template](screening/measurements_template.csv)")
    for key in ("review", "review_receipt", "design_proposals", "decisions", "recovery"):
        if report.get(key):
            links.append(f"[{key}]({link(base, report[key])})")
    if report["review"]:
        receipt = read_json(reference(report["review"]).with_name("review_receipt.json"))
        report["review_exports"] = {}
        for name in ("Literature_Review.md", "Literature_Review.docx", "Literature_Review.pdf", "Literature_Summary.xlsx",
                     "Materials_Database.csv", "Synthesis_Database.csv"):
            ref = receipt.get("outputs", {}).get(name)
            if ref:
                links.append(f"[{name}]({link(base, ref)})")
                report["review_exports"][name] = ref
    text += "\n\n" + " · ".join(links) + "\n"
    report["report"] = file_identity(write_text(base / "report.md", text))
    write_json(base / "study.json", report)
    return report
