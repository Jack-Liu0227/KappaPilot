"""Local alternatives for examples when no Materials Project connection is available."""
from collections import defaultdict
import csv
from pathlib import Path
from statistics import mean
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "thermal-evaluation/modules/thermal-screening/scripts"))
from common import file_identity, read_json, workspace_path, write_csv, write_json


def analyze(csv_input, catalog, temperature, destination):
    out = workspace_path(destination, output=True)
    references = read_json(catalog)
    groups = defaultdict(list)
    with workspace_path(csv_input).open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            if float(row["temperature_K"]) == float(temperature):
                groups[(row["formula"], row["data_origin"])].append(float(row["kappa_lattice_W_mK"]))
    rows = [{"formula": key[0], "data_origin": key[1], "count": len(values), "mean_W_mK": mean(values)}
            for key, values in sorted(groups.items())]
    table = write_csv(out / "conductivity.csv", rows, ["formula", "data_origin", "count", "mean_W_mK"])
    citations = [paper.get("doi") or paper["url"] for paper in references["papers"]]
    receipt = {"status": "completed" if rows else "partial", "source": references["data_origin"], "online_query": False,
               "references": citations, "temperature_K": float(temperature), "inputs": [file_identity(csv_input), file_identity(catalog)], "table": file_identity(table)}
    write_json(out / "analysis_summary.json", receipt)
    return receipt


def hull(reference_set, destination, run_skill):
    out = Path(destination)
    reference = read_json(reference_set)
    paths = [file_identity(path)["path"] for path in reference["structures"]]
    evaluations = []
    for item in read_json(out / "relaxed_manifest.json")["items"]:
        folder = out / "stability" / item["candidate_id"]
        result = run_skill("phase-stability", "evaluate-ehull", ["--input", item["relaxed_cif"], "--reference-cifs", *paths, "--out-dir", folder.as_posix()], timeout=900)
        if result.returncode:
            raise RuntimeError((result.stderr + result.stdout)[-1200:])
        record = read_json(folder / "stability.json")
        evaluations.append({"candidate": item["candidate_id"], "origin": item["data_origin"], "local_hull_eV_atom": record["energy_above_hull_eV_per_atom"],
                            "receipt": file_identity(folder / "stability.json")})
    summary = {"status": "partial", "coverage": "limited_local_references", "mp_query": False, "reference_set": file_identity(reference_set),
               "references": [file_identity(path) for path in paths], "evaluations": evaluations}
    write_json(out / "summary.json", summary)
    return summary
