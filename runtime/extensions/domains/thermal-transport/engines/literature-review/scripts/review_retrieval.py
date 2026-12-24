"""Discover literature and retain the provenance of verified open copies."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import re
import unicodedata

from common import file_identity, redact, write_bytes, write_json
from document_text import extract, jats_body, verify_pdf_identity
from download_paper import resolve_doi
from http_client import request
from literature import discovery

SOURCES = ("europe_pmc", "crossref", "arxiv", "datacite")
SILVER_TOPIC = "silver chalcogenide lattice thermal conductivity"


def topic_queries(topic):
    if topic.strip().casefold() == SILVER_TOPIC:
        return ["silver chalcogenide thermal conductivity", "Ag2Se thermoelectric", "Ag2S thermoelectric", "Ag2Te thermoelectric"]
    return [topic.strip()]


def relevant(row, topic):
    if topic.strip().casefold() != SILVER_TOPIC:
        return True
    text = unicodedata.normalize("NFKC", str(row.get("title") or "") + " " + str(row.get("abstract") or "")).casefold()
    return bool(re.search(r"ag\s*2\s*(?:se|te|s)|silver[ -]+(?:chalcogenide|selenide|sulfide|sulphide|telluride)", text)
                and re.search(r"therm(?:al|oelectric)|phonon", text))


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


def retrieve(queries, providers, limit, topic, folder):
    rows, coverage, failures = {}, [], []
    for query in queries:
        for source in dict.fromkeys(providers):
            scope = {}
            records, errors = discovery.search(query, [source], limit, coverage=scope)
            accepted = [row for row in records if relevant(row, topic)]
            coverage.append({"query": query, "source": source, **scope[source], "retained": len(accepted)})
            failures.extend({**error, "query": query} for error in errors)
            for row in accepted:
                key = str(row.get("doi") or row["paper_id"]).casefold()
                stored = rows.setdefault(key, {**row, "found_by": []})
                for field in ("open_xml", "pdf_url", "abstract"):
                    if row.get(field) and not stored.get(field):
                        stored[field] = row[field]
                stored["found_by"].append({"query": query, "source": source})
    ranked = sorted(rows.values(), key=lambda row: (not row.get("open_xml"), not row.get("pdf_url"), -len(row["found_by"])))
    candidates = ranked[:min(24, limit)]
    with ThreadPoolExecutor(max_workers=3) as workers:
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
