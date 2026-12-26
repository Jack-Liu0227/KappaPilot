"""Local hybrid chunk-offset RAG for crystal synthesis & characterization evidence."""
from collections import Counter
import math
from pathlib import Path
import re

from common import file_identity, workspace_path

SENTENCE_BOUNDARY = re.compile(r"(?<=[.!?。；;])\s+|\n\s*\n")
REFERENCE_HEADING = re.compile(r"(?im)^\s*(?:\d+\.?\s*)?(?:references|bibliography|acknowledg(?:e)?ments?|参考文献)\s*$")
TOKEN_RE = re.compile(r"[A-Za-z][A-Za-z0-9_-]{1,30}|\d+(?:\.\d+)?|[\u4e00-\u9fff]{2,8}")
FORMULA_TOKEN = re.compile(r"\b(?:[A-Z][a-z]?\d*(?:\.\d+)?)+\b")

TEMP_RE = re.compile(r"\b\d+(?:\.\d+)?\s*(?:[–-]\s*\d+(?:\.\d+)?\s*)?(?:°C|℃|K)\b")
TIME_RE = re.compile(r"\b\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|min(?:utes?)?|days?|d)\b", re.I)
PRESSURE_RE = re.compile(r"\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\s*(?:MPa|GPa|kPa|Pa|Torr|mbar)\b", re.I)
RATE_RE = re.compile(r"\b\d+(?:\.\d+)?\s*(?:°C|K)\s*/\s*(?:min|h|hr)\b", re.I)
PROCESS_RE = re.compile(
    r"\b(?:SPS|spark plasma sintering|hot[- ]press(?:ing)?|quartz (?:tube|ampoule)|"
    r"evacuated|vacuum|anneal(?:ed|ing)?|sinter(?:ed|ing)?|quench(?:ed|ing)?|"
    r"ball[- ]mill(?:ed|ing)?|melt(?:ed|ing)?|solid[- ]state|precursor|glovebox|ingot|pellet)\b",
    re.I,
)
CHAR_RE = re.compile(r"\b(?:p?XRD|Rietveld|SEM|EDS|EDX|TEM|DSC|DTA|LFA|laser flash|Hall|4-probe|Archimedes)\b", re.I)

SYNTHESIS_QUERY_TERMS = (
    "synthesis", "synthesized", "prepared", "precursor", "stoichiometric", "quartz", "ampoule",
    "vacuum", "sealed", "heated", "annealed", "annealing", "sintered", "sintering", "sps",
    "hot", "pressing", "quenched", "cooled", "milling", "pellet", "xrd", "lfa", "hall", "dsc",
    "density", "rt", "room", "temperature", "rate", "min", "hours",
)


def _body_limit(text):
    match = REFERENCE_HEADING.search(text)
    return match.start() if match else len(text)


