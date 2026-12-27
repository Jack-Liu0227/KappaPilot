"""Tests for exemplar mining, auto-offset tiered citations, survey figures, and MD/PDF/LaTeX exports."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
LIT_SCRIPTS = ROOT / "runtime/extensions/domains/thermal-transport/engines/literature-review/scripts"
PA_SCRIPTS = ROOT / "runtime/extensions/domains/thermal-transport/engines/literature-review/modules/paper-analysis/scripts"
LS_SCRIPTS = ROOT / "runtime/extensions/domains/thermal-transport/engines/literature-review/modules/literature-search/scripts"
TS_SCRIPTS = ROOT / "runtime/extensions/domains/thermal-transport/engines/thermal-evaluation/modules/thermal-screening/scripts"


class PublicationReviewTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="kp-pub-review-")
        self.ws = Path(self.tmp.name).resolve()
        self.prev_cwd = Path.cwd()
        os.chdir(self.ws)
        os.environ["SCIMESH_WORKSPACE_ROOT"] = str(self.ws)
        os.environ["SCIMESH_RESEARCH_DIR"] = str(ROOT / "runtime")
        sys.path[:0] = [str(p) for p in (TS_SCRIPTS, PA_SCRIPTS, LS_SCRIPTS, LIT_SCRIPTS, ROOT / "runtime/core") if str(p) not in sys.path]
        import common
        common.PROJECT_ROOT = self.ws
        common.RESULTS_ROOT = self.ws / "results"

    def tearDown(self):
        os.chdir(self.prev_cwd)
        self.tmp.cleanup()

    def test_exemplar_structure_extraction_and_offline_blueprint(self):
        from review_exemplars import build_blueprint, extract_structure_profile, mine

        sample_review = (
            "Abstract\nThis comprehensive review examines solid-state phonon engineering across 90 studies.\n\n"
            "1 Introduction\nAs shown in Fig. 1 and Table 1, low thermal conductivity arises from anharmonicity [1, 2].\n"
            "2 Taxonomy of Scattering Mechanisms\nDetails in Fig. 2 and Table 2 [3-5].\n"
            "3 Quantitative Benchmarks\nComparisons are listed in Table 3 [6].\n"
            "4 Open Challenges and Outlook\nFuture directions remain open [7].\n"
            "References\n[1] Example.\n"
        )
        profile = extract_structure_profile(sample_review, "Sample Review")
        self.assertEqual(profile["citation_style"], "numbered")
        self.assertEqual(profile["figure_count_est"], 2)
        self.assertEqual(profile["table_count_est"], 3)
        self.assertGreaterEqual(len(profile["headings"]), 4)

        bp = build_blueprint("phonon engineering", [{"paper_id": "ex1", "title": "Sample Review", "structure": profile}], target_venue="Nature Reviews")
        self.assertEqual(bp["venue_preset"], "nature-reviews")
        self.assertEqual(bp["exemplars_analyzed"], 0)  # word_count < 400 in tiny fixture

        receipt = mine("phonon engineering", self.ws / "results/ex", target_venue="IEEE Survey", offline=True)
        self.assertEqual(receipt["venue_preset"], "ieee-survey")
        self.assertTrue((self.ws / "results/ex/style_blueprint.json").is_file())
        self.assertTrue((self.ws / "results/ex/Style_Blueprint.md").is_file())

    def test_auto_offset_tiered_citations_and_structured_manuscript_export(self):
        from pypdf import PdfReader
        import build_review
        import verify_notes

        papers_dir = self.ws / "papers"
        papers_dir.mkdir()
        (papers_dir / "p1.txt").write_text(
            "DOI: 10.1000/test1\n"
            "Introduction. Ag2Se measured lattice thermal conductivity at 300 K was 0.45 W/mK due to soft cation modes.\n",
            encoding="utf-8",
        )
        (papers_dir / "p2.txt").write_text(
            "DOI: 10.1000/test2\n"
            "Results. Cu2Se calculated lattice thermal conductivity at 300 K was 0.62 W/mK via anharmonic scattering.\n",
            encoding="utf-8",
        )
        catalog = self.ws / "catalog.json"
        catalog.write_text(json.dumps({
            "papers": [
                {"paper_id": "abs1", "title": "Paywalled high-k review", "doi": "10.1000/abs1", "year": 2025,
                 "venue": "Nature Reviews Materials", "authors": ["Alice Smith", "Bob Lee"], "volume": "9", "issue": "2", "pages": "101-115",
                 "abstract": "Phonon engineering decouples electron and heat transport across chalcogenides."},
            ]
        }), encoding="utf-8")

        sys.argv = ["build_review", "--topic", "Phonon engineering in chalcogenides", "--input", "papers", "catalog.json",
                    "--language", "en", "--out-dir", "results/intake", "--formats"]
        intake = build_review.run()
        self.assertEqual(intake["unique_papers"], 3)
        self.assertEqual(intake["full_texts"], 2)

        ev = json.loads((self.ws / "results/intake/Evidence.json").read_text(encoding="utf-8"))
        from review_sources import collect
        exported = "results/intake/papers.json"
        reused, _, failures, _, _ = collect([exported], self.ws / "results/literature-review-cache/text")
        self.assertEqual(failures, [])
        self.assertEqual([(p["paper_id"], p.get("source"), p.get("fulltext")) for p in reused],
                         [(p["paper_id"], p.get("source"), p.get("fulltext")) for p in ev["papers"]])
        by_doi = {p.get("doi"): p for p in ev["papers"]}
        p1_id = by_doi["10.1000/test1"]["paper_id"]
        p2_id = by_doi["10.1000/test2"]["paper_id"]
        abs_id = by_doi["10.1000/abs1"]["paper_id"]

        # Omit start/end and sha256; verify_notes resolves exact offsets automatically and accepts tiered abstract citations.
        notes_doc = {
            "manuscript": {
                "title": "Phonon Engineering in Chalcogenide Thermoelectrics: Mechanisms and Benchmarks",
                "venue_style": "Nature Reviews Materials style",
                "authors": ["KappaPilot Synthesis"],
                "abstract": "We synthesize transport mechanisms and lattice thermal conductivity benchmarks across chalcogenides.",
                "keywords": ["phonon engineering", "chalcogenides", "lattice thermal conductivity"],
                "highlights": ["Decoupling carrier mobility from phonon transport via intrinsic anharmonicity."],
                "sections": [
                    {
                        "id": "introduction",
                        "heading": "Introduction",
                        "paragraphs": [
                            {
                                "text": f"Controlling phonon transport is fundamental to thermoelectric efficiency [{abs_id}].",
                                "citations": [{"paper_id": abs_id, "quote": "Phonon engineering decouples electron and heat transport"}],
                            },
                            {"equation": r"zT=\frac{S^2\sigma T}{\kappa}", "number": 7},
                        ],
                    },
                    {
                        "id": "mechanisms",
                        "heading": "Anharmonicity and Lattice Dynamics",
                        "subsections": [
                            {
                                "heading": "Soft-mode Scattering in Silver and Copper Chalcogenides",
                                "subsections": [{"heading": "Mode lifetimes", "paragraphs": ["Only like conditions can be compared."]}],
                                "paragraphs": [
                                    {
                                        "text": "Ag2Se achieves ultralow lattice thermal conductivity through soft cation modes while Cu2Se exhibits strong anharmonicity.",
                                        "citations": [
                                            {"paper_id": p1_id, "quote": "soft cation modes"},
                                            {"paper_id": p2_id, "quote": "anharmonic scattering"},
                                        ],
                                    }
                                ],
                                "tables": [
                                    {
                                        "caption": "Representative 300 K Chalcogenide Benchmarks",
                                        "headers": ["Formula", "kL [W/(m K)]", "Mechanism", "Ref."],
                                        "rows": [
                                            ["Ag2Se", "0.45", "Soft Ag+ modes", f"[{p1_id}]"],
                                            ["Cu2Se", "0.62", "Anharmonic scattering", f"[{p2_id}]"],
                                        ],
                                        "notes": "Values compiled from verified corpus texts.",
                                    }
                                ],
                            }
                        ],
                    },
                ],
                "conclusion": "Standardized metrology across polymorphs remains a priority.",
            },
            "notes": [],
        }
        source_doc = json.dumps(notes_doc, indent=2)
        (self.ws / "notes.json").write_text(source_doc, encoding="utf-8")

        import research as api
        verified = api.invoke("literature.deep", {"mode": "verify_notes", "evidence": "results/intake/Evidence.json",
                              "notes": "notes.json"}, workspace=self.ws)
        self.assertEqual((self.ws / "notes.json").read_text(encoding="utf-8"), source_doc)
        self.assertTrue((self.ws / verified["typedArtifacts"]["verified_notes"]["path"]).is_file())

        v_res = verify_notes.verify("results/intake/Evidence.json", "notes.json", self.ws / "results/verify", write_back=True)
        self.assertEqual(v_res["cited_unique_papers"], 3)
        self.assertEqual(v_res["cited_by_tier"]["fulltext"], 2)
        self.assertEqual(v_res["cited_by_tier"]["abstract"], 1)

        resolved = json.loads((self.ws / "notes.json").read_text(encoding="utf-8"))
        c0 = resolved["manuscript"]["sections"][1]["subsections"][0]["paragraphs"][0]["citations"][0]
        self.assertIsInstance(c0["start"], int)
        self.assertEqual(len(c0["sha256"]), 64)

        # The same short, correctly cited dossier remains available as a brief. Both full-review
        # workflows assess it before revision and enforce the result on the actual publish inputs.
        assessment = api.invoke("literature.deep", {"mode": "assess_depth", "evidence": "results/intake/Evidence.json",
                                "notes": "notes.json"}, workspace=self.ws)
        depth_path = self.ws / assessment["typedArtifacts"]["depth_report"]["path"]
        self.assertFalse(json.loads(depth_path.read_text(encoding="utf-8"))["ready"])
        with self.assertRaisesRegex(ValueError, "Manuscript needs revision"):
            api.invoke("literature.deep", {"mode": "publish", "topic": ev["topic"], "language": "en",
                       "intake": "results/intake/Evidence.json", "notes": "notes.json",
                       "publication-review": True, "formats": "pdf"}, "results/rejected", workspace=self.ws)
        self.assertFalse((self.ws / "results/rejected/engine/Literature_Review.pdf").exists())

        sys.argv = [
            "build_review", "--topic", "Phonon engineering in chalcogenides",
            "--intake", "results/intake/Evidence.json", "--notes", "notes.json",
            "--language", "en", "--out-dir", "results/final",
            "--formats", "pdf", "xlsx", "figures", "audit", "latex",
        ]
        pub = build_review.run()
        out = self.ws / "results/final"
        md = (out / "Literature_Review.md").read_text(encoding="utf-8")
        audit = (out / "Evidence_Audit.md").read_text(encoding="utf-8")

        # Clean academic manuscript: no internal tags, resolved inline citations, embedded figures & tables.
        self.assertNotIn("[Full text]", md)
        self.assertNotIn("[全文已核验]", md)
        self.assertNotIn(p1_id, md)
        self.assertIn("![Figure", md)
        self.assertIn("**Table 1.", md)
        self.assertIn(r"\tag{7}", md)
        self.assertIn("#### 2.1.1 Mode lifetimes", md)
        self.assertIn("[1] Alice Smith, Bob Lee", md)
        self.assertIn("**9**(2), 101-115", md)
        self.assertNotIn("fig_screening_summary", md)
        self.assertIn("fig_screening_summary", audit)
        self.assertIn("Evidence Provenance and Retrieval Audit", audit)
        self.assertIn("abstract", audit)

        self.assertTrue((out / "Literature_Review.pdf").is_file())
        self.assertGreaterEqual(len(PdfReader(out / "Literature_Review.pdf").pages), 1)
        self.assertIn("(7)", "".join(page.extract_text() for page in PdfReader(out / "Literature_Review.pdf").pages))
        self.assertTrue((out / "figures/fig_screening_summary.png").is_file())
        self.assertTrue((out / "figures/fig_benchmarks.png").is_file())
        self.assertTrue((out / "latex/main.tex").is_file())
        self.assertTrue((out / "latex/References.bib").is_file())
        tex = (out / "latex/main.tex").read_text(encoding="utf-8")
        self.assertIn(r"\begin{abstract}", tex)
        self.assertIn(r"\bibliography{References}", tex)
        self.assertIn(r"\tag{7}", (out / "latex/sections/01.tex").read_text(encoding="utf-8"))
        self.assertIn(r"\subsubsection{Mode lifetimes}", (out / "latex/sections/02.tex").read_text(encoding="utf-8"))
        self.assertIn("latex/main.tex", pub["outputs"])

    def test_reference_order_equation_and_column_layout(self):
        from io import BytesIO
        from pypdf import PdfReader
        from latex_export import _tex
        from review_exports import narrative, pdf

        papers = [{"paper_id": f"P00{i}", "title": f"Paper {i}"} for i in range(5)]
        review = {"topic": "Test", "papers": papers, "manuscript": {"sections": [{"heading": "Observations", "paragraphs": [
            {"text": "First [P003].", "citations": [{"paper_id": "P002"}]},
            {"text": "Second [P000, P001]."},
        ]}]}}
        blocks = narrative(review, False)
        self.assertIn(("body", "First [1, 2]."), blocks)
        keys = [b[2] for b in blocks if b[0] == "reference"]
        self.assertEqual(keys, ["P003", "P002", "P000", "P001"])
        self.assertEqual(_tex("[1–4]", keys), r"\cite{P003,P002,P000,P001}")
        text = "Column marker appears in the body of the article. " * 4
        content = [("title", "Column geometry"), ("heading", "Observations")] + [("body", text)] * 26
        reader = PdfReader(BytesIO(pdf(content, False, base_dir=self.ws)))
        coords = []

        def position(value, cm, tm, font, size):
            if "Column marker" in value:
                coords.append(tm[4] * cm[0] + tm[5] * cm[2] + cm[4])

        reader.pages[0].extract_text(visitor_text=position)
        self.assertTrue(any(x < 80 for x in coords))
        self.assertTrue(any(x > 290 for x in coords))

    def test_local_exemplar_and_abstract_quote_through_public_interface(self):
        import research as api
        from reportlab.pdfgen.canvas import Canvas
        from review_evidence import _verify_citations

        ref = self.ws / "published review.pdf"
        canvas = Canvas(str(ref))
        canvas.setTitle("A published review")
        for i in range(4):
            canvas.drawString(40, 750, f"{i + 1} Material strategies")
            for line in range(14):
                canvas.drawString(40, 720 - 14 * line, "Structure and measurement conditions affect comparisons between different material systems.")
            canvas.showPage()
        canvas.save()
        result = api.invoke("literature.deep", {"mode": "exemplars", "topic": "Transport", "target-venue": "RSC",
                            "exemplar-pdf": ref.name, "offline": True}, workspace=self.ws)
        blueprint = json.loads((self.ws / result["typedArtifacts"]["style_blueprint"]["path"]).read_text(encoding="utf-8"))
        self.assertEqual(blueprint["exemplars_analyzed"], 1)
        self.assertEqual(blueprint["exemplar_papers"][0]["title"], "A published review")
        with self.assertRaisesRegex(ValueError, "abstract"):
            _verify_citations([{"paper_id": "P001", "quote": "Unsupported value"}], {"P001": {"abstract": "Original result"}})

    def test_depth_excludes_duplicate_prose_and_non_body_material_in_both_languages(self):
        from review_depth import measure_depth

        for zh, text in [(False, "Density enters the conversion of diffusivity into conductivity."),
                         (True, "样品的实测密度直接影响热扩散率与热导率之间的换算。")]:
            para = {"text": text, "citations": [{"paper_id": "P1", "quote": "measured density", "start": 0,
                                                  "end": 16, "evidence_tier": "fulltext"}]}
            manuscript = {"sections": [{"heading": "Analysis", "paragraphs": [para]}]}
            small = measure_depth(manuscript, zh)
            self.assertGreater(small["prose_page_equivalents"], 0)
            padding = text * 3000
            manuscript.update(abstract=padding, highlights=[padding], tables=[{"caption": padding}], notes=[padding])
            manuscript["sections"][0]["paragraphs"] += [para] * 500 + [{"text": padding}, {"equation": padding}]
            manuscript["sections"].append({"heading": "References", "paragraphs": [para] * 500})
            padded = measure_depth(manuscript, zh)
            self.assertFalse(padded["ready"])
            self.assertEqual(padded["prose_page_equivalents"], small["prose_page_equivalents"])
            self.assertEqual(padded["repeated_sentences_excluded"], 500)

    def test_rendered_body_pages_exclude_reference_only_pages(self):
        from io import BytesIO
        from pypdf import PdfReader
        from review_exports import pdf

        for zh, prose in [(False, "The matched control measures total heat flow."), (True, "对照样品测得的是总热流。")]:
            parts = [("title", "Ag2Se"), ("abstract", prose), ("heading", "1. Ag2Se", "introduction"),
                     ("body", prose), ("heading", "References")]
            parts.extend(("reference", f"[{n}] {prose} " * 4, str(n)) for n in range(1, 105))
            pagination = {}
            doc = PdfReader(BytesIO(pdf(parts, zh, base_dir=self.ws, pagination=pagination)))
            self.assertEqual(pagination["total_pages"], len(doc.pages))
            self.assertGreater(len(doc.pages), 1)
            self.assertEqual(pagination["body_pages"], [1])

    def test_literature_deep_agent_tool_modes(self):
        import research as api

        (self.ws / "p.txt").write_text("Phonon transport in SiGe shows strong alloy scattering at 300 K.", encoding="utf-8")
        (self.ws / "notes.json").write_text(json.dumps({
            "manuscript": {
                "title": "SiGe Phonon Scattering Review",
                "abstract": "Brief synthesis of SiGe alloy scattering.",
                "sections": [
                    {
                        "id": "mechanisms",
                        "heading": "Alloy Scattering",
                        "paragraphs": [{"text": "SiGe displays strong alloy scattering.", "citations": []}],
                    }
                ],
            },
            "notes": [],
        }), encoding="utf-8")

        pub = api.invoke(
            "literature.deep",
            {
                "mode": "publish",
                "topic": "SiGe phonon transport",
                "input": "p.txt",
                "notes": "notes.json",
                "language": "en",
                "formats": "pdf audit latex",
            },
            workspace=self.ws,
        )
        self.assertIn(pub["status"], ("completed", "partial"))
        self.assertEqual(pub["typedArtifacts"]["review_markdown"]["artifactType"], "report/markdown")
        self.assertEqual(pub["typedArtifacts"]["review_pdf"]["artifactType"], "report/pdf")
        self.assertEqual(pub["typedArtifacts"]["evidence_audit"]["artifactType"], "report/markdown")
        self.assertEqual(pub["typedArtifacts"]["latex_main"]["artifactType"], "report/latex")
        from zipfile import ZipFile
        with ZipFile(self.ws / pub["typedArtifacts"]["latex_bundle"]["path"]) as project:
            self.assertIsNone(project.testzip())
            self.assertTrue({"main.tex", "References.bib", "sections/01.tex"} <= set(project.namelist()))


if __name__ == "__main__":
    unittest.main()
