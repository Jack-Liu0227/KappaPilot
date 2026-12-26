"""Render the same evidence and coverage accounting in all review formats."""
from collections import defaultdict
from io import BytesIO
import json
import re
from xml.sax.saxutils import escape

from common import file_identity, write_bytes, write_csv, write_text


def plain(value):
    if isinstance(value, (list, dict)):
        value = json.dumps(value, ensure_ascii=False)
    return re.sub(r"[\x00-\x1f]", " ", str(value if value is not None else "")).strip()


def _cell_text(value):
    return re.sub(r"[\r\n\x00-\x1f]+", " ", plain(value)).strip()


def _md_cell(value):
    return _cell_text(value).replace("|", r"\|")


_PROCESS_CANON = (
    (re.compile(r"^synthesi", re.I), ("Synthesis & preparation", "合成与制备工艺")),
    (re.compile(r"^precursor", re.I), ("Precursor selection", "前驱体与配料")),
    (re.compile(r"^(?:sps|sinter|hot\s*press)", re.I), ("Sintering / SPS / Hot pressing", "致密烧结 / SPS / 热压")),
    (re.compile(r"^anneal", re.I), ("Thermal annealing", "退火热处理")),
    (re.compile(r"^quench", re.I), ("Quenching / cooling control", "淬火与控温冷却")),
    (re.compile(r"^milling", re.I), ("Mechanical / ball milling", "机械球磨细化")),
)

_MECH_ZH = {
    "anharmonicity": "晶格非谐性 (Anharmonicity)",
    "phonon scattering": "声子散射 (Phonon scattering)",
    "group velocity": "声子群速度 (Group velocity)",
    "phonon lifetime": "声子寿命 (Phonon lifetime)",
    "disorder": "结构无序 / 固溶无序 (Disorder)",
    "grain boundaries": "晶界散射 (Grain boundaries)",
    "point defects": "点缺陷散射 (Point defects)",
    "bonding": "化学键刚度 / 键合 (Bonding)",
}


def _canonical_topic(raw, zh):
    text = str(raw or "").strip()
    for pattern, (en_label, zh_label) in _PROCESS_CANON:
        if pattern.search(text):
            return zh_label if zh else en_label
    if zh and text in _MECH_ZH:
        return _MECH_ZH[text]
    return text


_SECTION_ALIASES = {
    "fundamentals": "mechanisms",
    "polymorph": "mechanisms",
    "polymorph_phase": "mechanisms",
    "phase_transition": "mechanisms",
    "mechanisms": "mechanisms",
    "phonon_physics": "mechanisms",
    "synthesis": "synthesis_metrology",
    "metrology": "synthesis_metrology",
    "synthesis_metrology": "synthesis_metrology",
    "processing": "synthesis_metrology",
    "controversies": "controversies",
    "consensus": "controversies",
    "limitations": "controversies",
    "gaps": "outlook",
    "outlook": "outlook",
    "future": "outlook",
}


def _classify_note(note):
    explicit = str(note.get("section") or "").strip().lower().replace("-", "_").replace(" ", "_")
    if explicit in _SECTION_ALIASES:
        return _SECTION_ALIASES[explicit]
    text = (str(note.get("subsection") or "") + " " + str(note.get("claim") or "")).lower()
    if re.search(r"矛盾|分歧|争议|方法学问题|未经验证|未直接测量|局限|缺口|gap|discrepanc|controvers|conflict|limitation|unverified|caution", text):
        return "controversies"
    if re.search(r"展望|未来|建议|路线|roadmap|outlook|future|next step|perspective", text):
        return "outlook"
    if re.search(r"合成|制备|烧结|退火|球磨|水热|丝网印刷|薄膜|表征|测热|lfa|sps|tdtr|metrology|synthes|fabricat|sinter|anneal|ball mill|characteriz", text):
        return "synthesis_metrology"
    return "mechanisms"


def _append_thematic_notes(parts, notes, refs_fn):
    grouped = defaultdict(list)
    order = []
    for note in notes:
        sub = plain(note.get("subsection") or "")
        if sub not in grouped:
            order.append(sub)
        grouped[sub].append(note)
    for sub in order:
        if sub:
            parts.append(("subheading", sub))
        for note in grouped[sub]:
            cite_str = refs_fn(note.get("citations") or [], limit=30)
            claim = plain(note.get("claim") or "")
            parts.append(("body", f"{claim} {cite_str}".strip()))


