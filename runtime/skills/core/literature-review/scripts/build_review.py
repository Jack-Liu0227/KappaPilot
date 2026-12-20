"""Build a resumable, bilingual evidence review from local files and/or explicit search queries."""
from datetime import date
from pathlib import Path
import subprocess
import sys

CORE = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(CORE / skill / "scripts") for skill in ("thermal-evaluation/modules/thermal-screening", "literature-review/modules/paper-analysis")]

from common import execute, file_identity, output_parser, read_json, workspace_path, write_json
from review_sources import collect
from review_evidence import aggregate, reviewed_notes
from review_exports import export


def build(args):
    folder = args.out_dir
    inputs = list(args.input)
    retrieval_gaps = []
    for i, query in enumerate(args.query):
        search = folder / f"search-{i}"
        cmd = [sys.executable, "-B", str(CORE / "literature-review/modules/literature-search/scripts/search_papers.py"),
               "--query", query, "--sources", *args.sources, "--limit", str(args.limit), "--out-dir", str(search)]
        # Only explicit --query requests use the existing network-backed catalog provider.
        try:
            proc = subprocess.run(cmd, capture_output=True, timeout=240)
            if proc.returncode in (0, 3) and (search / "papers.json").is_file():
                inputs.append(search / "papers.json")
                continue
        except subprocess.TimeoutExpired:
            pass
        retrieval_gaps.append({"source": query, "reason": "Search failed. Check provider availability and logs."})
    if not inputs and not retrieval_gaps:
        raise ValueError("Supply a local folder, a catalog or an explicit --query")
    cache = workspace_path("results/literature-review-cache", output=True)
    papers, duplicates, failures, coverage, hits = collect(inputs, cache / "text")
    failures.extend(retrieval_gaps)
    if not papers:
        write_json(folder / "failures.json", failures)
        raise ValueError("No usable papers. See failures.json for source and OCR gaps.")
    details = aggregate(papers, cache / "cards")
    reused_cards = details.pop("reused_cards")
    incomplete = bool(failures or any("fulltext" not in p for p in papers))
    truncated = any(c["status"] in ("partial", "failed") or any(
        v.get("status") != "complete" for v in c["sources"].values()) for c in coverage)
    incomplete |= truncated
    if args.intake:
        initial = read_json(args.intake)
        if (initial["papers"] != papers or initial["topic"] != args.topic
                or initial["language"] != args.language or initial["failures"] != failures):
            raise ValueError("The batch or review scope changed after intake. Repeat intake and synthesis.")
    notes = reviewed_notes(args.notes, papers)
    catalog = file_identity(write_json(folder / "papers.json", {"papers": papers}))
    summary = {"catalogues": [{"catalogue": catalog, "query": " | ".join(args.query) or args.topic, "papers": papers}],
               "date": date.today().isoformat(), "search_complete": not truncated and not failures,
               "scope": "specified inputs and sources only", "coverage": coverage}
    search_ref = file_identity(write_json(folder / "search_summary.json", summary))
    review = {"schema_version": 1, "status": "partial" if incomplete else "complete", "topic": args.topic,
              "language": args.language, "papers": papers, "failures": failures, "duplicates": duplicates,
              "search_summary": search_ref, "notes": notes,
              "synthesis_mode": "cited_interpretation" if notes else "extraction_only", **details}
    artifacts, missing = export(review, folder, args.language == "zh", args.formats)
    evidence = file_identity(write_json(folder / "Evidence.json", review))
    result = {"status": "partial" if incomplete or missing else "completed", "unique_papers": len(papers),
              "full_texts": sum("fulltext" in p for p in papers), "failed": len(failures),
              "duplicates": len(duplicates), "reused_texts": hits, "reused_cards": reused_cards,
              "benchmarks": len(review["thermal_benchmarks"]), "needs_review": len(review["review_queue"]),
              "outputs": artifacts, "missing_exports": missing, "evidence": evidence, "search_summary": search_ref}
    write_json(folder / "review_receipt.json", result)
    return result


def run():
    parser = output_parser(__doc__)
    parser.add_argument("--input", type=Path, nargs="+", default=[], action="extend")
    parser.add_argument("--query", action="append", default=[])
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--sources", nargs="+", default=["crossref", "arxiv"])
    parser.add_argument("--topic", required=True)
    parser.add_argument("--notes", type=Path)
    parser.add_argument("--intake", type=Path, help="Require matching extraction-stage evidence before publishing")
    parser.add_argument("--language", choices=("zh", "en"), default="zh")
    parser.add_argument("--formats", nargs="*", default=["docx", "pdf", "xlsx"], choices=("docx", "pdf", "xlsx"))
    return build(parser.parse_args())


if __name__ == "__main__":
    raise SystemExit(execute(run))
