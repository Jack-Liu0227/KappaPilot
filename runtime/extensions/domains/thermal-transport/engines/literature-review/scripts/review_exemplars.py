"""Mine local or open-access published review papers to derive a publication style blueprint."""
from collections import Counter
from pathlib import Path
import re
import sys

CORE = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(CORE / skill / "scripts") for skill in (
    "thermal-evaluation/modules/thermal-screening",
    "literature-review/modules/paper-analysis",
    "literature-review/modules/literature-search",
)]

from common import emit_substep, execute, file_identity, output_parser, workspace_path, write_json, write_text
from document_text import extract
from literature import providers
from review_retrieval import open_copy

_HEADING_RE = re.compile(
    r"(?m)^\s*(?:(?:\d+(?:\.\d+){0,2}|[IVX]+)\.?\s+)?("
    r"Abstract|Introduction|Background|Theory|Fundamentals|Strategies|Mechanisms?|Materials?|"
    r"Synthesis|Fabrication|Characterization|Metrology|Applications?|Benchmarks?|Comparison|"
    r"Discussion|Controversies|Challenges|Limitations?|Open (?:Problems|Challenges|Questions)|"
    r"Outlook|Future (?:Directions|Perspectives|Work)|Perspectives?|Conclusions?|Summary"
    r"|[A-Z][A-Za-z0-9 ,:/&()-]{4,72}"
    r")\s*$"
)
_NUMBERED_HEADING_RE = re.compile(r"(?m)^[ \t]*(\d{1,2}(?:\.\d{1,2}){0,2})\.?[ \t]+([A-Z][A-Za-z0-9 ,:/&()-]{3,80}?)(?:\.[ \t]+[A-Z][^\n]*)?[ \t]*$")
_STOP_HEADINGS = {"references", "bibliography", "acknowledgments", "acknowledgements", "appendix", "supplementary", "conflicts of interest"}

