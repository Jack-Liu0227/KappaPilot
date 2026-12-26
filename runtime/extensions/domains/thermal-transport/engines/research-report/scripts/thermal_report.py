"""Compose five concise research sections and a checked public supplement."""
import json

from report_delivery import OPERATIONAL
from thermal_sections import number, phonon_summary, structure_files, table, text, verified_json


def render(screening, brief, recommendations, leads, plans, papers, benchmarks, *, language, experiment, incomplete,
           formula_coverage=None):
    def t(english, chinese):
        return chinese if language == "zh" else english

    def safe(value):
        return OPERATIONAL.sub("[redacted]", text(value))

    unknown = t("Not checked", "未检查")
    attachments, references, reference_ids = {}, [], {}
    lines, appendix, limitations = [], ["# " + t("Supporting evidence", "补充证据"), ""], []

    def heading(target, english, chinese):
        target.extend(("", "## " + t(english, chinese), ""))

    def cite(ident, label, url=""):
        from report_delivery import public_url

        if ident not in reference_ids:
            reference_ids[ident] = len(references) + 1
            target = public_url(url)
            label = safe(label or ident)
            if target and not any(character in target for character in " ()<>"):
                label = f"[{label}]({target})"
            references.append(f"{len(references) + 1}. {label}")
        return f"[{reference_ids[ident]}]"

    def value(row):
        return number(row.get("thermal_conductivity_W_mK", row.get("predictions_W_mK", {}).get("kappa_p")), unknown)

    def material(row):
        return f"{safe(row.get('formula') or row['candidate_id'])} ({safe(row['candidate_id'])})"

    def fields(document, keys):
        return "; ".join(f"{key} = {safe(json.dumps(document[key], ensure_ascii=False))}"
                         for key in keys if document.get(key) is not None) or unknown

    selected = {row["candidate_id"]: row for row in [*recommendations, *leads]}
    all_rows = {}
    for row in [*brief.get("candidates", []), *screening.get("candidates", []),
                *screening.get("unresolved", []), *selected.values()]:
        all_rows.setdefault(row["candidate_id"], {}).update(row)
    recommended_ids = {row["candidate_id"] for row in recommendations}
    calculated = screening["ranking_method"] == "phono3py_rta"
    method = t("MatterSim forces with Phono3py BTE RTA simulation", "MatterSim 力与 Phono3py BTE RTA 模拟") if calculated else t(
        "AI4Kappa Kappa-P prediction", "AI4Kappa Kappa-P 预测")
    details, phonons, structures = {}, {}, {}
    for ident, row in selected.items():
        details[ident] = {key: verified_json(row[key]) for key in
                          ("relaxation", "phonon", "hull", "free_energy_hull", "transport", "prediction") if row.get(key)}
        phonons[ident] = phonon_summary(row, attachments, export=True)
        if row.get("relaxed_structure"):
            try:
                structures[ident] = structure_files(row, attachments)
            except ImportError:
                limitations.append(t(f"{ident}: portable structure export requires the structure parser.",
                                     f"{ident}：结构导出需要结构解析器。"))

    temperature = number(screening.get("temperature_K"), unknown)
    pressure = number(brief.get("pressure_GPa"), unknown)
    target = screening["target"]
    from thermal_target import describe
    goal = describe(target, language == "zh")
    direction = safe(brief.get("direction") or brief.get("tensor_direction") or unknown)
    system = ", ".join(brief.get("formulas") or brief.get("required_elements") or [])
    lines.append("# " + t("Lattice thermal conductivity research report", "晶格热导率研究报告") + (f": {safe(system)}" if system else ""))
    heading(lines, "1. Research objective and key findings", "1. 研究目标与核心结论")
    if brief.get("query"):
        lines.extend((safe(brief["query"]), ""))
    lines.extend((t(f"Target κL: {goal} W/(m K); temperature: {temperature} K; pressure: {pressure} GPa; direction: {direction}.",
                    f"晶格热导率目标：{goal} W/(m K)；温度：{temperature} K；压力：{pressure} GPa；方向：{direction}。"),
                  t("Report status: partial.", "报告状态：部分完成。") if incomplete else t("Report status: complete.", "报告状态：已完成。"), ""))
    if recommendations:
        first = recommendations[0]
        lines.append(t(f"Priority candidate: {material(first)}, κL = {value(first)} W/(m K), {method}.",
                       f"优先候选：{material(first)}，κL = {value(first)} W/(m K)，证据类型为{method}。"))
    else:
        lines.append(t("No candidate satisfies the formal recommendation criteria.", "本次没有满足正式推荐条件的候选。"))

    heading(lines, "2. Research basis and methods", "2. 研究依据与方法")
    lines.append(method + ".")
    if calculated:
        lines.append(t("Transport values are model-based simulations. The scalar is the mean of the three diagonal tensor components; tensor components are in the supplement.",
                       "输运结果为模型模拟值，标量为张量三个对角分量的均值；各分量见附录。"))
    else:
        lines.append(t("AI4Kappa applies to ordered periodic crystals at 300 K. Kappa-P and Kappa-MTP are separate predictions.",
                       "AI4Kappa 适用于 300 K 有序周期晶体，Kappa-P 与 Kappa-MTP 分别报告。"))
    if target["kind"] in ("minimize", "maximize"):
        lines.append(t("Eligible candidates are ranked by increasing κL.", "合格候选按 κL 从低到高排序。")
                     if target["kind"] == "minimize" else
                     t("Eligible candidates are ranked by decreasing κL.", "合格候选按 κL 从高到低排序。"))
    elif target["kind"] == "point":
        lines.append(t("Candidates are ranked by absolute target deviation.", "候选按目标绝对偏差排序。"))
    else:
        lines.append(t("Only candidates within the inclusive bounds qualify.", "仅符合目标边界（含端点）的候选可入选。"))
    if target["kind"] == "point" and target.get("tolerance") is None:
        lines.append(t("No tolerance was specified: proximity does not establish a target hit.", "单点目标未指定容差，接近目标不代表达标。"))
    if brief.get("excluded_elements"):
        lines.append(t("Excluded elements: ", "排除元素：") + safe(", ".join(brief["excluded_elements"])))
    if brief.get("thickness_A") is not None:
        lines.append(t("Thickness convention (Å): ", "厚度约定（Å）：") + number(brief["thickness_A"], unknown))
    for ident, row in selected.items():
        origins = row.get("origins", [])
        source = ", ".join(safe(item.get("source", "")) + " " + safe(item.get("source_id", ""))
                           if isinstance(item, dict) else safe(item) for item in origins)
        source = source or {"generated": t("generated structure", "生成结构"), "database": t("database structure", "数据库结构")}.get(row.get("origin_type"), unknown)
        lines.append(f"- {safe(ident)}: {source}. " + fields(details[ident].get("relaxation", {}),
                     ("software", "fmax_eV_A", "final_max_force_eV_A", "converged")))
        transport = details[ident].get("transport", {})
        if transport:
            settings = transport.get("calculations", [])
            settings = [{key: item[key] for key in ("supercell", "mesh") if key in item} for item in settings]
            lines.append(f"  {safe(ident)}: " + fields({**transport, "settings": settings},
                         ("software", "settings", "convergence_tolerance", "mesh_relative_difference", "supercell_relative_difference")))
        phonon = details[ident].get("phonon", {})
        if phonon:
            lines.append(f"  {safe(ident)}: " + fields(phonon, ("software", "supercell", "amplitude_A", "amplitude")))
        if row.get("formula_rationale"):
            lines.append(f"  {safe(ident)}: " + safe(row["formula_rationale"]))
    comparable = [item for item in benchmarks if item["temperature_K"] == screening["temperature_K"]]
    if comparable:
        baseline = []
        for item in comparable[:3]:
            paper = papers[item["paper_id"]]
            citation = cite(item["paper_id"], paper.get("title"), paper.get("url") or ("https://doi.org/" + paper["doi"] if paper.get("doi") else ""))
            kind = t("measured", "实测") if item["evidence_type"] == "measured" else t("calculated", "计算")
            baseline.append(f"{safe(item['formula'])}: {number(item['conductivity_W_mK'], unknown)} W/(m K) ({kind}) {citation}")
        lines.append(t("Literature at the target temperature: ", "目标温度下的文献基准：") + "; ".join(baseline) + ".")
        limitations.append(t("Literature comparisons also require matching phase, pressure, direction and conductivity contribution.",
                             "文献比较仍需核对物相、压力、方向和热导率贡献是否一致。"))
    for ident, paper in papers.items():
        cite(ident, paper.get("title"), paper.get("url") or ("https://doi.org/" + paper["doi"] if paper.get("doi") else ""))

    heading(lines, "3. Results and evidence quality", "3. 结果与可信度")
    lines.append(t(f"Candidate records: {len(all_rows)}; recommended: {len(recommendations)}; exploratory: {len(leads)}. Full records are in the supplement.",
                   f"候选记录 {len(all_rows)} 个，推荐 {len(recommendations)} 个，探索性候选 {len(leads)} 个；完整记录见附录。"))
    sensitivity = any(row.get("predictions_W_mK", {}).get("kappa_mtp") is not None for row in selected.values())
    headers = list(t(("Candidate", "κL, W/(m K)", "Target distance", "Sampled negative modes", "Above hull, eV/atom", "Transport convergence", "Decision"),
                     ("候选", "κL，W/(m K)", "目标偏差", "采样负频数", "凸包能量，eV/atom", "输运收敛", "决策")))
    if sensitivity:
        headers.insert(2, "Kappa-MTP, W/(m K)")
    rows = []
    for ident, row in selected.items():
        detail = details[ident]
        hulls = [detail[key] for key in ("hull", "free_energy_hull") if key in detail]
        hull = "; ".join(f"{number(item.get('energy_above_hull_eV_per_atom'), unknown)} ({number(item.get('temperature_K'), unknown)} K, {number(item.get('pressure_GPa'), unknown)} GPa)" for item in hulls) or unknown
        convergence = detail.get("transport", {}).get("converged")
        status = t("Passed", "通过") if convergence is True else t("Failed", "未通过") if convergence is False else unknown
        decision = t("Recommended", "推荐") if ident in recommended_ids else t("Exploratory", "探索性")
        cells = [material(row), value(row), number(row.get("distance_W_mK"), unknown),
                 str(phonons[ident].get("count", unknown)), hull, status, decision]
        if sensitivity:
            cells.insert(2, number(row.get("predictions_W_mK", {}).get("kappa_mtp"), unknown))
        rows.append(cells)
    if rows:
        lines.append(t("κL evidence: ", "κL 证据类型：") + method + ".")
        table(lines, headers, rows)
    for ident, phonon in phonons.items():
        if not phonon:
            limitations.append(t(f"{ident}: sampled phonon evidence is missing; complete this check before recommendation.",
                                 f"{ident}：缺少采样声子证据，推荐前需补充检查。"))
        elif phonon["count"]:
            locations = "; ".join(f"{safe(mode['frequency_THz'])} THz, q = ({', '.join(safe(mode.get(key)) for key in ('q_x', 'q_y', 'q_z'))})" for mode in phonon["negative"])
            limitations.append(t(f"{ident}: {phonon['count']} negative frequencies among {phonon['sample_count']} samples, minimum {phonon['minimum']:.6g} THz; lowest samples: {locations}. Check sensitivity for near-zero negative modes.",
                                 f"{ident}：{phonon['sample_count']} 个采样频率中有 {phonon['count']} 个负频，最低 {phonon['minimum']:.6g} THz；最低样本：{locations}。接近零的负频需做敏感性复算。"))
    figures = [(ident, item["figure"]) for ident, item in phonons.items() if item.get("figure")]
    for ident, figure in figures[:3]:
        lines.extend((f"![{safe(ident)}: {t('sampled harmonic dispersion', '采样谐波色散')}]({figure})", ""))

    heading(lines, "4. Material recommendations and validation plan", "4. 材料推荐与验证计划")
    for index, row in enumerate(recommendations):
        label = t("Primary", "首选") if index == 0 else t("Backup", "备选")
        lines.append(f"- {label}: {material(row)}. " + t("Selected using the stated objective and evidence checks.", "依据筛选目标和证据核验结果确定优先级。"))
    if leads:
        lines.append(t("Exploratory leads: ", "探索性线索：") + ", ".join(material(row) for row in leads) + ".")
    if experiment:
        lines.append(t("The following are unexecuted experimental proposals.", "以下为尚未执行的实验提案。"))
        bases = {"published": t("Published", "已发表"), "analogue": t("Analogue", "类比"),
                 "hypothesis": t("Hypothesis", "假设"), "proposed": t("Proposed", "建议"), "unresolved": unknown}
        plan_rows = []
        for checked in plans:
            plan = checked["plan"]
            if plan["candidate_id"] not in selected:
                continue
            steps = [safe(item) for item in plan.get("steps", [])]
            route_preview = " → ".join(s[:75] + ("…" if len(s) > 75 else "") for s in steps[:2])
            if len(steps) > 2:
                route_preview += f" (+{len(steps) - 2} {t('more steps in experiment-plan.md', '步详见实验方案')})"
            route = route_preview or unknown
            ver_items = [safe(item) for item in plan.get("verification", [])[:2]]
            verification = "; ".join(v[:90] + ("…" if len(v) > 90 else "") for v in ver_items) or unknown
            criteria = "; ".join(safe(item) for item in plan.get("decision_criteria", [])) or unknown
            plan_rows.append((safe(plan["candidate_id"]), bases[plan["route_basis"]] + ": " + route, verification, criteria))
        if plan_rows:
            table(lines, t(("Candidate", "Route and basis", "Measurements and controls", "Acceptance criteria"),
                           ("候选", "路线及依据", "测量与对照", "判定标准")), plan_rows)

    heading(appendix, "Candidate records", "候选记录")
    table(appendix, t(("Candidate", "Origin", "κL, W/(m K)", "Kappa-P, W/(m K)", "Kappa-MTP, W/(m K)", "Target distance", "Screening state", "Reason"),
                     ("候选", "来源", "κL，W/(m K)", "Kappa-P，W/(m K)", "Kappa-MTP，W/(m K)", "目标偏差", "筛选状态", "原因")),
          ((material(row), safe(row.get("origin_type") or unknown),
            value(row), number(row.get("predictions_W_mK", {}).get("kappa_p"), unknown),
            number(row.get("predictions_W_mK", {}).get("kappa_mtp"), unknown), number(row.get("distance_W_mK"), unknown),
            t("Recommended", "推荐") if ident in recommended_ids else safe(row.get("validation") or unknown),
            safe(row.get("reason") or row.get("failure") or "")) for ident, row in all_rows.items()))
    for ident, row in all_rows.items():
        if row.get("hull_assessments"):
            appendix.append(f"- {safe(ident)}: " + fields(row, ("hull_assessments",)))
        if row.get("transport_status"):
            appendix.append(f"- {safe(ident)}: " + fields(row, ("transport_status",)))
    for ident, row in selected.items():
        heading(appendix, material(row), material(row))
        if ident in structures:
            structure = structures[ident]
            appendix.extend((f"{t('Space group', '空间群')}: {safe(structure['group'])}. " + fields(structure, ("lattice", "wyckoff", "contacts")),
                             f"[CIF](structures/{ident}.cif) · [Pymatgen JSON](structures/{ident}_pymatgen.json)", ""))
        for kind, document in details[ident].items():
            keys = {"relaxation": ("software", "converged", "fmax_eV_A", "final_max_force_eV_A", "final_energy_eV"),
                    "phonon": ("software", "supercell", "amplitude_A", "amplitude", "frequency_unit"),
                    "hull": ("method", "temperature_K", "pressure_GPa", "energy_above_hull_eV_per_atom", "decomposition"),
                    "free_energy_hull": ("method", "temperature_K", "pressure_GPa", "energy_above_hull_eV_per_atom", "decomposition"),
                    "transport": ("method", "software", "temperature_K", "unit", "tensor_order", "converged", "conductivity_tensor_W_mK", "convergence_tolerance", "mesh_relative_difference", "supercell_relative_difference")}
            if kind in keys:
                appendix.append(f"- {kind}: " + fields(document, keys[kind]))
            if kind == "transport":
                for calculation in document.get("calculations", []):
                    appendix.append("  " + fields(calculation, ("supercell", "mesh", "displacements", "conductivity_tensor_W_mK", "thermal_conductivity_W_mK")))
        if phonons[ident]:
            appendix.append(fields(phonons[ident], ("count", "sample_count", "minimum", "negative")))
    heading(appendix, "Literature coverage and benchmarks", "文献覆盖与基准")
    if formula_coverage:
        table(appendix, t(("Formula", "Direct papers", "Related papers", "Full texts", "Verified benchmarks"),
                          ("化学式", "直接文献", "相关文献", "全文", "已核实基准")),
              ((safe(formula), str(len(item["direct_papers"])), str(len(item["related_papers"])),
                str(len(item["fulltext_papers"])), str(item["verified_benchmarks"])) for formula, item in formula_coverage.items()))
    for item in benchmarks:
        appendix.append(f"- {safe(item['formula'])}: {item['temperature_K']} K, {item['conductivity_W_mK']} W/(m K), {safe(item['evidence_type'])} [{reference_ids[item['paper_id']]}].")
    for checked in plans if experiment else []:
        plan = checked["plan"]
        if plan["candidate_id"] not in selected:
            continue
        heading(appendix, "Experimental proposal: " + safe(plan["candidate_id"]), "实验提案：" + safe(plan["candidate_id"]))
        appendix.append(fields(plan, ("route_basis", "precursors", "steps", "equipment", "verification", "decision_criteria")))
        for parameter in plan.get("parameters", []):
            source = checked.get("sources", {}).get(parameter.get("evidence_id"))
            citation = " " + cite(source["paper_id"], source["paper_id"], source.get("url")) if source else ""
            appendix.append("- " + fields(parameter, ("name", "value", "unit", "basis")) + citation)
            if parameter.get("basis") == "unresolved":
                limitations.append(t(f"{safe(plan['candidate_id'])}: establish the proposed {safe(parameter.get('name'))} before experiments.",
                                     f"{safe(plan['candidate_id'])}：实验前需确定{safe(parameter.get('name'))}。"))

    heading(lines, "5. Limitations and next steps", "5. 局限性与下一步")
    gap_labels = {
        "unresolved_screening": t("Complete unresolved candidate checks before updating the shortlist.", "补充未决候选检查后再更新推荐。"),
        "missing_reflection": t("Complete the legacy evidence reflection record.", "补齐旧版流程的证据复盘记录。"),
        "missing_phonon_analysis": t("Complete missing sampled phonon checks.", "补齐缺失的采样声子检查。"),
        "limited_literature_coverage": t("Expand incomplete literature coverage.", "补充尚不完整的文献检索。"),
        "unresolved_literature_review": t("Resolve the outstanding literature findings.", "核实文献综述中的待决结论。"),
        "unverified_literature_benchmarks": t("Verify benchmark values against full text.", "对照全文核实文献基准值。"),
        "missing_preparation_plans": t("Supply the requested preparation and validation proposals.", "补充所请求的制备与验证提案。"),
        "unresolved_preparation_conditions": t("Establish provisional preparation conditions before experiments.", "实验前核实暂定制备条件。"),
    }
    limitations.extend(gap_labels.get(gap, t("Resolve an outstanding evidence requirement.", "补齐未决证据要求。")) for gap in incomplete)
    if not papers:
        limitations.append(t("No verified literature references were supplied; collect supporting sources.", "尚未提供可核实的文献引用，需补充来源。"))
    for row in screening.get("unresolved", []):
        limitations.append(t(f"{safe(row['candidate_id'])}: candidate assessment remains unresolved; inspect the supporting record before reuse.",
                             f"{safe(row['candidate_id'])}：候选评估尚未完成，复用前需检查补充记录。"))
    if phonons:
        limitations.append(t("Sampled harmonic paths do not establish all-wavevector, finite-temperature or thermodynamic stability.", "采样谐波路径不能证明全波矢、有限温度或热力学稳定性。"))
    limitations.append(t("Predictions and simulations require experimental validation; cost, synthesizability and novelty need separate evidence.", "预测和模拟需经实验验证；成本、合成可行性和新颖性需要独立证据。"))
    lines.extend("- " + item for item in dict.fromkeys(limitations))
    lines.extend(("", "[" + t("Supporting evidence and complete records", "补充证据与完整记录") + "](supplementary.md)", ""))
    heading(lines, "References", "参考文献")
    heading(appendix, "References", "参考文献")
    lines.extend(references or [t("No verified references supplied.", "未提供经核实的引用。")])
    appendix.extend(references)
    attachments["supplementary.md"] = ("\n".join(appendix).rstrip() + "\n").encode("utf-8")
    return "\n".join(lines), attachments
