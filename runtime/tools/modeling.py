"""Small, inspectable numeric baselines using the standard library."""
import csv
import math
import random
import statistics as st


def number(value):
    x = float(value)
    if not math.isfinite(x):
        raise ValueError("Nonfinite numeric input")
    return x


def solve(matrix, vector):
    rows = [list(row) + [b] for row, b in zip(matrix, vector, strict=True)]
    for col in range(len(rows)):
        pivot = max(range(col, len(rows)), key=lambda i: abs(rows[i][col]))
        if abs(rows[pivot][col]) < 1e-12:
            raise ValueError("Singular design. Increase the ridge penalty.")
        rows[col], rows[pivot] = rows[pivot], rows[col]
        rows[col] = [v / rows[col][col] for v in rows[col]]
        for i in range(len(rows)):
            if i != col:
                rows[i] = [v - rows[i][col] * x for v, x in zip(rows[i], rows[col])]
    return [r[-1] for r in rows]


def fit(rows, features, target, penalty):
    columns = [[number(row[f]) for row in rows] for f in features]
    means = [st.fmean(col) for col in columns]
    scales = [st.pstdev(col) or 1.0 for col in columns]
    z = [[(v - mu) / sd for v in col] for col, mu, sd in zip(columns, means, scales)]
    y = [number(row[target]) for row in rows]
    avg = st.fmean(y)
    gram = [[sum(a*b for a, b in zip(u, v)) + (penalty if i == j else 0)
             for i, u in enumerate(z)] for j, v in enumerate(z)]
    coef = solve(gram, [sum(a*(b-avg) for a, b in zip(col, y)) for col in z])
    weights = [w / sd for w, sd in zip(coef, scales)]
    return {"weights": dict(zip(features, weights)), "intercept": avg-sum(w*m for w, m in zip(weights, means))}


def predict(model, row):
    return number(model["intercept"] + sum(w*number(row[k]) for k, w in model["weights"].items()))


def run(ctx):
    from itertools import combinations
    rows = ctx.rows()
    values = ctx.inputs
    task = ctx.tool["id"]
    if task == "core.predict":
        model = ctx.load("model")
        if model["schemaVersion"] != 1 or model["method"] != "ridge" or not model["weights"]:
            raise ValueError("Expected a version 1 ridge model")
        if {"prediction", "prediction_unit"} & set(rows[0]):
            raise ValueError("Rename existing prediction columns before predicting")
        records = [{**r, "prediction": predict(model, r), "prediction_unit": model["unit"]} for r in rows]
        ctx.csv("predictions.csv", list(records[0]), records)
        ctx.save("predictions.json", {"schemaVersion": 1, "model": ctx.track(ctx.file(values["model"])),
            "table": ctx.track(ctx.file(values["table"])), "predictions": [
                {"type": "Prediction", "row": i+2, "property": model["target"], "unit": model["unit"],
                 "value": row["prediction"], "uncertainty": None} for i, row in enumerate(records)]})
        return {"summary": f"# {model['target']}\n\n{len(rows)} model predictions in {model['unit']}.",
                "limitations": ["Point predictions only. No calibrated uncertainty or extrapolation guarantee."]}
    if task == "core.fit":
        fields = [f.strip() for f in values["features"].split(",")]
        target, penalty = values["target"], values["penalty"]
        if (len(rows) < 5 or not 1 <= len(fields) <= 100 or target in fields or len(fields) != len(set(fields))
                or penalty < 0 or any(f not in rows[0] for f in fields+[target])):
            raise ValueError("Use at least five rows, distinct features, a separate target and a nonnegative penalty")
        indices = list(range(len(rows)))
        random.Random(42).shuffle(indices)
        test = indices[:max(1, len(rows)//5)]
        train = indices[len(test):]
        fitted = fit([rows[i] for i in train], fields, target, penalty)
        validation = [{"row": i+2, "observed": number(rows[i][target]), "predicted": predict(fitted, rows[i])} for i in test]
        mae = st.fmean(abs(r["observed"]-r["predicted"]) for r in validation)
        ctx.csv("validation.csv", list(validation[0]), validation)
        ctx.save("model.json", {"schemaVersion": 1, "method": "ridge", "target": target, "unit": values["unit"],
                               "penalty": penalty, "seed": 42, "holdoutMAE": mae, "trainCount": len(train),
                               "validationCount": len(test), "refitCount": len(rows), **fit(rows, fields, target, penalty)})
        return {"summary": f"# Ridge regression\n\nHoldout MAE {mae:.6g} {values['unit']} on {len(test)} rows. "
                           f"Refit on all {len(rows)} rows after scoring.",
                "limitations": ["Single random split. Review group or time dependence before using this baseline."]}
    summary, numeric = [], {}
    for name in rows[0]:
        present = [r[name] for r in rows if r[name].strip()]
        record = {"column": name, "missing": len(rows)-len(present), "distinct": len(set(present)),
                  "kind": "text" if present else "empty", "mean": "", "min": "", "max": ""}
        if present:
            try:
                col = [number(v) for v in present]
            except ValueError:
                pass
            else:
                numeric[name] = col
                record.update(kind="numeric", mean=st.fmean(col), min=min(col), max=max(col))
        summary.append(record)
    if task == "core.profile":
        ctx.save("profile.json", {"rows": len(rows), "columns": summary})
        ctx.csv("summary.csv", list(summary[0]), summary)
        return {"summary": f"# Data profile\n\n{len(rows)} rows, {len(summary)} columns, {len(numeric)} numeric. "
                           f"{sum(r['missing'] for r in summary)} missing cells."}
    pairs = []
    for x, y in combinations(numeric, 2):
        valid = [(number(r[x]), number(r[y])) for r in rows if r[x].strip() and r[y].strip()]
        try:
            score = st.correlation(*zip(*valid)) if len(valid) >= 2 else None
        except st.StatisticsError:
            score = None
        pairs.append({"x": x, "y": y, "pairs": len(valid), "pearson": score})
    if not pairs:
        raise ValueError("At least two numeric columns are required")
    ctx.csv("correlations.csv", list(pairs[0]), pairs)
    return {"summary": f"# Pearson correlations\n\n{len(pairs)} pairs. Pairwise missing values excluded. "
                       "Undefined correlations are blank."}
