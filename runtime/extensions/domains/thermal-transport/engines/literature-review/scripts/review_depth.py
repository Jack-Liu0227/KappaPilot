"""Measure unique, source-supported body prose in the journal's two-column geometry."""
from pathlib import Path
import re
import unicodedata
from xml.sax.saxutils import escape

from verify_notes import reviewed_manuscript  # Also loads the engine's workspace helpers.
from common import execute, output_parser, read_json, write_json
from review_exports import journal_body_style, journal_column_geometry, plain
from review_math import MATH_SPAN

MIN_BODY_PAGES = 8
_CJK = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
_CITATION = re.compile(r"\[(?:[Pp][\w-]+|\d+)(?:\s*[-–,;]\s*(?:[Pp][\w-]+|\d+))*\]")
_BACK_MATTER = re.compile(r"^(?:references|bibliography|acknowledg[e]?ments?|appendix|appendices|"
                          r"supplementary (?:material|information)|evidence audit|参考文献|致谢|附录|证据审计)\b", re.I)


def _sections(items):
    for section in items:
        heading = re.sub(r"^[\d.\s]+", "", section["heading"])
        if not _BACK_MATTER.match(heading):
            yield section
            yield from _sections(section.get("subsections", []))


def measure_depth(manuscript, zh):
    from reportlab.platypus import Paragraph

    sections = list(_sections(manuscript.get("sections", [])))
    body_text = " ".join(p.get("text", "") for sec in sections for p in sec["paragraphs"])
    style, _ = journal_body_style(zh or bool(_CJK.search(body_text)))
    width, height = journal_column_geometry()
    seen, sources = set(), set()
    rows, feedback, section_prose = [], [], []
    words = characters = duplicates = 0

    def prose_pages(text):
        return Paragraph(escape(text), style).wrap(width, height)[1] / (2 * height) if text else 0

    for sec in sections:
        new_text, cited = [], set()
        unlocated = cross_study = 0
        for para in sec["paragraphs"]:
            prose = plain(para.get("text", ""))
            if not prose:
                continue
            passages = [c for c in para.get("citations", []) if c.get("quote") and c.get("end") is not None
                        and c.get("evidence_tier") in ("fulltext", "abstract")]
            if not passages:
                unlocated += 1
                continue
            prose = _CITATION.sub("", MATH_SPAN.sub(" ", prose))
            prose = " ".join(prose.split())
            quoted = [" ".join(c["quote"].split()).casefold() for c in passages]
            previous_count = len(new_text)
            # Merge for measurement so manual line breaks and short paragraphs cannot create pages.
            for sentence in re.split(r"(?<=[.!?])\s+|(?<=[。！？])", prose):
                if any(sentence.strip().casefold().rstrip(".!?。！？") in passage for passage in quoted):
                    continue
                normalized = re.sub(r"\d+(?:\.\d+)?", "0", unicodedata.normalize("NFKC", sentence).casefold())
                key = re.sub(r"[\W_]+", "", normalized)
                if not key:
                    continue
                if key in seen:
                    duplicates += 1
                    continue
                seen.add(key)
                new_text.append(sentence)
            if len(new_text) > previous_count:
                paragraph_sources = {c["paper_id"] for c in passages}
                cited.update(paragraph_sources)
                cross_study += len(paragraph_sources) > 1
        text = " ".join(new_text)
        if text:
            section_prose.append(text)
        latin_words = len(re.findall(r"[^\W\d_]+(?:[-’'][^\W\d_]+)*", _CJK.sub(" ", text)))
        cjk_chars = len(_CJK.findall(text))
        words += latin_words
        characters += cjk_chars
        sources.update(cited)
        rows.append({"heading": sec["heading"], "prose_page_equivalents": round(prose_pages(text), 3),
                     "words": latin_words, "cjk_characters": cjk_chars, "passage_sources": sorted(cited),
                     "cross_study_paragraphs": cross_study, "paragraphs_without_located_passages": unlocated})
    pages = prose_pages(" ".join(section_prose))
    if pages < MIN_BODY_PAGES:
        feedback.append(f"Develop {MIN_BODY_PAGES - pages:.2f} more page-equivalents of original, passage-supported "
                        "discussion. Use the section breakdown to choose comparisons, method limits or conflicting results.")
    if len(sources) < 2:
        feedback.append("Compare findings across papers using verifiable passages in body paragraphs.")
    elif not any(len(row["passage_sources"]) > 1 for row in rows):
        feedback.append("Bring the individual study summaries together in a thematic discussion of their findings, "
                        "controls or disagreements, with passages from the studies compared.")
    if feedback and any(row["paragraphs_without_located_passages"] for row in rows):
        feedback.append("Attach exact full-text or abstract passages to paragraphs that make source-based claims.")
    return {"ready": not feedback, "minimum_body_pages": MIN_BODY_PAGES,
            "prose_page_equivalents": round(pages, 3), "words": words, "cjk_characters": characters,
            "passage_sources": sorted(sources), "cross_study_paragraphs": sum(row["cross_study_paragraphs"] for row in rows),
            "repeated_sentences_excluded": duplicates,
            "sections": rows, "feedback": feedback}


def run():
    parser = output_parser(__doc__)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--notes", type=Path, required=True)
    args = parser.parse_args()
    intake = read_json(args.evidence)
    errors = []
    try:
        manuscript = reviewed_manuscript(args.notes, intake["papers"], paragraph_errors=errors)
    except (KeyError, ValueError) as exc:
        report = {"ready": False, "minimum_body_pages": MIN_BODY_PAGES,
                  "feedback": [f"Correct the manuscript or cited passage and reassess: {exc}"]}
    else:
        report = measure_depth(manuscript, intake["language"] == "zh")
    if errors:
        report["ready"] = False
        report["feedback"] = errors + report["feedback"]
    write_json(args.out_dir / "depth_report.json", report)
    return report


if __name__ == "__main__":
    raise SystemExit(execute(run))