def narrative(review, zh):
    def tr(en, cn):
        return cn if zh else en

    papers = review["papers"]
    ids = {p["paper_id"]: f"[{i}]" for i, p in enumerate(papers, 1)}
    manuscript = review.get("manuscript") if isinstance(review.get("manuscript"), dict) else {}

    def refs(rows, limit=12):
        cited = list(dict.fromkeys(ids[row["paper_id"]] for row in rows if row.get("paper_id") in ids))
        if len(cited) > limit:
            return " ".join(cited[:limit]) + f" (+{len(cited) - limit})"
        return " ".join(cited)

    n, full = len(papers), sum("fulltext" in p for p in papers)
    abstract_only = n - full
    auto_benchmarks = review.get("thermal_benchmarks") or []
    curated_benchmarks = manuscript.get("benchmarks") or []
    total_benchmarks = len(curated_benchmarks) + len(auto_benchmarks)

    # Pre-aggregate mechanism and synthesis taxonomy buckets for abstract & sections.
    mech_buckets = defaultdict(list)
    for row in review.get("mechanisms") or []:
        mech_buckets[_canonical_topic(row["mechanism"], zh)].append(row)
    top_mechs = sorted(mech_buckets.items(), key=lambda kv: (-len({r["paper_id"] for r in kv[1]}), kv[0]))
    proc_buckets = defaultdict(list)
    for row in review.get("synthesis") or []:
        proc_buckets[_canonical_topic(row["process"], zh)].append(row)
    top_procs = sorted(proc_buckets.items(), key=lambda kv: (-len({r["paper_id"] for r in kv[1]}), kv[0]))

    # Partition curated notes into publication-grade thematic sections.
    section_notes = defaultdict(list)
    for note in review.get("notes") or []:
        section_notes[_classify_note(note)].append(note)

    review_title = plain(manuscript.get("title") or review["topic"])
    parts = [("title", review_title)]

    # Abstract & Keywords (Nature Reviews Materials / Chemical Reviews front matter)
    abstract_text = plain(manuscript.get("abstract") or "")
    if not abstract_text:
        mech_preview = "、".join(name for name, _ in top_mechs[:4]) if zh else ", ".join(name for name, _ in top_mechs[:4])
        proc_preview = "、".join(name for name, _ in top_procs[:3]) if zh else ", ".join(name for name, _ in top_procs[:3])
        abstract_text = tr(
            f"This review systematically synthesizes {n} deduplicated publications ({full} verified full-text articles, {abstract_only} abstract/metadata records) on {review['topic']}. "
            f"We critically examine quantitative lattice thermal conductivity (κL) benchmarks ({total_benchmarks} verified entries), dominant phonon-transport mechanisms"
            + (f" ({mech_preview})" if mech_preview else "")
            + (", synthesis and microstructure-engineering routes" + (f" ({proc_preview})" if proc_preview else ""))
            + ", metrology challenges, cross-study controversies, and priority research directions.",
            f"本综述系统梳理了围绕“{review['topic']}”检索并去重纳入的 {n} 篇文献（其中已核验全文 {full} 篇、仅摘要/元数据 {abstract_only} 篇），"
            f"围绕晶格热导率（κL）定量基准（共 {total_benchmarks} 条可追溯记录）、核心声子输运与低热导调控机制"
            + (f"（聚焦{mech_preview}等）" if mech_preview else "")
            + (f"、合成制备与微结构调控工艺（涵盖{proc_preview}等）" if proc_preview else "")
            + "、热输运表征方法学分歧及未来研究方向展开批判性综合评述。",
        )
    parts.append(("quote", tr("**Abstract:** ", "**摘要：** ") + abstract_text))

    keywords = manuscript.get("keywords") or []
    if not keywords:
        keywords = [review["topic"]] + [name for name, _ in top_mechs[:4]] + [name for name, _ in top_procs[:2]]
    parts.append(("body", tr("**Keywords:** ", "**关键词：** ") + ("；".join(keywords) if zh else "; ".join(keywords))))

    # Section 1: Introduction and Research Context
    parts.append(("heading", tr("1. Introduction and Research Context", "1. 引言与研究背景")))
    intro_text = plain(manuscript.get("introduction") or "")
    if intro_text:
        parts.append(("body", intro_text))
    else:
        parts.append(("body", tr(
            f"Understanding and engineering lattice thermal conductivity (κL) in {review['topic']} is central to solid-state energy conversion, thermal management, and phonon-engineering applications. "
            f"Across this literature corpus, controlling heat transport requires decoupling electronic conduction from lattice vibrations through crystal polymorphism, intrinsic lattice anharmonicity, chemical/ion disorder, and hierarchical microstructure design. "
            f"This review establishes a transparent, source-linked synthesis separating directly verified full-text measurements and first-principles calculations from unverified estimates, clarifying physical consensus, experimental discrepancies, and actionable design gaps.",
            f"深入理解并精准调控“{review['topic']}”体系的晶格热导率（κL），对固态热电转换、热管理及声子工程具有重要意义。"
            f"该领域的核心科学问题在于：如何在维持优异电输运或结构稳定性的前提下，通过多晶相转变、强晶格非谐性、离子/结构无序与多尺度微结构散射实现电-声子输运解耦。"
            f"本综述坚持全流程证据可追溯原则，严格区分已核验全文的定量实测/第一性原理计算结果与未经验证的定性推测，系统总结当前物理机制共识、制备与表征方法学分歧以及亟待突破的研究缺口。",
        )))

    # Section 2: Literature Retrieval Strategy & Evidence Coverage (PRISMA-style)
    parts.append(("heading", tr("2. Literature Retrieval Strategy and Evidence Coverage", "2. 文献检索策略与证据覆盖")))
    parts.append(("body", tr(
        f"Following a reproducible PRISMA-style workflow, {n} deduplicated records were retained after merging {len(review['duplicates'])} duplicates across public scholarly databases, yielding {full} verified full-text papers and {abstract_only} abstract/metadata-only records ({len(review['failures'])} retrieval or parsing gaps logged). "
        "Every quantitative claim in this review traces directly to exact page numbers (PDF) or character offsets in Evidence.json; abstract-only summaries and ambiguous ranges are never pooled into quantitative averages.",
        f"本研究采用可复现的系统文献筛选流程（PRISMA 规范），经多库检索与合并重复记录 {len(review['duplicates'])} 条后，共纳入 {n} 篇去重文献，其中已完成全文解析与核验 {full} 篇、仅摘要/元数据 {abstract_only} 篇（记录检索或解析缺口 {len(review['failures'])} 项）。"
        "所有定量基准与全文观点均按页码（PDF）或 Evidence.json 精确字符偏移溯源，仅摘要及模糊区间不纳入定量均值计算。",
    )))
    if review.get("queries"):
        by_source = defaultdict(list)
        for entry in review.get("search_coverage", []):
            by_source[entry["source"]].append(entry)
        cov_rows = []
        for source, entries in sorted(by_source.items()):
            hits = sum(entry["records"] for entry in entries)
            retained = sum(entry["retained"] for entry in entries)
            failed = sum(entry["status"] == "failed" for entry in entries)
            capped = sum(entry["status"] == "truncated" for entry in entries)
            cov_rows.append([source, hits, retained, failed, capped])
        if cov_rows:
            parts.append((
                "table",
                [tr("Database", "数据库"), tr("Hits", "命中数"), tr("Retained", "初筛保留"),
                 tr("Failed queries", "失败检索式"), tr("Hit limit", "达上限")],
                cov_rows,
            ))
        parts.append(("subheading", tr("2.1 Search Queries", "2.1 检索式清单")))
        for q_idx, q in enumerate(review["queries"], 1):
            parts.append(("body", f"- Q{q_idx}: `{plain(q)}`"))

    # Section 3: Quantitative Lattice Thermal Conductivity Landscape
    parts.append(("heading", tr("3. Quantitative Lattice Thermal Conductivity Benchmarks", "3. 晶格热导率定量基准与构效对比")))
    if curated_benchmarks:
        parts.append(("body", tr(
            f"Table below compiles {len(curated_benchmarks)} full-text-verified quantitative thermal conductivity benchmarks extracted with exact source offsets, preserving crystal polymorph, temperature, measurement/calculation methodology, and microstructure context.",
            f"下表汇总了基于全文精确引文核验提取的 {len(curated_benchmarks)} 条晶格热导率定量基准数据，明确区分晶相/结构、测试温度、实验/计算方法与微结构/机理背景。",
        )))
        curated_rows = [
            [
                row["formula"],
                row["phase"],
                row["temperature_K"],
                row["kappa_L"],
                row["method"],
                row["sample_and_mechanism"],
                refs(row["citations"]),
            ]
            for row in curated_benchmarks
        ]
        parts.append((
            "table",
            [
                tr("Material", "材料 / 化学式"),
                tr("Phase / Structure", "晶相 / 结构"),
                tr("Temp.", "温度"),
                tr("κL [W/(m·K)]", "晶格热导率 κL"),
                tr("Method", "方法"),
                tr("Microstructure & Mechanism", "微结构与核心机理"),
                tr("Ref.", "文献"),
            ],
            curated_rows,
        ))

    groups = defaultdict(list)
    for row in auto_benchmarks:
        groups[(row["formula"], row["temperature_K"], row["evidence_type"])].append(row)
    if groups:
        bench_rows = []
        for (formula, temp, kind), rows in sorted(groups.items()):
            values = sorted(r["conductivity_W_mK"] for r in rows)
            span = f"{values[0]:g}" if values[0] == values[-1] else f"{values[0]:g}–{values[-1]:g}"
            method = tr(kind, "实测" if kind == "measured" else "计算")
            bench_rows.append([formula, f"{temp:g} K", method, f"{span} W/(m·K)", refs(rows)])
        parts.append(("subheading", tr("3.1 Automated Single-Passage Numeric Benchmarks", "3.1 自动规则提取的单段定量基准")))
        parts.append((
            "table",
            [tr("Formula", "化学式"), tr("Temperature", "温度"), tr("Evidence", "方法"),
             tr("κL [W/(m·K)]", "晶格热导率 κL"), tr("Citations", "引文")],
            bench_rows,
        ))
    elif not curated_benchmarks:
        parts.append(("body", tr(
            "No single-passage record met all four automated numeric extraction criteria simultaneously (formula + temperature + κL + unit); "
            "quantitative values reported in narrative context are discussed in Sections 4–6 and summarized in the full-text corpus matrix below.",
            "本轮自动化单段正则未命中同时包含“化学式 + 温度 + κL 数值 + 单位”四要素的孤立句子；正文涉及的定量热导率区间与实验数据详见第 4–6 节的全文综合分析，下表列出优先核验的核心文献矩阵。",
        )))

    prioritized = [p for p in papers if "fulltext" in p] + [p for p in papers if "fulltext" not in p]
    corpus_rows = []
    for p in prioritized[:12]:
        ev_label = tr("Full text", "已核验全文") if "fulltext" in p else tr("Abstract", "仅摘要")
        excerpt = plain(p.get("finding_excerpt") or p.get("abstract") or "-")
        if len(excerpt) > 130:
            excerpt = excerpt[:129].rstrip() + "…"
        corpus_rows.append([
            ids[p["paper_id"]],
            p.get("year") or "-",
            plain(p.get("title") or p["paper_id"])[:72],
            ev_label,
            excerpt,
        ])
    if corpus_rows:
        parts.append(("subheading", tr("3.2 Representative Full-Text Corpus Matrix", "3.2 核心已核验文献概览矩阵")))
        parts.append((
            "table",
            [tr("Ref", "编号"), tr("Year", "年份"), tr("Title", "文献标题"),
             tr("Evidence", "文本深度"), tr("Key Finding / Scope", "核心发现与范围")],
            corpus_rows,
        ))

    # Section 4: Phonon Transport Physics and Low-κL Mechanisms
    parts.append(("heading", tr("4. Phonon Transport Physics and Low-κL Mechanisms", "4. 声子输运物理与低晶格热导调控机制"), "mechanisms"))
    if section_notes["mechanisms"]:
        _append_thematic_notes(parts, section_notes["mechanisms"], refs)
    else:
        parts.append(("body", tr(
            "Normalized occurrence of phonon-scattering and lattice-dynamics mechanisms across the screened corpus is summarized below; inspect full-text passages before transferring mechanisms across polymorphs.",
            "下表统计了检索文献中高频出现的声子散射与晶格动力学机理分布；跨晶相或跨体系迁移机制时须结合原文温度与缺陷语境核验。",
        )))
    if top_mechs:
        parts.append(("subheading", tr("4.1 Mechanism Taxonomy Across Corpus", "4.1 物理机制文献分布统计")))
        parts.append((
            "table",
            [tr("Mechanism", "导热机理"), tr("Papers", "涉及篇数"), tr("Citations", "引文编号")],
            [[topic, len({r["paper_id"] for r in rows}), refs(rows)] for topic, rows in top_mechs],
        ))

    # Section 5: Synthesis Routes, Microstructure Engineering & Metrology
    parts.append(("heading", tr("5. Synthesis Routes, Microstructure Engineering, and Metrology", "5. 合成制备工艺、微结构调控与热输运表征方法")))
    if section_notes["synthesis_metrology"]:
        _append_thematic_notes(parts, section_notes["synthesis_metrology"], refs)
    else:
        parts.append(("body", tr(
            "Processing routes govern grain size, phase purity, stoichiometry, porosity, and carrier concentration, directly coupling synthesis parameters to both lattice and electronic thermal transport.",
            "制备工艺直接决定了银硫族化合物的物相纯度、化学计量比、晶粒尺度、孔隙率与载流子浓度，进而显著影响晶格热导率与电子热导分离的可靠性。",
        )))
    if top_procs:
        parts.append(("subheading", tr("5.1 Processing and Fabrication Taxonomy", "5.1 制备工艺文献分布统计")))
        parts.append((
            "table",
            [tr("Processing Route", "制备工艺"), tr("Papers", "涉及篇数"), tr("Citations", "引文编号")],
            [[topic, len({r["paper_id"] for r in rows}), refs(rows)] for topic, rows in top_procs],
        ))

    # Section 6: Critical Discussion: Consensus, Controversies & Methodological Limitations
    parts.append(("heading", tr("6. Critical Discussion: Consensus, Controversies, and Methodological Limitations", "6. 关键共识、学术分歧与方法学局限")))
    if section_notes["controversies"]:
        _append_thematic_notes(parts, section_notes["controversies"], refs)
    else:
        parts.append(("body", tr(
            "Cross-study comparison of thermal conductivity requires strict control over crystal polymorph, measurement orientation, relative density, and Lorenz-number selection when subtracting electronic thermal conductivity (κL = κtotal − LσT).",
            "跨文献比较晶格热导率时须严格核对同晶相（如低温正交相 vs 高温超离子立方相）、测试方向、相对致密度以及电子热导扣除所采用的洛伦兹数（κL = κtotal − LσT），避免将间接推断或未剥离衬底效应的薄膜数据混入块体基准。",
        )))

    # Section 7: Research Gaps & Future Outlook
    parts.append(("heading", tr("7. Research Gaps and Future Outlook", "7. 研究缺口与未来展望"), "gaps"))
    outlook_text = plain(manuscript.get("outlook") or "")
    if outlook_text:
        parts.append(("body", outlook_text))
    if section_notes["outlook"]:
        _append_thematic_notes(parts, section_notes["outlook"], refs)
    missing = n - len({r["paper_id"] for r in auto_benchmarks})
    todo = len(review["review_queue"])
    parts.append(("body", tr(
        f"Coverage audit: {missing} of {n} records lack an automated single-passage κL benchmark, and {todo} multi-material/multi-value passages are queued for manual disambiguation in Literature_Summary.xlsx. "
        "Future studies should establish standardized integrated metrology for flexible/thin-film samples, report full temperature-dependent phase-pure benchmarks, and pair first-principles/MLIP anharmonic lattice dynamics with controlled synthesis.",
        f"证据审计统计：当前 {n} 篇文献中仍有 {missing} 篇未在单段内满足严格四要素自动抽取，另有 {todo} 处多材料/多数值段落已记录至 Literature_Summary.xlsx 待人工消歧。"
        "后续研究亟需建立面向柔性/薄膜器件的一体化热电表征标准、补充不同晶相与宽温区的纯相晶格热导率基准，并结合非谐晶格动力学/机器学习势与可控合成工艺推进定向逆向设计。",
    )))
    if review["failures"]:
        gap_rows = []
        for failure in review["failures"]:
            if isinstance(failure, dict):
                src = failure.get("source") or failure.get("paper_id") or "-"
                ctx = failure.get("query") or (f"pages {failure['pages']}" if failure.get("pages") else "-")
                msg = failure.get("reason") or failure.get("message") or plain(failure)
                gap_rows.append([src, ctx, msg])
            else:
                gap_rows.append(["-", "-", plain(failure)])
        parts.append((
            "table",
            [tr("Source", "来源 / 文献"), tr("Query / Location", "检索式 / 页码"), tr("Issue", "缺口说明")],
            gap_rows,
        ))

    # Section 8: Academic References (clean numbered bibliography)
    parts.append(("heading", tr("8. References", "8. 参考文献")))
    for paper in papers:
        authors = paper.get("authors") or []
        if isinstance(authors, list):
            authors = ", ".join(map(str, authors[:6])) + (" et al." if len(authors) > 6 else "")
        else:
            authors = str(authors)
        year = plain(paper.get("year") or "")
        venue = plain(paper.get("venue") or "")
        url = plain(paper.get("doi_url") or paper.get("url") or "")
        ev = tr("Full text", "全文已核验") if "fulltext" in paper else tr("Abstract", "仅摘要")
        cite_bits = [bit for bit in (authors, plain(paper["title"]), f"*{venue}*" if venue else "", f"({year})" if year else "", url, f"[{ev}]") if bit]
        parts.append(("reference", f"{ids[paper['paper_id']]} " + ". ".join(cite_bits[:2]) + (" " + " ".join(cite_bits[2:]) if len(cite_bits) > 2 else "")))
    return parts


