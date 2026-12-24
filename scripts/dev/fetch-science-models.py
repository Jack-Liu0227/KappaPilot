"""Download pinned scientific weights without installing or importing ML packages."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
CORE = ROOT / "runtime/extensions/domains/thermal-transport/engines"
CACHE = ROOT / ".cache/science-models"
AI4KAPPA = "https://raw.githubusercontent.com/Jack-Liu0227/AI4Kappa/de1608c9cae3c934d43324cd01904ffd7e546142/"
MATSCOPE = "https://raw.githubusercontent.com/crjia111/MatScope/50840c3fa7e6b994e6cfa3444aa1f350d985db50/"
CRYSTAL_ARCHIVE = "https://zenodo.org/api/records/10642388/files/crystallm_v1_small.tar.gz/content"
CRYSTAL_MIRROR = ("https://media.githubusercontent.com/media/crjia111/MatScope/"
                  "50840c3fa7e6b994e6cfa3444aa1f350d985db50/runtime/skills/core/crystal-generation/models/ckpt.pt")
CRYSTAL_ARCHIVE_MD5 = "0221fbcd166bddb17f75be8a610892f3"


def digest(path, algorithm="sha256"):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).hexdigest()


def checked_path(path):
    resolved = path.resolve()
    if not resolved.is_relative_to(ROOT.resolve()):
        raise ValueError("Model preparation path escapes the repository")
    return resolved


def download(url, destination):
    destination = checked_path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    curl = shutil.which("curl.exe" if os.name == "nt" else "curl")
    if not curl:
        raise RuntimeError("curl is required to download weights")
    print(f"Downloading {destination.name}", flush=True)
    subprocess.run([
        curl, "--fail", "--location", "--silent", "--show-error", "--retry", "4",
        "--retry-delay", "2", "--connect-timeout", "30", "--max-time", "1800",
        "--continue-at", "-", "--output", str(destination), url,
    ], check=True)


def module_dir(skill):
    owner = "materials-design" if skill == "crystal-generation" else "thermal-evaluation"
    return CORE / owner / "modules" / skill


def assets(skill, group):
    config = json.loads((module_dir(skill) / "references/runtime.json").read_text(encoding="utf-8"))
    return config["assets"][group]


def place(source, destination, expected):
    destination = checked_path(destination)
    if digest(source) != expected:
        raise ValueError("Downloaded asset SHA-256 mismatch: " + source.name)
    if destination.is_file() and digest(destination) == expected:
        return
    if destination.exists():
        raise ValueError("An existing model has a different hash: " + str(destination.relative_to(ROOT)))
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = checked_path(destination.with_name(destination.name + ".download"))
    shutil.copyfile(source, temporary)
    try:
        if digest(temporary) != expected:
            raise ValueError("Staged model SHA-256 mismatch")
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def receipt(skill, name, expected, url, license_name):
    path = checked_path(module_dir(skill) / "models" / name)
    if not path.is_file() or digest(path) != expected:
        raise ValueError("Model is missing or has the wrong hash: " + str(path.relative_to(ROOT)))
    print(f"Verified {skill}/{name}: {path.stat().st_size:,} bytes", flush=True)
    return {"path": path.relative_to(ROOT).as_posix(), "size": path.stat().st_size,
            "sha256": expected, "sourceUrl": url, "license": license_name}


def prepare(check_only=False):
    records = []
    for item in assets("thermal-conductivity", "kappa"):
        name, expected = item["name"], item["sha256"]
        source = "root_dir/" if name == "atom_init.json" else "model/"
        url = AI4KAPPA + source + quote(name)
        target = module_dir("thermal-conductivity") / "models" / name
        if not check_only and not (target.is_file() and digest(target) == expected):
            cached = CACHE / name
            if not (cached.is_file() and digest(cached) == expected):
                download(url, cached)
            place(cached, target, expected)
        records.append(receipt("thermal-conductivity", name, expected, url, item["license"]))

    item = assets("structure-optimization", "matter")[0]
    name, expected = item["name"], item["sha256"]
    url = MATSCOPE + "runtime/skills/core/structure-optimization/models/" + quote(name)
    target = module_dir("structure-optimization") / "models" / name
    if not check_only and not (target.is_file() and digest(target) == expected):
        cached = CACHE / name
        if not (cached.is_file() and digest(cached) == expected):
            download(url, cached)
        place(cached, target, expected)
    for skill in ("structure-optimization", "phonon-analysis"):
        if not check_only:
            place(target, module_dir(skill) / "models" / name, expected)
        records.append(receipt(skill, name, expected, url, "MIT"))

    item = assets("crystal-generation", "crystal")[0]
    name, expected = item["name"], item["member_sha256"]
    target = module_dir("crystal-generation") / "models" / name
    mirror = CACHE / "crystallm-pinned-ckpt.pt"
    crystal_url = CRYSTAL_ARCHIVE
    if not check_only and not (target.is_file() and digest(target) == expected):
        cached = CACHE / name
        if not (cached.is_file() and digest(cached) == expected):
            archive = CACHE / "crystallm_v1_small.tar.gz"
            try:
                if not (archive.is_file() and digest(archive, "md5") == CRYSTAL_ARCHIVE_MD5):
                    download(CRYSTAL_ARCHIVE, archive)
            except subprocess.CalledProcessError:
                # Only transfer failures can use the pinned, byte-identical checkpoint.
                if not (mirror.is_file() and digest(mirror) == expected):
                    download(CRYSTAL_MIRROR, mirror)
                cached = mirror
                crystal_url = CRYSTAL_MIRROR
            else:
                if digest(archive, "md5") != CRYSTAL_ARCHIVE_MD5:
                    raise ValueError("CrystaLLM official archive checksum mismatch")
                # Read only the expected regular-file member. Never extract archive paths.
                with tarfile.open(archive, "r:gz") as bundle:
                    members = [member for member in bundle if member.isfile() and Path(member.name).name == name]
                    if len(members) != 1:
                        raise ValueError("CrystaLLM archive must contain exactly one checkpoint")
                    stream = bundle.extractfile(members[0])
                    if stream is None:
                        raise ValueError("CrystaLLM checkpoint could not be read")
                    with stream, checked_path(cached).open("wb") as output:
                        shutil.copyfileobj(stream, output)
        place(cached, target, expected)
    elif mirror.is_file() and digest(mirror) == expected:
        crystal_url = CRYSTAL_MIRROR
    records.append(receipt("crystal-generation", name, expected, crystal_url, "CC BY 4.0"))
    if not check_only:
        report = checked_path(CACHE / "download-receipts.json")
        report.write_text(json.dumps({"schemaVersion": 1, "verifiedAt": datetime.now(timezone.utc).isoformat(),
                                      "environmentInstalled": False, "assets": records}, indent=2) + "\n", encoding="utf-8")
    print(f"Verified {len(records)} asset locations. No Python environment or dependencies were installed.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify local weights without downloading or writing")
    prepare(parser.parse_args().check)
