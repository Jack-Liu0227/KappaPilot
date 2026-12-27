//! Host-managed deterministic workflow node execution (`template`, `if_else`,
//! `code`, `http`, `tool`, `human_gate`, `loop`, `subworkflow`).

use super::expr;
use super::types::*;
use super::validation;
use crate::Env;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const MAX_OUTPUT_BYTES: usize = 262_144;
const DEFAULT_MCP_TIMEOUT_SEC: u64 = 120;
pub const CANCELLED_ERR: &str = "Workflow step was cancelled";

fn script_profiles(script: Option<&str>) -> Vec<&str> {
    let mut profiles: Vec<_> = script.unwrap_or_default().lines().take(8)
        .filter_map(|line| line.trim().strip_prefix("# kappapilot-dependencies: "))
        .flat_map(|names| names.split(',').map(str::trim))
        .filter(|name| super::research::dependency_profiles().contains_key(*name))
        .collect();
    profiles.sort_unstable();
    profiles.dedup();
    profiles
}

/// Per-run capability lease key for deterministic permission-gated nodes.
/// Returns `None` for `human_gate`, which must always require explicit review.
pub fn lease_key_for_node(node: &WorkflowNode) -> Option<String> {
    match node {
        WorkflowNode::Code { language, script, .. } => {
            let lang = match language {
                CodeLanguage::Python => "python",
                CodeLanguage::R => "r",
                CodeLanguage::Shell => "shell",
            };
            let mut key = format!("workflow.code.{lang}");
            for profile in script_profiles(script.as_deref()) {
                key.push('.');
                key.push_str(profile);
            }
            Some(key)
        }
        WorkflowNode::Http { method, .. } => {
            let method_str = format!("{method:?}").to_uppercase();
            Some(format!("workflow.http.{method_str}"))
        }
        WorkflowNode::Tool {
            server_id,
            tool_name,
            ..
        } => Some(format!("workflow.tool.{server_id}/{tool_name}")),
        _ => None,
    }
}

pub fn continue_on_error_outcome(
    attempt_id: &str,
    error: &str,
) -> (Handoff, Value, Vec<ArtifactReceipt>) {
    let trimmed = error.chars().take(4000).collect::<String>();
    let handoff = Handoff {
        protocol: "scimesh.expert.result".into(),
        schema_version: 1,
        assignment_id: attempt_id.to_string(),
        status: HandoffStatus::Complete,
        summary: format!("Step recovered via onError=continue: {trimmed}"),
        evidence: Vec::new(),
        artifacts: Vec::new(),
        limitations: vec![trimmed.clone()],
    };
    (
        handoff,
        json!({ "ok": false, "error": trimmed }),
        Vec::new(),
    )
}

struct RpcMessage {
    body: Value,
    reply: mpsc::Sender<Result<Value, String>>,
}

struct PooledMcpProcess {
    child: Child,
    tree_guard: crate::process_tree::ProcessTreeGuard,
    requests: mpsc::Sender<RpcMessage>,
    stderr_buf: Arc<Mutex<String>>,
    next_id: u64,
}

impl Drop for PooledMcpProcess {
    fn drop(&mut self) {
        self.tree_guard.kill_tree(&mut self.child);
    }
}

/// One I/O thread owns both pipes. The caller's deadline includes blocked
/// writes, the initialize handshake and the tool response.
fn start_rpc_io(mut stdin: ChildStdin, stdout: ChildStdout) -> mpsc::Sender<RpcMessage> {
    let (send, receive) = mpsc::channel::<RpcMessage>();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        for request in receive {
            let result = (|| {
                serde_json::to_writer(&mut stdin, &request.body).map_err(|e| e.to_string())?;
                stdin.write_all(b"\n").and_then(|_| stdin.flush()).map_err(|e| e.to_string())?;
                let Some(id) = request.body.get("id") else { return Ok(Value::Null) };
                let mut line = String::new();
                for _ in 0..128 {
                    line.clear();
                    if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
                        return Err("MCP server closed stream before responding".to_string());
                    }
                    if let Ok(msg) = serde_json::from_str::<Value>(&line) {
                        if msg.get("id") == Some(id) { return Ok(msg) }
                    }
                }
                Err("MCP server did not answer matching JSON-RPC request".into())
            })();
            let failed = result.is_err();
            if request.reply.send(result).is_err() || failed { break }
        }
    });
    send
}

impl PooledMcpProcess {
    fn exchange(&self, body: Value, deadline: Instant, cancel: Option<&AtomicBool>) -> Result<Value, String> {
        let (reply, receive) = mpsc::channel();
        if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) { return Err(CANCELLED_ERR.into()) }
        self.requests.send(RpcMessage { body, reply }).map_err(|_| "MCP transport closed")?;
        loop {
            if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) { return Err(CANCELLED_ERR.into()) }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() { return Err("MCP request timed out".into()) }
            match receive.recv_timeout(remaining.min(Duration::from_millis(50))) {
                Ok(result) => return result,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => return Err("MCP transport closed".into()),
            }
        }
    }
}

/// Reusable local stdio MCP child processes scoped to a loop or subgraph run.
#[derive(Default)]
pub struct McpSessionPool {
    processes: HashMap<String, PooledMcpProcess>,
}

pub fn approval_requirement(
    node: &WorkflowNode,
    ctx: &Value,
) -> Result<Option<PendingApproval>, String> {
    let request_id = super::store::id("approval")?;
    match node {
        WorkflowNode::Code {
            language,
            script,
            script_path,
            output_contract,
            ..
        } => {
            let lang = match language {
                CodeLanguage::Python => "python",
                CodeLanguage::R => "r",
                CodeLanguage::Shell => "shell",
            };
            let mut resources = Vec::new();
            if let Some(p) = script_path {
                resources.push(format!("script:{p}"));
            } else {
                resources.push(format!("inline:{lang}"));
            }
            for artifact in &output_contract.artifacts {
                resources.push(format!("output:{artifact}"));
            }
            let profiles = script_profiles(script.as_deref());
            for &profile in &profiles {
                let packages = super::research::dependency_profiles()[profile].values().cloned().collect::<Vec<_>>();
                resources.push(format!("dependency-install:{}", packages.join(",")));
                resources.push(format!("environment:.kappapilot/environments/{profile}"));
            }
            if !profiles.is_empty() {
                resources.push("network:configured-package-index".into());
            }
            Ok(Some(PendingApproval {
                request_id,
                action: format!("workflow.code.{lang}"),
                resources,
                kind: ApprovalKind::Permission,
                prompt: (!profiles.is_empty()).then(|| format!("Check {} dependencies and, when needed, install them in the workspace's isolated environment.", profiles.join(", "))),
                form_fields: Vec::new(),
            }))
        }
        WorkflowNode::Http { method, url, .. } => {
            let rendered_url = expr::render_template(url, ctx)?;
            let method_str = format!("{method:?}").to_uppercase();
            Ok(Some(PendingApproval {
                request_id,
                action: format!("workflow.http.{method_str}"),
                resources: vec![format!("{method_str} {rendered_url}")],
                kind: ApprovalKind::Permission,
                prompt: None,
                form_fields: Vec::new(),
            }))
        }
        WorkflowNode::Tool {
            server_id,
            tool_name,
            ..
        } => Ok(Some(PendingApproval {
            request_id,
            action: "workflow.tool".into(),
            resources: vec![format!("{server_id}/{tool_name}")],
            kind: ApprovalKind::Permission,
            prompt: None,
            form_fields: Vec::new(),
        })),
        WorkflowNode::HumanGate {
            prompt,
            review_artifacts,
            form_fields,
            ..
        } => {
            let rendered_prompt = expr::render_template(prompt, ctx)?;
            Ok(Some(PendingApproval {
                request_id,
                action: "workflow.human_gate".into(),
                resources: review_artifacts.clone(),
                kind: ApprovalKind::HumanGate,
                prompt: Some(rendered_prompt),
                form_fields: form_fields.clone(),
            }))
        }
        _ => Ok(None),
    }
}

pub fn execute_inline(
    node: &WorkflowNode,
    attempt_id: &str,
    ctx: &Value,
) -> Result<(Handoff, Option<Value>, Option<String>), String> {
    match node {
        WorkflowNode::Template {
            template: TemplateKind::Jinja,
            source: Some(src),
            ..
        } => {
            let rendered = expr::render_template(src, ctx)?;
            let summary = truncate_summary(&rendered);
            let handoff = Handoff {
                protocol: "scimesh.expert.result".into(),
                schema_version: 1,
                assignment_id: attempt_id.to_string(),
                status: HandoffStatus::Complete,
                summary,
                evidence: Vec::new(),
                artifacts: Vec::new(),
                limitations: Vec::new(),
            };
            Ok((handoff, Some(json!({ "text": rendered })), None))
        }
        WorkflowNode::Template {
            template: TemplateKind::JsonExtract,
            source: Some(src),
            ..
        } => {
            let trimmed = src.trim();
            let extracted = if trimmed.starts_with('{') || trimmed.starts_with('[') {
                let parsed: Value = serde_json::from_str(trimmed)
                    .map_err(|e| format!("Invalid JSON template: {e}"))?;
                expr::render_json_value(&parsed, ctx)?
            } else if let Some(found) = expr::resolve_path(ctx, trimmed) {
                found
            } else {
                expr::eval_expr_value(trimmed, ctx)?
            };
            let summary = truncate_summary(
                &serde_json::to_string_pretty(&extracted).unwrap_or_else(|_| "null".into()),
            );
            let handoff = Handoff {
                protocol: "scimesh.expert.result".into(),
                schema_version: 1,
                assignment_id: attempt_id.to_string(),
                status: HandoffStatus::Complete,
                summary,
                evidence: Vec::new(),
                artifacts: Vec::new(),
                limitations: Vec::new(),
            };
            Ok((handoff, Some(json!({ "value": extracted })), None))
        }
        WorkflowNode::IfElse {
            branches,
            default_branch_id,
            ..
        } => {
            let mut chosen_id = default_branch_id.clone();
            let mut chosen_label = "Default".to_string();
            for branch in branches {
                if expr::eval_condition(&branch.condition, ctx)? {
                    chosen_id = branch.id.clone();
                    chosen_label = branch.label.clone();
                    break;
                }
            }
            let handoff = Handoff {
                protocol: "scimesh.expert.result".into(),
                schema_version: 1,
                assignment_id: attempt_id.to_string(),
                status: HandoffStatus::Complete,
                summary: format!("Selected branch '{chosen_id}' ({chosen_label})"),
                evidence: Vec::new(),
                artifacts: Vec::new(),
                limitations: Vec::new(),
            };
            Ok((
                handoff,
                Some(json!({ "branch": chosen_id, "label": chosen_label })),
                Some(chosen_id),
            ))
        }
        _ => Err("Node is not an inline deterministic template or branch".into()),
    }
}