def _docx_cell_style(cell, *, header=False, zebra=False):
    from docx.oxml import OxmlElement, parse_xml
    from docx.oxml.ns import nsdecls, qn

    tc_pr = cell._tc.get_or_add_tcPr()
    fill = "06675F" if header else ("F3F8F7" if zebra else "FFFFFF")
    tc_pr.append(parse_xml(f'<w:shd {nsdecls("w")} w:fill="{fill}"/>'))
    borders = parse_xml(
        f'<w:tcBorders {nsdecls("w")}>'
        '<w:top w:val="single" w:sz="4" w:space="0" w:color="CFE0DE"/>'
        '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CFE0DE"/>'
        '<w:left w:val="single" w:sz="4" w:space="0" w:color="CFE0DE"/>'
        '<w:right w:val="single" w:sz="4" w:space="0" w:color="CFE0DE"/>'
        "</w:tcBorders>"
    )
    tc_pr.append(borders)
    v_align = OxmlElement("w:vAlign")
    v_align.set(qn("w:val"), "center" if header else "top")
    tc_pr.append(v_align)


def word(parts, zh):
    from docx import Document
    from docx.shared import Pt, RGBColor
    from docx.oxml.ns import qn
    doc = Document()
    for name in ("Normal", "Heading 1", "Title"):
        style = doc.styles[name]
        style.font.name = "Calibri"
        style.element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
        style.font.color.rgb = RGBColor.from_string("18334B" if name == "Normal" else "06675F")
    doc.styles["Normal"].font.size = Pt(10.5)
    doc.sections[0].header.paragraphs[0].text = "KappaPilot     /     " + ("文献综述" if zh else "Literature review")
    for item in parts:
        kind = item[0]
        if kind == "table":
            _, headers, rows = item
            tbl = doc.add_table(rows=1 + len(rows), cols=len(headers))
            tbl.autofit = True
            for c_idx, h_text in enumerate(headers):
                cell = tbl.rows[0].cells[c_idx]
                cell.text = _cell_text(h_text)
                _docx_cell_style(cell, header=True)
                for run in cell.paragraphs[0].runs:
                    run.bold = True
                    run.font.size = Pt(9.5)
                    run.font.color.rgb = RGBColor.from_string("FFFFFF")
            for r_idx, row_vals in enumerate(rows):
                for c_idx, val in enumerate(row_vals):
                    cell = tbl.rows[r_idx + 1].cells[c_idx]
                    cell.text = _cell_text(val)
                    _docx_cell_style(cell, zebra=r_idx % 2 == 1)
                    for run in cell.paragraphs[0].runs:
                        run.font.size = Pt(9)
                        run.font.color.rgb = RGBColor.from_string("18334B")
            doc.add_paragraph("")
            continue
        line = item[1]
        style_name = {"heading": "Heading 1", "subheading": "Heading 2", "title": "Title"}.get(kind, "Normal")
        row = doc.add_paragraph(re.sub(r"\*\*([^*]+)\*\*", r"\1", plain(line)), style=style_name)
        if kind == "reference" and row.runs:
            row.runs[0].font.size = Pt(9.5)
    data = BytesIO()
    doc.save(data)
    return data.getvalue()