_VENUE_PRESETS = {
    "rsc-review": {
        "name": "RSC / J. Mater. Chem. C Review style",
        "citation_style": "numbered",
        "layout": "twocolumn",
        "target_sections": [
            "1. Introduction",
            "1.1 Theoretical Foundations and Governing Equations",
            "2. Mechanistic Design Strategies",
            "3. Comparative Property Landscape and Trade-Offs",
            "4. Challenges, Limitations, and Future Perspectives",
            "5. Conclusions",
        ],
        "recommended_figures": [
            "Conceptual taxonomy / strategy wheel summarizing structural and property axes",
            "Quantitative property landscape plot (e.g., kappa_L or ZT vs. temperature across materials)",
            "Mechanism-by-material strategy matrix comparing scattering channels",
        ],
        "prose_principles": [
            "Open Section 1 with broad scientific motivation, then include Subsection 1.1 presenting governing equations with immediate 'where ...' symbol definitions.",
            "Organize Section 2 hierarchically by physical/chemical mechanisms (2.1, 2.1.1, ...) rather than author-by-author summaries or database search logs.",
            "Anchor every subsection to concrete quantitative comparisons (material, composition, temperature, numerical values with units, and physical trade-offs).",
            "Never include internal pipeline/audit prose ('deduplicated records', 'PRISMA funnel', 'full-text vs abstract', 'screened corpus') inside the manuscript.",
            "Format references cleanly in compact journal style (authors, abbreviated italic journal, year, bold volume, pages) without raw URL clutter.",
        ],
    },
    "nature-reviews": {
        "name": "Nature Reviews style",
        "citation_style": "numbered",
        "layout": "twocolumn",
        "target_sections": [
            "1. Introduction",
            "1.1 Governing Physics and Key Metrics",
            "2. Fundamental Principles and Taxonomy",
            "3. Core Mechanisms and Thematic Advances",
            "4. Quantitative Benchmarks and Structure-Property Trade-Offs",
            "5. Challenges, Controversies, and Outlook",
            "6. Conclusions",
        ],
        "recommended_figures": [
            "Conceptual taxonomy / mechanism classification schematic",
            "Quantitative benchmark landscape comparison (property vs. condition)",
            "Research coverage & mechanism comparison matrix",
        ],
        "prose_principles": [
            "Organize every section by research questions, physical mechanisms, or design axes rather than author-by-author summaries.",
            "Include governing mathematical equations with explicit symbol definitions in Section 1 or 2.",
            "Synthesize quantitative ranges with explicit conditions (temperature, phase, sample form, method) in comparative tables.",
            "Keep the abstract self-contained (180-250 words) covering scientific context, organizing lens, key mechanisms, and outlook—never mention database screening counts.",
            "Exclude search-pipeline audit prose and retrieval funnels from the manuscript (keep those strictly in Evidence_Audit.md).",
        ],
    },
    "chemical-reviews": {
        "name": "Chemical Reviews / ACS style",
        "citation_style": "numbered",
        "layout": "twocolumn",
        "target_sections": [
            "1. Introduction and Scope",
            "2. Fundamental Theory and Classification",
            "3. Synthesis, Structure, and Property Mechanisms",
            "4. Quantitative Performance Benchmarks",
            "5. Characterization, Metrology, and Reproducibility",
            "6. Critical Challenges and Future Outlook",
        ],
        "recommended_figures": [
            "Structure-property-mechanism taxonomy diagram",
            "Quantitative performance landscape plot",
            "Synthesis-to-mechanism comparison matrix",
        ],
        "prose_principles": [
            "Provide deep, balanced coverage of theoretical foundations, synthesis chemistry, and mechanistic breakthroughs.",
            "Compare experimental and computational methods side-by-side with explicit error/uncertainty caveats.",
            "Group citations analytically around shared mechanisms or conflicting observations rather than chronological lists.",
            "Maintain consistent chemical/physical notation with subscripts, superscripts, and symbol definitions on first appearance.",
        ],
    },
    "ieee-survey": {
        "name": "IEEE Communications / TPAMI Survey style",
        "citation_style": "numbered",
        "layout": "twocolumn",
        "target_sections": [
            "1. Introduction and Comparison with Prior Surveys",
            "2. Background and Problem Formulation",
            "3. Taxonomy of Methods",
            "4. Comparative Evaluation and Benchmarks",
            "5. Open Challenges and Research Directions",
            "6. Conclusion",
        ],
        "recommended_figures": [
            "Hierarchical taxonomy diagram",
            "Method-by-capability comparison matrix",
            "Quantitative benchmark comparison plot",
        ],
        "prose_principles": [
            "Explicitly contrast scope against prior surveys in Section 1 and a comparative table.",
            "Anchor the entire body to a single unifying taxonomy introduced early and referenced throughout.",
            "Evaluate every branch along premise, canonical works, refinements, and concrete limitations.",
            "Conclude with named, citation-backed open challenges rather than generic future-work remarks.",
        ],
    },
}