#[derive(Debug, Clone, Default)]
pub struct NodeExecDiagnostics {
    pub stdout: Option<String>,
    pub stderr: Option<String>,
    pub exit_code: Option<i32>,
}

#[allow(dead_code)]
pub fn execute_async_node(
    workspace: &Path,
    env: Option<&Env>,
    node: &WorkflowNode,
    attempt_id: &str,
    ctx: &Value,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    let mut pool = McpSessionPool::default();
    execute_async_node_with_pool(workspace, env, node, attempt_id, ctx, Some(&mut pool))
}

pub type ProgressSink<'a> = &'a mut (dyn FnMut(&str, &str) + Send);

pub fn execute_async_node_with_pool(
    workspace: &Path,
    env: Option<&Env>,
    node: &WorkflowNode,
    attempt_id: &str,
    ctx: &Value,
    pool: Option<&mut McpSessionPool>,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    execute_async_node_full(workspace, env, node, attempt_id, ctx, pool, None, None, None)
}

pub fn execute_async_node_with_diagnostics(
    workspace: &Path,
    env: Option<&Env>,
    node: &WorkflowNode,
    attempt_id: &str,
    ctx: &Value,
    pool: Option<&mut McpSessionPool>,
    diag: Option<&mut NodeExecDiagnostics>,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    execute_async_node_full(workspace, env, node, attempt_id, ctx, pool, diag, None, None)
}

#[cfg(test)]
pub fn execute_async_node_with_progress(
    workspace: &Path,
    env: Option<&Env>,
    node: &WorkflowNode,
    attempt_id: &str,
    ctx: &Value,
    progress: Option<ProgressSink<'_>>,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    execute_async_node_with_cancel(workspace, env, node, attempt_id, ctx, progress, None)
}

pub fn execute_async_node_with_cancel(
    workspace: &Path,
    env: Option<&Env>,
    node: &WorkflowNode,
    attempt_id: &str,
    ctx: &Value,
    progress: Option<ProgressSink<'_>>,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    let mut pool = McpSessionPool::default();
    execute_async_node_full(
        workspace,
        env,
        node,
        attempt_id,
        ctx,
        Some(&mut pool),
        None,
        progress,
        cancel_flag,
    )
}

#[allow(clippy::too_many_arguments)]
fn execute_async_node_full(
    workspace: &Path,
    env: Option<&Env>,
    node: &WorkflowNode,
    attempt_id: &str,
    ctx: &Value,
    mut pool: Option<&mut McpSessionPool>,
    mut diag: Option<&mut NodeExecDiagnostics>,
    mut progress: Option<ProgressSink<'_>>,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    let max_retries = node
        .retry_policy()
        .map_or(0, |p| p.max_retries.min(3));
    let backoff_ms = node
        .retry_policy()
        .map_or(1000, |p| p.backoff_ms.clamp(100, 10_000));

    let mut attempt = 0u32;
    loop {
        if cancel_flag.is_some_and(|f| f.load(Ordering::SeqCst)) {
            return Err(CANCELLED_ERR.into());
        }
        let res = match node {
            WorkflowNode::Code {
                language,
                script,
                script_path,
                args,
                output_contract,
                timeout_sec,
                ..
            } => execute_code(
                workspace,
                env,
                *language,
                script.as_deref(),
                script_path.as_deref(),
                args,
                output_contract,
                timeout_sec.unwrap_or(900),
                attempt_id,
                ctx,
                diag.as_deref_mut(),
                &mut progress,
                cancel_flag,
            ),
            WorkflowNode::Http {
                method,
                url,
                headers,
                query,
                body,
                extract_json_path,
                timeout_sec,
                output_contract,
                ..
            } => execute_http(
                workspace,
                *method,
                url,
                headers,
                query,
                body.as_ref(),
                extract_json_path.as_deref(),
                timeout_sec.unwrap_or(30),
                output_contract,
                attempt_id,
                ctx,
                cancel_flag,
            ),
            WorkflowNode::Tool {
                server_id,
                tool_name,
                arguments,
                timeout_sec,
                output_contract,
                ..
            } => execute_tool(
                workspace,
                env,
                server_id,
                tool_name,
                arguments,
                *timeout_sec,
                output_contract,
                attempt_id,
                ctx,
                pool.as_deref_mut(),
                cancel_flag,
            ),
            _ => Err("Unsupported deterministic async node".into()),
        };
        match res {
            Ok(val) => return Ok(val),
            Err(err) => {
                if cancel_flag.is_some_and(|f| f.load(Ordering::SeqCst)) || err == CANCELLED_ERR {
                    return Err(CANCELLED_ERR.into());
                }
                if attempt < max_retries {
                    attempt += 1;
                    let deadline = Instant::now() + Duration::from_millis(backoff_ms * u64::from(attempt));
                    while Instant::now() < deadline {
                        if cancel_flag.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
                            return Err(CANCELLED_ERR.into());
                        }
                        std::thread::sleep(deadline.saturating_duration_since(Instant::now()).min(Duration::from_millis(50)));
                    }
                    continue;
                }
                if node.on_error() == ErrorBehavior::Continue {
                    let (h, o, rs) = continue_on_error_outcome(attempt_id, &err);
                    return Ok((h, Some(o), rs));
                }
                return Err(err);
            }
        }
    }
}

pub(crate) fn resolve_python_bin(
    workspace: &Path,
    managed: Option<PathBuf>,
    allow_workspace_venv: bool,
) -> (String, Option<PathBuf>) {
    resolve_python_bin_with_env(
        workspace,
        managed,
        std::env::var_os("SCIMESH_SCIENCE_PYTHON").map(PathBuf::from),
        allow_workspace_venv,
    )
}

fn resolve_python_bin_with_env(
    workspace: &Path,
    managed: Option<PathBuf>,
    science_py: Option<PathBuf>,
    allow_workspace_venv: bool,
) -> (String, Option<PathBuf>) {
    // Prefer extension-declared scientific environments and SCIMESH_SCIENCE_PYTHON
    // over a generic workspace `.venv` so scientific packages are never shadowed.
    if let Some(path) = managed {
        let clean = crate::artifact_file::native_path(&path);
        return (clean.clone(), Some(PathBuf::from(clean)));
    }
    if let Some(env_py) = science_py {
        if env_py.is_file() {
            let clean = crate::artifact_file::native_path(&env_py);
            return (clean.clone(), Some(PathBuf::from(clean)));
        }
    }
    if allow_workspace_venv {
        let venv = workspace.join(".venv");
        let ws_py = if cfg!(windows) {
            venv.join("Scripts").join("python.exe")
        } else {
            venv.join("bin").join("python")
        };
        if ws_py.is_file() {
            let clean = crate::artifact_file::native_path(&ws_py);
            return (clean.clone(), Some(PathBuf::from(clean)));
        }
    }
    let fallback = if cfg!(windows) { "python" } else { "python3" };
    (fallback.to_string(), None)
}

