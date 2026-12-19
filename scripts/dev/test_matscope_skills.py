"""Offline behavioral checks; fixtures do not establish scientific accuracy."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
CORE = ROOT / "runtime/skills/core"


class MatScopeIntegration(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="workbench-thermal-test-")
        self.workspace = Path(self.temporary.name)
        self.env = dict(os.environ, SCIMESH_WORKSPACE_ROOT=str(self.workspace), PYTHONUTF8="1")

    def tearDown(self):
        self.temporary.cleanup()

    def run_script(self, skill, script, *args):
        result = subprocess.run([sys.executable, "-B", str(CORE / skill / "scripts" / script), *args],
                                cwd=self.workspace, env=self.env, capture_output=True,
                                encoding="utf-8", timeout=30)
        lines = result.stdout.strip().splitlines()
        payload = json.loads(lines[-1]) if lines else {}
        return result.returncode, payload

    def put(self, relative, value):
        path = self.workspace / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")
        return {"path": relative, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}

    def load(self, path):
        return json.loads((self.workspace / path).read_text(encoding="utf-8"))

    def review(self, *args, exports=False):
        return self.run_script("literature-review", "runtime.py", "run", "build-review",
                               "--topic", "Thermal transport", "--out-dir", "results/review",
                               *args, *([] if exports else ["--formats"]))

    def design(self, target, *args):
        return self.run_script("materials-design", "runtime.py", "run", "prepare-design",
                               "--review", "results/review/Evidence.json", "--target", target,
                               "--material-system", "Ag-based chalcogenides", "--out-dir", "results/design", *args)

    def test_core_tasks_have_deployable_instructions_and_entry_points(self):
        ids = {p.parent.name for p in CORE.glob("*/SKILL.md") if "  role: core" in p.read_text(encoding="utf-8")}
        self.assertEqual(ids, {"literature-review", "materials-design", "thermal-evaluation",
                               "synthesis-planning", "research-report", "thermal-conductivity-research"})
        for name in ("literature-review", "materials-design", "thermal-evaluation"):
            folder = CORE / name
            ops = json.loads((folder / "references/runtime.json").read_text())["operations"]
            for op in ops.values():
                self.assertTrue((folder / "scripts" / op["script"]).is_file())
            for path in (folder / "scripts").glob("*.py"):
                compile(path.read_text(encoding="utf-8"), str(path), "exec")

    def test_batch_review_deduplicates_recovers_and_reuses_only_identical_sources(self):
        for i in range(100):
            self.put(f"papers/{i:03}.txt", f"DOI: 10.1234/X{i}\nAg2Se measured lattice thermal conductivity "
                     f"at 300 K was {i+1} W/mK.")
        self.put("papers/duplicate.txt", "DOI: 10.1234/x5")
        self.put("papers/unreadable.pdf", "not a pdf")
        self.put("catalog.json", {"papers": [
            {"paper_id": "old", "doi": "10.1234/X0", "title": "Catalog title", "year": 2024},
            {"title": "Abstract only", "abstract": "Ag2Se measured lattice thermal conductivity at 300 K was 888 W/mK."},
            {"title": "Missing", "content_file": "missing.txt"}]})
        args = ("--input", "papers", "catalog.json")
        code, first = self.review(*args)
        self.assertEqual(code, 3, first)
        self.assertEqual([first[k] for k in ("unique_papers", "benchmarks", "duplicates", "failed")], [101, 100, 2, 2])
        self.assertEqual(self.load(first["evidence"]["path"])["papers"][0]["title"], "Catalog title")
        code, second = self.review(*args)
        self.assertEqual((code, second["reused_texts"], second["reused_cards"]), (3, 101, 100))
        self.assertEqual(first["evidence"], second["evidence"])
        self.put("papers/001.txt", "DOI: 10.1234/X1\nNew data pending.")
        code, third = self.review(*args)
        self.assertEqual((code, third["benchmarks"], third["reused_cards"]), (3, 99, 99))
        self.assertNotEqual(first["evidence"], third["evidence"])

    def test_review_keeps_mixed_conditions_separate_and_design_is_directional(self):
        self.put("papers/a.txt", """Ag₂Se measured lattice thermal conductivity at 300 K was 1 W/(m·K)
