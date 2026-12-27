"""Workspace-local CLI for the same versioned operations used by the desktop."""
import argparse
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import re
import runpy
import sys
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
ID = re.compile(r"[a-z][a-z0-9.-]{0,79}")
OVERRIDE_ID = re.compile(r"[a-z][a-z0-9._:/-]{0,127}")
FORMAT = 1
TIERS = {"core", "capability", "domain"}
OVERRIDE_TIERS = {"core", "capability", "domain", "external"}
EXECUTION_PROFILES = {"local-fast", "local-gpu", "remote-async"}
EXPOSURES = {"ui", "workflow", "agent"}
DEPENDENCY_PROFILES = json.loads((ROOT / "core/dependency-profiles.json").read_text(encoding="utf-8"))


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


def _validate_tool_metadata(tool):
    dependencies = tool.get("dependencies", [])
    if not isinstance(dependencies, list) or any(not isinstance(item, str) or item not in DEPENDENCY_PROFILES for item in dependencies):
        raise ValueError(f"Invalid dependencies for {tool['id']}")
    profile = tool.get("executionProfile")
    if profile is not None and profile not in EXECUTION_PROFILES:
        raise ValueError(f"Invalid executionProfile for {tool['id']}: {profile}")
    exposure = tool.get("exposure")
    if exposure is not None:
        if not isinstance(exposure, list) or not exposure or set(exposure) - EXPOSURES:
            raise ValueError(f"Invalid exposure for {tool['id']}")
    skills = tool.get("skills")
    if skills is not None:
        if not isinstance(skills, list) or not skills or any(not isinstance(s, str) or not ID.fullmatch(s) for s in skills):
            raise ValueError(f"Invalid skills list for {tool['id']}")
    for field in tool["fields"]:
        when = field.get("when")
        if when is not None and (not isinstance(when, dict) or not all(isinstance(k, str) and isinstance(v, list) for k, v in when.items())):
            raise ValueError(f"Invalid when condition for {tool['id']}.{field['key']}")
        accepts = field.get("accepts")
        if accepts is not None and (not isinstance(accepts, list) or not accepts or not all(isinstance(a, str) and a.strip() for a in accepts)):
            raise ValueError(f"Invalid accepts types for {tool['id']}.{field['key']}")


def _validate_override_map(raw, label):
    if not isinstance(raw, dict):
        raise ValueError(f"Invalid overrides map for {label}")
    out = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not OVERRIDE_ID.fullmatch(key) or not isinstance(value, dict):
            raise ValueError(f"Invalid {label} override entry: {key}")
        tier = value.get("tier")
        if tier not in OVERRIDE_TIERS:
            raise ValueError(f"Invalid override tier for {key}: {tier}")
        entry = {"tier": tier}
        if "package" in value:
            pkg = value["package"]
            if not isinstance(pkg, str) or not ID.fullmatch(pkg):
                raise ValueError(f"Invalid override package for {key}: {pkg}")
            entry["package"] = pkg
        if "section" in value:
            section = value["section"]
            if tier != "domain" or not entry.get("package") or not isinstance(section, str) or not ID.fullmatch(section):
                raise ValueError(f"Invalid domain section for {key}")
            entry["section"] = section
        if "enabled" in value:
            if not isinstance(value["enabled"], bool):
                raise ValueError(f"Invalid override enabled flag for {key}: {value['enabled']}")
            entry["enabled"] = value["enabled"]
        out[key] = entry
    return out


def overrides(workspace):
    state = workspace / ".kappapilot/catalog-overrides.json"
    if state.is_symlink() or state.parent.is_symlink():
        raise ValueError("Project settings cannot be links")
    if not state.exists():
        return {"schemaVersion": FORMAT, "skills": {}, "tools": {}}
    value = read_json(state)
    if not isinstance(value, dict) or value.get("schemaVersion") != FORMAT:
        raise ValueError("Invalid catalog overrides schemaVersion")
    return {
        "schemaVersion": FORMAT,
        "skills": _validate_override_map(value.get("skills", {}), "skills"),
        "tools": _validate_override_map(value.get("tools", {}), "tools"),
    }


def _package_sources(root):
    sources = [(root / "tools/catalog.json", "core", "core")]
    ext = root / "extensions"
    for folder_name, tier in (("capabilities", "capability"), ("domains", "domain")):
        group = ext / folder_name
        if group.is_dir():
            for child in sorted(group.iterdir()):
                manifest = child / "extension.json"
                if child.is_dir() and manifest.is_file():
                    sources.append((manifest, child.name, tier))
    return sources


