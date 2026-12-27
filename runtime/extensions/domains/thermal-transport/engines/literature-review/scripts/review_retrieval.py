"""Discover literature and retain the provenance of verified open copies."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import os
import re
import unicodedata

from common import file_identity, redact, write_bytes, write_json
from document_text import extract, jats_body, verify_pdf_identity
from download_paper import resolve_doi
from http_client import request
from literature import discovery

SOURCES = ("europe_pmc", "crossref", "arxiv", "datacite", "openalex")
SILVER_TOPIC = "silver chalcogenide lattice thermal conductivity"
_STOP_WORDS = {
    "a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of",
    "on", "or", "review", "study", "the", "to", "using", "via", "with",
}


def active_sources(providers=None):
    base = list(providers or SOURCES)
    if providers is None and os.getenv("TAVILY_API_KEY", "").strip() and "tavily" not in base:
        base.append("tavily")
    return tuple(dict.fromkeys(base))


def _is_silver_chalcogenide_family(topic):
    cleaned = topic.strip().casefold()
    return cleaned == SILVER_TOPIC or (
        ("ag-based chalcogenide" in cleaned or "silver chalcogenide" in cleaned or "ag基硫族化物" in cleaned)
        and any(tok in cleaned for tok in ("s/se/te", "chalcogenide", "硫族化物"))
    )


def topic_queries(topic):
    cleaned = topic.strip()
    if _is_silver_chalcogenide_family(cleaned):
        return ["silver chalcogenide thermal conductivity", "Ag2Se thermoelectric", "Ag2S thermoelectric", "Ag2Te thermoelectric"]
    normalized = re.sub(r"\([^)]*\)|（[^）]*）", " ", cleaned)
    normalized = re.sub(r"\s+", " ", normalized).strip() or cleaned
    parts = [part.strip() for part in re.split(r"[;；\n]+", normalized) if part.strip()]
    return parts or [normalized]


def relevant(row, topic):
    if _is_silver_chalcogenide_family(topic):
        text = unicodedata.normalize("NFKC", str(row.get("title") or "") + " " + str(row.get("abstract") or "")).casefold()
        return bool(re.search(r"ag\s*2\s*(?:se|te|s)|silver[ -]+(?:chalcogenide|selenide|sulfide|sulphide|telluride)", text)
                    and re.search(r"therm(?:al|oelectric)|phonon", text))
    haystack = unicodedata.normalize("NFKC", str(row.get("title") or "") + " " + str(row.get("abstract") or "")).casefold()
    if not haystack.strip():
        return False
    cleaned_topic = re.sub(r"\([^)]*\)|（[^）]*）", " ", unicodedata.normalize("NFKC", topic))
    tokens = [tok for tok in re.findall(r"[^\W_]{2,}", cleaned_topic.casefold()) if tok not in _STOP_WORDS]
    if not tokens:
        return True
    matched = sum(1 for tok in dict.fromkeys(tokens) if tok in haystack)
    return matched >= 1 if len(tokens) <= 2 else matched >= min(2, len(set(tokens)))


def open_copy(row, folder):
    doi = str(row.get("doi") or "").strip().casefold()
    title = row.get("title") or ""
    errors = []
    for kind in ("open_xml", "pdf_url", "doi"):
        url = row.get(kind)
        if not url:
            continue
        try:
            if kind == "doi":
                result = resolve_doi(doi)
                if "content" not in result:
                    raise ValueError("No verified open version: " + ", ".join(f["source"] for f in result["failures"]))
                data, suffix, url = result["content"], result["suffix"], result["url"]
            else:
                data = request(url, raw=True, public_only=True, timeout=12)
                suffix = ".xml" if kind == "open_xml" else ".pdf"
            if suffix == ".xml":
                jats_body(data, doi)
            elif data.startswith(b"%PDF-"):
                verify_pdf_identity(extract(data, suffix), doi, title)
            else:
                raise ValueError("Not a PDF")
            path = write_bytes(folder / (sha256(data).hexdigest() + suffix), data)
            return {"fulltext": file_identity(path), "evidence": "fulltext", "retrieved_from": url}
        except Exception as exc:
            errors.append(redact(str(exc))[:180])
    return {"reason": "; ".join(errors) or "No open copy identified"}


def retrieve(queries, providers, limit, topic, folder, *, max_fulltext=None, year_from=None):
    rows, coverage, failures = {}, [], []
    for query in queries:
        for source in dict.fromkeys(providers):
            scope = {}
            records, errors = (
                discovery.search(query, [source], limit, year_from=year_from, coverage=scope)
                if year_from is not None
                else discovery.search(query, [source], limit, coverage=scope)
            )
            accepted = [row for row in records if relevant(row, topic)]
            coverage.append({"query": query, "source": source, **scope[source], "retained": len(accepted)})
            failures.extend({**error, "query": query} for error in errors)
            for row in accepted:
                key = str(row.get("doi") or row["paper_id"]).casefold()
                stored = rows.setdefault(key, {**row, "found_by": []})
                for field in ("open_xml", "pdf_url", "abstract", "venue", "volume", "issue", "pages", "work_type"):
                    if row.get(field) and not stored.get(field):
                        stored[field] = row[field]
                if int(row.get("cited_by_count") or 0) > int(stored.get("cited_by_count") or 0):
                    stored["cited_by_count"] = int(row.get("cited_by_count") or 0)
                stored["found_by"].append({"query": query, "source": source})
    ranked = sorted(
        rows.values(),
        key=lambda row: (
            not row.get("open_xml"),
            not row.get("pdf_url"),
            -len(row["found_by"]),
            -int(row.get("cited_by_count") or 0),
        ),
    )
    ft_budget = max(1, min(60, int(max_fulltext))) if max_fulltext is not None else min(48, max(24, limit * 2))
    candidates = ranked[:ft_budget]
    with ThreadPoolExecutor(max_workers=4) as workers:
        for paper, result in zip(candidates, workers.map(lambda row: open_copy(row, folder / "open"), candidates)):
            if "fulltext" in result:
                paper.update(result)
            else:
                paper["retrieval_gap"] = result["reason"]
    for paper in ranked[len(candidates):]:
        paper["retrieval_gap"] = "Full-text retrieval budget reached"
    sources = {str(index): entry for index, entry in enumerate(coverage)}
    status = "partial" if failures or any(entry["status"] != "complete" for entry in coverage) else "completed"
    return write_json(folder / "discovery.json", {"status": status, "coverage": sources, "failures": failures, "papers": ranked})
