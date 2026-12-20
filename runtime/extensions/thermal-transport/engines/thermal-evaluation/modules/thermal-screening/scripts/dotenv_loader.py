"""Lightweight stdlib .env loader shared by core scientific skills."""
import os
from pathlib import Path


def _parse_dotenv_line(raw):
    line = raw.strip()
    if not line or line.startswith("#"):
        return None
    if line.startswith("export "):
        line = line[7:].strip()
    if "=" not in line:
        return None
    key, value = line.split("=", 1)
    key = key.strip()
    if not key or not key.replace("_", "").isalnum():
        return None
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
        value = value[1:-1]
    else:
        for index, char in enumerate(value):
            if char == "#" and index > 0 and value[index - 1].isspace():
                value = value[:index].rstrip()
                break
    return (key, value) if value else None


def load_skill_dotenv(skill_root=None, workspace_root=None):
    """Populate unset environment variables from <skill_root>/.env then <workspace>/.env."""
    ws_root = (
        Path(workspace_root)
        if workspace_root is not None
        else Path(os.environ.get("SCIMESH_WORKSPACE_ROOT", os.getcwd()))
    )
    candidates = ([Path(skill_root) / ".env"] if skill_root is not None else []) + [ws_root / ".env"]
    seen = set()
    for candidate in candidates:
        resolved = candidate.resolve()
        if resolved in seen or not resolved.is_file():
            continue
        seen.add(resolved)
        for raw in resolved.read_text(encoding="utf-8-sig").splitlines():
            parsed = _parse_dotenv_line(raw)
            if parsed is None:
                continue
            key, value = parsed
            if not os.environ.get(key):
                os.environ[key] = value