def _scan_dir_ids(directory, filename=None, suffix=None):
    if not directory.is_dir() or directory.is_symlink():
        return []
    found = []
    for entry in sorted(directory.iterdir()):
        if entry.is_symlink():
            continue
        if filename and entry.is_dir() and (entry / filename).is_file():
            found.append(entry.name)
        elif suffix and entry.is_file() and entry.name.endswith(suffix):
            found.append(entry.stem)
    return found


def _merged_names(explicit, *dirs, filename=None, suffix=None):
    if explicit is not None:
        return list(explicit)
    items, seen = [], set()
    for d in dirs:
        for name in _scan_dir_ids(d, filename=filename, suffix=suffix):
            if name not in seen:
                items.append(name)
                seen.add(name)
    return items


def _unit_tools(base):
    units_dir = base / "units"
    if not units_dir.is_dir() or units_dir.is_symlink():
        return []
    loaded = []
    for unit_dir in sorted(units_dir.iterdir()):
        if unit_dir.is_symlink() or not unit_dir.is_dir():
            continue
        spec_path = unit_dir / "tool.json"
        if not spec_path.is_file() or spec_path.is_symlink():
            continue
        raw = read_json(spec_path)
        items = raw if isinstance(raw, list) else [raw]
        for item in items:
            handler = item.get("handler", "adapter.py")
            loaded.append({**item, "handler": f"units/{unit_dir.name}/{handler}"})
    return loaded


def _template_definitions(packages, roots_by_id):
    defs = []
    for entry in packages:
        if not entry["enabled"] or entry["id"] == "core":
            continue
        base = roots_by_id[entry["id"]] / "workflows"
        for tid in entry.get("templates", []):
            wf = base / f"{tid}.json"
            if wf.is_file() and not wf.is_symlink():
                defs.append({"id": tid, "package": entry["id"], "definition": read_json(wf)})
    return defs


