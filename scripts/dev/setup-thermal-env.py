"""Provision the shared Python 3.12 thermal science environment with uv."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache/science-models"
PYTORCH_CPU_INDEX = "https://download.pytorch.org/whl/cpu"
MATTERSIM_SOURCE = {
    "url": "https://files.pythonhosted.org/packages/fd/d4/860edc78d9f2f0b455cbd9a9a00186845c6b2f3694467ba89091870fa690/mattersim-1.2.2.tar.gz",
    "archive": "mattersim-1.2.2.tar.gz",
    "sha256": "b1ce486d4bc3fae38395dd4b16d21486e012aedcce2fec30994d9a19fb80e6e0",
}

COMMON_PACKAGES = [
    "numpy==2.2.6",
    "scipy>=1.12,<2",
    "pandas>=2.1,<3",
    "pymatgen==2025.6.14",
    "ase>=3.23,<4",
    "seekpath>=2.2,<3",
    "phonopy>=2.48,<2.49",
    "phono3py==3.26.0",
    "matplotlib>=3.8,<4",
    "e3nn==0.5.8",
    "pypdf>=5,<8",
    "fonttools>=4.58,<5",
    "python-docx>=1.1,<2",
    "openpyxl>=3.1,<4",
    "reportlab>=4,<5",
]

TORCH_PACKAGES = [
    "torch==2.6.0",
    "torchvision==0.21.0",
    "torchaudio==2.6.0",
]

WINDOWS_MATTER_DEPS = [
    "ziglang==0.14.1",
    "cython>=3,<4",
    "torch-geometric",
    "torchmetrics",
    "torch-ema",
    "torch-runstats",
    "deprecated",
    "loguru",
    "scikit-learn",
]

PROBES = {
    "pdf": "import pypdf, fontTools",
    "docx": "from docx import Document",
    "documents": "import pypdf, fontTools, docx, openpyxl, reportlab",
    "materials": "from pymatgen.core import Structure",
    "ase": "from ase.io import read",
    "crystal": "import torch, scipy, pandas; from pymatgen.core import Structure; assert torch.ones(1).item()==1",
    "matter": "from mattersim.forcefield import MatterSimCalculator; from mattersim.datasets.utils import threebody_indices; import phonopy, seekpath, matplotlib",
    "transport": "from importlib import metadata; from mattersim.forcefield import MatterSimCalculator; import phono3py, phonopy; assert phonopy.__version__.startswith('2.48') and metadata.version('mattersim') == '1.2.2'",
}


def default_env_dir() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("APPDATA", Path.home() / "AppData/Roaming"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library/Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share"))
    return base / "com.kappapilot.app/runtime/thermal-env"


def python_in_venv(env_dir: Path) -> Path:
    return env_dir / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def find_uv(explicit: str | None) -> str:
    if explicit:
        return explicit
    env_uv = os.environ.get("SCIMESH_UV_BIN")
    if env_uv and Path(env_uv).is_file():
        return env_uv
    found = shutil.which("uv")
    if found:
        return found
    raise FileNotFoundError("uv is required to provision the thermal Python 3.12 environment")


def file_sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def ensure_mattersim_sdist(cache_dir: Path) -> Path:
    archive = cache_dir / "sources" / MATTERSIM_SOURCE["archive"]
    archive.parent.mkdir(parents=True, exist_ok=True)
    if archive.is_file() and file_sha256(archive) == MATTERSIM_SOURCE["sha256"]:
        return archive
    tmp = archive.with_suffix(".download")
    print(f"Downloading {MATTERSIM_SOURCE['archive']}...", flush=True)
    req = urllib.request.Request(MATTERSIM_SOURCE["url"], headers={"User-Agent": "KappaPilot-setup/1.0"})
    with urllib.request.urlopen(req, timeout=180) as resp, tmp.open("wb") as out:
        shutil.copyfileobj(resp, out)
    if file_sha256(tmp) != MATTERSIM_SOURCE["sha256"]:
        tmp.unlink(missing_ok=True)
        raise ValueError("mattersim-1.2.2.tar.gz SHA-256 mismatch")
    os.replace(tmp, archive)
    return archive


def build_mattersim_windows(py: Path, cache_dir: Path) -> None:
    probe = "from importlib import metadata; from mattersim.forcefield import MatterSimCalculator; from mattersim.datasets.utils import threebody_indices; assert metadata.version('mattersim') == '1.2.2'"
    if subprocess.run([str(py), "-B", "-c", probe], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
        print("MatterSim Cython kernel already present.", flush=True)
        return
    archive = ensure_mattersim_sdist(cache_dir)
    info = json.loads(
        subprocess.check_output(
            [
                str(py),
                "-B",
                "-c",
                "import json, sys, sysconfig, numpy; print(json.dumps({"
                "'purelib': sysconfig.get_path('purelib'), "
                "'include': sysconfig.get_path('include'), "
                "'numpy_inc': numpy.get_include(), "
                "'base_prefix': sys.base_prefix, "
                "'maj': sys.version_info.major, 'min': sys.version_info.minor}))",
            ],
            text=True,
        )
    )
    site = Path(info["purelib"])
    with TemporaryDirectory(dir=site) as scratch:
        build = Path(scratch)
        package = build / "mattersim"
        with tarfile.open(archive) as upstream:
            for member in upstream:
                parts = PurePosixPath(member.name).parts
                if not member.isfile() or parts[:1] != ("mattersim-1.2.2",) or ".." in parts:
                    continue
                if parts[1:] == ("LICENSE.txt",):
                    target = package / "LICENSE.txt"
                elif parts[1:3] == ("src", "mattersim"):
                    target = package.joinpath(*parts[3:])
                else:
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with upstream.extractfile(member) as src, target.open("wb") as out:
                    shutil.copyfileobj(src, out)
        entry = package / "datasets/utils/threebody_indices.pyx"
        source = build / "threebody_indices.c"
        subprocess.run([str(py), "-m", "cython", "-3", "-o", str(source), str(entry)], check=True)
        dll = Path(info["base_prefix"]) / f"python{info['maj']}{info['min']}.dll"
        output = entry.with_suffix(".pyd")
        cmd = [
            str(py), "-m", "ziglang", "cc", "-target", "x86_64-windows-gnu", "-O2",
            "-shared", "-DMS_WIN64", "-DNPY_NO_DEPRECATED_API=NPY_1_24_API_VERSION",
            "-I" + info["include"], "-I" + info["numpy_inc"],
            str(source), str(dll), "-o", str(output),
        ]
        print("Compiling MatterSim threebody_indices Cython extension via ziglang...", flush=True)
        subprocess.run(cmd, cwd=build, check=True)
        destination = site / "mattersim"
        if destination.exists():
            destination.rename(build / "previous")
        try:
            package.rename(destination)
        except OSError:
            if (build / "previous").exists():
                (build / "previous").rename(destination)
            raise
        dist_info = site / "mattersim-1.2.2.dist-info"
        dist_info.mkdir(parents=True, exist_ok=True)
        (dist_info / "METADATA").write_text("Metadata-Version: 2.1\nName: mattersim\nVersion: 1.2.2\n", encoding="utf-8")
        (dist_info / "INSTALLER").write_text("uv\n", encoding="utf-8")


def verify_probes(py: Path) -> dict[str, bool]:
    results = {}
    for name, code in PROBES.items():
        proc = subprocess.run([str(py), "-B", "-c", code], capture_output=True, text=True)
        results[name] = proc.returncode == 0
        if proc.returncode != 0:
            print(f"[FAIL] probe {name}: {proc.stderr.strip()}", file=sys.stderr)
    return results


def provision(env_dir: Path, uv_bin: str | None, cache_dir: Path, check_only: bool) -> int:
    py = python_in_venv(env_dir)
    if check_only:
        if not py.is_file():
            print(json.dumps({"status": "missing", "envDir": str(env_dir), "python": str(py)}))
            return 2
        probes = verify_probes(py)
        ok = all(probes.values())
        print(json.dumps({"status": "ready" if ok else "incomplete", "envDir": str(env_dir), "python": str(py), "probes": probes}))
        return 0 if ok else 2

    uv = find_uv(uv_bin)
    env_dir.parent.mkdir(parents=True, exist_ok=True)
    if not py.is_file():
        print(f"Creating Python 3.12 environment at {env_dir}...", flush=True)
        try:
            subprocess.run([uv, "venv", str(env_dir), "--python", "3.12", "--allow-existing"], check=True)
        except subprocess.CalledProcessError:
            shutil.rmtree(env_dir, ignore_errors=True)
            subprocess.run([uv, "venv", str(env_dir), "--python", "3.12", "--managed-python", "--allow-existing"], check=True)

    torch_cmd = [uv, "pip", "install", "--python", str(py)]
    if sys.platform != "darwin":
        torch_cmd += ["--index-url", PYTORCH_CPU_INDEX, "--extra-index-url", "https://pypi.org/simple"]
    torch_cmd += TORCH_PACKAGES
    subprocess.run(torch_cmd, check=True)

    pkg_cmd = [uv, "pip", "install", "--python", str(py), *COMMON_PACKAGES]
    if os.name == "nt":
        pkg_cmd += WINDOWS_MATTER_DEPS
    else:
        pkg_cmd += ["mattersim==1.2.2"]
    subprocess.run(pkg_cmd, check=True)

    if os.name == "nt":
        build_mattersim_windows(py, cache_dir)

    probes = verify_probes(py)
    ok = all(probes.values())
    print(json.dumps({"status": "ready" if ok else "incomplete", "envDir": str(env_dir), "python": str(py), "probes": probes}))
    return 0 if ok else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--venv", type=Path, default=default_env_dir(), help="Target virtual environment directory")
    parser.add_argument("--uv", help="Path to uv executable")
    parser.add_argument("--cache", type=Path, default=CACHE, help="Download cache directory")
    parser.add_argument("--check", action="store_true", help="Verify environment without installing")
    args = parser.parse_args()
    return provision(args.venv.expanduser().resolve(), args.uv, args.cache.expanduser().resolve(), args.check)


if __name__ == "__main__":
    raise SystemExit(main())
