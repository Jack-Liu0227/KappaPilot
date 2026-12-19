"""Small, deterministic residual Gaussian process. Never overwrites the original predictor."""
from collections import defaultdict
import math
import statistics

from material_scope import composition
from thermal_target import assessment, bounds

# Fixed priors in natural-log space. No calibration or coverage guarantee is implied.
MODEL = {"name": "log_residual_gp_v1", "signal_sd": 0.5, "composition_length": 0.5,
         "log_prediction_length": 1.0, "noise_floor": 0.01, "unknown_noise": 0.25}


def group_measurements(history):
    groups = defaultdict(list)
    for row in history:
        if row["status"] == "measured":
            groups[row["structure_sha256"]].append(row)
    estimates = []
    for key, observations in sorted(groups.items()):
        first = observations[0]
        values = [o["value_W_mK"] for o in observations]
        mean = statistics.mean(values)
        n = len(values)
        errors = [o["uncertainty_W_mK"] for o in observations]
        scatter = statistics.stdev(values) / math.sqrt(n) if n > 1 else 0
        reported = math.hypot(*errors) / n if None not in errors else None
        uncertainty = max(scatter, reported) if reported is not None else None
        noise = max(MODEL["noise_floor"], scatter / mean,
                    reported / mean if reported is not None else MODEL["unknown_noise"])
        if not math.isfinite(noise * noise):
            raise ValueError("Nonfinite measurement uncertainty")
        estimates.append({"structure_sha256": key, "formula": first["formula"],
                          "baseline_W_mK": first["baseline_W_mK"], "count": n, "mean_W_mK": mean,
                          "uncertainty_W_mK": uncertainty, "log_noise": noise,
                          "sample_ids": [o["sample_id"] for o in observations]})
    return estimates


def features(row):
    amounts = {e: float(f) for e, f in composition(row["formula"]).items()}
    return amounts, math.log(row["baseline_W_mK"])


def kernel(left, right):
    a, x = left
    b, y = right
    distance = sum((a.get(e, 0) - b.get(e, 0)) ** 2 for e in sorted(a.keys() | b.keys()))
    squared = distance / MODEL["composition_length"]**2 + ((x - y) / MODEL["log_prediction_length"])**2
    return MODEL["signal_sd"]**2 * math.exp(-0.5 * squared)


def dot(a, b):
    return math.fsum(x * y for x, y in zip(a, b, strict=True))


def project(factor, vector):
    result = []
    for row, value in zip(factor, vector):
        result.append((value - dot(row[:-1], result)) / row[-1])
    return result


def fit(training):
    # Append one row of the Cholesky factor per independent structure.
    inputs, factor, residuals = [], [], []
    for row in training:
        point = features(row)
        lower = project(factor, [kernel(point, other) for other in inputs])
        variance = max(0.0, kernel(point, point) - dot(lower, lower))
        factor.append(lower + [math.sqrt(variance + row["log_noise"]**2)])
        inputs.append(point)
        residuals.append(math.log(row["mean_W_mK"]) - point[1])
    whitened = project(factor, residuals)

    def predict(point):
        weights = project(factor, [kernel(point, other) for other in inputs])
        corrected = point[1] + dot(weights, whitened)
        variance = max(0.0, kernel(point, point) - dot(weights, weights))
        return corrected, variance, weights

    return predict


def utility(target, log_value):
    kind = target["kind"]
    if kind == "maximize":
        return log_value
    if kind == "minimize":
        return -log_value
    if kind == "point":
        return -abs(log_value - math.log(target["value"]))
    # A pure constraint has no directional preference inside its feasible region.
    return 0.0


def choose(pool, training, attempted, target, batch_size, exploration):
    """Rank a verified pool and reduce redundant exploration within each proposed batch."""
    predict = fit(training)
    predictions, possible = [], []
    for row in pool:
        point = features(row)
        corrected, variance, weights = predict(point)
        baseline = row["baseline_W_mK"]
        value = baseline if corrected == point[1] else math.exp(corrected)
        reason = "available"
        if row["structure_sha256"] in attempted:
            reason = "already_attempted"
        elif not assessment(target, value)[2]:
            reason = "updated_estimate_outside_target"
        pred = {**row, "updated_W_mK": value, "log_sd": math.sqrt(variance), "decision": reason,
                "utility": utility(target, corrected)}
        predictions.append(pred)
        if reason == "available":
            possible.append((pred, point, weights, []))

    chosen = []
    for _ in range(min(batch_size, len(possible))):
        for item, point, weights, projected in possible:
            remaining = max(0, item["log_sd"]**2 - dot(projected, projected))
            item["batch_log_sd"] = math.sqrt(remaining)
            item["score"] = item["utility"] + exploration * item["batch_log_sd"]
        possible.sort(key=lambda x: (-x[0]["score"], x[0]["candidate_id"]))
        best, anchor, weights, projected = possible.pop(0)
        best.update(decision="proposed", batch_rank=len(chosen) + 1)
        chosen.append(best)
        # Conditional variance only. An unmeasured proposal never supplies a training label.
        diagonal = math.hypot(best["batch_log_sd"], MODEL["noise_floor"])
        for row, point, other_weights, prior in possible:
            covariance = kernel(anchor, point) - dot(weights, other_weights)
            prior.append((covariance - dot(projected, prior)) / diagonal)
    return predictions, chosen


def outcome(target, value, uncertainty):
    if target["kind"] == "point":
        if "tolerance" not in target:
            return "comparison_only"
        low, high = target["value"] - target["tolerance"], target["value"] + target["tolerance"]
    else:
        low, high = bounds(target)
    if low is None and high is None:
        return "comparison_only"
    if uncertainty is None:
        return "uncertainty_missing"
    lower, upper = value - uncertainty, value + uncertainty
    if (low is not None and upper < low) or (high is not None and lower > high):
        return "outside"
    if (low is not None and lower < low) or (high is not None and upper > high):
        return "boundary_overlap"
    return "inside"
