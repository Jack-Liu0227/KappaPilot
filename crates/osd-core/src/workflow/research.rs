//! Trusted application packages only. Project settings select packages, never executable paths.
use crate::env::Env;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

const SETTINGS: &str = "research-extensions.json";
const OVERRIDES: &str = "catalog-overrides.json";
static WRITER: Mutex<()> = Mutex::new(());

pub(crate) fn root(env: &Env) -> Option<PathBuf> {
    let deployed = crate::agent_config::profile_dir(env).join("research");
    if deployed.join("tools/catalog.json").is_file() {
        Some(deployed)
    } else {
        env.resource("research")
    }
}

fn disabled(workspace: &Path) -> Result<BTreeSet<String>, String> {
    let dir = workspace.join(".kappapilot");
    super::store::reject_state_link(&dir)?;
    let path = dir.join(SETTINGS);
    super::store::reject_state_link(&path)?;
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeSet::new()),
        Err(e) => Err(e.to_string()),
    }
}

fn valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && s.as_bytes()[0].is_ascii_lowercase()
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
}

fn valid_override_key(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.as_bytes()[0].is_ascii_lowercase()
        && s.bytes().all(|b| {
            b.is_ascii_lowercase()
                || b.is_ascii_digit()
                || matches!(b, b'-' | b'.' | b'_' | b'/' | b':')
        })
}

fn valid_tier(s: &str) -> bool {
    matches!(s, "core" | "capability" | "domain")
}

fn valid_override_tier(s: &str) -> bool {
    matches!(s, "core" | "capability" | "domain" | "external")
}

fn read_overrides(workspace: &Path) -> Result<Value, String> {
    let dir = workspace.join(".kappapilot");
    super::store::reject_state_link(&dir)?;
    let path = dir.join(OVERRIDES);
    super::store::reject_state_link(&path)?;
    let raw: Value = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(json!({"schemaVersion": 1, "skills": {}, "tools": {}}));
        }
        Err(e) => return Err(e.to_string()),
    };
    validate_overrides(&raw)?;
    Ok(raw)
}

fn validate_override_map(map: Option<&Value>, label: &str) -> Result<serde_json::Map<String, Value>, String> {
    let Some(obj) = map.and_then(Value::as_object) else {
        return Err(format!("Invalid overrides map for {label}"));
    };
    let mut out = serde_json::Map::new();
    for (id, entry) in obj {
        if !valid_override_key(id) {
            return Err(format!("Invalid {label} override ID {id}"));
        }
        let Some(entry_obj) = entry.as_object() else {
            return Err(format!("Invalid override object for {id}"));
        };
        let Some(tier) = entry_obj.get("tier").and_then(Value::as_str) else {
            return Err(format!("Missing override tier for {id}"));
        };
        if !valid_override_tier(tier) {
            return Err(format!("Invalid override tier {tier} for {id}"));
        }
        let mut normalized = json!({ "tier": tier });
        if let Some(pkg) = entry_obj.get("package") {
            let Some(pkg_id) = pkg.as_str() else {
                return Err(format!("Invalid override package for {id}"));
            };
            if !valid(pkg_id) {
                return Err(format!("Invalid override package {pkg_id} for {id}"));
            }
            normalized["package"] = json!(pkg_id);
        }
        if let Some(section) = entry_obj.get("section") {
            if tier != "domain" || normalized.get("package").is_none() || !section.as_str().is_some_and(valid) {
                return Err(format!("Invalid domain section for {id}"));
            }
            normalized["section"] = section.clone();
        }
        if let Some(enabled) = entry_obj.get("enabled") {
            let Some(flag) = enabled.as_bool() else {
                return Err(format!("Invalid override enabled flag for {id}"));
            };
            normalized["enabled"] = json!(flag);
        }
        out.insert(id.clone(), normalized);
    }
    Ok(out)
}

fn validate_overrides(raw: &Value) -> Result<Value, String> {
    let Some(obj) = raw.as_object() else {
        return Err("Catalog overrides must be a JSON object".into());
    };
    if obj.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err("Unsupported catalog overrides schemaVersion".into());
    }
    let skills = validate_override_map(obj.get("skills").or(Some(&json!({}))), "skills")?;
    let tools = validate_override_map(obj.get("tools").or(Some(&json!({}))), "tools")?;
    Ok(json!({ "schemaVersion": 1, "skills": skills, "tools": tools }))
}

fn valid_profile(s: &str) -> bool {
    matches!(s, "local-fast" | "local-gpu" | "remote-async")
}

pub(super) fn dependency_profiles() -> &'static BTreeMap<String, BTreeMap<String, String>> {
    static PROFILES: std::sync::OnceLock<BTreeMap<String, BTreeMap<String, String>>> = std::sync::OnceLock::new();
    PROFILES.get_or_init(|| serde_json::from_str(include_str!("../../../../runtime/core/dependency-profiles.json"))
        .expect("bundled research dependency profiles"))
}

fn valid_exposure(s: &str) -> bool {
    matches!(s, "ui" | "workflow" | "agent")
}

