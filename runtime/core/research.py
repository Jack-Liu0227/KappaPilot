"""Workspace-local CLI for the same versioned operations used by the desktop."""
import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
import re
import runpy
import sys
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
ID = re.compile(r"[a-z][a-z0-9.-]{0,79}")
FORMAT = 1


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2) + "\n", encoding="utf-8")


def safe(root, name):
    raw = Path(name)
    if not name or raw.is_absolute() or raw.drive or ".." in raw.parts:
        raise ValueError(f"Expected a relative workspace path: {name}")
    dest = (root / raw).resolve()
    if not dest.is_relative_to(root):
        raise ValueError("Path escapes its root")
    return dest


def disabled(workspace):
    state = workspace / ".kappapilot/research-extensions.json"
    if state.is_symlink() or state.parent.is_symlink():
        raise ValueError("Project settings cannot be links")
    if not state.exists():
        return set()
    value = read_json(state)
    if not isinstance(value, list) or not all(isinstance(k, str) for k in value):
        raise ValueError("Invalid extension settings")
    return set(value)


def catalog(workspace, root=ROOT):
    blocked = disabled(workspace)
    tools, packages, flows = {}, [], []
    for path in [root / "tools/catalog.json", *sorted(root.glob("extensions/*/extension.json"))]:
        package = read_json(path)
        key = package["id"]
        base = path.parent.resolve()
        expected = "core" if path == root / "tools/catalog.json" else path.parent.name
        if (package["schemaVersion"] != FORMAT or key != expected or not ID.fullmatch(key)
                or not base.is_relative_to(root) or path.is_symlink()
                or any(p["id"] == key for p in packages)):
            raise ValueError(f"Invalid research package {key}")
        enabled = key == "core" or key not in blocked
        packages.append({"id": key, "title": package["title"], "enabled": enabled, "version": package["version"],
                         "legacyScriptMarkers": package.get("runtime", {}).get("legacyScriptMarkers", []),
                         **{name: package.get(name, []) for name in ("templates", "examples", "specialists", "commands")}})
        if not enabled:
            continue
        for tool in package["tools"]:
            tid = tool["id"]
            fields = [f["key"] for f in tool["fields"]]
            if (tid in tools or not ID.fullmatch(tid) or tool["permission"] != "approval"
                    or len(set(fields)) != len(fields) or not all(re.fullmatch(r"[a-zA-Z][\w-]*", k) for k in fields)
                    or not safe(base, tool["handler"]).is_file() or tool["version"] < 1):
                raise ValueError(f"Invalid or duplicate tool {tid}")
            tools[tid] = {**tool, "package": key, "_root": base}
        flows.extend(package.get("workflows", []))
    if len({f["id"] for f in flows}) != len(flows):
        raise ValueError("Duplicate workflow")
    return packages, tools, [f for f in flows if f.get("steps") and all(s["tool"] in tools for s in f["steps"])]


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def normalize(field, raw):
    if raw is None or raw == "":
        if field["required"]:
            raise ValueError("Missing input " + field["key"])
        return None
    kind = field["kind"]
    if kind == "number":
        value = float(raw)
        if not math.isfinite(value):
            raise ValueError("Expected a finite number")
        return int(value) if value.is_integer() else value
    if kind == "json":
        return json.loads(raw) if isinstance(raw, str) else raw
    if kind == "boolean":
        if str(raw).lower() not in ("true", "false"):
            raise ValueError("Invalid boolean")
        return str(raw).lower() == "true"
    if kind == "choice" and raw not in field["choices"]:
        raise ValueError("Invalid choice for " + field["key"])
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("Expected text for " + field["key"])
    return raw.strip()


