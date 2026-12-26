"""Batch extractive review with optional automatic public scholarly retrieval."""
from collections import defaultdict
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile
from xml.etree import ElementTree


def pages(path, interpreter):
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        if interpreter:
            script = """
import json, sys
from pypdf import PdfReader
print(json.dumps([page.extract_text() or '' for page in PdfReader(sys.argv[1]).pages]))
"""
            result = subprocess.run([interpreter, "-B", "-c", script, str(path)], check=True,
                                    capture_output=True, encoding="utf-8", timeout=180)
            return json.loads(result.stdout)
        from pypdf import PdfReader
        return [page.extract_text() or "" for page in PdfReader(path).pages]
    if suffix == ".docx":
        with ZipFile(path) as z:
            data = z.getinfo("word/document.xml")
            if data.file_size > 30000000:
                raise ValueError("Document XML exceeds size limit")
            root = ElementTree.fromstring(z.read(data))
        return ["\n".join("".join(t.text or "" for t in p.iter() if t.tag.endswith("}t"))
                          for p in root.iter() if p.tag.endswith("}p"))]
    if suffix in (".xml", ".nxml"):
        root = ElementTree.fromstring(path.read_bytes())
        return ["\n".join(text.strip() for text in root.itertext() if text.strip())]
    return [path.read_text(encoding="utf-8-sig")]


def _search_public_papers(ctx, topic, limit):
    runtime_root = Path(__file__).resolve().parents[1]
    lit_root = runtime_root / "extensions/domains/thermal-transport/engines/literature-review"
    scripts = [
        lit_root / "scripts",
        lit_root / "modules/paper-analysis/scripts",
        lit_root / "modules/literature-search/scripts",
        lit_root.parent / "thermal-evaluation/modules/thermal-screening/scripts",
    ]
    sys.path[:0] = [str(directory) for directory in scripts if directory.is_dir() and str(directory) not in sys.path]
    loaded_lit = sys.modules.get("literature")
    if loaded_lit is not None and getattr(loaded_lit, "__path__", None) is None:
        sys.modules.pop("literature", None)
    from review_retrieval import active_sources, retrieve, topic_queries
    queries = list(dict.fromkeys([*topic_queries(topic), topic]))[:4]
    providers = active_sources()
    discovery_path = retrieve(queries, providers, min(max(limit, 1), 40), topic, ctx.out / "intake")
    return json.loads(Path(discovery_path).read_text(encoding="utf-8"))


def _bibtex_entry(pid, row, fallback_stem=""):
    title = re.sub(r"[^\w .-]", " ", str(row.get("title") or fallback_stem)).strip() or pid
    doi = str(row.get("doi") or "").strip()
    year = str(row.get("year") or "").strip()
    authors = " and ".join(str(a).strip() for a in (row.get("authors") or []) if str(a).strip())
    venue = str(row.get("venue") or "").strip()
    url = str(row.get("url") or "").strip()
    kind = "article" if doi or venue else "misc"
    fields = [f"title={{{title}}}"]
    if authors:
        fields.append(f"author={{{authors}}}")
    if year:
        fields.append(f"year={{{year}}}")
    if venue:
        fields.append(f"journal={{{venue}}}")
    if doi:
        fields.append(f"doi={{{doi}}}")
    if url:
        fields.append(f"url={{{url}}}")
    if not doi and not venue:
        fields.append("note={Verify bibliographic metadata}")
    return f"@{kind}{{{pid}, {', '.join(fields)}}}"


