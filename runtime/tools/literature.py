"""Batch extractive review. Sources are data and are never interpreted as instructions."""
from collections import defaultdict
import json
import re
import subprocess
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
    return [path.read_text(encoding="utf-8-sig")]


def run(ctx):
    terms = list(dict.fromkeys(t.strip() for t in ctx.inputs["topic"].split(",") if t.strip()))
    limit = ctx.inputs["limit"]
    if not terms or type(limit) != int or not 1 <= limit <= 50:
        raise ValueError("Supply search terms and an integer passage limit of 1 to 50")
    root = ctx.file(ctx.inputs["papers"])
    seen, refs, gaps, duplicates, bib = {}, [], [], [], []
    coverage = defaultdict(list)
    for path in sorted(root.rglob("*")):
        if path.is_symlink() or not path.is_file() or path.suffix.lower() not in {".txt",".md",".docx",".pdf"}:
            continue
        identity = ctx.track(path)
        key = identity["sha256"]
        if key in seen:
            duplicates.append({"source": identity, "sameAs": seen[key]})
            continue
        try:
            texts = pages(path, ctx.document_python)
            if not any(t.strip() for t in texts):
                raise ValueError("No extractable text")
        except Exception as exc:
            gaps.append({"source": identity, "reason": type(exc).__name__})
            continue
        pid = "P" + key[:16]
        seen[key] = pid
        passages, hits = [], set()
        for page, content in enumerate(texts, 1):
            for match in re.finditer(r"(?:[^。！？.!?\n]|(?<=\d)\.(?=\d))+[。！？.!?]?", content):
                line = match.group()
                found = [t for t in terms if t.casefold() in line.casefold()]
                if not found:
                    continue
                hits.update(found)
                if len(passages) < limit:
                    offset = min(line.casefold().find(t.casefold()) for t in found)
                    start = match.start()+max(0, offset-140)
                    end = min(match.end(), start+500)
                    passages.append({"page": page if path.suffix.lower()==".pdf" else None,
                                     "start": start, "end": end, "quote": content[start:end]})
        for t in hits:
            coverage[t].append(pid)
        refs.append({"id": pid, "source": identity, "terms": sorted(hits), "passages": passages})
        title = re.sub(r"[^\w .-]", " ", path.stem)
        bib.append("@misc{" + pid + ", title={" + title + "}, note={Local file label, verify bibliographic metadata}}")
    if not refs and not gaps:
        raise ValueError("No supported documents in the selected directory")
    ctx.save("evidence.json", {"schemaVersion": 1, "type":"Evidence", "papers": refs, "duplicates": duplicates,
                               "coverage": dict(coverage), "unreadable": gaps})
    ctx.csv("papers.csv", ["id","file","matched","passages"], [
        {"id": r["id"], "file":r["source"]["path"], "matched":", ".join(r["terms"]), "passages":len(r["passages"])} for r in refs])
    (ctx.out/"references.bib").write_text("\n".join(bib)+"\n", encoding="utf-8")
    lines = ["# Literature evidence review", "", f"{len(refs)} documents, {len(duplicates)} duplicates, {len(gaps)} unreadable.",
             "Verbatim passages from local files. Counts indicate term coverage only.", "", "## Topic comparison", ""]
    for term in terms:
        lines.append(f"- {term} · {len(coverage[term])} documents · " + ", ".join(coverage[term]))
    for r in refs:
        lines.extend(["", "## " + r["id"], "", r["source"]["path"], ""])
        for q in r["passages"]:
            lines.append(f"> {q['quote']} [{r['id']}, {q['start']}–{q['end']}]")
    for gap in gaps:
        lines.append(f"- Unreadable · {gap['source']['path']} · {gap['reason']}")
    return {"summary": "\n".join(lines), "status": "partial" if gaps or not any(coverage.values()) else "completed",
            "limitations": ["Extractive review. Verify source metadata and read the cited passages before interpretation."]}
