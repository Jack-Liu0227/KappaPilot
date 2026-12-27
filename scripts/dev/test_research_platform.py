"""Exercise the public research interface using synthetic, non-materials data."""
import csv
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2] / "runtime"
CLI = ROOT / "core/research.py"
SPEC = importlib.util.spec_from_file_location("research", CLI)
api = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(api)


class PlatformTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.ws = Path(folder.name).resolve()
        (self.ws / "observations.csv").write_text(
            "id,x,accuracy,cost\n" + "".join(f"s{i},{i},{2*i+1},{i*3}\n" for i in range(10)))
        (self.ws / "choices.csv").write_text("id,x,cost\na,2,1\nb,4,2\nc,3,3\nd,5,6\n")

    def invoke(self, operation, **fields):
        result = api.invoke("core." + operation, fields, workspace=self.ws)
        self.assertIn(result["status"], {"completed", "partial"})
        return Path(result["receipt"]["path"]).parent

    def cli(self, *argv, ok=True):
        proc = subprocess.run([sys.executable, "-B", str(CLI), *argv], text=True, cwd=self.ws,
                              capture_output=True, timeout=40)
        self.assertEqual(proc.returncode, 0 if ok else 1, proc.stderr)
        return json.loads(proc.stdout if ok else proc.stderr)

    def test_bundled_recipe_inputs_run_through_the_final_step(self):
        examples = ROOT.parent / "examples"
        presets = json.loads((examples / "starter-inputs.json").read_text(encoding="utf-8"))
        shutil.copytree(examples / "research-starters", self.ws / "research-starters")
        recipes = json.loads((ROOT / "tools/catalog.json").read_text(encoding="utf-8"))["workflows"]
        for recipe in recipes:
            with self.subTest(recipe=recipe["id"]):
                fields = presets["core/flow-" + recipe["id"]]["inputs"]
                outputs = []
                for index, step in enumerate(recipe["steps"]):
                    prefix = f"s{index}_"
                    values = {key[len(prefix):]: value for key, value in fields.items() if key.startswith(prefix)}
                    for name, binding in step.get("bindings", {}).items():
                        parent, artifact = binding.split("/", 1)
                        values[name] = (outputs[int(parent)] / artifact).as_posix()
                    result = api.invoke(step["tool"], values, workspace=self.ws)
                    self.assertIn(result["status"], {"completed", "partial"})
                    folder = Path(result["receipt"]["path"]).parent
                    self.assertTrue((self.ws / folder / "result.json").is_file())
                    outputs.append(folder)

    def test_generic_project_with_relations_mixed_variables_and_units(self):
        args = dict(question="Which policy should be adopted?", objects="policy\nscenario",
                    relations=[{"from":"scenario", "to":"policy", "kind":"evaluates"}],
                    variables=[{"kind":"integer","name":"steps","bounds":[1,3]},
                               {"kind":"number","name":"rate","bounds":[0,1]},
                               {"kind":"category","name":"mode","choices":["A","B"]}],
                    objectives={"accuracy":"max","cost":"min"}, units={"cost":"seconds"})
        root = self.invoke("plan", **args)
        project = api.read_json(self.ws / root / "project.json")
        self.assertEqual(project["objects"][1]["relations"][0]["to"], "policy")
        self.assertEqual(project["designSpace"]["variables"], args["variables"])
        for change in (dict(objects="scenario"), dict(variables=[{"kind":"integer","name":"x","bounds":[2,1]}]),
                       dict(units={"unknown":"seconds"})):
            with self.assertRaises(ValueError):
                self.invoke("plan", **{**args, **change})

    def test_independent_review_report_and_replay(self):
        docs = self.ws / "papers"
        docs.mkdir()
        content = "Accuracy increased by 1.25 points. A second sentence."
        for filename in ("one.txt", "one-copy.md", "two.txt"):
            (docs / filename).write_text(content if filename != "two.txt" else "Second result on accuracy.")
        (docs / "invalid.pdf").write_bytes(b"Not a PDF")
        out = self.invoke("review", papers="papers", topic="accuracy")
        data = api.read_json(self.ws / out / "evidence.json")
        self.assertEqual([len(data[k]) for k in ("papers","duplicates","unreadable")], [2,1,1])
        self.assertIn("1.25", data["papers"][0]["passages"][0]["quote"])
        receipt = (out / "result.json").as_posix()
        self.invoke("report", receipt=receipt, title="Evidence")
        self.assertNotEqual(self.cli("repeat", receipt)["receipt"]["path"], receipt)
        (docs / "one.txt").write_text("Changed")
        self.assertIn("Source changed", self.cli("repeat", receipt, ok=False)["error"])
        with self.assertRaises(ValueError):
            self.invoke("report", receipt=receipt, title="Stale")

    def test_core_review_prepares_document_python_only_for_pdfs(self):
        papers = self.ws / "papers"
        papers.mkdir()
        (papers / "text.txt").write_text("Accuracy improved.", encoding="utf-8")
        prepare = Mock(return_value={"status": "ready", "python": "document-python"})
        fields = {"papers": "papers", "topic": "accuracy"}
        with patch.dict(sys.modules, {"pypdf": None, "document_environment": SimpleNamespace(prepare=prepare)}):
            result = api.invoke("core.review", fields, workspace=self.ws, prepare_environment=True)
            self.assertEqual(result["status"], "completed")
            prepare.assert_not_called()
            (papers / "record.pdf").write_bytes(b"%PDF-fixture")
            response = subprocess.CompletedProcess([], 0, stdout=json.dumps(["The accuracy measured 85 points."]))
            with patch.object(subprocess, "run", return_value=response) as extract:
                result = api.invoke("core.review", fields, workspace=self.ws, prepare_environment=True)
            prepare.assert_called_once_with(self.ws, approved=True)
            self.assertEqual(extract.call_args.args[0][0], "document-python")
        self.assertEqual(result["status"], "completed")
        evidence = api.read_json(self.ws / result["artifacts"]["evidence.json"]["path"])
        passage = next(p for p in evidence["papers"] if p["source"]["path"].endswith(".pdf"))["passages"][0]
        self.assertEqual((passage["page"], passage["quote"]), (1, "The accuracy measured 85 points."))

    def test_model_screen_experiment_feedback(self):
        for tool in ("profile","correlation"):
            self.invoke(tool, table="observations.csv")
        self.invoke("plot", table="observations.csv", x="cost", y="accuracy")
        fit = self.invoke("fit", table="observations.csv", features="x", target="accuracy", unit="points", penalty=0)
        self.assertAlmostEqual(api.read_json(self.ws / fit / "model.json")["holdoutMAE"], 0)
        pred = self.invoke("predict", table="choices.csv", model=(fit / "model.json").as_posix())
        predictions = api.read_json(self.ws / pred / "predictions.json")["predictions"]
        self.assertEqual(predictions[0]["type"], "Prediction")
        self.assertAlmostEqual(predictions[0]["value"], 5)
        front = self.invoke("rank", table=(pred / "predictions.csv").as_posix(),
                            objectives={"prediction":"max","cost":"min"}, constraints={"cost":[None,4]})
        with (self.ws / front / "front.csv").open() as stream:
            self.assertEqual({x["id"] for x in csv.DictReader(stream)}, {"a","b"})
        protocol = self.invoke("experiment", table=(front / "front.csv").as_posix(), control="baseline",
                               property="accuracy", unit="points", conditions={"scenario":"fixed"}, replicates=2)
        proposal = (protocol / "protocol.json").as_posix()
        self.assertEqual(api.read_json(self.ws / proposal)["execution"], "unexecuted")
        with (self.ws / protocol / "measurements.csv").open() as stream:
            sheet = list(csv.DictReader(stream))
        self.assertEqual(len(sheet), 6)
        previous = {}
        for index in range(2):
            target = f"sheet{index}.csv"
            row = sheet[index]
            row.update(value=str(index+1), evidence=f"test{index}.txt")
            (self.ws / row["evidence"]).write_text(row["value"])
            with (self.ws / target).open("w", newline="") as stream:
                writer = csv.DictWriter(stream, fieldnames=list(row))
                writer.writeheader()
                writer.writerow(row)
            batch = self.invoke("feedback", protocol=proposal, measurements=target, **previous)
            previous = {"previous": (batch / "round.json").as_posix()}
        result = api.read_json(self.ws / previous["previous"])
        self.assertEqual(result["round"], 2)
        self.assertEqual([r["origin"] for r in result["observations"]], ["measured"]*2)
        with self.assertRaisesRegex(ValueError, "new sample"):
            self.invoke("feedback", protocol=proposal, measurements="sheet0.csv", **previous)

    def test_infeasible_constraints_and_paths(self):
        root = self.invoke("rank", table="choices.csv", objectives={"x":"min"}, constraints={"x":[None,0]})
        self.assertEqual(api.read_json(self.ws / root / "result.json")["status"], "partial")
        for path in ("/outside", "../outside", "missing"):
            with self.assertRaises(ValueError):
                self.invoke("profile", table=path)
        with self.assertRaises(ValueError):
            api.invoke("core.profile", {"table":"choices.csv"}, "../escape", workspace=self.ws)
        with self.assertRaises(ValueError):
            api.invoke("core.profile", {"table":"choices.csv"}, version=2, workspace=self.ws)

    def test_fixture_plugin_discovery_disable_and_collision(self):
        with TemporaryDirectory() as installation:
            root = Path(installation).resolve()
            shutil.copytree(ROOT / "tools", root / "tools")
            folder = root / "extensions" / "domains" / "fixture"
            folder.mkdir(parents=True)
            tool = dict(id="fixture.count", title="Count", permission="approval", version=1, skill="data-modeling",
                        handler="count.py", environment="python", outputs=["count.json"],
                        fields=[dict(key="table",label="Dataset",kind="file",required=True)])
            extension = dict(id="fixture", title="Fixture", schemaVersion=1, version=1, tools=[tool],
                             workflows=[dict(id="fixture-flow", title="Test", package="core",
                                             steps=[dict(tool="core.profile"), dict(tool="fixture.count")])])
            api.write_json(folder / "extension.json", extension)
            (folder / "count.py").write_text("def run(ctx):\n    ctx.save('count.json', len(ctx.rows()))\n    return {'summary':'Counted'}\n")
            flows = api.catalog(self.ws, root)[2]
            self.assertEqual(next(f for f in flows if f["id"] == "fixture-flow")["package"], "fixture")
            result = api.invoke("fixture.count", {"table":"choices.csv"}, workspace=self.ws, root=root)
            self.assertEqual(api.read_json(self.ws / result["artifacts"]["count.json"]["path"]), 4)
            settings = self.ws / ".kappapilot"
            settings.mkdir()
            api.write_json(settings / "research-extensions.json", ["core","fixture"])
            _, tools, flows = api.catalog(self.ws, root)
            self.assertIn("core.plan", tools)
            self.assertNotIn("fixture.count", tools)
            self.assertNotIn("fixture-flow", [f["id"] for f in flows])
            with self.assertRaisesRegex(ValueError, "Unavailable"):
                api.invoke("fixture.count", {}, workspace=self.ws, root=root)
            api.write_json(settings / "research-extensions.json", [])
            tool["id"] = "core.plan"
            api.write_json(folder / "extension.json", extension)
            with self.assertRaisesRegex(ValueError, "duplicate"):
                api.catalog(self.ws, root)

    def test_core_installation_and_release_resources(self):
        with TemporaryDirectory() as installation:
            root = Path(installation).resolve()
            for name in ("core", "tools"):
                shutil.copytree(ROOT / name, root / name)
            def execute(*args):
                proc = subprocess.run([sys.executable, "-B", str(root / "core/research.py"), *args],
                                      cwd=self.ws, capture_output=True, text=True, timeout=30)
                self.assertEqual(proc.returncode, 0, proc.stderr or proc.stdout)
                return json.loads(proc.stdout)
            manifest = execute("list")
            self.assertEqual([p["id"] for p in manifest["packages"]], ["core"])
            self.assertEqual(len(manifest["tools"]), 11)
            self.assertEqual(len(manifest["workflows"]), 5)
            result = execute("run", "core.profile", "--inputs", '{"table":"observations.csv"}')
            self.assertEqual(result["status"], "completed")
            self.assertTrue((self.ws / result["receipt"]["path"]).is_file())
        repo = ROOT.parent
        desktop = api.read_json(repo / "apps/desktop/src-tauri/tauri.conf.json")["bundle"]["resources"]
        sidecars = (repo / "scripts/dev/sidecars.mjs").read_text(encoding="utf-8")
        release = (repo / "scripts/release/package-osd.sh").read_text(encoding="utf-8")
        for name in ("core", "tools", "extensions"):
            self.assertEqual(desktop[f"../../../runtime/{name}"], f"research/{name}/")
            self.assertIn(f'["runtime/{name}", "research/{name}"]', sidecars)
            self.assertIn(f"copy_resource runtime/{name} research/{name}", release)

    def test_role_guides_match_current_skill_names(self):
        agents = ROOT / "agent-profile/agent"
        reviewer = (agents / "reviewer.md").read_text(encoding="utf-8")
        for role, modules in {"scientific-reporting": ["traceability-review", "stats-integrity"],
                              "experiment-design": ["domain-check"]}.items():
            self.assertIn(role, reviewer)
            for module in modules:
                self.assertIn(module, reviewer)
                self.assertTrue((ROOT / "skills/core" / role / "modules" / module / "GUIDE.md").is_file())
        shared = [ROOT / "harness/AGENTS.md", *(agents / f"{role}.md" for role in
                  ("data-analyst", "experiment-planner", "literature-researcher", "reviewer"))]
        shared.extend((ROOT / "skills/core").glob("*/SKILL.md"))
        for path in shared:
            self.assertNotRegex(path.read_text(encoding="utf-8").lower(),
                                r"thermal-transport|thermal\.|ai4kappa|phono3py|materials-project|热导率", path)

    def test_six_roles_and_thermal_manifests(self):
        catalog = self.cli("list")
        roles = {p.parent.name for p in (ROOT / "skills/core").rglob("SKILL.md")}
        self.assertEqual(len(roles), 6)
        self.assertEqual(roles, {tool["skill"] for tool in catalog["tools"]})
        thermal = next(pkg for pkg in catalog["packages"] if pkg["id"] == "thermal-transport")
        sections = thermal["catalogSections"]
        self.assertEqual(len(sections), 5)
        members = [tool for section in sections for tool in section.get("tools", [])]
        owners = {tool["id"]: tool["package"] for tool in catalog["tools"]}
        self.assertEqual(len(members), len(set(members)))
        self.assertTrue({tool for tool, owner in owners.items() if owner == thermal["id"]}.issubset(members))
        for tool in members:
            self.assertIn(owners[tool], [thermal["id"], *thermal["requires"]], tool)
        self.assertEqual(api._validate_override_map({"local": {"tier": "domain", "package": thermal["id"], "section": "screening"}}, "skills")["local"]["section"], "screening")
        with self.assertRaises(ValueError):
            api._validate_override_map({"local": {"tier": "capability", "section": "screening"}}, "skills")
        pkg_roots = {path.parent.resolve() for path, _, _ in api._package_sources(ROOT)}
        for package in catalog["packages"]:
            if package["id"] == "core":
                continue
            pkg_dir = next(r for r in pkg_roots if r.name == package["id"])
            for kind, field, folder in (("agent", "specialists", "agents"), ("command", "commands", "commands")):
                for name in package[field]:
                    direct = pkg_dir / folder / (name + ".md")
                    nested = pkg_dir / "profile" / kind / (name + ".md")
                    self.assertTrue(direct.is_file() or nested.is_file(), name)
                    self.assertFalse((ROOT / "agent-profile" / kind / (name + ".md")).exists(), name)
            for skill_id in package["skills"]:
                self.assertTrue((pkg_dir / "skills" / skill_id / "SKILL.md").is_file(), skill_id)
        for tool in catalog["tools"]:
            if tool["package"] != "thermal-transport":
                continue
            engine = ROOT / "extensions/domains/thermal-transport/engines" / tool["engine"]
            self.assertTrue((engine / "scripts/runtime.py").is_file())
            ops = api.read_json(engine / "references/runtime.json")["operations"]
            code = (engine / "scripts" / ops[tool["operation"]]["script"]).read_text(encoding="utf-8")
            for helper in ("common.py", "matter_model.py"):
                shared = (engine / "scripts" / ops[tool["operation"]]["script"]).parent / helper
                if not shared.is_file() and tool["id"] == "thermal.design":
                    shared = engine.parent / "thermal-evaluation/modules/thermal-screening/scripts" / helper
                if shared.is_file():
                    code += shared.read_text(encoding="utf-8")
            for key in ["out-dir", *[f["key"] for f in tool["fields"]]]:
                self.assertTrue("--"+key in code, f"{tool['id']} missing {key}")
        settings = self.ws / ".kappapilot"
        settings.mkdir()
        api.write_json(settings / "research-extensions.json", ["thermal-transport"])
        remaining_pkgs = {t["package"] for t in self.cli("list")["tools"]}
        self.assertNotIn("thermal-transport", remaining_pkgs)
        self.assertEqual(remaining_pkgs, {"core", "materials-atomistic", "literature-deep", "synthesis-core"})
        self.assertIn("Unavailable", self.cli("run", "thermal.study", ok=False)["error"])
        # Disabling a capability dependency cascades to domain extensions that require it.
        api.write_json(settings / "research-extensions.json", ["materials-atomistic"])
        cascaded = self.cli("list")
        thermal_pkg = next(p for p in cascaded["packages"] if p["id"] == "thermal-transport")
        self.assertFalse(thermal_pkg["enabled"])
        self.assertEqual(thermal_pkg["missingDependencies"], ["materials-atomistic"])
        self.assertNotIn("thermal.study", {t["id"] for t in cascaded["tools"]})
        api.write_json(settings / "research-extensions.json",
                       ["thermal-transport", "materials-atomistic", "literature-deep", "synthesis-core"])
        self.assertTrue(all(t["package"] == "core" for t in self.cli("list")["tools"]))
        self.invoke("profile", table="observations.csv")

    def test_capability_extensions_typed_artifacts_and_mode_validation(self):
        catalog = self.cli("list")
        tiers = {p["id"]: p["tier"] for p in catalog["packages"]}
        self.assertEqual(tiers, {
            "core": "core",
            "materials-atomistic": "capability",
            "literature-deep": "capability",
            "synthesis-core": "capability",
            "research-infra": "capability",
            "thermal-transport": "domain",
        })
        all_skills = {s for p in catalog["packages"] for s in p.get("skills", [])}
        self.assertTrue({
            "materials-search", "crystal-generation", "materials-novelty",
            "structure-optimization", "phase-stability", "phonon-analysis",
            "literature-search", "paper-analysis", "synthesis-planning",
            "workflow-composer", "remote-compute", "modal-run",
            "thermal-conductivity", "thermal-screening", "research-report",
        }.issubset(all_skills))
        self.assertTrue(any(d["id"] == "structure-relax-phonon" for d in catalog.get("templateDefinitions", [])))
        by_id = {t["id"]: t for t in catalog["tools"]}
        for tid in ("materials.search", "materials.crystal", "materials.structure",
                    "materials.stability", "materials.phonon", "literature.deep", "synthesis.plan"):
            self.assertIn(tid, by_id)
            self.assertEqual(by_id[tid]["exposure"], ["ui", "workflow", "agent"])
        self.assertEqual(by_id["materials.structure"]["executionProfile"], "local-gpu")
        self.assertEqual(by_id["thermal.transport"]["executionProfile"], "remote-async")
        self.assertEqual(by_id["literature.deep"]["executionProfile"], "local-fast")

        # Mode-conditional parameter validation rejects missing inputs for the chosen mode.
        with self.assertRaisesRegex(ValueError, "Missing required input"):
            api.invoke("literature.deep", {"mode": "search"}, workspace=self.ws)
        with self.assertRaisesRegex(ValueError, "Missing required input"):
            api.invoke("materials.stability", {"mode": "ehull"}, workspace=self.ws)
        with self.assertRaisesRegex(ValueError, "Missing required input"):
            api.invoke("synthesis.plan", {"mode": "template"}, workspace=self.ws)

        # End-to-end single-tool runs via literature.deep + synthesis.plan + core.report.
        (self.ws / "paper.txt").write_text("Ag2Se measured lattice thermal conductivity at 300 K is 1.1 W/mK.",
                                            encoding="utf-8")
        imported = api.invoke("literature.deep", {"mode": "import", "input": "paper.txt"}, workspace=self.ws)
        self.assertEqual(imported["status"], "completed")
        self.assertEqual(imported["typedArtifacts"]["paper_catalog"]["artifactType"], "literature/catalog")
        self.assertEqual(imported["typedArtifacts"]["paper_table"]["artifactType"], "property/table")

        segment = api.invoke("literature.deep", {"mode": "read", "input": "paper.txt", "start": 0, "length": 16},
                             workspace=self.ws)
        self.assertEqual(segment["typedArtifacts"]["text_segment"]["artifactType"], "literature/segment")
        seg_doc = api.read_json(self.ws / segment["typedArtifacts"]["text_segment"]["path"])
        self.assertEqual(seg_doc["text"], "Ag2Se measured l")

        tpl = api.invoke("synthesis.plan", {"mode": "template", "candidate-id": "cand-1", "origin": "generated"},
                         workspace=self.ws)
        self.assertEqual(tpl["status"], "partial")
        self.assertEqual(tpl["typedArtifacts"]["plan_template"]["artifactType"], "experiment/plan-template")

        # core.report must verify a ResearchRun receipt that carries typedArtifacts.
        report = self.invoke("report", receipt=imported["receipt"]["path"], title="Literature import report")
        self.assertTrue((self.ws / report / "report.md").is_file())

    def test_multi_typed_artifacts_and_metadata_validation(self):
        with TemporaryDirectory() as installation:
            root = Path(installation).resolve()
            shutil.copytree(ROOT / "tools", root / "tools")
            folder = root / "extensions/capabilities/relax-demo"
            folder.mkdir(parents=True)
            api.write_json(folder / "extension.json", {
                "schemaVersion": 1, "id": "relax-demo", "title": "Relax Demo", "version": 1, "tier": "capability",
                "tools": [{
                    "id": "demo.relax", "title": "Demo relax", "skill": "data-modeling", "version": 1,
                    "handler": "adapter.py", "permission": "approval", "environment": "python",
                    "executionProfile": "local-gpu", "exposure": ["ui", "workflow"],
                    "outputs": ["artifact_manifest.json"],
                    "fields": [{"key": "cif", "label": "CIF", "kind": "file", "required": True, "accepts": ["structure/cif"]}],
                }],
            })
            (folder / "adapter.py").write_text(
                "def run(ctx):\n"
                "    (ctx.out / 'relaxed.cif').write_text('data_Ag2Se\\n', encoding='utf-8')\n"
                "    ctx.save('relaxation.json', {'converged': True})\n"
                "    typed = {\n"
                "        'relaxed_cif': {'path': 'relaxed.cif', 'artifactType': 'structure/cif'},\n"
                "        'relaxation_report': {'path': 'relaxation.json', 'artifactType': 'energy/relaxation'},\n"
                "    }\n"
                "    ctx.save('artifact_manifest.json', {'typedArtifacts': typed})\n"
                "    return {'summary': 'Relaxed structure', 'typedArtifacts': typed}\n",
                encoding="utf-8",
            )
            (self.ws / "input.cif").write_text("data_raw\n", encoding="utf-8")
            run = api.invoke("demo.relax", {"cif": "input.cif"}, workspace=self.ws, root=root)
            self.assertEqual(run["typedArtifacts"]["relaxed_cif"]["artifactType"], "structure/cif")
            self.assertEqual(run["typedArtifacts"]["relaxation_report"]["artifactType"], "energy/relaxation")
            report = api.invoke("core.report", {"receipt": run["receipt"]["path"], "title": "Relaxed check"},
                                workspace=self.ws, root=root)
            self.assertEqual(report["status"], "completed")

            bad = api.read_json(folder / "extension.json")
            bad["tools"][0]["executionProfile"] = "unknown-profile"
            api.write_json(folder / "extension.json", bad)
            with self.assertRaisesRegex(ValueError, "executionProfile"):
                api.catalog(self.ws, root)

    def test_folder_portability_across_three_tiers(self):
        with TemporaryDirectory() as installation:
            root = Path(installation).resolve()
            shutil.copytree(ROOT / "tools", root / "tools")
            cap = root / "extensions/capabilities/base-sim"
            dom = root / "extensions/domains/solid-electrolyte"
            for d in (cap / "units/echo-op", cap / "skills/base-skill", dom / "units", dom / "skills", dom / "agents", dom / "workflows"):
                d.mkdir(parents=True, exist_ok=True)
            api.write_json(cap / "extension.json", {"id": "base-sim", "title": "Base Sim", "version": 1, "schemaVersion": 1, "tools": []})
            api.write_json(dom / "extension.json", {
                "id": "solid-electrolyte", "title": "Solid Electrolyte", "version": 1, "schemaVersion": 1,
                "requires": ["base-sim"], "skills": ["base-skill"], "tools": [],
                "starters": [{"id": "elyte-flow", "title": "Screen solid electrolyte", "template": "elyte-flow"}],
            })
            api.write_json(cap / "units/echo-op/tool.json", {
                "id": "sim.echo", "title": "Echo Op", "skill": "data-modeling", "skills": ["base-skill", "data-modeling"],
                "version": 1, "permission": "approval", "environment": "python",
                "executionProfile": "local-fast", "exposure": ["ui", "workflow", "agent"],
                "fields": [{"key": "tag", "label": "Tag", "kind": "text", "required": True}],
                "outputs": ["echo.json"],
            })
            (cap / "units/echo-op/adapter.py").write_text(
                "def run(ctx):\n    ctx.save('echo.json', {'tag': ctx.inputs['tag']})\n    return {'summary': 'Echo ' + ctx.inputs['tag']}\n",
                encoding="utf-8",
            )
            (cap / "skills/base-skill/SKILL.md").write_text("---\nname: base-skill\ndescription: Base\n---\n", encoding="utf-8")
            second = root / "extensions/domains/crystal-audit"
            second.mkdir(parents=True)
            api.write_json(second / "extension.json", {
                "id": "crystal-audit", "title": "Crystal audit", "version": 1, "schemaVersion": 1,
                "requires": ["base-sim"], "skills": ["base-skill"],
            })
            (dom / "agents/electrolyte-designer.md").write_text("---\ndescription: Electrolyte expert\nskills: [base-skill]\n---\n", encoding="utf-8")
            api.write_json(dom / "workflows/elyte-flow.json", {
                "schemaVersion": 2, "title": "Electrolyte screen", "goal": "Screen", "nodes": [],
                "limits": {"maxParallelNodes": 1, "maxNodes": 4, "maxAttempts": 1, "maxAssignments": 4},
            })

            res1 = api.invoke("sim.echo", {"tag": "tier2"}, workspace=self.ws, root=root)
            self.assertEqual(res1["status"], "completed")
            pkgs, tools, _ = api.catalog(self.ws, root)
            self.assertEqual(tools["sim.echo"]["package"], "base-sim")
            self.assertEqual(next(p for p in pkgs if p["id"] == "base-sim")["tier"], "capability")
            self.assertEqual(next(p for p in pkgs if p["id"] == "solid-electrolyte")["tier"], "domain")
            self.assertEqual([p["id"] for p in pkgs if "base-skill" in p["providedSkills"]], ["base-sim"])
            self.assertEqual({p["id"] for p in pkgs if "base-skill" in p["skills"]}, {"base-sim", "solid-electrolyte", "crystal-audit"})
            duplicate = second / "skills/base-skill"
            shutil.copytree(cap / "skills/base-skill", duplicate)
            with self.assertRaisesRegex(ValueError, "Duplicate skill"):
                api.catalog(self.ws, root)
            shutil.rmtree(duplicate)

            # Move the unit folder and skill folder from L2 capability -> L3 domain with zero config edits.
            shutil.move(str(cap / "units/echo-op"), str(dom / "units/echo-op"))
            shutil.move(str(cap / "skills/base-skill"), str(dom / "skills/base-skill"))
            pkgs2, tools2, _ = api.catalog(self.ws, root)
            self.assertEqual(tools2["sim.echo"]["package"], "solid-electrolyte")
            self.assertIn("base-skill", next(p for p in pkgs2 if p["id"] == "solid-electrolyte")["skills"])
            res2 = api.invoke("sim.echo", {"tag": "tier3"}, workspace=self.ws, root=root)
            self.assertEqual(res2["status"], "completed")

            # Move the unit folder to L1 core (runtime/tools/units) with zero config edits.
            shutil.move(str(dom / "units/echo-op"), str(root / "tools/units/echo-op"))
            _, tools3, _ = api.catalog(self.ws, root)
            self.assertEqual(tools3["sim.echo"]["package"], "core")
            res3 = api.invoke("sim.echo", {"tag": "tier1"}, workspace=self.ws, root=root)
            self.assertEqual(res3["status"], "completed")


if __name__ == "__main__":
    unittest.main()
