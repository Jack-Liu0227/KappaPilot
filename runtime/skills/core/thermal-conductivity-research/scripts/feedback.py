"""Advance one explicit experiment round using original predictions and immutable lab records."""
import argparse
import json
import math
from pathlib import Path
import statistics
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "thermal-evaluation/modules/thermal-screening/scripts"))
from common import file_identity, read_json, redact, workspace_path, write_json, write_text
from feedback_data import LOCKED, candidate, check_source, pool, read_sheet, spreadsheet, template
from feedback_model import MODEL, choose, group_measurements, outcome
from literature_design import verified_review
from thermal_target import describe, rank_key
from thermal_workflow import plan_input


def load_pool(links):
    for ref in links.values():
        check_source(ref)
    current = pool(links["screening"]["path"], links.get("phonons", {}).get("path"))
    if current[0] != links:
        raise ValueError("The checked screening inputs have changed")
    return current


def history(path):
    rounds, visited, validated = [], set(), {}
    parent = file_identity(path) if path else None
    link = parent
    while link:
        source = check_source(link)
        if source in visited or source.name != "round.json":
            raise ValueError("Expected a linear chain of round.json files")
        visited.add(source)
        item = read_json(source)
        receipt = read_json(source.with_name("round_receipt.json"))
        if receipt["round_file"] != link or item["schema_version"] != 1 or item["model"] != MODEL:
            raise ValueError("Round identity or model version changed")
        for ref in item["artifacts"].values():
            check_source(ref)
        if item["measurement_sheet"]:
            check_source(item["measurement_sheet"])
        elif item["observations"] or item["mode"] != "selection_only":
            raise ValueError("Missing measurement sheet for an observed round")
        for observation in item["observations"]:
            check_source(observation["evidence"])
        for links in (item["pool"], item["next_pool"]):
            key = json.dumps(links, sort_keys=True)
            if key not in validated:
                validated[key] = load_pool(links)[1]
            if item["context"] != validated[key]:
                raise ValueError("Experiment scope or model changed between rounds")
        rounds.append(item)
        link = item["parent"]
    rounds.reverse()
    for i, item in enumerate(rounds):
        if item["round"] != i + 1 or (i and item["pool"] != rounds[i-1]["next_pool"]):
            raise ValueError("Broken round sequence")
    return parent, rounds


def metric_row(number, records, training, target, selected):
    measured = [r for r in records if r["status"] == "measured"]
    best = min(training, key=lambda r: rank_key(target, r["mean_W_mK"]), default=None)
    return {"round": number, "samples": len(measured), "failed": sum(r["status"] == "failed" for r in records),
            "excluded": sum(r["status"] == "excluded" for r in records), "training_structures": len(training),
            "baseline_mae_W_mK": statistics.mean(abs(r["value_W_mK"] - r["baseline_W_mK"])
                                                  for r in measured) if measured else None,
            "prior_mae_W_mK": statistics.mean(abs(r["residual_W_mK"]) for r in measured) if measured else None,
            "prior_bias_W_mK": statistics.mean(r["residual_W_mK"] for r in measured) if measured else None,
            "best_formula": best["formula"] if best else None, "best_mean_W_mK": best["mean_W_mK"] if best else None,
            "best_status": outcome(target, best["mean_W_mK"], best["uncertainty_W_mK"]) if best else None,
            "proposed": len(selected)}


