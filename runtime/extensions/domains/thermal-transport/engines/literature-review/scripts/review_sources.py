"""Local documents and the existing literature-search / paper-analysis catalog format."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import re

from common import PROJECT_ROOT, file_identity, read_json, redact, workspace_path, write_json, write_text
from document_text import extract, jats_body, verify_pdf_identity

FORMATS = {".pdf", ".docx", ".md", ".txt", ".xml", ".html", ".htm"}
DOI = re.compile(r"10\.\d{4,9}/[-._;()/:A-Z0-9]+", re.I)
CACHE_VERSION = "review-v1"


def normalize_doi(value):
    match = DOI.search(str(value or ""))
    return match.group().rstrip(".,;").lower() if match else ""


def document(data, suffix):
    if suffix == ".pdf":
        from pypdf import PdfReader

        pages = [(page.extract_text() or "").strip() for page in PdfReader(BytesIO(data)).pages]
        return "\f".join(pages), [i for i, page in enumerate(pages, 1) if not page]
    if suffix == ".docx":
        from docx import Document

        doc = Document(BytesIO(data))
        lines = [p.text for p in doc.paragraphs]
        for table in doc.tables:
            lines.extend(" | ".join(c.text for c in row.cells) for row in table.rows)
        return "\n".join(lines), []
    return extract(data, suffix), []


def cached_document(path, cache):
    identity = file_identity(path)
    suffix = path.suffix.lower()
    if suffix not in FORMATS:
        raise ValueError("Unsupported source format")
    key = sha256((CACHE_VERSION + suffix + identity["sha256"]).encode()).hexdigest()
    target, receipt = cache / f"{key}.txt", cache / f"{key}.json"
    try:
        info = read_json(receipt)
        if (info["input_digest"] == identity["sha256"] and info["text"] == file_identity(target)
                and info["version"] == CACHE_VERSION):
            return identity, info, True
    except (OSError, ValueError, KeyError, TypeError):
        pass
    text, blank = document(path.read_bytes(), suffix)
    if not text.strip():
        raise ValueError("No readable text. Check the document or supply an OCR transcript.")
    if file_identity(path) != identity:
        raise ValueError("Source changed during reading")
    write_text(target, text.replace("\r\n", "\n").replace("\r", "\n"))
    info = {"version": CACHE_VERSION, "input_digest": identity["sha256"],
            "text": file_identity(target), "unreadable_pages": blank}
    write_json(receipt, info)
    return identity, info, False


def sources(inputs, failures, coverage):
    for raw in inputs:
        source = workspace_path(raw)
        if source.is_dir():
            files = sorted(p for p in source.rglob("*") if p.is_file() and p.suffix.lower() in FORMATS
                           and not any(part.startswith(".") or part == "results"
                                       for part in p.relative_to(source).parts))
            if not files:
                failures.append({"source": str(raw), "reason": "No supported documents found"})
            for path in files:
                yield {}, path, None
        elif source.suffix.lower() != ".json":
            yield {}, source, None
        else:
            try:
                catalog_ref = file_identity(source)
                catalogue = read_json(source)
                meta = catalogue if isinstance(catalogue, dict) else {}
                rows = meta.get("papers") if isinstance(catalogue, dict) else catalogue
                providers = meta.get("coverage", {})
                issues = meta.get("failures", [])
                if (not isinstance(rows, list) or not isinstance(issues, list) or not isinstance(providers, dict)
                        or not all(isinstance(item, dict) for item in providers.values())):
                    raise ValueError("Expected a papers.json catalog")
                coverage.append({"catalogue": catalog_ref, "status": meta.get("status"), "sources": providers})
                failures.extend(issues)
            except (OSError, ValueError) as exc:
                failures.append({"source": source.name, "reason": redact(str(exc).replace(str(PROJECT_ROOT), "."))[:350]})
                continue
            for row in rows:
                if not isinstance(row, dict):
                    failures.append({"source": str(raw), "reason": "Malformed catalog row"})
                    continue
                full = row.get("fulltext")
                if ((isinstance(full, dict) and not isinstance(full.get("path"), str))
                        or (row.get("content_file") and not isinstance(row["content_file"], str))):
                    failures.append({"source": source.name, "reason": "Malformed catalog file reference"})
                    continue
                if isinstance(full, dict):
                    yield row, full["path"], full
                elif row.get("content_file"):
                    yield row, source.parent / row["content_file"], None
                else:
                    yield row, None, None


def collect(inputs, cache):
    failures, duplicates, coverage = [], [], []
    by_doi, by_text, papers = {}, {}, {}
    hits = 0
    for row, path, expected in sources(inputs, failures, coverage):
        title = str(row.get("title") or (Path(path).stem if path else row.get("paper_id", "")))
        try:
            doi = normalize_doi(row.get("doi") or row.get("doi_url"))
            paper = {"title": title, "doi": doi, "year": row.get("year"), "authors": row.get("authors", []),
                     "venue": row.get("venue", ""), "volume": row.get("volume", ""),
                     "issue": row.get("issue", ""), "pages": row.get("pages", ""),
                     "url": row.get("url") or "",
                     "abstract": str(row.get("abstract") or ""), "catalog_id": row.get("paper_id")}
            matches = row.get("found_by")
            found_by = [{key: match[key] for key in ("query", "source")} for match in (matches if isinstance(matches, list) else [])
                        if isinstance(match, dict) and all(isinstance(match.get(key), str) for key in ("query", "source"))]
            if found_by:
                paper["found_by"] = found_by
            if isinstance(row.get("retrieval_gap"), str) and row["retrieval_gap"]:
                paper["retrieval_gap"] = row["retrieval_gap"]
            level = str(row.get("evidence") or ("fulltext" if path else "abstract")).lower()
            if expected is not None and not path:
                raise ValueError("Missing catalog full-text path")
            if path:
                path = workspace_path(path)
                # An exported catalog identifies both the extracted text and the original document.
                # Recheck remote identity on the original XML/PDF when reusing that catalog.
                original = row.get("source")
                cached_ref = expected if expected and expected == row.get("text") and isinstance(original, dict) else None
                if cached_ref:
                    if (path.exists() and file_identity(path) != cached_ref) or not isinstance(original.get("path"), str):
                        raise ValueError("The exported catalog's source or cached text has changed")
                    path, expected = workspace_path(original["path"]), original
                identity, info, hit = cached_document(path, cache)
                hits += int(hit)
                if expected and identity != expected:
                    raise ValueError("Catalog file hash differs from the supplied full text")
                if cached_ref and info["text"]["sha256"] != cached_ref["sha256"]:
                    raise ValueError("The extracted text differs from the exported catalog")
                text = workspace_path(info["text"]["path"]).read_text(encoding="utf-8")
                origin = row.get("retrieved_from")
                suffix = path.suffix.lower()
                if suffix == ".pdf" and (doi or origin):
                    verify_pdf_identity(text, doi, title)
                if origin:
                    if suffix == ".xml" and doi:
                        jats_body(path.read_bytes(), doi)
                    elif suffix != ".pdf":
                        raise ValueError("Unverified remote document identity")
                    if isinstance(origin, str):
                        paper["retrieved_from"] = origin
                if not doi:
                    header = re.split(r"(?im)^\s*(?:references|bibliography|参考文献)\s*$", text[:1500])[0]
                    match = re.search(r"(?i)(?:doi\s*[:：]\s*|doi\.org/)(10\.\d{4,9}/\S+)", header)
                    doi = normalize_doi(match[1]) if match else ""
                paper.update(source=identity, text=info["text"], unreadable_pages=info["unreadable_pages"])
                if level == "fulltext":
                    paper["fulltext"] = info["text"]
                if info["unreadable_pages"]:
                    failures.append({"source": title, "reason": "Unreadable PDF pages", "pages": info["unreadable_pages"]})
            else:
                text = paper["abstract"].strip()
                level = "abstract" if text else "metadata"
                paper["abstract"] = text
                if not title and not doi and not text:
                    raise ValueError("Empty catalog row")
            digest = sha256((" ".join(text.split()) or doi or title).encode()).hexdigest()
            ident = "P" + sha256((doi or digest).encode()).hexdigest()[:16]
            paper.update(paper_id=ident, doi=doi, evidence=level, characters=len(text))
            if doi:
                paper["doi_url"] = "https://doi.org/" + doi
            previous = by_doi.get(doi) if doi else None
            if previous and digest in by_text and by_text[digest] != previous:
                raise ValueError("Conflicting DOI and document matches. Check the catalog.")
            previous = previous or by_text.get(digest)
            if previous:
                old = papers[previous]
                if doi and old["doi"] and doi != old["doi"]:
                    raise ValueError("Identical text assigned to conflicting DOIs")
                duplicates.append({"kept": previous, "also_found": title, "doi": doi})
                ident = previous
                if ("fulltext" in old, old["characters"]) >= ("fulltext" in paper, len(text)):
                    paper, old = old, paper
                paper["paper_id"] = ident
                if old.get("catalog_id") and not paper.get("catalog_id"):
                    paper.update(title=old["title"], catalog_id=old["catalog_id"])
                if old.get("found_by"):
                    paper["found_by"] = [*paper.get("found_by", []), *old["found_by"]]
                for key in ("authors", "venue", "volume", "issue", "pages", "year", "url", "abstract", "doi", "doi_url", "retrieved_from"):
                    if not paper.get(key) and old.get(key):
                        paper[key] = old[key]
            for match in found_by[1:]:
                duplicates.append({"kept": ident, "also_found": title, "doi": doi, **match})
            if doi:
                by_doi[doi] = ident
            by_text[digest] = ident
            papers[ident] = paper
        except Exception as exc:
            # A corrupt, protected or unreadable document should not discard the batch.
            failures.append({"source": title, "reason": redact(str(exc).replace(str(PROJECT_ROOT), "."))[:350]})
    return list(papers.values()), duplicates, failures, coverage, hits