def chunk_text(text, chunk_size=750, overlap=160):
    """Split text into sentence-aligned Unicode slices preserving exact offsets."""
    limit = _body_limit(text)
    if limit <= 0:
        return []
    spans = []
    start = 0
    while start < limit:
        raw_end = min(limit, start + chunk_size)
        end = raw_end
        if raw_end < limit:
            window_start = min(limit, start + max(200, chunk_size // 2))
            boundaries = list(SENTENCE_BOUNDARY.finditer(text, window_start, min(limit, raw_end + 120)))
            if boundaries:
                end = boundaries[-1].start()
        raw = text[start:end]
        stripped = raw.strip()
        if stripped:
            offset = text.find(stripped, start, end)
            if offset != -1:
                spans.append((offset, offset + len(stripped), stripped))
        if end >= limit:
            break
        next_start = max(start + 120, end - overlap)
        if next_start > start:
            # Align step start forward to a token/whitespace edge to avoid cutting numbers.
            ws = text.find(" ", next_start, min(limit, next_start + 40))
            if ws != -1:
                next_start = ws + 1
        start = next_start
    return spans


def extract_conditions(excerpt):
    """Extract readable synthesis & characterization parameters from a passage."""
    def uniq(pattern):
        return list(dict.fromkeys(m.group(0).strip() for m in pattern.finditer(excerpt)))

    return {
        "temperatures": uniq(TEMP_RE)[:6],
        "durations": uniq(TIME_RE)[:6],
        "pressures": uniq(PRESSURE_RE)[:4],
        "rates": uniq(RATE_RE)[:4],
        "processes": uniq(PROCESS_RE)[:8],
        "characterizations": uniq(CHAR_RE)[:8],
    }


def _tokens(text):
    return [tok.casefold() for tok in TOKEN_RE.findall(text)]


def _paper_text_ref(paper):
    for key in ("content_file", "fulltext", "text"):
        val = paper.get(key)
        if isinstance(val, dict) and val.get("path"):
            return val["path"], val.get("sha256")
        if isinstance(val, str) and val.strip():
            return val.strip(), None
    return None, None


def search_synthesis_passages(papers, formula="", query_terms=None, top_k=6):
    """Retrieve highest-scoring verified full-text synthesis passages with exact offsets."""
    corpus_chunks = []
    for paper in papers or []:
        rel_path, expected_sha = _paper_text_ref(paper)
        if not rel_path:
            continue
        try:
            resolved = workspace_path(rel_path)
        except Exception:
            resolved = Path(rel_path)
        if not resolved.is_file():
            continue
        text = resolved.read_text(encoding="utf-8-sig")
        actual_sha = file_identity(resolved)["sha256"]
        if expected_sha and actual_sha != expected_sha:
            continue
        for start, end, quote in chunk_text(text):
            if text[start:end] != quote:
                continue
            conds = extract_conditions(quote)
            if not (conds["processes"] or conds["temperatures"] or conds["characterizations"]):
                continue
            toks = _tokens(quote)
            corpus_chunks.append({
                "paper": paper,
                "content_file": rel_path,
                "sha256": actual_sha,
                "start": start,
                "end": end,
                "quote": quote,
                "conditions": conds,
                "tokens": toks,
                "tf": Counter(toks),
            })

    if not corpus_chunks:
        return []

    n_docs = len(corpus_chunks)
    avgdl = sum(len(c["tokens"]) for c in corpus_chunks) / max(1, n_docs)
    df = Counter()
    for c in corpus_chunks:
        df.update(set(c["tokens"]))

    target_formula = (formula or "").strip()
    elements = [el.casefold() for el in re.findall(r"[A-Z][a-z]?", target_formula)]
    q_terms = list(SYNTHESIS_QUERY_TERMS)
    if target_formula:
        q_terms.extend([target_formula.casefold()] * 3)
    q_terms.extend(elements)
    if query_terms:
        q_terms.extend(t.casefold() for t in query_terms if t)

    scored = []
    k1, b = 1.4, 0.75
    for c in corpus_chunks:
        dl = len(c["tokens"]) or 1
        score = 0.0
        for term in set(q_terms):
            tf = c["tf"].get(term, 0)
            if not tf:
                continue
            idf = math.log(1.0 + (n_docs - df[term] + 0.5) / (df[term] + 0.5))
            weight = 2.5 if term == target_formula.casefold() else 1.0
            score += weight * idf * (tf * (k1 + 1.0)) / (tf + k1 * (1.0 - b + b * dl / avgdl))
        conds = c["conditions"]
        if target_formula and target_formula in c["quote"]:
            score += 3.0
        if conds["temperatures"] and conds["processes"]:
            score += 2.2
        if conds["durations"]:
            score += 1.0
        if conds["pressures"] or conds["rates"]:
            score += 0.8
        if conds["characterizations"]:
            score += 0.6
        if score <= 0:
            continue
        p = c["paper"]
        scored.append((
            score,
            {
                "paper_id": p.get("paper_id", ""),
                "title": p.get("title", ""),
                "year": p.get("year"),
                "venue": p.get("venue", ""),
                "doi": p.get("doi", ""),
                "url": p.get("doi_url") or p.get("url") or "",
                "content_file": c["content_file"],
                "sha256": c["sha256"],
                "start": c["start"],
                "end": c["end"],
                "quote": c["quote"],
                "score": round(score, 3),
                "conditions": conds,
            },
        ))

    scored.sort(key=lambda item: item[0], reverse=True)
    # Keep diversity across papers while honoring highest relevance.
    selected, per_paper = [], Counter()
    for _, item in scored:
        pid = item["paper_id"] or item["content_file"]
        if per_paper[pid] >= 2 and len(scored) > top_k:
            continue
        selected.append(item)
        per_paper[pid] += 1
        if len(selected) >= top_k:
            break
    return selected
