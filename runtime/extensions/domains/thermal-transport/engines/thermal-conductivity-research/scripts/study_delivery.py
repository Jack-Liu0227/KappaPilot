"""Deliver checked proposals and reports. Never convert a prediction into a lab result."""
import os
from pathlib import Path
import sys
from urllib.parse import quote

from common import emit_substep, file_identity, read_json, workspace_path, write_json, write_text
from literature_design import verified_review
from screening import experiment_review, reference, replay
from thermal_target import describe

_SYNTH_SCRIPTS = Path(__file__).resolve().parents[2] / "synthesis-planning/scripts"
if _SYNTH_SCRIPTS.is_dir() and str(_SYNTH_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SYNTH_SCRIPTS))
from synthesis_prototypes import build_synthesis_prototype
from synthesis_rag import search_synthesis_passages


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


def proposed_plan(seed, *, zh=False, proto=None):
    """Propose a detailed STAR-Methods verification & synthesis SOP; mark all numeric recipe parameters proposed."""
    proto = proto or build_synthesis_prototype(
        seed["formula"],
        seed["temperature_K"],
        seed["target"]["kind"],
        cif_path=reference(seed["relaxed_structure"]),
        zh=zh,
    )
    return {
        **seed,
        "replicates": 3,
        "replicate_basis": (
            "Proposed independent preparations per arm for an initial variance estimate. "
            "Reassess the sample size from pilot variability before drawing conclusions."
        ),
        "precursors": proto["precursors"],
        "equipment": proto["equipment"],
        "steps": proto["steps"],
        "parameters": proto["parameters"],
        "verification": proto["verification"],
        "decision_criteria": proto["decision_criteria"],
        "limitations": [
            *seed["limitations"],
            "Precursor stoichiometry, thermal profiles, SPS pressures, and replicate counts are proposed engineering defaults; verify against DSC/phase diagram and facility SOP before lab execution.",
        ],
    }


def _clean_snippet(ref, start, end, limit=240):
    try:
        text = reference(ref).read_text(encoding="utf-8-sig")
        raw = " ".join(text[start:end].split())
        if len(raw) > limit:
            return raw[:limit - 1].rstrip() + "…"
        return raw
    except Exception:
        return ""


def _md_cell(value):
    return str(value or "").replace("\n", " ").replace("\r", " ").replace("|", r"\|").strip()


def _format_unresolved(items, zh):
    labels = {
        "parameters": "候选专用制备参数（需实验校核）" if zh else "Candidate-specific processing parameters",
        "precursors": "前驱体批次与纯度核验" if zh else "Precursor purity & supplier verification",
        "steps": "具体实验操作规程" if zh else "Detailed synthesis procedure",
        "equipment": "设备与模具条件确认" if zh else "Facility & die compatibility",
        "controls": "同相/同孔隙率对照组" if zh else "Phase/porosity-matched controls",
        "replicates": "独立重复批次数" if zh else "Independent replicate count",
        "lattice_validation": "晶格热导率分离与不确定度传播" if zh else "Lattice conductivity separation checks",
        "uncertainty": "测量不确定度预算" if zh else "Measurement uncertainty budget",
        "candidate_specific_synthesis_requires_validation": (
            "当前温度/时间/压力均为拟定提案（非该结构实测报道工艺），执行前须结合相图与 DSC 验证"
            if zh else "Candidate-specific thermal/SPS conditions remain proposed until phase & DSC validation"
        ),
    }
    return [labels.get(item, item) for item in items]


