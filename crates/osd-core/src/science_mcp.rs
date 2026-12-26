// Curated open-source science MCP connectors (P1-2). One-click provisioning
// of PyPI MCP servers into an isolated `uv` virtualenv under `env.data_dir()`
// (shared by desktop and headless `osd server`) so the user's system Python stays
// untouched.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use crate::Env;
use crate::workflow::python_bridge::{uv_binary, uv_command};

const INSTALL_TIMEOUT: Duration = Duration::from_secs(300);

pub fn env_dir(env: &Env, name: Option<&str>) -> Result<PathBuf, String> {
    let runtime = env.data_dir().join("runtime");
    match name.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(runtime.join("science-mcp-env")),
        Some(n) => {
            if !is_safe_env_name(n) {
                return Err("invalid env name".into());
            }
            Ok(runtime.join("science-mcp-envs").join(n))
        }
    }
}

/// Absolute path to the managed interpreter in the shared or isolated science-MCP env.
pub fn python_bin(env: &Env, name: Option<&str>) -> Result<PathBuf, String> {
    let dir = env_dir(env, name)?;
    #[cfg(windows)]
    return Ok(dir.join("Scripts").join("python.exe"));
    #[cfg(not(windows))]
    Ok(dir.join("bin").join("python"))
}

/// Return the managed interpreter path if the target env exists, else `None`.
pub fn python(env: &Env, name: Option<&str>) -> Result<Option<String>, String> {
    let py = python_bin(env, name)?;
    Ok(py.exists().then(|| py.to_string_lossy().to_string()))
}

fn script_bin(py: &Path, bin: &str) -> Option<PathBuf> {
    let dir = py.parent()?;
    #[cfg(windows)]
    let path = dir.join(format!("{bin}.exe"));
    #[cfg(not(windows))]
    let path = dir.join(bin);
    Some(path)
}

/// Fast local presence check so re-enabling a connector whose package is
/// already installed skips network `uv pip install`.
pub fn package_already_installed(
    py: &Path,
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
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    cmd.status().is_ok_and(|s| s.success())
}

fn run_uv_sync(
    env: &Env,
    dir: &Path,
    args: &[&str],
    label: &str,
) -> Result<(), String> {
    let uv = uv_binary("SCIMESH_UV", "science MCP")?;
    let mut cmd = uv_command(&uv, dir, env, "SCIMESH_UV_CACHE");
    cmd.args(args)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("{label} failed to run: {e}"))?;
    let mut tail: VecDeque<String> = VecDeque::new();
    if let Some(stderr) = child.stderr.take() {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if tail.len() >= 12 {
                tail.pop_front();
            }
            tail.push_back(trimmed.to_string());
        }
    }
    let deadline = Instant::now() + INSTALL_TIMEOUT;
    loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|e| format!("{label} status error: {e}"))?
        {
            return if status.success() {
                Ok(())
            } else {
                let summary = tail
                    .into_iter()
                    .rev()
                    .take(4)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join(" | ");
                Err(format!("{label} failed ({status}): {summary}"))
            };
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{label} timed out"));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn create_venv_sync(env: &Env, dir: &Path) -> Result<(), String> {
    let dir_str = dir.to_string_lossy().to_string();
    let reuse_args = ["venv", &dir_str, "--python", "3.12", "--allow-existing"];
    let Err(reuse_err) = run_uv_sync(env, dir, &reuse_args, "uv venv") else {
        return Ok(());
    };
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let managed_args = [
        "venv",
        &dir_str,
        "--python",
        "3.12",
        "--allow-existing",
        "--managed-python",
    ];
    run_uv_sync(env, dir, &managed_args, "uv venv (managed Python)").map_err(|managed_err| {
        format!("system Python failed ({reuse_err}); managed-Python fallback also failed: {managed_err}")
    })
}

/// Provision a PyPI MCP package into the shared or isolated env synchronously
/// (for headless gateway requests). Returns the managed Python path.
pub fn setup(
    env: &Env,
    package: &str,
    env_name: Option<&str>,
    bin: Option<&str>,
    module: Option<&str>,
) -> Result<String, String> {
    if !is_safe_package(package) {
        return Err("invalid package name".into());
    }
    let dir = env_dir(env, env_name)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let py = python_bin(env, env_name)?;
    if package_already_installed(&py, package, bin, module) {
        return Ok(py.to_string_lossy().to_string());
    }
    if !py.exists() {
        create_venv_sync(env, &dir)?;
    }
    let py_str = py.to_string_lossy().to_string();
    run_uv_sync(
        env,
        &dir,
        &["pip", "install", "--python", &py_str, package],
        "uv pip install",
    )?;
    Ok(py_str)
}

pub fn is_safe_env_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

/// A PyPI package name (letters/digits/._-), optionally with `[extras]` and/or
/// pinned with `==<version>`. Rejects anything that could smuggle extra pip
/// args or shell metacharacters.
pub fn is_safe_package(pkg: &str) -> bool {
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