#[allow(clippy::too_many_arguments)]
fn execute_code(
    workspace: &Path,
    env: Option<&Env>,
    language: CodeLanguage,
    script: Option<&str>,
    script_path: Option<&str>,
    args: &[String],
    output_contract: &OutputContract,
    timeout_sec: u64,
    attempt_id: &str,
    ctx: &Value,
    diag: Option<&mut NodeExecDiagnostics>,
    progress: &mut Option<ProgressSink<'_>>,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    let package = env.map(|host| super::research::execution(host, workspace, script))
        .transpose()?.unwrap_or_default();
    let tmp_dir = super::store::state_directory(workspace)?.join("workflow-tmp");
    super::store::reject_state_link(&tmp_dir)?;
    std::fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let inputs_file = tmp_dir.join(format!("{attempt_id}-inputs.json"));
    let output_file = tmp_dir.join(format!("{attempt_id}-output.json"));
    std::fs::write(
        &inputs_file,
        serde_json::to_vec(ctx).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    let mut inline_script_file: Option<PathBuf> = None;
    let target_script = if let Some(rel) = script_path {
        validation::relative_path(rel)?;
        let resolved = workspace
            .join(rel)
            .canonicalize()
            .map_err(|_| format!("Code node script not found: {rel}"))?;
        if !resolved.starts_with(workspace) || !resolved.is_file() {
            return Err("Code node script escapes the workspace".into());
        }
        resolved
    } else if let Some(code) = script {
        let ext = match language {
            CodeLanguage::Python => "py",
            CodeLanguage::R => "R",
            CodeLanguage::Shell => if cfg!(windows) { "ps1" } else { "sh" },
        };
        let path = tmp_dir.join(format!("{attempt_id}-script.{ext}"));
        std::fs::write(&path, code).map_err(|e| e.to_string())?;
        inline_script_file = Some(path.clone());
        path
    } else {
        return Err("Code node has neither script nor scriptPath".into());
    };

    let mut rendered_args = Vec::with_capacity(args.len());
    for arg in args {
        rendered_args.push(expr::render_template(arg, ctx)?);
    }

    let native_workspace = crate::artifact_file::native_path(workspace);
    let native_script = crate::artifact_file::native_path(&target_script);
    let profiles = script_profiles(script);
    let mut explicit_science_py: Option<PathBuf> = None;
    let mut cmd = match language {
        CodeLanguage::Python => {
            let fallback = package.interpreter.or_else(|| {
                (package.missing_env.is_none() && !profiles.is_empty()).then(|| env.and_then(|host|
                    super::langgraph_setup::active_python(host).ok())).flatten()
            });
            let (bin, resolved_py) =
                resolve_python_bin(workspace, fallback, package.missing_env.is_none());
            if resolved_py.is_none() {
                if let Some((env_name, expected)) = &package.missing_env {
                    let expected_str = crate::artifact_file::native_path(expected);
                    let env_dir = expected
                        .parent()
                        .and_then(|p| p.parent())
                        .map(crate::artifact_file::native_path)
                        .unwrap_or_else(|| expected_str.clone());
                    return Err(format!(
                        "Required scientific Python environment '{env_name}' is not installed at {expected_str}. Provision it via Settings or run scripts/dev/setup-thermal-env.py --env-dir \"{env_dir}\" (or set SCIMESH_SCIENCE_PYTHON) before re-running this step."
                    ));
                }
            }
            explicit_science_py = resolved_py;
            let mut c = Command::new(bin);
            c.arg(&native_script);
            c
        }
        CodeLanguage::R => {
            let mut c = Command::new("Rscript");
            c.arg(&native_script);
            c
        }
        CodeLanguage::Shell => {
            if cfg!(windows) {
                let mut c = Command::new("powershell");
                c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
                    .arg(&native_script);
                c
            } else {
                let mut c = Command::new("sh");
                c.arg(&native_script);
                c
            }
        }
    };
    cmd.args(&rendered_args)
        .current_dir(&native_workspace)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("SCIMESH_WORKSPACE", &native_workspace)
        .env("SCIMESH_WORKSPACE_ROOT", &native_workspace)
        .env("SCIMESH_INPUTS_JSON", crate::artifact_file::native_path(&inputs_file))
        .env("SCIMESH_OUTPUT_JSON", crate::artifact_file::native_path(&output_file))
        .env("PYTHONUTF8", "1")
        .env("PYTHONUNBUFFERED", "1")
        .env("MPLBACKEND", "Agg");
    if let Some(app_env) = env {
        let profile_skills = crate::agent_config::profile_dir(app_env).join("skills");
        if profile_skills.is_dir() {
            cmd.env("SCIMESH_SKILLS_DIR", crate::artifact_file::native_path(&profile_skills));
        }
        if let Some(core_skills) = app_env.resource("skills-core").filter(|p| p.is_dir()) {
            cmd.env("SCIMESH_SKILLS_CORE_DIR", crate::artifact_file::native_path(&core_skills));
        }
        if let Some(root) = super::research::root(app_env) {
            cmd.env("SCIMESH_RESEARCH_DIR", crate::artifact_file::native_path(&root));
        }
    }
    if let Some(ref science_py) = explicit_science_py {
        cmd.env("SCIMESH_SCIENCE_PYTHON", crate::artifact_file::native_path(science_py));
    }
    cmd.env_remove("SCIMESH_APPROVED_DOCUMENT_INSTALL").env_remove("SCIMESH_APPROVED_DEPENDENCY_PROFILES");
    if !profiles.is_empty() {
        cmd.env("SCIMESH_APPROVED_DEPENDENCY_PROFILES", profiles.join(","));
        if profiles.contains(&"documents") {
            cmd.env("SCIMESH_APPROVED_DOCUMENT_INSTALL", "1");
        }
        if let Ok(uv) = super::python_bridge::uv_binary("SCIMESH_UV_BIN", "document") {
            cmd.env("SCIMESH_UV_BIN", crate::artifact_file::native_path(&uv));
        }
        if let Some(host) = env {
            for (key, value) in crate::runtime::uv_network_env(host) {
                cmd.env(key, value);
            }
        }
    }

    // Strip host credentials and gateway pointers before running user/agent scripts.
    for (k, _) in std::env::vars() {
        if k.starts_with("KAPPAPILOT_") || k.starts_with("OSD_") {
            cmd.env_remove(&k);
        }
    }
    cmd.env_remove("TAVILY_API_KEY");
    if let Some(app_env) = env {
        if let Some(tavily_key) = crate::tavily::active_key(app_env) {
            cmd.env("TAVILY_API_KEY", tavily_key);
        }
    }

    let (mut child, tree_guard) = crate::process_tree::ProcessTreeGuard::spawn(&mut cmd)
        .map_err(|e| format!("Failed to start code node runtime: {e}"))?;

    enum StreamLine {
        Stdout(String),
        Stderr(String),
    }
    let (tx, rx) = mpsc::channel::<StreamLine>();
    let stdout_thread = child.stdout.take().map(|out| {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(out);
            let mut buf = Vec::new();
            while reader.read_until(b'\n', &mut buf).unwrap_or(0) > 0 {
                let line = String::from_utf8_lossy(&buf).into_owned();
                buf.clear();
                let _ = tx.send(StreamLine::Stdout(line));
            }
        })
    });
    let stderr_thread = child.stderr.take().map(|err| {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(err);
            let mut buf = Vec::new();
            while reader.read_until(b'\n', &mut buf).unwrap_or(0) > 0 {
                let line = String::from_utf8_lossy(&buf).into_owned();
                buf.clear();
                let _ = tx.send(StreamLine::Stderr(line));
            }
        })
    });
    drop(tx);

    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut log_buf = String::new();
    let mut last_log_flush = Instant::now();
    const MAX_STREAM_CAPTURE: usize = 262_144;
    const SUBSTEP_PREFIX: &str = "::kp-progress::";

    let flush_log = |buf: &mut String, sink: &mut Option<ProgressSink<'_>>| {
        let trimmed = buf.trim();
        if !trimmed.is_empty() {
            if let Some(ref mut cb) = sink {
                let chunk: String = trimmed.chars().take(2000).collect();
                cb("node.log", &chunk);
            }
        }
        buf.clear();
    };

    let handle_line = |item: StreamLine,
                           stdout: &mut String,
                           stderr: &mut String,
                           log_buf: &mut String,
                           last_flush: &mut Instant,
                           sink: &mut Option<ProgressSink<'_>>| {
        match item {
            StreamLine::Stdout(line) => {
                let clean = line.trim_end_matches(&['\r', '\n'][..]);
                if let Some(rest) = clean.trim_start().strip_prefix(SUBSTEP_PREFIX) {
                    flush_log(log_buf, sink);
                    *last_flush = Instant::now();
                    if let Some(ref mut cb) = sink {
                        let raw = rest.trim();
                        let payload = if serde_json::from_str::<Value>(raw).is_ok() {
                            raw.to_string()
                        } else {
                            json!({ "label": raw, "status": "running" }).to_string()
                        };
                        cb("node.substep", &payload);
                    }
                    return;
                }
                if stdout.len() < MAX_STREAM_CAPTURE {
                    stdout.push_str(&line);
                }
                if !clean.is_empty() {
                    if !log_buf.is_empty() {
                        log_buf.push('\n');
                    }
                    log_buf.push_str(clean);
                }
            }
            StreamLine::Stderr(line) => {
                let clean = line.trim_end_matches(&['\r', '\n'][..]);
                if let Some(rest) = clean.trim_start().strip_prefix(SUBSTEP_PREFIX) {
                    flush_log(log_buf, sink);
                    *last_flush = Instant::now();
                    if let Some(ref mut cb) = sink {
                        let raw = rest.trim();
                        let payload = if serde_json::from_str::<Value>(raw).is_ok() {
                            raw.to_string()
                        } else {
                            json!({ "label": raw, "status": "running" }).to_string()
                        };
                        cb("node.substep", &payload);
                    }
                    return;
                }
                if stderr.len() < MAX_STREAM_CAPTURE {
                    stderr.push_str(&line);
                }
                if !clean.is_empty() {
                    if !log_buf.is_empty() {
                        log_buf.push('\n');
                    }
                    log_buf.push_str("[stderr] ");
                    log_buf.push_str(clean);
                }
            }
        }
        if log_buf.len() >= 1024 || (!log_buf.is_empty() && last_flush.elapsed() >= Duration::from_millis(500)) {
            flush_log(log_buf, sink);
            *last_flush = Instant::now();
        }
    };

    let deadline = Instant::now() + Duration::from_secs(timeout_sec);
    let status = loop {
        for item in rx.try_iter().take(64) {
            handle_line(item, &mut stdout, &mut stderr, &mut log_buf, &mut last_log_flush, progress);
        }
        if !log_buf.is_empty() && last_log_flush.elapsed() >= Duration::from_millis(500) {
            flush_log(&mut log_buf, progress);
            last_log_flush = Instant::now();
        }
        if cancel_flag.is_some_and(|f| f.load(Ordering::SeqCst)) {
            tree_guard.kill_tree(&mut child);
            flush_log(&mut log_buf, progress);
            cleanup_temp(&inputs_file, &output_file, inline_script_file.as_deref());
            return Err(CANCELLED_ERR.into());
        }
        match child.try_wait() {
            Ok(Some(status)) if stdout_thread.as_ref().is_none_or(|t| t.is_finished())
                && stderr_thread.as_ref().is_none_or(|t| t.is_finished()) => break status,
            Ok(_) => {
                if Instant::now() >= deadline {
                    tree_guard.kill_tree(&mut child);
                    flush_log(&mut log_buf, progress);
                    cleanup_temp(&inputs_file, &output_file, inline_script_file.as_deref());
                    return Err(format!("Code node timed out after {timeout_sec}s"));
                }
                match rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(item) => {
                        handle_line(item, &mut stdout, &mut stderr, &mut log_buf, &mut last_log_flush, progress);
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => std::thread::sleep(Duration::from_millis(25)),
                }
            }
            Err(e) => {
                tree_guard.kill_tree(&mut child);
                flush_log(&mut log_buf, progress);
                cleanup_temp(&inputs_file, &output_file, inline_script_file.as_deref());
                return Err(format!("Failed waiting for code node: {e}"));
            }
        }
    };

    if let Some(handle) = stdout_thread {
        let _ = handle.join();
    }
    if let Some(handle) = stderr_thread {
        let _ = handle.join();
    }
    while let Ok(item) = rx.try_recv() {
        handle_line(item, &mut stdout, &mut stderr, &mut log_buf, &mut last_log_flush, progress);
    }
    flush_log(&mut log_buf, progress);
    let _ = child.wait();
    let capped_stdout: String = stdout.chars().take(32_000).collect();
    let capped_stderr: String = stderr.chars().take(8_000).collect();
    if let Some(d) = diag {
        d.stdout = (!capped_stdout.is_empty()).then_some(capped_stdout.clone());
        d.stderr = (!capped_stderr.is_empty()).then_some(capped_stderr.clone());
        d.exit_code = status.code();
    }

    let structured_output = if output_file.is_file() {
        let bytes = std::fs::read(&output_file).unwrap_or_default();
        if bytes.len() <= MAX_OUTPUT_BYTES {
            serde_json::from_slice::<Value>(&bytes).ok()
        } else {
            None
        }
    } else {
        None
    };

    cleanup_temp(&inputs_file, &output_file, inline_script_file.as_deref());

    if !status.success() {
        let err_snippet: String = stderr.chars().take(1500).collect();
        return Err(format!(
            "Code node exited with status {:?}: {}",
            status.code(),
            if err_snippet.trim().is_empty() {
                stdout.chars().take(1500).collect::<String>()
            } else {
                err_snippet
            }
        ));
    }

    let mut receipts = Vec::new();
    let mut artifact_paths = Vec::new();
    let mut paths: Vec<&str> = output_contract.artifacts.iter().map(String::as_str).collect();
    if let Some(declared) = structured_output.as_ref().and_then(|output| output.get("_artifacts")) {
        let declared = declared.as_array().ok_or("Code output _artifacts must be an array of paths")?;
        if declared.len() + paths.len() > 100 {
            return Err("Code output declares too many artifacts".into());
        }
        for path in declared {
            let path = path.as_str().ok_or("Code output artifact paths must be strings")?;
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    if output_contract.require_evidence && paths.is_empty() {
        return Err("Code output requires at least one artifact".into());
    }
    for path in paths {
        let receipt = validation::artifact(workspace, path)?;
        artifact_paths.push(receipt.path.clone());
        receipts.push(receipt);
    }

    let outputs = structured_output.unwrap_or_else(|| {
        // If stdout is valid JSON object/array, expose it under `data`; always include stdout/exitCode.
        let parsed_stdout = serde_json::from_str::<Value>(stdout.trim()).ok();
        json!({
            "exitCode": status.code().unwrap_or(0),
            "stdout": capped_stdout,
            "stderr": capped_stderr,
            "data": parsed_stdout
        })
    });
    let summary_text = if stdout.trim().is_empty() {
        serde_json::to_string_pretty(&outputs).unwrap_or_else(|_| "Code executed".into())
    } else {
        stdout
    };
    let handoff = Handoff {
        protocol: "scimesh.expert.result".into(),
        schema_version: 1,
        assignment_id: attempt_id.to_string(),
        status: HandoffStatus::Complete,
        summary: truncate_summary(&summary_text),
        evidence: artifact_paths
            .iter()
            .map(|path| Evidence::Artifact {
                path: path.clone(),
                description: "Verified output produced by deterministic code node".into(),
            })
            .collect(),
        artifacts: artifact_paths,
        limitations: Vec::new(),
    };
    Ok((handoff, Some(outputs), receipts))
}

fn cleanup_temp(inputs: &Path, outputs: &Path, script: Option<&Path>) {
    let _ = std::fs::remove_file(inputs);
    let _ = std::fs::remove_file(outputs);
    if let Some(s) = script {
        let _ = std::fs::remove_file(s);
    }
}

/// Drop the in-flight transfer when its attempt is cancelled, including while
/// resolving a host or waiting for the response body. Run on the compute worker.
fn wait_for_http<T>(
    timeout: Duration,
    cancel: Option<&AtomicBool>,
    transfer: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()
        .map_err(|error| format!("Cannot start HTTP runtime: {error}"))?;
    let result = runtime.block_on(async {
        let mut request = std::pin::pin!(tokio::time::timeout(timeout, transfer));
        let response = if let Some(flag) = cancel {
            loop {
                if flag.load(Ordering::SeqCst) {
                    return Err(CANCELLED_ERR.into());
                }
                if let Ok(result) = tokio::time::timeout(Duration::from_millis(50), request.as_mut()).await {
                    break result;
                }
            }
        } else {
            request.await
        };
        response.map_err(|_| format!("HTTP request timed out after {}s", timeout.as_secs()))?
    });
    // The OS may still be resolving a hostname after its request was dropped.
    runtime.shutdown_background();
    result
}

#[allow(clippy::too_many_arguments)]
fn execute_http(
    workspace: &Path,
    method: HttpMethod,
    url: &str,
    headers: &std::collections::BTreeMap<String, String>,
    query: &std::collections::BTreeMap<String, String>,
    body: Option<&Value>,
    extract_json_path: Option<&str>,
    timeout_sec: u64,
    output_contract: &OutputContract,
    attempt_id: &str,
    ctx: &Value,
    cancel: Option<&AtomicBool>,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    let rendered_url = expr::render_template(url, ctx)?;
    let mut parsed = reqwest::Url::parse(&rendered_url)
        .map_err(|_| "HTTP node produced an invalid URL".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("HTTP node URL must use http/https without embedded credentials".into());
    }
    if !query.is_empty() {
        let mut pairs = parsed.query_pairs_mut();
        for (k, v) in query {
            pairs.append_pair(k, &expr::render_template(v, ctx)?);
        }
    }

    let req_method = match method {
        HttpMethod::Get => reqwest::Method::GET,
        HttpMethod::Post => reqwest::Method::POST,
        HttpMethod::Put => reqwest::Method::PUT,
        HttpMethod::Patch => reqwest::Method::PATCH,
        HttpMethod::Delete => reqwest::Method::DELETE,
    };

    let timeout = Duration::from_secs(timeout_sec);
    let (status, bytes) = wait_for_http(timeout, cancel, async {
        if !std::env::var("SCIMESH_ALLOW_LOCAL_HTTP").is_ok_and(|v| v == "1") {
            check_ssrf(&parsed).await?;
        }
        let client = reqwest::Client::builder().timeout(timeout).build()
            .map_err(|e| format!("Cannot build HTTP client: {e}"))?;
        let mut req = client.request(req_method, parsed.clone());
        for (k, v) in headers {
            req = req.header(k, expr::render_template(v, ctx)?);
        }
        if let Some(body) = body {
            let rendered = expr::render_json_value(body, ctx)?;
            req = req.header("Content-Type", "application/json").body(rendered.to_string());
        }
        let mut resp = req.send().await.map_err(|e| format!("HTTP request failed: {e}"))?;
        let status = resp.status();
        let mut bytes = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|e| format!("HTTP response read failed: {e}"))? {
            if chunk.len() > MAX_OUTPUT_BYTES * 4 - bytes.len() {
                return Err("HTTP response exceeded 1 MiB safety limit".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok((status, bytes))
    })?;
    if !status.is_success() {
        let text = String::from_utf8_lossy(&bytes);
        return Err(format!(
            "HTTP {} failed: {}",
            status.as_u16(),
            text.chars().take(500).collect::<String>()
        ));
    }

    let data = if let Ok(json_val) = serde_json::from_slice::<Value>(&bytes) {
        if let Some(path) = extract_json_path.filter(|p| !p.trim().is_empty()) {
            expr::resolve_path(&json_val, path).unwrap_or(Value::Null)
        } else {
            json_val
        }
    } else {
        Value::String(String::from_utf8_lossy(&bytes).into_owned())
    };

    let outputs = json!({
        "status": status.as_u16(),
        "url": parsed.as_str(),
        "data": data,
    });
    let mut receipts = Vec::new();
    let mut artifact_paths = Vec::new();
    for path in &output_contract.artifacts {
        let receipt = validation::artifact(workspace, path)?;
        artifact_paths.push(receipt.path.clone());
        receipts.push(receipt);
    }
    let summary = truncate_summary(
        &serde_json::to_string_pretty(&outputs).unwrap_or_else(|_| "HTTP complete".into()),
    );
    let handoff = Handoff {
        protocol: "scimesh.expert.result".into(),
        schema_version: 1,
        assignment_id: attempt_id.to_string(),
        status: HandoffStatus::Complete,
        summary,
        evidence: vec![Evidence::Source {
            url: parsed.to_string(),
            description: format!("HTTP {} response ({})", status.as_u16(), method_label(method)),
        }],
        artifacts: artifact_paths,
        limitations: Vec::new(),
    };
    Ok((handoff, Some(outputs), receipts))
}

fn method_label(m: HttpMethod) -> &'static str {
    match m {
        HttpMethod::Get => "GET",
        HttpMethod::Post => "POST",
        HttpMethod::Put => "PUT",
        HttpMethod::Patch => "PATCH",
        HttpMethod::Delete => "DELETE",
    }
}

async fn check_ssrf(url: &reqwest::Url) -> Result<(), String> {
    let Some(host) = url.host_str() else {
        return Err("HTTP URL is missing host".into());
    };
    if host.eq_ignore_ascii_case("localhost") || host.ends_with(".local") {
        return Err("HTTP node blocks loopback or local network hosts by default".into());
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private_ip(&ip) {
            return Err("HTTP node blocks private or loopback IP addresses by default".into());
        }
    } else if let Ok(addrs) = tokio::net::lookup_host((host, url.port_or_known_default().unwrap_or(80))).await {
        for addr in addrs {
            if is_private_ip(&addr.ip()) {
                return Err("HTTP node resolved to a blocked private/loopback IP".into());
            }
        }
    }
    Ok(())
}

fn is_private_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
        }
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unspecified() || v6.is_multicast(),
    }
}