fn builtin_runtime_tools() -> Vec<Value> {
    let entries: &[(&str, &str, &str, &str, &str, &str, &str)] = &[
        ("read", "Read file", "Read workspace files", "builtin-agent", "core", "filesystem", "read"),
        ("write", "Write file", "Create or overwrite workspace files", "builtin-agent", "core", "filesystem", "write"),
        ("edit", "Edit file", "Patch exact slices of workspace files", "builtin-agent", "core", "filesystem", "edit"),
        ("apply_patch", "Apply patch", "Apply multi-file structured patches", "builtin-agent", "core", "filesystem", "edit"),
        ("list", "List directory", "List files and directories inside the workspace", "builtin-agent", "core", "filesystem", "list"),
        ("glob", "Find files (Glob)", "Match workspace files by glob pattern", "builtin-agent", "core", "filesystem", "glob"),
        ("grep", "Search contents (Grep)", "Search file text using regular expressions", "builtin-agent", "core", "filesystem", "grep"),
        ("bash", "Shell command", "Execute commands inside the workspace shell", "builtin-agent", "core", "execution", "bash"),
        ("webfetch", "Web fetch", "Retrieve content from HTTP/HTTPS URLs", "builtin-agent", "core", "web", "webfetch"),
        ("subagent", "Delegate subagent", "Launch an isolated specialist or helper subagent", "builtin-agent", "core", "delegation", "subagent"),
        ("todowrite", "Session task list", "Track multi-step session tasks", "builtin-agent", "core", "planning", "todowrite"),
        ("skill", "Load skill", "Load specialized SKILL.md instructions", "builtin-agent", "core", "knowledge", "skill"),
        ("question", "Ask user", "Prompt the user with clarifying questions", "builtin-agent", "core", "interaction", "question"),
        ("present_artifact", "Present artifact", "Attach an artifact card or preview reference", "host-plugin", "core", "presentation", "present_artifact"),
        ("ssh_connect", "SSH sign-in", "Open interactive SSH authentication flow", "host-plugin", "core", "remote", "ssh_connect"),
        ("computer", "Desktop automation", "Inspect or interact with local desktop windows", "host-plugin", "external", "automation", "computer"),
        ("workflow_list_experts", "List specialists", "Inspect available research workflow specialists", "host-plugin", "core", "workflow", "workflow_list_experts"),
        ("workflow_list_capabilities", "List capabilities", "Inspect available tools, skills, and workflow nodes", "host-plugin", "core", "workflow", "workflow_list_capabilities"),
        ("workflow_list_templates", "List workflow templates", "Discover bundled and project workflow templates", "host-plugin", "core", "workflow", "workflow_list_templates"),
        ("workflow_prepare_template", "Prepare workflow draft", "Instantiate a workflow template draft with parameters", "host-plugin", "core", "workflow", "workflow_prepare_template"),
        ("workflow_validate", "Validate workflow", "Validate workflow node graph and contracts", "host-plugin", "core", "workflow", "workflow_validate"),
        ("workflow_patch_node", "Patch workflow node", "Modify workflow nodes without rebuilding the graph", "host-plugin", "core", "workflow", "workflow_patch_node"),
        ("workflow_save", "Save workflow", "Persist a project workflow definition", "host-plugin", "core", "workflow", "workflow_save"),
        ("workflow_run", "Run workflow", "Execute a saved or ad-hoc workflow definition", "host-plugin", "core", "workflow", "workflow_run"),
        ("compute_submit", "Submit calculation", "Run a workspace script in the background and verify its declared outputs", "host-plugin", "core", "execution", "compute_submit"),
        ("workflow_inspect", "Inspect workflow run", "Read workflow node status and outputs", "host-plugin", "core", "workflow", "workflow_inspect"),
        ("workflow_control", "Control workflow run", "Pause, resume, cancel, or retry a workflow run", "host-plugin", "core", "workflow", "workflow_control"),
        ("scimesh/list_files", "Workspace files helper", "Built-in host file listing helper for workflow steps", "host-plugin", "core", "filesystem", "scimesh/list_files"),
        ("scimesh/read_text_file", "Workspace text helper", "Built-in host UTF-8 text helper for workflow steps", "host-plugin", "core", "filesystem", "scimesh/read_text_file"),
    ];
    entries
        .iter()
        .map(|(id, title, description, source_kind, default_tier, category, action)| {
            json!({
                "id": id,
                "title": title,
                "description": description,
                "sourceKind": source_kind,
                "defaultTier": default_tier,
                "defaultPackage": "core",
                "category": category,
                "action": action,
            })
        })
        .collect()
}

struct PackageSource {
    key: String,
    base: PathBuf,
    tier: String,
    package: Value,
    skills: Vec<String>,
    provided_skills: Vec<String>,
    specialists: Vec<String>,
    commands: Vec<String>,
    templates: Vec<String>,
}

fn scan_dir_ids(dir: &Path, marker: Option<&str>, suffix: Option<&str>) -> Result<Vec<String>, String> {
    if !dir.is_dir() || crate::agent_config::reject_link(dir).is_err() {
        return Ok(Vec::new());
    }
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if crate::agent_config::reject_link(&path).is_err() {
            continue;
        }
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        if let Some(file) = marker {
            if ft.is_dir() && path.join(file).is_file() {
                found.push(entry.file_name().to_string_lossy().into_owned());
            }
        } else if let Some(ext) = suffix {
            if ft.is_file() {
                if let Some(stem) = entry.file_name().to_str().and_then(|s| s.strip_suffix(ext)) {
                    found.push(stem.to_owned());
                }
            }
        }
    }
    found.sort();
    Ok(found)
}

fn merged_names(explicit: Option<&Value>, dirs: &[(&Path, Option<&str>, Option<&str>)]) -> Result<Vec<String>, String> {
    if let Some(arr) = explicit.and_then(Value::as_array) {
        return Ok(arr.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect());
    }
    let mut items = Vec::new();
    let mut seen = BTreeSet::new();
    for (dir, marker, suffix) in dirs {
        for name in scan_dir_ids(dir, *marker, *suffix)? {
            if seen.insert(name.clone()) {
                items.push(name);
            }
        }
    }
    Ok(items)
}