def run(ctx):
    topic = ctx.inputs["topic"].strip()
    terms = list(dict.fromkeys(t.strip() for t in re.split(r"[,;；\n]+", topic) if t.strip()))
    limit = ctx.inputs["limit"]
    if not terms or type(limit) != int or not 1 <= limit <= 50:
        raise ValueError("Supply search terms and an integer limit of 1 to 50")
    local_dir = ctx.inputs.get("papers")
    search_public = bool(ctx.inputs.get("searchPublic", not bool(local_dir)))
    if not local_dir and not search_public:
        raise ValueError("Supply a local paper directory or enable public scholarly search")

    seen, refs, gaps, duplicates, bib = {}, [], [], [], []
    coverage = defaultdict(list)
    retrieval_coverage = {}
    retrieval_failures = []

    def ingest_file(path, meta=None):
        meta = meta or {}
        identity = ctx.track(path)
        key = identity["sha256"]
        if key in seen:
            duplicates.append({"source": identity, "sameAs": seen[key]})
            return
        try:
            texts = pages(path, ctx.document_python)
            if not any(t.strip() for t in texts):
                raise ValueError("No extractable text")
        except Exception as exc:
            gaps.append({"source": identity, "reason": type(exc).__name__})
            return
        pid = "P" + key[:16]
        seen[key] = pid
        passages, hits = [], set()
        search_terms = terms if len(terms) > 1 else list(dict.fromkeys([*terms, *re.findall(r"[^\W_]{3,}", topic)]))
        for page, content in enumerate(texts, 1):
            for match in re.finditer(r"(?:[^。！？.!?\n]|(?<=\d)\.(?=\d))+[。！？.!?]?", content):
                line = match.group()
                found = [t for t in search_terms if t.casefold() in line.casefold()]
                if not found:
                    continue
                hits.update(found)
                if len(passages) < limit:
                    offset = min(line.casefold().find(t.casefold()) for t in found)
                    start = match.start() + max(0, offset - 140)
                    end = min(match.end(), start + 500)
                    passages.append({"page": page if path.suffix.lower() == ".pdf" else None,
                                     "start": start, "end": end, "quote": content[start:end]})
        for t in hits:
            coverage[t].append(pid)
        refs.append({
            "id": pid,
            "title": meta.get("title") or path.stem,
            "doi": meta.get("doi") or "",
            "year": meta.get("year"),
            "evidence": meta.get("evidence") or "fulltext",
            "source": identity,
            "terms": sorted(hits),
            "passages": passages,
        })
        bib.append(_bibtex_entry(pid, meta, path.stem))

    if local_dir:
        root = ctx.file(local_dir)
        for path in sorted(root.rglob("*")):
            if path.is_symlink() or not path.is_file() or path.suffix.lower() not in {".txt", ".md", ".docx", ".pdf", ".xml"}:
                continue
            ingest_file(path)

    if search_public:
        discovery = _search_public_papers(ctx, topic, limit)
        retrieval_coverage = discovery.get("coverage", {})
        retrieval_failures = discovery.get("failures", [])
        for row in discovery.get("papers", []):
            full = row.get("fulltext")
            if isinstance(full, dict) and full.get("path"):
                full_path = ctx.file(full["path"])
                ingest_file(full_path, row)
            else:
                pid = "P" + str(row.get("paper_id") or row.get("title") or len(refs))[:16]
                abstract = str(row.get("abstract") or "").strip()
                evidence_level = "abstract" if abstract else "metadata"
                refs.append({
                    "id": pid,
                    "title": row.get("title") or pid,
                    "doi": row.get("doi") or "",
                    "year": row.get("year"),
                    "url": row.get("url") or "",
                    "evidence": evidence_level,
                    "retrieval_gap": row.get("retrieval_gap") or "Open full text unavailable",
                    "terms": [t for t in terms if t.casefold() in (str(row.get("title") or "") + " " + abstract).casefold()],
                    "passages": [{"page": None, "start": 0, "end": len(abstract[:500]), "quote": abstract[:500]}] if abstract else [],
                })
                bib.append(_bibtex_entry(pid, row))

    if not refs and not gaps:
        raise ValueError("No supported documents or scholarly records found for the topic")
    ctx.save("evidence.json", {
        "schemaVersion": 1,
        "type": "Evidence",
        "topic": topic,
        "searchPublic": search_public,
        "papers": refs,
        "duplicates": duplicates,
        "coverage": dict(coverage),
        "retrievalCoverage": retrieval_coverage,
        "retrievalFailures": retrieval_failures,
        "unreadable": gaps,
    })
    ctx.csv("papers.csv", ["id", "title", "doi", "evidence", "matched", "passages"], [
        {
            "id": r["id"],
            "title": r.get("title", ""),
            "doi": r.get("doi", ""),
            "evidence": r.get("evidence", "fulltext"),
            "matched": ", ".join(r["terms"]),
            "passages": len(r["passages"]),
        }
        for r in refs
    ])
    (ctx.out / "references.bib").write_text("\n".join(bib) + "\n", encoding="utf-8")
    full_count = sum(1 for r in refs if r.get("evidence") == "fulltext")
    abs_count = sum(1 for r in refs if r.get("evidence") == "abstract")
    lines = [
        "# Literature evidence review",
        "",
        f"{len(refs)} records ({full_count} full-text, {abs_count} abstract-only), {len(duplicates)} duplicates, {len(gaps)} unreadable.",
        "Verbatim passages from retrieved open copies or supplied files. Counts indicate term coverage only.",
        "",
        "## Topic comparison",
        "",
    ]
    for term in terms:
        lines.append(f"- {term} · {len(coverage[term])} documents · " + ", ".join(coverage[term]))
    for r in refs:
        lines.extend(["", f"## {r['id']} · {r.get('title', '')}", "",
                      f"Evidence: `{r.get('evidence', 'fulltext')}`" + (f" · DOI: {r['doi']}" if r.get("doi") else ""), ""])
        for q in r["passages"]:
            lines.append(f"> {q['quote']} [{r['id']}, {q['start']}–{q['end']}]")
    for gap in gaps:
        lines.append(f"- Unreadable · {gap['source']['path']} · {gap['reason']}")
    partial = bool(gaps or retrieval_failures or (search_public and full_count == 0))
    return {"summary": "\n".join(lines), "status": "partial" if partial else "completed",
            "limitations": ["Distinguish full-text evidence from abstract-only or metadata records before drawing conclusions."]}