#[allow(clippy::too_many_arguments)]
fn execute_tool(
    workspace: &Path,
    env: Option<&Env>,
    server_id: &str,
    tool_name: &str,
    arguments: &Value,
    timeout_sec: Option<u64>,
    output_contract: &OutputContract,
    attempt_id: &str,
    ctx: &Value,
    pool: Option<&mut McpSessionPool>,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    let rendered_args = expr::render_json_value(arguments, ctx)?;

    // Built-in safe host tools (`server_id == "scimesh"`).
    let result_val = if server_id == "scimesh" {
        execute_builtin_tool(workspace, tool_name, &rendered_args)?
    } else {
        let env = env.ok_or("MCP server tools require an initialized application environment")?;
        execute_mcp_tool(workspace, env, server_id, tool_name, &rendered_args, pool, cancel_flag, timeout_sec)?
    };

    let mut receipts = Vec::new();
    let mut artifact_paths = Vec::new();
    for path in &output_contract.artifacts {
        let receipt = validation::artifact(workspace, path)?;
        artifact_paths.push(receipt.path.clone());
        receipts.push(receipt);
    }

    let summary = truncate_summary(
        &serde_json::to_string_pretty(&result_val).unwrap_or_else(|_| "Tool complete".into()),
    );
    let handoff = Handoff {
        protocol: "scimesh.expert.result".into(),
        schema_version: 1,
        assignment_id: attempt_id.to_string(),
        status: HandoffStatus::Complete,
        summary,
        evidence: artifact_paths
            .iter()
            .map(|p| Evidence::Artifact {
                path: p.clone(),
                description: format!("Output artifact from tool {server_id}/{tool_name}"),
            })
            .collect(),
        artifacts: artifact_paths,
        limitations: Vec::new(),
    };
    Ok((handoff, Some(result_val), receipts))
}