def extract_structure_profile(text, title=""):
    """Analyze a review paper's text to extract hierarchical headings, equations, figure/table density, and reference scale."""
    if not text or not text.strip():
        return {
            "headings": [], "word_count": 0, "abstract_words": 0,
            "figure_count_est": 0, "table_count_est": 0, "equation_count_est": 0,
            "reference_count_est": 0, "citation_style": "unknown",
        }
    split_parts = re.split(r"(?im)^\s*(?:\d+\.?\s*)?(?:references|bibliography)\s*$", text, maxsplit=1)
    body = split_parts[0]
    ref_tail = split_parts[1] if len(split_parts) > 1 else ""
    words = len(re.findall(r"\b\w+\b", body))

    headings = []
    seen = set()
    for m in _NUMBERED_HEADING_RE.finditer(body):
        label = f"{m.group(1)} {m.group(2).strip()}"
        low = m.group(2).strip().lower()
        if low not in _STOP_HEADINGS and len(label) <= 95 and label.lower() not in seen:
            headings.append(label)
            seen.add(label.lower())
    if len(headings) < 4:
        for m in _HEADING_RE.finditer(body):
            cand = m.group(1).strip()
            low = cand.lower()
            if low in _STOP_HEADINGS or low in seen or len(cand.split()) > 10 or cand == title.strip():
                continue
            if re.search(r"\b(introduction|background|theory|strateg|method|scope|taxonomy|mechanism|synthesis|benchmark|comparison|discussion|challenge|limitation|outlook|conclusion|perspective|application|metrology|characterization|fundamental)\b", low):
                headings.append(cand)
                seen.add(low)
    headings = headings[:24]

    fig_nums = set(re.findall(r"\b(?:Fig(?:ure)?\.?)\s*(\d+)\b", body, re.I))
    tab_nums = set(re.findall(r"\bTable\s*(\d+)\b", body, re.I))
    eq_nums = set(re.findall(r"(?:\b(?:eqn?|equation)\s*\((\d+)\)|\n[^\n]*\((\d{1,2})\)\s*$)", body, re.I | re.M))
    eq_count = len({a or b for a, b in eq_nums if (a or b)})
    ref_nums = re.findall(r"(?m)^[ \t]*(?:\[(\d+)\]|(\d{1,4})\.?)\s+[A-Z]", ref_tail)
    ref_count = max([int(a or b) for a, b in ref_nums if (a or b).isdigit()] or [0])

    bracket_cites = len(re.findall(r"\[\d+(?:\s*[-–,]\s*\d+)*\]", body))
    author_year_cites = len(re.findall(r"\([A-Z][A-Za-z-]+(?:\s+et\s+al\.?)?,\s*(?:19|20)\d{2}\)", body))
    if ref_count or (bracket_cites and bracket_cites >= author_year_cites):
        cite_style = "numbered"
    elif author_year_cites:
        cite_style = "author-year"
    else:
        cite_style = "unknown"

    abstract_m = re.search(r"(?is)\babstract\b[:.\s]*(.{120,2500}?)(?:\n\s*\n|\bkeywords?\b|\b1\.?\s+introduction\b)", body)
    abstract_words = len(re.findall(r"\b\w+\b", abstract_m.group(1))) if abstract_m else 0

    return {
        "headings": headings,
        "word_count": words,
        "abstract_words": abstract_words,
        "figure_count_est": len(fig_nums),
        "table_count_est": len(tab_nums),
        "equation_count_est": eq_count,
        "reference_count_est": ref_count,
        "citation_style": cite_style,
    }


def detect_venue_preset(target_venue="", topic=""):
    probe = (target_venue or topic).lower()
    if any(k in probe for k in ("rsc", "j. mater. chem", "journal of materials chemistry", "chem. soc. rev", "chemical society reviews")):
        return "rsc-review"
    if any(k in probe for k in ("ieee", "acm", "neurips", "icml", "survey", "computer", "machine learning", "llm", "transformer")):
        return "ieee-survey"
    if any(k in probe for k in ("chem", "acs", "catalyst", "synthesis", "electrochem", "polymer", "battery")):
        return "chemical-reviews"
    return "nature-reviews"


def _read_local_pdf_exemplar(path_obj):
    from pypdf import PdfReader
    path_obj = workspace_path(path_obj)
    reader = PdfReader(path_obj)
    text = "\f".join((p.extract_text() or "") for p in reader.pages)
    if not text.strip():
        raise ValueError("The PDF has no extractable text")
    title = (reader.metadata.title if reader.metadata else None) or path_obj.stem
    first_page = text.partition("\f")[0]
    doi = re.search(r"\b10\.\d{4,9}/[-._;()/:A-Z0-9]+", first_page, re.I)
    identity = file_identity(path_obj)
    return {
        "paper_id": "local:" + identity["sha256"][:16],
        "title": title,
        "venue": "RSC" if doi and doi[0].startswith("10.1039/") else "",
        "year": "",
        "doi": doi[0].rstrip(".,;") if doi else "",
        "cited_by_count": 0,
        "fulltext": identity,
        "structure": extract_structure_profile(text, title),
    }


