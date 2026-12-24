"""Run the four approved inverse-design stages from the workspace, together or separately."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

CORE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(CORE / "thermal-evaluation/modules/thermal-screening/scripts"))
from common import PROJECT_ROOT, read_json, redact, workspace_path
import thermal_workflow as workflow


def engine(name, op, args, timeout=480, action="run"):
    """Resolve bundled engines from the same installation, independent of the workspace."""
    directory = CORE / name
    if not (directory / "GUIDE.md").is_file():
        directory, = (CORE / owner / "modules" / name for owner in ("thermal-evaluation", "materials-design")
                      if (CORE / owner / "modules" / name / "scripts/runtime.py").is_file())
    py = os.environ.get("SCIMESH_SCIENCE_PYTHON") or sys.executable
    env = {**os.environ, "SCIMESH_WORKSPACE_ROOT": str(PROJECT_ROOT), "SCIMESH_SCIENCE_PYTHON": py,
           "PYTHONUTF8": "1", "MPLBACKEND": "Agg"}
    return subprocess.run([py, "-B", str(directory / "scripts/runtime.py"), action, op, *map(str, args)],
                          cwd=PROJECT_ROOT, env=env, timeout=timeout, capture_output=True, encoding="utf-8")


def doctor(args):
    parser = argparse.ArgumentParser()
    parser.add_argument("--candidate-source", choices=("auto", "workspace", "generate"), default="auto")
    parser.add_argument("--bte", action="store_true")
    parser.add_argument("--json", action="store_true")
    opts = parser.parse_args(args)
    operations = [("literature-review", "build-review"), ("structure-optimization", "relax-structure"),
                  ("thermal-conductivity", "predict-conductivity"), ("phonon-analysis", "calculate-phonon"),
                  ("thermal-evaluation", "rank-candidates"), ("synthesis-planning", "check-plan"),
                  ("research-report", "compose-research-report")]
    if opts.candidate_source != "workspace":
        operations.append(("crystal-generation", "generate-crystals"))
    if opts.bte:
        operations.append(("thermal-conductivity", "calculate-transport"))
    checks = {}
    for name, op in operations:
        try:
            result = engine(name, op, ["--json"], action="doctor", timeout=240)
        except (OSError, subprocess.SubprocessError) as exc:
            checks[op] = {"status": "missing", "error": redact(str(exc))[-500:]}
            continue
        try:
            checks[op] = json.loads(result.stdout)
        except ValueError:
            checks[op] = {"status": "missing", "error": redact(result.stderr[-500:])}
    ok = all(result.get("status") == "ready" for result in checks.values())
    print(json.dumps({"status": "ready" if ok else "partial", "checks": checks}))
    return 0 if ok else 3


def run(args):
    os.chdir(PROJECT_ROOT)
    base = workspace_path(args.out_dir, output=True).relative_to(PROJECT_ROOT)
    if (base / "study.json").exists():
        raise ValueError("Study already delivered. Use a new results directory to preserve this run.")
    if not args.demo and not args.literature_input and Path("inputs/papers").is_dir():
        args.literature_input = "inputs/papers"
    if args.prepare_environment and not args.demo and args.literature_input:
        research = next(parent for parent in CORE.parents if (parent / "core/document_environment.py").is_file())
        sys.path.insert(0, str(research / "core"))
        from document_environment import prepare
        prepared = prepare(PROJECT_ROOT, approved=True)
        os.environ["SCIMESH_DOCUMENTS_PYTHON"] = prepared["python"]
    candidate_path = getattr(args, "candidate_path", None)
    recovery_rounds = args.recovery_rounds
    if args.stage in ("all", "design"):
        if (base / "design/manifest.json").exists():
            raise ValueError("A design already exists. Resume at screen or supply a new output directory.")
        if args.demo and (args.bte or args.substitute or args.candidate_source != "auto"):
            raise ValueError("Do not mix demo data with live calculation or design options")
        result = workflow.start(base, args.material_system, args.target, args.temperature,
                                args.candidate_budget, args.demo, engine, design=True,
                                review_path=args.literature_input, source=args.candidate_source, candidate_path=candidate_path,
                                language=args.language, evidence_type=args.evidence_type, substitute=args.substitute,
                                bte=args.bte, recovery_rounds=1 if recovery_rounds is None else recovery_rounds)
        if args.stage == "design":
            return result
    manifest = read_json(base / "design/manifest.json")
    saved_options = {"recovery_rounds": 0, **manifest["study_options"]}
    if recovery_rounds is None:
        recovery_rounds = saved_options["recovery_rounds"]
    options = {"literature_input": args.literature_input, "evidence_type": args.evidence_type,
               "substitute": args.substitute, "bte": args.bte, "recovery_rounds": recovery_rounds}
    if (manifest["candidate_source"] != args.candidate_source or manifest["language"] != args.language
            or manifest.get("candidate_path") != candidate_path or saved_options != options or manifest["material_system"] != args.material_system
            or manifest["candidate_budget"] != args.candidate_budget
            or args.demo != (manifest["data_origin"] == "precomputed_demo")
            or manifest["target"] != workflow.target_spec({"target": args.target, "temperature_K": args.temperature})):
        raise ValueError("Study inputs changed. Start a fresh study.")
    if args.stage in ("all", "screen"):
        result = workflow.simulate(base, args.target, engine, args.bte, material=args.material_system,
                                   temperature=args.temperature, budget=args.candidate_budget, demo=args.demo)
        if args.stage == "screen":
            return result
    from study_delivery import prepare, deliver
    if args.stage in ("all", "plan"):
        checked = prepare(base, engine)
        if args.stage == "plan":
            return checked
    return deliver(base, engine)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--stage", choices=("all", "design", "screen", "plan", "report"), default="all")
    parser.add_argument("--material-system", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--temperature", type=float, default=300)
    parser.add_argument("--candidate-budget", type=int, default=2)
    parser.add_argument("--recovery-rounds", type=int, choices=(0, 1, 2),
                        help="Additional convergence and intake rounds after empty selection (default 1 for new studies)")
    parser.add_argument("--candidate-path", help="Use this ordered workspace CIF instead of scanning the project")
    parser.add_argument("--literature-input", help="Workspace paper directory, catalog or checked Evidence.json")
    parser.add_argument("--prepare-environment", action="store_true",
                        help="Approve workspace-local preparation of missing document dependencies before reading papers")
    parser.add_argument("--candidate-source", choices=("auto", "workspace", "generate"), default="auto")
    parser.add_argument("--evidence-type", choices=("measured", "calculated"), default="measured")
    parser.add_argument("--substitute", help="Optional explicit composition hypothesis, e.g. Se=Te")
    parser.add_argument("--language", choices=("en", "zh"), default="zh")
    parser.add_argument("--demo", action="store_true")
    parser.add_argument("--bte", action="store_true")
    parser.add_argument("--out-dir", required=True, type=Path)
    try:
        result = run(parser.parse_args())
    except (ValueError, KeyError, TypeError, OSError, RuntimeError, ImportError, subprocess.SubprocessError) as exc:
        print(json.dumps({"status": "failed", "error": redact(str(exc))}))
        return 1
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))
    return 3 if result.get("status") == "partial" else 0


if __name__ == "__main__":
    raise SystemExit(main())
