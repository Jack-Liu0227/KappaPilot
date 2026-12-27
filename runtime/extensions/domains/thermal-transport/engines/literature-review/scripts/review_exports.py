"""Render publication-grade review manuscripts (MD, PDF, DOCX, optional LaTeX) and separate evidence audits."""
from collections import defaultdict
from io import BytesIO
import json
from pathlib import Path
import re
from xml.sax.saxutils import escape

from common import file_identity, workspace_path, write_bytes, write_csv, write_text


def plain(value):
    if isinstance(value, (list, dict)):
        value = json.dumps(value, ensure_ascii=False)
    text = re.sub(r"[\x00-\x1f]", " ", str(value if value is not None else ""))
    text = re.sub(r"</?(?:i|b|em|strong|sup|sub|span)[^>]*>", "", text, flags=re.I)
    return text.strip()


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


def _format_num_list(nums):
    """Format sorted citation numbers cleanly, collapsing runs >= 3 into ranges like [1-3]."""
    unique = sorted(set(nums))
    if not unique:
        return ""
    ranges = []
    start = prev = unique[0]
    for n in unique[1:]:
        if n == prev + 1:
            prev = n
        else:
            ranges.append(f"{start}-{prev}" if prev - start >= 2 else ", ".join(str(x) for x in range(start, prev + 1)))
            start = prev = n
    ranges.append(f"{start}-{prev}" if prev - start >= 2 else ", ".join(str(x) for x in range(start, prev + 1)))
    return "[" + ", ".join(ranges) + "]"


_PID_TOKEN_RE = re.compile(r"\[([Pp][A-Za-z0-9_-]{2,32}(?:\s*,\s*[Pp][A-Za-z0-9_-]{2,32})*)\]")


def _expand_inline_citations(text, number_for):
    def repl(match):
        nums = []
        for tok in match.group(1).split(","):
            pid = tok.strip()
            num = number_for(pid)
            if num is not None:
                nums.append(num)
        return _format_num_list(nums) if nums else match.group(0)
    return _PID_TOKEN_RE.sub(repl, text)


def _append_thematic_notes(parts, notes, refs_fn, pid_to_num):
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
            claim = _expand_inline_citations(plain(note.get("claim") or ""), pid_to_num.get)
            cite_str = refs_fn(note.get("citations") or [], limit=30)
            parts.append(("body", _append_missing_cites(claim, cite_str)))


def _is_thermal_corpus(review):
    if review.get("thermal_benchmarks") or (review.get("manuscript") or {}).get("benchmarks"):
        return True
    topic = str(review.get("topic") or "").lower()
    return bool(re.search(r"thermal|phonon|kappa|thermoelectric|ag2|chalcogenide|声子|热导|热电", topic))


def _parse_inline_nums(text):
    nums = set()
    for match in re.finditer(r"\[(\d+(?:\s*[-–,]\s*\d+)*)\]", text or ""):
        for part in match.group(1).split(","):
            part = part.strip()
            if "-" in part or "–" in part:
                bounds = re.split(r"[-–]", part)
                if len(bounds) == 2 and bounds[0].strip().isdigit() and bounds[1].strip().isdigit():
                    a, b = int(bounds[0]), int(bounds[1])
                    if a <= b and b - a <= 100:
                        nums.update(range(a, b + 1))
            elif part.isdigit():
                nums.add(int(part))
    return nums


def _append_missing_cites(text, cite_str):
    """Append citation string only for numbers not already cited inline in text."""
    if not cite_str:
        return text
    existing = _parse_inline_nums(text)
    needed = sorted(_parse_inline_nums(cite_str) - existing)
    if not needed:
        return text
    suffix = _format_num_list(needed)
    tail = re.search(r"\[\d+(?:\s*[-–,]\s*\d+)*\](?P<end>[.。]?)$", text)
    if tail:
        return text[:tail.start()] + _format_num_list(_parse_inline_nums(tail[0]) | set(needed)) + tail['end']
    if text.endswith((".", "。")):
        return f"{text[:-1]} {suffix}{text[-1]}"
    return f"{text} {suffix}"


def _render_reference_line(paper, num_label):
    authors = paper.get("authors") or []
    if isinstance(authors, list):
        clean_authors = [plain(a).rstrip(".") for a in authors if plain(a)]
        author_str = ", ".join(clean_authors[:6]) + (" et al." if len(clean_authors) > 6 else "")
    else:
        author_str = plain(authors).rstrip(".")
    title = plain(paper.get("title") or paper.get("paper_id") or "").rstrip(".")
    venue = plain(paper.get("venue") or "").rstrip(".")
    year = plain(paper.get("year") or "")
    volume = plain(paper.get("volume"))
    issue = plain(paper.get("issue"))
    pages = plain(paper.get("pages"))
    locator = (f"**{volume}**" if volume else "") + (f"({issue})" if issue else "")
    journal = ", ".join(filter(None, (f"*{venue}*" if venue else "", year, locator, pages)))
    doi = plain(paper.get("doi"))
    link = f"doi:{doi}" if doi else plain(paper.get("doi_url") or paper.get("url"))
    return num_label + " " + ". ".join(s.rstrip(".") for s in (author_str, title, journal, link) if s)


