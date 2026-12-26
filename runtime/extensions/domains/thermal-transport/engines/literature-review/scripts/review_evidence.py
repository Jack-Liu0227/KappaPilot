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


def _verify_citations(citations, index):
    if not isinstance(citations, list) or not citations:
        raise ValueError("Each interpretation or benchmark row needs supporting citations")
    for citation in citations:
        paper = index[citation["paper_id"]]
        ref = paper["fulltext"]
        text = workspace_path(ref["path"]).read_text(encoding="utf-8")
        if file_identity(ref["path"]) != ref:
            raise ValueError("The cited full text changed")
        a, b = citation["start"], citation["end"]
        if (ref["sha256"] != citation["sha256"] or type(a) is not int or type(b) is not int
                or not 0 <= a < b <= len(text) or not citation["quote"].strip()
                or citation["quote"] != text[a:b]):
            raise ValueError("Citation no longer matches the full text")


def reviewed_notes(path, papers):
    """Check passage identity for agent-curated interpretations, keeping them distinct from numeric inputs."""
    if not path:
        return []
    index = {p["paper_id"]: p for p in papers}
    doc = read_json(path)
    notes = doc["notes"]
    if not isinstance(notes, list):
        raise ValueError("Expected an array of review notes")
    for note in notes:
        if not isinstance(note, dict) or not note.get("claim", "").strip() or not note.get("citations"):
            raise ValueError("Each interpretation needs a claim and supporting citations")
        _verify_citations(note["citations"], index)
    return notes


def reviewed_manuscript(path, papers):
    """Validate optional structured academic manuscript fields in notes.json (title, abstract, intro, verified benchmarks, outlook)."""
    if not path:
        return {}
    doc = read_json(path)
    raw = doc.get("manuscript")
    if not isinstance(raw, dict):
        return {}
    index = {p["paper_id"]: p for p in papers}
    cleaned = {}
    for key in ("title", "abstract", "introduction", "outlook"):
        val = raw.get(key)
        if isinstance(val, str) and val.strip():
            cleaned[key] = val.strip()
    keywords = raw.get("keywords")
    if isinstance(keywords, list):
        kw_list = [str(k).strip() for k in keywords if str(k).strip()]
        if kw_list:
            cleaned["keywords"] = kw_list[:12]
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
            _verify_citations(cites, index)
            verified_rows.append({
                "formula": formula,
                "phase": str(row.get("phase") or "-").strip(),
                "temperature_K": str(row.get("temperature_K") or row.get("temperature") or "-").strip(),
                "kappa_L": kappa_l,
                "method": str(row.get("method") or "-").strip(),
                "sample_and_mechanism": str(row.get("sample_and_mechanism") or row.get("key_mechanism") or row.get("sample_form") or "-").strip(),
                "citations": cites,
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