def catalog(workspace, root=ROOT):
    blocked = disabled(workspace)
    raw_packages = []
    providers = set()
    for path, expected, dir_tier in _package_sources(root):
        package = read_json(path)
        key = package["id"]
        base = path.parent.resolve()
        tier = dir_tier or package.get("tier", "domain")
        requires = package.get("requires", [])
        skills = _merged_names(package.get("skills"), base / "skills", filename="SKILL.md")
        specialists = _merged_names(package.get("specialists"), base / "agents", base / "profile/agent", suffix=".md")
        commands = _merged_names(package.get("commands"), base / "commands", base / "profile/command", suffix=".md")
        templates = _merged_names(package.get("templates"), base / "workflows", suffix=".json")
        if (package["schemaVersion"] != FORMAT or key != expected or not ID.fullmatch(key)
                or not base.is_relative_to(root) or path.is_symlink()
                or tier not in TIERS
                or not isinstance(requires, list) or any(not isinstance(r, str) or not ID.fullmatch(r) or r == key for r in requires)
                or ("skills" in package and not isinstance(package["skills"], list))
                or any(not isinstance(s, str) or not ID.fullmatch(s) for s in skills)
                or len(set(skills)) != len(skills)
                or any(p[0]["id"] == key for p in raw_packages)):
            raise ValueError(f"Invalid research package {key}")
        provided = []
        for skill in skills:
            directory = base / "skills" / skill
            marker = directory / "SKILL.md"
            if any(path.is_symlink() for path in (directory.parent, directory, marker)):
                raise ValueError(f"Invalid linked skill {skill}")
            if safe(base, f"skills/{skill}/SKILL.md").is_file():
                bundled = (root / "skills/core" / skill / "SKILL.md", root.parent / "skills-core" / skill / "SKILL.md")
                if skill in providers or any(path.is_file() for path in bundled):
                    raise ValueError(f"Duplicate skill {skill}")
                providers.add(skill)
                provided.append(skill)
        raw_packages.append((package, base, tier, requires, skills, provided, specialists, commands, templates))

    enabled_ids = {pkg["id"] for pkg, *_ in raw_packages if pkg["id"] == "core" or pkg["id"] not in blocked}
    tools, packages, flows = {}, [], []
    for package, base, tier, requires, skills, provided, specialists, commands, templates in raw_packages:
        key = package["id"]
        missing_deps = [req for req in requires if req not in enabled_ids]
        enabled = (key == "core" or key not in blocked) and not missing_deps
        entry = {"id": key, "title": package["title"], "enabled": enabled, "version": package["version"],
                 "tier": tier, "requires": requires,
                 "templates": templates, "examples": package.get("examples", []),
                 "skills": skills, "providedSkills": provided, "specialists": specialists, "commands": commands}
        if missing_deps:
            entry["missingDependencies"] = missing_deps
        if isinstance(package.get("starters"), list):
            entry["starters"] = package["starters"]
        if isinstance(package.get("featuredStarters"), list):
            featured = package["featuredStarters"]
            if any(not isinstance(item, str) or not ID.fullmatch(item) for item in featured):
                raise ValueError(f"Invalid featuredStarters in {key}")
            entry["featuredStarters"] = featured
        if "catalogSections" in package:
            sections = package["catalogSections"]
            if tier != "domain" or not isinstance(sections, list):
                raise ValueError(f"Invalid catalogSections in {key}")
            ids, members = set(), set()
            for section in sections:
                if (not isinstance(section, dict) or not isinstance(section.get("id"), str) or not ID.fullmatch(section["id"])
                        or section["id"] in ids or not isinstance(section.get("title"), str) or not section["title"].strip()):
                    raise ValueError(f"Invalid catalog section in {key}")
                ids.add(section["id"])
                for kind in ("skills", "tools"):
                    entries = section.get(kind, [])
                    if not isinstance(entries, list):
                        raise ValueError(f"Invalid {kind} in {key} catalog section")
                    for member in entries:
                        if not isinstance(member, str) or not OVERRIDE_ID.fullmatch(member) or (kind, member) in members:
                            raise ValueError(f"Invalid or duplicate {kind} in {key} catalog section")
                        members.add((kind, member))
            entry["catalogSections"] = sections
        if isinstance(package.get("scopeSchema"), list):
            entry["scopeSchema"] = package["scopeSchema"]
        if isinstance(package.get("connectors"), list):
            entry["connectors"] = package["connectors"]
        if isinstance(package.get("environment"), dict):
            entry["environment"] = package["environment"]
        elif isinstance(package.get("runtime"), dict) and package["runtime"].get("pythonEnv"):
            entry["environment"] = {"id": str(package["runtime"]["pythonEnv"]), "pythonEnv": str(package["runtime"]["pythonEnv"])}
        if isinstance(package.get("demoFixture"), dict):
            entry["demoFixture"] = package["demoFixture"]
        if isinstance(package.get("outputRoots"), dict):
            roots = {}
            for tid, root_path in package["outputRoots"].items():
                if (isinstance(tid, str) and ID.fullmatch(tid)
                        and isinstance(root_path, str) and root_path.startswith("results/")
                        and ".." not in Path(root_path).parts):
                    roots[tid] = root_path.rstrip("/")
                else:
                    raise ValueError(f"Invalid outputRoots entry in {key}: {tid}")
            if roots:
                entry["outputRoots"] = roots
        packages.append(entry)
        if not enabled:
            continue
        for tool in [*package.get("tools", []), *_unit_tools(base)]:
            tid = tool["id"]
            fields = [f["key"] for f in tool["fields"]]
            if (tid in tools or not ID.fullmatch(tid) or tool["permission"] != "approval"
                    or len(set(fields)) != len(fields) or not all(re.fullmatch(r"[a-zA-Z][\w-]*", k) for k in fields)
                    or not safe(base, tool["handler"]).is_file() or tool["version"] < 1):
                raise ValueError(f"Invalid or duplicate tool {tid}")
            _validate_tool_metadata(tool)
            tools[tid] = {**tool, "package": key, "_root": base}
        flows.extend({**flow, "package": key} for flow in package.get("workflows", []))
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
        self.document_python = None
        self.profile_pythons = {}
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
        if self.track(path) != {"path": ref["path"], "sha256": ref["sha256"]}:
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
            typed = {}
            for name, spec in (result.get("typedArtifacts") or {}).items():
                if not isinstance(name, str) or not name.strip() or not isinstance(spec, dict):
                    raise ValueError("Invalid typedArtifacts entry")
                rel = spec.get("path")
                atype = spec.get("artifactType")
                if not isinstance(rel, str) or not isinstance(atype, str) or not atype.strip():
                    raise ValueError(f"Invalid typedArtifact specification for {name}")
                path = safe(self.out, rel)
                if not path.is_file():
                    if status == "partial":
                        continue
                    raise ValueError("Missing typed artifact: " + rel)
                ref = self.ref(path)
                record["artifacts"].setdefault(rel, ref)
                typed[name] = {**ref, "artifactType": atype.strip()}
            if typed:
                record["typedArtifacts"] = typed
            for ref in list(self.sources.values()):
                self.verify(ref)
            record.update(status=status, summary=report[:1500], limitations=result.get("limitations", []))
        except Exception as exc:
            record.update(status="failed", error=str(exc)[:1000])
            raise
        finally:
            record["sources"] = list(self.sources.values())
            self.save("result.json", record)
        payload = {"runId": self.id, "status": status, "receipt": self.ref(self.out / "result.json"),
                   "summary": record["summary"], "artifacts": record["artifacts"], "limitations": record["limitations"]}
        if "typedArtifacts" in record:
            payload["typedArtifacts"] = record["typedArtifacts"]
        return payload