Ag2Se measured lattice thermal conductivity at 300 K was 3 W/mK
Ag2Se measured lattice thermal conductivity at 500 K was 30 W/mK
Ag2Te measured lattice thermal conductivity at 300 K was 4 W/mK
Ag2S calculated lattice thermal conductivity at 300 K was 12 W/mK
Ag2S measured total thermal conductivity at 300 K was 22 W/mK
Ag2S measured electronic thermal conductivity at 300 K was 10 W/mK
Ag2S measured lattice thermal conductivity at 300 K was below 6 W/mK
Ag2S and Ag2Se measured lattice thermal conductivity at 300 K was 0.2 W/mK
Ag2Se was sintered by SPS at 673 K.
References
Ag2Te measured lattice thermal conductivity at 300 K was 200 W/mK.""")
        code, r = self.review("--input", "papers")
        self.assertEqual(code, 0, r)
        self.assertEqual((r["benchmarks"], r["needs_review"]), (5, 1))
        data = self.load(r["evidence"]["path"])
        self.assertEqual(len(data["observations"]), 8)
        self.assertEqual(data["synthesis"][0]["formula"], "Ag2Se")
        low = self.design("minimize <= 3")[1]["proposals"]
        high = self.design("maximize >= 4")[1]["proposals"]
        self.assertEqual([(r["formula"], r["baseline_W_mK"]) for r in low], [("Ag2Se", 3), ("Ag2Te", 4)])
        self.assertEqual([(r["formula"], r["baseline_W_mK"]) for r in high], [("Ag2Te", 4), ("Ag2Se", 1)])
        self.assertEqual(self.design("maximize", "--temperature", "500")[1]["proposals"][0]["baseline_W_mK"], 30)
        self.assertEqual(self.design("maximize", "--temperature", "600")[0], 3)
        alt = self.design("maximize", "--evidence-type", "calculated", "--substitute", "S=Te")[1]["proposals"][0]
        self.assertEqual((alt["formula"], alt["basis"]), ("Ag2Te", "substitution_hypothesis"))
        self.assertEqual(self.design("minimize", "--substitute", "Se=Se")[0], 1)
        self.put("papers/a.txt", "changed")
        self.assertEqual(self.design("maximize")[0], 1)

    def test_review_interpretations_require_exact_full_text_evidence(self):
        text = "We find phonon scattering in Ag2Se."
        self.put("papers/a.txt", text)
        _, receipt = self.review("--input", "papers")
        row = self.load(receipt["evidence"]["path"])["papers"][0]
        citation = {"paper_id": row["paper_id"], "sha256": row["fulltext"]["sha256"],
                    "start": 0, "end": len(text), "quote": text}
        notes = {"notes": [{"claim": "A mechanism to test", "citations": [citation]}]}
        self.put("notes.json", notes)
        args = ("--input", "papers", "--notes", "notes.json")
        self.assertEqual(self.review(*args)[0], 0)
        self.assertIn("A mechanism to test [1]", (self.workspace / "results/review/Literature_Review.md").read_text(encoding="utf-8"))
        for key, value in (("start", -1), ("quote", "made up"), ("sha256", "0"*64)):
            self.put("notes.json", {"notes": [{"claim": "test", "citations": [{**citation, key: value}]}]})
            self.assertEqual(self.review(*args)[0], 1)
        self.put("results/review/Evidence.json", {"status": "complete"})
        self.assertEqual(self.design("minimize")[0], 1)

    def test_review_freezes_the_intake_and_records_catalog_failures(self):
        self.put("inputs/paper.txt", "Ag2Se measured lattice thermal conductivity at 300 K was 2 W/mK.")
        self.put("catalog.json", [{"title": "Lead", "content_file": "inputs/paper.txt"}])
        self.put("broken.json", "malformed")
        code, receipt = self.review("--input", "broken.json", "catalog.json")
        self.assertEqual((code, receipt["benchmarks"], receipt["failed"]), (3, 1, 1))
        self.put("catalog.json", [{"title": "Changed", "content_file": "inputs/paper.txt"}])
        self.assertEqual(self.design("minimize")[0], 1)
        args = ("--input", "catalog.json", "--intake", receipt["evidence"]["path"])
        self.assertEqual(self.review(*args)[0], 1)
        self.assertEqual(self.review("--input", "broken.json")[0], 1)

    def test_qualified_and_ambiguous_observations_cannot_seed_design(self):
        self.put("papers/ambiguous.txt", "\n".join(
            "Ag2Se measured lattice thermal conductivity at 300 K was " + value + " W/mK."
            for value in ("-0.4", "1e3", "0.1 to 1", "1 ± 0.5", "about 2", "< 2", "3–4", "2 × 10^3")))
        code, receipt = self.review("--input", "papers")
        self.assertEqual(code, 0, receipt)
        self.assertEqual(receipt["benchmarks"], 0)
        self.assertEqual(self.design("maximize")[0], 3)

    def test_review_file_exports_and_pdf_page_provenance(self):
        try:
            from docx import Document
            from pypdf import PdfReader
            from openpyxl import load_workbook
            from reportlab.pdfgen.canvas import Canvas
        except ImportError:
            self.skipTest("Review document packages absent")
        path = self.workspace / "input.pdf"
        pdf = Canvas(str(path))
        pdf.drawString(40, 780, "Thermal transport")
        pdf.showPage()
        pdf.drawString(40, 780, "Ag2Se measured lattice thermal conductivity at 300 K was 0.8 W/mK.")
        pdf.save()
        doc = Document()
        doc.add_paragraph("Ag2Se was annealed at 673 K.")
        doc.save(self.workspace / "input.docx")
        code, r = self.review("--input", "input.pdf", "input.docx", exports=True)
        self.assertEqual(code, 0, r)
        folder = self.workspace / "results/review"
        record = self.load(r["evidence"]["path"])["thermal_benchmarks"][0]
        self.assertEqual(record["page"], 2)
        self.assertEqual(len(r["outputs"]), 9)
        self.assertIn("Ag2Se", " ".join(p.text for p in Document(folder / "Literature_Review.docx").paragraphs))
        self.assertTrue(PdfReader(folder / "Literature_Review.pdf").pages)
        book = load_workbook(folder / "Literature_Summary.xlsx", read_only=True)
        self.assertEqual(len(book.sheetnames), 5)
        self.assertEqual(book["Materials"]["D2"].value, 0.8)
        self.assertEqual(book["Synthesis"]["A2"].value, "Ag2Se")
        book.close()

    def test_review_to_experiment_and_report_with_model_fixtures(self):
        """Run real file handoffs and CLIs. Only the five model operations use synthetic outputs."""
        import base64
        from contextlib import chdir
        from types import SimpleNamespace
        from unittest.mock import patch

        self.put("papers/source.txt", "Ag2Se measured lattice thermal conductivity at 300 K was 1 W/mK. "
                 "Ag2Se was annealed at 673 K for 2 h.")
        self.put("evidence.json", {"schema_version": 1, "sources": []})
        base = Path("results/thermal-conductivity")
        example = ROOT / "examples/ag-chalcogenide-thermal/structures/Ag2Se_orthorhombic.cif"
        paths = [str(CORE / name / "scripts") for name in ("thermal-screening", "thermal-conductivity-research")]
        with (patch.dict(os.environ, self.env), patch.object(sys, "path", paths + sys.path),
              patch.dict(sys.modules), chdir(self.workspace)):
            for name in ("common", "thermal_workflow", "init_research", "screening", "literature_design", "phonon_checks"):
                sys.modules.pop(name, None)
            import thermal_workflow as wf
            from common import file_identity

            def model_or_cli(skill, op, args, timeout=0):
                folder = Path(args[args.index("--out-dir") + 1])

                def put(name, data):
                    return self.put((folder / name).as_posix(), data)

                if op in ("rank-candidates", "build-review"):
                    # Exercise the public evaluation adapter as well as the underlying ranker.
                    engine = "thermal-evaluation" if op == "rank-candidates" else skill
                    if op == "build-review":
                        args = [*args, "--formats"]
                    code, payload = self.run_script(engine, "runtime.py", "run", op, *args)
                    self.assertEqual(code, 0, payload)
                    return SimpleNamespace(returncode=code)
                if op == "generate-crystals":
                    self.assertEqual(args[args.index("--formula") + 1], "Ag2Se")
                    cif = put("generated.cif", example.read_text(encoding="utf-8"))
                    put("generation.json", {"structures": [{"candidate_id": "g1", "origin_type": "generated",
                        "elements": ["Ag", "Se"], "structure": cif, "formula": "Ag2Se", "generation": {"fixture": True}}]})
                    return SimpleNamespace(returncode=0)
                path = Path(args[args.index("--input") + 1])
                identity = file_identity(path)
                if op == "relax-structure":
                    relaxed = put("relaxed.cif", path.read_text(encoding="utf-8") + "\n")
                    put("relaxation.json", dict(converged=True, input_identity=identity, structure_identity=relaxed,
                        model_sha256="b"*64, fmax_eV_A=0.03, final_max_force_eV_A=0.02))
                elif op == "predict-conductivity":
                    row = dict(input_identity=identity, input=path.as_posix(), temperature_K=300,
                               elements=["Ag", "Se"], method="kappa_p", bulk_GPa=10, shear_GPa=20,
                               thermal_conductivity_W_mK=prediction)
                    put("thermal_conductivity.json", dict(status="completed", rows=[row],
                        model_identities={"fixture": {"sha256": "c"*64}}))
                elif op == "calculate-phonon":
                    csv = put("dispersion.csv", "frequency_THz,q_x,q_y,q_z,distance,mode,segment\n1,0,0,0,0,1,0\n")
                    image = folder / "dispersion.png"
                    image.write_bytes(base64.b64decode(
                        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII="))
                    put("phonon.json", dict(schema_version=1, input_identity=identity, status="completed",
                                            csv_identity=csv, plot_identity=file_identity(image)))
                elif op == "calculate-transport":
                    put("transport.json", dict(input_identity=identity, converged=True, status="completed",
                        method="phono3py_rta", model_sha256="b"*64, thermal_conductivity_W_mK=transport,
                        temperature_K=300, unit="W/(m K)"))
                else:
                    self.fail(op)
                return SimpleNamespace(returncode=0)

            for target, prediction, transport, passes in (
                ("maximize >= 100", 120, 110, True), ("maximize >= 100", 120, 80, False),
                ("minimize <= 1", 0.8, 2, False), ("minimize <= 1", 0.8, 1, True),
            ):
                wf.start(base, "Ag-based chalcogenides", target, "300", "1", False, model_or_cli,
                         design=True, review_path="papers")
                result = wf.simulate(base, target, model_or_cli, True)
                matrix = self.load(result["experiment_matrix"]["path"])
                self.assertEqual(len(matrix["plans"]), int(passes))
                self.assertEqual(matrix["review"], result["review"])
                self.assertEqual(matrix["plans"], result["plan_inputs"])
                report_args = ["--screening", result["screening_json"], "--phonons", result["phonon_index"]]
                if passes:
                    plan = matrix["plans"][0]
                    self.assertEqual(plan["analogue_sources"][0]["process"], "annealed")
                    self.assertEqual(plan["execution"], "unexecuted")
                    self.assertEqual(plan["parameters"], [])
                    self.assertIn("porosity" if prediction < 1 else "purity", plan["controls"][1])
                    check = ("synthesis-planning", "check_plan.py", *report_args, "--plan", "plan.json",
                             "--evidence", "evidence.json", "--out-dir", "results/checked")
                    self.put("plan.json", {**plan, "analogue_sources": []})
                    self.assertEqual(self.run_script(*check)[0], 1)
                    self.put("plan.json", plan)
                    code, checked = self.run_script(*check)
                    self.assertEqual(code, 3, checked)
                    self.assertIn("replicates", checked["unresolved"])
                    report_args.extend(["--plans", "results/checked/checked-plan.json"])
                report = ("research-report", "compose_research_report.py", *report_args,
                          "--experiment-requested", "--out-dir", "results/report")
                code, output = self.run_script(*report)
                self.assertEqual(code, 3, output)
                self.assertEqual(output["recommendations"], ["g1"] if passes else [])
                chain = self.load(output["evidence_chain"]["path"])
                self.assertEqual(len(chain["literature_benchmarks"]), 1)
            matrix_path = result["experiment_matrix"]["path"]
            self.put(matrix_path, {**matrix, "plans": []})
            self.assertEqual(self.run_script(*report)[0], 1)
            wf.write_json(matrix_path, matrix)
            self.assertEqual(self.run_script(*report)[0], 3)
            self.put("papers/source.txt", "Changed after screening")
            self.assertEqual(self.run_script(*report)[0], 1)

    def test_pinned_files_compile_and_advertised_operations_exist(self):
        result = subprocess.run([sys.executable, str(ROOT / "scripts/dev/sync-matscope-skills.py")],
                                capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((ROOT / "runtime/skills/matscope-source.json").read_text())
        local_adaptations = {
            record["path"] for record in manifest["files"] if record.get("localAdaptation")
        }
        self.assertTrue({
            "runtime/skills/core/research-report/SKILL.md",
            "runtime/skills/core/research-report/scripts/compose_research_report.py",
            "runtime/skills/core/research-report/scripts/report_delivery.py",
            "runtime/skills/core/research-report/scripts/thermal_publish.py",
            "runtime/skills/core/research-report/scripts/thermal_report.py",
            "runtime/skills/core/research-report/scripts/thermal_sections.py",
        }.issubset(local_adaptations))
        for record in manifest["files"]:
            path = ROOT / record["path"]
            if path.suffix == ".py":
                compile(path.read_text(encoding="utf-8"), str(path), "exec")
        for skill in manifest["skills"]:
            config = json.loads((CORE / skill / "references/runtime.json").read_text())
            for operation in config["operations"].values():
                self.assertTrue((CORE / skill / "scripts" / operation["script"]).is_file())
                self.assertNotIn(operation.get("resource"), {"chat", "google-embedding"})

    def test_model_path_override_cannot_escape_the_active_workspace(self):
        code, result = self.run_script("thermal-conductivity", "runtime.py", "doctor", "predict-conductivity",
                                      "--model-dir", str(self.workspace.parent), "--json")
        self.assertEqual(code, 3)
        self.assertEqual(result["status"], "blocked")
        self.assertIn("current workspace", result["reason"])

    def test_initialization_is_repeatable_and_never_resets_existing_stage_artifacts(self):
        args = ("--run-id", "si-study", "--material-system", "Si", "--target", "lattice conductivity at 300 K")
        code, result = self.run_script("thermal-conductivity-research", "init_research.py", *args)
        self.assertEqual(code, 0)
        self.assertEqual(result["executedCalculations"], 0)
        brief = self.workspace / result["artifacts"][0]
        manifest_path = self.workspace / result["artifacts"][1]
        document = json.loads(manifest_path.read_text())
        self.assertEqual(len(document["stages"]), 10)
        self.assertEqual(document["executionOwner"], "workflow-host")
        self.assertTrue(all(stage["status"] == "pending" and stage["artifacts"] == [] for stage in document["stages"]))
        manifest_path.write_text('{"preserved":"live state"}', encoding="utf-8")
        self.assertEqual(self.run_script("thermal-conductivity-research", "init_research.py", *args)[0], 0)
        self.assertEqual(json.loads(manifest_path.read_text()), {"preserved": "live state"})
        original = brief.read_bytes()
        code, result = self.run_script("thermal-conductivity-research", "init_research.py", *args, "--temperature", "400")
        self.assertEqual(code, 2)
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(brief.read_bytes(), original)

    def test_initialization_rejects_traversal_invalid_temperature_and_budget(self):
        for extra in [("--run-id", "../escape"), ("--temperature", "nan"), ("--candidate-budget", "21")]:
            code, result = self.run_script("thermal-conductivity-research", "init_research.py",
                                          "--run-id", "study", "--material-system", "Si", "--target", "low kappa", *extra)
            self.assertEqual(code, 2)
            self.assertEqual(result["status"], "blocked")
        self.assertFalse((self.workspace / "results").exists())

    def test_preflight_needs_no_environment_for_checks_but_blocks_missing_transport(self):
        code, check = self.run_script("thermal-screening", "runtime.py", "doctor", "check-results", "--json")
        self.assertEqual(code, 0)
        self.assertEqual(check["status"], "ready")
        code, transport = self.run_script("thermal-conductivity", "runtime.py", "doctor", "calculate-transport", "--json")
        self.assertEqual(code, 2)
        self.assertEqual(transport["status"], "missing")
        self.assertTrue(transport["missing"])
        self.assertFalse((self.workspace / ".venv").exists())

    def test_checkpoint_invalidates_descendants_when_input_evidence_changes(self):
        brief = {"schema_version": 1, "workflow_id": "fixture", "required_elements": ["Si"],
                 "temperature_K": 300, "target": {"kind": "point", "value": 5}}
        self.put("brief.json", brief)
        workflow = "results/research/fixture/workflow.json"
        code, _ = self.run_script("thermal-screening", "workflow.py", "--action", "init-workflow",
                                  "--workflow", workflow, "--brief", "brief.json")
        self.assertEqual(code, 0)
        for task_id, role, dependencies in [("data", "materials-data", []),
                                            ("design", "materials-designer", ["data"])]:
            artifact = self.put(f"results/{task_id}.json", {"fixture": task_id})
            self.put("task.json", {"task_id": task_id, "agent": role, "status": "complete",
                                   "depends_on": dependencies, "inputs": [], "artifacts": [artifact]})
            code, _ = self.run_script("thermal-screening", "workflow.py", "--action", "update-task",
                                      "--workflow", workflow, "--input", "task.json")
            self.assertEqual(code, 0)
        self.put("results/data.json", {"changed": True})
        code, result = self.run_script("thermal-screening", "workflow.py", "--workflow", workflow)
        self.assertEqual(code, 0)
        tasks = {task["task_id"]: task for task in result["tasks"]}
        self.assertFalse(tasks["data"]["reusable"])
        self.assertFalse(tasks["design"]["reusable"])
        self.assertTrue(tasks["data"]["artifact_problems"])
        self.assertTrue(tasks["design"]["dependency_problems"])

    def test_published_experiment_parameters_need_actual_fulltext_passages(self):
        text = "The fixture material was annealed at 800 K."
        self.put("source.txt", text)
        plan = {"schema_version": 1, "candidate_id": "fixture", "origin_type": "database",
                "route_basis": "published", "precursors": ["fixture"], "steps": ["anneal"],
                "equipment": ["furnace"], "verification": ["XRD"], "decision_criteria": ["phase check"],
                "parameters": [{"name": "temperature", "value": 800, "unit": "K",
                                "basis": "published", "evidence_id": "source"}]}
        evidence = {"schema_version": 1, "sources": [{"evidence_id": "source", "paper_id": "fixture-paper",
                    "url": "https://example.org/fixture", "access": "fulltext", "content_file": "source.txt",
                    "start": 0, "end": len(text), "quote": text, "candidate_id": "fixture"}]}
        self.put("plan.json", plan)
        self.put("evidence.json", evidence)
        args = ("--plan", "plan.json", "--evidence", "evidence.json", "--out-dir", "results/experiment")
        code, result = self.run_script("synthesis-planning", "check_plan.py", *args)
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["checks"][0]["check"], "value_and_unit_located")
        evidence["sources"][0]["access"] = "abstract"
        self.put("evidence.json", evidence)
        code, result = self.run_script("synthesis-planning", "check_plan.py", *args)
        self.assertEqual(code, 1)
        self.assertEqual(result["status"], "failed")
        self.assertIn("full-text", result["error"])

    def test_thermal_screening_rejects_unsupported_temperature_without_inventing_values(self):
        self.put("manifest.json", {"schema_version": 1, "required_elements": ["Si"], "temperature_K": 400,
                                   "target": {"kind": "point", "value": 5}, "candidates": []})
        code, result = self.run_script("thermal-screening", "rank_candidates.py",
                                      "--manifest", "manifest.json", "--out-dir", "results/screening")
        self.assertEqual(code, 1)
        self.assertEqual(result["status"], "failed")
        self.assertIn("300 K", result["error"])

    def test_ranking_preserves_separate_estimates_and_rejects_unconverged_candidates(self):
        candidates = []
        for ident, converged in [("checked", True), ("unconverged", False)]:
            original = self.put(f"results/{ident}/original.cif", "fixture source")
            relaxed = self.put(f"results/{ident}/relaxed.cif", "fixture relaxed")
            relaxation = self.put(f"results/{ident}/relaxation.json", {
                "converged": converged, "input_identity": original, "structure_identity": relaxed,
                "fmax_eV_A": 0.03, "final_max_force_eV_A": 0.02,
            })
            prediction = self.put(f"results/{ident}/prediction.json", {
                "status": "completed", "model_identities": {"fixture": {"sha256": "a" * 64}},
                "rows": [{"input": str(self.workspace / relaxed["path"]), "input_identity": relaxed,
                          "elements": ["Si"], "temperature_K": 300, "method": method,
                          "thermal_conductivity_W_mK": value, "bulk_GPa": 100, "shear_GPa": 40}
                         for method, value in [("kappa_p", 4), ("kappa_mtp", 6)]],
            })
            candidates.append({"candidate_id": ident, "formula": "Si", "elements": ["Si"],
                               "origin_type": "database", "origins": [{"source": "fixture", "source_id": ident}],
                               "structure": original, "relaxation": relaxation, "prediction": prediction})
        self.put("manifest.json", {"schema_version": 1, "required_elements": ["Si"],
                                   "target": {"kind": "point", "value": 5}, "candidates": candidates})
        code, result = self.run_script("thermal-screening", "rank_candidates.py",
                                      "--manifest", "manifest.json", "--out-dir", "results/comparison")
        self.assertEqual(code, 3)
        self.assertEqual(result["status"], "partial")
        self.assertEqual([row["candidate_id"] for row in result["shortlist"]], ["checked"])
        self.assertEqual(result["shortlist"][0]["predictions_W_mK"], {"kappa_p": 4, "kappa_mtp": 6})
        self.assertEqual(result["shortlist"][0]["match"], "nearest_prediction")
        self.assertEqual(result["unresolved"][0]["candidate_id"], "unconverged")

    def report_fixture(self, frequencies=(0, 1), *, with_phonons=True):
        cif = """data_fixture
