"""Auto-resolve citation offsets and verify notes.json against Evidence.json."""
from pathlib import Path
import sys

CORE = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(CORE / skill / "scripts") for skill in (
    "thermal-evaluation/modules/thermal-screening",
    "literature-review/modules/paper-analysis",
    "literature-review/modules/literature-search",
)]

from common import execute, file_identity, output_parser, read_json, workspace_path, write_json
from review_evidence import manuscript_citations, reviewed_manuscript, reviewed_notes


def _collect_cited_ids(notes, manuscript, index):
    tiers = ("metadata", "abstract", "fulltext_paper", "fulltext")
    by_paper = {}
    for pid, tier in manuscript_citations([notes, manuscript], index):
        by_paper[pid] = max(by_paper.get(pid, 0), tiers.index(tier))
    return {tier: sorted(pid for pid, rank in by_paper.items() if rank == i) for i, tier in enumerate(tiers)}


def verify(evidence_path, notes_path, out_dir, *, write_back=False):
    ev = read_json(workspace_path(evidence_path))
    papers = ev.get("papers") or []
    notes = reviewed_notes(notes_path, papers)
    manuscript = reviewed_manuscript(notes_path, papers)
    index = {p["paper_id"]: p for p in papers}
    cited_by_tier = _collect_cited_ids(notes, manuscript, index)
    unique_cited = sorted({pid for pids in cited_by_tier.values() for pid in pids})

    normalized = {"manuscript": manuscript, "notes": notes}
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    verified_ref = file_identity(write_json(out_dir / "verified_notes.json", normalized))
    if write_back:
        import json
        target = workspace_path(notes_path)
        target.write_text(json.dumps(normalized, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")

    report = {
        "status": "completed",
        "corpus_papers": len(papers),
        "cited_unique_papers": len(unique_cited),
        "cited_by_tier": {k: len(v) for k, v in cited_by_tier.items()},
        "sections": len(manuscript.get("sections") or []),
        "notes_count": len(notes),
        "benchmarks_count": len(manuscript.get("benchmarks") or []),
        "outputs": {"verified_notes.json": verified_ref},
    }
    write_json(out_dir / "verification_report.json", report)
    return report


def run():
    parser = output_parser(__doc__)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--notes", type=Path, required=True)
    parser.add_argument("--write-back", action="store_true", help="Overwrite input notes.json with resolved offsets")
    args = parser.parse_args()
    return verify(args.evidence, args.notes, args.out_dir, write_back=args.write_back)


if __name__ == "__main__":
    raise SystemExit(execute(run))