fn unit_tools(base: &Path) -> Result<Vec<Value>, String> {
    let units = base.join("units");
    if !units.is_dir() || crate::agent_config::reject_link(&units).is_err() {
        return Ok(Vec::new());
    }
    let mut entries: Vec<_> = fs::read_dir(&units)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    entries.sort_by_key(|e| e.file_name());
    let mut out = Vec::new();
    for entry in entries {
        let dir = entry.path();
        if !entry.file_type().map_err(|e| e.to_string())?.is_dir()
            || crate::agent_config::reject_link(&dir).is_err()
        {
            continue;
        }
        let spec = dir.join("tool.json");
        if !spec.is_file() {
            continue;
        }
        crate::agent_config::reject_link(&spec)?;
        let raw: Value = serde_json::from_slice(&fs::read(&spec).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        let unit_name = entry.file_name().to_string_lossy().into_owned();
        let items = match raw {
            Value::Array(arr) => arr,
            obj @ Value::Object(_) => vec![obj],
            _ => return Err(format!("Invalid unit tool.json in {unit_name}")),
        };
        for mut item in items {
            let handler = item
                .get("handler")
                .and_then(Value::as_str)
                .unwrap_or("adapter.py")
                .to_owned();
            item["handler"] = json!(format!("units/{unit_name}/{handler}"));
            out.push(item);
        }
    }
    Ok(out)
}

fn installed_sources(env: &Env) -> Result<Vec<PackageSource>, String> {
    let Some(dir) = root(env) else {
        return Ok(Vec::new());
    };
    let mut raw_paths: Vec<(String, &'static str, PathBuf)> =
        vec![("core".to_string(), "core", dir.join("tools/catalog.json"))];
    let extensions = dir.join("extensions");
    if extensions.is_dir() {
        for (folder, tier) in [("capabilities", "capability"), ("domains", "domain")] {
            let group = extensions.join(folder);
            if group.is_dir() {
                let mut entries = Vec::new();
                for entry in fs::read_dir(&group).map_err(|e| e.to_string())? {
                    let entry = entry.map_err(|e| e.to_string())?;
                    if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
                        let manifest = entry.path().join("extension.json");
                        if manifest.is_file() {
                            entries.push((entry.file_name().to_string_lossy().into_owned(), tier, manifest));
                        }
                    }
                }
                entries.sort_by(|a, b| a.0.cmp(&b.0));
                raw_paths.extend(entries);
            }
        }
    }
    let mut packages = Vec::new();
    let mut providers = BTreeSet::new();
    for (key, tier_str, path) in raw_paths {
        crate::agent_config::reject_link(&path).map_err(|e| e.to_string())?;
        let base = path
            .parent()
            .ok_or_else(|| format!("Invalid package path {key}"))?
            .to_path_buf();
        let package: Value = serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        let tier = tier_str.to_owned();
        let requires_ok = package.get("requires").is_none_or(|v| {
            v.as_array().is_some_and(|arr| {
                arr.iter()
                    .all(|r| r.as_str().is_some_and(|s| valid(s) && s != key))
            })
        });
        if package["schemaVersion"] != 1
            || package["id"] != key
            || !valid(&key)
            || !valid_tier(&tier)
            || !requires_ok
            || (key == "core" && !packages.is_empty())
        {
            return Err(format!("Invalid research package {key}"));
        }
        let skills_dir = base.join("skills");
        let agents_dir = base.join("agents");
        let profile_agents = base.join("profile/agent");
        let cmds_dir = base.join("commands");
        let profile_cmds = base.join("profile/command");
        let wf_dir = base.join("workflows");
        let skills = merged_names(package.get("skills"), &[(&skills_dir, Some("SKILL.md"), None)])?;
        let mut provided_skills = Vec::new();
        let mut references = BTreeSet::new();
        if package.get("skills").is_some_and(|value| !value.as_array().is_some_and(|items| items.len() == skills.len())) {
            return Err(format!("Invalid skills list in {key}"));
        }
        for id in &skills {
            if !valid(id) || !references.insert(id) {
                return Err(format!("Invalid or duplicate skill ID in {key}"));
            }
            let directory = skills_dir.join(id);
            let marker = directory.join("SKILL.md");
            for path in [&skills_dir, &directory, &marker] {
                crate::agent_config::reject_link(path)?;
            }
            if marker.is_file() {
                if !providers.insert(id.clone()) || env.resource(&format!("skills-core/{id}/SKILL.md")).is_some_and(|path| path.is_file()) {
                    return Err(format!("Duplicate skill {id}"));
                }
                provided_skills.push(id.clone());
            }
        }
        let specialists = merged_names(
            package.get("specialists"),
            &[(&agents_dir, None, Some(".md")), (&profile_agents, None, Some(".md"))],
        )?;
        let commands = merged_names(
            package.get("commands"),
            &[(&cmds_dir, None, Some(".md")), (&profile_cmds, None, Some(".md"))],
        )?;
        let templates = merged_names(package.get("templates"), &[(&wf_dir, None, Some(".json"))])?;
        packages.push(PackageSource {
            key,
            base,
            tier,
            package,
            skills,
            provided_skills,
            specialists,
            commands,
            templates,
        });
    }
    Ok(packages)
}

pub(crate) fn catalog(env: &Env, workspace: &Path) -> Result<Value, String> {
    let off = disabled(workspace)?;
    let sources = installed_sources(env)?;
    let base_enabled: BTreeSet<String> = sources
        .iter()
        .filter(|src| src.key == "core" || !off.contains(&src.key))
        .map(|src| src.key.clone())
        .collect();
    let mut packages = Vec::new();
    let mut tools = Vec::new();
    let mut workflows: Vec<Value> = Vec::new();
    let mut template_defs: Vec<Value> = Vec::new();
    let mut ids = BTreeSet::new();
    let mut flow_ids = BTreeSet::new();
    let mut templates = BTreeSet::new();
    for src in sources {
        let key = &src.key;
        let requires: Vec<String> = src.package["requires"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect();
        let missing_deps: Vec<String> = requires
            .iter()
            .filter(|req| !base_enabled.contains(req.as_str()))
            .cloned()
            .collect();
        let enabled = (key == "core" || !off.contains(key)) && missing_deps.is_empty();
        for id in &src.templates {
            if !valid(id) || !templates.insert(id.clone()) {
                return Err(format!("Invalid or duplicate workflow template {id}"));
            }
            if enabled {
                let wf_path = src.base.join("workflows").join(format!("{id}.json"));
                if wf_path.is_file() {
                    crate::agent_config::reject_link(&wf_path)?;
                    let definition: Value = serde_json::from_slice(
                        &fs::read(&wf_path).map_err(|e| e.to_string())?,
                    )
                    .map_err(|e| e.to_string())?;
                    template_defs.push(json!({
                        "id": id,
                        "package": key,
                        "definition": definition
                    }));
                }
            }
        }
        let mut pkg_entry = json!({
            "id": key,
            "version": src.package["version"],
            "title": src.package["title"],
            "enabled": enabled,
            "tier": src.tier,
            "requires": requires,
            "templates": src.templates,
            "examples": src.package["examples"].as_array().cloned().unwrap_or_default(),
            "skills": src.skills,
            "providedSkills": src.provided_skills,
            "specialists": src.specialists,
            "commands": src.commands,
        });
        if !missing_deps.is_empty() {
            pkg_entry["missingDependencies"] = json!(missing_deps);
        }
        if let Some(starters) = src.package.get("starters").and_then(Value::as_array) {
            pkg_entry["starters"] = json!(starters);
        }
        if let Some(featured) = src.package.get("featuredStarters").and_then(Value::as_array) {
            let valid_featured = featured.iter().all(|item| item.as_str().is_some_and(valid));
            if !valid_featured {
                return Err(format!("Invalid featuredStarters in {key}"));
            }
            pkg_entry["featuredStarters"] = json!(featured);
        }
        if let Some(sections) = src.package.get("catalogSections") {
            let mut ids = std::collections::HashSet::new();
            let mut members = std::collections::HashSet::new();
            let valid_sections = src.tier == "domain" && sections.as_array().is_some_and(|items| items.iter().all(|item| {
                item["id"].as_str().is_some_and(|id| valid(id) && ids.insert(id))
                    && item["title"].as_str().is_some_and(|title| !title.trim().is_empty())
                    && ["skills", "tools"].iter().all(|kind| item.get(*kind).is_none_or(|list| list.as_array().is_some_and(|values| values.iter().all(|value| value.as_str().is_some_and(|id| valid_override_key(id) && members.insert((*kind, id)))))))
            }));
            if !valid_sections { return Err(format!("Invalid catalogSections in {key}")); }
            pkg_entry["catalogSections"] = sections.clone();
        }
        if let Some(scope_schema) = src.package.get("scopeSchema").and_then(Value::as_array) {
            pkg_entry["scopeSchema"] = json!(scope_schema);
        }
        if let Some(connectors) = src.package.get("connectors").and_then(Value::as_array) {
            pkg_entry["connectors"] = json!(connectors);
        }
        if let Some(environment) = src.package.get("environment").and_then(Value::as_object) {
            pkg_entry["environment"] = json!(environment);
        } else if let Some(python_env) = src.package["runtime"]["pythonEnv"].as_str() {
            pkg_entry["environment"] = json!({
                "id": python_env,
                "pythonEnv": python_env,
            });
        }
        if let Some(demo_fixture) = src.package.get("demoFixture").and_then(Value::as_object) {
            pkg_entry["demoFixture"] = json!(demo_fixture);
        }
        if let Some(output_roots) = src.package.get("outputRoots").and_then(Value::as_object) {
            let mut roots = serde_json::Map::new();
            for (tid, root_path) in output_roots {
                let Some(path_str) = root_path.as_str() else {
                    return Err(format!("Invalid outputRoots entry in {key}: {tid}"));
                };
                if !valid(tid)
                    || !path_str.starts_with("results/")
                    || Path::new(path_str)
                        .components()
                        .any(|c| matches!(c, std::path::Component::ParentDir))
                {
                    return Err(format!("Invalid outputRoots entry in {key}: {tid}"));
                }
                roots.insert(tid.clone(), json!(path_str.trim_end_matches('/')));
            }
            if !roots.is_empty() {
                pkg_entry["outputRoots"] = Value::Object(roots);
            }
        }
        if let Some(models) = src.package.get("models").and_then(Value::as_array) {
            let mut model_assets = Vec::new();
            for model in models {
                let Some(id) = model.get("id").and_then(Value::as_str).filter(|s| valid(s)) else {
                    return Err(format!("Invalid model ID in {key}"));
                };
                let Some(title) = model.get("title").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else {
                    return Err(format!("Invalid model title for {id} in {key}"));
                };
                let files_raw = model.get("files").and_then(Value::as_array).ok_or_else(|| {
                    format!("Missing files list for model {id} in {key}")
                })?;
                let mut files = Vec::new();
                let mut missing_files = Vec::new();
                let mut total_bytes: u64 = 0;
                for file in files_raw {
                    let Some(rel) = file.get("path").and_then(Value::as_str).filter(|p| !p.trim().is_empty()) else {
                        return Err(format!("Invalid model file path for {id} in {key}"));
                    };
                    let rel_path = Path::new(rel);
                    if rel_path.is_absolute()
                        || rel_path.components().any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_)))
                    {
                        return Err(format!("Model file path escapes package {key}: {rel}"));
                    }
                    let abs = src.base.join(rel_path);
                    let safe = crate::agent_config::reject_link(&abs).is_ok();
                    let meta = if safe { fs::symlink_metadata(&abs).ok() } else { None };
                    let exists = safe && meta.as_ref().is_some_and(|m| m.is_file() && m.len() > 0);
                    let size = if exists { meta.map(|m| m.len()).unwrap_or(0) } else { 0 };
                    if exists {
                        total_bytes = total_bytes.saturating_add(size);
                    } else {
                        missing_files.push(rel.to_owned());
                    }
                    files.push(json!({
                        "path": rel,
                        "exists": exists,
                        "size": size,
                        "sha256": file.get("sha256").and_then(Value::as_str),
                    }));
                }
                model_assets.push(json!({
                    "id": id,
                    "title": title,
                    "description": model.get("description").and_then(Value::as_str),
                    "bundled": model.get("bundled").and_then(Value::as_bool).unwrap_or(true),
                    "ready": missing_files.is_empty() && !files.is_empty(),
                    "totalBytes": total_bytes,
                    "missingFiles": missing_files,
                    "skills": model.get("skills").and_then(Value::as_array).cloned().unwrap_or_default(),
                    "tools": model.get("tools").and_then(Value::as_array).cloned().unwrap_or_default(),
                    "files": files,
                }));
            }
            if !model_assets.is_empty() {
                pkg_entry["modelAssets"] = json!(model_assets);
            }
        }
        packages.push(pkg_entry);
        if !enabled {
            continue;
        }
        let mut pkg_tools = src.package["tools"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        pkg_tools.extend(unit_tools(&src.base)?);
        for mut tool in pkg_tools {
            let id = tool["id"].as_str().ok_or("Missing tool ID")?;
            let profile_ok = tool
                .get("executionProfile")
                .is_none_or(|v| v.as_str().is_some_and(valid_profile));
            let exposure_ok = tool.get("exposure").is_none_or(|v| {
                v.as_array()
                    .is_some_and(|arr| !arr.is_empty() && arr.iter().all(|e| e.as_str().is_some_and(valid_exposure)))
            });
            let skills_ok = tool.get("skills").is_none_or(|v| {
                v.as_array()
                    .is_some_and(|arr| !arr.is_empty() && arr.iter().all(|s| s.as_str().is_some_and(valid)))
            });
            let dependencies_ok = tool.get("dependencies").is_none_or(|value| {
                value.as_array().is_some_and(|items| items.iter().all(|item| item.as_str().is_some_and(|name| dependency_profiles().contains_key(name))))
            });
            if !valid(id)
                || !ids.insert(id.to_string())
                || tool["permission"] != "approval"
                || !tool["fields"].is_array()
                || !tool["outputs"].is_array()
                || tool["version"].as_u64().unwrap_or_default() == 0
                || !profile_ok
                || !exposure_ok
                || !skills_ok
                || !dependencies_ok
            {
                return Err(format!("Invalid or duplicate research tool {id}"));
            }
            tool["package"] = json!(key);
            tools.push(tool);
        }
        for flow in src.package["workflows"].as_array().into_iter().flatten() {
            let id = flow["id"].as_str().ok_or("Workflow ID missing")?;
            if !valid(id) || !flow_ids.insert(id.to_string()) {
                return Err("Invalid or duplicate workflow".into());
            }
            let mut published = flow.clone();
            published["package"] = json!(key);
            workflows.push(published);
        }
    }
    workflows.retain(|flow| {
        flow["steps"].as_array().is_some_and(|steps| {
            !steps.is_empty()
                && steps
                    .iter()
                    .all(|s| s["tool"].as_str().is_some_and(|id| ids.contains(id)))
        })
    });
    let overrides = read_overrides(workspace)?;
    let mut out = json!({
        "schemaVersion": 1,
        "packages": packages,
        "tools": tools,
        "runtimeTools": builtin_runtime_tools(),
        "workflows": workflows,
        "overrides": overrides
    });
    if !template_defs.is_empty() {
        out["templateDefinitions"] = json!(template_defs);
    }
    Ok(out)
}