def report(item, metrics, zh):
    def tr(en, cn):
        return cn if zh else en

    def show(value):
        return f"{value:.5g}" if value is not None else "—"

    context = item["context"]
    lines = [tr("# Experimental feedback", "# 实验反馈与下一轮选样") + f" · {item['round']}", "",
             f"{describe(context['target'], zh)} W/(m K) · {context['temperature_K']:g} K · {context['ranking_method']}",
             "", tr("## Round history", "## 多轮实验记录"), "",
             tr("| Round | Measured | Failed | Excluded | Baseline MAE | Prior MAE | Best mean | Next batch |",
                "| 轮次 | 实测 | 失败 | 排除 | 原模型 MAE | 回填前 MAE | 历史最优均值 | 下轮样品数 |"),
             "|---|---|---|---|---|---|---|---|"]
    for m in metrics:
        values = [m[k] for k in ("round", "samples", "failed", "excluded", "baseline_mae_W_mK",
                                 "prior_mae_W_mK", "best_mean_W_mK", "proposed")]
        lines.append("| " + " | ".join(show(v) for v in values) + " |")
    lines.extend(["", tr("MAE uses individual samples and predictions frozen before measurement. "
                         "The best mean groups specimens by relaxed structure. Units are W/(m K).",
                         "按独立样品计算回填前的预测误差，按弛豫结构汇总历史最优均值。单位为 W/(m K)。"),
                  "", tr("## Proposed experiments", "## 建议实验"), ""])
    for p in item["selected"]:
        lines.append(f"- {p['batch_rank']}. {p['formula']} · {p['candidate_id']} · "
                     + tr("baseline ", "原始预测 ") + show(p["baseline_W_mK"])
                     + tr(", updated ", "，更新预测 ") + show(p["updated_W_mK"])
                     + tr(", log-scale SD ", "，对数标准差 ") + show(p["log_sd"]))
    if not item["selected"]:
        lines.append(tr("No eligible untested structures remain within the updated target. Screen a fresh pool.",
                        "当前没有满足更新目标且尚未尝试的结构。请筛选新的候选池。"))
    if item["mode"] == "selection_only":
        lines.extend(["", tr("Selection only. The exhausted pool was replaced without adding training labels.",
                             "仅补充候选池并重新选样，本轮没有增加训练数据。")])
    if not item["training"]:
        lines.extend(["", tr("No usable measurements. The prior is unchanged.",
                             "没有可用实测值，保留原始预测。")])
    lines.extend(["", tr("## Interpretation", "## 如何解读"), "",
                  tr("A fixed Gaussian process learns log measurement-to-prediction ratios. The score balances "
                     "the updated objective with exploration. Uncertainty is a model estimate with no coverage guarantee. "
                     "Inspect boundary overlaps, missing uncertainty and laboratory records before acting. "
                     "Failed and excluded trials receive no numerical label. Every proposed experiment remains unexecuted.",
                     "使用固定核高斯过程拟合实测值与原预测之比的对数。选样兼顾目标表现和探索价值。"
                     "模型不确定度未经覆盖率校准。请复核跨越阈值和缺少不确定度的记录及实验原始文件。"
                     "失败和排除项不参与数值拟合。所有建议实验均未执行。"),
                  "", "history.csv · metrics.csv · predictions.csv · experiment_matrix.json · next_measurements.csv"])
    return "\n".join(lines) + "\n"


def publish(folder, item, previous, observations, next_checked, next_rows, language):
    receipts = {}

    def save(path):
        receipts[path.name] = file_identity(path)

    selected = item["selected"]
    rows = {r["candidate_id"]: r for r in next_rows}
    review = verified_review(next_checked["review"]) if next_checked.get("review") else None
    plans = []
    for pred in selected:
        plan = plan_input(rows[pred["candidate_id"]], next_checked, review)
        plan.update(feedback_round=item["round"], selection=pred, orientation=item["orientation"])
        plans.append(plan)
    matrix = {"schema_version": 1, "run_id": next_checked.get("run_id"), "round": item["round"] + 1,
              "status": "unexecuted" if plans else "no_candidates", "target": item["context"]["target"],
              "screening": item["next_pool"]["screening"], "review": next_checked.get("review"), "plans": plans}
    save(write_json(folder / "experiment_matrix.json", matrix))
    save(template(folder / "next_measurements.csv", item["next_inputs"], item["orientation"]))
    columns = LOCKED + ["status", "sample_id", "orientation", "method", "value_W_mK", "uncertainty_W_mK",
                        "residual_W_mK", "assessment", "reason", "evidence"]
    save(spreadsheet(folder / "history.csv", observations, columns))
    save(spreadsheet(folder / "predictions.csv", item["predictions"],
                     LOCKED + ["updated_W_mK", "log_sd", "utility", "batch_log_sd", "score", "decision", "batch_rank"]))
    metrics = [r["metrics"] for r in previous] + [item["metrics"]]
    save(spreadsheet(folder / "metrics.csv", metrics, list(item["metrics"])))
    save(write_text(folder / "feedback_report.md", report(item, metrics, language == "zh")))
    item["artifacts"] = receipts
    ref = file_identity(write_json(folder / "round.json", item))
    result = {"status": "completed", "round": item["round"], "round_file": ref,
              "selection_status": "proposed" if plans else "no_candidates",
              "model_updated": bool(item["metrics"]["samples"]), "metrics": item["metrics"], "outputs": receipts}
    write_json(folder / "round_receipt.json", result)
    return result