class Run:
    def __init__(self, workspace, tool, values, destination):
        self.workspace, self.tool = workspace, tool
        self.id = uuid4().hex
        self.out = safe(workspace, destination or "results/research-tools/" + self.id)
        self.inputs, self.sources = {}, {}
        if not self.out.is_relative_to(workspace / "results"):
            raise ValueError("Output must be a new directory under results/")
        if not isinstance(values, dict) or set(values) - {f["key"] for f in tool["fields"]}:
            raise ValueError("Unexpected input field")
        for field in tool["fields"]:
            key, kind = field["key"], field["kind"]
            val = normalize(field, values.get(key, field.get("default")))
            if val is None:
                if field.get("default") in (None, ""):
                    continue
                val = normalize(field, field["default"])
            if kind in ("file", "directory", "path"):
                path = safe(workspace, val)
                if not (path.is_file() and kind != "directory" or path.is_dir() and kind != "file"):
                    raise ValueError("Missing or invalid input path: " + val)
                if path.is_file():
                    self.track(path)
                elif self.out.is_relative_to(path):
                    raise ValueError("Choose a source directory separate from output")
                else:
                    for child in sorted(path.rglob("*")):
                        if child.is_symlink():
                            raise ValueError("Input directories cannot contain links")
                        if child.is_file():
                            self.track(child)
            self.inputs[key] = val

    def file(self, name):
        return safe(self.workspace, name)

    def ref(self, path):
        path = path.resolve()
        return {"path": path.relative_to(self.workspace).as_posix(), "sha256": digest(path)}

    def track(self, path):
        ref = self.ref(path)
        self.sources.setdefault(ref["path"], ref)
        if self.sources[ref["path"]] != ref:
            raise ValueError("Source changed during the run")
        return ref

    def verify(self, ref):
        path = self.file(ref["path"])
        if self.track(path) != ref:
            raise ValueError("Evidence changed: " + ref["path"])
        return path

    def rows(self, field="table"):
        with self.file(self.inputs[field]).open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream)
            names = reader.fieldnames
            if not names or len(set(names)) != len(names) or any(not n.strip() for n in names):
                raise ValueError("Use unique, nonempty column names")
            rows = list(reader)
        if not rows or any(None in row or None in row.values() for row in rows):
            raise ValueError("The table is empty or inconsistent")
        return rows

    def csv(self, name, names, rows):
        with safe(self.out, name).open("x", encoding="utf-8", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=names)
            writer.writeheader()
            writer.writerows(rows)

    def save(self, name, data):
        write_json(safe(self.out, name), data)

    def load(self, name):
        return read_json(self.file(self.inputs[name]))

    def execute(self):
        self.out.mkdir(parents=True, exist_ok=False)
        handler = safe(self.tool["_root"], self.tool["handler"])
        record = {"schemaVersion": FORMAT, "type": "ResearchRun", "runId": self.id, "tool": self.tool["id"],
                  "version": self.tool["version"], "package": self.tool["package"], "inputs": self.inputs,
                  "handlerSha256": digest(handler), "status": "running", "artifacts": {}, "python": sys.version.split()[0]}
        self.save("result.json", record)
        try:
            result = runpy.run_path(str(handler))["run"](self)
            status = result.get("status", "completed")
            if status not in ("completed", "partial"):
                raise ValueError("Tool did not produce a completed or partial result")
            report = result["summary"]
            if not report.strip():
                raise ValueError("Missing run summary")
            (self.out / "summary.md").write_text(report + "\n", encoding="utf-8")
            for name in [*self.tool["outputs"], "summary.md"]:
                path = safe(self.out, name)
                if not path.is_file():
                    if status == "partial":
                        continue
                    raise ValueError("Missing tool output: " + name)
                record["artifacts"][name] = self.ref(path)
            for ref in list(self.sources.values()):
                self.verify(ref)
            record.update(status=status, summary=report[:1500], limitations=result.get("limitations", []))
        except Exception as exc:
            record.update(status="failed", error=str(exc)[:1000])
            raise
        finally:
            record["sources"] = list(self.sources.values())
            self.save("result.json", record)
        return {"runId": self.id, "status": status, "receipt": self.ref(self.out / "result.json"),
                "summary": record["summary"], "artifacts": record["artifacts"], "limitations": record["limitations"]}


def invoke(tool_id, values, destination=None, version=None, workspace=None, root=ROOT):
    workspace = (workspace or Path.cwd()).resolve()
    tool = catalog(workspace, root)[1].get(tool_id)
    if not tool or version is not None and tool["version"] != version:
        raise ValueError("Unavailable tool or incompatible version: " + tool_id)
    return Run(workspace, tool, values, destination).execute()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("list", "run", "repeat"))
    parser.add_argument("name", nargs="?")
    parser.add_argument("--inputs", default="{}")
    parser.add_argument("--version", type=int)
    parser.add_argument("--out-dir")
    args = parser.parse_args()
    if args.action == "list":
        packages, tools, flows = catalog(Path.cwd().resolve())
        return {"schemaVersion": FORMAT, "packages": packages, "tools": [{k: v for k, v in t.items() if not k.startswith("_")} for t in tools.values()],
                "workflows": flows}
    if not args.name:
        raise ValueError("Supply a tool ID or a result.json path")
    if args.action == "repeat":
        workspace = Path.cwd().resolve()
        saved = read_json(safe(workspace, args.name))
        tool = catalog(workspace)[1].get(saved["tool"])
        if not tool or digest(safe(tool["_root"], tool["handler"])) != saved["handlerSha256"]:
            raise ValueError("Implementation changed or unavailable. Start a new run.")
        for ref in saved["sources"]:
            if digest(safe(workspace, ref["path"])) != ref["sha256"]:
                raise ValueError("Source changed. Start a new run.")
        return invoke(saved["tool"], saved["inputs"], args.out_dir, saved["version"])
    return invoke(args.name, json.loads(args.inputs), args.out_dir, args.version)


if __name__ == "__main__":
    try:
        print(json.dumps(main(), allow_nan=False))
    except Exception as error:
        print(json.dumps({"status": "failed", "error": str(error)[:1000]}), file=sys.stderr)
        raise SystemExit(1)
