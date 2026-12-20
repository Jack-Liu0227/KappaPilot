"""Shared lattice conductivity objective contract. No model or workspace dependencies."""
from decimal import Decimal
import math
import re

PROPERTY = "lattice_thermal_conductivity"
UNIT = "W/(m K)"
NUMBER = r"(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?"
DIRECTIONS = {"minimize", "maximize"}
BOUNDS = {"upper_bound": "max", "lower_bound": "min"}


def finite(value, *, positive=False):
    try:
        return (type(value) in (int, float) and math.isfinite(value)
                and (not positive or value > 0))
    except OverflowError:
        return False


def parse_target(text, temperature=300):
    """Parse only an explicit target, never arbitrary numbers in a research question."""
    if not isinstance(text, str):
        raise ValueError("Expected a target expression")
    raw = text.strip().lower().replace("≤", "<=").replace("≥", ">=")
    raw = re.sub(r"\s+", " ", raw)
    suffix = re.search(rf"\s*(?:at\s*|@\s*)?({NUMBER})\s*k$", raw)
    if suffix:
        if float(suffix[1]) != temperature:
            raise ValueError("The target temperature differs from the requested temperature")
        raw = raw[:suffix.start()].rstrip()
    raw = re.sub(r"\s*w\s*(?:/\s*\(?m[ ·]*k\)?|m[-−]1 k[-−]1)$", "", raw).strip()
    raw = re.sub(r"(?:lattice (?:thermal )?conductivity|κ[_ ]?l|kappa[_ ]?l|晶格热导率)", "", raw).strip()
    raw = re.sub(r"^(?:low(?: kappa)?|最低|最小化|低)(?=\s|[<>]|$)", "minimize", raw)
    raw = re.sub(r"^(?:high(?: kappa)?|最高|最大化|高)(?=\s|[<>]|$)", "maximize", raw)
    match = re.fullmatch(rf"(minimize|maximize)?\s*(?:(<=|>=)\s*({NUMBER}))?", raw)
    if match and any(match.groups()):
        direction, op, bound = match.groups()
        if not op:
            return {"kind": direction}
        kind = "upper_bound" if op == "<=" else "lower_bound"
        return ({"kind": direction, BOUNDS[kind]: float(bound)} if direction
                else {"kind": kind, "value": float(bound)})
    match = re.fullmatch(rf"({NUMBER})\s*(?:\.\.|to|-|–|至)\s*({NUMBER})", raw)
    if match:
        return {"kind": "range", "min": float(match[1]), "max": float(match[2])}
    match = re.fullmatch(rf"(?:nearest|=)?\s*({NUMBER})(?:\s*(?:±|\+/-)\s*({NUMBER}))?", raw)
    if match:
        result = {"kind": "point", "value": float(match[1])}
        if match[2] is not None:
            result["tolerance"] = float(match[2])
        return result
    raise ValueError("Use minimize, maximize, <= 1, >= 100, 1..3, 5 +/- 0.1, or maximize >= 100 in W/(m K)")


def target_spec(manifest, *, transport=False):
    if manifest.get("unit", UNIT) not in {UNIT, "W/(m·K)", "W/m/K"}:
        raise ValueError("Normalize the target to W/(m K) before screening")
    temperature = manifest.get("temperature_K", 300)
    if not finite(temperature, positive=True) or (not transport and temperature != 300):
        raise ValueError("AI4Kappa screening requires 300 K, transport requires a positive temperature")
    if manifest.get("property", PROPERTY) != PROPERTY:
        raise ValueError("Only lattice thermal conductivity can be ranked by this method")
    obj = manifest.get("target")
    if isinstance(obj, str):
        obj = parse_target(obj, temperature)
    if not isinstance(obj, dict) or not isinstance(obj.get("kind"), str):
        raise ValueError("Supply an explicit lattice conductivity target")
    kind = obj["kind"]
    if kind in DIRECTIONS or kind == "range":
        lo, hi = obj.get("min", 0), obj.get("max")
        if (obj.keys() <= {"kind", "min", "max"} and finite(lo) and lo >= 0
                and ("max" not in obj or (finite(hi, positive=True) and hi >= lo))
                and (kind != "range" or ({"min", "max"} <= obj.keys() and hi > lo))):
            return obj
    if kind in BOUNDS and obj.keys() == {"kind", "value"} and finite(obj["value"], positive=True):
        return obj
    if kind == "point" and obj.keys() <= {"kind", "value", "tolerance"}:
        tol = obj.get("tolerance", 0)
        if finite(obj.get("value"), positive=True) and finite(tol) and tol >= 0:
            return obj
    raise ValueError("Invalid conductivity objective, bounds or tolerance")


def bounds(target):
    kind = target["kind"]
    if kind in BOUNDS:
        return (target["value"], None) if kind == "lower_bound" else (None, target["value"])
    return target.get("min"), target.get("max")


def assessment(target, value):
    """Return distance, match label and eligibility. Unbounded extrema have no target distance."""
    if not finite(value, positive=True):
        raise ValueError("Conductivity must be positive and finite")
    if target["kind"] == "point":
        # Inclusive decimal boundaries such as 1.1 +/- 0.1 must admit 1.2.
        delta = abs(Decimal(str(value)) - Decimal(str(target["value"])))
        if "tolerance" not in target:
            return float(delta), "nearest_prediction", True
        within = delta <= Decimal(str(target["tolerance"]))
        return float(delta), "within_tolerance" if within else "outside_tolerance", within
    lo, hi = bounds(target)
    if lo is None and hi is None:
        return None, "ranked_only", True
    gap = max(0, lo - value if lo is not None else 0, value - hi if hi is not None else 0)
    return gap, "predicted_in_range" if gap == 0 else "predicted_outside_range", gap == 0


def rank_key(target, value):
    """Compare feasible candidates first, then optimize in the requested direction."""
    distance, _, eligible = assessment(target, value)
    kind = target["kind"]
    score = value if kind == "minimize" else -value if kind == "maximize" else distance
    return not eligible, score


def describe(target, chinese=False):
    kind = target["kind"]
    if kind == "point":
        return str(target["value"]) + (f" ± {target['tolerance']}" if "tolerance" in target else "")
    lo, hi = bounds(target)
    label = []
    if kind in DIRECTIONS:
        label.append(({"minimize": "最小化", "maximize": "最大化"}[kind]) if chinese else kind)
    if lo is not None:
        label.append(f"≥ {lo}")
    if hi is not None:
        label.append(f"≤ {hi}")
    return " ".join(label)