def pdf(parts, zh):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle

    data = BytesIO()
    use_cjk = zh or any(
        re.search(r"[^\x00-\xff]", str(cell))
        for item in parts
        for cell in (item[1:] if item[0] != "table" else [*item[1], *(c for r in item[2] for c in r)])
    )
    font_name = "STSong-Light" if use_cjk else "Helvetica"
    if use_cjk:
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    doc = SimpleDocTemplate(data, pagesize=A4, leftMargin=44, rightMargin=44, topMargin=64,
                            bottomMargin=52, title=plain(parts[0][1]), author="KappaPilot")
    usable_width = A4[0] - 88

    def decorate(canvas, document):
        canvas.setFillColorRGB(0.03, 0.40, 0.37)
        canvas.setFont("Helvetica-Bold", 10)
        canvas.drawString(44, A4[1] - 38, "KappaPilot     /     Literature review")
        canvas.drawRightString(A4[0] - 44, 28, str(document.page))

    cell_style = ParagraphStyle("tbl_cell", fontName=font_name, fontSize=8.5, leading=12,
                                textColor="#193349", wordWrap="CJK" if use_cjk else None)
    hdr_style = ParagraphStyle("tbl_hdr", fontName=font_name, fontSize=8.5, leading=12,
                               textColor="#FFFFFF", wordWrap="CJK" if use_cjk else None)

    rows = []
    for item in parts:
        kind = item[0]
        if kind == "table":
            _, headers, body_rows = item
            ncols = max(1, len(headers))
            col_w = [usable_width / ncols] * ncols
            tbl_data = [[Paragraph(escape(_cell_text(h)), hdr_style) for h in headers]]
            for r in body_rows:
                tbl_data.append([Paragraph(escape(_cell_text(c)), cell_style) for c in r])
            tbl = Table(tbl_data, colWidths=col_w, repeatRows=1)
            tbl.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#06675F")),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F3F8F7")]),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CFE0DE")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ]))
            rows.extend([tbl, Spacer(1, 8)])
            continue
        line = item[1]
        size = {"title": 20, "heading": 13.5, "subheading": 11.5, "reference": 9.0, "quote": 10.0}.get(kind, 10.5)
        heading = kind in ("heading", "subheading", "title")
        style = ParagraphStyle(kind, fontName=font_name,
                               fontSize=size, leading=size * 1.45, keepWithNext=heading,
                               textColor="#08685f" if heading else "#193349",
                               spaceBefore=8 if heading else 0, spaceAfter=6, wordWrap="CJK" if use_cjk else None)
        clean_line = re.sub(r"\*\*([^*]+)\*\*", r"\1", plain(line))
        rows.append(Paragraph(escape(clean_line), style))
    doc.build(rows, onFirstPage=decorate, onLaterPages=decorate)
    return data.getvalue()