fn execute_builtin_tool(workspace: &Path, tool_name: &str, args: &Value) -> Result<Value, String> {
    match tool_name {
        "read_text_file" => {
            let path = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or("scimesh/read_text_file requires string 'path'")?;
            validation::relative_path(path)?;
            let target = workspace
                .join(path)
                .canonicalize()
                .map_err(|_| format!("File does not exist: {path}"))?;
            if !target.starts_with(workspace) || !target.is_file() {
                return Err("Target escapes workspace".into());
            }
            let bytes = std::fs::read(&target).map_err(|e| e.to_string())?;
            if bytes.len() > MAX_OUTPUT_BYTES {
                return Err("File exceeds 256 KiB inline tool limit".into());
            }
            Ok(json!({
                "path": path,
                "content": String::from_utf8_lossy(&bytes).into_owned(),
            }))
        }
        "list_files" => {
            let rel = args.get("path").and_then(Value::as_str).unwrap_or(".");
            let target = if rel == "." {
                workspace.to_path_buf()
            } else {
                validation::relative_path(rel)?;
                workspace
                    .join(rel)
                    .canonicalize()
                    .map_err(|_| format!("Directory does not exist: {rel}"))?
            };
            if !target.starts_with(workspace) || !target.is_dir() {
                return Err("Directory escapes workspace or is not a directory".into());
            }
            let mut entries = Vec::new();
            for item in std::fs::read_dir(&target).map_err(|e| e.to_string())? {
                let Ok(item) = item else { continue };
                let name = item.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') {
                    continue;
                }
                let is_dir = item.file_type().is_ok_and(|ft| ft.is_dir());
                entries.push(json!({ "name": name, "isDir": is_dir }));
                if entries.len() >= 200 {
                    break;
                }
            }
            Ok(json!({ "path": rel, "entries": entries }))
        }
        _ => Err(format!("Unknown built-in tool: scimesh/{tool_name}")),
    }
}

const MAX_MCP_STDERR_BYTES: usize = 16_384;

fn spawn_stderr_collector(
    stderr: Option<ChildStderr>,
) -> (Arc<Mutex<String>>, Option<std::thread::JoinHandle<()>>) {
    let buf = Arc::new(Mutex::new(String::new()));
    let Some(mut pipe) = stderr else {
        return (buf, None);
    };
    let shared = Arc::clone(&buf);
    let handle = std::thread::spawn(move || {
        let mut chunk = [0_u8; 1024];
        loop {
            let Ok(n) = pipe.read(&mut chunk) else {
                break;
            };
            if n == 0 {
                break;
            }
            if let Ok(mut guard) = shared.lock() {
                if guard.len() < MAX_MCP_STDERR_BYTES {
                    let text = String::from_utf8_lossy(&chunk[..n]);
                    let remaining = MAX_MCP_STDERR_BYTES - guard.len();
                    for ch in text.chars() {
                        if ch.len_utf8() > remaining {
                            break;
                        }
                        guard.push(ch);
                        if guard.len() >= MAX_MCP_STDERR_BYTES {
                            break;
                        }
                    }
                }
            }
        }
    });
    (buf, Some(handle))
}

fn format_mcp_stderr_hint(stderr_buf: &Arc<Mutex<String>>) -> String {
    let Ok(guard) = stderr_buf.lock() else {
        return String::new();
    };
    let trimmed = guard.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let snippet: String = trimmed.chars().take(1000).collect();
    format!(" (stderr: {snippet})")
}

fn read_mcp_config_and_server(env: &Env, server_id: &str) -> Result<Value, String> {
    let cfg = match crate::agent_config::read(env) {
        Ok(cfg) => cfg,
        Err(_) => {
            let config_path = crate::runtime::effective_config_file(env)?;
            let raw = std::fs::read_to_string(&config_path)
                .map_err(|_| format!("OpenCode configuration unavailable for MCP server {server_id}"))?;
            crate::opencode_config::read_config(&raw)
                .ok_or_else(|| "Invalid OpenCode MCP configuration".to_string())?
        }
    };
    let server = cfg
        .pointer(&format!("/mcp/{server_id}"))
        .cloned()
        .ok_or_else(|| format!("MCP server '{server_id}' is not configured. Check Settings > Connectors."))?;
    if server.get("enabled") == Some(&Value::Bool(false)) {
        return Err(format!("MCP server '{server_id}' is disabled. Check Settings > Connectors."));
    }
    Ok(server)
}

fn resolve_env_template(raw: &str, secrets: &HashMap<String, String>) -> Result<String, String> {
    if !raw.contains("{env:") {
        return Ok(raw.to_string());
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find("{env:") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 5..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return Ok(out);
        };
        let var_name = after[..end].trim();
        let resolved = secrets
            .get(var_name)
            .cloned()
            .or_else(|| std::env::var(var_name).ok());
        match resolved {
            Some(val) => out.push_str(&val),
            None => {
                return Err(format!(
                    "Missing referenced environment or stored credential '{var_name}'"
                ));
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

fn collect_server_env(
    env: &Env,
    server_id: &str,
    server: &Value,
) -> Result<Vec<(String, String)>, String> {
    let secrets: HashMap<String, String> = crate::agent_config::secret_environment(env, server)?
        .into_iter()
        .collect();
    collect_server_env_with_secrets(server_id, server, &secrets, true)
}

fn collect_server_env_with_secrets(
    server_id: &str,
    server: &Value,
    secrets: &HashMap<String, String>,
    allow_host_environment: bool,
) -> Result<Vec<(String, String)>, String> {
    let mut resolved = Vec::new();
    if let Some(env_map) = server.get("environment").and_then(Value::as_object) {
        for (k, v) in env_map {
            let val = match v {
                Value::String(s) => resolve_env_template(s, secrets)?,
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                _ => continue,
            };
            resolved.push((k.clone(), val));
        }
    }
    for &key in crate::agent_config::required_mcp_environment(server_id) {
        let present = resolved.iter().any(|(k, v)| k == key && !v.trim().is_empty())
            || (allow_host_environment && std::env::var(key).is_ok_and(|v| !v.trim().is_empty()));
        if !present {
            return Err(format!(
                "{server_id} MCP requires {key}. Configure it under Settings > Connectors."
            ));
        }
    }
    Ok(resolved)
}

fn validate_mcp_tool_result(
    server_id: &str,
    tool_name: &str,
    resp: &Value,
) -> Result<Value, String> {
    if let Some(err) = resp.get("error") {
        return Err(format!("MCP tool error: {err}"));
    }
    let result = resp.get("result").cloned().unwrap_or(Value::Null);
    if result.get("isError") == Some(&Value::Bool(true)) {
        let details = result
            .get("content")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("text").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join("; ")
            })
            .unwrap_or_default();
        return Err(if details.trim().is_empty() {
            format!("MCP tool '{server_id}/{tool_name}' returned an error")
        } else {
            format!(
                "MCP tool '{server_id}/{tool_name}' failed: {}",
                details.chars().take(1000).collect::<String>()
            )
        });
    }
    if let Some(items) = result.get("content").and_then(Value::as_array) {
        for item in items {
            let Some(text) = item.get("text").and_then(Value::as_str) else {
                continue;
            };
            let trimmed = text.trim();
            if !trimmed.starts_with('{') {
                continue;
            }
            if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                if parsed.get("status").and_then(Value::as_str) == Some("error") {
                    let msg = parsed
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("Tool reported status=error");
                    return Err(format!(
                        "MCP tool '{server_id}/{tool_name}' failed: {}",
                        msg.chars().take(1000).collect::<String>()
                    ));
                }
            }
        }
    }
    Ok(result)
}

fn spawn_mcp_process(
    workspace: &Path,
    env: &Env,
    server_id: &str,
    server: &Value,
    deadline: Instant,
    cancel: Option<&AtomicBool>,
) -> Result<PooledMcpProcess, String> {
    let command = server
        .get("command")
        .and_then(Value::as_array)
        .ok_or_else(|| format!("Local MCP server '{server_id}' has no command"))?;
    let prog = command
        .first()
        .and_then(Value::as_str)
        .ok_or("Invalid MCP command")?;
    let cmd_args: Vec<&str> = command.iter().skip(1).filter_map(Value::as_str).collect();
    let server_env = collect_server_env(env, server_id, server)?;
    let proxy_env = crate::runtime::sidecar_proxy_env(env);
    let path_env = crate::runtime::enriched_path();

    let mut cmd = crate::runtime::quiet_command(prog);
    cmd.args(&cmd_args)
        .current_dir(crate::artifact_file::native_path(workspace))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PATH", &path_env)
        .env("PYTHONUTF8", "1");
    for (k, _) in std::env::vars() {
        if k.starts_with("KAPPAPILOT_") || k.starts_with("OSD_") {
            cmd.env_remove(&k);
        }
    }
    for (k, v) in &proxy_env {
        cmd.env(k, v);
    }
    for (k, v) in &server_env {
        cmd.env(k, v);
    }
    let (mut child, tree_guard) = crate::process_tree::ProcessTreeGuard::spawn(&mut cmd)
        .map_err(|e| format!("Failed to start MCP server '{server_id}': {e}"))?;
    let stdin = child.stdin.take().ok_or("MCP stdin unavailable")?;
    let stdout = child.stdout.take().ok_or("MCP stdout unavailable")?;
    let (stderr_buf, _reader) = spawn_stderr_collector(child.stderr.take());
    let process = PooledMcpProcess { child, tree_guard, requests: start_rpc_io(stdin, stdout), stderr_buf, next_id: 2 };
    let init = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2024-11-05", "capabilities": {},
        "clientInfo": {"name": "scimesh-workflow", "version": "2.0.0"}
    }});
    process.exchange(init, deadline, cancel)
        .and_then(|response| {
            if response.get("error").is_some() { return Err("MCP initialize failed".into()) }
            process.exchange(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}), deadline, cancel)
        })
        .map_err(|e| format!("{e}{}", format_mcp_stderr_hint(&process.stderr_buf)))?;
    Ok(process)
}

