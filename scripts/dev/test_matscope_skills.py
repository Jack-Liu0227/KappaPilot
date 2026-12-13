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
            self.assertIn("structures/fixture.cif", supplement)
            self.assertIn("sample_count = 2", supplement)
            with ZipFile(self.workspace / result["archive"]["path"]) as bundle:
                self.assertIn("supplementary.md", bundle.namelist())
                self.assertIn("structures/fixture_pymatgen.json", bundle.namelist())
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
