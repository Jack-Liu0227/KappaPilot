// Tauri wrapper around `osd_core::science_mcp` that streams desktop `setup-progress`
// events and supports cancellation via `uv::run_uv`.

use osd_core::science_mcp::{
    env_dir, is_safe_package, package_already_installed, python, python_bin,
};
use tauri::AppHandle;

#[tauri::command]
pub async fn science_mcp_python(
    app: AppHandle,
    env: Option<String>,
) -> Result<Option<String>, String> {
    let app_env = crate::env_of(&app);
    crate::run_blocking(move || python(&app_env, env.as_deref())).await
}

#[tauri::command]
pub async fn setup_science_mcp(
    app: AppHandle,
    package: String,
    env: Option<String>,
    bin: Option<String>,
    module: Option<String>,
) -> Result<String, String> {
    if !is_safe_package(&package) {
        return Err("invalid package name".into());
    }
    let app_env = crate::env_of(&app);
    let dir = env_dir(&app_env, env.as_deref())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let py = python_bin(&app_env, env.as_deref())?;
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