def search_review_exemplars(topic, target_venue="", limit=8):
    """Discover high-impact open-access review/survey papers for a topic."""
    candidates, failures = {}, []
    clean_topic = re.sub(r"\([^)]*\)|（[^）]*）", " ", topic).strip()
    queries = [f"{clean_topic} review", f"{clean_topic} survey"]
    if target_venue:
        queries.insert(0, f"{clean_topic} {target_venue} review")

    for q in queries[:3]:
        try:
            for row in providers.openalex(q, limit=min(limit, 25), work_type="review", sort="cited_by_count:desc", open_access_only=True):
                key = str(row.get("doi") or row["paper_id"]).casefold()
                if key not in candidates or int(row.get("cited_by_count") or 0) > int(candidates[key].get("cited_by_count") or 0):
                    candidates[key] = row
        except Exception as exc:
            failures.append({"source": "openalex", "query": q, "message": str(exc)[:200]})
    pmc_query = f'({clean_topic}) AND (PUB_TYPE:"Review" OR TITLE:"review")'
    try:
        for row in providers.europe_pmc(pmc_query, limit=min(limit, 15)):
            key = str(row.get("doi") or row["paper_id"]).casefold()
            if key not in candidates:
                candidates[key] = row
            elif row.get("open_xml") and not candidates[key].get("open_xml"):
                candidates[key]["open_xml"] = row["open_xml"]
    except Exception as exc:
        failures.append({"source": "europe_pmc", "query": pmc_query, "message": str(exc)[:200]})

    ranked = sorted(
        candidates.values(),
        key=lambda r: (
            not r.get("open_xml"),
            not r.get("pdf_url"),
            -int(r.get("cited_by_count") or 0),
            -(int(r.get("year") or 0) if str(r.get("year") or "").isdigit() else 0),
        ),
    )
    return ranked, failures


def build_blueprint(topic, exemplars, target_venue="", language="en"):
    exemplar_venue = next((e["venue"] for e in exemplars if e.get("venue")), "")
    preset_id = detect_venue_preset(target_venue or exemplar_venue, topic)
    preset = _VENUE_PRESETS[preset_id]
    analyzed = [e for e in exemplars if e.get("fulltext") and e.get("structure", {}).get("word_count", 0) > 400]
    cite_styles = Counter(e["structure"]["citation_style"] for e in analyzed if e["structure"].get("citation_style") not in (None, "unknown"))
    fig_counts = [e["structure"].get("figure_count_est", 0) for e in analyzed]
    tab_counts = [e["structure"].get("table_count_est", 0) for e in analyzed]
    eq_counts = [e["structure"].get("equation_count_est", 0) for e in analyzed]
    ref_counts = [e["structure"]["reference_count_est"] for e in analyzed if e["structure"].get("reference_count_est", 0) > 0]
    word_counts = [e["structure"]["word_count"] for e in analyzed if e["structure"].get("word_count", 0) > 0]

    common_headings = []
    for e in analyzed:
        for h in e["structure"].get("headings", []):
            if h not in common_headings:
                common_headings.append(h)

    return {
        "schema_version": 2,
        "topic": topic,
        "target_venue": target_venue or preset["name"],
        "venue_preset": preset_id,
        "layout": preset.get("layout", "twocolumn"),
        "language": language,
        "exemplars_analyzed": len(analyzed),
        "exemplar_papers": [
            {
                "paper_id": e.get("paper_id"),
                "title": e.get("title"),
                "venue": e.get("venue"),
                "year": e.get("year"),
                "doi": e.get("doi"),
                "cited_by_count": int(e.get("cited_by_count") or 0),
                "has_fulltext": "fulltext" in e,
                "fulltext": e.get("fulltext"),
                "structure": e.get("structure", {}),
            }
            for e in exemplars
        ],
        "derived_conventions": {
            "citation_style": cite_styles.most_common(1)[0][0] if cite_styles else preset["citation_style"],
            "typical_word_count": int(sum(word_counts) / len(word_counts)) if word_counts else 7500,
            "recommended_figure_count": round(sum(fig_counts) / len(fig_counts)) if fig_counts else 4,
            "recommended_table_count": round(sum(tab_counts) / len(tab_counts)) if tab_counts else 3,
            "recommended_equation_count": round(sum(eq_counts) / len(eq_counts)) if eq_counts else 3,
            "target_reference_count": round(sum(ref_counts) / len(ref_counts)) if ref_counts else 60,
            "observed_section_patterns": common_headings[:28],
            "target_sections": preset["target_sections"],
            "recommended_figures": preset["recommended_figures"],
            "prose_principles": preset["prose_principles"],
            "anti_patterns": [
                "Author-by-author mechanical listing ('Smith et al. did X. Jones et al. did Y.')",
                "Leaking internal workflow/pipeline diagnostics ('PRISMA funnel', 'deduplicated records', 'screened corpus', 'Evidence Audit', '[Full text]') into manuscript prose or references",
                "Stub 2-sentence sections lacking quantitative values, temperatures, units, and physical equations",
                "Repeating the Abstract verbatim in the Conclusion",
                "Dumping raw ungrouped citation strings ('Many studies [1-15] explored...') without analytical synthesis",
            ],
        },
    }