/// Probe a local stdio MCP server for its tool names (cached per server config)
/// when OpenCode's `/api/mcp` status payload omits per-tool listings.
pub(crate) fn discover_local_mcp_tools(
    env: &Env,
    workspace: &Path,
    server_id: &str,
    server: &Value,
) -> Vec<String> {
    if server.get("enabled") == Some(&Value::Bool(false))
        || server.get("type").and_then(Value::as_str).unwrap_or("local") != "local"
    {
        return Vec::new();
    }
    static TOOL_CACHE: OnceLock<Mutex<HashMap<String, Vec<String>>>> = OnceLock::new();
    let fingerprint = {
        let mut hasher = Sha256::new();
        hasher.update(server_id.as_bytes());
        hasher.update(
            serde_json::to_string(&server.get("command").cloned().unwrap_or(Value::Null))
                .unwrap_or_default()
                .as_bytes(),
        );
        hasher.update(
            serde_json::to_string(&server.get("environment").cloned().unwrap_or(Value::Null))
                .unwrap_or_default()
                .as_bytes(),
        );
        format!("{:x}", hasher.finalize())
    };
    let cache = TOOL_CACHE.get_or_init(Mutex::default);
    if let Ok(guard) = cache.lock() {
        if let Some(cached) = guard.get(&fingerprint) {
            return cached.clone();
        }
    }

    let workspace = workspace.to_path_buf();
    let env = env.clone();
    let id = server_id.to_string();
    let server = server.clone();
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let tools = (|| -> Vec<String> {
            let deadline = Instant::now() + Duration::from_secs(5);
            let Ok(proc_entry) = spawn_mcp_process(&workspace, &env, &id, &server, deadline, None) else {
                return Vec::new();
            };
            proc_entry.exchange(json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }), deadline, None)
            .ok()
            .and_then(|resp| {
                resp.pointer("/result/tools")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|t| t.get("name").and_then(Value::as_str).map(String::from))
                            .collect::<Vec<_>>()
                    })
            })
            .unwrap_or_default()
        })();
        let _ = tx.send(tools);
    });

    let tools = rx
        .recv_timeout(Duration::from_secs(5))
        .unwrap_or_default();
    if !tools.is_empty() {
        if let Ok(mut guard) = cache.lock() {
            guard.insert(fingerprint, tools.clone());
        }
    }
    tools
}

fn execute_mcp_tool(
    workspace: &Path,
    env: &Env,
    server_id: &str,
    tool_name: &str,
    args: &Value,
    pool: Option<&mut McpSessionPool>,
    cancel_flag: Option<&AtomicBool>,
    timeout_sec: Option<u64>,
) -> Result<Value, String> {
    let server = read_mcp_config_and_server(env, server_id)?;
    let timeout = Duration::from_secs(
        timeout_sec.or_else(|| server.get("timeoutSec").and_then(Value::as_u64))
            .unwrap_or(DEFAULT_MCP_TIMEOUT_SEC)
            .clamp(1, 3600),
    );

    let server_type = server.get("type").and_then(Value::as_str).unwrap_or("local");
    if server_type == "remote" {
        let url = server
            .get("url")
            .and_then(Value::as_str)
            .ok_or("Remote MCP server is missing URL")?;
        let body = serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": tool_name, "arguments": args }
        }))
        .map_err(|e| e.to_string())?;
        return wait_for_http(timeout, cancel_flag, async {
            let client = reqwest::Client::builder().timeout(timeout).build().map_err(|e| e.to_string())?;
            let resp = client.post(url).header("Content-Type", "application/json").body(body)
                .send().await.map_err(|e| format!("Remote MCP call failed: {e}"))?;
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
            let payload: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
            validate_mcp_tool_result(server_id, tool_name, &payload)
        });
    }

    let deadline = Instant::now() + timeout;
    let mut temporary = McpSessionPool::default();
    let processes = &mut pool.unwrap_or(&mut temporary).processes;
    let key = format!("{}::{server_id}", workspace.display());
    let alive = processes.get_mut(&key).is_some_and(|p| matches!(p.child.try_wait(), Ok(None)));
    if !alive {
        processes.remove(&key);
        processes.insert(key.clone(), spawn_mcp_process(workspace, env, server_id, &server, deadline, cancel_flag)?);
    }
    let process = processes.get_mut(&key).ok_or("Pooled MCP process missing")?;
    let id = process.next_id;
    process.next_id += 1;
    let request = json!({"jsonrpc": "2.0", "id": id, "method": "tools/call", "params": {"name": tool_name, "arguments": args}});
    match process.exchange(request, deadline, cancel_flag) {
        Ok(response) => validate_mcp_tool_result(server_id, tool_name, &response),
        Err(err) => {
            let hint = format_mcp_stderr_hint(&process.stderr_buf);
            processes.remove(&key);
            Err(format!("{err}{hint}"))
        }
    }
}

/// Evaluate whether a node should be skipped because its `when` condition
/// disagrees with its `source_node`'s `selected_branch`, or because a required
/// non-`any_settled` dependency was skipped.
pub fn should_skip_node(snapshot: &Snapshot, node_exec: &NodeExecution) -> Option<String> {
    if node_exec.status != NodeStatus::Queued {
        return None;
    }
    if let Some(when) = node_exec.node.when() {
        let source = snapshot
            .nodes
            .iter()
            .find(|n| n.node.id() == when.source_node)?;
        if source.status == NodeStatus::Skipped {
            return Some(format!("Source branch node '{}' was skipped", when.source_node));
        }
        if source.status == NodeStatus::Complete {
            let selected = source
                .attempts
                .last()
                .and_then(|a| a.selected_branch.as_deref());
            if selected != Some(when.branch_id.as_str()) {
                return Some(format!(
                    "Branch '{}' not selected on '{}' (selected {:?})",
                    when.branch_id, when.source_node, selected
                ));
            }
        }
    }
    let deps = node_exec.node.dependencies();
    if deps.is_empty() {
        return None;
    }
    let any_settled = node_exec.node.is_any_settled_join();
    let mut skipped_count = 0usize;
    let mut failed_or_pending = false;
    for dep in deps {
        let Some(upstream) = snapshot.nodes.iter().find(|n| n.node.id() == dep) else {
            return None;
        };
        match upstream.status {
            NodeStatus::Skipped => {
                skipped_count += 1;
                if !any_settled {
                    return Some(format!("Upstream dependency '{dep}' was skipped"));
                }
            }
            NodeStatus::Complete => {}
            _ => {
                failed_or_pending = true;
            }
        }
    }
    if any_settled && !failed_or_pending && skipped_count == deps.len() {
        return Some("All upstream branches were skipped".into());
    }
    None
}