pub(crate) fn configure_overrides(
    env: &Env,
    workspace: &Path,
    raw: Value,
) -> Result<Value, String> {
    let _lock = WRITER.lock().map_err(|e| e.to_string())?;
    let normalized = validate_overrides(&raw)?;
    let current = catalog(env, workspace)?;
    for kind in ["skills", "tools"] {
        for (id, entry) in normalized[kind].as_object().into_iter().flatten() {
            let Some(section) = entry["section"].as_str() else { continue };
            let prior = &current["overrides"][kind][id];
            if prior["section"] == entry["section"] && prior["package"] == entry["package"] { continue; }
            let allowed = current["packages"].as_array().into_iter().flatten().any(|pkg| pkg["id"] == entry["package"] && pkg["catalogSections"].as_array().into_iter().flatten().any(|item| item["id"] == section));
            if !allowed { return Err(format!("Unknown domain section for {id}: {section}")); }
        }
    }
    let file = super::store::state_directory(workspace)?.join(OVERRIDES);
    super::store::reject_state_link(&file)?;
    crate::runtime::write_atomic(
        &file,
        &serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?,
    )?;
    catalog(env, workspace)
}

pub(crate) fn configure(
    env: &Env,
    workspace: &Path,
    id: &str,
    enabled: bool,
) -> Result<Value, String> {
    let _lock = WRITER.lock().map_err(|e| e.to_string())?;
    if id == "core"
        || !catalog(env, workspace)?["packages"]
            .as_array()
            .is_some_and(|items| items.iter().any(|p| p["id"] == id))
    {
        return Err("Only installed extensions can be toggled".into());
    }
    let mut off = disabled(workspace)?;
    if enabled {
        off.remove(id);
    } else {
        off.insert(id.to_string());
    }
    let file = super::store::state_directory(workspace)?.join(SETTINGS);
    super::store::reject_state_link(&file)?;
    crate::runtime::write_atomic(
        &file,
        &serde_json::to_string(&off).map_err(|e| e.to_string())?,
    )?;
    catalog(env, workspace)
}

