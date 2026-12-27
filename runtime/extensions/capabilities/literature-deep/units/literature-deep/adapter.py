"""Self-contained adapter for literature.deep."""
import json
import os
import sys
from pathlib import Path

_CORE = (Path(os.environ["SCIMESH_RESEARCH_DIR"]) / "core"
         if os.environ.get("SCIMESH_RESEARCH_DIR")
         else next(p / "core" for p in Path(__file__).resolve().parents if (p / "core/adapter_support.py").is_file()))
if str(_CORE) not in sys.path:
    sys.path.insert(0, str(_CORE))
from adapter_support import execute_engine, require_fields, split_tokens  # noqa: E402


def _dispatch(ctx):
    inp = ctx.inputs
    mode = inp["mode"]

    if mode == "search":
        require_fields(inp, "query")
        args = ["--query", str(inp["query"])]
        if inp.get("sources") not in (None, ""):
            args.extend(["--sources", *split_tokens(inp["sources"])])
        for flag in ("limit", "year-from"):
            if inp.get(flag) not in (None, ""):
                args.extend([f"--{flag}", str(inp[flag])])
        return "literature-review/modules/literature-search", "search-papers", args, {
            "paper_catalog": {"path": "engine/papers.json", "artifactType": "literature/catalog"},
            "paper_table": {"path": "engine/papers.csv", "artifactType": "property/table"},
        }, None

    if mode == "import":
        require_fields(inp, "input")
        return "literature-review/modules/literature-search", "import-papers", ["--input", str(inp["input"])], {
            "paper_catalog": {"path": "engine/papers.json", "artifactType": "literature/catalog"},
            "paper_table": {"path": "engine/papers.csv", "artifactType": "property/table"},
        }, None

    if mode == "filter":
        require_fields(inp, "input")
        args = ["--input", str(inp["input"])]
        for flag in ("topic", "paper-id"):
            if inp.get(flag) not in (None, ""):
                args.extend([f"--{flag}", str(inp[flag])])
        if inp.get("fields") not in (None, ""):
            args.extend(["--fields", *split_tokens(inp["fields"])])
        return "literature-review/modules/literature-search", "filter-papers", args, {
            "paper_catalog": {"path": "engine/papers.json", "artifactType": "literature/catalog"},
            "paper_table": {"path": "engine/papers.csv", "artifactType": "property/table"},
        }, None

    if mode == "export":
        require_fields(inp, "input")
        args = ["--input", str(inp["input"])]
        if inp.get("fields") not in (None, ""):
            args.extend(["--fields", *split_tokens(inp["fields"])])
        return "literature-review/modules/literature-search", "export-csv", args, {
            "paper_table": {"path": "engine/papers.csv", "artifactType": "property/table"},
        }, None

    if mode == "download":
        if bool(inp.get("doi")) == bool(inp.get("url")):
            raise ValueError("download mode requires exactly one of doi or url")
        flag = "doi" if inp.get("doi") else "url"
        return "literature-review/modules/paper-analysis", "download-paper", [f"--{flag}", str(inp[flag])], {}, None

    if mode == "extract":
        if bool(inp.get("input")) == bool(inp.get("papers")):
            raise ValueError("extract mode requires exactly one of input or papers")
        args = ["--input", str(inp["input"])] if inp.get("input") else ["--papers", str(inp["papers"])]
        if inp.get("paper-id") not in (None, ""):
            args.extend(["--paper-id", *split_tokens(inp["paper-id"])])
        return "literature-review/modules/paper-analysis", "extract-text", args, {
            "extracted_papers": {"path": "engine/papers.json", "artifactType": "literature/text"},
        }, None

    if mode == "read":
        require_fields(inp, "input")
        args = ["--input", str(inp["input"])]
        for flag in ("start", "length"):
            if inp.get(flag) not in (None, ""):
                args.extend([f"--{flag}", str(inp[flag])])
        return "literature-review/modules/paper-analysis", "read-segment", args, {
            "text_segment": {"path": "engine/segment.json", "artifactType": "literature/segment"},
        }, "segment.json"

    if mode == "exemplars":
        require_fields(inp, "topic")
        args = ["--topic", str(inp["topic"])]
        if inp.get("exemplar-pdf"):
            args.extend(["--exemplar-pdf", str(inp["exemplar-pdf"])])
        if str(inp.get("offline", "")).lower() == "true":
            args.append("--offline")
        for flag in ("target-venue", "max-exemplars", "language"):
            if inp.get(flag) not in (None, ""):
                args.extend([f"--{flag}", str(inp[flag])])
        return "literature-review", "mine-exemplars", args, {
            "style_blueprint": {"path": "engine/style_blueprint.json", "artifactType": "literature/blueprint"},
            "style_guide": {"path": "engine/Style_Blueprint.md", "artifactType": "report/markdown"},
        }, None

    if mode in ("assess_depth", "verify_notes"):
        require_fields(inp, "evidence", "notes")
        args = ["--evidence", str(inp["evidence"]), "--notes", str(inp["notes"])]
        if mode == "assess_depth":
            return "literature-review", "assess-depth", args, {
                "depth_report": {"path": "engine/depth_report.json", "artifactType": "literature/audit"},
            }, None
        return "literature-review", "verify-notes", args, {
            "verified_notes": {"path": "engine/verified_notes.json", "artifactType": "literature/notes"},
            "verification_report": {"path": "engine/verification_report.json", "artifactType": "literature/audit"},
        }, None

    if mode == "figures":
        require_fields(inp, "evidence")
        args = ["--evidence", str(inp["evidence"])]
        if inp.get("notes") not in (None, ""):
            args.extend(["--notes", str(inp["notes"])])
        return "literature-review", "generate-figures", args, {
            "figures_manifest": {"path": "engine/figures_manifest.json", "artifactType": "literature/figures"},
        }, None

    if mode == "publish":
        require_fields(inp, "topic")
        args = ["--topic", str(inp["topic"])]
        if str(inp.get("publication-review", "")).lower() == "true":
            args.append("--publication-review")
        if inp.get("input") not in (None, ""):
            raw = str(inp["input"])
            path = (ctx.workspace / raw).resolve()
            inputs = [raw] if path.is_relative_to(ctx.workspace) and path.exists() else split_tokens(raw)
            args.extend(["--input", *inputs])
        for flag in ("intake", "notes", "exemplars", "language", "limit", "max-fulltext", "year-from"):
            if inp.get(flag) not in (None, ""):
                args.extend([f"--{flag}", str(inp[flag])])
        if str(inp.get("search-topic") or "").lower() == "true" or inp.get("search-topic") is True:
            args.append("--search-topic")
        if inp.get("sources") not in (None, ""):
            args.extend(["--sources", *split_tokens(inp["sources"])])
        formats = split_tokens(inp.get("formats", "pdf xlsx figures audit"))
        args.extend(["--formats", *(f for f in formats if f != "md")])
        if str(inp.get("compile-latex", "")).lower() == "true":
            if "latex" not in formats:
                args.append("latex")
            args.append("--compile-latex")
        return "literature-review", "build-review", args, {
            "review_markdown": {"path": "engine/Literature_Review.md", "artifactType": "report/markdown"},
            "bibliography": {"path": "engine/References.bib", "artifactType": "literature/bibtex"},
            "evidence_bundle": {"path": "engine/Evidence.json", "artifactType": "literature/evidence"},
        }, None

    raise ValueError(f"Unsupported literature.deep mode: {mode}")


