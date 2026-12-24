import csv
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "runtime/extensions/domains/thermal-transport/engines/thermal-conductivity-research/scripts"
EXAMPLES = ROOT / "examples/ag-chalcogenide-thermal"


class StarterInputs(unittest.TestCase):
    def test_practice_feedback_is_not_a_trainable_round_and_readonly_examples_work_offline(self):
        import shutil
        with tempfile.TemporaryDirectory() as temporary:
            workspace = Path(temporary)
            shutil.copytree(EXAMPLES, workspace / EXAMPLES.name)
            command = """from practice_feedback import practice
from starter_science import analyze
practice('ag-chalcogenide-thermal/feedback/practice.csv', 'ag-chalcogenide-thermal/feedback/practice-pool.json', 'results/practice')
analyze('ag-chalcogenide-thermal/data/ag_chalcogenide_kappa_measurements.csv', 'ag-chalcogenide-thermal/references/materials_snapshot.json', 300, 'results/analysis')"""
            subprocess.run([sys.executable, "-B", "-c", command], cwd=workspace, check=True, env={**os.environ, "PYTHONPATH": str(SCRIPTS), "SCIMESH_WORKSPACE_ROOT": temporary})
            receipt = json.loads((workspace / "results/practice/practice-receipt.json").read_text())
            self.assertFalse(receipt["training_allowed"])
            self.assertFalse((workspace / "results/practice/round.json").exists())
            with (workspace / receipt["comparison"]["path"]).open(newline="") as stream:
                measured, excluded = csv.DictReader(stream)
            self.assertAlmostEqual(float(measured["residual_W_mK"]), -0.08)
            self.assertEqual(excluded["residual_W_mK"], "")
            self.assertEqual(excluded["data_origin"], "synthetic_demo")
            analysis = json.loads((workspace / "results/analysis/analysis_summary.json").read_text())
            self.assertFalse(analysis["online_query"])
            self.assertGreater(len(analysis["references"]), 0)
            self.assertEqual(analysis["status"], "completed")