def _narrative_structured(review, zh, figures):
    def tr(en, cn):
        return cn if zh else en

    manuscript = review["manuscript"]
    papers = {p["paper_id"]: p for p in review["papers"]}
    numbers = {}
    figures = list(manuscript.get("figures") or []) + list(figures or [])
    fig_counter = 0
    table_counter = 0
    equation_counter = 0
    placed_fig_ids = set()

    def number_for(pid):
        if pid not in papers:
            raise ValueError(f"Unknown manuscript citation: {pid}")
        return numbers.setdefault(pid, len(numbers) + 1)

    def cite_text(value, citations=()):
        text = _expand_inline_citations(plain(value), number_for)
        cites = _format_num_list(number_for(c["paper_id"]) for c in citations)
        return _append_missing_cites(text, cites)

    def emit_paragraphs(section):
        nonlocal equation_counter
        for para in section.get("paragraphs") or []:
            if "equation" in para:
                equation_counter = para.get("number", equation_counter + 1)
                parts.append(("equation", para["equation"], equation_counter))
            elif para.get("text"):
                parts.append(("body", cite_text(para["text"], para.get("citations", []))))

    def next_fig_part(fig):
        nonlocal fig_counter
        fig_counter += 1
        placed_fig_ids.add(fig.get("id") or fig.get("path"))
        rel = fig.get("rel_path") or fig.get("path")
        cap = cite_text(fig.get("caption"), fig.get("citations", []))
        prefix = tr(f"Figure {fig_counter}. ", f"图 {fig_counter}. ")
        return ("figure", rel, prefix + cap, fig_counter)

    def emit_table(caption, headers, rows, notes="", citations=()):
        nonlocal table_counter
        table_counter += 1
        prefix = tr(f"Table {table_counter}. ", f"表 {table_counter}. ")
        parts.append(("table_caption", prefix + cite_text(caption or tr("Comparative Summary", "综合对比表"), citations)))
        clean_rows = [
            [cite_text(c) for c in row]
            for row in rows
        ]
        parts.append(("table", headers, clean_rows))
        if notes:
            parts.append(("table_note", cite_text(notes)))

    parts = [("title", plain(manuscript.get("title") or review["topic"]))]
    if manuscript.get("authors"):
        parts.append(("meta", ", ".join(plain(a) for a in manuscript["authors"])))

    if manuscript.get("abstract"):
        parts.append(("abstract", tr("**Abstract:** ", "**摘要：** ") + cite_text(manuscript["abstract"])))
    if manuscript.get("keywords"):
        sep = "；" if zh else "; "
        parts.append(("body", tr("**Keywords:** ", "**关键词：** ") + sep.join(plain(k) for k in manuscript["keywords"])))
    if manuscript.get("highlights"):
        parts.append(("subheading", tr("Research Highlights", "核心要点")))
        for hl in manuscript["highlights"]:
            parts.append(("body", "- " + cite_text(hl)))

    def emit_section(sec, number, level):
        heading = re.sub(r"^\d+(?:\.\d+)*\.?\s+", "", plain(sec["heading"]))
        kind = ("heading", "subheading", "subsubheading")[min(level, 2)]
        prefix = f"{number}. " if level == 0 else f"{number} "
        parts.append((kind, prefix + heading, sec.get("id", "")))
        emit_paragraphs(sec)
        for fig in sec.get("figures", []):
            parts.append(next_fig_part(fig))
        for tbl in sec.get("tables", []):
            emit_table(tbl.get("caption"), tbl["headers"], tbl["rows"], tbl.get("notes"), tbl.get("citations", []))
        for idx, sub in enumerate(sec.get("subsections", []), 1):
            emit_section(sub, f"{number}.{idx}", level + 1)
        for fig in figures:
            target = str(fig.get("section") or "").casefold()
            key = fig.get("id") or fig.get("path")
            if key not in placed_fig_ids and target and (target in sec.get("id", "").casefold() or target in heading.casefold()):
                parts.append(next_fig_part(fig))

    for idx, sec in enumerate(manuscript["sections"], 1):
        emit_section(sec, str(idx), 0)

    # Place any top-level manuscript tables / benchmarks / unplaced figures cleanly before References.
    for tbl in manuscript.get("tables") or []:
        emit_table(tbl.get("caption"), tbl["headers"], tbl["rows"], tbl.get("notes"), tbl.get("citations", []))
    if manuscript.get("benchmarks"):
        rows = [
            [row["formula"], row["phase"], row["temperature_K"], row["kappa_L"], row["method"],
             row["sample_and_mechanism"], cite_text("", row["citations"]).strip()]
            for row in manuscript["benchmarks"]
        ]
        emit_table(
            tr("Verified Quantitative Thermal Conductivity Benchmarks", "已核验晶格热导率定量基准"),
            [tr("Material", "材料"), tr("Phase", "晶相"), tr("Temp.", "温度"),
             tr("κL [W/(m·K)]", "κL"), tr("Method", "方法"),
             tr("Microstructure & Mechanism", "微结构与机理"), tr("Ref.", "文献")],
            rows,
        )
    for fig in figures:
        if (fig.get("id") or fig.get("path")) not in placed_fig_ids:
            parts.append(next_fig_part(fig))

    if manuscript.get("conclusion") or manuscript.get("outlook"):
        sec_num = len(manuscript["sections"]) + 1
        parts.append(("heading", tr(f"{sec_num}. Conclusions and Outlook", f"{sec_num}. 结论与展望"), "gaps"))
        for key in ("conclusion", "outlook"):
            if manuscript.get(key):
                parts.append(("body", cite_text(manuscript[key])))

    if numbers:
        parts.append(("heading", tr("References", "参考文献")))
    for pid, num in numbers.items():
        parts.append(("reference", _render_reference_line(papers[pid], f"[{num}]"), pid))
    return parts


