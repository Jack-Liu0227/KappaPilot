"""Audit an explicitly synthetic exercise, without creating a trainable experimental round."""
import csv
import math
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "thermal-evaluation/modules/thermal-screening/scripts"))
from common import file_identity, read_json, workspace_path, write_csv, write_json


def practice(sheet, pool, out):
    source = read_json(pool)
    if source.get("data_origin") != "synthetic_demo" or source.get("unit") != "W/(m K)":
        raise ValueError("The practice workflow accepts only a labeled teaching pool")
    predictions = {item["id"]: float(item["prediction"]) for item in source["candidates"]}
    rows = []
    with workspace_path(sheet).open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            prior = predictions[row["candidate_id"]]
            if not math.isfinite(prior) or float(row["temperature_K"]) != source["temperature_K"]:
                raise ValueError("Practice row does not match its prediction")
            if row["status"] == "measured":
                value = float(row["value_W_mK"])
                if not math.isfinite(value) or value <= 0:
                    raise ValueError("Expected a finite positive teaching value")
                residual = value - prior
            elif row["status"] in ("excluded", "failed") and row["reason"].strip() and not row["value_W_mK"]:
                residual = None
            else:
                raise ValueError("A failed or excluded teaching trial requires a reason, not a value")
            rows.append({**row, "prior_W_mK": prior, "residual_W_mK": residual, "data_origin": "synthetic_demo"})
    if not rows:
        raise ValueError("Empty practice sheet")
    target = workspace_path(out, output=True)
    table = write_csv(target / "practice-comparison.csv", rows, list(rows[0]))
    receipt = {"status": "completed", "mode": "practice_only", "data_origin": "synthetic_demo", "inputs": [file_identity(sheet), file_identity(pool)],
               "observations": len(rows), "comparison": file_identity(table), "experiment_recommendations": [], "training_allowed": False}
    write_json(target / "practice-receipt.json", receipt)
    return receipt