/// Names declared by trusted application packages. A project may only toggle packages.
pub(crate) fn names(
    env: &Env,
    workspace: &Path,
    field: &str,
    enabled: bool,
) -> Result<BTreeSet<String>, String> {
    let off = disabled(workspace)?;
    let sources = installed_sources(env)?;
    let base_enabled: BTreeSet<String> = sources
        .iter()
        .filter(|src| src.key == "core" || !off.contains(&src.key))
        .map(|src| src.key.clone())
        .collect();
    let mut available = BTreeSet::new();
    let mut unavailable = BTreeSet::new();
    for src in sources {
        let pkg_enabled = (src.key == "core" || !off.contains(&src.key))
            && src.package["requires"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str())
                .all(|req| base_enabled.contains(req));
        let ids = if pkg_enabled { &mut available } else { &mut unavailable };
        let items: &[String] = match field {
            "skills" => &src.skills,
            "specialists" => &src.specialists,
            "commands" => &src.commands,
            "templates" => &src.templates,
            _ => {
                for item in src.package[field].as_array().into_iter().flatten() {
                    let value = item
                        .as_str()
                        .filter(|s| valid(s))
                        .ok_or("Invalid resource name")?;
                    ids.insert(value.to_owned());
                }
                continue;
            }
        };
        for value in items {
            if !valid(value) {
                return Err("Invalid resource name".into());
            }
            ids.insert(value.clone());
        }
    }
    if enabled {
        Ok(available)
    } else {
        unavailable.retain(|id| {
            let bundled = match field {
                "skills" => env.resource(&format!("skills-core/{id}/SKILL.md")),
                "specialists" => env.resource(&format!("profile/agent/{id}.md")),
                "commands" => env.resource(&format!("profile/command/{id}.md")),
                _ => None,
            };
            !available.contains(id) && !bundled.is_some_and(|path| path.is_file())
        });
        Ok(unavailable)
    }
}

/// Only application-supplied, declared extension skills may enter the shared profile.
/// The project chooses availability, never the source of skill files.
pub(crate) fn extension_skills(
    env: &Env,
) -> Result<std::collections::BTreeMap<String, PathBuf>, String> {
    let mut paths = std::collections::BTreeMap::new();
    for src in installed_sources(env)? {
        let base = src.base.join("skills");
        for id in src.provided_skills {
            paths.insert(id.clone(), base.join(id));
        }
    }
    Ok(paths)
}

/// Only application-supplied, declared extension prompts may enter the shared profile.
/// The project chooses availability, never the source of prompt files.
pub(crate) fn extension_prompts(
    env: &Env,
    kind: &str,
) -> Result<std::collections::BTreeMap<String, PathBuf>, String> {
    let (direct_folder, profile_folder) = match kind {
        "agent" => ("agents", "agent"),
        "command" => ("commands", "command"),
        _ => return Err("Invalid profile resource".into()),
    };
    let mut paths = std::collections::BTreeMap::new();
    for src in installed_sources(env)? {
        if src.key == "core" {
            continue;
        }
        let ids = if kind == "agent" { &src.specialists } else { &src.commands };
        for id in ids {
            if !valid(id) {
                return Err("Invalid prompt ID".into());
            }
            let direct = src.base.join(direct_folder).join(format!("{id}.md"));
            let nested = src.base.join("profile").join(profile_folder).join(format!("{id}.md"));
            let path = if direct.is_file() { direct } else { nested };
            crate::agent_config::reject_link(&path)?;
            if !path.is_file() {
                continue;
            }
            if env.resource(&format!("profile/{kind}/{id}.md")).is_some_and(|entry| entry.is_file())
                || paths.insert(id.clone(), path).is_some()
            {
                return Err(format!("Duplicate {kind} {id}"));
            }
        }
    }
    Ok(paths)
}

pub(crate) fn is_builtin(env: &Env, workspace: &Path, id: &str) -> Result<bool, String> {
    let data = catalog(env, workspace)?;
    Ok(data["packages"].as_array().into_iter().flatten().any(|p| {
        p["enabled"] == true
            && p["templates"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|t| t == id)
    }) || id.strip_prefix("flow-").is_some_and(|key| {
        data["workflows"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|f| f["id"] == key)
    }))
}

fn python(env: &Env, package: &Value) -> Option<PathBuf> {
    let folder = package["runtime"]["pythonEnv"]
        .as_str()
        .filter(|v| valid(v))?;
    let binary = if cfg!(windows) {
        "Scripts/python.exe"
    } else {
        "bin/python"
    };
    Some(env.data_dir().join("runtime").join(folder).join(binary))
}

/// Private interpreters are opt-in. Do not override the shared interpreter.
pub(crate) fn export_paths(env: &Env, cmd: &mut std::process::Command) {
    if let Some(dir) = root(env) {
        cmd.env(
            "SCIMESH_RESEARCH_DIR",
            crate::artifact_file::native_path(&dir),
        );
    }
    for src in installed_sources(env).unwrap_or_default() {
        if let Some(path) = python(env, &src.package) {
            let key = src
                .key
                .to_ascii_uppercase()
                .replace(['-', '.'], "_");
            cmd.env(
                format!("SCIMESH_EXTENSION_{key}_PYTHON"),
                crate::artifact_file::native_path(&path),
            );
        }
    }
}

