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


def narrative(review, zh):
    def tr(en, cn):
        return cn if zh else en

    papers = review["papers"]
    ids = {p["paper_id"]: f"[{i}]" for i, p in enumerate(papers, 1)}

    def refs(rows):
        return " ".join(dict.fromkeys(ids[row["paper_id"]] for row in rows))

    n, full = len(papers), sum("fulltext" in p for p in papers)
    count = len(review["thermal_benchmarks"])
    parts = [("title", review["topic"]), ("heading", tr("Scope and coverage", "研究范围与证据覆盖")),
             ("body", tr(f"{n} unique records, {full} full texts, {len(review['duplicates'])} duplicates and "
                         f"{len(review['failures'])} reading or retrieval gaps. {count} lattice conductivity values "
                         "had an explicit formula, temperature, unit and evidence type in one passage.",
                         f"纳入 {n} 条去重记录，其中有全文 {full} 篇，合并重复记录 {len(review['duplicates'])} 条，"
                         f"检索或解析缺口 {len(review['failures'])} 项。在同一段原文中明确记录化学式、温度、单位与证据类型的晶格热导率数值共 {count} 条。")),
             ("body", tr("This review covers the supplied sources. Page numbers refer to PDF pages. "
                         "Text offsets in Evidence.json locate statements in other formats. "
                         "Abstracts and estimated ranges are excluded from quantitative comparisons.",
                         "本综述覆盖本次提供或检索到的资料。PDF 按文档页定位，其他格式按 Evidence.json 中的文本位置追溯。"
                         "摘要和范围估计不参与定量对比。")),
             ("heading", tr("Conductivity by material and temperature", "分材料与温度的热导率对比"))]
    if review.get("queries"):
        parts.insert(-1, ("body", tr("Search queries: ", "检索式：") + "; ".join(review["queries"])))
        by_source = defaultdict(list)
        for entry in review.get("search_coverage", []):
            by_source[entry["source"]].append(entry)
        for source, entries in by_source.items():
            hits = sum(entry["records"] for entry in entries)
            retained = sum(entry["retained"] for entry in entries)
            failed = sum(entry["status"] == "failed" for entry in entries)
            capped = sum(entry["status"] == "truncated" for entry in entries)
            parts.insert(-1, ("body", f"{source} · " + tr(
                f"{hits} hits; {retained} retained before deduplication. {failed} queries failed; {capped} reached the limit.",
                f"命中 {hits} 条，去重前保留 {retained} 条。失败 {failed} 个检索式，{capped} 个达到结果上限。")))
    if not review["notes"]:
        parts.insert(-1, ("body", tr("Extraction only. This version has no passage-checked interpretation.",
                                     "本版仅含自动提取和分组统计，尚未加入逐条核对引文的综合分析。")))
    groups = defaultdict(list)
    for row in review["thermal_benchmarks"]:
        groups[(row["formula"], row["temperature_K"], row["evidence_type"])].append(row)
    if not groups:
        parts.append(("body", tr("No unambiguous lattice benchmark was found. Check full texts and tables.",
                                 "没有找到可直接比较的晶格热导率基准，请复核全文与表格。")))
    for (formula, temp, kind), rows in sorted(groups.items()):
        values = sorted(r["conductivity_W_mK"] for r in rows)
        span = f"{values[0]:g}" if values[0] == values[-1] else f"{values[0]:g}–{values[-1]:g}"
        method = tr(kind, "实测" if kind == "measured" else "计算")
        parts.append(("body", f"{formula}  ·  {temp:g} K  ·  {method}  ·  {span} W/(m K)  {refs(rows)}"))
        if values[0] != values[-1]:
            parts.append(("body", tr("Values differ. Check sample phase, direction, density and method before pooling.",
                                     "报告值存在差异，合并前需核对物相、方向、密度与方法。")))
    parts.append(("heading", tr("Mechanisms and methods reported in the literature", "文献报道的机理与方法")))
    parts.append(("body", tr("These are mentions, including possible counterexamples. Read the cited passages "
                             "before inferring the direction of a mechanism or transferring a process.",
                             "以下为文中提及的机制与工艺，可能包含反例。判断作用方向或迁移工艺前需复核引文。")))
    for field, name in (("mechanisms", "mechanism"), ("synthesis", "process")):
        topics = defaultdict(list)
        for row in review[field]:
            topics[row[name]].append(row)
        for topic, rows in sorted(topics.items()):
            amount = len({r["paper_id"] for r in rows})
            parts.append(("body", tr(f"{topic} appears in {amount} sources. ", f"{topic} 涉及 {amount} 篇文献。") + refs(rows)))
    if review["notes"]:
        parts.append(("heading", tr("Interpretation of the cited evidence", "基于引文的综合分析")))
        for note in review["notes"]:
            parts.append(("body", plain(note["claim"]) + " " + refs(note["citations"])))
    parts.append(("heading", tr("Evidence gaps and next checks", "证据缺口与后续核查")))
    missing = n - len({r["paper_id"] for r in review["thermal_benchmarks"]})
    todo = len(review["review_queue"])
    parts.append(("body", tr(f"{missing} records lack a directly usable lattice value. {todo} passages need "
                             "manual disambiguation. Compare like phases and directions at the target temperature. "
                             "Keep lattice, total and electronic conductivity separate.",
                             f"{missing} 篇文献尚无可直接采用的晶格热导率数据，{todo} 处原文需要人工消歧。"
                             "应在目标温度下比较相同物相和方向，分别报告晶格、总热导率和电子贡献。")))
    for failure in review["failures"]:
        parts.append(("body", plain(failure)))
    parts.append(("heading", tr("References and findings", "参考文献与逐篇发现")))
    for paper in papers:
        authors = paper.get("authors") or []
        authors = ", ".join(map(str, authors)) if isinstance(authors, list) else str(authors)
        label = " · ".join(plain(item) for item in (paper["title"], authors, paper["year"], paper["venue"],
                                                paper.get("doi_url") or paper["url"], paper["evidence"]) if item)
        parts.append(("reference", f"{ids[paper['paper_id']]} {label}"))
        if paper.get("retrieved_from"):
            parts.append(("body", tr("Verified full text: ", "已核验全文：") + paper["retrieved_from"]))
        elif paper.get("retrieval_gap"):
            parts.append(("body", tr("Full text unavailable: ", "未获得已核验全文：") + paper["retrieval_gap"]))
        if paper["finding_excerpt"]:
            parts.append(("body", tr("Source excerpt — ", "原文摘录　") + paper["finding_excerpt"]))
    return parts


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
    doc.styles["Normal"].font.size = Pt(11)
    doc.sections[0].header.paragraphs[0].text = "KappaPilot     /     " + ("文献综述" if zh else "Literature review")
    for kind, line in parts:
        row = doc.add_paragraph(plain(line), style={"heading": "Heading 1", "title": "Title"}.get(kind, "Normal"))
        if kind == "reference":
            row.runs[0].bold = True
    data = BytesIO()
    doc.save(data)
    return data.getvalue()


