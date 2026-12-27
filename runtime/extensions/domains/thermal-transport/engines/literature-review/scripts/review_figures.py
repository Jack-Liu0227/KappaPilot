"""Generate publication-grade, all-English scientific review figures (and separate audit figures)."""
from collections import Counter, defaultdict
from pathlib import Path
import re
import sys
from textwrap import fill, shorten

CORE = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(CORE / skill / "scripts") for skill in (
    "thermal-evaluation/modules/thermal-screening",
    "literature-review/modules/paper-analysis",
    "literature-review/modules/literature-search",
)]

from common import execute, file_identity, output_parser, read_json, workspace_path, write_json

_STYLE_REL = Path("skills/core/scientific-reporting/modules/publication-figures/kappapilot.mplstyle")
_PALETTE = ["#2a78d6", "#1baf7a", "#eda100", "#4a3aa7", "#e34948", "#008300", "#eb6834", "#e87ba4"]

_EN_CANON = {
    "anharmonicity": "Lattice Anharmonicity",
    "phonon scattering": "Phonon Scattering",
    "group velocity": "Phonon Group Velocity",
    "phonon lifetime": "Phonon Lifetime",
    "disorder": "Structural / Alloy Disorder",
    "grain boundaries": "Grain Boundary Scattering",
    "point defects": "Point Defect Scattering",
    "bonding": "Chemical Bonding Stiffness",
}


def _find_style():
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / _STYLE_REL
        if candidate.is_file():
            return candidate
    return None


def _ascii_label(text, fallback="Topic"):
    cleaned = re.sub(r"[^\x20-\x7e]+", " ", str(text or "")).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned if len(cleaned) >= 2 else fallback


def _point_value(raw, unit):
    m = re.fullmatch(r"\s*(\d*\.?\d+(?:[eE][+-]?\d+)?)\s*(?:" + unit + r")?\s*", str(raw or ""))
    if m:
        from math import isfinite
        value = float(m.group(1))
        return value if isfinite(value) else None
    return None


def _setup_matplotlib():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    style = _find_style()
    if style:
        plt.style.use(str(style))
    plt.rcParams.update({
        "figure.dpi": 150,
        "savefig.dpi": 300,
        "savefig.bbox": "tight",
        "font.sans-serif": ["DejaVu Sans", "Arial", "Helvetica"],
    })
    return plt