def _extra_literature_files(ctx, out_dir):
    extra = {}
    mode = ctx.inputs["mode"]
    if mode == "download":
        for candidate in ("paper.pdf", "paper.xml"):
            if (out_dir / candidate).is_file():
                extra["downloaded_paper"] = {"path": f"engine/{candidate}", "artifactType": "literature/document"}
    if mode == "extract" and (out_dir / "paper.txt").is_file():
        extra["extracted_text"] = {"path": "engine/paper.txt", "artifactType": "literature/text"}
    if mode == "publish":
        receipt = out_dir / "review_receipt.json"
        outputs = json.loads(receipt.read_text(encoding="utf-8"))["outputs"] if receipt.is_file() else {}
        for fname, key, atype in (
            ("Literature_Review.pdf", "review_pdf", "report/pdf"),
            ("Literature_Review.docx", "review_docx", "report/docx"),
            ("Evidence_Audit.md", "evidence_audit", "report/markdown"),
            ("depth_report.json", "depth_report", "literature/audit"),
            ("Literature_Summary.xlsx", "summary_workbook", "property/workbook"),
            ("latex/main.tex", "latex_main", "report/latex"),
            ("latex/main.pdf", "latex_pdf", "report/pdf"),
            ("Literature_Review_LaTeX.zip", "latex_bundle", "archive/zip"),
        ):
            if fname in outputs and (out_dir / fname).is_file():
                extra[key] = {"path": f"engine/{fname}", "artifactType": atype}
    return extra


def run(ctx):
    engine_rel, op, cli_args, expected_typed, stdout_file = _dispatch(ctx)
    return execute_engine(
        ctx, __file__, engine_rel, op, cli_args, expected_typed,
        stdout_file=stdout_file, allow_empty=ctx.inputs["mode"] == "download",
        extra_check=_extra_literature_files,
    )