def pdf(parts, zh):
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph

    data = BytesIO()
    use_cjk = zh or any(re.search(r"[^\x00-\xff]", line) for _, line in parts)
    if use_cjk:
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    doc = SimpleDocTemplate(data, pagesize=A4, leftMargin=48, rightMargin=48, topMargin=64,
                            bottomMargin=54, title=parts[0][1], author="KappaPilot")

    def decorate(canvas, document):
        canvas.setFillColorRGB(0.03, 0.40, 0.37)
        canvas.setFont("Helvetica-Bold", 10)
        canvas.drawString(48, A4[1] - 40, "KappaPilot     /     Literature review")
        canvas.drawRightString(A4[0] - 48, 28, str(document.page))

    rows = []
    for kind, line in parts:
        size = {"title": 21, "heading": 14, "reference": 10}.get(kind, 11)
        heading = kind in ("heading", "title")
        style = ParagraphStyle(kind, fontName="STSong-Light" if use_cjk else "Helvetica",
                               fontSize=size, leading=size * 1.5, keepWithNext=heading,
                               textColor="#08685f" if heading else "#193349",
                               spaceBefore=8 if heading else 0, spaceAfter=7, wordWrap="CJK" if zh else None)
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


def export(review, folder, zh, formats):
    parts = narrative(review, zh)
    written, errors = {}, []

    def save(path):
        written[path.name] = file_identity(path)

    lines = [{"title": "# ", "heading": "## "}.get(k, "") + plain(v) for k, v in parts]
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
    headings = [i for i, (kind, _) in enumerate(parts) if kind == "heading"]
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
