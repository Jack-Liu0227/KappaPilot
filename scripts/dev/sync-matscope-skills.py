"""Verify or refresh the curated, pinned MatScope source integration."""
import argparse
import hashlib
import json
from pathlib import Path
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "runtime/skills/matscope-source.json"


def source_digest(content):
    # Git may check out text with CRLF on Windows. Source identity here ignores
    # only line-ending conversion; upstream Git blob checks remain byte-exact.
    return hashlib.sha256(content.replace(b"\r\n", b"\n")).hexdigest()


def adapt(path, content):
    if path.endswith("/scripts/runtime_assets.py") and b"def prepare(cache, config, kind, args, env, repair):" in content:
        text = content.decode("utf-8")
        text = text.replace(
            "def prepare(cache, config, kind, args, env, repair):\n",
            "def prepare(cache, config, kind, args, env, repair):\n    from common import workspace_path\n    for flag in ('--model-dir', '--model-path', '--atom-init'):\n        supplied = option(args, flag)\n        if supplied:\n            workspace_path(supplied)\n",
        )
        if path.endswith("thermal-conductivity/scripts/runtime_assets.py"):
            text = text.replace(
                'model = ROOT.parent / "structure-optimization" / "models" / "mattersim-v1.0.0-1M.pth"',
                'model = Path(option(args, "--model-path") or ROOT.parent / "structure-optimization" / "models" / "mattersim-v1.0.0-1M.pth").resolve()',
            )
        return text.encode("utf-8")
    if path.endswith("thermal-screening/scripts/workflow.py"):
        text = content.decode("utf-8")
        text = text.replace('"research-synthesizer", "primary"}', '"research-synthesizer", "primary", "materials-designer", "materials-recommender", "thermal-conductivity", "data-analyst"}')
        return text.encode("utf-8")
    if path.endswith("/scripts/runtime.py") and b"def environment(profile, device):" in content:
        text = content.decode("utf-8")
        text = text.replace(
            'VENV_PYTHON = PROJECT_ROOT / ".venv" / (\n    "Scripts/python.exe" if os.name == "nt" else "bin/python"\n)',
            '_LOCAL_VENV = PROJECT_ROOT / ".venv" / (\n    "Scripts/python.exe" if os.name == "nt" else "bin/python"\n)\n_MANAGED_PY = os.environ.get("SCIMESH_SCIENCE_PYTHON")\nVENV_PYTHON = (\n    _LOCAL_VENV\n    if _LOCAL_VENV.is_file() or not (_MANAGED_PY and Path(_MANAGED_PY).is_file())\n    else Path(_MANAGED_PY)\n)',
        )
        text = text.replace(
            "def environment(profile, device):\n",
            "def environment(profile, device):\n    if profile is None:\n        return Path(sys.executable), []\n",
        )
        # A broken scientific interpreter must not hang the preflight forever.
        text = text.replace("stderr=subprocess.DEVNULL,\n    )", "stderr=subprocess.DEVNULL, timeout=60,\n    )")
        return text.encode("utf-8")
    if path.endswith("/references/runtime.json"):
        config = json.loads(content)
        # OpenCode owns reasoning and model credentials. These upstream calls
        # require a separate provider and are deliberately unavailable here.
        config["operations"] = {
            key: value for key, value in config["operations"].items()
            if value.get("resource") not in {"chat", "google-embedding"}
        }
        return (json.dumps(config, indent=2) + "\n").encode()
    if path.endswith("/SKILL.md"):
        text = content.decode("utf-8")
        if "## Execution" in text:
            text = text.split("## Execution", 1)[0].rstrip() + "\n"
        skill = path.split("/")[3]
        if skill == "literature-knowledge":
            text = text.replace(
                "description: Build and query a persistent semantic index of a selected paper collection with source IDs and Unicode character offsets.",
                "description: Plan source-linked literature evidence indices; semantic execution is deferred pending a provider-independent embedding connector.",
            )
            start = text.index("# Literature evidence index")
            text = text[:start] + """# Literature evidence index

The upstream semantic index requires Google's embedding service. Its index-papers
and search-knowledge operations are disabled here until a provider-independent
embedding connector exists. Use workspace paper catalogs, extracted source text,
literal searches and the literature specialist instead. Preserve source IDs and
Unicode offsets. Missing semantic indexing does not block ordinary reading or
thermal research. This skill is currently an instructions-only capability.
"""
        text = text.replace("Use plan-search only when an OpenAI-compatible service is configured.", "Use the configured OpenCode agent to plan searches. The separate plan-search operation is disabled.")
        text = text.replace("analyze-paper optionally uses the configured compatible service; otherwise the current agent reads the extracted evidence directly.", "The separate analyze-paper operation is disabled; the current OpenCode agent reads the extracted evidence directly.")
        text = text.replace("`run_science_skill`", "the approved skill CLI")
        text = text.replace("run_science_skill", "the approved skill CLI")
        text = text.replace("Query running jobs with the approved skill CLI status", "Inspect existing host workflow attempts and execution.json for running jobs")
        text = text.replace("Query running jobs with `the approved skill CLI status`", "Inspect existing host workflow attempts and execution.json for running jobs")
        text = text.replace("The research-synthesizer owns report/reflection production.", "The data-analyst owns report/reflection production.")
        start = text.find("Always provide a candidate-oriented conclusion:")
        end = text.find("Use tables for single", start)
        if start >= 0 and end >= 0:
            text = text[:start] + "Report no validated recommendation when the evidence does not support one. " + text[end:]
        start = text.find("For schema version 2 element-driven research")
        end = text.find("## Recommendation semantics", start)
        if start >= 0 and end >= 0:
            text = text[:start] + text[end:]
        text += """
## Workbench integration

Discover this skill's actual path and available operations in
`references/runtime.json`. The MatScope host tool is not included.
Use the existing OpenCode agent, approved command execution, and hybrid workflow
host. From the workspace root, invoke `<python> <skill>/scripts/runtime.py
doctor <operation> --json`, then `run <operation> <arguments>` only after the
doctor succeeds. Missing packages or models block computation. Never install
dependencies, download assets, or switch to a remote service automatically.

Use `.venv/Scripts/python.exe` on Windows and `.venv/bin/python` on macOS/Linux
for scientific operations. Standard-library operations can run their operation
script with the available Python interpreter directly. Keep input paths inside
the active workspace and pass a distinct `--out-dir results/<run>/<stage>`.
Preserve result.json, execution.json when present, logs, hashes, and failures.
The existing workflow host owns scheduling, approval, retries, and run identity;
optional thermal checkpoints are artifact records, not another scheduler.

Reasoning uses the configured OpenCode model. Upstream operations requiring a
separate chat provider or Google embedding are excluded from this integration.
Use the available literature specialist for interpretation and search planning.
Model weights are not bundled; verify their source terms and pinned hashes
before an approved preparation action. An upstream reference to a bundled model
does not mean its weights are present in this workbench. All results must distinguish
measurements, model estimates, transport simulations, and proposals.
"""
        return text.encode("utf-8")
    return content


