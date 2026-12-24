"""Self-contained adapter for literature.deep."""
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

    raise ValueError(f"Unsupported literature.deep mode: {mode}")


def _extra_literature_files(ctx, out_dir):
    extra = {}
    if ctx.inputs["mode"] == "download":
        for candidate in ("paper.pdf", "paper.xml"):
            if (out_dir / candidate).is_file():
                extra["downloaded_paper"] = {"path": f"engine/{candidate}", "artifactType": "literature/document"}
    if ctx.inputs["mode"] == "extract" and (out_dir / "paper.txt").is_file():
        extra["extracted_text"] = {"path": "engine/paper.txt", "artifactType": "literature/text"}
    return extra


def run(ctx):
    engine_rel, op, cli_args, expected_typed, stdout_file = _dispatch(ctx)
    return execute_engine(
        ctx, __file__, engine_rel, op, cli_args, expected_typed,
        stdout_file=stdout_file, allow_empty=ctx.inputs["mode"] == "download",
        extra_check=_extra_literature_files,
    )
