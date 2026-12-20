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

pub(crate) fn catalog(env: &Env, workspace: &Path) -> Result<Value, String> {
    let Some(dir) = root(env) else {
        return Ok(json!({"schemaVersion":1,"packages":[],"tools":[],"workflows":[]}));
    };
    let off = disabled(workspace)?;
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
    let mut tools = Vec::new();
    let mut workflows: Vec<Value> = Vec::new();
    let mut ids = BTreeSet::new();
    let mut flow_ids = BTreeSet::new();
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
        let enabled = key == "core" || !off.contains(&key);
        packages.push(json!({"id":key,"version":package["version"],"title":package["title"],"enabled":enabled,
                            "templates":package["templates"].as_array().cloned().unwrap_or_default()}));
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

// Code snapshots from the original thermal starters use the old engine path.
pub(crate) fn configure_command(
    env: &Env,
    workspace: &Path,
    code: Option<&str>,
    cmd: &mut std::process::Command,
) -> Result<(), String> {
    let Some(dir) = root(env) else { return Ok(()) };
    cmd.env(
        "SCIMESH_RESEARCH_DIR",
        crate::artifact_file::native_path(&dir),
    );
    let engines = dir.join("extensions/thermal-transport/engines");
    if code.is_some_and(|text| {
        text.contains("def find_skill(name):") && text.contains("thermal-screening")
    }) {
        if disabled(workspace)?.contains("thermal-transport") {
            return Err("Enable the thermal transport extension for this workflow".into());
        }
        if engines.is_dir() && !code.is_some_and(|text| text.contains("SCIMESH_RESEARCH_DIR")) {
            cmd.env(
                "SCIMESH_SKILLS_CORE_DIR",
                crate::artifact_file::native_path(&engines),
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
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