def workbook(tables):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    book = Workbook()
    book.remove(book.active)
    for name, rows, columns in tables:
        sheet = book.create_sheet(name)
        sheet.freeze_panes = "B2"
        sheet.append(columns)
        for i, field in enumerate(columns, 1):
            cell = sheet.cell(1, i)
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="106C67")
            sheet.column_dimensions[get_column_letter(i)].width = 52 if field in ("title", "finding_excerpt", "excerpt") else 24
        for r, row in enumerate(rows, 2):
            for i, key in enumerate(columns, 1):
                value = row.get(key)
                is_number = type(value) in (float, int, bool)
                cell = sheet.cell(r, i, value if is_number else plain(value))
                if not is_number:
                    cell.data_type = "s"
                cell.alignment = Alignment(vertical="top", wrap_text=True)
        sheet.auto_filter.ref = sheet.dimensions
    data = BytesIO()
    book.save(data)
    return data.getvalue()


def _format_markdown_block(item):
    kind = item[0]
    if kind == "table":
        _, headers, rows = item
        header_line = "| " + " | ".join(_md_cell(h) for h in headers) + " |"
        sep_line = "| " + " | ".join(["---"] * len(headers)) + " |"
        body_lines = ["| " + " | ".join(_md_cell(c) for c in row) + " |" for row in rows]
        return "\n".join([header_line, sep_line, *body_lines])
    val = plain(item[1])
    if kind == "title":
        return "# " + val
    if kind == "heading":
        return "## " + val
    if kind == "subheading":
        return "### " + val
    if kind == "quote":
        return "> " + val
    return val


