// Tauri wrapper around `osd_core::compute`, adding interactive desktop SSH
// session (`ssh_session`) support on top of the shared core logic.

use osd_core::compute::{
    self, PROBE_SCRIPT, apply_probe_result, is_safe_job_id, parse_squeue, ssh_args,
};
pub use osd_core::compute::{ComputeProbe, HpcJob, Machine};
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

pub(crate) fn is_safe_host(host: &str) -> bool {
    compute::is_safe_host(host)
}

#[tauri::command]
pub async fn list_ssh_hosts() -> Result<Vec<String>, String> {
    crate::run_blocking(|| Ok(compute::list_ssh_hosts())).await
}

async fn run_ssh(app: &AppHandle, host: &str, command: &str) -> Result<(i32, String, String), String> {
    let config = crate::ssh_session::config_path(app);
    let args = ssh_args(host, command, config.as_deref())?;
    let out = app
        .shell()
        .command("ssh")
        .args(args)
        .output()
        .await
        .map_err(|e| format!("ssh failed to run: {e}"))?;
    Ok((
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    ))
}

pub(crate) fn materialize_active(app: &AppHandle) {
    compute::materialize_active(&crate::env_of(app));
}

#[tauri::command]
pub async fn compute_machines(app: AppHandle) -> Result<Vec<Machine>, String> {
    let env = crate::env_of(&app);
    crate::run_blocking(move || compute::machines(&env)).await
}

#[tauri::command]
pub async fn add_compute_machine(
    app: AppHandle,
    host: String,
    label: Option<String>,
) -> Result<(), String> {
    let env = crate::env_of(&app);
    crate::run_blocking(move || compute::add_machine(&env, &host, label)).await
}

#[tauri::command]
pub async fn remove_compute_machine(app: AppHandle, host: String) -> Result<(), String> {
    let env = crate::env_of(&app);
    crate::run_blocking(move || compute::remove_machine(&env, &host)).await
}

#[tauri::command]
pub async fn compute_probe(app: AppHandle, host: String) -> Result<ComputeProbe, String> {
    let (code, stdout, stderr) = run_ssh(&app, &host, PROBE_SCRIPT).await?;
    let env = crate::env_of(&app);
    crate::run_blocking(move || Ok(apply_probe_result(&env, &host, code, &stdout, &stderr))).await
}

#[tauri::command]
pub async fn compute_jobs(app: AppHandle, host: String) -> Result<Vec<HpcJob>, String> {
    let (code, stdout, stderr) =
        run_ssh(&app, &host, "squeue -u \"$USER\" -h -o '%i|%T|%M|%P|%j'").await?;
    if code != 0 {
        return Err(stderr
            .lines()
            .last()
            .unwrap_or("squeue failed")
            .trim()
            .to_string());
    }
    Ok(parse_squeue(&stdout))
}

#[tauri::command]
pub async fn compute_cancel(app: AppHandle, host: String, job_id: String) -> Result<(), String> {
    if !is_safe_job_id(&job_id) {
        return Err("invalid job id".into());
    }
    let (code, _, stderr) = run_ssh(&app, &host, &format!("scancel '{job_id}'")).await?;
    if code != 0 {
        return Err(stderr
            .lines()
            .last()
            .unwrap_or("scancel failed")
            .trim()
            .to_string());
    }
    Ok(())
}