def _plot_taxonomy(plt, review, out_dir):
    """Build a conceptual taxonomy diagram from manuscript structure or dominant mechanisms."""
    from matplotlib.patches import FancyBboxPatch

    manuscript = review.get("manuscript") or {}
    branches = []
    sections = manuscript.get("sections") or []
    strategy = next((sec for sec in sections if len(sec.get("subsections", [])) >= 2 and
                     re.search(r"mechanism|strateg|taxonomy|classif", str(sec.get("id")) + " " + str(sec.get("heading")), re.I)), None)
    for sec in (strategy["subsections"] if strategy else sections):
        sec_id = str(sec.get("id") or "").lower()
        heading = _ascii_label(re.sub(r"^\d+(?:\.\d+)*\.?\s*", "", str(sec.get("heading") or "")), "")
        if not heading or any(k in sec_id or k in heading.lower() for k in ("introduction", "scope", "screening", "reference", "conclusion")):
            continue
        subs = [
            _ascii_label(re.sub(r"^\d+(?:\.\d+)*\.?\s*", "", str(sub.get("heading") or "")), "")
            for sub in (sec.get("subsections") or [])
        ]
        subs = [s for s in subs if s][:4]
        branches.append((heading, subs))

    if len(branches) < 2:
        mechs = Counter()
        for row in review.get("mechanisms") or []:
            label = _EN_CANON.get(row.get("mechanism"), _ascii_label(row.get("mechanism"), ""))
            if label:
                mechs[label] += 1
        procs = Counter()
        for row in review.get("synthesis") or []:
            label = _ascii_label(row.get("process"), "")
            if label:
                procs[label.title()] += 1
        if mechs:
            branches.append(("Transport & Scattering Physics", [k for k, _ in mechs.most_common(4)]))
        if procs:
            branches.append(("Processing & Microstructure", [k for k, _ in procs.most_common(4)]))

    if not branches:
        return None

    topic_label = _ascii_label(review.get("topic"), "Research topic")
    branches = branches[:5]

    total_leaves = sum(max(1, len(subs)) for _, subs in branches)
    fig_h = max(3.6, min(7.2, 0.52 * max(total_leaves, len(branches) * 2) + 1.1))
    fig, ax = plt.subplots(figsize=(7.2, fig_h))
    ax.set_xlim(0, 10)
    ax.set_ylim(0, max(6.0, total_leaves * 1.15))
    ax.axis("off")

    ymax = ax.get_ylim()[1]
    y_center = ymax / 2.0

    # Central topic hub on left.
    hub = FancyBboxPatch((0.2, y_center - 0.55), 2.5, 1.1, boxstyle="round,pad=0.14,rounding_size=0.18",
                         facecolor="#06675F", edgecolor="#044E48", linewidth=1.2)
    ax.add_patch(hub)
    ax.text(1.45, y_center, fill(shorten(topic_label, 55), 19), ha="center", va="center", color="white",
            fontsize=8.5, fontweight="bold")

    # Distribute branch nodes & leaf nodes vertically.
    slot_cursor = ymax - 0.45
    slot_step = (ymax - 0.9) / max(1, total_leaves)
    for b_idx, (branch_name, subs) in enumerate(branches[:5]):
        color = _PALETTE[b_idx % len(_PALETTE)]
        span = max(1, len(subs))
        branch_y_top = slot_cursor
        branch_y_bot = slot_cursor - (span - 1) * slot_step
        branch_y = (branch_y_top + branch_y_bot) / 2.0

        ax.plot([2.75, 3.65], [y_center, branch_y], color=color, linewidth=1.6, alpha=0.8)
        b_box = FancyBboxPatch((3.65, branch_y - 0.34), 2.75, 0.68, boxstyle="round,pad=0.08,rounding_size=0.12",
                               facecolor="#F3F8F7", edgecolor=color, linewidth=1.3)
        ax.add_patch(b_box)
        ax.text(5.02, branch_y, fill(shorten(branch_name, 44), 23), ha="center", va="center", color="#18334B",
                fontsize=8.0, fontweight="bold")

        if subs:
            for s_idx, sub_name in enumerate(subs):
                ly = branch_y_top - s_idx * slot_step
                ax.plot([6.45, 7.05], [branch_y, ly], color=color, linewidth=1.1, alpha=0.65)
                l_box = FancyBboxPatch((7.05, ly - 0.24), 2.75, 0.48, boxstyle="round,pad=0.06,rounding_size=0.10",
                                       facecolor="white", edgecolor="#CBD5E1", linewidth=0.9)
                ax.add_patch(l_box)
                ax.text(8.42, ly, fill(shorten(sub_name, 45), 24), ha="center", va="center", color="#334155", fontsize=7.5)
        slot_cursor -= span * slot_step

    ax.set_title("Conceptual Taxonomy of Mechanisms and Design Strategies", loc="left", fontsize=11.5, fontweight="bold", pad=8)
    path = out_dir / "fig_taxonomy.png"
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return {
        "id": "fig_taxonomy",
        "path": path.as_posix(),
        "filename": path.name,
        "section": "introduction",
        "caption": "Organizing taxonomy linking the primary mechanistic axes, structural modifications, and processing strategies examined in this review.",
    }