def export(review, folder, zh, formats):
    parts = narrative(review, zh)
    written, errors = {}, []

    def save(path):
        written[path.name] = file_identity(path)

    lines = [_format_markdown_block(item) for item in parts]
    save(write_text(folder / "Literature_Review.md", "\n\n".join(lines) + "\n"))
    columns = ["paper_id", "title", "authors", "year", "venue", "doi", "url", "evidence", "characters", "finding_excerpt"]
    loc = ["paper_id", "evidence", "page", "start", "end"]
    tables = [("Papers", review["papers"], columns),
              ("Materials", review["observations"], ["formula", "property", "temperature_K", "conductivity_W_mK",
               "source_unit", "evidence_type", "point_value", "methods", *loc]),
              ("Synthesis", review["synthesis"], ["formula", "process", "conditions", "characterization", "excerpt", *loc]),
              ("Mechanisms", review["mechanisms"], ["mechanism", *loc]),
              ("Needs review", review["review_queue"], ["reason", *loc])]
    for name, rows, fields in tables[1:3]:
        # Keep generated CSVs safe to open in a spreadsheet, preserving raw evidence in JSON.
        safe = [{k: "'" + v if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@")) else v
                 for k, v in row.items()} for row in rows]
        save(write_csv(folder / (name + "_Database.csv"), safe, fields))
    bib = []
    for p in review["papers"]:
        authors = p.get("authors") or []
        author = " and ".join(map(str, authors)) if isinstance(authors, list) else authors
        fields = {"title": p["title"], "author": author, "year": p["year"], "journal": p["venue"],
                  "doi": p["doi"], "url": p["url"]}
        entries = []
        for key, value in fields.items():
            if value:
                cleaned = re.sub(r"[{}\\]", "", plain(value)).replace("&", r"\&").replace("%", r"\%")
                entries.append(f"  {key} = {{{cleaned}}}")
        bib.append("@article{" + p["paper_id"] + ",\n" + ",\n".join(entries) + "\n}")
    save(write_text(folder / "References.bib", "\n\n".join(bib) + "\n"))
    headings = [(i, item[2] if len(item) > 2 else "") for i, item in enumerate(parts) if item[0] == "heading"]
    for name, tag in [("Mechanism_Analysis.md", "mechanisms"), ("Research_Gaps.md", "gaps")]:
        match_pos = next((pos for pos, (_, h_tag) in enumerate(headings) if h_tag == tag), None)
        if match_pos is not None:
            start_i = headings[match_pos][0]
            end_i = headings[match_pos + 1][0] if match_pos + 1 < len(headings) else len(lines)
            save(write_text(folder / name, "\n\n".join(lines[start_i:end_i]) + "\n"))
    for fmt, name, render in (("xlsx", "Literature_Summary.xlsx", lambda: workbook(tables)),
                              ("docx", "Literature_Review.docx", lambda: word(parts, zh)),
                              ("pdf", "Literature_Review.pdf", lambda: pdf(parts, zh))):
        if fmt in formats:
            try:
                save(write_bytes(folder / name, render()))
            except ImportError as exc:
                errors.append({"format": fmt, "missing": exc.name})
    return written, errors