def check(manifest):
    failures = []
    for record in manifest["files"]:
        path = ROOT / record["path"]
        if not path.is_file() or source_digest(path.read_bytes()) != record["sha256"]:
            failures.append(record["path"])
    if failures:
        raise ValueError("Missing or changed integrated sources: " + ", ".join(failures))
    print(f"Verified {len(manifest['files'])} integrated files at {manifest['commit'][:7]}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh", action="store_true", help="Download and adapt the pinned sources")
    parser.add_argument("--source-dir", type=Path, help="Use an already downloaded upstream source tree")
    args = parser.parse_args()
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if args.refresh:
        staged = []
        for record in manifest["files"]:
            if record.get("localAdaptation"):
                content = (ROOT / record["path"]).read_bytes()
                if source_digest(content) != record["sha256"]:
                    raise ValueError("Local adaptation mismatch: " + record["path"])
                staged.append((record["path"], content))
                continue
            if args.source_dir:
                content = (args.source_dir / record["upstreamPath"]).read_bytes()
            else:
                url = f"{manifest['rawBase']}/{manifest['commit']}/{record['upstreamPath']}"
                for attempt in range(3):
                    try:
                        with urllib.request.urlopen(url, timeout=45) as response:
                            content = response.read()
                        break
                    except OSError:
                        if attempt == 2:
                            raise
                        time.sleep(1)
            blob = b"blob " + str(len(content)).encode() + b"\0" + content
            if hashlib.sha1(blob).hexdigest() != record["gitBlob"]:
                raise ValueError("Upstream blob mismatch: " + record["upstreamPath"])
            adapted = adapt(record["upstreamPath"], content)
            if source_digest(adapted) != record["sha256"]:
                raise ValueError("Adaptation mismatch: " + record["path"])
            staged.append((record["path"], adapted))
        for relative, content in staged:
            target = ROOT / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
    check(manifest)


if __name__ == "__main__":
    main()
