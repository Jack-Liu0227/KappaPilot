"""Prepare a structure, calculate harmonic phonons or solve lattice BTE, and retain an independent run record."""

import json
import math
from pathlib import Path
import subprocess
import sys
from tempfile import mkdtemp

from common import PROJECT_ROOT, file_identity, workspace_path, write_json


SKILLS = Path(__file__).resolve().parents[2]
MODEL_SHA = "28b0b0b0f13efefee06b47ea4c9105a26bd3e2c8396da193430da96b3b49a8be"


def invoke(skill, operation, arguments, directory, timeout):
    runner = SKILLS / skill / "scripts" / "runtime.py"
    return subprocess.run([sys.executable, "-B", str(runner), "run", operation,
                           *map(str, arguments), "--out-dir", str(directory)],
                          cwd=PROJECT_ROOT, capture_output=True, encoding="utf-8", errors="replace", timeout=timeout)


def read_record(path):
    path = workspace_path(path)
    if path.stat().st_size > 1024 * 1024:
        raise ValueError("The evidence record is too large")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("Expected an evidence JSON object")
    return data


def uses_pinned_model(record):
    if record.get("data_origin") in ("synthetic_demo", "precomputed_demo"):
        return False
    if "model_sha256" in record:
        return record["model_sha256"] == MODEL_SHA
    # Legacy Phonopy records predate the checkpoint digest. They remain useful
    # for display; recompute the stability evidence before using it for BTE.
    return False


def same_cif(record, key, cif):
    identity = record.get(key)
    return isinstance(identity, dict) and identity.get("sha256") == file_identity(cif)["sha256"]


def choose_structure(cif, receipt, run_dir):
    if receipt is None and cif.name.lower() == "relaxed.cif" and cif.with_name("relaxation.json").is_file():
        receipt = cif.with_name("relaxation.json")
    if receipt is not None:
        record = read_record(receipt)
        if not (record.get("converged") is True and uses_pinned_model(record) and same_cif(record, "structure_identity", cif)):
            raise ValueError("Relaxation evidence is unconverged or does not match the selected CIF and MatterSim checkpoint")
        return cif, workspace_path(receipt)
    result = invoke("structure-optimization", "relax-structure", ["--input", cif, "--relax-cell"], run_dir / "relaxation", 480)
    receipt = run_dir / "relaxation/relaxation.json"
    if result.returncode or not receipt.is_file() or read_record(receipt).get("converged") is not True:
        raise ValueError("Structure relaxation did not converge: " + (result.stderr or result.stdout)[-1000:])
    return run_dir / "relaxation/relaxed.cif", receipt


def select_phonons(cif, receipt, run_dir):
    if receipt is not None:
        record = read_record(receipt)
        if not same_cif(record, "input_identity", cif):
            raise ValueError("Phonon evidence does not match the selected relaxed CIF")
        if uses_pinned_model(record) and record.get("status") == "completed":
            return workspace_path(receipt), record
    result = invoke("phonon-analysis", "calculate-phonon", ["--input", cif, "--supercell", 2, 2, 2], run_dir / "phonon", 480)
    receipt = run_dir / "phonon/phonon.json"
    if result.returncode or not receipt.is_file():
        raise ValueError("Harmonic phonon computation failed: " + (result.stderr or result.stdout)[-1000:])
    return receipt, read_record(receipt)


def execute_workflow(args, run_dir):
    cif = workspace_path(args.input)
    artifacts = []
    summary = {"schema_version": 1, "mode": args.mode, "input_cif": file_identity(cif), "status": "completed"}
    if args.mode == "bte":
        summary["temperature_K"] = args.temperature
    if args.force_constants:
        transport_args = ["--input", cif, "--force-constants", *args.force_constants]
    else:
        cif, relaxation = choose_structure(cif, args.relaxation, run_dir)
        phonons, info = select_phonons(cif, args.phonons, run_dir)
        minimum = info.get("min_frequency_THz")
        if not isinstance(minimum, (int, float)) or isinstance(minimum, bool) or not math.isfinite(minimum):
            raise ValueError("Phonon record is missing a finite minimum frequency")
        stable = minimum >= -0.05
        summary.update({"relaxed_cif": file_identity(cif), "relaxation": file_identity(relaxation),
                        "phonon": file_identity(phonons), "min_frequency_THz": minimum, "dynamically_stable": stable})
        artifacts.extend([cif, relaxation, phonons])
        dispersion = phonons.with_name("dispersion.png")
        if dispersion.is_file():
            artifacts.append(dispersion)
        if args.mode == "phonons":
            return summary, artifacts
        if not stable:
            return {**summary, "status": "blocked", "reason": "imaginary_modes"}, artifacts
        transport_args = ["--input", cif]
    transport_dir = run_dir / "transport"
    result = invoke("thermal-conductivity", "calculate-transport",
                    [*transport_args, "--temperature", args.temperature, "--timeout-seconds", 1000], transport_dir, 1050)
    path = transport_dir / "transport.json"
    transport = read_record(path) if path.is_file() else {}
    if transport.get("status") == "blocked":
        return {**summary, "status": "blocked", "reason": transport["reason"],
                "min_frequency_THz": transport["min_frequency_THz"]}, [*artifacts, path]
    if result.returncode or transport.get("status") != "completed":
        raise ValueError("BTE calculation failed: " + (result.stderr or result.stdout)[-1000:])
    summary.update({key: transport[key] for key in ("method", "temperature_K", "unit", "force_source", "converged", "convergence_status", "thermal_conductivity_W_mK")})
    summary["conductivity_tensor_W_mK"] = transport["calculations"][-1]["conductivity_tensor_W_mK"]
    summary["transport"] = file_identity(path)
    return summary, [*artifacts, path, transport_dir / "transport_summary.png", transport_dir / "transport_summary.csv"]


def main():
    import argparse

    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--mode", choices=("phonons", "bte"), required=True)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--relaxation", type=Path)
    parser.add_argument("--phonons", type=Path)
    parser.add_argument("--force-constants", type=Path, nargs=3, metavar=("PHONO3PY_YAML", "FC2_HDF5", "FC3_HDF5"))
    parser.add_argument("--temperature", type=float, default=300)
    parser.add_argument("--out-dir", type=Path, help="Output directory inside workspace results")
    args = parser.parse_args()
    if not math.isfinite(args.temperature) or args.temperature <= 0:
        parser.error("Temperature must be finite and positive")
    if args.force_constants and args.mode != "bte":
        parser.error("Imported force constants are supported for BTE")
    if args.out_dir is not None:
        run_dir = workspace_path(args.out_dir, output=True)
        run_dir.mkdir(parents=True, exist_ok=True)
    else:
        directory = workspace_path(Path("results") / ("phono3py-bte" if args.mode == "bte" else "phonon-spectrum"), output=True)
        directory.mkdir(parents=True, exist_ok=True)
        run_dir = Path(mkdtemp(prefix="run-", dir=directory))
    try:
        summary, paths = execute_workflow(args, run_dir)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        summary, paths = {"schema_version": 1, "mode": args.mode, "status": "failed", "error": str(error)}, []
    receipt = write_json(run_dir / "summary.json", summary)
    return {**summary, "summary": file_identity(receipt), "artifacts": [file_identity(path)["path"] for path in (receipt, *paths)]}


if __name__ == "__main__":
    # This orchestrator owns its run directory, including validation failures.
    # It does not use the skill helper's default shared result.json location.
    from common import redact
    result = main()
    print(redact(json.dumps(result, ensure_ascii=False, allow_nan=False)))
    raise SystemExit(result.get("status") == "failed")