#[derive(Default)]
pub(super) struct Execution {
    pub interpreter: Option<PathBuf>,
    pub missing_env: Option<(String, PathBuf)>,
}

pub(super) fn execution(
    env: &Env,
    workspace: &Path,
    code: Option<&str>,
) -> Result<Execution, String> {
    let script = code.unwrap_or_default();
    let explicit = script
        .lines()
        .next()
        .and_then(|s| s.strip_prefix("# kappapilot-extension: "))
        .map(str::trim);
    if explicit == Some("core") || script.is_empty() {
        return Ok(Execution::default());
    }
    let Some(ext_id) = explicit else {
        return Ok(Execution::default());
    };
    let off = disabled(workspace)?;
    let sources = installed_sources(env)?;
    let base_enabled: BTreeSet<String> = sources
        .iter()
        .filter(|src| src.key == "core" || !off.contains(&src.key))
        .map(|src| src.key.clone())
        .collect();
    for src in sources {
        if src.key != ext_id {
            continue;
        }
        let missing_dep = src.package["requires"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str())
            .any(|req| !base_enabled.contains(req));
        if off.contains(&src.key) || missing_dep {
            return Err(format!("Extension {} is disabled for this project", src.key));
        }
        // Some extension nodes only process documents or metadata. They can use the
        // workflow interpreter while retaining this package's project enablement checks.
        if script.lines().take_while(|line| line.starts_with('#'))
            .any(|line| line.trim_end() == "# kappapilot-python: workflow")
        {
            return Ok(Execution { interpreter: super::langgraph_setup::active_python(env).ok(), missing_env: None });
        }
        let declared_env = src.package["runtime"]["pythonEnv"]
            .as_str()
            .filter(|v| valid(v))
            .map(str::to_owned);
        let expected = python(env, &src.package);
        let interpreter = expected.clone().filter(|p| p.is_file());
        let missing_env = match (declared_env, expected, &interpreter) {
            (Some(name), Some(path), None) => Some((name, path)),
            _ => None,
        };
        return Ok(Execution {
            interpreter,
            missing_env,
        });
    }
    Err(format!("Missing research extension {ext_id}"))
}

fn is_tool_disabled(overrides: &Value, id: &str) -> bool {
    overrides["tools"]
        .get(id)
        .and_then(|entry| entry.get("enabled"))
        .and_then(Value::as_bool)
        == Some(false)
}

/// Reject a saved workflow before staging data or executing an earlier node.
/// Recheck on execution too, since the project can change while awaiting approval.
pub(crate) fn check_nodes(
    env: &Env,
    workspace: &Path,
    nodes: &[super::WorkflowNode],
) -> Result<(), String> {
    let overrides = read_overrides(workspace)?;
    check_nodes_with_overrides(env, workspace, nodes, &overrides)
}