def render_blueprint_markdown(blueprint):
    conv = blueprint["derived_conventions"]
    lines = [
        f"# Review Style Blueprint: {blueprint['topic']}",
        "",
        f"- **Target Style / Venue:** {blueprint['target_venue']} (`{blueprint['venue_preset']}`, layout=`{blueprint.get('layout', 'twocolumn')}`)",
        f"- **Exemplar Reviews Analyzed (full text):** {blueprint['exemplars_analyzed']} / {len(blueprint['exemplar_papers'])}",
        f"- **Citation style:** `{conv['citation_style']}`",
        f"- **Scale ({'full-text estimates' if blueprint['exemplars_analyzed'] else 'venue preset'}):** ~{conv['typical_word_count']} words, {conv['recommended_figure_count']} figures, {conv['recommended_table_count']} tables, {conv.get('recommended_equation_count', 3)} equations",
        "",
        "## Recommended Manuscript Architecture",
        "",
    ]
    for sec in conv["target_sections"]:
        lines.append(f"- {sec}")
    lines.extend(["", "## Writing & Synthesis Principles", ""])
    for rule in conv["prose_principles"]:
        lines.append(f"- {rule}")
    lines.extend(["", "## Anti-Patterns to Avoid", ""])
    for anti in conv["anti_patterns"]:
        lines.append(f"- {anti}")
    if blueprint["exemplar_papers"]:
        lines.extend(["", "## Mined Published Review Exemplars", "", "| Year | Venue | Title | Full text | Words | Figs / Tabs / Eqns | Reference labels |", "| --- | --- | --- | --- | --- | --- | --- |"])
        for ex in blueprint["exemplar_papers"]:
            st = ex.get("structure") or {}
            ft = "Yes" if ex.get("has_fulltext") else "Abstract only"
            lines.append(
                f"| {ex.get('year') or '-'} | {ex.get('venue') or '-'} "
                f"| {str(ex.get('title') or '')[:72]} | {ft} | {st.get('word_count', 0)} | "
                f"{st.get('figure_count_est', 0)} / {st.get('table_count_est', 0)} / {st.get('equation_count_est', 0)} | {st.get('reference_count_est') or '-'} |"
            )
    if conv["observed_section_patterns"]:
        lines.extend(["", "## Observed Section Headings from Mined Exemplars", ""])
        for h in conv["observed_section_patterns"][:20]:
            lines.append(f"- {h}")
    return "\n".join(lines) + "\n"


