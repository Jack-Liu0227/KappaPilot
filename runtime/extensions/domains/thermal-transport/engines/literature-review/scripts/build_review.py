"""Build a resumable, bilingual evidence review from local files and/or explicit search queries."""
from datetime import date
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
import sys

CORE = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(CORE / skill / "scripts") for skill in ("thermal-evaluation/modules/thermal-screening",
                "literature-review/modules/paper-analysis", "literature-review/modules/literature-search")]

from common import PROJECT_ROOT, emit_substep, execute, file_identity, output_parser, read_json, workspace_path, write_json
from review_retrieval import SOURCES, active_sources, retrieve, topic_queries
from literature.discovery import SOURCES as SUPPORTED_SOURCES
from review_sources import collect
from review_evidence import aggregate, reviewed_manuscript, reviewed_notes
from review_exports import export


def build(args):
    folder = args.out_dir
    planned_queries = []
    if getattr(args, "query_plan", None):
        plan_doc = read_json(workspace_path(args.query_plan))
        raw_q = plan_doc.get("queries") if isinstance(plan_doc, dict) else plan_doc
        if isinstance(raw_q, list):
            for item in raw_q:
                if isinstance(item, dict):
                    item = item.get("query") or item.get("q") or item.get("text") or ""
                text = str(item).strip()
                if text:
                    planned_queries.append(text)
            planned_queries = planned_queries[:8]
    queries = list(dict.fromkeys([
        *planned_queries,
        *(topic_queries(args.topic) if args.search_topic and not planned_queries else []),
        *args.query,
    ]))
    inputs = [workspace_path(path).relative_to(PROJECT_ROOT).as_posix() for path in args.input]
    initial = None
    if args.intake:
        if workspace_path(args.intake).parent == folder:
            raise ValueError("Use a separate --out-dir to preserve the frozen intake")
        receipt = read_json(workspace_path(args.intake).with_name("review_receipt.json"))
        if receipt["evidence"] != file_identity(args.intake):
            raise ValueError("Intake evidence changed before publication")
        initial = read_json(args.intake)
        if (initial["topic"] != args.topic or initial["language"] != args.language
                or (inputs and inputs != initial.get("local_inputs", inputs))
                or (queries and queries != initial.get("queries", []))):
            raise ValueError("Review scope changed after intake")
        if file_identity(initial["search_summary"]["path"]) != initial["search_summary"]:
            raise ValueError("Search summary changed after intake")
        saved = read_json(initial["search_summary"]["path"])
        for ref in [row["catalogue"] for row in saved["coverage"] + saved["catalogues"]]:
            if file_identity(ref["path"]) != ref:
                raise ValueError("Source catalog changed after intake")
        inputs = initial.get("local_inputs", inputs)
        queries = initial.get("queries", [])
        discovery_catalog = initial.get("discovery")
    else:
        if queries and (len(queries) > 8 or not 1 <= args.limit <= 40 or not all(term.strip() for term in queries)):
            raise ValueError("Use at most eight nonempty queries and 1 to 40 results per source")
        chosen_sources = active_sources(args.sources)
        if queries:
            emit_substep("literature_search", f"Searching {len(chosen_sources)} scholarly sources ({len(queries)} queries)")
        discovery_catalog = (file_identity(retrieve(queries, chosen_sources, args.limit, args.topic, folder)) if queries else None)
    catalogs = [*inputs, *([discovery_catalog["path"]] if discovery_catalog else [])]
    if not catalogs:
        raise ValueError("Supply a local folder, a catalog or an approved public search")
    cache = workspace_path("results/literature-review-cache", output=True)
    emit_substep("collect_papers", "Deduplicating records and fetching open full texts")
    papers, duplicates, failures, coverage, hits = collect(catalogs, cache / "text")
    if not papers:
        write_json(folder / "failures.json", failures)
        raise ValueError("No usable papers. See failures.json for source and OCR gaps.")
    emit_substep("aggregate_cards", f"Extracting structured evidence cards ({len(papers)} papers)")
    details = aggregate(papers, cache / "cards")
    reused_cards = details.pop("reused_cards")
    incomplete = bool(failures or any("fulltext" not in p for p in papers))
    truncated = any(c["status"] in ("partial", "failed") or any(
        v.get("status") != "complete" for v in c["sources"].values()) for c in coverage)
    incomplete |= truncated
    if initial and (initial["papers"] != papers or initial["failures"] != failures or initial["duplicates"] != duplicates):
        raise ValueError("The batch changed after intake. Repeat intake and synthesis.")
    notes = reviewed_notes(args.notes, papers)
    manuscript = reviewed_manuscript(args.notes, papers)
    catalog = file_identity(write_json(folder / "papers.json", {"papers": papers}))
    summary = {"catalogues": [{"catalogue": catalog, "query": " | ".join(queries) or args.topic, "papers": papers}],
               "date": saved["date"] if initial else date.today().isoformat(), "search_complete": not truncated and not failures,
               "scope": "specified inputs and sources only", "coverage": coverage}
    search_ref = file_identity(write_json(folder / "search_summary.json", summary))
    review = {"schema_version": 1, "status": "partial" if incomplete else "complete", "topic": args.topic,
              "language": args.language, "local_inputs": inputs, "queries": queries, "discovery": discovery_catalog,
              "search_coverage": [entry for catalog_scope in coverage for entry in catalog_scope["sources"].values()
                                  if all(key in entry for key in ("query", "source", "records", "retained", "status"))],
              "papers": papers, "failures": failures, "duplicates": duplicates,
              "search_summary": search_ref, "notes": notes, "manuscript": manuscript,
              "synthesis_mode": "cited_interpretation" if notes else "extraction_only", **details}
    emit_substep("export_review", f"Writing Evidence.json & review exports ({len(papers)} papers)")
    artifacts, missing = export(review, folder, args.language == "zh", args.formats)
    evidence = file_identity(write_json(folder / "Evidence.json", review))
    result = {"status": "partial" if incomplete or missing else "completed", "unique_papers": len(papers),
              "full_texts": sum("fulltext" in p for p in papers), "failed": len(failures),
              "duplicates": len(duplicates), "reused_texts": hits, "reused_cards": reused_cards,
              "benchmarks": len(review["thermal_benchmarks"]), "needs_review": len(review["review_queue"]),
              "outputs": artifacts, "missing_exports": missing, "evidence": evidence, "search_summary": search_ref}
    packages = {}
    for package in ("pypdf", "fonttools", "python-docx", "openpyxl", "reportlab"):
        try:
            packages[package] = version(package)
        except PackageNotFoundError:
            pass
    result["environment"] = {"python": sys.executable, "packages": packages}
    write_json(folder / "review_receipt.json", result)
    return result


def run():
    parser = output_parser(__doc__)
    parser.add_argument("--input", type=Path, nargs="+", default=[], action="extend")
    parser.add_argument("--query", action="append", default=[])
    parser.add_argument("--search-topic", action="store_true", help="Search scholarly sources for the review topic and retrieve verified open copies")
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--sources", nargs="+", default=None, choices=SUPPORTED_SOURCES)
    parser.add_argument("--query-plan", type=Path, help="Optional JSON file containing planned search queries")
    parser.add_argument("--topic", required=True)
    parser.add_argument("--notes", type=Path)
    parser.add_argument("--intake", type=Path, help="Require matching extraction-stage evidence before publishing")
    parser.add_argument("--language", choices=("zh", "en"), default="zh")
    parser.add_argument("--formats", nargs="*", default=["docx", "pdf", "xlsx"], choices=("docx", "pdf", "xlsx"))
    return build(parser.parse_args())


if __name__ == "__main__":
    raise SystemExit(execute(run))