def advance(args, folder):
    parent, previous = history(args.previous)
    number = len(previous) + 1
    if previous:
        last = previous[-1]
        links, context, checked, rows = load_pool(last["next_pool"])
        for key in ("screening", "phonons"):
            path = getattr(args, key)
            if path and file_identity(path) != links.get(key):
                raise ValueError("Use the previous round's selected pool for measurement intake")
        expected = last["next_inputs"]
    else:
        if not args.screening:
            raise ValueError("Supply a screening.json for the first round")
        links, context, checked, rows = pool(args.screening, args.phonons)
        expected = [candidate(r, number, links["screening"], context["temperature_K"]) for r in rows]
    earlier = [obs for r in previous for obs in r["observations"]]
    if args.measurements:
        sheet, records = read_sheet(args.measurements, expected, earlier, context["target"])
    elif previous and not expected and args.next_screening:
        # An exhausted pool can be replenished later without fabricating an experiment.
        sheet, records = None, []
    else:
        raise ValueError("Supply a filled measurement sheet for the pending experiments")
    all_obs = earlier + records
    next_links, next_checked, next_rows = links, checked, rows
    if args.next_screening:
        next_links, next_context, next_checked, next_rows = pool(args.next_screening, args.next_phonons)
        if not records and next_links["screening"] == links["screening"]:
            raise ValueError("Supply a new screening result to replenish the pool")
        if context != next_context:
            raise ValueError("The new pool must match the material scope, model, thermal objective and temperature")
    elif args.next_phonons:
        raise ValueError("Provide the next screening with its phonons")
    training = group_measurements(all_obs)
    attempted = {row["structure_sha256"] for row in all_obs}
    candidates = [candidate(row, number + 1, next_links["screening"], context["temperature_K"])
                  for row in next_rows]
    predictions, selected = choose(candidates, training, attempted, context["target"], args.batch_size, args.exploration)
    next_inputs = [{**{k: p[k] for k in LOCKED}, "prior_W_mK": p["updated_W_mK"]} for p in selected]
    orientation = next((r["orientation"] for r in all_obs if r["status"] == "measured"), "")
    result = {"schema_version": 1, "round": number, "parent": parent, "context": context,
              "mode": "feedback" if records else "selection_only",
              "pool": links, "measurement_sheet": sheet, "observations": records, "orientation": orientation,
              "model": MODEL, "training": training, "batch_size": args.batch_size, "exploration": args.exploration,
              "next_pool": next_links, "predictions": predictions, "selected": selected, "next_inputs": next_inputs,
              "metrics": metric_row(number, records, training, context["target"], selected)}
    return publish(folder, result, previous, all_obs, next_checked, next_rows, args.language)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("operation", choices=("prepare-feedback", "advance-round"))
    parser.add_argument("--screening", type=Path)
    parser.add_argument("--phonons", type=Path)
    parser.add_argument("--measurements", type=Path)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--next-screening", type=Path)
    parser.add_argument("--next-phonons", type=Path)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--exploration", type=float, default=1.0)
    parser.add_argument("--language", choices=("en", "zh"), default="zh")
    parser.add_argument("--out-dir", required=True, type=Path)
    args = parser.parse_args()
    if not 1 <= args.batch_size <= 20 or not math.isfinite(args.exploration) or args.exploration < 0:
        raise ValueError("Use a batch size from 1 to 20 and a finite, nonnegative exploration weight")
    folder = workspace_path(args.out_dir, output=True)
    if args.operation == "prepare-feedback":
        if not args.screening or args.previous or args.measurements or args.next_screening or args.next_phonons:
            raise ValueError("Use prepare-feedback with a screening and optional phonon index")
        links, context, _, rows = pool(args.screening, args.phonons)
        prepared = [candidate(row, 1, links["screening"], context["temperature_K"]) for row in rows]
        path = folder / "measurements_template.csv"
        if path.exists():
            raise ValueError("Use a new output directory for the measurement template")
        return {"status": "completed", "template": file_identity(template(path, prepared)), "eligible": len(rows)}
    folder.mkdir(parents=True, exist_ok=True)
    lock = folder / ".round.lock"
    lock.touch(exist_ok=False)
    try:
        reserved = ("round.json", "round_receipt.json", "history.csv", "metrics.csv", "predictions.csv",
                    "next_measurements.csv", "feedback_report.md", "experiment_matrix.json")
        if any((folder / name).exists() or (folder / name).is_symlink() for name in reserved):
            raise ValueError("This round is frozen. Use a separate output directory.")
        return advance(args, folder)
    finally:
        lock.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        print(redact(json.dumps(main(), ensure_ascii=True, allow_nan=False)))
    except Exception as exc:
        print(json.dumps({"status": "failed", "error": redact(str(exc))}))
        raise SystemExit(1)