def mine(topic, out_dir, *, target_venue="", max_exemplars=4, language="en", offline=False, exemplar_pdfs=()):
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    exemplars, failures = [], []

    for raw_pdf in (exemplar_pdfs or ())[:max_exemplars]:
        try:
            exemplars.append(_read_local_pdf_exemplar(raw_pdf))
        except Exception as exc:
            failures.append({"source": str(raw_pdf), "message": f"Local exemplar parse failed: {str(exc)[:160]}"})

    if not offline and len(exemplars) < max_exemplars:
        emit_substep("mine_exemplars", f"Searching published open-access reviews on '{topic}'")
        ranked, online_failures = search_review_exemplars(topic, target_venue=target_venue, limit=max(8, max_exemplars * 3))
        failures.extend(online_failures)
        seen_dois = {e["doi"].casefold() for e in exemplars if e.get("doi")}
        for row in ranked:
            if len(exemplars) >= max_exemplars:
                break
            if str(row.get("doi") or "").casefold() in seen_dois:
                continue
            entry = dict(row)
            res = open_copy(row, out_dir / "exemplar_papers")
            if "fulltext" in res:
                entry.update(res)
                raw_path = workspace_path(res["fulltext"]["path"])
                try:
                    suffix = raw_path.suffix.lower()
                    if suffix == ".pdf":
                        from pypdf import PdfReader
                        text = "\f".join((p.extract_text() or "") for p in PdfReader(raw_path).pages)
                    else:
                        text = extract(raw_path.read_bytes(), suffix)
                    entry["structure"] = extract_structure_profile(text, entry.get("title", ""))
                except Exception as exc:
                    entry.pop("fulltext", None)
                    entry["structure"] = extract_structure_profile(entry.get("abstract", ""), entry.get("title", ""))
                    failures.append({"source": entry.get("title", ""), "message": f"Exemplar parse failed: {str(exc)[:160]}"})
            else:
                entry["retrieval_gap"] = res.get("reason", "No open copy")
                entry["structure"] = extract_structure_profile(entry.get("abstract", ""), entry.get("title", ""))
            exemplars.append(entry)

    blueprint = build_blueprint(topic, exemplars, target_venue=target_venue, language=language)
    bp_ref = file_identity(write_json(out_dir / "style_blueprint.json", blueprint))
    md_ref = file_identity(write_text(out_dir / "Style_Blueprint.md", render_blueprint_markdown(blueprint)))
    ex_ref = file_identity(write_json(out_dir / "exemplars.json", {"exemplars": exemplars, "failures": failures}))
    return {
        "status": "partial" if failures and not any("fulltext" in e for e in exemplars) else "completed",
        "exemplars_found": len(exemplars),
        "exemplars_fulltext": sum("fulltext" in e for e in exemplars),
        "venue_preset": blueprint["venue_preset"],
        "outputs": {
            "style_blueprint.json": bp_ref,
            "Style_Blueprint.md": md_ref,
            "exemplars.json": ex_ref,
        },
        "failures": failures,
    }


def run():
    parser = output_parser(__doc__)
    parser.add_argument("--topic", required=True)
    parser.add_argument("--target-venue", default="")
    parser.add_argument("--exemplar-pdf", nargs="*", default=[], help="Optional local gold-standard review PDF paths")
    parser.add_argument("--max-exemplars", type=int, default=4)
    parser.add_argument("--language", choices=("zh", "en"), default="en")
    parser.add_argument("--offline", action="store_true", help="Emit preset blueprint without network calls")
    args = parser.parse_args()
    return mine(
        args.topic,
        args.out_dir,
        target_venue=args.target_venue,
        max_exemplars=max(1, min(6, args.max_exemplars)),
        language=args.language,
        offline=args.offline,
        exemplar_pdfs=args.exemplar_pdf,
    )


if __name__ == "__main__":
    raise SystemExit(execute(run))
