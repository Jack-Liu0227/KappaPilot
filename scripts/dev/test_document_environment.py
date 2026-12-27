"""Regression checks for approval, isolation, recovery and concurrent document setup."""
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("document_environment", ROOT / "runtime/core/document_environment.py")
environment = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(environment)


class DocumentEnvironmentTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory(prefix="kappapilot-document-env-")
        self.addCleanup(temporary.cleanup)
        self.workspace = Path(temporary.name).resolve()
        self.installed = False
        self.commands = []
        self.failure = False
        self.base = "fixture-python"
        self.addCleanup(patch.stopall)
        patch.dict(os.environ, {"SCIMESH_DOCUMENTS_PYTHON": "", "SCIMESH_UV_BIN": ""}).start()
        patch.object(environment.shutil, "which", return_value=None).start()
        patch.object(environment, "probe", side_effect=self.probe).start()
        patch.object(environment, "run_install", side_effect=self.install).start()

    def probe(self, python, profile="documents"):
        ready = self.installed and str(python) != self.base
        return {"python": str(python), "missing": [] if ready else list(environment.PROFILE_PACKAGES[profile]),
                "packages": {"reportlab": "4.5.1"} if ready else {}}

    def install(self, args, directory, env):
        self.commands.append(args)
        self.assertEqual(directory, self.workspace)
        if "venv" in args:
            target = Path(args[args.index("venv") + 1])
            binary = environment.venv_python(target)
            binary.parent.mkdir(parents=True)
            binary.touch()
        else:
            if self.failure:
                raise RuntimeError("Fixture package service unavailable")
            time.sleep(0.05)
            self.installed = True

    def test_missing_packages_require_approval_before_any_write(self):
        result = environment.prepare(self.workspace, self.base)
        self.assertEqual(result["status"], "needs_approval")
        self.assertIn("reportlab==4.5.1", result["requirements"])
        self.assertFalse((self.workspace / ".kappapilot").exists())
        self.assertEqual(self.commands, [])

    def test_existing_healthy_interpreter_is_reused(self):
        with patch.object(environment, "probe", return_value={"python": self.base, "missing": [], "packages": {}}):
            result = environment.prepare(self.workspace, self.base, approved=True)
        self.assertFalse(result["installed"])
        self.assertEqual(self.commands, [])

    def test_failed_install_can_resume_and_then_reuses_the_checked_environment(self):
        self.failure = True
        with self.assertRaisesRegex(RuntimeError, "unavailable"):
            environment.prepare(self.workspace, self.base, approved=True)
        active = self.workspace / ".kappapilot/environments/documents/active.json"
        self.assertFalse(active.exists())
        self.failure = False
        result = environment.prepare(self.workspace, self.base, approved=True)
        self.assertTrue(result["installed"])
        self.assertTrue(active.is_file())
        self.assertIn(".kappapilot", Path(result["python"]).parts)
        count = len(self.commands)
        self.assertEqual(environment.prepare(self.workspace, self.base)["status"], "ready")
        self.assertEqual(count, len(self.commands))
        self.assertEqual(sum("venv" in args for args in self.commands), 1)
        self.assertTrue((active.parent / ".gitignore").is_file())

    def test_profile_approval_and_receipts_are_independent(self):
        for profile in ("plotting", "literature"):
            pending = environment.prepare(self.workspace, self.base, profile=profile)
            self.assertEqual(pending["requirements"], list(environment.PROFILE_PACKAGES[profile].values()))
            self.assertFalse((self.workspace / ".kappapilot/environments" / profile).exists())
            ready = environment.prepare(self.workspace, self.base, profile=profile, approved=True)
            self.assertEqual(ready["profile"], profile)
            self.assertTrue((self.workspace / ".kappapilot/environments" / profile / "active.json").is_file())
        with self.assertRaises(ValueError):
            environment.prepare(self.workspace, self.base, profile="../unknown", approved=True)

    def test_concurrent_preparation_installs_once(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(environment.prepare, self.workspace, self.base, approved=True) for _ in range(2)]
            results = [future.result() for future in futures]
        self.assertEqual([result["status"] for result in results], ["ready", "ready"])
        self.assertEqual(sum("install" in args for args in self.commands), 1)

    def test_new_paths_only_resolve_existing_ancestors(self):
        resolve = Path.resolve

        def resolve_existing(path, strict=False):
            self.assertTrue(strict)
            return resolve(path, strict=True)

        relative = Path(".kappapilot/environments/documents")
        with patch.object(Path, "resolve", resolve_existing):
            self.assertEqual(environment.local_path(self.workspace, relative), self.workspace / relative)

    def test_environment_paths_reject_absolute_paths_and_parent_traversal(self):
        for path in (self.workspace.parent, Path("../outside"), Path(".kappapilot/../outside")):
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "escapes"):
                environment.local_path(self.workspace, path)

    def test_installation_lock_waits_for_its_current_holder(self):
        path = self.workspace / "install.lock"
        waiting, acquired = Event(), Event()

        def acquire():
            waiting.set()
            with environment.installation_lock(path):
                acquired.set()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with environment.installation_lock(path):
                future = pool.submit(acquire)
                self.assertTrue(waiting.wait(5))
                self.assertFalse(acquired.wait(0.1))
            future.result(timeout=5)
        self.assertTrue(acquired.is_set())

    def test_corrupt_environment_metadata_can_be_repaired(self):
        folder = self.workspace / ".kappapilot/environments/documents"
        folder.mkdir(parents=True)
        for content in ("interrupted metadata", "[]", '{"schema_version": 1, "generation": null}'):
            with self.subTest(content=content):
                (folder / "active.json").write_text(content, encoding="utf-8")
                result = environment.prepare(self.workspace, self.base, approved=True)
                self.assertEqual(result["status"], "ready")
                self.assertEqual(environment.document_python(self.workspace, self.base), result["python"])

    def test_unverified_imports_cannot_activate_an_environment(self):
        with patch.object(environment, "probe", return_value={"python": self.base, "missing": ["reportlab"], "packages": {}}):
            with self.assertRaisesRegex(RuntimeError, "import checks"):
                environment.prepare(self.workspace, self.base, approved=True)
        self.assertFalse((self.workspace / ".kappapilot/environments/documents/active.json").exists())

    def test_rejects_environment_paths_redirected_outside_the_workspace(self):
        path = self.workspace / ".kappapilot"
        with TemporaryDirectory() as outside:
            try:
                path.symlink_to(outside, target_is_directory=True)
            except OSError:
                self.skipTest("Directory symlinks unavailable")
            with self.assertRaisesRegex(ValueError, "links"):
                environment.prepare(self.workspace, self.base, approved=True)
            self.assertEqual(list(Path(outside).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