def _plot_timeline(plt, papers, out_dir):
    by_year = Counter()
    for p in papers:
        raw_y = str(p.get("year") or "")[:4]
        if raw_y.isdigit():
            y = int(raw_y)
            if 1950 <= y <= 2035:
                by_year[y] += 1
    years = sorted(by_year)
    if len(years) < 3:
        return None
    counts = [by_year[y] for y in years]
    cum = []
    total = 0
    for c in counts:
        total += c
        cum.append(total)

    fig, ax1 = plt.subplots(figsize=(6.6, 3.6))
    x = list(range(len(years)))
    ax1.bar(x, counts, width=0.62, color=_PALETTE[0], alpha=0.88, label="Annual publications")
    ax1.set_xticks(x)
    step = max(1, len(years) // 10)
    ax1.set_xticklabels([str(y) if idx % step == 0 or idx == len(years) - 1 else "" for idx, y in enumerate(years)],
                        rotation=30, ha="right", fontsize=8.5)
    ax1.set_ylabel("Annual Publications")
    ax1.set_xlabel("Publication Year")
    ax1.set_title("Historical Evolution of Research Output")

    ax2 = ax1.twinx()
    ax2.plot(x, cum, color=_PALETTE[4], marker="o", markersize=4.0, linewidth=1.8, label="Cumulative studies")
    ax2.set_ylabel("Cumulative Studies", color=_PALETTE[4])
    ax2.tick_params(axis="y", labelcolor=_PALETTE[4])
    ax2.spines["top"].set_visible(False)
    ax2.grid(False)

    h1, l1 = ax1.get_legend_handles_labels()
    h2, l2 = ax2.get_legend_handles_labels()
    ax1.legend(h1 + h2, l1 + l2, loc="upper left", frameon=False, fontsize=8.5)

    path = out_dir / "fig_timeline.png"
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return {
        "id": "fig_timeline",
        "audit_only": True,
        "path": path.as_posix(),
        "filename": path.name,
        "section": "introduction",
        "caption": f"Temporal evolution of representative publications in this domain ({years[0]}–{years[-1]}), illustrating annual output and cumulative growth.",
    }


def _plot_mechanism_matrix(plt, review, out_dir):
    """Count distinct papers mentioning a material and a mechanism in the same full-text passage."""
    from review_evidence import formulas

    papers = {p["paper_id"]: p for p in review.get("papers", []) if p.get("fulltext")}
    sources, title_formulas, cells = {}, {}, defaultdict(set)
    for row in review.get("mechanisms", []):
        pid, label = row["paper_id"], _EN_CANON.get(row["mechanism"])
        if not label or pid not in papers or row.get("evidence") != "fulltext":
            continue
        if pid not in sources:
            ref = papers[pid]["fulltext"]
            if file_identity(ref["path"]) != ref:
                raise ValueError("The full text changed after extraction")
            sources[pid] = workspace_path(ref["path"]).read_text(encoding="utf-8")
            title_formulas[pid] = set(formulas(papers[pid].get("title", "")))
        names = set(formulas(sources[pid][row["start"]:row["end"]])) & title_formulas[pid]
        if len(names) == 1:
            cells[next(iter(names)), label].add(pid)
    if len(cells) < 2:
        return None
    materials = Counter()
    mechanisms = Counter()
    for (material, mechanism), pids in cells.items():
        materials[material] += len(pids)
        mechanisms[mechanism] += len(pids)
    rows = [name for name, _ in materials.most_common(8)]
    cols = [name for name, _ in mechanisms.most_common(6)]
    counts = [[len(cells[m, k]) for k in cols] for m in rows]
    maximum = max(map(max, counts))
    fig, ax = plt.subplots(figsize=(6.6, max(1.3, .42 * len(rows) + .8)), layout="constrained")
    ax.imshow(counts, cmap="Blues", vmin=0, vmax=maximum, aspect="auto")
    ax.set_xticks(range(len(cols)), [fill(name, 16) for name in cols], fontsize=8)
    ax.set_yticks(range(len(rows)), rows, fontsize=9)
    ax.grid(False)
    for y, row in enumerate(counts):
        for x, count in enumerate(row):
            ax.text(x, y, str(count), ha="center", va="center", color="white" if count > maximum * .55 else "#223344")
    path = out_dir / "fig_mechanism_matrix.png"
    fig.savefig(path)
    plt.close(fig)
    cited = sorted(set().union(*(cells[m, k] for m in rows for k in cols)))
    return {"id": "fig_mechanism_matrix", "filename": path.name, "path": path.as_posix(), "section": "mechanisms",
            "caption": "Material and mechanism co-mentions. Counts are distinct cited studies with a formula in the title and a full-text passage mentioning that formula and mechanism. A zero denotes no matching passage.",
            "citations": [{"paper_id": pid} for pid in cited],
            "cells": [{"material": m, "mechanism": k, "paper_ids": sorted(cells[m, k])} for m in rows for k in cols if cells[m, k]]}


def _plot_benchmarks(plt, review, out_dir):
    from review_evidence import METHODS, only
    points = []
    benchmark_pids = set()
    manuscript = review.get("manuscript") or {}
    for row in manuscript.get("benchmarks") or []:
        t_val = _point_value(row.get("temperature_K"), "K")
        k_val = _point_value(row.get("kappa_L"), r"W\s*(?:/\s*\(?m[ ·/]?K\)?|m[−^-]*1\s*K[−^-]*1)")
        if t_val and k_val and t_val > 0 and k_val > 0:
            method_raw = str(row.get("method") or "").lower()
            kind = only(METHODS, method_raw).capitalize()
            if kind in ("Measured", "Calculated"):
                points.append((t_val, k_val, kind, _ascii_label(row.get("formula"), "Material")))
                benchmark_pids.update(c["paper_id"] for c in row.get("citations", []))
    for row in review.get("thermal_benchmarks") or []:
        t_val = row.get("temperature_K")
        k_val = row.get("conductivity_W_mK")
        if isinstance(t_val, (int, float)) and isinstance(k_val, (int, float)) and t_val > 0 and k_val > 0:
            kind = "Calculated" if row.get("evidence_type") == "calculated" else "Measured"
            points.append((float(t_val), float(k_val), kind, _ascii_label(row.get("formula"), "Material")))
            benchmark_pids.add(row["paper_id"])
    if len(points) < 2:
        return None

    fig, ax = plt.subplots(figsize=(6.4, 3.8))
    for idx, kind in enumerate(("Measured", "Calculated")):
        subset = [p for p in points if p[2] == kind]
        if not subset:
            continue
        ax.scatter(
            [p[0] for p in subset],
            [p[1] for p in subset],
            s=58,
            alpha=0.88,
            color=_PALETTE[idx],
            marker="o" if kind == "Measured" else "^",
            edgecolors="white",
            linewidths=0.6,
            label=f"{kind} (n={len(subset)})",
        )
    ks = [p[1] for p in points]
    if max(ks) / max(min(ks), 1e-9) >= 20:
        ax.set_yscale("log")
    for t_val, k_val, _, formula in points[:12]:
        ax.annotate(formula, (t_val, k_val), textcoords="offset points", xytext=(5, 4), fontsize=7.5, color="#333333")
    ax.set_xlabel("Temperature (K)")
    ax.set_ylabel("Lattice Thermal Conductivity, $\\kappa_L$ (W m$^{-1}$ K$^{-1}$)")
    ax.set_title("Quantitative Lattice Thermal Conductivity Landscape")
    ax.legend(loc="best", frameon=False, fontsize=9)

    path = out_dir / "fig_benchmarks.png"
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return {
        "id": "fig_benchmarks",
        "path": path.as_posix(),
        "filename": path.name,
        "section": "benchmarks",
        "caption": f"Reported lattice thermal conductivity ($\\kappa_L$) at the stated temperatures ({len(points)} point values). Symbols indicate the reported method.",
        "citations": [{"paper_id": pid} for pid in sorted(benchmark_pids)],
    }


def _plot_audit_screening(plt, review, out_dir):
    """Audit-only retrieval funnel figure (excluded from manuscript prose)."""
    papers = review.get("papers") or []
    if len(papers) < 2:
        return None
    coverage = review.get("search_coverage") or []
    raw_hits = sum(int(e.get("records") or 0) for e in coverage)
    dups = len(review.get("duplicates") or [])
    n = len(papers)
    full = sum("fulltext" in p for p in papers)
    ab = n - full
    identified = max(raw_hits, n + dups)

    stages = ["Records Identified", "After Deduplication", "Full-Text Verified", "Abstract / Metadata"]
    counts = [identified, n, full, ab]
    bar_colors = [_PALETTE[0], _PALETTE[3], _PALETTE[1], _PALETTE[2]]

    fig, ax = plt.subplots(figsize=(6.2, 3.0))
    y = list(range(len(stages)))[::-1]
    bars = ax.barh(y, counts, height=0.55, color=bar_colors)
    ax.set_yticks(y)
    ax.set_yticklabels(stages, fontsize=9)
    ax.set_xlabel("Number of Records")
    ax.set_title("Audit: Database Screening and Evidence Depth")
    ax.grid(axis="x", color="#e7e3da", linewidth=0.8)
    ax.grid(axis="y", visible=False)
    max_v = max(counts) or 1
    ax.set_xlim(0, max_v * 1.18)
    for bar, val in zip(bars, counts):
        ax.text(val + max_v * 0.02, bar.get_y() + bar.get_height() / 2, str(val), va="center", fontsize=8.5, fontweight="600")

    path = out_dir / "fig_screening_summary.png"
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return {
        "id": "fig_screening_summary",
        "path": path.as_posix(),
        "filename": path.name,
        "audit_only": True,
        "section": "audit",
        "caption": f"Database screening audit: {identified} identified, {n} deduplicated, {full} full-text, {ab} abstract/metadata.",
    }


def generate_figures(review, out_dir, *, include_audit=False):
    """Generate all-English scientific figures for the manuscript (and audit funnel only for audit reports)."""
    try:
        plt = _setup_matplotlib()
    except ImportError:
        return [], [{"missing": "matplotlib"}]
    fig_dir = Path(out_dir) / "figures"
    fig_dir.mkdir(parents=True, exist_ok=True)
    scientific = review
    manuscript = review.get("manuscript") or {}
    if manuscript.get("sections"):
        from review_evidence import manuscript_citations
        papers = {p["paper_id"]: p for p in review["papers"]}
        cited = {pid for pid, _ in manuscript_citations(manuscript, papers)}
        scientific = {**review, **{key: [row for row in review.get(key, []) if row["paper_id"] in cited]
                                   for key in ("papers", "mechanisms", "synthesis", "thermal_benchmarks")}}
    builders = [
        lambda: _plot_taxonomy(plt, scientific, fig_dir),
        lambda: _plot_benchmarks(plt, scientific, fig_dir),
        lambda: _plot_mechanism_matrix(plt, scientific, fig_dir),
    ]
    if include_audit:
        builders.append(lambda: _plot_audit_screening(plt, review, fig_dir))
        builders.append(lambda: _plot_timeline(plt, review.get("papers") or [], fig_dir))
    generated, errors = [], []
    for builder in builders:
        try:
            meta = builder()
            if meta:
                meta["rel_path"] = f"figures/{meta['filename']}"
                meta["identity"] = file_identity(Path(meta["path"]))
                generated.append(meta)
        except (OSError, ValueError, RuntimeError) as exc:
            errors.append({"format": "figures", "reason": str(exc)})
    return generated, errors


def run():
    parser = output_parser(__doc__)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--notes", type=Path)
    parser.add_argument("--include-audit", action="store_true")
    args = parser.parse_args()
    ev = read_json(workspace_path(args.evidence))
    if args.notes:
        from review_evidence import reviewed_manuscript, reviewed_notes
        ev["manuscript"] = reviewed_manuscript(workspace_path(args.notes), ev["papers"])
        ev["notes"] = reviewed_notes(workspace_path(args.notes), ev["papers"])
    figures, errors = generate_figures(ev, args.out_dir, include_audit=args.include_audit)
    manifest = {"status": "partial" if errors else "completed", "figures": figures, "errors": errors}
    write_json(Path(args.out_dir) / "figures_manifest.json", manifest)
    return manifest


if __name__ == "__main__":
    raise SystemExit(execute(run))
