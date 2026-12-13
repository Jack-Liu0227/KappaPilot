// Curated open-source science MCP connectors (P1-2). We do NOT reimplement
// literature/database access — we one-click provision existing open-source MCP
// servers (e.g. paper-search-mcp, biomcp) into a shared ISOLATED uv env under
// app data (the user's Python is untouched), then register them in OpenCode's
// config. The frontend holds the curated catalog; here we just install a pip
// package and report the managed interpreter path.
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn env_dir(app: &AppHandle, env: Option<&str>) -> Result<PathBuf, String> {
    let runtime = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("runtime");
    match env.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(runtime.join("science-mcp-env")),
        Some(name) => {
            if !is_safe_env_name(name) {
                return Err("invalid env name".into());
            }
            Ok(runtime.join("science-mcp-envs").join(name))
        }
    }
}

/// Absolute path to the managed interpreter in the shared or isolated science-MCP env.
fn python_bin(app: &AppHandle, env: Option<&str>) -> Result<PathBuf, String> {
    let dir = env_dir(app, env)?;
    #[cfg(windows)]
    return Ok(dir.join("Scripts").join("python.exe"));
    #[cfg(not(windows))]
    Ok(dir.join("bin").join("python"))
}

/// The managed interpreter path if the target env exists, else None. The
/// frontend derives launch commands (`<python> -m <module> …`) from this.
#[tauri::command]
pub async fn science_mcp_python(
    app: AppHandle,
    env: Option<String>,
) -> Result<Option<String>, String> {
    crate::run_blocking(move || {
        let py = python_bin(&app, env.as_deref())?;
        Ok(py.exists().then(|| py.to_string_lossy().to_string()))
    })
    .await
}

fn script_bin(py: &std::path::Path, bin: &str) -> Option<PathBuf> {
    let dir = py.parent()?;
    #[cfg(windows)]
    let path = dir.join(format!("{bin}.exe"));
    #[cfg(not(windows))]
    let path = dir.join(bin);
    Some(path)
}

/// Fast local presence check so re-enabling a connector whose package is already
/// installed skips network `uv pip install`.
fn package_already_installed(
    py: &std::path::Path,
    package: &str,
    bin: Option<&str>,
    module: Option<&str>,
) -> bool {
    if !py.is_file() {
        return false;
    }
    if let Some(bin) = bin.map(str::trim).filter(|b| !b.is_empty()) {
        if !script_bin(py, bin).is_some_and(|p| p.is_file()) {
            return false;
        }
    }
    let pkg_name = package
        .split(['[', '='])
        .next()
        .unwrap_or(package)
        .trim();
    if pkg_name.is_empty() {
        return false;
    }
    let module_name = module.map(str::trim).filter(|m| !m.is_empty());
    let mut cmd = crate::runtime::quiet_command(py);
    cmd.args([
        "-B",
        "-c",
        "import importlib.metadata as m, importlib.util as u, sys; m.version(sys.argv[1]); mod = sys.argv[2]; sys.exit(0 if (not mod or u.find_spec(mod) is not None) else 1)",
        pkg_name,
        module_name.unwrap_or(""),
    ]);
    cmd.stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    cmd.status().is_ok_and(|s| s.success())
}

/// Provision one open-source MCP package into the shared or per-connector
/// isolated env with the bundled uv (creating the env on first use), and return
/// the managed Python path to launch it with. First run downloads a managed
/// Python (~tens of MB); already-installed connectors return immediately without
/// hitting the network. Streams progress as `setup-progress` events and fails
/// with a readable error when canceled or stalled (uv::run_uv).
#[tauri::command]
pub async fn setup_science_mcp(
    app: AppHandle,
    package: String,
    env: Option<String>,
    bin: Option<String>,
    module: Option<String>,
) -> Result<String, String> {
    // Guard against a caller sending an arbitrary spec (flags, extra args).
    if !is_safe_package(&package) {
        return Err("invalid package name".into());
    }
    let dir = env_dir(&app, env.as_deref())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let py = python_bin(&app, env.as_deref())?;
    let py_check = py.clone();
    let pkg_check = package.clone();
    let bin_check = bin.clone();
    let mod_check = module.clone();
    if crate::run_blocking(move || {
        Ok(package_already_installed(
            &py_check,
            &pkg_check,
            bin_check.as_deref(),
            mod_check.as_deref(),
        ))
    })
    .await?
    {
        return Ok(py.to_string_lossy().to_string());
    }

    let task = match env.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(name) => format!("science:{name}"),
        None => "science:shared".to_string(),
    };
    if !py.exists() {
        crate::uv::create_venv(&app, &task, &dir).await?;
    }
    crate::uv::run_uv(
        &app,
        &task,
        vec![
            "pip".into(),
            "install".into(),
            "--python".into(),
            py.to_string_lossy().to_string(),
            package,
        ],
        "uv pip install",
    )
    .await?;
    Ok(py.to_string_lossy().to_string())
}

fn is_safe_env_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

/// A PyPI package name (letters/digits/._-), optionally with `[extras]` and/or
/// pinned with `==<version>`. Rejects anything that could smuggle extra pip
/// args or shell metacharacters.
fn is_safe_package(pkg: &str) -> bool {
    let (name_and_extras, version) = match pkg.split_once("==") {
        Some((left, ver)) => {
            if ver.is_empty()
                || !ver
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
            {
                return false;
            }
            (left, Some(ver))
        }
        None => (pkg, None),
    };
    let _ = version;
    let (name, extras) = match name_and_extras.split_once('[') {
        Some((n, rest)) => {
            let Some(inner) = rest.strip_suffix(']') else {
                return false;
            };
            if inner.is_empty()
                || inner.split(',').any(|e| {
                    e.is_empty()
                        || !e
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
                })
            {
                return false;
            }
            (n, Some(inner))
        }
        None => (name_and_extras, None),
    };
    let _ = extras;
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

#[cfg(test)]
mod tests {
    use super::{is_safe_env_name, is_safe_package};

    #[test]
    fn accepts_real_package_names_extras_and_pins() {
        assert!(is_safe_package("paper-search-mcp"));
        assert!(is_safe_package("biomcp-python"));
        assert!(is_safe_package("jupyter-mcp-server==0.14.0"));
        assert!(is_safe_package("docling-mcp[local]"));
        assert!(is_safe_package("docling-mcp[local,s3]==3.5.1"));
    }

    #[test]
    fn rejects_flag_and_metacharacter_injection() {
        assert!(!is_safe_package(""));
        assert!(!is_safe_package("--upgrade"));
        assert!(!is_safe_package("pkg; rm -rf /"));
        assert!(!is_safe_package("pkg && echo"));
        assert!(!is_safe_package("pkg --index-url http://evil"));
        assert!(!is_safe_package("pkg\nother"));
        assert!(!is_safe_package("pkg[]"));
        assert!(!is_safe_package("pkg[local"));
        assert!(!is_safe_package("pkg[local,]"));
        assert!(!is_safe_package("pkg=="));
        assert!(!is_safe_package("pkg==1.0 --extra"));
    }

    #[test]
    fn validates_isolated_env_names() {
        assert!(is_safe_env_name("docling"));
        assert!(is_safe_env_name("materials-project"));
        assert!(is_safe_env_name("zotero_mcp"));
        assert!(!is_safe_env_name(""));
        assert!(!is_safe_env_name("-flag"));
        assert!(!is_safe_env_name("../escape"));
        assert!(!is_safe_env_name("a/b"));
        assert!(!is_safe_env_name("a b"));
    }
}