def plan_text(base, plan, verified, zh, prediction, *, proto=None, rag_hits=None, paper_lookup=None):
    proto = proto or build_synthesis_prototype(
        plan["formula"], plan["temperature_K"], plan["target"]["kind"],
        cif_path=reference(plan["relaxed_structure"]), zh=zh,
    )
    cif_info = proto.get("cif_info") or {}
    label = describe(plan["target"], zh)
    title_badge = "未执行 / 拟定方案 (Proposed — 待审核)" if zh else "Unexecuted / Proposed SOP (Pending Review)"
    lines = [
        f"## {plan['formula']} · {plan['candidate_id']}",
        "",
        f"> **{title_badge}** · {label} W/(m K) · {plan['temperature_K']:g} K · "
        f"AI4Kappa Kappa-P {'预测' if zh else 'prediction'} `{prediction:.4g} W/(m K)`",
        "",
    ]

    # 1. Crystal phase & benchmark summary
    lines.append("### 1. 目标晶相与基准参数" if zh else "### 1. Target Phase & Structural Baseline")
    sg = cif_info.get("space_group") or ("待确认" if zh else "Unresolved")
    csys = cif_info.get("crystal_system") or "-"
    lat = cif_info.get("lattice")
    lat_str = f"a={lat[0]} Å, b={lat[1]} Å, c={lat[2]} Å (α={lat[3]}°, β={lat[4]}°, γ={lat[5]}°)" if lat else "-"
    dens = f"{cif_info['density_g_cm3']} g/cm³" if cif_info.get("density_g_cm3") else "-"
    lines += [
        f"- **{'晶体结构文件' if zh else 'Target Structure'}**：[{plan['formula']} relaxed CIF]({link(base, plan['relaxed_structure'])})",
        f"- **{'对称性与晶胞' if zh else 'Symmetry & Lattice'}**：{sg} ({csys}) · {lat_str} · ρ_calc = {dens}",
        f"- **{'路线属性' if zh else 'Route Basis'}**：{'假说 / 拟定固相路线（基于晶体化学原型与类比文献线索，非直接发表路线）' if zh else 'Proposed solid-state prototype (analogue-informed, unexecuted)'}",
        "",
    ]

    # 2. Key Resources & 5.0 g Batch Stoichiometry Table
    lines.append("### 2. 关键原料与 5.0 g 基准配料表（拟定）" if zh else "### 2. Key Precursors & 5.0 g Batch Stoichiometry (Proposed)")
    lines.append("")
    if proto.get("precursors"):
        if zh:
            lines.extend([
                "| 组元 | 推荐前驱体形态 | 推荐纯度 | 化学计量比 | 5.0 g 批次用量 (g) | 物料量 (mmol) | 操作与安全备注 | 状态 |",
                "| --- | --- | --- | --- | --- | --- | --- | --- |",
            ])
        else:
            lines.extend([
                "| Element | Precursor Form | Purity | Ratio | 5.0 g Batch (g) | mmol | Handling & Safety Note | Basis |",
                "| --- | --- | --- | --- | --- | --- | --- | --- |",
            ])
        for row in proto["precursors"]:
            lines.append(
                f"| {_md_cell(row['element'])} | {_md_cell(row['material'])} | {_md_cell(row['purity'])} | "
                f"{row['stoich_ratio']} | {row['batch_mass_g']} | {row['batch_mmol']} | "
                f"{_md_cell(row['note'])} | {'拟定' if zh else 'Proposed'} |"
            )
        lines.append("")

    # 3. Step-by-Step Crystal Synthesis SOP
    lines.append("### 3. 分步晶体制备工艺流程 (Step-by-Step SOP)" if zh else "### 3. Step-by-Step Crystal Synthesis Protocol (SOP)")
    lines.append("")
    if zh:
        lines.extend([
            "| 步骤 | 单元操作 | 容器与气氛 | 升温/保温/烧结制度（拟定） | 过程质控与安全要点 |",
            "| --- | --- | --- | --- | --- |",
        ])
    else:
        lines.extend([
            "| Step | Unit Operation | Vessel & Atmosphere | Thermal / Mechanical Profile (Proposed) | QC & Safety Gate |",
            "| --- | --- | --- | --- | --- |",
        ])
    for r in proto.get("step_rows", []):
        lines.append(
            f"| {r['step']} | {_md_cell(r['operation'])} | {_md_cell(r['vessel'])} | "
            f"{_md_cell(r['profile'])} | {_md_cell(r['qc'])} |"
        )
    lines.append("")

    # 4. Proposed process parameters & Verification
    lines.append("### 4. 关键拟定工艺参数与表征核查标准" if zh else "### 4. Proposed Parameters, Controls & Verification")
    lines.append("")
    if plan.get("parameters"):
        if zh:
            lines.extend([
                "| 参数项 | 拟定值 | 单位 | 来源标记 | 物理/工艺依据 |",
                "| --- | --- | --- | --- | --- |",
            ])
        else:
            lines.extend([
                "| Parameter | Value | Unit | Basis | Rationale |",
                "| --- | --- | --- | --- | --- |",
            ])
        for p in plan["parameters"]:
            lines.append(
                f"| {_md_cell(p['name'])} | {p['value']} | {_md_cell(p['unit'])} | "
                f"{'拟定 (Proposed)' if zh and p['basis'] == 'proposed' else p['basis']} | {_md_cell(p.get('rationale', ''))} |"
            )
        lines.append("")

    lines.append(("**对照组与重复性**：" if zh else "**Controls & Replicates**: ") + (
        "建议候选组与同相/同孔隙率参照组各独立制备 3 批；若以低热导率为目标，须排查第二相与孔隙率导致的表观降低。"
        if zh else "; ".join(plan.get("controls", []))
    ))
    lines.append(("**物相与输运验证**：" if zh else "**Characterization & Separation**: ") + (
        "pXRD + Rietveld 精修确认单相与空间群；阿基米德密度 (≥ 95%) 与 SEM-EDS 核查均匀性；DSC 排除目标温区非预期相变；于 "
        f"{plan['temperature_K']:g} K 同步测定热扩散率 D、比热 Cp、密度 ρ 及电导率 σ，按 κ_L = κ_total − LσT 严格分离电子贡献并传播误差。"
        if zh else "; ".join(plan.get("verification", []))
    ))
    lines.append("")

    # 5. Analogue RAG Literature Evidence (human-readable excerpts without raw offset spam)
    lines.append("### 5. 类比文献实证摘录（RAG 检索与全文核对）" if zh else "### 5. Analogue Literature Evidence (RAG-Retrieved & Verified)")
    lines.append("")
    hits = list(rag_hits or [])
    if hits:
        if zh:
            lines.extend([
                "| 文献出处 | 匹配工艺/表征线索 | 原文核验摘录（仅作类比参考，不可直接套用） |",
                "| --- | --- | --- |",
            ])
        else:
            lines.extend([
                "| Reference | Extracted Conditions | Verbatim Passage (Analogue Clue Only) |",
                "| --- | --- | --- |",
            ])
        for h in hits[:6]:
            title = _md_cell(h.get("title") or h.get("paper_id") or "Paper")
            url = h.get("url") or ""
            ref_md = f"[{title[:64]}]({url})" if url else title[:64]
            cond = h.get("conditions") or {}
            cues = ", ".join([*cond.get("processes", [])[:3], *cond.get("temperatures", [])[:3], *cond.get("characterizations", [])[:3]]) or "-"
            excerpt = _md_cell(" ".join(str(h.get("quote") or "").split())[:220])
            lines.append(f"| {ref_md} | {_md_cell(cues)} | {excerpt} |")
        lines.append("")
    analogue_srcs = plan.get("analogue_sources", [])
    if analogue_srcs:
        if not hits:
            if zh:
                lines.extend([
                    "| 文献 | 匹配工艺 | 原文条件与表征（待复核） | 全文对应摘录 |",
                    "| --- | --- | --- | --- |",
                ])
            else:
                lines.extend([
                    "| Paper | Process | Conditions & Methods (Review Only) | Verified Passage |",
                    "| --- | --- | --- | --- |",
                ])
            seen_spans = set()
            for src in analogue_srcs[:8]:
                span_key = (src.get("paper_id"), src.get("start"), src.get("end"))
                if span_key in seen_spans:
                    continue
                seen_spans.add(span_key)
                pmeta = (paper_lookup or {}).get(src["paper_id"], {})
                label_ref = _md_cell(pmeta.get("title") or src["paper_id"])[:56]
                target_url = pmeta.get("doi_url") or pmeta.get("url") or link(base, src["fulltext"])
                terms = ", ".join([*src.get("conditions_for_review", []), *src.get("characterization", [])]) or "-"
                snippet = _md_cell(_clean_snippet(src["fulltext"], src["start"], src["end"])) or "-"
                lines.append(f"| [{label_ref}]({target_url}) | {_md_cell(src['process'])} | {_md_cell(terms)} | {snippet} |")
            lines.append("")
    elif not hits:
        lines.extend([
            "本次自动检索未命中同化学式带全文制备参数的类比段落；以上 SOP 完全标注为拟定提案（Proposed）。"
            if zh else "No full-text analogue synthesis passage matched this formula; all SOP settings above are marked Proposed.",
            "",
        ])

    # 6. Pending Verification Gate
    unresolved = _format_unresolved(verified.get("unresolved", []), zh)
    if unresolved:
        lines.append("### 6. 审核前待确认事项" if zh else "### 6. Pre-Execution Verification Gate")
        lines.extend(f"- {item}" for item in unresolved)
        lines.append("")
    return lines