_cell_length_a 5
_cell_length_b 5
_cell_length_c 5
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 90
_symmetry_space_group_name_H-M 'P 1'
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
Si1 Si 0 0 0
"""
        original = self.put("data/original.cif", cif)
        relaxed = self.put("data/relaxed.cif", cif)
        relaxation = self.put("data/relaxation.json", {
            "converged": True, "input_identity": original, "structure_identity": relaxed,
            "fmax_eV_A": 0.03, "final_max_force_eV_A": 0.02, "software": {"fixture": "1"},
        })
        prediction = self.put("data/prediction.json", {
            "status": "completed", "model_identities": {"fixture": {"sha256": "a" * 64}},
            "rows": [{"input": relaxed["path"], "input_identity": relaxed, "elements": ["Si"], "temperature_K": 300,
                      "method": method, "thermal_conductivity_W_mK": value, "bulk_GPa": 100, "shear_GPa": 40}
                     for method, value in [("kappa_p", 4), ("kappa_mtp", 6)]],
        })
        self.put("manifest.json", {"schema_version": 1, "required_elements": ["Si"],
                 "target": {"kind": "point", "value": 5}, "candidates": [{
                     "candidate_id": "fixture", "formula": "Si", "elements": ["Si"], "origin_type": "database",
                     "origins": [{"source": "fixture", "source_id": "Si"}], "structure": original,
                     "relaxation": relaxation, "prediction": prediction}]})
        code, screening = self.run_script("thermal-screening", "rank_candidates.py", "--manifest", "manifest.json",
                                          "--out-dir", "results/screening")
        self.assertEqual(code, 0, screening)
        self.assertEqual([row["candidate_id"] for row in screening["shortlist"]], ["fixture"])
        self.put("reflection.json", {"items": [{"observation": "Fixture evidence retained", "action": "Check evidence",
                                               "evidence": [prediction]}]})
        if with_phonons:
            csv = self.put("data/dispersion.csv", "frequency_THz,q_x,q_y,q_z,distance,mode,segment\n" + "".join(
                f"{frequency},0,0,0,0,{index},0\n" for index, frequency in enumerate(frequencies)))
            import base64

            image = self.workspace / "data/dispersion.png"
            image.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII="))
            plot = {"path": "data/dispersion.png", "sha256": hashlib.sha256(image.read_bytes()).hexdigest()}
            phonon = self.put("data/phonon.json", {"schema_version": 1, "status": "completed",
                         "input_identity": relaxed, "csv_identity": csv, "plot_identity": plot,
                         "frequency_unit": "THz", "supercell": [2, 2, 2], "amplitude_A": 0.01})
            self.put("phonons.json", {"schema_version": 1, "analyses": [{"candidate_id": "fixture", "artifact": phonon}]})
        return ("--screening", "results/screening/screening.json", "--reflection", "reflection.json",
                *(("--phonons", "phonons.json") if with_phonons else ()))

    def rank_target(self, target):
        return self.run_script("thermal-screening", "rank_candidates.py", "--manifest", "manifest.json",
                               "--target", target, "--out-dir", "results/screening")

    def test_reuse_predictions_for_two_directions_and_inclusive_constraints(self):
        self.report_fixture()
        data = json.loads((self.workspace / "manifest.json").read_text())
        prediction = json.loads((self.workspace / "data/prediction.json").read_text())
        prediction["rows"][0]["thermal_conductivity_W_mK"] = 120
        data["candidates"].append({**data["candidates"][0], "candidate_id": "high",
                                   "prediction": self.put("data/high.json", prediction)})
        self.put("manifest.json", data)
        for target, ids in [
            ("minimize", ["fixture", "high"]), ("maximize", ["high", "fixture"]),
            ("minimize <= 4", ["fixture"]), ("maximize >= 120", ["high"]),
            ("高晶格热导率 ≥ 100", ["high"]), ("低晶格热导率 ≤ 4", ["fixture"]),
            ("lattice thermal conductivity <= 4 W/(m K) at 300 K", ["fixture"]),
            ("≥ 100", ["high"]), ("4..10", ["fixture"]), ("121 +/- 1", ["high"]),
            ("5 ± 0.1", []), ("1..2", []), (">= 121", []),
        ]:
            with self.subTest(target=target):
                code, result = self.rank_target(target)
                self.assertEqual(code, 0, result)
                self.assertEqual([r["candidate_id"] for r in result["shortlist"]], ids)
                self.assertEqual(result["status"], "completed" if ids else "no_match")
                self.assertEqual(len(result["candidates"]), 2)
                self.assertEqual(result["generated_alternatives"], [])
        for bad in ("5..1", "1 +/- -1", ">= nan", ">= 1e3000", "total conductivity <= 1",
                    "300 K", "maximize at 500 K", "20 candidates at 300 K"):
            self.assertEqual(self.rank_target(bad)[0], 1, bad)

    def test_temperature_specific_transport_uses_both_directions_and_ignores_unconverged_values(self):
        context = self.put("data/context.json", {"fixture": True})
        coverage = {key: {"status": "complete"} for key in ("literature", "cod", "mp", "oqmd", "aflow")}
        model = "a" * 64
        candidates = []
        for cid, value in [("small", 2), ("large", 50), ("unconverged", 500)]:
            def artifact(name, doc):
                return self.put(f"data/{cid}/{name}", doc)
            original = artifact("original.cif", f"fixture-{cid}")
            relaxed = artifact("relaxed.cif", f"relaxed-{cid}")
            relaxation = artifact("relaxation.json", {"input_identity": original, "structure_identity": relaxed,
                                  "converged": True, "model_sha256": model, "final_max_force_eV_A": 0.01, "fmax_eV_A": 0.03})
            generation = artifact("generation.json", {"structures": [{"candidate_id": cid, "structure": original}]})
            receipt = artifact("receipt.json", {"skill": "crystal-generation", "operation": "generate-crystals",
                               "usable": True, "artifacts": [generation]})
            csv = artifact("modes.csv", "frequency_THz\n0.5\n")
            phonon = artifact("phonon.json", {"input_identity": relaxed, "status": "completed", "csv_identity": csv})
            hull = artifact("hull.json", {"candidate_id": cid, "model_sha256": model, "temperature_K": 0,
                            "pressure_GPa": 0, "manifest": context, "stable_on_hull": True,
                            "phases": [{"structure": original, "relaxation": relaxation}]})
            transport = artifact("transport.json", {"input_identity": relaxed, "method": "phono3py_rta",
                                 "thermal_conductivity_W_mK": value, "temperature_K": 600, "unit": "W/(m K)",
                                 "converged": cid != "unconverged", "model_sha256": model})
            row = {"candidate_id": cid, "elements": ["Si"], "formula": "Si", "origin_type": "generated",
                   "formula_novelty_status": "user_specified", "structure": original, "relaxed_structure": relaxed,
                   "generation_receipt": receipt, "relaxation": relaxation, "phonon": phonon,
                   "hull": hull, "transport": transport}
            for stage, identity in (("original", original), ("relaxed", relaxed)):
                row[stage + "_novelty"] = artifact(stage + ".json", {"candidate_id": cid, "stage": stage,
                    "structure": identity, "coverage": coverage, "manifest": context, "novelty_status": "no_equivalent_found"})
            candidates.append(row)
        self.put("manifest.json", {"schema_version": 2, "required_elements": ["Si"], "formula_mode": "user_specified",
                 "temperature_K": 600, "target": "minimize", "candidates": candidates})
        for target, winners in [("minimize", ["small", "large"]), ("maximize", ["large", "small"]),
                                ("maximize >= 50 at 600 K", ["large"]), ("minimize <= 1", [])]:
            code, result = self.rank_target(target)
            self.assertEqual(code, 3, result)
            self.assertEqual([row["candidate_id"] for row in result["shortlist"]], winners)
            self.assertEqual(result["evidence_gap_ids"], ["unconverged"])
        self.assertEqual(self.rank_target("maximize at 300 K")[0], 1)

    def test_objective_is_preserved_from_initialization_through_checkpoint(self):
        code, init = self.run_script("thermal-conductivity-research", "init_research.py",
                                    "--run-id", "bas", "--material-system", "BAs", "--target", "maximize >= 100")
        self.assertEqual(code, 0, init)
        code, output = self.run_script("thermal-screening", "workflow.py", "--action", "init-workflow",
                                       "--workflow", "results/wf.json", "--brief", init["artifacts"][0])
        self.assertEqual(code, 0, output)
        brief = json.loads((self.workspace / "results/wf.json").read_text())["brief"]
        self.assertEqual(brief["required_elements"], ["As", "B"])
        self.assertEqual(brief["target"], {"kind": "maximize", "min": 100})
        self.assertEqual(brief["property"], "lattice_thermal_conductivity")

    def test_report_and_preparation_are_bound_to_the_ranked_structure_and_objective(self):
        args = self.report_fixture()
        code, result = self.rank_target("maximize")
        self.assertEqual(code, 0, result)
        self.assertIsNone(result["shortlist"][0]["distance_W_mK"])
        code, report = self.run_script("research-report", "compose_research_report.py", *args,
                                       "--language", "en", "--out-dir", "results/report")
        self.assertEqual(code, 0, report)
        self.assertIn("decreasing κL", (self.workspace / report["report"]["path"]).read_text(encoding="utf-8"))
        plan = {"schema_version": 1, "candidate_id": "fixture", "origin_type": "database",
                "route_basis": "hypothesis", "target": result["target"], "temperature_K": 300,
                "relaxed_structure": result["shortlist"][0]["relaxed_structure"]}
        self.put("plan.json", plan)
        self.put("evidence.json", {"schema_version": 1, "sources": []})
        check = ("synthesis-planning", "check_plan.py", "--screening", args[1], "--phonons", "phonons.json",
                 "--plan", "plan.json", "--evidence", "evidence.json", "--out-dir", "results/plan")
        code, checked = self.run_script(*check)
        self.assertEqual(code, 3, checked)
        self.assertIn("controls", checked["unresolved"])
        self.put("plan.json", {**plan, "target": {"kind": "minimize"}})
        self.assertEqual(self.run_script(*check)[0], 1)
        self.put("plan.json", {**plan, "relaxed_structure": {"path": "other.cif"}})
        self.assertEqual(self.run_script(*check)[0], 1)
        self.put("plan.json", plan)
        self.put(args[1], {**result, "target": {"kind": "minimize"}})
        self.assertEqual(self.run_script(*check)[0], 1)
        self.assertEqual(self.run_script("research-report", "compose_research_report.py", *args,
                                         "--out-dir", "results/changed")[0], 1)

    def test_demo_replays_original_inputs_only_and_never_recommends_an_experiment(self):
        import shutil
        src = ROOT / "examples/ag-chalcogenide-thermal"
        dst = self.workspace / src.name
        for path in ("precomputed/screening_300k_demo.json", "structures/Ag2Se_orthorhombic.cif",
                     "structures/AgCrSe2_trigonal.cif"):
            (dst / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src / path, dst / path)
        script = """
