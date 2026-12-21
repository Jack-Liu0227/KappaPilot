// Built-in example projects (P0-1 / P1-1): real, small datasets bundled as
// resources and copied into the workspace on demand, so the agent runs a
// genuine analysis on genuine data — including a non-bio one (climate-trends).
use std::path::Path;

use crate::env::Env;
use crate::runtime::workspace_dir;

/// Copy `src` into `dst` recursively WITHOUT overwriting existing files — a
/// re-installed example must never clobber the user's edited copy.
pub fn copy_missing(src: &Path, dst: &Path) -> std::io::Result<()> {
    if dst.is_symlink() {
        return Err(std::io::Error::other("Example destination cannot be a link"));
    }
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_missing(&entry.path(), &to)?;
        } else if entry.file_type()?.is_file() && !to.exists() && !to.is_symlink() {
            std::fs::copy(entry.path(), &to)?;
        }
    }
    Ok(())
}

/// Copy a bundled example project into the workspace (idempotent, never
/// overwrites) and return its workspace-relative directory name.
pub fn install_example(env: &Env, name: String) -> Result<String, String> {
    install_example_in_directory(env, name, None)
}

pub fn install_example_in_directory(env: &Env, name: String, directory: Option<&str>) -> Result<String, String> {
    let root = if directory.is_some() {
        crate::structure_file::workspace_root(env, None, directory)?
    } else {
        workspace_dir(env)?
    };
    if !crate::workflow::research::names(env, &root, "examples", true)?.contains(&name) {
        return Err(format!("Unknown or disabled example: {name}"));
    }
    let src = env.resource(&format!("examples/{name}")).filter(|p| p.is_dir())
        .ok_or_else(|| "example not bundled in this build".to_string())?;
    let dst = root.join(&name);
    copy_missing(&src, &dst).map_err(|e| format!("example install failed: {e}"))?;
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::copy_missing;

    #[test]
    fn installs_in_the_session_directory_instead_of_the_active_directory() {
        let root = std::env::temp_dir().join(format!("kappapilot-starter-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&root).unwrap();
        let env = crate::Env::new(root.join("state"), root.join("resources"), Some(root.join("docs")), "test".into());
        std::fs::create_dir_all(env.data_dir().join("runtime")).unwrap();
        let base = root.join("workspaces");
        crate::runtime::set_workspace_base(&env, base.to_string_lossy().into()).unwrap();
        let session = base.join("sessions/starter");
        std::fs::create_dir_all(&session).unwrap();
        crate::runtime::set_workspace(&env, base.to_string_lossy().into()).unwrap();
        let tools = env.resource_dir().join("research/tools");
        std::fs::create_dir_all(&tools).unwrap();
        std::fs::write(tools.join("catalog.json"), r#"{"id":"core","schemaVersion":1,"examples":["example-data"]}"#).unwrap();
        let source = env.resource_dir().join("examples/example-data/data");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join("fixture.csv"), "demo").unwrap();
        super::install_example_in_directory(&env, "example-data".into(), session.to_str()).unwrap();
        assert_eq!(std::fs::read_to_string(session.join("example-data/data/fixture.csv")).unwrap(), "demo");
        assert!(!base.join("example-data").exists());
        let outside = root.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        assert!(super::install_example_in_directory(&env, "example-data".into(), outside.to_str()).is_err());
        assert!(!outside.join("example-data").exists());
    }

    #[test]
    fn copies_recursively_but_never_overwrites() {
        let base = std::env::temp_dir().join(format!("ai4s-example-{}", std::process::id()));
        let src = base.join("src");
        let dst = base.join("dst");
        std::fs::create_dir_all(src.join("data")).unwrap();
        std::fs::write(src.join("README.md"), "bundled readme").unwrap();
        std::fs::write(src.join("data/x.csv"), "a,b\n1,2\n").unwrap();

        copy_missing(&src, &dst).unwrap();
        assert_eq!(std::fs::read_to_string(dst.join("data/x.csv")).unwrap(), "a,b\n1,2\n");

        // The user edits a file; re-installing must keep the edit.
        std::fs::write(dst.join("README.md"), "user edited").unwrap();
        copy_missing(&src, &dst).unwrap();
        assert_eq!(std::fs::read_to_string(dst.join("README.md")).unwrap(), "user edited");

        let _ = std::fs::remove_dir_all(base);
    }
}