def prepare(base, run):
    manifest, summary, screening = inputs(base)
    predictions = {row["candidate_id"]: row["predictions_W_mK"]["kappa_p"] for row in screening["shortlist"]}
    zh = manifest["language"] == "zh"
    review_data = read_json(reference(manifest["review"])) if manifest.get("review") else None
    paper_lookup = {p["paper_id"]: p for p in (review_data or {}).get("papers", [])}
    lines = ["# 待审核的晶体制备与实验验证方案" if zh else "# Proposed Crystal Synthesis & Verification Protocol", ""]
    checked = []
    for index, seed in enumerate(summary["plan_inputs"], 1):
        emit_substep("check_plan", f"Validating synthesis SOP & literature RAG {index}/{len(summary['plan_inputs'])}: {seed['formula']}")
        out = base / "experiment" / f"candidate-{index}"
        proto = build_synthesis_prototype(
            seed["formula"], seed["temperature_K"], seed["target"]["kind"],
            cif_path=reference(seed["relaxed_structure"]), zh=zh,
        )
        plan = proposed_plan(seed, zh=zh, proto=proto)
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
        rag_hits = search_synthesis_passages(
            (review_data or {}).get("papers", []), formula=seed["formula"], top_k=5
        ) if review_data else []
        lines.extend(plan_text(base, plan, verification, zh, predictions[seed["candidate_id"]],
                               proto=proto, rag_hits=rag_hits, paper_lookup=paper_lookup))
        lines.extend(["", f"[{plan['candidate_id']} 核查记录](experiment/candidate-{index}/checked-plan.json)" if zh else
                      f"[{plan['candidate_id']} checked record](experiment/candidate-{index}/checked-plan.json)", ""])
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
        emit_substep("audit", "Auditing screening decisions and evidence chain")
        audit = evidence_review(summary, checked, screening, zh)
        audit_path = write_json(base / "screening/decisions.json", audit)
        report["decisions"] = file_identity(audit_path)
        emit_substep("compose_report", "Composing verified research report & figures")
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
    links = [
        f"[{'筛选对比表' if zh else 'Comparison'}](screening/comparison.csv)",
        f"[{'晶体制备与实验方案' if zh else 'Experiment plan'}](experiment-plan.md)",
    ]
    if report.get("evidence_chain"):
        links.append(f"[{'证据链' if zh else 'Evidence'}](verified/evidence_chain.json)")
    if report["experiment_candidates"]:
        links.append(f"[{'实测记录模板' if zh else 'Measurement template'}](screening/measurements_template.csv)")
    link_names = {
        "review": "文献证据" if zh else "Review evidence",
        "review_receipt": "综述回执" if zh else "Review receipt",
        "design_proposals": "设计提案" if zh else "Design proposals",
        "decisions": "筛选决策" if zh else "Decisions",
        "recovery": "复核记录" if zh else "Recovery log",
    }
    for key in ("review", "review_receipt", "design_proposals", "decisions", "recovery"):
        if report.get(key):
            links.append(f"[{link_names[key]}]({link(base, report[key])})")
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