from pathlib import Path
import sys, json
import thermal_workflow as wf
base = Path('results/test')
def offline(*args, **kwargs):
    raise AssertionError("Unexpected model execution")
wf.start(base, sys.argv[1], sys.argv[2], 300, 2, True, offline, design=True)
summary = wf.simulate(base, sys.argv[2], offline, True)
print(json.dumps(summary))
"""
        def demo(material, target):
            paths = [str(CORE / skill / "scripts") for skill in ("thermal-screening", "thermal-conductivity-research")]
            return subprocess.run([sys.executable, "-B", "-c", script, material, target],
                                  cwd=self.workspace, env={**self.env, "PYTHONPATH": os.pathsep.join(paths)},
                                  capture_output=True, encoding="utf-8", timeout=20)
        for target, expected in [("minimize", "Ag2Se"), ("maximize", "CrAgSe2"), ("maximize >= 100", None)]:
            run = demo("Ag-based chalcogenides", target)
            self.assertEqual(run.returncode, 0, run.stderr)
            summary = json.loads(run.stdout)
            self.assertEqual(summary["experiment_candidates"], [])
            self.assertIsNone(summary["top_candidate"])
            rows = json.loads((self.workspace / summary["screening_json"]).read_text())["demo_selection"]
            self.assertEqual(rows[0]["formula"] if rows else None, expected)
        self.assertNotEqual(demo("SnSe", "minimize").returncode, 0)
        (dst / "structures/Ag2Se_orthorhombic.cif").write_text("modified")
        self.assertNotEqual(demo("Ag2Se", "minimize").returncode, 0)

    def test_five_section_reports_publish_checked_supplements_in_both_languages(self):
        args = self.report_fixture()
        for language, headings in [
            ("en", ["1. Research objective and key findings", "2. Research basis and methods",
                    "3. Results and evidence quality", "4. Material recommendations and validation plan",
                    "5. Limitations and next steps", "References"]),
            ("zh", ["1. 研究目标与核心结论", "2. 研究依据与方法", "3. 结果与可信度",
                    "4. 材料推荐与验证计划", "5. 局限性与下一步", "参考文献"]),
        ]:
            code, result = self.run_script("research-report", "compose_research_report.py", *args,
                                          "--language", language, "--bundle", "--out-dir", f"results/report-{language}")
            self.assertEqual(code, 0, result)
            self.assertEqual(result["recommendations"], ["fixture"])
            report = (self.workspace / result["report"]["path"]).read_text(encoding="utf-8")
            self.assertEqual(re.findall(r"^## (.+)$", report, re.M), headings)
            self.assertIn("Kappa-MTP", report)
            self.assertIn("| 4 | 6 | 1 | 0 |", report)
            self.assertIn("fmax_eV_A = 0.03", report)
            self.assertIn("(supplementary.md)", report)
            self.assertNotIn("Low-κ mechanism", report)
            self.assertNotIn(str(self.workspace), report)
            supplement = (self.workspace / f"results/report-{language}/supplementary.md").read_text(encoding="utf-8")
            try:
                import pymatgen.core
            except ImportError:
                self.assertIn("structure parser" if language == "en" else "结构解析器", report + supplement)
                has_parser = False
            else:
                self.assertIn("structures/fixture.cif", supplement)
                has_parser = True
            self.assertIn("sample_count = 2", supplement)
            with ZipFile(self.workspace / result["archive"]["path"]) as bundle:
                self.assertIn("supplementary.md", bundle.namelist())
                self.assertEqual("structures/fixture_pymatgen.json" in bundle.namelist(), has_parser)
                self.assertNotIn("evidence_chain.json", bundle.namelist())
            packaged, output = self.run_script("research-report", "publish_report.py", "--report-json",
                                               result["report_json"]["path"], "--out-dir", f"results/repack-{language}")
            self.assertEqual(packaged, 0, output)

    def test_negative_and_missing_phonons_remain_exploratory(self):
        for with_phonons in (True, False):
            args = self.report_fixture((-0.1, 1), with_phonons=with_phonons)
            code, result = self.run_script("research-report", "compose_research_report.py", *args,
                                          "--language", "en", "--out-dir", "results/report")
            self.assertIn(code, (0, 3), result)
            self.assertEqual(result["recommendations"], [])
            report = (self.workspace / result["report"]["path"]).read_text(encoding="utf-8")
            self.assertIn("No candidate satisfies the formal recommendation criteria.", report)
            self.assertIn("Exploratory", report)
            if with_phonons:
                self.assertIn("minimum -0.1 THz", report)
                self.assertIn("q = (0, 0, 0)", report)
            else:
                self.assertEqual(result["status"], "partial")
                self.assertIn("Not checked", report)

    def test_report_refuses_changed_evidence_and_unsafe_supplements(self):
        args = self.report_fixture()
        self.put("data/dispersion.csv", "changed evidence")
        code, result = self.run_script("research-report", "compose_research_report.py", *args,
                                      "--out-dir", "results/report")
        self.assertEqual(code, 1)
        self.assertIn("hash", result["error"])
        self.assertFalse((self.workspace / "results/report/report.md").exists())
        self.put("draft.md", "# Fixture\n\n[Supplement](supplementary.md)\n")
        self.put("supplementary.md", "# Supporting evidence\n\npython -m unsafe\n")
        code, result = self.run_script("research-report", "publish_report.py", "--input", "draft.md",
                                      "--attachment", "supplementary.md", "--out-dir", "results/unsafe")
        self.assertEqual(code, 1)

    def test_skill_dotenv_templates_and_precedence(self):
        for skill in ("phase-stability", "materials-search"):
            template = (CORE / skill / ".env.example").read_text(encoding="utf-8")
            self.assertIn("MP_API_KEY=", template)
            self.assertRegex(template, r"(?m)^MP_API_KEY=\s*$")

        sys.path.insert(0, str(CORE / "thermal-screening" / "scripts"))
        try:
            import common
            from dotenv_loader import load_skill_dotenv

            skill_dir = self.workspace / "mock-skill"
            skill_dir.mkdir()
            (skill_dir / ".env").write_text('export MP_API_KEY="skill-level-key"\nEMPTY_VAR=\n', encoding="utf-8")
            (self.workspace / ".env").write_text("MP_API_KEY=workspace-key # comment\nWS_ONLY=ws-val\n", encoding="utf-8")

            saved_mp = os.environ.pop("MP_API_KEY", None)
            saved_ws = os.environ.pop("WS_ONLY", None)
            try:
                load_skill_dotenv(skill_dir, self.workspace)
                self.assertEqual(os.environ.get("MP_API_KEY"), "skill-level-key")
                self.assertEqual(os.environ.get("WS_ONLY"), "ws-val")
                self.assertNotIn("EMPTY_VAR", os.environ)
                self.assertEqual(common.redact("error with skill-level-key"), "error with [redacted]")
            finally:
                os.environ.pop("MP_API_KEY", None)
                os.environ.pop("WS_ONLY", None)
                if saved_mp is not None:
                    os.environ["MP_API_KEY"] = saved_mp
                if saved_ws is not None:
                    os.environ["WS_ONLY"] = saved_ws
        finally:
            if sys.path and sys.path[0] == str(CORE / "thermal-screening" / "scripts"):
                sys.path.pop(0)

    def test_evaluate_ehull_help_and_doctor(self):
        result = subprocess.run(
            [sys.executable, "-B", str(CORE / "phase-stability/scripts/evaluate_ehull.py"), "--help"],
            cwd=self.workspace, env=self.env, capture_output=True, encoding="utf-8", timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--mp-cutoff-ev", result.stdout)
        self.assertIn("--mp-phases", result.stdout)
        code, doctor = self.run_script("phase-stability", "runtime.py", "doctor", "evaluate-ehull", "--json")
        self.assertEqual(code, 2)
        self.assertEqual(doctor["status"], "missing")
        self.assertEqual(doctor["operation"], "evaluate-ehull")

    def test_evaluate_ehull_loads_mcp_mp_phases_payloads(self):
        scripts_dir = str(CORE / "phase-stability" / "scripts")
        screening_dir = str(CORE / "thermal-screening" / "scripts")
        opt_dir = str(CORE / "structure-optimization" / "scripts")
        search_dir = str(CORE / "materials-search" / "scripts")
        for p in (scripts_dir, screening_dir, opt_dir, search_dir):
            if p not in sys.path:
                sys.path.insert(0, p)
        import evaluate_ehull  # noqa: E402

        sample_struct = {"lattice": {"matrix": [[4, 0, 0], [0, 4, 0], [0, 0, 4]]}, "sites": [{"species": [{"element": "Ag", "occu": 1}], "abc": [0, 0, 0]}]}
        mcp_payload = [
            {
                "content": [
                    {
                        "type": "text",
                        "text": json.dumps({
                            "status": "success",
                            "data": [
                                {
                                    "Material_ID": "mp-124",
                                    "Formula": "Ag",
                                    "Energy_Above_Hull_eV_Atom": 0.0,
                                    "Is_Stable": True,
                                    "Full_Properties": json.dumps({
                                        "material_id": "mp-124",
                                        "formula_pretty": "Ag",
                                        "energy_above_hull": 0.0,
                                        "is_stable": True,
                                        "structure": sample_struct,
                                    }),
                                }
                            ],
                        }),
                    }
                ]
            }
        ]
        phases_file = self.workspace / "results" / "mp_phases.json"
        phases_file.parent.mkdir(parents=True, exist_ok=True)
        phases_file.write_text(json.dumps(mcp_payload), encoding="utf-8")
        loaded = evaluate_ehull._load_mp_phases_file(phases_file)
        self.assertEqual(len(loaded), 1)
        self.assertEqual(loaded[0]["material_id"], "mp-124")
        self.assertEqual(loaded[0]["formula_pretty"], "Ag")
        self.assertEqual(loaded[0]["energy_above_hull"], 0.0)
        self.assertTrue(loaded[0]["is_stable"])
        self.assertEqual(loaded[0]["structure"], sample_struct)


if __name__ == "__main__":
    unittest.main()
