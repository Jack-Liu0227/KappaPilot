"""Extract conservative, source-located observations without assigning missing conditions."""
from hashlib import sha256
import json
import math
import re

from common import file_identity, read_json, workspace_path, write_json
from material_scope import composition

RULES = "observations-v4"
NUMBER = r"(?<![\d.eE+−^–—-])(?:\d+(?:\.\d+)?|\.\d+)"
TEMP = re.compile(rf"({NUMBER})\s*K(?![a-zA-Z])")
KAPPA = re.compile(
    rf"({NUMBER})\s*("
    r"W(?:\s*/\s*\(?m[\s·⋅*]?K\)?|\s*/\s*m[\s/·⋅]?K"
    r"|[\s·⋅]*m[\s^]*[−\-⁻]?1[\s·⋅]*K[\s^]*[−\-⁻]?1"
    r"|[\s·⋅]*m⁻¹[\s·⋅]*K⁻¹)(?![A-Za-z0-9]))"
)
FORMULA = re.compile(r"(?<![a-zA-Z0-9])(?:[A-Z][a-z]?(?:\d+(?:\.\d+)?)?)+(?![a-zA-Z0-9])")
PROPERTIES = {
    "lattice": r"lattice thermal conductivity|(?:^|[^A-Za-z0-9_])(?:κ|k)\s*_?(?:L|l|lat)\b|晶格热导率",
    "electronic": r"electronic thermal conductivity|(?:^|[^A-Za-z0-9_])(?:κ|k)\s*_?(?:e|el)\b|电子热导率",
    "total": r"total thermal conductivity|(?:^|[^A-Za-z0-9_])(?:κ|k)\s*_?(?:tot|total)\b|总热导率",
}
METHODS = {
    "measured": r"measur(?:e|ed|ement)|experiment|laser flash|\b(?:LFA|TDTR|FDTR|PPMS|3ω|3-omega|SPS)\b|hot press|实测|测得|测量|实验",
    "calculated": r"simulat|calculat|predic|first[- ]principles|ab\s+initio|boltzmann|molecular dynamics|\b(?:DFT|BTE|NEMD|EMD|AIMD|MLIP)\b|计算|模拟|预测",
}
MECHANISMS = {"anharmonicity": r"anharmonic|非谐", "phonon scattering": r"phonon scattering|声子散射",
              "group velocity": r"group velocit|群速度", "phonon lifetime": r"phonon lifetim|声子寿命",
              "disorder": r"disorder|无序", "grain boundaries": r"grain boundar|晶界",
              "point defects": r"point defect|点缺陷", "bonding": r"bond strength|stiff bond|键合"}
PROCESS = re.compile(r"\b(?:SPS|sinter\w*|anneal\w*|quench\w*|milling|synthesi\w*|hot press\w*|"
                     r"solid.state reaction|hydrothermal|precursor\w*)\b|烧结|退火|球磨|合成|前驱体|热压|淬火", re.I)
CHARACTERIZATION = re.compile(r"\b(?:XRD|SEM|TEM|LFA|Hall|DSC|TDTR|laser flash|BTE|DFT|MD)\b", re.I)
REFERENCE = re.compile(r"(?im)^\s*(?:\d+\.?\s*)?(?:references|bibliography|参考文献)\s*$")
BOUNDARY = re.compile(r"[。；;]|\n\s*\n|\f|(?<=\.)\s+(?=[A-Z0-9\u4e00-\u9fff])")


