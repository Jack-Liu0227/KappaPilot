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


def narrative(review, zh):
    def tr(en, cn):
        return cn if zh else en

    papers = review["papers"]
    ids = {p["paper_id"]: f"[{i}]" for i, p in enumerate(papers, 1)}

    def refs(rows, limit=12):
        cited = list(dict.fromkeys(ids[row["paper_id"]] for row in rows if row.get("paper_id") in ids))
        if len(cited) > limit:
            return " ".join(cited[:limit]) + f" (+{len(cited) - limit})"
        return " ".join(cited)

    n, full = len(papers), sum("fulltext" in p for p in papers)
    abstract_only = n - full
    count = len(review["thermal_benchmarks"])
    parts = [
        ("title", review["topic"]),
        ("heading", tr("1. Scope and evidence coverage", "1. 研究范围与证据覆盖")),
        ("body", tr(
            f"PRISMA-style screening summary: {n} deduplicated records ({full} verified full texts, {abstract_only} abstract/metadata only), "
            f"{len(review['duplicates'])} merged duplicates, and {len(review['failures'])} retrieval or parsing gaps. "
            f"{count} unambiguous single-passage lattice conductivity benchmarks were extracted.",
            f"证据筛选汇总：共纳入 {n} 篇去重文献（已核验全文 {full} 篇，仅摘要/元数据 {abstract_only} 篇），"
            f"合并重复记录 {len(review['duplicates'])} 条，检索或解析缺口 {len(review['failures'])} 项；"
            f"共提取同一段落中同时给出化学式、温度、单位与证据类型的晶格热导率数值 {count} 条。",
        )),
        ("body", tr(
            "Traceability rule: PDF observations map to page numbers; XML/HTML/text records map to exact offsets in Evidence.json. "
            "Abstracts and ambiguous ranges are excluded from quantitative benchmark tables.",
            "溯源规则：PDF 按页码定位，全文文本按 Evidence.json 字符偏移追溯；仅摘要及模糊数值范围不参与定量热导率对比。",
        )),
    ]
    if review.get("queries"):
        parts.append(("body", tr("Search queries: ", "检索式：") + "; ".join(review["queries"])))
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

    parts.append(("heading", tr("2. Conductivity matrix and literature overview", "2. 热导率定量对比与文献矩阵")))
    if not review["notes"]:
        parts.append(("body", tr(
            "Automated structured extraction (no manually verified claim-notes attached in this pass).",
            "本版为自动化结构提取与统计汇总，尚未附加人工逐条核验的观点注释。",
        )))

    groups = defaultdict(list)
    for row in review["thermal_benchmarks"]:
        groups[(row["formula"], row["temperature_K"], row["evidence_type"])].append(row)
    if groups:
        bench_rows = []
        highlights = []
        has_spread = False
        for (formula, temp, kind), rows in sorted(groups.items()):
            values = sorted(r["conductivity_W_mK"] for r in rows)
            span = f"{values[0]:g}" if values[0] == values[-1] else f"{values[0]:g}–{values[-1]:g}"
            if values[0] != values[-1]:
                has_spread = True
            method = tr(kind, "实测" if kind == "measured" else "计算")
            bench_rows.append([formula, f"{temp:g} K", method, f"{span} W/(m K)", refs(rows)])
            if len(highlights) < 6:
                highlights.append(f"{formula} ({temp:g} K, {method}): {span} W/(m K) {refs(rows)}")
        parts.append(("body", tr("Quantitative highlights: ", "定量结果要点：") + "; ".join(highlights) + "."))
        parts.append((
            "table",
            [tr("Formula", "化学式"), tr("Temperature", "温度"), tr("Evidence", "方法"),
             tr("κL [W/(m K)]", "晶格热导率 κL"), tr("Citations", "引文")],
            bench_rows,
        ))
        if has_spread:
            parts.append(("body", tr(
                "Reported values vary across sources; inspect crystal phase, orientation, porosity, and electronic separation before pooling.",
                "部分材料在不同文献中的报告值存在差异，合并比较前须核对物相、取向、致密度及电子贡献分离方式。",
            )))
    else:
        parts.append(("body", tr(
            "No single-passage record met all four strict numeric criteria (formula + temperature + κL + unit); "
            "verify full-text tables directly or inspect the corpus matrix below.",
            "尚无单段原文同时满足“化学式 + 温度 + 晶格热导率数值 + 单位”四要素，暂不生成定量均值；以下给出已检索文献的关键结构化概览矩阵。",
        )))
        corpus_rows = []
        prioritized = [p for p in papers if "fulltext" in p] + [p for p in papers if "fulltext" not in p]
        for p in prioritized[:15]:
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
            parts.append((
                "table",
                [tr("Ref", "编号"), tr("Year", "年份"), tr("Title", "文献标题"),
                 tr("Evidence", "文本深度"), tr("Key Excerpt / Scope", "摘要/全文核心线索")],
                corpus_rows,
            ))

    parts.append(("heading", tr("3. Mechanisms and synthesis taxonomy", "3. 机理与制备工艺分类汇总")))
    parts.append(("body", tr(
        "Normalized occurrence matrix (synonymous stems merged). Read the original passages before transferring a mechanism or synthesis route.",
        "以下对文献中的物理机制与制备工艺词干进行归并统计（含潜在反例），迁移工艺或判断作用方向前须核对原文语境。",
    )))
    grouped_rows = []
    for field, key, cat_label in (
        ("mechanisms", "mechanism", tr("Mechanism", "导热机理")),
        ("synthesis", "process", tr("Processing", "制备工艺")),
    ):
        buckets = defaultdict(list)
        for row in review[field]:
            canon = _canonical_topic(row[key], zh)
            buckets[canon].append(row)
        for topic, rows in sorted(buckets.items(), key=lambda kv: (-len({r["paper_id"] for r in kv[1]}), kv[0])):
            amount = len({r["paper_id"] for r in rows})
            grouped_rows.append([cat_label, topic, amount, refs(rows)])
    if grouped_rows:
        parts.append((
            "table",
            [tr("Category", "类别"), tr("Normalized Concept", "归并概念"),
             tr("Papers", "涉及篇数"), tr("Citations", "引文编号")],
            grouped_rows,
        ))

    if review["notes"]:
        parts.append(("heading", tr("4. Source-linked thematic synthesis", "4. 基于全文引文的综合分析")))
        for note in review["notes"]:
            parts.append(("body", plain(note["claim"]) + " " + refs(note["citations"], limit=30)))

    gap_heading_num = "5" if review["notes"] else "4"
    ref_heading_num = "6" if review["notes"] else "5"
    parts.append(("heading", tr(f"{gap_heading_num}. Evidence gaps and audit trail", f"{gap_heading_num}. 证据缺口与核查建议")))
    missing = n - len({r["paper_id"] for r in review["thermal_benchmarks"]})
    todo = len(review["review_queue"])
    parts.append(("body", tr(
        f"{missing} of {n} records lack an unambiguous quantitative κL benchmark; {todo} passages require manual disambiguation. "
        "Verify phase purity, measurement orientation, porosity, and electronic subtraction (κL = κtotal − LσT).",
        f"当前 {n} 篇文献中尚有 {missing} 篇缺乏可直接引用的晶格热导率基准值，另有 {todo} 处原文存在多材料或多值需人工消歧。"
        "对比实验与计算时须核对同晶相、测试方向、致密度及电子热导分离情况。",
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

    parts.append(("heading", tr(f"{ref_heading_num}. References and verified sources", f"{ref_heading_num}. 参考文献与逐篇核验记录")))
    for paper in papers:
        authors = paper.get("authors") or []
        if isinstance(authors, list):
            authors = ", ".join(map(str, authors[:6])) + (" et al." if len(authors) > 6 else "")
        else:
            authors = str(authors)
        year = paper.get("year") or ""
        venue = paper.get("venue") or ""
        url = paper.get("doi_url") or paper.get("url") or ""
        ev = tr("Full text", "已核验全文") if "fulltext" in paper else tr("Abstract only", "仅摘要")
        meta = " · ".join(plain(x) for x in (authors, year, venue, ev) if x)
        parts.append(("reference", f"{ids[paper['paper_id']]} {plain(paper['title'])}"))
        parts.append(("body", (f"{meta} · {url}" if url else meta)))
        if paper.get("retrieved_from"):
            parts.append(("body", tr("Full-text source: ", "全文获取来源：") + paper["retrieved_from"]))
        elif paper.get("retrieval_gap"):
            parts.append(("body", tr("Retrieval gap: ", "全文未获取原因：") + paper["retrieval_gap"]))
        if paper["finding_excerpt"]:
            parts.append(("body", tr("Key excerpt: ", "原文核心摘录：") + plain(paper["finding_excerpt"])))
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
        _, line = item
        row = doc.add_paragraph(plain(line), style={"heading": "Heading 1", "title": "Title"}.get(kind, "Normal"))
        if kind == "reference" and row.runs:
            row.runs[0].bold = True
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
        _, line = item
        size = {"title": 20, "heading": 13.5, "reference": 9.5}.get(kind, 10.5)
        heading = kind in ("heading", "title")
        style = ParagraphStyle(kind, fontName=font_name,
                               fontSize=size, leading=size * 1.45, keepWithNext=heading,
                               textColor="#08685f" if heading else "#193349",
                               spaceBefore=8 if heading else 0, spaceAfter=6, wordWrap="CJK" if use_cjk else None)
        rows.append(Paragraph(escape(plain(line)), style))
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
    _, val = item
    return {"title": "# ", "heading": "## "}.get(kind, "") + plain(val)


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
    headings = [i for i, item in enumerate(parts) if item[0] == "heading"]
    for name, index in [("Mechanism_Analysis.md", 2), ("Research_Gaps.md", -2)]:
        save(write_text(folder / name, "\n\n".join(lines[headings[index]:headings[index+1]]) + "\n"))
    for fmt, name, render in (("xlsx", "Literature_Summary.xlsx", lambda: workbook(tables)),
                              ("docx", "Literature_Review.docx", lambda: word(parts, zh)),
                              ("pdf", "Literature_Review.pdf", lambda: pdf(parts, zh))):
        if fmt in formats:
            try:
                save(write_bytes(folder / name, render()))
            except ImportError as exc:
                errors.append({"format": fmt, "missing": exc.name})
    return written, errors
