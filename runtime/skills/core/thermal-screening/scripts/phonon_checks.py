"""Verify the sampled dispersion against the exact selected structures."""
import csv
import math
from common import file_identity, read_json, workspace_path


def phonon_rows(index, selected):
    if index is None:
        return {}, True
    if index.get("schema_version") != 1 or not isinstance(index.get("analyses"), list):
        raise ValueError("Phonon analysis index must use schema_version 1")
    selected_by_id = {row["candidate_id"]: row for row in selected}
    result = {}
    for item in index["analyses"]:
        candidate = item.get("candidate_id")
        artifact = item.get("artifact")
        if candidate not in selected_by_id or candidate in result:
            raise ValueError("Phonon analyses must reference selected candidates at most once")
        if not isinstance(artifact, dict) or file_identity(artifact["path"]) != artifact:
            raise ValueError("Phonon artifact hash is missing or changed")
        document = read_json(artifact["path"])
        if document.get("schema_version") != 1 or document.get("status") != "completed":
            raise ValueError("Phonon artifact is not a completed schema version 1 result")
        if document.get("input_identity") != selected_by_id[candidate].get("relaxed_structure"):
            raise ValueError("Phonon input does not match the selected relaxed structure")
        if document.get("frequency_unit", "THz") != "THz":
            raise ValueError("Phonon frequency unit must be THz")
        csv_artifact = document.get("csv_identity")
        plot_artifact = document.get("plot_identity")
        if not isinstance(csv_artifact, dict) or file_identity(csv_artifact["path"]) != csv_artifact:
            raise ValueError("Phonon dispersion CSV hash is missing or changed")
        if not isinstance(plot_artifact, dict) or file_identity(plot_artifact["path"]) != plot_artifact:
            raise ValueError("Phonon dispersion plot hash is missing or changed")
        rows = []
        with workspace_path(csv_artifact["path"]).open(newline="", encoding="utf-8-sig") as stream:
            for raw in csv.DictReader(stream):
                try:
                    row = {"frequency_THz": float(raw["frequency_THz"]),
                           "q": tuple(float(raw[key]) for key in ("q_x", "q_y", "q_z")),
                           "distance": float(raw["distance"]), "mode": int(raw["mode"]),
                           "segment": int(raw["segment"])}
                except (KeyError, TypeError, ValueError) as exc:
                    raise ValueError("Phonon dispersion CSV contains an invalid row") from exc
                if not math.isfinite(row["frequency_THz"]) or any(
                    not math.isfinite(value) for value in (*row["q"], row["distance"])
                ):
                    raise ValueError("Phonon dispersion contains a nonfinite value")
                rows.append(row)
        if not rows:
            raise ValueError("Phonon dispersion contains no frequency rows")
        negative = sorted((row for row in rows if row["frequency_THz"] < 0),
                          key=lambda row: row["frequency_THz"])
        result[candidate] = {"artifact": artifact, "csv": csv_artifact, "plot": plot_artifact,
                             "frequency_unit": document.get("frequency_unit", "THz"),
                             "minimum_THz": min(row["frequency_THz"] for row in rows),
                             "negative_count": len(negative), "negative_samples": negative[:8]}
    return result, set(selected_by_id) - set(result) != set()