def invoke(tool_id, values, destination=None, version=None, workspace=None, root=ROOT, *, prepare_environment=False):
    workspace = (workspace or Path.cwd()).resolve()
    override_entry = overrides(workspace).get("tools", {}).get(tool_id)
    if isinstance(override_entry, dict) and override_entry.get("enabled") is False:
        raise ValueError("Tool is disabled by workspace policy: " + tool_id)
    tool = catalog(workspace, root)[1].get(tool_id)
    if not tool or version is not None and tool["version"] != version:
        raise ValueError("Unavailable tool or incompatible version: " + tool_id)
    allowed = os.environ.get("SCIMESH_APPROVED_DEPENDENCY_PROFILES")
    if prepare_environment and allowed is not None and set(tool.get("dependencies", [])) - set(allowed.split(",")):
        raise ValueError("Tool dependency profiles changed. Prepare this calculation again for approval.")
    run = Run(workspace, tool, values, destination)
    if tool_id == "core.review" and (
        any(Path(path).suffix.lower() == ".pdf" for path in run.sources)
        or (prepare_environment and bool(run.inputs.get("searchPublic")))
    ):
        try:
            import pypdf
        except ImportError:
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            from document_environment import prepare
            environment = prepare(workspace, approved=prepare_environment)
            if environment["status"] == "ready":
                run.document_python = environment["python"]
    elif prepare_environment and tool_id != "core.review":
        deps = tool.get("dependencies", [])
        if deps:
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            from document_environment import prepare
            base_py = os.environ.get("SCIMESH_SCIENCE_PYTHON") or sys.executable
            for profile in deps:
                environment = prepare(workspace, base_py, approved=True, profile=profile)
                run.profile_pythons[profile] = environment["python"]
                if profile == "documents":
                    run.document_python = environment["python"]
                    os.environ["SCIMESH_DOCUMENTS_PYTHON"] = environment["python"]
    return run.execute()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("list", "run", "repeat"))
    parser.add_argument("name", nargs="?")
    parser.add_argument("--inputs", default="{}")
    parser.add_argument("--version", type=int)
    parser.add_argument("--out-dir")
    parser.add_argument("--prepare-environment", action="store_true",
                        help="Approve workspace-local preparation of the selected tool's dependency profiles")
    args = parser.parse_args()
    if args.action == "list":
        workspace = Path.cwd().resolve()
        packages, tools, flows = catalog(workspace)
        roots_by_id = {pkg["id"]: path.parent.resolve() for path, _, _ in _package_sources(ROOT) for pkg in [read_json(path)]}
        payload = {"schemaVersion": FORMAT, "packages": packages,
                   "tools": [{k: v for k, v in t.items() if not k.startswith("_")} for t in tools.values()],
                   "workflows": flows, "overrides": overrides(workspace)}
        defs = _template_definitions(packages, roots_by_id)
        if defs:
            payload["templateDefinitions"] = defs
        return payload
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
        return invoke(saved["tool"], saved["inputs"], args.out_dir, saved["version"],
                      prepare_environment=args.prepare_environment)
    return invoke(args.name, json.loads(args.inputs), args.out_dir, args.version,
                  prepare_environment=args.prepare_environment)


if __name__ == "__main__":
    try:
        print(json.dumps(main(), allow_nan=False))
    except Exception as error:
        print(json.dumps({"status": "failed", "error": str(error)[:1000]}), file=sys.stderr)
        raise SystemExit(1)
