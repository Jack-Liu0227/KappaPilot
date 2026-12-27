"""Check controlled scientific environment profiles and prepare approved workspace-local interpreters."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

PROFILE_PACKAGES = json.loads(Path(__file__).with_name("dependency-profiles.json").read_text(encoding="utf-8"))
PACKAGES = PROFILE_PACKAGES["documents"]
PROBE = """
from importlib import import_module, metadata
import json, sys
packages = json.loads(sys.argv[1])
versions, missing = {}, []
for module, requirement in packages.items():
    package = requirement.split('==')[0].split('>=')[0]
    try:
        import_module(module)
        versions[package] = metadata.version(package)
    except Exception:
        missing.append(module)
print(json.dumps({'python': sys.executable, 'version': list(sys.version_info[:3]),
                  'packages': versions, 'missing': missing}))
"""


def _resolve_profile(profile):
    if profile not in PROFILE_PACKAGES:
        raise ValueError(f"Unsupported environment profile: {profile}")
    return PROFILE_PACKAGES[profile]


def probe(python, profile="documents"):
    packages = _resolve_profile(profile)
    try:
        result = subprocess.run([str(python), "-B", "-c", PROBE, json.dumps(packages)],
                                capture_output=True, text=True, encoding="utf-8", timeout=45)
        data = json.loads(result.stdout.strip().splitlines()[-1])
        if result.returncode == 0 and isinstance(data.get("missing"), list):
            return data
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        pass
    return {"python": str(python), "missing": list(packages), "packages": {}}


def local_path(workspace, path):
    """Reject writable environment directories redirected outside this workspace."""
    workspace = Path(workspace).resolve(strict=True)
    path = Path(path)
    if path.anchor or ".." in path.parts:
        raise ValueError("Document environment escapes the workspace")
    path = workspace / path
    for parent in (path, *path.parents):
        if parent == workspace:
            break
        if parent.is_symlink() or (hasattr(parent, "is_junction") and parent.is_junction()):
            raise ValueError("Document environment directories cannot be links")
    # Resolve an existing ancestor to avoid Windows prefix changes during mkdir.
    existing = path
    while not existing.exists():
        existing = existing.parent
    if not existing.resolve(strict=True).is_relative_to(workspace):
        raise ValueError("Document environment escapes the workspace")
    return path


def venv_python(directory):
    return directory / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def profile_python(workspace, profile="documents", fallback=None):
    """Resolve a previously prepared profile interpreter without installing anything."""
    _resolve_profile(profile)
    workspace = Path(workspace).resolve(strict=True)
    env_var = "SCIMESH_DOCUMENTS_PYTHON" if profile == "documents" else f"SCIMESH_PROFILE_{profile.upper()}_PYTHON"
    explicit = os.environ.get(env_var)
    if explicit and Path(explicit).is_file() and not probe(explicit, profile)["missing"]:
        return explicit
    folder = local_path(workspace, f".kappapilot/environments/{profile}")
    active = local_path(workspace, folder.relative_to(workspace) / "active.json")
    if active.is_file():
        try:
            data = json.loads(active.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            data = {}
        if not isinstance(data, dict) or data.get("schema_version") != 1:
            return str(fallback or sys.executable)
        generation = data.get("generation", "")
        if not isinstance(generation, str) or not re.fullmatch(r"env-[a-f0-9]{16}", generation):
            return str(fallback or sys.executable)
        python = venv_python(local_path(workspace, folder.relative_to(workspace) / generation))
        if python.is_file() and not probe(python, profile)["missing"]:
            return str(python)
    return str(fallback or sys.executable)


def document_python(workspace, fallback=None):
    """Resolve a previously prepared documents interpreter without installing anything."""
    return profile_python(workspace, "documents", fallback)


@contextmanager
def installation_lock(path):
    with path.open("a+b") as stream:
        if os.name == "nt":
            import msvcrt

            def lock():
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)

            def unlock():
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            def lock():
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)

            def unlock():
                fcntl.flock(stream, fcntl.LOCK_UN)
        deadline = time.monotonic() + 300
        while True:
            try:
                lock()
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise RuntimeError("Document dependencies are being prepared by another run. Retry this step.")
                time.sleep(0.2)
        try:
            yield
        finally:
            unlock()


def run_install(args, directory, env):
    result = subprocess.run(list(map(str, args)), cwd=directory, env=env,
                            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
    if result.returncode:
        detail = re.sub(r"(https?://)[^\s/@]+:[^\s/@]+@", r"\1[redacted]@", result.stderr[-1200:])
        raise RuntimeError("Environment preparation failed. " + detail)


def prepare(workspace, python=None, *, approved=False, profile="documents"):
    packages = _resolve_profile(profile)
    workspace = Path(workspace).resolve(strict=True)
    selected = profile_python(workspace, profile, python)
    current = probe(selected, profile)
    if not current["missing"]:
        return {"status": "ready", "profile": profile, "installed": False, **current}
    if not approved:
        return {"status": "needs_approval", "profile": profile, "installed": False, "requirements": list(packages.values()), **current}
    folder = local_path(workspace, f".kappapilot/environments/{profile}")
    folder.mkdir(parents=True, exist_ok=True)
    local_path(workspace, folder.relative_to(workspace) / ".gitignore").write_text("*\n", encoding="utf-8")
    with installation_lock(local_path(workspace, folder.relative_to(workspace) / "install.lock")):
        selected = profile_python(workspace, profile, python)
        current = probe(selected, profile)
        if not current["missing"]:
            return {"status": "ready", "profile": profile, "installed": False, **current}
        identity = {"profile": profile, "python": selected, "requirements": list(packages.values())}
        generation = "env-" + hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()[:16]
        target = local_path(workspace, folder.relative_to(workspace) / generation)
        binary = venv_python(target)
        uv = os.environ.get("SCIMESH_UV_BIN") or shutil.which("uv")
        env = {**os.environ, "PYTHONNOUSERSITE": "1", "PYTHONUTF8": "1", "UV_HTTP_TIMEOUT": "30",
               "UV_CACHE_DIR": str(local_path(workspace, folder.relative_to(workspace) / "cache")),
               "PIP_CACHE_DIR": str(local_path(workspace, folder.relative_to(workspace) / "cache")),
               "PIP_DISABLE_PIP_VERSION_CHECK": "1"}
        if not binary.is_file():
            args = ([uv, "--no-config", "venv", str(target), "--python", selected, "--no-python-downloads"] if uv else
                    [selected, "-B", "-m", "venv", str(target)])
            run_install(args, workspace, env)
        if probe(binary, profile)["missing"]:
            args = ([uv, "--no-config", "pip", "install", "--python", str(binary), "--reinstall"] if uv else
                    [str(binary), "-B", "-m", "pip", "install", "--force-reinstall", "--disable-pip-version-check"])
            run_install([*args, *packages.values()], workspace, env)
        checked = probe(binary, profile)
        if checked["missing"]:
            raise RuntimeError(f"Profile '{profile}' environment failed its import checks after installation. Retry this step.")
        record = {"schema_version": 1, "profile": profile, "generation": generation, "requirements": identity["requirements"], **checked}
        temporary = local_path(workspace, folder.relative_to(workspace) / "active.tmp")
        temporary.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
        os.replace(temporary, local_path(workspace, folder.relative_to(workspace) / "active.json"))
        return {"status": "ready", "profile": profile, "installed": True, **checked}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("doctor", "prepare"))
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--profile", default="documents", choices=tuple(sorted(PROFILE_PACKAGES)))
    args = parser.parse_args()
    result = prepare(args.workspace, args.python, approved=args.action == "prepare", profile=args.profile)
    print(json.dumps(result, ensure_ascii=True))
    return 0 if result["status"] == "ready" else 3


if __name__ == "__main__":
    raise SystemExit(main())