fn check_nodes_with_overrides(
    env: &Env,
    workspace: &Path,
    nodes: &[super::WorkflowNode],
    overrides: &Value,
) -> Result<(), String> {
    use super::WorkflowNode;
    for node in nodes {
        match node {
            WorkflowNode::Code { script, .. } => {
                execution(env, workspace, script.as_deref())?;
            }
            WorkflowNode::Agent { expert_id, .. } => {
                if names(env, workspace, "specialists", false)?.contains(expert_id) {
                    return Err(format!(
                        "Specialist {expert_id} is disabled for this project"
                    ));
                }
            }
            WorkflowNode::Tool {
                server_id,
                tool_name,
                ..
            } => {
                let slash = format!("{server_id}/{tool_name}");
                let under = format!("{server_id}_{tool_name}");
                if is_tool_disabled(overrides, &slash)
                    || is_tool_disabled(overrides, tool_name)
                    || is_tool_disabled(overrides, &under)
                {
                    return Err(format!(
                        "Tool {server_id}/{tool_name} is disabled for this project"
                    ));
                }
            }
            WorkflowNode::Loop { body_nodes, .. } => {
                check_nodes_with_overrides(env, workspace, body_nodes, overrides)?
            }
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optional_package_runtime_is_project_scoped() {
        let tmp = std::env::temp_dir().join(super::super::store::id("isolation").unwrap());
        let root = tmp.join("research");
        let env = Env::new(tmp.join("data"), tmp.clone(), None, "test".into());
        let ws = tmp.join("project");
        fs::create_dir_all(&ws).unwrap();
        let ws = ws.canonicalize().unwrap();
        fs::create_dir_all(root.join("tools")).unwrap();
        fs::write(
            root.join("tools/catalog.json"),
            r#"{"id":"core","version":1,"schemaVersion":1,"tools":[]}"#,
        )
        .unwrap();
        let signed = Some("# kappapilot-extension: sample\nprint(1)");
        let workflow_python = Some("# kappapilot-extension: sample\n# kappapilot-python: workflow\nprint(1)");
        assert_eq!(
            catalog(&env, &ws).unwrap()["packages"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(execution(&env, &ws, signed).is_err());
        assert!(execution(&env, &ws, Some("print(1)"))
            .unwrap()
            .interpreter
            .is_none());
        let package = json!({
            "id":"sample", "version":1, "schemaVersion":1, "tools":[],
            "templates":["my-template"], "specialists":["my-expert"], "examples":["my-data"],
            "runtime":{"pythonEnv":"sample-env"}
        });
        let folder = root.join("extensions/domains/sample");
        fs::create_dir_all(folder.join("engines")).unwrap();
        fs::write(folder.join("extension.json"), package.to_string()).unwrap();
        let interpreter = python(&env, &package).unwrap();
        let missing = execution(&env, &ws, signed).unwrap();
        assert!(execution(&env, &ws, workflow_python).unwrap().missing_env.is_none());
        assert!(missing.interpreter.is_none());
        assert_eq!(missing.missing_env, Some(("sample-env".into(), interpreter.clone())));
        fs::create_dir_all(interpreter.parent().unwrap()).unwrap();
        fs::write(&interpreter, "").unwrap();
        let ready = execution(&env, &ws, signed).unwrap();
        assert_eq!(ready.interpreter, Some(interpreter));
        assert!(ready.missing_env.is_none());
        assert!(is_builtin(&env, &ws, "my-template").unwrap());
        configure(&env, &ws, "sample", false).unwrap();
        assert!(!is_builtin(&env, &ws, "my-template").unwrap());
        assert!(names(&env, &ws, "specialists", false)
            .unwrap()
            .contains("my-expert"));
        assert!(names(&env, &ws, "examples", true).unwrap().is_empty());
        assert!(execution(&env, &ws, signed).is_err());
        assert!(execution(&env, &ws, workflow_python).is_err());
        assert!(execution(&env, &ws, Some("# kappapilot-extension: core"))
            .unwrap()
            .interpreter
            .is_none());
        fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn extensions_are_workspace_scoped_and_cannot_replace_core() {
        let tmp = std::env::temp_dir().join(format!(
            "catalog-{}",
            super::super::store::id("test").unwrap()
        ));
        let root = tmp.join("research");
        let env = Env::new(tmp.join("data"), tmp.clone(), None, "test".into());
        for dir in ["tools", "extensions/domains/sample", "first", "second"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        fs::write(
            root.join("tools/catalog.json"),
            r#"{"id":"core","version":1,"schemaVersion":1,"tools":[]}"#,
        )
        .unwrap();
        let manifest = root.join("extensions/domains/sample/extension.json");
        let sample = json!({
            "id": "sample", "schemaVersion": 1,
            "tools": [{"id":"demo.x", "version":1, "permission":"approval", "fields":[], "outputs":[]}],
            "workflows": [{"id":"demo-flow", "package":"core", "steps":[{"tool":"demo.x"}]}]
        });
        fs::write(&manifest, sample.to_string()).unwrap();
        let a = root.join("first").canonicalize().unwrap();
        let b = root.join("second").canonicalize().unwrap();
        let available = catalog(&env, &a).unwrap();
        assert_eq!(available["tools"][0]["id"], "demo.x");
        assert_eq!(available["workflows"][0]["package"], "sample");
        assert_eq!(
            configure(&env, &a, "sample", false).unwrap()["tools"],
            json!([])
        );
        assert_eq!(catalog(&env, &b).unwrap()["tools"][0]["id"], "demo.x");
        assert_eq!(catalog(&env, &a).unwrap()["workflows"], json!([]));
        assert!(configure(&env, &a, "core", false).is_err());
        assert!(configure(&env, &a, "unknown", true).is_err());
        assert_eq!(
            configure(&env, &a, "sample", true).unwrap()["tools"][0]["id"],
            "demo.x"
        );
        fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn three_tier_units_skills_templates_and_folder_portability() {
        let tmp = std::env::temp_dir().join(format!(
            "three-tier-{}",
            super::super::store::id("test").unwrap()
        ));
        let root = tmp.join("research");
        let env = Env::new(tmp.join("data"), tmp.clone(), None, "test".into());
        let ws = tmp.join("workspace");
        for dir in [
            "tools/units/l1-unit",
            "tools/skills/l1-skill",
            "extensions/capabilities/mat-base/units/shared-op",
            "extensions/capabilities/mat-base/skills/l2-skill",
            "extensions/capabilities/mat-base/agents",
            "extensions/domains/battery-demo/units/ion-calc",
            "extensions/domains/battery-demo/skills/l3-skill",
            "extensions/domains/battery-demo/workflows",
        ] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        fs::create_dir_all(&ws).unwrap();
        let ws = ws.canonicalize().unwrap();

        fs::write(
            root.join("tools/catalog.json"),
            r#"{"id":"core","title":"Core","version":1,"schemaVersion":1,"tools":[]}"#,
        )
        .unwrap();
        fs::write(
            root.join("tools/units/l1-unit/tool.json"),
            r#"{"id":"core.l1","title":"L1 Op","skill":"research-planning","version":1,"permission":"approval","fields":[],"outputs":[]}"#,
        )
        .unwrap();
        fs::write(root.join("tools/units/l1-unit/adapter.py"), "def run(ctx): pass\n").unwrap();
        fs::write(root.join("tools/skills/l1-skill/SKILL.md"), "---\nname: l1-skill\ndescription: L1\n---\n").unwrap();

        fs::write(
            root.join("extensions/capabilities/mat-base/extension.json"),
            r#"{"id":"mat-base","title":"Mat Base","version":1,"schemaVersion":1,"tools":[]}"#,
        )
        .unwrap();
        fs::write(
            root.join("extensions/capabilities/mat-base/units/shared-op/tool.json"),
            r#"{"id":"mat.shared","title":"Shared Op","skill":"data-modeling","version":1,"executionProfile":"local-gpu","exposure":["ui","workflow","agent"],"permission":"approval","fields":[],"outputs":[]}"#,
        )
        .unwrap();
        fs::write(
            root.join("extensions/capabilities/mat-base/units/shared-op/adapter.py"),
            "def run(ctx): pass\n",
        )
        .unwrap();
        fs::write(
            root.join("extensions/capabilities/mat-base/skills/l2-skill/SKILL.md"),
            "---\nname: l2-skill\ndescription: L2\n---\n",
        )
        .unwrap();
        fs::write(
            root.join("extensions/capabilities/mat-base/agents/mat-expert.md"),
            "---\ndescription: Expert\n---\n",
        )
        .unwrap();

        fs::write(
            root.join("extensions/domains/battery-demo/extension.json"),
            json!({
                "id": "battery-demo",
                "title": "Battery Demo",
                "skills": ["l2-skill", "l3-skill"],
                "catalogSections": [{ "id": "measurements", "title": "Measurements", "skills": ["l3-skill"], "tools": ["battery.ion"] }],
                "specialists": ["mat-expert"],
                "version": 1,
                "schemaVersion": 1,
                "requires": ["mat-base"],
                "tools": [],
                "starters": [{"id": "ion-flow", "title": "Screen electrolyte", "template": "ion-flow"}]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            root.join("extensions/domains/battery-demo/units/ion-calc/tool.json"),
            r#"{"id":"battery.ion","title":"Ion Calc","skill":"data-modeling","version":1,"executionProfile":"remote-async","permission":"approval","fields":[],"outputs":[]}"#,
        )
        .unwrap();
        fs::write(
            root.join("extensions/domains/battery-demo/units/ion-calc/adapter.py"),
            "def run(ctx): pass\n",
        )
        .unwrap();
        fs::write(
            root.join("extensions/domains/battery-demo/skills/l3-skill/SKILL.md"),
            "---\nname: l3-skill\ndescription: L3\n---\n",
        )
        .unwrap();
        fs::write(
            root.join("extensions/domains/battery-demo/workflows/ion-flow.json"),
            r#"{"schemaVersion":2,"title":"Ion Flow","goal":"Test","nodes":[],"limits":{"maxParallelNodes":1,"maxNodes":4,"maxAttempts":1,"maxAssignments":4}}"#,
        )
        .unwrap();

        let cat = catalog(&env, &ws).unwrap();
        let pkgs = cat["packages"].as_array().unwrap();
        assert_eq!(pkgs.len(), 3);
        let tier_of = |id: &str| pkgs.iter().find(|p| p["id"] == id).unwrap()["tier"].as_str().unwrap().to_string();
        assert_eq!(tier_of("core"), "core");
        assert_eq!(tier_of("mat-base"), "capability");
        assert_eq!(tier_of("battery-demo"), "domain");

        let tools = cat["tools"].as_array().unwrap();
        assert_eq!(
            tools.iter().find(|t| t["id"] == "mat.shared").unwrap()["package"],
            "mat-base"
        );
        assert_eq!(
            tools.iter().find(|t| t["id"] == "core.l1").unwrap()["handler"],
            "units/l1-unit/adapter.py"
        );
        assert_eq!(cat["templateDefinitions"][0]["id"], "ion-flow");
        assert!(extension_skills(&env).unwrap().contains_key("l1-skill"));
        assert!(extension_skills(&env).unwrap().contains_key("l2-skill"));
        assert!(extension_skills(&env).unwrap().contains_key("l3-skill"));
        assert!(extension_prompts(&env, "agent").unwrap().contains_key("mat-expert"));

        // Disabling capability pack cascades to domain pack and hides both L2 and L3 skills.
        configure(&env, &ws, "battery-demo", false).unwrap();
        assert!(names(&env, &ws, "skills", false).unwrap().contains("l3-skill"));
        assert!(!names(&env, &ws, "skills", false).unwrap().contains("l2-skill"));
        assert!(!names(&env, &ws, "specialists", false).unwrap().contains("mat-expert"));
        configure(&env, &ws, "battery-demo", true).unwrap();
        let after_disable = configure(&env, &ws, "mat-base", false).unwrap();
        let battery_pkg = after_disable["packages"].as_array().unwrap().iter().find(|p| p["id"] == "battery-demo").unwrap();
        assert_eq!(battery_pkg["enabled"], false);
        assert_eq!(battery_pkg["missingDependencies"], json!(["mat-base"]));
        let disabled_skills = names(&env, &ws, "skills", false).unwrap();
        assert!(disabled_skills.contains("l2-skill"));
        assert!(disabled_skills.contains("l3-skill"));
        configure(&env, &ws, "mat-base", true).unwrap();

        // Moving a unit folder and a skill folder across tiers re-assigns ownership with zero config edits.
        fs::rename(
            root.join("extensions/capabilities/mat-base/units/shared-op"),
            root.join("extensions/domains/battery-demo/units/shared-op"),
        )
        .unwrap();
        fs::rename(
            root.join("extensions/capabilities/mat-base/skills/l2-skill"),
            root.join("extensions/domains/battery-demo/skills/l2-skill"),
        )
        .unwrap();
        let moved = catalog(&env, &ws).unwrap();
        assert_eq!(
            moved["tools"].as_array().unwrap().iter().find(|t| t["id"] == "mat.shared").unwrap()["package"],
            "battery-demo"
        );
        let battery_skills = moved["packages"].as_array().unwrap().iter().find(|p| p["id"] == "battery-demo").unwrap()["skills"].as_array().unwrap();
        assert!(battery_skills.iter().any(|s| s == "l2-skill"));

        let saved_overrides = configure_overrides(&env, &ws, json!({
            "schemaVersion": 1,
            "skills": { "l1-skill": { "tier": "capability", "package": "mat-base" } },
            "tools": {
                "core.l1": { "tier": "domain", "package": "battery-demo", "section": "measurements", "enabled": false },
                "scimesh/list_files": { "tier": "core", "package": "core", "enabled": false },
                "bash": { "tier": "core", "package": "core", "enabled": false }
            }
        })).unwrap();
        assert_eq!(saved_overrides["overrides"]["skills"]["l1-skill"]["tier"], "capability");
        assert_eq!(saved_overrides["overrides"]["tools"]["core.l1"]["package"], "battery-demo");
        assert_eq!(saved_overrides["overrides"]["tools"]["core.l1"]["section"], "measurements");
        let mut invalid_section = saved_overrides["overrides"].clone();
        invalid_section["tools"]["core.l1"]["package"] = json!("mat-base");
        assert!(configure_overrides(&env, &ws, invalid_section).is_err());
        assert_eq!(catalog(&env, &ws).unwrap()["overrides"], saved_overrides["overrides"]);
        assert_eq!(saved_overrides["overrides"]["tools"]["bash"]["enabled"], false);
        assert!(saved_overrides["runtimeTools"].as_array().unwrap().iter().any(|t| t["id"] == "bash" && t["sourceKind"] == "builtin-agent"));
        assert!(saved_overrides["runtimeTools"].as_array().unwrap().iter().any(|t| t["id"] == "present_artifact" && t["sourceKind"] == "host-plugin"));
        assert!(configure_overrides(&env, &ws, json!({"schemaVersion": 1, "skills": {"BAD": {"tier": "core"}}, "tools": {}})).is_err());

        let disabled_node: crate::workflow::WorkflowNode = serde_json::from_value(json!({
            "kind": "tool",
            "id": "t1",
            "serverId": "scimesh",
            "toolName": "list_files"
        }))
        .unwrap();
        assert!(check_nodes(&env, &ws, &[disabled_node]).is_err());

        // Manifest-declared ML model assets report bundled & ready vs missing weights cleanly.
        let weights_dir = root.join("extensions/domains/battery-demo/models");
        fs::create_dir_all(&weights_dir).unwrap();
        fs::write(weights_dir.join("ckpt.pt"), b"weights-bytes").unwrap();
        let mut domain_pkg_json: Value = serde_json::from_str(
            &fs::read_to_string(root.join("extensions/domains/battery-demo/extension.json")).unwrap(),
        )
        .unwrap();
        domain_pkg_json["models"] = json!([
            {
                "id": "demo-ready",
                "title": "Demo Ready Model",
                "bundled": true,
                "skills": ["l3-skill"],
                "files": [{ "path": "models/ckpt.pt" }]
            },
            {
                "id": "demo-missing",
                "title": "Demo Missing Model",
                "bundled": true,
                "files": [{ "path": "models/missing.pt" }]
            }
        ]);
        fs::write(
            root.join("extensions/domains/battery-demo/extension.json"),
            serde_json::to_string_pretty(&domain_pkg_json).unwrap(),
        )
        .unwrap();
        let with_models = catalog(&env, &ws).unwrap();
        let domain_entry = with_models["packages"].as_array().unwrap().iter().find(|p| p["id"] == "battery-demo").unwrap();
        let assets = domain_entry["modelAssets"].as_array().unwrap();
        assert_eq!(assets.len(), 2);
        assert_eq!(assets[0]["id"], "demo-ready");
        assert_eq!(assets[0]["ready"], true);
        assert_eq!(assets[0]["totalBytes"], 13);
        assert_eq!(assets[1]["id"], "demo-missing");
        assert_eq!(assets[1]["ready"], false);
        assert_eq!(assets[1]["missingFiles"], json!(["models/missing.pt"]));

        fs::remove_dir_all(tmp).unwrap();
    }
}