def narrative(review, zh, *, figures=None):
    def tr(en, cn):
        return cn if zh else en

    papers = review["papers"]
    pid_to_num = {p["paper_id"]: i for i, p in enumerate(papers, 1)}
    ids = {pid: f"[{num}]" for pid, num in pid_to_num.items()}
    manuscript = review.get("manuscript") if isinstance(review.get("manuscript"), dict) else {}

    def refs(rows, limit=12):
        nums = [pid_to_num[row["paper_id"]] for row in rows if row.get("paper_id") in pid_to_num]
        unique = list(dict.fromkeys(nums))
        if not unique:
            return ""
        if len(unique) > limit:
            return _format_num_list(unique[:limit]) + f" (+{len(unique) - limit})"
        return _format_num_list(unique)

    if manuscript.get("sections"):
        return _narrative_structured(review, zh, figures)

    n, full = len(papers), sum("fulltext" in p for p in papers)
    abstract_only = n - full
    auto_benchmarks = review.get("thermal_benchmarks") or []
    curated_benchmarks = manuscript.get("benchmarks") or []
    total_benchmarks = len(curated_benchmarks) + len(auto_benchmarks)
    thermal_mode = _is_thermal_corpus(review)
    figures = list(figures or [])
    fig_counter = 0

    def next_fig(fig):
        nonlocal fig_counter
        fig_counter += 1
        prefix = tr(f"Figure {fig_counter}. ", f"图 {fig_counter}. ")
        return ("figure", fig.get("rel_path") or fig.get("path"), prefix + plain(fig.get("caption") or ""), fig_counter)

    mech_buckets = defaultdict(list)
    for row in review.get("mechanisms") or []:
        mech_buckets[_canonical_topic(row["mechanism"], zh)].append(row)
    top_mechs = sorted(mech_buckets.items(), key=lambda kv: (-len({r["paper_id"] for r in kv[1]}), kv[0]))
    proc_buckets = defaultdict(list)
    for row in review.get("synthesis") or []:
        proc_buckets[_canonical_topic(row["process"], zh)].append(row)
    top_procs = sorted(proc_buckets.items(), key=lambda kv: (-len({r["paper_id"] for r in kv[1]}), kv[0]))
    observed_formulas = list(dict.fromkeys(
        f for f in [
            *(r.get("formula") for r in auto_benchmarks),
            *(r.get("formula") for r in (review.get("observations") or [])),
            *(r.get("formula") for r in (review.get("synthesis") or [])),
        ] if f
    ))

    section_notes = defaultdict(list)
    for note in review.get("notes") or []:
        section_notes[_classify_note(note)].append(note)

    review_title = plain(manuscript.get("title") or review["topic"])
    parts = [("title", review_title)]

    abstract_text = plain(manuscript.get("abstract") or "")
    if not abstract_text:
        mech_preview = ("、".join(name for name, _ in top_mechs[:4]) if zh else ", ".join(name for name, _ in top_mechs[:4]))
        proc_preview = ("、".join(name for name, _ in top_procs[:3]) if zh else ", ".join(name for name, _ in top_procs[:3]))
        if thermal_mode:
            abstract_text = tr(
                f"This review systematically synthesizes {n} deduplicated publications ({full} full-text, {abstract_only} abstract/metadata) on {review['topic']}. "
                f"We examine quantitative lattice thermal conductivity (κL) benchmarks ({total_benchmarks} entries), dominant phonon-transport mechanisms"
                + (f" ({mech_preview})" if mech_preview else "")
                + (f", synthesis routes ({proc_preview})" if proc_preview else "")
                + ", metrology challenges, cross-study controversies, and priority research directions.",
                f"本综述系统梳理了围绕“{review['topic']}”检索并去重纳入的 {n} 篇文献（其中全文 {full} 篇、摘要/元数据 {abstract_only} 篇），"
                f"围绕晶格热导率（κL）定量基准（共 {total_benchmarks} 条可追溯记录）、核心声子输运与低热导调控机制"
                + (f"（聚焦{mech_preview}等）" if mech_preview else "")
                + (f"、合成制备与微结构调控工艺（涵盖{proc_preview}等）" if proc_preview else "")
                + "、热输运表征方法学分歧及未来研究方向展开批判性综合评述。",
            )
        else:
            abstract_text = tr(
                f"This review systematically synthesizes {n} deduplicated publications ({full} full-text, {abstract_only} abstract/metadata) on {review['topic']}. "
                "We organize current methodologies, comparative benchmarks, open controversies, and priority directions grounded in traceable full-text and bibliographic evidence.",
                f"本综述系统梳理了围绕“{review['topic']}”去重纳入的 {n} 篇文献（其中全文 {full} 篇、摘要/元数据 {abstract_only} 篇），"
                "围绕核心方法脉络、定量对比基准、学术争议与未来研究方向展开可追溯的系统评述。",
            )
    parts.append(("quote", tr("**Abstract:** ", "**摘要：** ") + _expand_inline_citations(abstract_text, pid_to_num.get)))

    keywords = manuscript.get("keywords") or []
    if not keywords:
        keywords = [review["topic"]] + [name for name, _ in top_mechs[:4]] + [name for name, _ in top_procs[:2]]
    parts.append(("body", tr("**Keywords:** ", "**关键词：** ") + ("；".join(keywords) if zh else "; ".join(keywords))))

    parts.append(("heading", tr("1. Introduction and Scope", "1. 引言与研究背景")))
    intro_text = plain(manuscript.get("introduction") or "")
    if intro_text:
        parts.append(("body", _expand_inline_citations(intro_text, pid_to_num.get)))
    elif thermal_mode:
        parts.append(("body", tr(
            f"Understanding and engineering lattice thermal conductivity (κL) in {review['topic']} is central to solid-state energy conversion and thermal management. "
            "Controlling heat transport requires decoupling electronic conduction from lattice vibrations through polymorphism, anharmonicity, chemical disorder, and hierarchical microstructure design.",
            f"深入理解并精准调控“{review['topic']}”体系的晶格热导率（κL），对固态热电转换、热管理及声子工程具有重要意义。"
            "该领域的核心科学问题在于：如何在维持优异电输运或结构稳定性的前提下，通过多晶相转变、强晶格非谐性、离子/结构无序与多尺度微结构散射实现电-声子输运解耦。",
        )))
    else:
        parts.append(("body", tr(
            f"Rapid growth across {review['topic']} has produced diverse methods and empirical findings that require unified comparison under transparent evidence criteria.",
            f"围绕“{review['topic']}”的研究近年来快速发展，形成了多路径方法体系与大量实证结果，亟需在透明证据标准下开展系统整合与批判性对比。",
        )))

    parts.append(("heading", tr("2. Search Methodology and Evidence Corpus", "2. 文献检索方法与语料范围")))
    parts.append(("body", tr(
        f"Across the supplied inputs, {n} unique records were retained after removing {len(review['duplicates'])} duplicates across scholarly databases ({full} full-text articles and {abstract_only} abstract/metadata records).",
        f"在本次输入中去重 {len(review['duplicates'])} 条重复记录后，最终纳入 {n} 篇独立文献（全文 {full} 篇，摘要/元数据 {abstract_only} 篇）。",
    )))
    for fig in figures:
        if fig.get("section") == "methodology":
            parts.append(next_fig(fig))

    parts.append(("heading", tr("3. Quantitative Benchmarks and Comparative Matrix", "3. 定量基准与文献比较")))
    if observed_formulas:
        formula_preview = ", ".join(observed_formulas[:8])
        parts.append(("body", tr(
            f"Extracted quantitative and processing evidence spans {formula_preview}.",
            f"本综述纳入文献提取的定量热输运及工艺证据主要涉及 {formula_preview} 等材料体系。",
        )))
    if curated_benchmarks:
        curated_rows = [
            [row["formula"], row["phase"], row["temperature_K"], row["kappa_L"],
             row["method"], row["sample_and_mechanism"], refs(row["citations"])]
            for row in curated_benchmarks
        ]
        parts.append(("table_caption", tr("Table 1. Curated Quantitative Thermal Conductivity Benchmarks", "表 1. 全文核验晶格热导率定量基准")))
        parts.append((
            "table",
            [tr("Material", "材料 / 化学式"), tr("Phase / Structure", "晶相 / 结构"), tr("Temp.", "温度"),
             tr("κL [W/(m·K)]", "晶格热导率 κL"), tr("Method", "方法"),
             tr("Microstructure & Mechanism", "微结构与机理"), tr("Ref.", "文献")],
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
        parts.append(("subheading", tr("3.1 Extracted Quantitative Benchmarks", "3.1 定量热导率基准汇总")))
        parts.append((
            "table",
            [tr("Formula", "化学式"), tr("Temperature", "温度"), tr("Evidence", "方法"),
             tr("κL [W/(m·K)]", "晶格热导率 κL"), tr("Citations", "引文")],
            bench_rows,
        ))
    for fig in figures:
        if fig.get("section") == "benchmarks":
            parts.append(next_fig(fig))

    prioritized = [p for p in papers if "fulltext" in p] + [p for p in papers if "fulltext" not in p]
    corpus_rows = []
    for p in prioritized[:12]:
        excerpt = plain(p.get("finding_excerpt") or p.get("abstract") or "-")
        if len(excerpt) > 130:
            excerpt = excerpt[:129].rstrip() + "…"
        corpus_rows.append([ids[p["paper_id"]], p.get("year") or "-", plain(p.get("title") or p["paper_id"])[:72], excerpt])
    if corpus_rows:
        parts.append(("subheading", tr("3.2 Representative Literature Matrix", "3.2 核心文献比较矩阵")))
        parts.append(("table", [tr("Ref", "编号"), tr("Year", "年份"), tr("Title", "文献标题"), tr("Key Finding / Scope", "核心发现与范围")], corpus_rows))

    parts.append(("heading", tr("4. Mechanisms and Thematic Analysis", "4. 核心物理机制与专题分析"), "mechanisms"))
    if section_notes["mechanisms"]:
        _append_thematic_notes(parts, section_notes["mechanisms"], refs, pid_to_num)
    else:
        parts.append(("body", tr(
            "Dominant mechanistic themes across the screened corpus are categorized below; mechanisms should be interpreted alongside phase stability and measurement temperature.",
            "文献中高频出现的调控机制与研究主题分布如下，跨体系对比时须结合具体温度与相结构条件进行解释。",
        )))
    if top_mechs:
        parts.append(("subheading", tr("4.1 Mechanism Taxonomy Across Corpus", "4.1 物理机制文献分布统计")))
        parts.append((
            "table",
            [tr("Mechanism", "导热机理"), tr("Papers", "涉及篇数"), tr("Citations", "引文编号")],
            [[topic, len({r["paper_id"] for r in rows}), refs(rows)] for topic, rows in top_mechs],
        ))
    for fig in figures:
        if fig.get("section") == "mechanisms":
            parts.append(next_fig(fig))

    parts.append(("heading", tr("5. Synthesis Routes, Microstructure, and Metrology", "5. 合成制备工艺、微结构调控与表征方法"), "synthesis"))
    if section_notes["synthesis_metrology"]:
        _append_thematic_notes(parts, section_notes["synthesis_metrology"], refs, pid_to_num)
    elif thermal_mode:
        parts.append(("body", tr(
            "Processing routes govern grain size, phase purity, stoichiometry, porosity, and carrier concentration, directly coupling synthesis parameters to thermal transport.",
            "制备工艺直接决定了材料的物相纯度、化学计量比、晶粒尺度、孔隙率与载流子浓度，进而显著影响热输运性能与电子热导分离的可靠性。",
        )))
    else:
        parts.append(("body", tr(
            "Experimental protocols, synthesis/fabrication conditions, and characterization methods reported across the corpus are summarized below.",
            "各研究采用的制备流程、实验条件与表征测试方法汇总如下。",
        )))
    if top_procs:
        parts.append(("subheading", tr("5.1 Processing and Fabrication Taxonomy", "5.1 制备工艺文献分布统计")))
        parts.append((
            "table",
            [tr("Processing Route", "制备工艺"), tr("Papers", "涉及篇数"), tr("Citations", "引文编号")],
            [[topic, len({r["paper_id"] for r in rows}), refs(rows)] for topic, rows in top_procs],
        ))

    parts.append(("heading", tr("6. Critical Discussion and Limitations", "6. 关键共识、学术分歧与方法学局限"), "controversies"))
    if section_notes["controversies"]:
        _append_thematic_notes(parts, section_notes["controversies"], refs, pid_to_num)
    elif thermal_mode:
        parts.append(("body", tr(
            "Cross-study comparison of thermal conductivity requires strict control over crystal polymorph, measurement orientation, relative density, and Lorenz-number selection (κL = κtotal − LσT).",
            "跨文献比较晶格热导率时须严格核对同晶相、测试方向、相对致密度以及电子热导扣除所采用的洛伦兹数（κL = κtotal − LσT），避免将未剥离衬底效应的薄膜数据混入块体基准。",
        )))
    else:
        parts.append(("body", tr(
            "Comparing results across independent studies requires aligning evaluation protocols, boundary conditions, and uncertainty reporting.",
            "跨研究横向对比需统一评测基准、实验边界条件与不确定度报告标准。",
        )))

    parts.append(("heading", tr("7. Conclusions and Future Outlook", "7. 研究缺口与未来展望"), "gaps"))
    outlook_text = plain(manuscript.get("outlook") or "")
    if outlook_text:
        parts.append(("body", _expand_inline_citations(outlook_text, pid_to_num.get)))
    if section_notes["outlook"]:
        _append_thematic_notes(parts, section_notes["outlook"], refs, pid_to_num)
    if not outlook_text and not section_notes["outlook"]:
        parts.append(("body", tr(
            "Future investigations should pair standardized phase-pure experimental metrology with predictive multiscale modeling to resolve remaining mechanistic and reproducibility gaps.",
            "后续研究亟需建立统一的标准表征规范，并将高精度多尺度计算与可控合成验证相结合，以弥合现有机制与复现性缺口。",
        )))

    parts.append(("heading", tr("8. References", "8. 参考文献")))
    for paper in papers:
        parts.append(("reference", _render_reference_line(paper, ids[paper["paper_id"]]), paper["paper_id"]))
    return parts


def build_audit_markdown(review, zh, ref_numbers=None):
    """Build standalone provenance & retrieval coverage audit document (separated from manuscript prose)."""
    def tr(en, cn):
        return cn if zh else en

    papers = review.get("papers") or []
    n = len(papers)
    full = sum("fulltext" in p for p in papers)
    abstract_only = sum(1 for p in papers if "fulltext" not in p and p.get("abstract"))
    metadata_only = n - full - abstract_only
    auto_benchmarks = review.get("thermal_benchmarks") or []
    todo = len(review.get("review_queue") or [])

    lines = [
        f"# {tr('Evidence Provenance and Retrieval Audit', '文献证据溯源与覆盖率审计报告')}",
        "",
        f"- **Topic:** {plain(review.get('topic'))}",
        f"- **Included Deduplicated Records:** {n} ({full} full-text, {abstract_only} abstract-only, {metadata_only} metadata-only)",
        f"- **Merged Duplicates:** {len(review.get('duplicates') or [])}",
        f"- **Automated Single-Passage Benchmarks:** {len(auto_benchmarks)}",
        f"- **Disambiguation Queue Items:** {todo}",
        f"- **Retrieval / Parsing Gaps:** {len(review.get('failures') or [])}",
        "",
    ]

    if review.get("queries"):
        lines.extend([f"## {tr('Search Coverage by Database', '分库检索覆盖统计')}", ""])
        by_source = defaultdict(list)
        for entry in review.get("search_coverage", []):
            by_source[entry["source"]].append(entry)
        if by_source:
            lines.append(f"| {tr('Database', '数据库')} | {tr('Hits', '命中数')} | {tr('Retained', '初筛保留')} | {tr('Failed', '失败检索式')} | {tr('Truncated', '达上限')} |")
            lines.append("| --- | --- | --- | --- | --- |")
            for source, entries in sorted(by_source.items()):
                hits = sum(e["records"] for e in entries)
                ret = sum(e["retained"] for e in entries)
                fail = sum(e["status"] == "failed" for e in entries)
                cap = sum(e["status"] == "truncated" for e in entries)
                lines.append(f"| {source} | {hits} | {ret} | {fail} | {cap} |")
            lines.append("")
        lines.extend([f"### {tr('Executed Queries', '检索式清单')}", ""])
        for idx, q in enumerate(review["queries"], 1):
            lines.append(f"- Q{idx}: `{plain(q)}`")
        lines.append("")

    if review.get("failures"):
        lines.extend([f"## {tr('Retrieval and Parsing Gaps', '检索与解析缺口清单')}", ""])
        lines.append(f"| {tr('Source', '来源 / 文献')} | {tr('Query / Location', '检索式 / 页码')} | {tr('Issue', '缺口说明')} |")
        lines.append("| --- | --- | --- |")
        for failure in review["failures"]:
            if isinstance(failure, dict):
                src = _md_cell(failure.get("source") or failure.get("paper_id") or "-")
                ctx = _md_cell(failure.get("query") or (f"pages {failure['pages']}" if failure.get("pages") else "-"))
                msg = _md_cell(failure.get("reason") or failure.get("message") or plain(failure))
                lines.append(f"| {src} | {ctx} | {msg} |")
            else:
                lines.append(f"| - | - | {_md_cell(failure)} |")
        lines.append("")

    lines.extend([f"## {tr('Included Corpus Verification Tiers', '纳入文献证据等级清单')}", ""])
    lines.append("| Ref | Year | Evidence Tier | DOI / URL | Title |")
    lines.append("| --- | --- | --- | --- | --- |")
    for idx, p in enumerate(papers, 1):
        tier = "fulltext" if "fulltext" in p else ("abstract" if p.get("abstract") else "metadata")
        url = _md_cell(p.get("doi_url") or p.get("url") or "-")
        num = idx if ref_numbers is None else ref_numbers.get(p["paper_id"])
        ref = f"[{num}]" if num else "-"
        lines.append(f"| {ref} | {p.get('year') or '-'} | {tier} | {url} | {_md_cell(p.get('title') or p.get('paper_id'))} |")
    lines.append("")
    return "\n".join(lines)


def _docx_cell_style(cell, *, header=False, zebra=False):
    from docx.oxml import OxmlElement, parse_xml
    from docx.oxml.ns import nsdecls, qn

    tc_pr = cell._tc.get_or_add_tcPr()
    if header:
        tc_pr.append(parse_xml(f'<w:shd {nsdecls("w")} w:fill="06675F"/>'))
        borders = (
            '<w:top w:val="single" w:sz="10" w:space="0" w:color="06675F"/>'
            '<w:bottom w:val="single" w:sz="8" w:space="0" w:color="06675F"/>'
            '<w:left w:val="none"/><w:right w:val="none"/>'
        )
    else:
        if zebra:
            tc_pr.append(parse_xml(f'<w:shd {nsdecls("w")} w:fill="F5F8F7"/>'))
        borders = (
            '<w:top w:val="none"/>'
            '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="DCE6E4"/>'
            '<w:left w:val="none"/><w:right w:val="none"/>'
        )
    tc_pr.append(parse_xml(f'<w:tcBorders {nsdecls("w")}>{borders}</w:tcBorders>'))
    v_align = OxmlElement("w:vAlign")
    v_align.set(qn("w:val"), "center" if header else "top")
    tc_pr.append(v_align)


def word(parts, zh, *, base_dir=None):
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Inches, Pt, RGBColor
    from docx.oxml.ns import qn

    doc = Document()
    for name in ("Normal", "Heading 1", "Heading 2", "Title"):
        if name not in doc.styles:
            continue
        style = doc.styles[name]
        style.font.name = "Times New Roman"
        style.element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
        style.font.color.rgb = RGBColor.from_string("202020")
    doc.styles["Normal"].font.size = Pt(10.5)
    doc.core_properties.title = plain(parts[0][1])[:255] if parts else ""
    doc.core_properties.author = next((plain(row[1])[:255] for row in parts if row[0] == "meta"), "")
    from review_math import MATH_SPAN, math_image

    def add_runs(row, text):
        for i, span in enumerate(MATH_SPAN.split(plain(text))):
            if i % 2:
                png, width, _, _ = math_image(span, 10.5)
                row.add_run().add_picture(BytesIO(png), width=Pt(width))
            else:
                for token in re.split(r"(\*\*[^*]+\*\*|\*[^*]+\*)", span):
                    run = row.add_run(token.strip("*") if token.startswith("*") else token)
                    if token.startswith("**"):
                        run.bold = True
                    elif token.startswith("*"):
                        run.italic = True

    for item in parts:
        kind = item[0]
        if kind == "equation":
            png, width, _, _ = math_image(item[1], 12)
            row = doc.add_paragraph()
            row.alignment = WD_ALIGN_PARAGRAPH.CENTER
            row.add_run().add_picture(BytesIO(png), width=Pt(min(width, 380)))
            row.add_run(f"    ({item[2]})")
            continue
        if kind == "figure":
            _, fig_rel, caption, _ = item
            fig_path = Path(fig_rel)
            if not fig_path.is_absolute() and base_dir is not None:
                fig_path = Path(base_dir) / fig_rel
            if fig_path.is_file():
                p_img = doc.add_paragraph()
                p_img.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p_img.add_run().add_picture(str(fig_path), width=Inches(6.0))
                p_cap = doc.add_paragraph()
                add_runs(p_cap, caption)
                p_cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
                if p_cap.runs:
                    p_cap.runs[0].italic = True
                    p_cap.runs[0].font.size = Pt(9.0)
            continue
        if kind == "table_caption":
            p_cap = doc.add_paragraph()
            add_runs(p_cap, item[1])
            if p_cap.runs:
                p_cap.runs[0].bold = True
                p_cap.runs[0].font.size = Pt(9.5)
                p_cap.runs[0].font.color.rgb = RGBColor.from_string("06675F")
            continue
        if kind == "table_note":
            p_note = doc.add_paragraph()
            add_runs(p_note, item[1])
            if p_note.runs:
                p_note.runs[0].italic = True
                p_note.runs[0].font.size = Pt(8.5)
            continue
        if kind == "table":
            _, headers, rows = item
            tbl = doc.add_table(rows=1 + len(rows), cols=len(headers))
            tbl.autofit = True
            for c_idx, h_text in enumerate(headers):
                cell = tbl.rows[0].cells[c_idx]
                add_runs(cell.paragraphs[0], _cell_text(h_text))
                _docx_cell_style(cell, header=True)
                for run in cell.paragraphs[0].runs:
                    run.bold = True
                    run.font.size = Pt(9.5)
                    run.font.color.rgb = RGBColor.from_string("FFFFFF")
            for r_idx, row_vals in enumerate(rows):
                for c_idx, val in enumerate(row_vals):
                    cell = tbl.rows[r_idx + 1].cells[c_idx]
                    add_runs(cell.paragraphs[0], _cell_text(val))
                    _docx_cell_style(cell, zebra=r_idx % 2 == 1)
                    for run in cell.paragraphs[0].runs:
                        run.font.size = Pt(9)
                        run.font.color.rgb = RGBColor.from_string("18334B")
            doc.add_paragraph("")
            continue
        line = item[1]
        style_name = {"heading": "Heading 1", "subheading": "Heading 2", "subsubheading": "Heading 3", "title": "Title"}.get(kind, "Normal")
        row = doc.add_paragraph(style=style_name)
        add_runs(row, line)
        if kind in ("reference", "meta") and row.runs:
            row.runs[0].font.size = Pt(9.0 if kind == "meta" else 9.5)
    data = BytesIO()
    doc.save(data)
    return data.getvalue()


def _proportional_col_widths(headers, rows, usable_width):
    ncols = max(1, len(headers))
    scores = []
    for c_idx in range(ncols):
        max_len = max(
            len(_cell_text(headers[c_idx])),
            *(min(64, len(_cell_text(r[c_idx]))) for r in rows[:30] if c_idx < len(r)),
            4,
        )
        scores.append(max(6.0, min(42.0, float(max_len) ** 0.72)))
    total = sum(scores) or float(ncols)
    return [usable_width * (s / total) for s in scores]


def _pdf_rich_text(text, size, math_dir):
    from hashlib import sha256
    from xml.sax.saxutils import quoteattr
    from review_math import MATH_SPAN, math_image

    rendered = []
    for i, span in enumerate(MATH_SPAN.split(plain(text))):
        if i % 2:
            png, width, height, depth = math_image(span, size)
            path = math_dir / (sha256(png).hexdigest() + ".png")
            if not path.exists():
                path.write_bytes(png)
            rendered.append(f'<img src={quoteattr(str(path))} width="{width}" height="{height}" valign="{-depth}"/>')
        else:
            value = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", escape(span))
            rendered.append(re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<i>\1</i>", value))
    return "".join(rendered)


def _journal_fonts(use_cjk):
    from reportlab.pdfbase import pdfmetrics
    if use_cjk:
        from reportlab.pdfbase.cidfonts import UnicodeCIDFont
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
        pdfmetrics.registerFontFamily("STSong-Light", normal="STSong-Light", bold="STSong-Light", italic="STSong-Light", boldItalic="STSong-Light")
        return "STSong-Light", "STSong-Light"
    try:
        import matplotlib
    except ImportError:
        return "Times-Roman", "Times-Bold"
    from reportlab.pdfbase.ttfonts import TTFont
    font_dir = Path(matplotlib.get_data_path()) / "fonts/ttf"
    for name in ("DejaVuSerif", "DejaVuSerif-Bold", "DejaVuSerif-Italic", "DejaVuSerif-BoldItalic"):
        if name not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(TTFont(name, str(font_dir / (name + ".ttf"))))
    pdfmetrics.registerFontFamily("DejaVuSerif", normal="DejaVuSerif", bold="DejaVuSerif-Bold",
                                  italic="DejaVuSerif-Italic", boldItalic="DejaVuSerif-BoldItalic")
    return "DejaVuSerif", "DejaVuSerif-Bold"


_SIDE_MARGIN, _TOP_MARGIN, _BOTTOM_MARGIN, _COLUMN_GAP = 44, 44, 42, 18


def journal_body_style(use_cjk):
    from reportlab.lib.styles import ParagraphStyle
    normal, bold = _journal_fonts(use_cjk)
    body = ParagraphStyle("body", fontName=normal, fontSize=9.5, leading=13, autoLeading="max",
                          wordWrap="CJK" if use_cjk else None, spaceAfter=5, allowWidows=0, allowOrphans=0)
    return body, bold


def journal_column_geometry():
    from reportlab.lib.pagesizes import A4
    return (A4[0] - 2 * _SIDE_MARGIN - _COLUMN_GAP) / 2, A4[1] - _TOP_MARGIN - _BOTTOM_MARGIN


def pdf(parts, zh, *, base_dir=None, pagination=None):
    from tempfile import TemporaryDirectory
    with TemporaryDirectory(dir=base_dir) as math_dir:
        return _journal_pdf(parts, zh, base_dir, Path(math_dir), pagination)


def _journal_pdf(parts, zh, base_dir, math_dir, pagination=None):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.utils import ImageReader, simpleSplit
    from reportlab.pdfgen.canvas import Canvas
    from reportlab.platypus import (BalancedColumns, BaseDocTemplate, Frame, Image, KeepInFrame, KeepTogether,
                                    PageTemplate, Paragraph, Table, TableStyle)
    from review_math import math_image

    data = BytesIO()
    use_cjk = zh or any(re.search(r"[\u3400-\u9fff]", str(item[1:])) for item in parts)
    base, bold = journal_body_style(use_cjk)
    normal = base.fontName
    title = plain(parts[0][1]) if parts else "Literature Review"
    doc = BaseDocTemplate(data, pagesize=A4, leftMargin=_SIDE_MARGIN, rightMargin=_SIDE_MARGIN, topMargin=_TOP_MARGIN,
                          bottomMargin=_BOTTOM_MARGIN, title=title, author=next((p[1] for p in parts if p[0] == "meta"), ""))
    frame = Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, leftPadding=0, rightPadding=0,
                  topPadding=0, bottomPadding=0, id="page")
    running_title = simpleSplit(title, normal, 8, doc.width - 48)[0] if title else ""

    def decorate(canvas, document):
        canvas.saveState()
        canvas.setFillColor(colors.HexColor("#454545"))
        canvas.setFont(normal, 8)
        if document.page > 1:
            canvas.drawString(doc.leftMargin, A4[1] - 29, running_title)
        canvas.drawRightString(A4[0] - doc.rightMargin, 25, str(document.page))
        canvas.restoreState()

    doc.addPageTemplates(PageTemplate(id="journal", frames=[frame], onPage=decorate))

    def style(name, **overrides):
        return ParagraphStyle(name, parent=base, **overrides)

    styles = {
        "body": base,
        "title": style("title", fontName=bold, fontSize=20, leading=24, spaceAfter=7, keepWithNext=True),
        "meta": style("byline", fontSize=10, leading=14, spaceAfter=10),
        "abstract": style("abstract", fontSize=10, leading=14.5, spaceAfter=8),
        "heading": style("section", fontName=bold, fontSize=12, leading=15, spaceBefore=8, keepWithNext=True),
        "subheading": style("subsection", fontName=bold, fontSize=10, leading=13, spaceBefore=4, keepWithNext=True),
        "subsubheading": style("subsubsection", fontName=bold, fontSize=9.5, leading=12, spaceBefore=3, keepWithNext=True),
        "reference": style("reference", fontSize=8.2, leading=11.0, leftIndent=16, firstLineIndent=-16, spaceAfter=4),
        "table_caption": style("table caption", fontName=bold, fontSize=9, leading=12, keepWithNext=True),
        "table_note": style("table note", fontSize=8.5, leading=11),
        "caption": style("figure caption", fontSize=9, leading=12, spaceBefore=4, spaceAfter=7),
        "header": style("column heading", fontName=bold, fontSize=8, leading=10),
        "cell": style("table cell", fontSize=8, leading=10),
    }

    body_pages = set()

    class BodyParagraph(Paragraph):
        def draw(self):
            body_pages.add(self.canv.getPageNumber())
            super().draw()

    def paragraph(text, kind, record=False):
        st = styles[kind]
        cls = BodyParagraph if record else Paragraph
        return cls(_pdf_rich_text(text, st.fontSize, math_dir), st)

    story, columns = [], []
    body_started = False
    in_section = False
    col_width, _ = journal_column_geometry()
    measure = Canvas(BytesIO())

    def flush_columns():
        if not columns:
            return
        if len(columns) <= 4 and sum(f.wrapOn(measure, col_width, doc.height)[1] + f.getSpaceAfter() + f.getSpaceBefore()
                                     for f in columns) <= 84:
            story.append(KeepInFrame(col_width, doc.height, columns[:], hAlign="LEFT"))
        else:
            story.append(BalancedColumns(columns[:], nCols=2, innerPadding=_COLUMN_GAP, leftPadding=0,
                                         rightPadding=0, topPadding=0, bottomPadding=0, needed=52))
        columns.clear()

    for item in parts:
        kind = item[0]
        if kind == "heading":
            in_section = len(item) > 2
        if kind in ("heading", "subheading"):
            body_started = True
        if kind in ("figure", "table", "table_caption", "table_note"):
            flush_columns()
        if kind == "figure":
            path = Path(base_dir or ".") / item[1]
            iw, ih = ImageReader(str(path)).getSize()
            scale = min(doc.width / iw, 225 / ih)
            img = Image(str(path), width=iw * scale, height=ih * scale)
            story.append(KeepTogether([img, paragraph(item[2], "caption")]))
        elif kind == "table":
            _, headers, body_rows = item
            cells = [[paragraph(h, "header") for h in headers]]
            cells.extend([paragraph(c, "cell") for c in row] for row in body_rows)
            table = Table(cells, colWidths=_proportional_col_widths(headers, body_rows, doc.width),
                          repeatRows=1, splitInRow=1, spaceAfter=5)
            table.setStyle(TableStyle([
                ("LINEABOVE", (0, 0), (-1, 0), 0.9, colors.black),
                ("LINEBELOW", (0, 0), (-1, 0), 0.5, colors.black),
                ("LINEBELOW", (0, -1), (-1, -1), 0.9, colors.black),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 3), ("RIGHTPADDING", (0, 0), (-1, -1), 3),
            ]))
            story.append(table)
        elif kind == "equation":
            png, width, height, _ = math_image(item[1], 12)
            label_width = 34
            scale = min(1, (col_width - label_width - 4) / width)
            equation = Table([[Image(BytesIO(png), width=width * scale, height=height * scale), f"({item[2]})"]],
                             colWidths=[col_width - label_width, label_width], spaceBefore=4, spaceAfter=6)
            equation.setStyle(TableStyle([("ALIGN", (0, 0), (0, 0), "CENTER"), ("ALIGN", (1, 0), (1, 0), "RIGHT"),
                                          ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("FONTNAME", (0, 0), (-1, -1), normal)]))
            columns.append(equation)
        else:
            row = paragraph(item[1], "abstract" if kind == "quote" else kind,
                            record=pagination is not None and in_section and kind == "body")
            if body_started and kind not in ("table_caption", "table_note"):
                columns.append(row)
            else:
                story.append(row)
    flush_columns()
    doc.build(story)
    if pagination is not None:
        pagination.update(body_pages=sorted(body_pages), total_pages=doc.page)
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
    if kind == "equation":
        return f"$$\n{item[1]} \\tag{{{item[2]}}}\n$$"
    if kind == "figure":
        _, fig_rel, caption, fig_num = item
        return f"![Figure {fig_num}]({Path(fig_rel).as_posix()})\n\n*{plain(caption)}*"
    if kind == "table_caption":
        return f"**{plain(item[1])}**"
    if kind == "table_note":
        return f"*Note: {plain(item[1])}*"
    if kind == "table":
        _, headers, rows = item
        header_line = "| " + " | ".join(_md_cell(h) for h in headers) + " |"
        sep_line = "| " + " | ".join(["---"] * len(headers)) + " |"
        body_lines = ["| " + " | ".join(_md_cell(c) for c in row) + " |" for row in rows]
        return "\n".join([header_line, sep_line, *body_lines])
    val = plain(item[1])
    if kind == "title":
        return "# " + val
    if kind == "meta":
        return "*" + val + "*"
    if kind == "heading":
        return "## " + val
    if kind == "subheading":
        return "### " + val
    if kind == "subsubheading":
        return "#### " + val
    if kind == "quote":
        return "> " + val
    return val


def export(review, folder, zh, formats, *, figures=None, compile_latex=False, pagination=None):
    from latex_export import compile_latex as compile_package, escape_prose, export_latex_package
    from subprocess import TimeoutExpired

    folder = workspace_path(folder)
    parts = narrative(review, zh, figures=[f for f in figures or [] if not f.get("audit_only")])
    written, errors = {}, []

    for i, item in enumerate(parts):
        if item[0] != "figure":
            continue
        path = workspace_path(folder / item[1])
        if not path.is_file():
            path = workspace_path(item[1])
        if not path.is_file():
            raise ValueError(f"Manuscript figure is missing: {item[1]}")
        if not path.is_relative_to(folder.resolve()):
            name = f"illustration_{item[3]}{path.suffix.lower()}"
            path = write_bytes(folder / "figures" / name, path.read_bytes())
        relative = path.relative_to(folder.resolve()).as_posix()
        parts[i] = (item[0], relative, *item[2:])
        written[relative] = file_identity(path)

    def save(path):
        written[path.name] = file_identity(path)

    lines = [_format_markdown_block(item) for item in parts]
    save(write_text(folder / "Literature_Review.md", "\n\n".join(lines) + "\n"))

    columns = ["paper_id", "title", "authors", "year", "venue", "volume", "issue", "pages", "doi", "url", "evidence", "characters", "finding_excerpt"]
    loc = ["paper_id", "evidence", "page", "start", "end"]
    tables = [("Papers", review["papers"], columns),
              ("Materials", review["observations"], ["formula", "property", "temperature_K", "conductivity_W_mK",
               "source_unit", "evidence_type", "point_value", "methods", *loc]),
              ("Synthesis", review["synthesis"], ["formula", "process", "conditions", "characterization", "excerpt", *loc]),
              ("Mechanisms", review["mechanisms"], ["mechanism", *loc]),
              ("Needs review", review["review_queue"], ["reason", *loc])]
    for name, rows, fields in tables[1:3]:
        safe = [{k: "'" + v if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@")) else v
                 for k, v in row.items()} for row in rows]
        save(write_csv(folder / (name + "_Database.csv"), safe, fields))

    bib = []
    for p in review["papers"]:
        authors = p.get("authors") or []
        author = " and ".join(map(str, authors)) if isinstance(authors, list) else authors
        fields = {"title": p["title"], "author": author, "year": p["year"], "journal": p["venue"],
                  "volume": p.get("volume"), "number": p.get("issue"), "pages": p.get("pages"),
                  "doi": p["doi"], "url": p["url"] if not p["doi"] else ""}
        entries = []
        for key, value in fields.items():
            if value:
                cleaned = escape_prose(plain(value))
                if key == "title":
                    cleaned = "{" + cleaned + "}"
                entries.append(f"  {key} = {{{cleaned}}}")
        bib.append("@article{" + p["paper_id"] + ",\n" + ",\n".join(entries) + "\n}")
    save(write_text(folder / "References.bib", "\n\n".join(bib) + "\n"))

    headings = [(i, item[2] if len(item) > 2 else "") for i, item in enumerate(parts) if item[0] == "heading"]
    mech_pos = next((pos for pos, (_, h_tag) in enumerate(headings) if h_tag == "mechanisms"), None)
    if mech_pos is not None:
        start_i = headings[mech_pos][0]
        end_pos = next((pos for pos in range(mech_pos + 1, len(headings)) if headings[pos][1] == "gaps"), None)
        end_i = headings[end_pos][0] if end_pos is not None else (headings[mech_pos + 1][0] if mech_pos + 1 < len(headings) else len(lines))
        save(write_text(folder / "Mechanism_Analysis.md", "\n\n".join(lines[start_i:end_i]) + "\n"))

    ref_numbers = {p[2]: i for i, p in enumerate((p for p in parts if p[0] == "reference"), 1)}
    audit_md = build_audit_markdown(review, zh, ref_numbers)
    for fig in figures or []:
        if fig.get("audit_only"):
            audit_md += f"\n![{plain(fig['caption'])}]({fig['rel_path']})\n"
    gaps_pos = next((pos for pos, (_, h_tag) in enumerate(headings) if h_tag == "gaps"), None)
    gaps_sections = []
    if gaps_pos is not None:
        start_i = headings[gaps_pos][0]
        end_i = headings[gaps_pos + 1][0] if gaps_pos + 1 < len(headings) else len(lines)
        gaps_sections.append("\n\n".join(lines[start_i:end_i]))
    if review.get("failures"):
        gap_lines = [
            "## " + ("检索与解析缺口清单" if zh else "Retrieval and Parsing Gaps"),
            "",
            "| " + ("来源 / 文献" if zh else "Source") + " | " + ("检索式 / 页码" if zh else "Query / Location") + " | " + ("缺口说明" if zh else "Issue") + " |",
            "| --- | --- | --- |",
        ]
        for failure in review["failures"]:
            if isinstance(failure, dict):
                src = _md_cell(failure.get("source") or failure.get("paper_id") or "-")
                ctx = _md_cell(failure.get("query") or (f"pages {failure['pages']}" if failure.get("pages") else "-"))
                msg = _md_cell(failure.get("reason") or failure.get("message") or plain(failure))
                gap_lines.append(f"| {src} | {ctx} | {msg} |")
            else:
                gap_lines.append(f"| - | - | {_md_cell(failure)} |")
        gaps_sections.append("\n".join(gap_lines))
    save(write_text(folder / "Research_Gaps.md", "\n\n".join(gaps_sections) + "\n"))

    if "audit" in formats or bool((review.get("manuscript") or {}).get("sections")):
        save(write_text(folder / "Evidence_Audit.md", audit_md))

    for fig in figures or []:
        fig_path = Path(fig.get("path") or "")
        if fig_path.is_file():
            written[fig.get("rel_path") or fig_path.name] = file_identity(fig_path)

    for fmt, name, render in (("xlsx", "Literature_Summary.xlsx", lambda: workbook(tables)),
                              ("docx", "Literature_Review.docx", lambda: word(parts, zh, base_dir=folder)),
                              ("pdf", "Literature_Review.pdf", lambda: pdf(parts, zh, base_dir=folder, pagination=pagination))):
        if fmt in formats:
            try:
                save(write_bytes(folder / name, render()))
            except ImportError as exc:
                errors.append({"format": fmt, "missing": exc.name})

    if "latex" in formats:
        written.update(export_latex_package(review, parts, folder, zh))
        if compile_latex:
            try:
                written["latex/main.pdf"] = compile_package(folder, bool(ref_numbers))
            except (OSError, ValueError, TimeoutExpired) as exc:
                errors.append({"format": "latex/main.pdf", "reason": str(exc)})

    return written, errors
