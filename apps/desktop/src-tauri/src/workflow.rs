use crate::env_of;
use tauri::AppHandle;

#[tauri::command]
pub async fn workflow_request(
    app: AppHandle,
    operation: String,
    input: serde_json::Value,
    workspace: Option<String>,
) -> Result<serde_json::Value, String> {
    let env = env_of(&app);
    crate::run_blocking(move || {
        osd_core::workflow_runtime::api(&env, workspace.as_deref(), &operation, input)
    })
    .await
}

#[tauri::command]
pub fn get_workflow_settings(app: AppHandle) -> osd_core::workflow::settings::WorkflowSettings {
    osd_core::workflow::settings::read(&env_of(&app))
}

#[tauri::command]
pub fn set_workflow_settings(
    app: AppHandle,
    patch: osd_core::workflow::settings::WorkflowSettingsPatch,
) -> Result<osd_core::workflow::settings::WorkflowSettings, String> {
    osd_core::workflow::settings::patch(&env_of(&app), patch)
}
