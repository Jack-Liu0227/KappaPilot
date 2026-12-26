use crate::Env;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::path::PathBuf;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WorkflowApprovalMode {
    #[default]
    Approve,
    Auto,
}

impl WorkflowApprovalMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Approve => "approve",
            Self::Auto => "auto",
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim() {
            "approve" => Ok(Self::Approve),
            "auto" => Ok(Self::Auto),
            other => Err(format!("Unsupported workflow approval mode: {other}")),
        }
    }
}

fn default_auto_recover() -> bool {
    true
}

fn default_max_auto_repairs() -> u32 {
    2
}

fn default_node_stall_timeout_sec() -> u64 {
    600
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowSettings {
    #[serde(default)]
    pub approval_mode: WorkflowApprovalMode,
    #[serde(default = "default_auto_recover")]
    pub auto_recover: bool,
    #[serde(default = "default_max_auto_repairs")]
    pub max_auto_repairs: u32,
    #[serde(default = "default_node_stall_timeout_sec")]
    pub node_stall_timeout_sec: u64,
}

impl Default for WorkflowSettings {
    fn default() -> Self {
        Self {
            approval_mode: WorkflowApprovalMode::Approve,
            auto_recover: default_auto_recover(),
            max_auto_repairs: default_max_auto_repairs(),
            node_stall_timeout_sec: default_node_stall_timeout_sec(),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowSettingsPatch {
    #[serde(default)]
    pub approval_mode: Option<WorkflowApprovalMode>,
    #[serde(default)]
    pub auto_recover: Option<bool>,
    #[serde(default)]
    pub max_auto_repairs: Option<u32>,
    #[serde(default)]
    pub node_stall_timeout_sec: Option<u64>,
}

fn normalize(mut settings: WorkflowSettings) -> WorkflowSettings {
    settings.max_auto_repairs = settings.max_auto_repairs.min(5);
    settings.node_stall_timeout_sec = settings.node_stall_timeout_sec.min(86_400);
    settings
}

pub fn settings_path(env: &Env) -> PathBuf {
    env.data_dir().join("runtime").join("workflow-settings.json")
}

pub fn read(env: &Env) -> WorkflowSettings {
    let path = settings_path(env);
    if crate::agent_config::reject_link(&path).is_err() {
        return WorkflowSettings::default();
    }
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return WorkflowSettings::default();
    };
    serde_json::from_str::<WorkflowSettings>(&raw)
        .map(normalize)
        .unwrap_or_default()
}

pub fn save(env: &Env, settings: WorkflowSettings) -> Result<WorkflowSettings, String> {
    let normalized = normalize(settings);
    let path = settings_path(env);
    if let Some(parent) = path.parent() {
        crate::agent_config::reject_link(parent)?;
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        crate::agent_config::reject_link(parent)?;
    }
    crate::agent_config::reject_link(&path)?;
    let text = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    crate::runtime::write_atomic(&path, &text)?;
    Ok(normalized)
}

pub fn patch(env: &Env, patch: WorkflowSettingsPatch) -> Result<WorkflowSettings, String> {
    let mut current = read(env);
    if let Some(mode) = patch.approval_mode {
        current.approval_mode = mode;
    }
    if let Some(auto_recover) = patch.auto_recover {
        current.auto_recover = auto_recover;
    }
    if let Some(max_auto_repairs) = patch.max_auto_repairs {
        current.max_auto_repairs = max_auto_repairs;
    }
    if let Some(node_stall_timeout_sec) = patch.node_stall_timeout_sec {
        current.node_stall_timeout_sec = node_stall_timeout_sec;
    }
    save(env, current)
}

pub fn is_auto_approve(env: &Env) -> bool {
    read(env).approval_mode == WorkflowApprovalMode::Auto
}

pub fn has_all_required_inputs(
    definition: &super::Definition,
    prepared_inputs: &Map<String, Value>,
) -> bool {
    for field in &definition.inputs_schema {
        if !field.required {
            continue;
        }
        let val = prepared_inputs
            .get(&field.key)
            .or_else(|| definition.default_inputs.get(&field.key))
            .or(field.default_value.as_ref());
        let filled = match val {
            None | Some(Value::Null) => false,
            Some(Value::String(text)) => !text.trim().is_empty(),
            _ => true,
        };
        if !filled {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::{Definition, InputFieldType, WorkflowInputField, WorkflowLimits};
    use std::path::PathBuf;

    fn temp_env(label: &str) -> Env {
        let root = std::env::temp_dir().join(format!(
            "osd-wf-settings-{label}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        Env::new(root, PathBuf::new(), None, "0.2.0".into())
    }

    #[test]
    fn defaults_require_approval_and_enable_auto_recover() {
        let env = temp_env("defaults");
        let s = read(&env);
        assert_eq!(s.approval_mode, WorkflowApprovalMode::Approve);
        assert!(s.auto_recover);
        assert_eq!(s.max_auto_repairs, 2);
        assert_eq!(s.node_stall_timeout_sec, 600);
        assert!(!is_auto_approve(&env));
        let _ = std::fs::remove_dir_all(env.data_dir());
    }

    #[test]
    fn patch_persists_and_clamps_values() {
        let env = temp_env("patch");
        let updated = patch(
            &env,
            WorkflowSettingsPatch {
                approval_mode: Some(WorkflowApprovalMode::Auto),
                auto_recover: Some(false),
                max_auto_repairs: Some(99),
                node_stall_timeout_sec: Some(999_999),
            },
        )
        .unwrap();
        assert_eq!(updated.approval_mode, WorkflowApprovalMode::Auto);
        assert!(!updated.auto_recover);
        assert_eq!(updated.max_auto_repairs, 5);
        assert_eq!(updated.node_stall_timeout_sec, 86_400);
        assert!(is_auto_approve(&env));
        assert_eq!(read(&env), updated);
        let _ = std::fs::remove_dir_all(env.data_dir());
    }

    #[test]
    fn required_inputs_check_detects_missing_or_filled() {
        let def = Definition {
            schema_version: 2,
            title: "Test".into(),
            goal: "Test".into(),
            inputs_schema: vec![WorkflowInputField {
                key: "material".into(),
                label: "Material".into(),
                field_type: InputFieldType::String,
                required: true,
                default_value: None,
                description: None,
            }],
            default_inputs: Map::new(),
            nodes: vec![],
            canvas: None,
            limits: WorkflowLimits::default(),
        };
        assert!(!has_all_required_inputs(&def, &Map::new()));
        let mut filled = Map::new();
        filled.insert("material".into(), Value::String("Ag2Se".into()));
        assert!(has_all_required_inputs(&def, &filled));
    }
}
