"""Constrained ranking with a deterministic, unweighted Pareto front."""
import math


def run(ctx):
    rows, params = ctx.rows(), ctx.inputs
    objectives, bounds, ident = params["objectives"], params["constraints"], params["idColumn"]
    if not isinstance(objectives, dict) or not objectives or set(objectives.values()) - {"min", "max"}:
        raise ValueError('Use a nonempty mapping from columns to "min" or "max"')
    if not isinstance(bounds, dict) or not set(objectives).union(bounds, [ident]) <= rows[0].keys():
        raise ValueError("Missing objective, ID or constraint column")
    if {"feasible", "pareto"} & rows[0].keys():
        raise ValueError("Rename reserved result fields feasible and pareto")
    if len({r[ident].strip() for r in rows if r[ident].strip()}) != len(rows):
        raise ValueError("Candidate identifiers must be present and unique")
    for limits in bounds.values():
        if (not isinstance(limits, list) or len(limits) != 2 or
                any(x is not None and (type(x) not in (float, int) or not math.isfinite(x)) for x in limits)
                or None not in limits and limits[0] > limits[1]):
            raise ValueError("Each constraint requires [lower, upper], with null for open bounds")
    def evaluate(row):
        numbers = {k: float(row[k]) for k in set(objectives) | set(bounds)}
        if not all(map(math.isfinite, numbers.values())):
            raise ValueError("All criteria must be finite")
        valid = all((lo is None or numbers[k] >= lo) and (hi is None or numbers[k] <= hi) for k,(lo,hi) in bounds.items())
        score = tuple(numbers[k] if v=="min" else -numbers[k] for k,v in objectives.items())
        return valid, score, row
    candidates = sorted(map(evaluate, rows), key=lambda item: (not item[0], item[1], item[2][ident]))
    frontier, records, selected = [], [], []
    for valid, score, row in candidates:
        # A later lexicographic point cannot dominate an earlier one.
        keep = valid and not any(other != score and all(a <= b for a, b in zip(other,score)) for other in frontier)
        if keep:
            if not frontier or frontier[-1] != score:
                frontier.append(score)
            selected.append(row)
        records.append(dict(row, feasible=valid, pareto=keep))
    ctx.csv("ranking.csv", list(records[0]), records)
    ctx.csv("front.csv", list(rows[0]), selected)
    return {"status": "completed" if selected else "partial",
            "summary": f"# Constrained screening\n\n{len(selected)} nondominated of {len(rows)} candidates. "
                       "Bounds are inclusive. Display order is lexicographic within feasibility groups.",
            "limitations": [] if selected else ["No feasible candidate. Do not schedule experiments."]}
