//! Trusted application packages only. Project settings select packages, never executable paths.
use crate::env::Env;
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

const SETTINGS: &str = "research-extensions.json";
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

fn installed(env: &Env) -> Result<Vec<Value>, String> {
    let Some(dir) = root(env) else {
        return Ok(Vec::new());
    };
    let mut paths = vec![("core".to_string(), dir.join("tools/catalog.json"))];
    let extensions = dir.join("extensions");
    if extensions.is_dir() {
        let mut manifests = Vec::new();
        for entry in fs::read_dir(extensions).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path().join("extension.json");
            if entry.file_type().map_err(|e| e.to_string())?.is_dir() && path.is_file() {
                manifests.push((entry.file_name().to_string_lossy().into_owned(), path));
            }
        }
        manifests.sort();
        paths.extend(manifests);
    }
    let mut packages = Vec::new();
    for (key, path) in paths {
        crate::agent_config::reject_link(&path).map_err(|e| e.to_string())?;
        let package: Value = serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        if package["schemaVersion"] != 1
            || package["id"] != key
            || !valid(&key)
            || (key == "core" && !packages.is_empty())
        {
            return Err(format!("Invalid research package {key}"));
        }
        packages.push(package);
    }
    Ok(packages)
}

pub(crate) fn catalog(env: &Env, workspace: &Path) -> Result<Value, String> {
    let off = disabled(workspace)?;
    let mut packages = Vec::new();
    let mut tools = Vec::new();
    let mut workflows: Vec<Value> = Vec::new();
    let mut ids = BTreeSet::new();
    let mut flow_ids = BTreeSet::new();
    let mut templates = BTreeSet::new();
    for package in installed(env)? {
        let key = package["id"].as_str().ok_or("Invalid package id")?;
        let enabled = key == "core" || !off.contains(key);
        for template in package["templates"].as_array().into_iter().flatten() {
            let id = template.as_str().ok_or("Invalid template id")?;
            if !valid(id) || !templates.insert(id.to_string()) {
                return Err(format!("Invalid or duplicate workflow template {id}"));
            }
        }
        packages.push(json!({"id":key,"version":package["version"],"title":package["title"],"enabled":enabled,
                            "templates":package["templates"].as_array().cloned().unwrap_or_default(),
                            "legacyScriptMarkers":package["runtime"]["legacyScriptMarkers"].as_array().cloned().unwrap_or_default(),
                            "examples":package["examples"].as_array().cloned().unwrap_or_default(),
                            "specialists":package["specialists"].as_array().cloned().unwrap_or_default(),
                            "commands":package["commands"].as_array().cloned().unwrap_or_default()}));
        if !enabled {
            continue;
        }
        for mut tool in package["tools"]
            .as_array()
            .ok_or("Missing tools")?
            .iter()
            .cloned()
        {
            let id = tool["id"].as_str().ok_or("Missing tool ID")?;
            if !valid(id)
                || !ids.insert(id.to_string())
                || tool["permission"] != "approval"
                || !tool["fields"].is_array()
                || !tool["outputs"].is_array()
                || tool["version"].as_u64().unwrap_or_default() == 0
            {
                return Err(format!("Invalid or duplicate research tool {id}"));
            }
            tool["package"] = json!(key);
            tools.push(tool);
        }
        for flow in package["workflows"].as_array().into_iter().flatten() {
            let id = flow["id"].as_str().ok_or("Workflow ID missing")?;
            if !valid(id) || !flow_ids.insert(id.to_string()) {
                return Err("Invalid or duplicate workflow".into());
            }
            workflows.push(flow.clone());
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
    Ok(json!({"schemaVersion":1,"packages":packages,"tools":tools,"workflows":workflows}))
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
    let mut ids = BTreeSet::new();
    for package in installed(env)? {
        let id = package["id"].as_str().ok_or("Invalid package id")?;
        if (id == "core" || !off.contains(id)) != enabled {
            continue;
        }
        for item in package[field].as_array().into_iter().flatten() {
            let value = item
                .as_str()
                .filter(|s| valid(s))
                .ok_or("Invalid resource name")?;
            ids.insert(value.to_owned());
        }
    }
    Ok(ids)
}

/// Only application-supplied, declared extension prompts may enter the shared profile.
/// The project chooses availability, never the source of prompt files.
pub(crate) fn extension_prompts(
    env: &Env,
    kind: &str,
) -> Result<std::collections::BTreeMap<String, PathBuf>, String> {
    let field = match kind {
        "agent" => "specialists",
        "command" => "commands",
        _ => return Err("Invalid profile resource".into()),
    };
    let mut paths = std::collections::BTreeMap::new();
    let Some(dir) = root(env) else {
        return Ok(paths);
    };
    for package in installed(env)? {
        let package_id = package["id"].as_str().ok_or("Invalid package ID")?;
        if package_id == "core" {
            continue;
        }
        let base = dir
            .join("extensions")
            .join(package_id)
            .join("profile")
            .join(kind);
        for name in package[field].as_array().into_iter().flatten() {
            let id = name
                .as_str()
                .filter(|id| valid(id))
                .ok_or("Invalid prompt ID")?;
            let path = base.join(format!("{id}.md"));
            if env
                .resource(&format!("profile/{kind}/{id}.md"))
                .is_some_and(|p| p.is_file())
                || paths.contains_key(id)
            {
                return Err(format!("Duplicate {kind} {id}"));
            }
            crate::agent_config::reject_link(&path)?;
            if path.is_file() {
                paths.insert(id.to_owned(), path);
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
    for package in installed(env).unwrap_or_default() {
        if let Some(path) = python(env, &package) {
            let key = package["id"]
                .as_str()
                .unwrap_or_default()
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
    pub legacy_engines: Option<PathBuf>,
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
    for package in installed(env)? {
        let id = package["id"].as_str().ok_or("Invalid package id")?;
        if id == "core" {
            continue;
        }
        let legacy = explicit.is_none()
            && package["runtime"]["legacyScriptMarkers"]
                .as_array()
                .is_some_and(|markers| {
                    !markers.is_empty()
                        && markers.iter().all(|m| {
                            m.as_str()
                                .is_some_and(|s| !s.is_empty() && script.contains(s))
                        })
                });
        if explicit != Some(id) && !legacy {
            continue;
        }
        if disabled(workspace)?.contains(id) {
            return Err(format!("Extension {id} is disabled for this project"));
        }
        return Ok(Execution {
            interpreter: python(env, &package).filter(|p| p.is_file()),
            legacy_engines: if legacy {
                root(env)
                    .map(|p| p.join("extensions").join(id).join("engines"))
                    .filter(|p| p.is_dir())
            } else {
                None
            },
        });
    }
    if let Some(id) = explicit {
        return Err(format!("Missing research extension {id}"));
    }
    Ok(Execution::default())
}

/// Reject a saved workflow before staging data or executing an earlier node.
/// Recheck on execution too, since the project can change while awaiting approval.
pub(crate) fn check_nodes(
    env: &Env,
    workspace: &Path,
    nodes: &[super::WorkflowNode],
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
            WorkflowNode::Loop { body_nodes, .. } => check_nodes(env, workspace, body_nodes)?,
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
        fs::create_dir_all(root.join("tools")).unwrap();
        fs::write(
            root.join("tools/catalog.json"),
            r#"{"id":"core","version":1,"schemaVersion":1,"tools":[]}"#,
        )
        .unwrap();
        let signed = Some("# kappapilot-extension: sample\nprint(1)");
        let legacy = Some("load_previous_runtime('sample-specific')");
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
            "runtime":{"pythonEnv":"sample-env", "legacyScriptMarkers":["load_previous_runtime","sample-specific"]}
        });
        let folder = root.join("extensions/sample");
        fs::create_dir_all(folder.join("engines")).unwrap();
        fs::write(folder.join("extension.json"), package.to_string()).unwrap();
        let interpreter = python(&env, &package).unwrap();
        fs::create_dir_all(interpreter.parent().unwrap()).unwrap();
        fs::write(&interpreter, "").unwrap();
        assert_eq!(
            execution(&env, &ws, signed).unwrap().interpreter,
            Some(interpreter)
        );
        assert!(execution(&env, &ws, legacy)
            .unwrap()
            .legacy_engines
            .is_some());
        assert!(execution(&env, &ws, Some("load_previous_runtime()"))
            .unwrap()
            .interpreter
            .is_none());
        assert!(is_builtin(&env, &ws, "my-template").unwrap());
        configure(&env, &ws, "sample", false).unwrap();
        assert!(!is_builtin(&env, &ws, "my-template").unwrap());
        assert!(names(&env, &ws, "specialists", false)
            .unwrap()
            .contains("my-expert"));
        assert!(names(&env, &ws, "examples", true).unwrap().is_empty());
        for code in [signed, legacy] {
            assert!(execution(&env, &ws, code).is_err());
        }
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
        for dir in ["tools", "extensions/sample", "first", "second"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        fs::write(
            root.join("tools/catalog.json"),
            r#"{"id":"core","version":1,"schemaVersion":1,"tools":[]}"#,
        )
        .unwrap();
        let manifest = root.join("extensions/sample/extension.json");
        fs::write(&manifest,r#"{"id":"sample","schemaVersion":1,"tools":[{"id":"demo.x","version":1,"permission":"approval","fields":[],"outputs":[]}]}"#).unwrap();
        let a = root.join("first").canonicalize().unwrap();
        let b = root.join("second").canonicalize().unwrap();
        assert_eq!(catalog(&env, &a).unwrap()["tools"][0]["id"], "demo.x");
        assert_eq!(
            configure(&env, &a, "sample", false).unwrap()["tools"],
            json!([])
        );
        assert_eq!(catalog(&env, &b).unwrap()["tools"][0]["id"], "demo.x");
        assert!(configure(&env, &a, "core", false).is_err());
        assert!(configure(&env, &a, "unknown", true).is_err());
        assert_eq!(
            configure(&env, &a, "sample", true).unwrap()["tools"][0]["id"],
            "demo.x"
        );
        fs::remove_dir_all(tmp).unwrap();
    }
}
