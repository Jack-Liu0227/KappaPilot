"""Focused checks for local chunk-offset synthesis RAG, crystal SOPs, and structured review exports."""
import os
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SYNTH_SCRIPTS = ROOT / "runtime/extensions/domains/thermal-transport/engines/synthesis-planning/scripts"
LIT_SCRIPTS = ROOT / "runtime/extensions/domains/thermal-transport/engines/literature-review/scripts"
SCREEN_SCRIPTS = ROOT / "runtime/extensions/domains/thermal-transport/engines/thermal-evaluation/modules/thermal-screening/scripts"


class SynthesisRagAndExportsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ws = Path(self.tmp.name).resolve()
        self.prev_cwd = Path.cwd()
        os.chdir(self.ws)
        os.environ["SCIMESH_WORKSPACE_ROOT"] = str(self.ws)
        for p in (SCREEN_SCRIPTS, SYNTH_SCRIPTS, LIT_SCRIPTS):
            if str(p) not in sys.path:
                sys.path.insert(0, str(p))
        import common
        common.PROJECT_ROOT = self.ws
        common.RESULTS_ROOT = self.ws / "results"

    def tearDown(self):
        os.chdir(self.prev_cwd)
        self.tmp.cleanup()

    def test_rag_preserves_exact_unicode_offsets_and_extracts_conditions(self):
        import hashlib
        from synthesis_rag import search_synthesis_passages

        txt_path = self.ws / "paper.txt"
        body = (
            "Introduction. Silver selenide exhibits low thermal conductivity.\n\n"
            "Experimental Section. Ag2Se ingots were prepared from Ag shot (99.99%) and Se granules (99.999%) "
            "sealed inside evacuated quartz ampoules under 1e-3 Pa, melted at 920 °C for 12 h, annealed at 120 °C for 48 h, "
            "and sintered by SPS at 400 °C and 45 MPa for 10 min. Phase purity was checked by XRD and thermal conductivity by LFA.\n\n"
            "References\n[1] Dummy reference.\n"
        )
        txt_path.write_text(body, encoding="utf-8")
        sha = hashlib.sha256(txt_path.read_bytes()).hexdigest()
        papers = [{
            "paper_id": "P_ag2se",
            "title": "Solid-state synthesis of Ag2Se",
            "doi": "10.1000/ag2se",
            "doi_url": "https://doi.org/10.1000/ag2se",
            "content_file": "paper.txt",
            "fulltext": {"path": "paper.txt", "sha256": sha},
        }]
        hits = search_synthesis_passages(papers, formula="Ag2Se", top_k=3)
        self.assertTrue(hits)
        top = hits[0]
        self.assertEqual(body[top["start"]:top["end"]], top["quote"])
        self.assertIn("920 °C", top["conditions"]["temperatures"])
        self.assertIn("45 MPa", top["conditions"]["pressures"])
        self.assertIn("XRD", top["conditions"]["characterizations"])

    def test_crystal_prototype_builds_stoichiometry_and_sop(self):
        from synthesis_prototypes import build_synthesis_prototype

        proto = build_synthesis_prototype("Ag2Se", 300, "minimize", zh=True)
        self.assertEqual(proto["route_family"], "ag_binary_chalcogenide")
        total_g = sum(row["batch_mass_g"] for row in proto["precursors"])
        self.assertAlmostEqual(total_g, 5.0, places=2)
        self.assertGreaterEqual(len(proto["step_rows"]), 5)
        self.assertTrue(all(p["basis"] == "proposed" and p["rationale"] for p in proto["parameters"]))

    def test_review_exports_deduplicates_stems_and_avoids_raw_json_gaps(self):
        from review_exports import export

        out = self.ws / "results" / "rev"
        out.mkdir(parents=True, exist_ok=True)
        review = {
            "topic": "Ag2Se lattice thermal conductivity",
            "papers": [{
                "paper_id": "P1", "title": "Ag2Se thermoelectric", "authors": ["Author A"], "year": 2025,
                "venue": "J. Mater.", "doi": "10.1/x", "doi_url": "https://doi.org/10.1/x", "url": "https://doi.org/10.1/x",
                "evidence": "fulltext", "characters": 100, "finding_excerpt": "SPS improves density.",
                "fulltext": {"path": "x.txt", "sha256": "0" * 64},
            }],
            "duplicates": [],
            "failures": [{"source": "datacite", "query": "Ag2Te thermoelectric", "message": "Request timeout"}],
            "queries": ["Ag2Se thermoelectric"],
            "search_coverage": [{"source": "openalex", "records": 10, "retained": 5, "status": "ok"}],
            "thermal_benchmarks": [],
            "observations": [],
            "mechanisms": [{"mechanism": "phonon scattering", "paper_id": "P1", "evidence": "fulltext", "page": 1, "start": 0, "end": 10}],
            "synthesis": [
                {"process": "synthesis", "formula": "Ag2Se", "conditions": [], "characterization": [], "excerpt": "", "paper_id": "P1", "evidence": "fulltext", "page": 1, "start": 0, "end": 10},
                {"process": "synthesized", "formula": "Ag2Se", "conditions": [], "characterization": [], "excerpt": "", "paper_id": "P1", "evidence": "fulltext", "page": 1, "start": 20, "end": 30},
            ],
            "review_queue": [],
            "notes": [],
        }
        export(review, out, True, ())
        md = (out / "Literature_Review.md").read_text(encoding="utf-8")
        mech_md = (out / "Mechanism_Analysis.md").read_text(encoding="utf-8")
        gaps_md = (out / "Research_Gaps.md").read_text(encoding="utf-8")
        self.assertEqual(mech_md.count("合成与制备工艺"), 1)
        self.assertNotIn('{"source":', gaps_md)
        self.assertIn("| datacite | Ag2Te thermoelectric | Request timeout |", gaps_md)
        self.assertIn("| [1] | 2025 | Ag2Se thermoelectric |", md)


if __name__ == "__main__":
    unittest.main()