def formulas(text):
    result = []
    normalized = text.translate(str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789"))
    for formula in dict.fromkeys(FORMULA.findall(normalized)):
        if formula in {"SPS", "XRD", "SEM", "TEM", "LFA", "DSC", "TDTR", "DFT", "BTE", "MD", "PDF"}:
            continue
        try:
            # Reject isolated unit symbols, acronyms, and incomplete dopant expressions.
            if len(formula) > 1 and (len(composition(formula)) > 1 or formula in ("Si", "Ge", "Cu", "Al", "Ag", "Au")):
                result.append(formula)
        except (ValueError, ZeroDivisionError):
            continue
    return result


def only(mapping, text):
    matches = [name for name, pattern in mapping.items() if re.search(pattern, text, re.I)]
    return matches[0] if len(matches) == 1 else "unresolved"


def split_rows(text, start, end):
    # Preserve wrapped paragraphs, split independently interpretable table rows.
    if "\n" in text[start:end]:
        lines = text[start:end].splitlines(keepends=True)
        if sum(bool(KAPPA.search(line) and TEMP.search(line)) for line in lines) > 1:
            for line in lines:
                yield start, start + len(line)
                start += len(line)
            return
    yield start, end


def pieces(text):
    end = REFERENCE.search(text)
    start = 0
    for boundary in BOUNDARY.finditer(text, 0, end.start() if end else len(text)):
        yield from split_rows(text, start, boundary.start())
        start = boundary.end()
    yield from split_rows(text, start, end.start() if end else len(text))


def analyze(text):
    records, processes, mentions, gaps = [], [], [], []
    summary = ""
    for start, end in pieces(text):
        raw = text[start:end]
        line = raw.strip()
        if not line:
            continue
        start += len(raw) - len(raw.lstrip())
        loc = {"start": start, "end": start + len(line), "page": text.count("\f", 0, start) + 1}
        if not summary and re.search(r"conclu|demonstrat|we (?:show|find|report)|结果表明|研究发现|结论", line, re.I):
            summary = " ".join(line.split())[:350]
        for name, pattern in MECHANISMS.items():
            if re.search(pattern, line, re.I):
                mentions.append({**loc, "mechanism": name})
        process = PROCESS.search(line)
        values, temperatures = KAPPA.findall(line), TEMP.findall(line)
        if not (values or process):
            continue
        names = formulas(line)
        formula = names[0] if len(names) == 1 else ""
        methods = sorted(set(CHARACTERIZATION.findall(line)))
        if process:
            processes.append({**loc, "formula": formula, "process": process.group(),
                              "conditions": re.findall(r"\d+(?:\.\d+)?\s*(?:°C|MPa|GPa|K|hours?|min|h|rpm)\b", line),
                              "characterization": methods, "excerpt": line[:500]})
        if not values:
            continue
        if not formula or len(values) != 1 or len(temperatures) != 1 or len(line) > 1500 or process:
            gaps.append({**loc, "reason": "ambiguous formula, condition or value"})
            continue
        value, unit = values[0]
        temperature, kappa = float(temperatures[0]), float(value)
        if not all(math.isfinite(n) and n > 0 for n in (temperature, kappa)):
            gaps.append({**loc, "reason": "invalid or nonpositive observation"})
            continue
        prop, method = only(PROPERTIES, line), only(METHODS, line)
        qualified = not re.search(r"(?:[<>≥≤±~≈]|at (?:most|least)|below|above|less than|greater than|approximate|around|about |"
                                  r"\bnot\b|未测|低于|高于|约(?:为)?\s*\d|范围|至\s*\d|\d\s*(?:[-–—]|to)\s*\d|\d\s*[×x]\s*10)", line, re.I)
        records.append({**loc, "formula": formula, "temperature_K": temperature, "conductivity_W_mK": kappa,
                        "source_unit": unit, "property": prop, "evidence_type": method,
                        "methods": methods, "point_value": qualified})
    return {"observations": records, "processes": processes, "mechanisms": mentions, "gaps": gaps,
            "finding_excerpt": summary}


def card_for(paper, cache):
    ref = paper.get("text")
    if not ref:
        return analyze(paper["abstract"]), False
    if file_identity(ref["path"]) != ref:
        raise ValueError("Extracted source text changed")
    key = sha256((ref["sha256"] + RULES).encode()).hexdigest()
    path = cache / f"{key}.json"
    try:
        cached = read_json(path)
        card = cached["card"]
        if cached["key"] == key and sha256(json.dumps(card, sort_keys=True).encode()).hexdigest() == cached["digest"]:
            return card, True
    except (OSError, KeyError, ValueError, TypeError):
        pass
    card = analyze(workspace_path(ref["path"]).read_text(encoding="utf-8"))
    write_json(path, {"key": key, "card": card, "digest": sha256(json.dumps(card, sort_keys=True).encode()).hexdigest()})
    return card, False


_INLINE_PID = re.compile(r"\[([Pp][A-Za-z0-9_-]{2,32}(?:\s*,\s*[Pp][A-Za-z0-9_-]{2,32})*)\]")


def _locate_quote_in_text(text, quote):
    """Find exact or whitespace-normalized span of quote inside text."""
    if not text or not quote or not quote.strip():
        return None
    pos = text.find(quote)
    if pos >= 0:
        return pos, pos + len(quote), text[pos:pos + len(quote)]
    stripped = quote.strip()
    pos = text.find(stripped)
    if pos >= 0:
        return pos, pos + len(stripped), text[pos:pos + len(stripped)]
    tokens = re.findall(r"\S+", stripped)
    if not tokens:
        return None
    pattern = r"\s+".join(re.escape(tok) for tok in tokens)
    match = re.search(pattern, text)
    if match:
        return match.start(), match.end(), text[match.start():match.end()]
    match = re.search(pattern, text, re.I)
    if match:
        return match.start(), match.end(), text[match.start():match.end()]
    return None


def _verify_citations(citations, index, *, strict_fulltext=False, _text_cache=None):
    """Verify citations against Evidence.json, auto-resolving drifted offsets and supporting tiered evidence."""
    if not isinstance(citations, list) or not citations:
        raise ValueError("Each interpretation or benchmark row needs supporting citations")
    text_cache = _text_cache if _text_cache is not None else {}
    resolved = []
    for raw_cite in citations:
        if isinstance(raw_cite, str):
            citation = {"paper_id": raw_cite.strip()}
        elif isinstance(raw_cite, dict):
            citation = dict(raw_cite)
        else:
            raise ValueError("Invalid citation entry")
        pid = str(citation.get("paper_id") or "").strip()
        if pid not in index:
            raise KeyError(pid)
        paper = index[pid]
        quote = str(citation.get("quote") or "")
        if "fulltext" in paper:
            ref = paper["fulltext"]
            if pid not in text_cache:
                if file_identity(ref["path"]) != ref:
                    raise ValueError("The cited full text changed")
                text_cache[pid] = workspace_path(ref["path"]).read_text(encoding="utf-8")
            text = text_cache[pid]
            if citation.get("sha256") is not None and ref["sha256"] != citation["sha256"]:
                raise ValueError(f"Citation sha256 mismatch for {pid}")
            has_span = citation.get("start") is not None or citation.get("end") is not None
            if has_span:
                a, b = citation.get("start"), citation.get("end")
                if (type(a) is not int or type(b) is not int
                        or not 0 <= a < b <= len(text) or not quote.strip()
                        or quote != text[a:b]):
                    raise ValueError(f"Citation no longer matches the full text for {pid} at offsets {a}:{b}")
                citation["sha256"] = ref["sha256"]
                citation["evidence_tier"] = "fulltext"
                resolved.append(citation)
                continue
            if quote.strip():
                located = _locate_quote_in_text(text, quote)
                if located is None:
                    raise ValueError(f"Citation quote no longer matches the full text for {pid}: {quote[:120]!r}")
                start, end, exact_quote = located
                citation.update(sha256=ref["sha256"], start=start, end=end, quote=exact_quote, evidence_tier="fulltext")
                resolved.append(citation)
                continue
            if strict_fulltext:
                raise ValueError(f"Full-text citation for {pid} requires a supporting quote")
            citation["sha256"] = ref["sha256"]
            citation["evidence_tier"] = "fulltext_paper"
            resolved.append(citation)
        else:
            if strict_fulltext:
                raise ValueError(f"Citation for {pid} requires verified full text")
            abstract = str(paper.get("abstract") or "")
            if quote.strip():
                located = _locate_quote_in_text(abstract, quote)
                if located is None:
                    raise ValueError(f"Citation quote does not match the abstract for {pid}: {quote[:120]!r}")
                start, end, exact_quote = located
                citation.update(start=start, end=end, quote=exact_quote, evidence_tier="abstract")
                resolved.append(citation)
                continue
            citation["evidence_tier"] = "abstract" if abstract.strip() else "metadata"
            resolved.append(citation)
    return resolved


def _extract_inline_pids(text, index):
    """Validate any inline [P...] paper_id markers present in prose."""
    found = []
    for match in _INLINE_PID.finditer(text or ""):
        for token in match.group(1).split(","):
            pid = token.strip()
            if pid not in index:
                raise ValueError(f"Unknown manuscript citation: {pid}")
            if pid not in found:
                found.append(pid)
    return found


def manuscript_citations(value, index):
    if isinstance(value, dict):
        if "paper_id" in value:
            pid = value["paper_id"]
            if pid not in index:
                raise ValueError(f"Unknown manuscript citation: {pid}")
            yield pid, value.get("evidence_tier") or _paper_tier(index[pid])
        else:
            for child in value.values():
                yield from manuscript_citations(child, index)
    elif isinstance(value, list):
        for child in value:
            yield from manuscript_citations(child, index)
    elif isinstance(value, str):
        for pid in _extract_inline_pids(value, index):
            yield pid, _paper_tier(index[pid])


def _paper_tier(paper):
    if paper.get("fulltext"):
        return "fulltext_paper"
    return "abstract" if paper.get("abstract") else "metadata"


def _normalize_paragraphs(raw_paragraphs, index, text_cache, *, heading="", errors=None):
    cleaned = []
    if isinstance(raw_paragraphs, str) and raw_paragraphs.strip():
        raw_paragraphs = re.split(r"\n\s*\n+", raw_paragraphs.strip())
    if not isinstance(raw_paragraphs, list):
        return cleaned
    for position, item in enumerate(raw_paragraphs, 1):
        if isinstance(item, str):
            item = {"text": item}
        if not isinstance(item, dict):
            continue
        eq = str(item.get("equation") or "").strip()
        if eq:
            from review_math import math_source
            entry = {"equation": math_source(eq)}
            if item.get("number") is not None:
                number = str(item["number"])
                if not re.fullmatch(r"[1-9]\d{0,5}", number):
                    raise ValueError("Equation number must be a positive integer")
                entry["number"] = int(number)
            cleaned.append(entry)
            continue
        body = str(item.get("text") or item.get("claim") or "").strip()
        if not body:
            continue
        raw_cites = item.get("citations") or []
        try:
            cites = _verify_citations(raw_cites, index, _text_cache=text_cache) if raw_cites else []
            existing = {c["paper_id"] for c in cites}
            extra = [{"paper_id": pid} for pid in _extract_inline_pids(body, index) if pid not in existing]
            if extra:
                cites.extend(_verify_citations(extra, index, _text_cache=text_cache))
        except (KeyError, ValueError) as exc:
            if errors is None:
                raise
            errors.append(f"{heading}, paragraph {position}: {exc}")
            cites = []
        cleaned.append({"text": body, "citations": cites})
    return cleaned


def _normalize_tables(raw_tables, index, text_cache):
    cleaned = []
    if not isinstance(raw_tables, list):
        return cleaned
    for tbl in raw_tables:
        if not isinstance(tbl, dict):
            continue
        headers = [str(h).strip() for h in (tbl.get("headers") or []) if str(h).strip()]
        rows = tbl.get("rows") or []
        if not headers or not isinstance(rows, list) or not rows:
            continue
        norm_rows = []
        for row in rows:
            if isinstance(row, list):
                if len(row) != len(headers):
                    raise ValueError("Manuscript table rows must match the number of headers")
                norm_rows.append([str(c if c is not None else "") for c in row])
            elif isinstance(row, dict):
                cells = [str(row.get(h, "")) for h in headers]
                norm_rows.append(cells)
        cites = tbl.get("citations") or []
        verified_cites = _verify_citations(cites, index, _text_cache=text_cache) if cites else []
        cleaned.append({
            "id": str(tbl.get("id") or f"tab{len(cleaned) + 1}").strip(),
            "caption": str(tbl.get("caption") or "").strip(),
            "headers": headers,
            "rows": norm_rows,
            "notes": str(tbl.get("notes") or "").strip(),
            "section": str(tbl.get("section") or "").strip(),
            "citations": verified_cites,
        })
    return cleaned


def _normalize_figures(raw_figures, index, text_cache):
    cleaned = []
    if not isinstance(raw_figures, list):
        return cleaned
    for fig in raw_figures:
        if not isinstance(fig, dict):
            continue
        path = str(fig.get("path") or "").strip()
        if not path:
            continue
        cleaned.append({
            "id": str(fig.get("id") or f"fig{len(cleaned) + 1}").strip(),
            "path": path,
            "citations": _verify_citations(fig["citations"], index, _text_cache=text_cache) if fig.get("citations") else [],
            "caption": str(fig.get("caption") or "").strip(),
            "section": str(fig.get("section") or "").strip(),
        })
    return cleaned


def reviewed_notes(path, papers):
    """Check passage identity for agent-curated interpretations, keeping them distinct from numeric inputs."""
    if not path:
        return []
    index = {p["paper_id"]: p for p in papers}
    text_cache = {}
    doc = read_json(path)
    notes = doc.get("notes", [])
    if not isinstance(notes, list):
        raise ValueError("Expected an array of review notes")
    verified = []
    for note in notes:
        if not isinstance(note, dict) or not note.get("claim", "").strip() or not note.get("citations"):
            raise ValueError("Each interpretation needs a claim and supporting citations")
        updated = dict(note)
        updated["citations"] = _verify_citations(note["citations"], index, _text_cache=text_cache)
        verified.append(updated)
    return verified


def reviewed_manuscript(path, papers, *, paragraph_errors=None):
    """Validate structured academic manuscript fields in notes.json (front matter, sections, tables, figures, benchmarks)."""
    if not path:
        return {}
    doc = read_json(path)
    raw = doc.get("manuscript")
    if not isinstance(raw, dict):
        return {}
    index = {p["paper_id"]: p for p in papers}
    text_cache = {}
    cleaned = {}
    for key in ("title", "subtitle", "venue_style", "abstract", "introduction", "outlook", "conclusion", "disclosure"):
        val = raw.get(key)
        if isinstance(val, str) and val.strip():
            cleaned[key] = val.strip()
    for list_key, max_items in (("authors", 16), ("keywords", 12), ("highlights", 8)):
        items = raw.get(list_key)
        if isinstance(items, list):
            vals = [str(item).strip() for item in items if str(item).strip()]
            if vals:
                cleaned[list_key] = vals[:max_items]
    def sections(items, prefix=""):
        result = []
        for item in items or []:
            if not isinstance(item, dict):
                continue
            heading = str(item.get("heading") or item.get("title") or "").strip()
            if not heading:
                continue
            number = f"{prefix}{len(result) + 1}"
            result.append({
                "id": str(item.get("id") or f"sec{number}").strip(), "heading": heading,
                "paragraphs": _normalize_paragraphs(item.get("paragraphs"), index, text_cache,
                                                    heading=heading, errors=paragraph_errors),
                "subsections": sections(item.get("subsections"), number + "."),
                "tables": _normalize_tables(item.get("tables"), index, text_cache),
                "figures": _normalize_figures(item.get("figures"), index, text_cache),
            })
        return result

    if raw.get("sections"):
        cleaned["sections"] = sections(raw["sections"])
    top_tables = _normalize_tables(raw.get("tables"), index, text_cache)
    if top_tables:
        cleaned["tables"] = top_tables
    top_figures = _normalize_figures(raw.get("figures"), index, text_cache)
    if top_figures:
        cleaned["figures"] = top_figures
    benchmarks = raw.get("benchmarks")
    if isinstance(benchmarks, list) and benchmarks:
        verified_rows = []
        for row in benchmarks:
            if not isinstance(row, dict):
                continue
            formula = str(row.get("formula") or "").strip()
            kappa_l = str(row.get("kappa_L") or row.get("kappa_l") or row.get("conductivity") or "").strip()
            cites = row.get("citations")
            if not (formula and kappa_l and cites):
                continue
            verified_cites = _verify_citations(cites, index, strict_fulltext=True, _text_cache=text_cache)
            verified_rows.append({
                "formula": formula,
                "phase": str(row.get("phase") or "-").strip(),
                "temperature_K": str(row.get("temperature_K") or row.get("temperature") or "-").strip(),
                "kappa_L": kappa_l,
                "method": str(row.get("method") or "-").strip(),
                "sample_and_mechanism": str(row.get("sample_and_mechanism") or row.get("key_mechanism") or row.get("sample_form") or "-").strip(),
                "citations": verified_cites,
            })
        if verified_rows:
            cleaned["benchmarks"] = verified_rows
    return cleaned


def aggregate(papers, cache):
    records, processes, mentions, gaps, hits = [], [], [], [], 0
    for paper in papers:
        card, cached = card_for(paper, cache)
        hits += int(cached)
        paper["finding_excerpt"] = card["finding_excerpt"]
        for key, dest in (("observations", records), ("processes", processes), ("mechanisms", mentions), ("gaps", gaps)):
            dest.extend({**r, "paper_id": paper["paper_id"], "evidence": paper["evidence"]} for r in card[key])
    benchmarks = [r for r in records if r["property"] == "lattice" and r["evidence"] == "fulltext"
                  and r["evidence_type"] in METHODS and r["point_value"]]
    return {"observations": records, "synthesis": processes, "mechanisms": mentions,
            "review_queue": gaps, "thermal_benchmarks": benchmarks, "reused_cards": hits}