/// Execute a `Loop` node over a local array (`ForEach`) or condition (`While`),
/// delegating non-deterministic body steps (`llm`, `subworkflow`, etc.) to `custom_step`
/// while reusing a pooled stdio MCP session container.
#[allow(dead_code)]
pub fn execute_loop_inline(
    workspace: &Path,
    env: Option<&Env>,
    node: &WorkflowNode,
    attempt_id: &str,
    base_ctx: &Value,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String> {
    let mut pool = McpSessionPool::default();
    execute_loop_with_runner(
        workspace,
        env,
        node,
        attempt_id,
        base_ctx,
        &mut pool,
        &mut |body_node, sub_attempt, _| {
            Err(format!(
                "Loop body node '{}' kind '{}' ({sub_attempt}) requires top-level workflow execution",
                body_node.id(),
                body_node.kind_name()
            ))
        },
    )
}

#[allow(clippy::too_many_arguments)]
pub fn execute_loop_with_runner<F>(
    workspace: &Path,
    env: Option<&Env>,
    node: &WorkflowNode,
    attempt_id: &str,
    base_ctx: &Value,
    pool: &mut McpSessionPool,
    custom_step: &mut F,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String>
where
    F: FnMut(
        &WorkflowNode,
        &str,
        &Value,
    ) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String>,
{
    execute_loop_with_runner_and_cancel(
        workspace,
        env,
        node,
        attempt_id,
        base_ctx,
        pool,
        None,
        custom_step,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn execute_loop_with_runner_and_cancel<F>(
    workspace: &Path,
    env: Option<&Env>,
    node: &WorkflowNode,
    attempt_id: &str,
    base_ctx: &Value,
    pool: &mut McpSessionPool,
    cancel_flag: Option<&AtomicBool>,
    custom_step: &mut F,
) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String>
where
    F: FnMut(
        &WorkflowNode,
        &str,
        &Value,
    ) -> Result<(Handoff, Option<Value>, Vec<ArtifactReceipt>), String>,
{
    let WorkflowNode::Loop {
        mode,
        items_expr,
        condition_expr,
        max_iterations,
        body_nodes,
        output_contract,
        ..
    } = node
    else {
        return Err("Expected Loop node".into());
    };

    let items: Vec<Value> = match mode {
        LoopMode::ForEach => {
            let expr_str = items_expr
                .as_deref()
                .ok_or("ForEach loop is missing itemsExpr")?;
            let val = expr::resolve_path(base_ctx, expr_str)
                .unwrap_or_else(|| expr::eval_expr_value(expr_str, base_ctx).unwrap_or(Value::Null));
            match val {
                Value::Array(arr) => arr.into_iter().take(*max_iterations as usize).collect(),
                _ => return Err("Loop itemsExpr did not resolve to an array".into()),
            }
        }
        LoopMode::While => Vec::new(),
    };

    let mut results = Vec::new();
    let mut all_receipts = Vec::new();
    let mut seen_paths = HashSet::new();
    let limit = match mode {
        LoopMode::ForEach => items.len(),
        LoopMode::While => *max_iterations as usize,
    };

    for idx in 0..limit {
        if cancel_flag.is_some_and(|f| f.load(Ordering::SeqCst)) {
            return Err(CANCELLED_ERR.into());
        }
        let mut iter_ctx = base_ctx.clone();
        if let Some(obj) = iter_ctx.as_object_mut() {
            let loop_val = match mode {
                LoopMode::ForEach => json!({ "index": idx, "item": items[idx] }),
                LoopMode::While => json!({ "index": idx, "results": results }),
            };
            obj.insert("loop".into(), loop_val);
        }
        if *mode == LoopMode::While {
            let cond = condition_expr
                .as_deref()
                .ok_or("While loop is missing conditionExpr")?;
            if !expr::eval_condition(cond, &iter_ctx)? {
                break;
            }
        }

        // Topologically execute body_nodes sequentially per iteration (with conditional `when` skipping).
        let mut completed = HashSet::new();
        let mut body_statuses: HashMap<String, String> = HashMap::new();
        let mut body_branches: HashMap<String, String> = HashMap::new();
        let mut body_nodes_map: Map<String, Value> = iter_ctx
            .get("nodes")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let mut iter_outputs = Map::new();
        while completed.len() < body_nodes.len() {
            let before = completed.len();
            for body_node in body_nodes {
                if completed.contains(body_node.id()) {
                    continue;
                }
                if !body_node
                    .dependencies()
                    .iter()
                    .all(|d| completed.contains(d.as_str()))
                {
                    continue;
                }
                let skip_due_to_when = body_node.when().is_some_and(|w| {
                    body_statuses.get(&w.source_node).map(String::as_str) == Some("skipped")
                        || body_branches.get(&w.source_node).map(String::as_str) != Some(w.branch_id.as_str())
                });
                let skip_due_to_dep = !body_node.is_any_settled_join()
                    && body_node
                        .dependencies()
                        .iter()
                        .any(|d| body_statuses.get(d).map(String::as_str) == Some("skipped"));
                if skip_due_to_when || skip_due_to_dep {
                    body_statuses.insert(body_node.id().to_string(), "skipped".into());
                    body_nodes_map.insert(
                        body_node.id().to_string(),
                        json!({ "status": "skipped", "outputs": {} }),
                    );
                    completed.insert(body_node.id().to_string());
                    continue;
                }
                if let Some(obj) = iter_ctx.as_object_mut() {
                    obj.insert("nodes".into(), Value::Object(body_nodes_map.clone()));
                }
                let sub_attempt = format!("{attempt_id}-iter{idx}-{}", body_node.id());
                let (sub_handoff, sub_out, sub_receipts, sub_branch) = match body_node {
                    WorkflowNode::Template { .. } | WorkflowNode::IfElse { .. } => {
                        match execute_inline(body_node, &sub_attempt, &iter_ctx) {
                            Ok((h, o, b)) => (h, o, Vec::new(), b),
                            Err(err) if body_node.on_error() == ErrorBehavior::Continue => {
                                let (h, o, rs) = continue_on_error_outcome(&sub_attempt, &err);
                                (h, Some(o), rs, None)
                            }
                            Err(err) => return Err(err),
                        }
                    }
                    WorkflowNode::Code { .. }
                    | WorkflowNode::Http { .. }
                    | WorkflowNode::Tool { .. } => {
                        let (h, o, rs) = execute_async_node_full(
                            workspace,
                            env,
                            body_node,
                            &sub_attempt,
                            &iter_ctx,
                            Some(pool),
                            None,
                            None,
                            cancel_flag,
                        )?;
                        (h, o, rs, None)
                    }
                    _ => match custom_step(body_node, &sub_attempt, &iter_ctx) {
                        Ok((h, o, rs)) => (h, o, rs, None),
                        Err(err) if body_node.on_error() == ErrorBehavior::Continue => {
                            let (h, o, rs) = continue_on_error_outcome(&sub_attempt, &err);
                            (h, Some(o), rs, None)
                        }
                        Err(err) => return Err(err),
                    },
                };
                for r in sub_receipts {
                    if seen_paths.insert(r.path.clone()) {
                        all_receipts.push(r);
                    }
                }
                let node_out = sub_out.clone().unwrap_or(Value::Null);
                if let Some(b) = &sub_branch {
                    body_branches.insert(body_node.id().to_string(), b.clone());
                }
                body_statuses.insert(body_node.id().to_string(), "complete".into());
                iter_outputs.insert(body_node.id().to_string(), node_out.clone());
                body_nodes_map.insert(
                    body_node.id().to_string(),
                    json!({
                        "status": "complete",
                        "outputs": node_out,
                        "handoff": sub_handoff,
                        "selectedBranch": sub_branch,
                    }),
                );
                completed.insert(body_node.id().to_string());
            }
            if completed.len() == before {
                return Err("Loop body failed to make topological progress".into());
            }
        }
        results.push(Value::Object(iter_outputs));
    }

    for path in &output_contract.artifacts {
        if seen_paths.insert(path.clone()) {
            all_receipts.push(validation::artifact(workspace, path)?);
        }
    }
    let artifacts: Vec<String> = all_receipts.iter().map(|r| r.path.clone()).collect();
    let outputs = json!({
        "iterations": results.len(),
        "results": results,
    });
    let handoff = Handoff {
        protocol: "scimesh.expert.result".into(),
        schema_version: 1,
        assignment_id: attempt_id.to_string(),
        status: HandoffStatus::Complete,
        summary: format!("Completed {} loop iteration(s).", results.len()),
        evidence: artifacts
            .iter()
            .map(|p| Evidence::Artifact {
                path: p.clone(),
                description: "Loop iteration output artifact".into(),
            })
            .collect(),
        artifacts,
        limitations: Vec::new(),
    };
    Ok((handoff, Some(outputs), all_receipts))
}

fn truncate_summary(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "Completed deterministic step.".into();
    }
    trimmed.chars().take(28_000).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_setup_requires_a_separate_permission_lease_and_lists_installation() {
        let mut node: WorkflowNode = serde_json::from_value(json!({
            "id": "review", "kind": "code", "language": "python", "dependsOn": [],
            "script": "# kappapilot-extension: thermal-transport\n# kappapilot-dependencies: documents\nprint(1)"
        })).unwrap();
        assert_eq!(lease_key_for_node(&node).as_deref(), Some("workflow.code.python.documents"));
        let approval = approval_requirement(&node, &json!({})).unwrap().unwrap();
        assert!(approval.resources.iter().any(|value| value.starts_with("dependency-install:")));
        assert!(approval.resources.iter().any(|value| value == "network:configured-package-index"));
        assert!(approval.prompt.unwrap().contains("isolated environment"));
        if let WorkflowNode::Code { script, .. } = &mut node {
            *script = Some("print(1)".into());
        }
        assert_eq!(lease_key_for_node(&node).as_deref(), Some("workflow.code.python"));
        assert!(approval_requirement(&node, &json!({})).unwrap().unwrap().prompt.is_none());
    }

    #[test]
    fn resolves_mcp_secret_placeholders_and_rejects_missing_mp_key() {
        let mut secrets = HashMap::new();
        secrets.insert("OSD_SECRET_testkey".to_string(), "mp-live-secret".to_string());
        let server = json!({
            "type": "local",
            "command": ["mcp-materials-project"],
            "enabled": true,
            "environment": {
                "MP_API_KEY": "{env:OSD_SECRET_testkey}",
                "EXTRA": "ok"
            }
        });
        let resolved =
            collect_server_env_with_secrets("materials-project", &server, &secrets, false)
                .unwrap();
        assert_eq!(
            resolved.iter().find(|(k, _)| k == "MP_API_KEY").map(|(_, v)| v.as_str()),
            Some("mp-live-secret")
        );

        let no_key_server = json!({
            "type": "local",
            "command": ["mcp-materials-project"],
            "enabled": true
        });
        let err =
            collect_server_env_with_secrets("materials-project", &no_key_server, &secrets, false)
                .unwrap_err();
        assert!(err.contains("MP_API_KEY"));

        let missing_ref = json!({
            "environment": {
                "MP_API_KEY": "{env:OSD_SECRET_missing}"
            }
        });
        assert!(
            collect_server_env_with_secrets("materials-project", &missing_ref, &secrets, false)
                .is_err()
        );
    }

    #[test]
    fn validates_mcp_tool_is_error_and_embedded_json_status_error() {
        assert!(validate_mcp_tool_result(
            "materials-project",
            "fetch_full_material_data",
            &json!({ "result": { "isError": true, "content": [{ "type": "text", "text": "invalid api key" }] } })
        )
        .is_err());

        let err = validate_mcp_tool_result(
            "materials-project",
            "fetch_full_material_data",
            &json!({ "result": { "content": [{ "type": "text", "text": "{\"status\":\"error\",\"message\":\"MP rate limit\"}" }] } }),
        )
        .unwrap_err();
        assert!(err.contains("MP rate limit"));

        let ok = validate_mcp_tool_result(
            "materials-project",
            "fetch_full_material_data",
            &json!({ "result": { "content": [{ "type": "text", "text": "{\"status\":\"success\",\"data\":[]}" }] } }),
        )
        .unwrap();
        assert!(ok.get("content").is_some());
    }

    #[test]
    fn execute_mcp_tool_injects_environment_and_reuses_pooled_server() {
        let py = if cfg!(windows) { "python" } else { "python3" };
        if std::process::Command::new(py).arg("--version").output().is_err() {
            return;
        }
        let root = std::env::temp_dir().join(format!(
            "osd-mcp-tool-test-{}",
            crate::runtime::random_hex(8)
        ));
        std::fs::create_dir_all(root.join("ws")).unwrap();
        let ws = root.join("ws").canonicalize().unwrap();
        let env = Env::new(root.join("private"), root.join("resources"), None, "test".into());
        let mock_py = ws.join("mock_mcp.py");
        std::fs::write(
            &mock_py,
            r#"import json, os, sys
if os.environ.get("MP_API_KEY") != "mock-secret-key":
    sys.stderr.write("MP_API_KEY missing in child env\n")
    sys.exit(2)
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    mid = msg.get("id")
    method = msg.get("method")
    if method == "initialize":
        sys.stdout.write(json.dumps({"jsonrpc":"2.0","id":mid,"result":{"protocolVersion":"2024-11-05","capabilities":{}}}) + "\n")
        sys.stdout.flush()
    elif method == "tools/call":
        args = msg.get("params", {}).get("arguments", {})
        payload = {"status": "success", "chemsys": args.get("chemsys"), "pid": os.getpid()}
        sys.stdout.write(json.dumps({"jsonrpc":"2.0","id":mid,"result":{"content":[{"type":"text","text":json.dumps(payload)}],"isError":False}}) + "\n")
        sys.stdout.flush()
"#,
        )
        .unwrap();

        let cfg = json!({
            "schemaVersion": 1,
            "mcp": {
                "materials-project": {
                    "type": "local",
                    "command": [py, mock_py.to_string_lossy()],
                    "enabled": true,
                    "environment": {
                        "MP_API_KEY": "mock-secret-key"
                    }
                }
            }
        });
        let cfg_file = crate::agent_config::initialize(&env).unwrap();
        crate::runtime::write_atomic(&cfg_file, &serde_json::to_string_pretty(&cfg).unwrap())
            .unwrap();

        let mut pool = McpSessionPool::default();
        let first = execute_mcp_tool(
            &ws,
            &env,
            "materials-project",
            "fetch_full_material_data",
            &json!({ "chemsys": "Ag-Se" }),
            Some(&mut pool),
            None,
            None,
        )
        .unwrap();
        let second = execute_mcp_tool(
            &ws,
            &env,
            "materials-project",
            "fetch_full_material_data",
            &json!({ "chemsys": "Ag" }),
            Some(&mut pool),
            None,
            None,
        )
        .unwrap();
        let p1: Value = serde_json::from_str(first["content"][0]["text"].as_str().unwrap()).unwrap();
        let p2: Value = serde_json::from_str(second["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(p1["chemsys"], "Ag-Se");
        assert_eq!(p2["chemsys"], "Ag");
        assert_eq!(p1["pid"], p2["pid"]);
        drop(pool);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn execute_code_passes_native_paths_without_windows_verbatim_prefix() {
        let py = if cfg!(windows) { "python" } else { "python3" };
        if std::process::Command::new(py).arg("--version").output().is_err() {
            return;
        }
        let root = std::env::temp_dir().join(format!(
            "osd-code-native-path-test-{}",
            crate::runtime::random_hex(8)
        ));
        std::fs::create_dir_all(root.join("ws")).unwrap();
        let ws = root.join("ws").canonicalize().unwrap();
        let script = r#"import json, os, sys
from pathlib import Path
Path(os.environ["SCIMESH_OUTPUT_JSON"]).write_text(json.dumps({
    "cwd": os.getcwd(),
    "ws": os.environ["SCIMESH_WORKSPACE"],
    "root": os.environ["SCIMESH_WORKSPACE_ROOT"],
    "inputs": os.environ["SCIMESH_INPUTS_JSON"],
    "output": os.environ["SCIMESH_OUTPUT_JSON"],
    "argv0": sys.argv[0],
}), encoding="utf-8")
"#;
        let (_handoff, outputs, _receipts) = execute_code(
            &ws,
            None,
            CodeLanguage::Python,
            Some(script),
            None,
            &[],
            &OutputContract {
                artifacts: Vec::new(),
                require_evidence: false,
            },
            30,
            "native-path-check",
            &json!({}),
            None,
            &mut None,
            None,
        )
        .unwrap();
        let out = outputs.expect("structured output");
        let expected_ws = crate::artifact_file::native_path(&ws);
        for field in ["cwd", "ws", "root", "inputs", "output", "argv0"] {
            let val = out[field].as_str().unwrap();
            assert!(!val.starts_with(r"\\?\"), "{field} leaked verbatim prefix: {val}");
        }
        assert_eq!(out["ws"].as_str().unwrap(), expected_ws);
        assert_eq!(out["root"].as_str().unwrap(), expected_ws);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn code_node_streams_substeps_and_logs() {
        let root = std::env::temp_dir().join(format!(
            "kappapilot-stream-progress-{}",
            crate::runtime::random_hex(8)
        ));
        std::fs::create_dir_all(&root).unwrap();
        let ws = root.canonicalize().unwrap();
        let script = r#"import json, os, sys
from pathlib import Path
print('::kp-progress::{"phase":"relax","label":"Relax step 1","status":"running"}', flush=True)
print('::kp-progress::{"phase":"predict","label":"Predict step 2","status":"running"}', file=sys.stderr, flush=True)
print('plain progress log line', flush=True)
Path(os.environ["SCIMESH_OUTPUT_JSON"]).write_text(json.dumps({"ok": True}), encoding="utf-8")
"#;
        let node = WorkflowNode::Code {
            id: "stream_test".into(),
            language: CodeLanguage::Python,
            script: Some(script.into()),
            script_path: None,
            args: Vec::new(),
            inputs: Vec::new(),
            output_contract: OutputContract {
                artifacts: Vec::new(),
                require_evidence: false,
            },
            depends_on: Vec::new(),
            retry_policy: None,
            on_error: ErrorBehavior::Fail,
            timeout_sec: Some(30),
            when: None,
        };
        let mut events: Vec<(String, String)> = Vec::new();
        let mut sink = |kind: &str, msg: &str| {
            events.push((kind.to_string(), msg.to_string()));
        };
        let (_handoff, outputs, _receipts) = execute_async_node_with_progress(
            &ws,
            None,
            &node,
            "attempt-stream",
            &json!({}),
            Some(&mut sink),
        )
        .unwrap();
        assert_eq!(outputs.unwrap()["ok"], json!(true));
        assert!(events.iter().any(|(k, m)| k == "node.substep" && m.contains("\"phase\":\"relax\"")));
        assert!(events.iter().any(|(k, m)| k == "node.substep" && m.contains("\"phase\":\"predict\"")));
        assert!(events.iter().any(|(k, m)| k == "node.log" && m.contains("plain progress log line")));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cancelling_a_remote_mcp_request_releases_the_worker_before_the_body_arrives() {
        let root = std::env::temp_dir().join(format!("osd-mcp-cancel-{}", crate::runtime::random_hex(8)));
        let workspace = root.join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        let env = Env::new(root.join("private"), root.join("resources"), None, "test".into());
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let config = json!({ "schemaVersion": 1, "mcp": { "fixture": {
            "type": "remote", "url": format!("http://{}", listener.local_addr().unwrap()), "enabled": true
        } } });
        let path = crate::agent_config::initialize(&env).unwrap();
        crate::runtime::write_atomic(&path, &config.to_string()).unwrap();
        let cancel = AtomicBool::new(false);
        let (finished, result) = mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let response = execute_mcp_tool(&workspace, &env, "fixture", "sample", &json!({}), None, Some(&cancel), Some(10));
                finished.send(response).unwrap();
            });
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut connection = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(err) => panic!("Fixture did not receive the request: {err}"),
                }
            };
            connection.set_nonblocking(false).unwrap();
            connection.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut first_byte = [0];
            connection.read_exact(&mut first_byte).unwrap();
            connection.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{").unwrap();
            cancel.store(true, Ordering::SeqCst);
            assert_eq!(result.recv_timeout(Duration::from_secs(3)).unwrap().unwrap_err(), CANCELLED_ERR);
        });
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn execute_mcp_tool_times_out_when_server_hangs() {
        let py = if cfg!(windows) { "python" } else { "python3" };
        if std::process::Command::new(py).arg("--version").output().is_err() {
            return;
        }
        let root = std::env::temp_dir().join(format!(
            "osd-mcp-timeout-test-{}",
            crate::runtime::random_hex(8)
        ));
        std::fs::create_dir_all(root.join("ws")).unwrap();
        let ws = root.join("ws").canonicalize().unwrap();
        let env = Env::new(root.join("private"), root.join("resources"), None, "test".into());
        let hung_py = ws.join("hung_mcp.py");
        std::fs::write(
            &hung_py,
            r#"import json, sys, time
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    if msg.get("method") == "initialize":
        sys.stdout.write(json.dumps({"jsonrpc":"2.0","id":msg.get("id"),"result":{"protocolVersion":"2024-11-05","capabilities":{}}}) + "\n")
        sys.stdout.flush()
    elif msg.get("method") == "tools/call":
        time.sleep(10)
"#,
        )
        .unwrap();
        let cfg = json!({
            "schemaVersion": 1,
            "mcp": {
                "hung-server": {
                    "type": "local",
                    "command": [py, hung_py.to_string_lossy()],
                    "enabled": true,
                    "timeoutSec": 30
                }
            }
        });
        let cfg_file = crate::agent_config::initialize(&env).unwrap();
        crate::runtime::write_atomic(&cfg_file, &serde_json::to_string_pretty(&cfg).unwrap())
            .unwrap();
        let started = Instant::now();
        let err = execute_mcp_tool(&ws, &env, "hung-server", "slow_call", &json!({}), None, None, Some(1))
            .unwrap_err();
        assert!(err.contains("timed out"), "unexpected error: {err}");
        assert!(started.elapsed() < Duration::from_secs(5));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn resolve_python_bin_prefers_managed_and_science_env_over_workspace_venv() {
        let root = std::env::temp_dir().join(format!(
            "osd-py-prio-{}",
            crate::runtime::random_hex(8)
        ));
        let ws = root.join("ws");
        let venv_py = if cfg!(windows) {
            ws.join(".venv/Scripts/python.exe")
        } else {
            ws.join(".venv/bin/python")
        };
        std::fs::create_dir_all(venv_py.parent().unwrap()).unwrap();
        std::fs::write(&venv_py, "").unwrap();

        let managed = root.join("managed/python");
        std::fs::create_dir_all(managed.parent().unwrap()).unwrap();
        std::fs::write(&managed, "").unwrap();

        let science = root.join("science/python");
        std::fs::create_dir_all(science.parent().unwrap()).unwrap();
        std::fs::write(&science, "").unwrap();

        let (_, chosen) = resolve_python_bin_with_env(&ws, Some(managed.clone()), Some(science.clone()), true);
        assert_eq!(chosen.unwrap(), PathBuf::from(crate::artifact_file::native_path(&managed)));

        let (_, chosen) = resolve_python_bin_with_env(&ws, None, Some(science.clone()), true);
        assert_eq!(chosen.unwrap(), PathBuf::from(crate::artifact_file::native_path(&science)));

        let (_, chosen) = resolve_python_bin_with_env(&ws, None, None, true);
        assert_eq!(chosen.unwrap(), PathBuf::from(crate::artifact_file::native_path(&venv_py)));

        // When an extension requires a missing managed environment, do not shadow it with `.venv`.
        let (_, chosen) = resolve_python_bin_with_env(&ws, None, None, false);
        assert!(chosen.is_none());

        let _ = std::fs::remove_dir_all(root);
    }
}
