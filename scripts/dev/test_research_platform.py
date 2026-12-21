"""Exercise the public research interface using synthetic, non-materials data."""
import csv
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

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
            folder = root / "extensions" / "fixture"
            folder.mkdir(parents=True)
            tool = dict(id="fixture.count", title="Count", permission="approval", version=1, skill="data-modeling",
                        handler="count.py", environment="python", outputs=["count.json"],
                        fields=[dict(key="table",label="Dataset",kind="file",required=True)])
            extension = dict(id="fixture", title="Fixture", schemaVersion=1, version=1, tools=[tool],
                             workflows=[dict(id="fixture-flow",title="Test",steps=[dict(tool="fixture.count")])])
            api.write_json(folder / "extension.json", extension)
            (folder / "count.py").write_text("def run(ctx):\n    ctx.save('count.json', len(ctx.rows()))\n    return {'summary':'Counted'}\n")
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
            self.assertEqual(len(manifest["workflows"]), 4)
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
        self.assertIn("thermal.study", {tool["id"] for tool in catalog["tools"]})
        for package in catalog["packages"]:
            if package["id"] == "core":
                continue
            folder = ROOT / "extensions" / package["id"] / "profile"
            for kind, field in (("agent", "specialists"), ("command", "commands")):
                for name in package[field]:
                    self.assertTrue((folder / kind / (name + ".md")).is_file(), name)
                    self.assertFalse((ROOT / "agent-profile" / kind / (name + ".md")).exists(), name)
        for tool in catalog["tools"]:
            if tool["package"] != "thermal-transport":
                continue
            engine = ROOT / "extensions/thermal-transport/engines" / tool["engine"]
            self.assertTrue((engine / "scripts/runtime.py").is_file())
            ops = api.read_json(engine / "references/runtime.json")["operations"]
            code = (engine / "scripts" / ops[tool["operation"]]["script"]).read_text()
            for helper in ("common.py", "matter_model.py"):
                shared = (engine / "scripts" / ops[tool["operation"]]["script"]).parent / helper
                if not shared.is_file() and tool["id"] == "thermal.design":
                    shared = engine.parent / "thermal-evaluation/modules/thermal-screening/scripts" / helper
                if shared.is_file():
                    code += shared.read_text()
            for key in ["out-dir", *[f["key"] for f in tool["fields"]]]:
                self.assertTrue("--"+key in code, f"{tool['id']} missing {key}")
        settings = self.ws / ".kappapilot"
        settings.mkdir()
        api.write_json(settings / "research-extensions.json", ["thermal-transport"])
        self.assertTrue(all(t["package"] == "core" for t in self.cli("list")["tools"]))
        self.assertIn("Unavailable", self.cli("run", "thermal.study", ok=False)["error"])
        self.invoke("profile", table="observations.csv")


if __name__ == "__main__":
    unittest.main()
