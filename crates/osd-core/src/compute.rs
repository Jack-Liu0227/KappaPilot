// Remote compute over SSH. Talks to user's machines with the system `ssh`
// binary and user's own SSH config/keys — no credentials of our own, no agent
// installed remotely. Saved machines live in <workspace>/.kappapilot/compute.json.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::Env;
use crate::process_tree::ProcessTreeGuard;
use crate::runtime::{base_workspace_dir, quiet_command, workspace_dir};

pub const DEFAULT_SSH_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct HpcJob {
    pub id: String,
    pub state: String,
    pub time: String,
    pub partition: String,
    pub name: String,
}

/// One GPU as `nvidia-smi --query-gpu=... --format=csv,noheader,nounits` prints
/// it (memory in MiB, utilization in %).
#[derive(Clone, serde::Serialize)]
pub struct GpuInfo {
    pub name: String,
    pub mem_total_mib: u64,
    pub mem_used_mib: u64,
    pub util_pct: u32,
}

/// One SSH probe of a machine: reachability + static identity + a live usage
/// snapshot, all from a single round-trip.
#[derive(Clone, serde::Serialize, Default)]
pub struct ComputeProbe {
    pub reachable: bool,
    pub message: Option<String>,
    /// The host answered, but it wants credentials interactively (#73).
    pub needs_sign_in: bool,
    pub os: Option<String>,
    pub cores: Option<u32>,
    pub load1: Option<f32>,
    pub mem_total_bytes: Option<u64>,
    pub mem_avail_bytes: Option<u64>,
    pub disk_total_bytes: Option<u64>,
    pub disk_free_bytes: Option<u64>,
    pub gpus: Vec<GpuInfo>,
    pub slurm: Option<String>,
}

/// Static capability snapshot cached in compute.json — the ONLY thing the agent
/// reads to pick a machine. Never holds time-varying usage.
#[derive(Clone, serde::Serialize, serde::Deserialize, Default)]
pub struct Caps {
    pub cores: Option<u32>,
    pub mem_total_bytes: Option<u64>,
    #[serde(default)]
    pub gpus: Vec<String>,
    pub slurm: Option<String>,
}

/// A saved remote machine. `caps` is absent until the first successful probe.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Machine {
    pub host: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub caps: Option<Caps>,
}

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct MachinesFile {
    #[serde(default)]
    machines: Vec<Machine>,
}

const COMPUTE_FILE: &str = "compute.json";

/// One physical line (`;` separated statements) for Windows + Unix `ssh`.
pub const PROBE_SCRIPT: &str = "echo \"OS $(uname -sr)\"; \
echo \"CORES $(nproc 2>/dev/null)\"; \
cut -d' ' -f1 /proc/loadavg 2>/dev/null | sed 's/^/LOAD /'; \
free -b 2>/dev/null | awk '/^Mem:/{print \"MEMTOTAL\",$2; print \"MEMAVAIL\",$7}'; \
df -PB1 \"$HOME\" 2>/dev/null | awk 'NR==2{print \"DISKTOTAL\",$2; print \"DISKFREE\",$4}'; \
command -v sbatch >/dev/null 2>&1 && echo \"SLURM $(sbatch --version 2>/dev/null | head -1)\"; \
command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi --query-gpu=name,memory.total,memory.used,utilization.gpu --format=csv,noheader,nounits | sed 's/^/GPU /'";

const CODE_HOSTS: [&str; 8] = [
    "github.com",
    "ssh.github.com",
    "gitlab.com",
    "altssh.gitlab.com",
    "bitbucket.org",
    "altssh.bitbucket.org",
    "ssh.dev.azure.com",
    "codeberg.org",
];

fn is_host_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+')
}

/// `user@host` or `host` made only of safe characters. Rejects anything that
/// could smuggle an ssh option (leading `-`) or shell metacharacters.
pub fn is_safe_host(host: &str) -> bool {
    let rest = host.split_once('@').map(|(u, h)| {
        (!u.is_empty() && u.chars().all(is_host_char)).then_some(h)
    });
    let host_part = match rest {
        Some(Some(h)) => h,
        Some(None) => return false,
        None => host,
    };
    !host_part.is_empty()
        && !host_part.starts_with('-')
        && host_part.chars().all(is_host_char)
}

/// A Slurm job id as `squeue %i` prints it.
pub fn is_safe_job_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '_' | '[' | ']' | '-' | '+' | ',' | '%'))
}

pub fn wants_interactive_auth(stderr: &str) -> bool {
    if stderr.contains("Host key verification failed") {
        return false;
    }
    let s = stderr.to_ascii_lowercase();
    s.contains("permission denied")
        || s.contains("no supported authentication methods")
        || s.contains("authentication failed")
        || s.contains("batchmode")
        || s.contains("keyboard-interactive")
        || s.contains("password authentication")
}

pub fn parse_ssh_hosts(text: &str) -> Vec<String> {
    let mut hosts: Vec<String> = Vec::new();
    let mut block: Vec<String> = Vec::new();
    let mut is_machine = true;

    let mut flush = |block: &mut Vec<String>, is_machine: &mut bool| {
        if *is_machine {
            for alias in block.drain(..) {
                if !hosts.contains(&alias) {
                    hosts.push(alias);
                }
            }
        }
        block.clear();
        *is_machine = true;
    };

    for line in text.lines() {
        let line = line.split('#').next().unwrap_or("").trim();
        let mut words = line.split_whitespace();
        let Some(key) = words.next() else { continue };
        if key.eq_ignore_ascii_case("host") {
            flush(&mut block, &mut is_machine);
            for alias in words {
                if alias.contains(['*', '?', '!']) {
                    continue;
                }
                if is_safe_host(alias) {
                    block.push(alias.to_string());
                }
            }
        } else if key.eq_ignore_ascii_case("hostname") {
            if let Some(name) = words.next() {
                if CODE_HOSTS.iter().any(|h| name.eq_ignore_ascii_case(h)) {
                    is_machine = false;
                }
            }
        } else if key.eq_ignore_ascii_case("user")
            && words.next().is_some_and(|u| u.eq_ignore_ascii_case("git"))
        {
            is_machine = false;
        }
    }
    flush(&mut block, &mut is_machine);
    hosts
}

pub fn list_ssh_hosts() -> Vec<String> {
    let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) else {
        return Vec::new();
    };
    let path = PathBuf::from(home).join(".ssh").join("config");
    match std::fs::read_to_string(path) {
        Ok(text) => parse_ssh_hosts(&text),
        Err(_) => Vec::new(),
    }
}

pub fn parse_probe(stdout: &str) -> ComputeProbe {
    let mut p = ComputeProbe::default();
    for line in stdout.lines() {
        let line = line.trim();
        let Some((tag, rest)) = line.split_once(' ') else { continue };
        let rest = rest.trim();
        match tag {
            "OS" => p.os = Some(rest.to_string()),
            "CORES" => p.cores = rest.parse().ok(),
            "LOAD" => p.load1 = rest.parse().ok(),
            "MEMTOTAL" => p.mem_total_bytes = rest.parse().ok(),
            "MEMAVAIL" => p.mem_avail_bytes = rest.parse().ok(),
            "DISKTOTAL" => p.disk_total_bytes = rest.parse().ok(),
            "DISKFREE" => p.disk_free_bytes = rest.parse().ok(),
            "SLURM" => p.slurm = Some(rest.to_string()),
            "GPU" => {
                let f: Vec<&str> = rest.split(',').map(|s| s.trim()).collect();
                if f.len() == 4 {
                    p.gpus.push(GpuInfo {
                        name: f[0].to_string(),
                        mem_total_mib: f[1].parse().unwrap_or(0),
                        mem_used_mib: f[2].parse().unwrap_or(0),
                        util_pct: f[3].parse().unwrap_or(0),
                    });
                }
            }
            _ => {}
        }
    }
    p
}

pub fn parse_squeue(stdout: &str) -> Vec<HpcJob> {
    stdout
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() {
                return None;
            }
            let mut f = line.splitn(5, '|');
            Some(HpcJob {
                id: f.next()?.trim().to_string(),
                state: f.next()?.trim().to_string(),
                time: f.next()?.trim().to_string(),
                partition: f.next()?.trim().to_string(),
                name: f.next()?.trim().to_string(),
            })
        })
        .collect()
}

pub fn ssh_args(host: &str, command: &str, ssh_config: Option<&Path>) -> Result<Vec<String>, String> {
    if !is_safe_host(host) {
        return Err("invalid host".into());
    }
    let mut args: Vec<String> = Vec::new();
    if let Some(config) = ssh_config {
        args.push("-F".into());
        args.push(config.to_string_lossy().to_string());
    }
    for a in [
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=8",
        "-o",
        "StrictHostKeyChecking=yes",
        "--",
    ] {
        args.push(a.into());
    }
    args.push(host.into());
    args.push(command.into());
    Ok(args)
}

fn read_output(mut pipe: impl Read + Send + 'static) -> std::thread::JoinHandle<std::io::Result<String>> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        pipe.read_to_end(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })
}

fn run_command_with_timeout(
    cmd: &mut Command,
    timeout: Duration,
    label: &str,
) -> Result<(i32, String, String), String> {
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let (mut child, guard) = ProcessTreeGuard::spawn(cmd).map_err(|err| format!("{label} failed to run: {err}"))?;
    let stdout = read_output(child.stdout.take().expect("piped stdout"));
    let stderr = read_output(child.stderr.take().expect("piped stderr"));
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) if stdout.is_finished() && stderr.is_finished() => break status,
            Ok(_) if Instant::now() >= deadline => {
                guard.kill_tree(&mut child);
                return Err(format!("{label} timed out after {timeout:?}"));
            }
            Ok(_) => std::thread::sleep(Duration::from_millis(25)),
            Err(err) => {
                guard.kill_tree(&mut child);
                return Err(format!("{label} wait failed: {err}"));
            }
        }
    };
    let collect = |thread: std::thread::JoinHandle<std::io::Result<String>>| {
        thread.join().map_err(|_| format!("{label} output reader stopped"))?
            .map_err(|err| format!("{label} output: {err}"))
    };
    Ok((status.code().unwrap_or(-1), collect(stdout)?, collect(stderr)?))
}

pub fn run_ssh_with_timeout(
    host: &str,
    command: &str,
    ssh_config: Option<&Path>,
    timeout: Duration,
) -> Result<(i32, String, String), String> {
    let args = ssh_args(host, command, ssh_config)?;
    let mut cmd = quiet_command("ssh");
    cmd.args(args);
    run_command_with_timeout(&mut cmd, timeout, "ssh")
}

fn run_ssh_sync(host: &str, command: &str, ssh_config: Option<&Path>) -> Result<(i32, String, String), String> {
    run_ssh_with_timeout(host, command, ssh_config, DEFAULT_SSH_TIMEOUT)
}

fn parse_machines(json: &str) -> Vec<Machine> {
    serde_json::from_str::<MachinesFile>(json)
        .map(|f| f.machines)
        .unwrap_or_default()
}

fn legacy_to_machines(hpc_json: &str) -> Vec<Machine> {
    serde_json::from_str::<serde_json::Value>(hpc_json)
        .ok()
        .and_then(|v| v.get("host").and_then(|h| h.as_str()).map(str::to_string))
        .map(|host| vec![Machine { host, label: None, caps: None }])
        .unwrap_or_default()
}

fn upsert_machine(list: &mut Vec<Machine>, host: &str, label: Option<String>) {
    if let Some(m) = list.iter_mut().find(|m| m.host == host) {
        if label.is_some() {
            m.label = label;
        }
    } else {
        list.push(Machine {
            host: host.to_string(),
            label,
            caps: None,
        });
    }
}

fn caps_from_probe(p: &ComputeProbe) -> Caps {
    Caps {
        cores: p.cores,
        mem_total_bytes: p.mem_total_bytes,
        gpus: p.gpus.iter().map(|g| g.name.clone()).collect(),
        slurm: p.slurm.clone(),
    }
}

fn compute_path(env: &Env) -> Result<PathBuf, String> {
    Ok(base_workspace_dir(env)?.join(".kappapilot").join(COMPUTE_FILE))
}

fn write_materialized(src: &Path, dst_dir: &Path) {
    let dst = dst_dir.join(COMPUTE_FILE);
    match std::fs::read_to_string(src) {
        Ok(body) => {
            if std::fs::create_dir_all(dst_dir).is_ok() {
                let _ = std::fs::write(&dst, body);
            }
        }
        Err(_) => {
            let _ = std::fs::remove_file(&dst);
        }
    }
}

pub fn materialize_active(env: &Env) {
    let (Ok(base), Ok(active)) = (base_workspace_dir(env), workspace_dir(env)) else {
        return;
    };
    if base == active {
        return;
    }
    write_materialized(
        &base.join(".kappapilot").join(COMPUTE_FILE),
        &active.join(".kappapilot"),
    );
}

fn save_machines(env: &Env, machines: &[Machine]) -> Result<(), String> {
    let path = compute_path(env)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string(&MachinesFile {
        machines: machines.to_vec(),
    })
    .map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &body).map_err(|e| e.to_string())?;
    if std::fs::rename(&tmp, &path).is_err() {
        let res = std::fs::write(&path, &body).map_err(|e| e.to_string());
        let _ = std::fs::remove_file(&tmp);
        return res;
    }
    Ok(())
}

pub fn machines(env: &Env) -> Result<Vec<Machine>, String> {
    let path = compute_path(env)?;
    if let Ok(text) = std::fs::read_to_string(&path) {
        return Ok(parse_machines(&text));
    }
    let legacy = base_workspace_dir(env)?.join(".kappapilot").join("hpc.json");
    if let Ok(text) = std::fs::read_to_string(&legacy) {
        let list = legacy_to_machines(&text);
        save_machines(env, &list)?;
        let _ = std::fs::remove_file(&legacy);
        return Ok(list);
    }
    Ok(Vec::new())
}

pub fn add_machine(env: &Env, host: &str, label: Option<String>) -> Result<(), String> {
    if !is_safe_host(host) {
        return Err("invalid host".into());
    }
    let mut list = machines(env)?;
    upsert_machine(&mut list, host, label);
    save_machines(env, &list)?;
    materialize_active(env);
    Ok(())
}

pub fn remove_machine(env: &Env, host: &str) -> Result<(), String> {
    let mut list = machines(env)?;
    list.retain(|m| m.host != host);
    save_machines(env, &list)?;
    materialize_active(env);
    Ok(())
}

pub fn apply_probe_result(
    env: &Env,
    host: &str,
    code: i32,
    stdout: &str,
    stderr: &str,
) -> ComputeProbe {
    if code == 255 {
        let mut detail = stderr
            .lines()
            .last()
            .unwrap_or("connection failed")
            .trim()
            .to_string();
        if stderr.contains("Host key verification failed") {
            detail = format!(
                "host key not verified — run `ssh {host}` once in your terminal to check \
                 and accept its fingerprint, then retry"
            );
        }
        let needs_sign_in = wants_interactive_auth(stderr);
        if needs_sign_in {
            detail = "this machine asks for a password or a one-time code".into();
        }
        return ComputeProbe {
            reachable: false,
            message: Some(detail),
            needs_sign_in,
            ..Default::default()
        };
    }
    let mut probe = parse_probe(stdout);
    probe.reachable = true;
    if let Ok(mut list) = machines(env) {
        if let Some(m) = list.iter_mut().find(|m| m.host == host) {
            m.caps = Some(caps_from_probe(&probe));
            let _ = save_machines(env, &list);
        }
    }
    materialize_active(env);
    probe
}

pub fn probe(env: &Env, host: &str) -> Result<ComputeProbe, String> {
    let (code, stdout, stderr) = run_ssh_sync(host, PROBE_SCRIPT, None)?;
    Ok(apply_probe_result(env, host, code, &stdout, &stderr))
}

pub fn jobs(host: &str) -> Result<Vec<HpcJob>, String> {
    let (code, stdout, stderr) =
        run_ssh_sync(host, "squeue -u \"$USER\" -h -o '%i|%T|%M|%P|%j'", None)?;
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

pub fn cancel(host: &str, job_id: &str) -> Result<(), String> {
    if !is_safe_job_id(job_id) {
        return Err("invalid job id".into());
    }
    let (code, _, stderr) = run_ssh_sync(host, &format!("scancel '{job_id}'"), None)?;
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

#[cfg(test)]
mod tests {
    use super::{is_safe_host, is_safe_job_id, parse_squeue, parse_ssh_hosts, wants_interactive_auth};

    #[test]
    fn tells_a_sign_in_requirement_apart_from_failures_signing_in_cannot_fix() {
        assert!(wants_interactive_auth(
            "asq@login: Permission denied (publickey,keyboard-interactive).\n"
        ));
        assert!(wants_interactive_auth("Permission denied, please try again.\n"));
        assert!(wants_interactive_auth(
            "login: no supported authentication methods available (server sent: password)\n"
        ));
        assert!(!wants_interactive_auth(
            "Host key verification failed.\nsomething about keyboard-interactive\n"
        ));
        assert!(!wants_interactive_auth(
            "ssh: connect to host x port 22: Operation timed out\n"
        ));
        assert!(!wants_interactive_auth("ssh: Could not resolve hostname x\n"));
        assert!(!wants_interactive_auth(""));
    }

    #[test]
    fn parses_hosts_and_skips_wildcards() {
        let cfg = "
Host *
    ServerAliveInterval 60

Host login  # HPC login node
Host cluster-a cluster-b
    HostName a.example.org
host lowercase
Host bad-* good.host
Host gpu+login \"quoted alias\"
";
        assert_eq!(
            parse_ssh_hosts(cfg),
            vec!["login", "cluster-a", "cluster-b", "lowercase", "good.host", "gpu+login"]
        );
    }

    #[test]
    fn dedupes_repeated_aliases() {
        assert_eq!(parse_ssh_hosts("Host a\nHost a b"), vec!["a", "b"]);
    }

    #[test]
    fn leaves_out_aliases_that_are_git_accounts_not_machines() {
        let cfg = "
Host github-noah
    HostName ssh.github.com   # a comment about ports
    Port 443
    User git

Host home-3090
    HostName 10.0.0.9
    User asq

Host gitea-self-hosted
    HostName git.example.org
    User git
";
        assert_eq!(parse_ssh_hosts(cfg), vec!["home-3090"]);
    }

    #[test]
    fn a_machine_whose_user_merely_starts_with_git_is_still_a_machine() {
        let cfg = "Host build-box\n    HostName 10.0.0.5\n    User gitlab-runner\n";
        assert_eq!(parse_ssh_hosts(cfg), vec!["build-box"]);
    }

    #[test]
    fn accepts_real_hosts_rejects_injection() {
        assert!(is_safe_host("login.hpc.edu"));
        assert!(is_safe_host("alice@10.0.0.7"));
        assert!(is_safe_host("cluster-a_1"));
        assert!(is_safe_host("gpu+login"));
        assert!(!is_safe_host(""));
        assert!(!is_safe_host("-oProxyCommand=evil"));
        assert!(!is_safe_host("alice@-evil"));
        assert!(!is_safe_host("host; rm -rf /"));
        assert!(!is_safe_host("host cmd"));
        assert!(!is_safe_host("@host"));
        assert!(!is_safe_host("a@b@c"));
    }

    #[test]
    fn job_id_validation() {
        assert!(is_safe_job_id("12345"));
        assert!(is_safe_job_id("123_4"));
        assert!(is_safe_job_id("123_[0-15]"));
        assert!(is_safe_job_id("123_[0-15%4]"));
        assert!(is_safe_job_id("123+0"));
        assert!(!is_safe_job_id(""));
        assert!(!is_safe_job_id("123 456"));
        assert!(!is_safe_job_id("123;true"));
        assert!(!is_safe_job_id("123'true"));
    }

    #[test]
    fn parses_squeue_lines_name_last() {
        let jobs = parse_squeue("42|RUNNING|1:23|gpu|fit model|stage 2\n43|PENDING|0:00|cpu|sim\n\n");
        assert_eq!(jobs.len(), 2);
        assert_eq!(jobs[0].id, "42");
        assert_eq!(jobs[0].state, "RUNNING");
        assert_eq!(jobs[0].partition, "gpu");
        assert_eq!(jobs[0].name, "fit model|stage 2");
        assert_eq!(jobs[1].state, "PENDING");
    }

    #[test]
    fn parses_probe_all_tokens_and_ignores_noise() {
        let out = "\
Welcome to Ubuntu 22.04 — banner line, ignore me
OS Linux 6.5.0-14-generic
CORES 16
LOAD 1.23
MEMTOTAL 67516000000
MEMAVAIL 51000000000
DISKTOTAL 2000000000000
DISKFREE 1200000000000
SLURM slurm 23.11.4
GPU NVIDIA GeForce RTX 3090, 24576, 8100, 40
GPU NVIDIA GeForce RTX 3090, 24576, 512, 0
random junk with no leading token space? nope
";
        let p = super::parse_probe(out);
        assert_eq!(p.os.as_deref(), Some("Linux 6.5.0-14-generic"));
        assert_eq!(p.cores, Some(16));
        assert_eq!(p.load1, Some(1.23));
        assert_eq!(p.mem_total_bytes, Some(67_516_000_000));
        assert_eq!(p.mem_avail_bytes, Some(51_000_000_000));
        assert_eq!(p.disk_total_bytes, Some(2_000_000_000_000));
        assert_eq!(p.disk_free_bytes, Some(1_200_000_000_000));
        assert_eq!(p.slurm.as_deref(), Some("slurm 23.11.4"));
        assert_eq!(p.gpus.len(), 2);
        assert_eq!(p.gpus[0].name, "NVIDIA GeForce RTX 3090");
        assert_eq!(p.gpus[0].mem_total_mib, 24576);
        assert_eq!(p.gpus[0].mem_used_mib, 8100);
        assert_eq!(p.gpus[0].util_pct, 40);
        assert!(!p.reachable);
    }

    #[test]
    fn materialize_copies_then_clears() {
        use std::fs;
        let root = std::env::temp_dir().join(format!("os-materialize-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let base_os = root.join("base-kappapilot");
        let sess_os = root.join("session-kappapilot");
        fs::create_dir_all(&base_os).unwrap();
        let src = base_os.join("compute.json");
        fs::write(&src, r#"{"machines":[{"host":"h","label":null,"caps":null}]}"#).unwrap();

        super::write_materialized(&src, &sess_os);
        let dst = sess_os.join("compute.json");
        assert_eq!(fs::read_to_string(&dst).unwrap(), fs::read_to_string(&src).unwrap());

        fs::remove_file(&src).unwrap();
        super::write_materialized(&src, &sess_os);
        assert!(!dst.exists(), "stale local copy must be removed when base has none");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn probe_script_is_single_line() {
        assert!(!super::PROBE_SCRIPT.contains('\n'), "PROBE_SCRIPT must be one line");
        assert!(super::PROBE_SCRIPT.contains("nvidia-smi"), "probe must still query GPUs");
    }

    #[test]
    fn parses_probe_missing_tools_degrade() {
        let p = super::parse_probe("OS Linux 5.10\nCORES 8\nMEMTOTAL 33000000000\n");
        assert_eq!(p.cores, Some(8));
        assert!(p.slurm.is_none());
        assert!(p.gpus.is_empty());
        assert!(p.load1.is_none());
    }

    #[test]
    fn parses_machines_with_caps() {
        let json = r#"{"machines":[{"host":"home-3090","label":"8x3090",
            "caps":{"cores":16,"mem_total_bytes":67516000000,
                    "gpus":["RTX 3090","RTX 3090"],"slurm":null}}]}"#;
        let m = super::parse_machines(json);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].host, "home-3090");
        assert_eq!(m[0].label.as_deref(), Some("8x3090"));
        assert_eq!(m[0].caps.as_ref().unwrap().gpus.len(), 2);
    }

    #[test]
    fn parse_machines_tolerates_garbage() {
        assert!(super::parse_machines("not json").is_empty());
        assert!(super::parse_machines("{}").is_empty());
    }

    #[test]
    fn migrates_legacy_single_host() {
        let m = super::legacy_to_machines(r#"{"host":"login-a"}"#);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].host, "login-a");
        assert!(m[0].caps.is_none());
        assert!(super::legacy_to_machines("{}").is_empty());
    }

    #[test]
    fn upsert_dedupes_by_host() {
        let mut list = vec![];
        super::upsert_machine(&mut list, "a", Some("A".into()));
        super::upsert_machine(&mut list, "a", Some("A2".into()));
        super::upsert_machine(&mut list, "b", None);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].label.as_deref(), Some("A2"));
    }

    #[test]
    fn command_timeout_kills_hung_process() {
        let py = if cfg!(windows) { "python" } else { "python3" };
        if std::process::Command::new(py).arg("--version").output().is_err() {
            return;
        }
        let mut cmd = super::quiet_command(py);
        cmd.args(["-c", "import subprocess, sys; subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(10)'])"]);
        let started = std::time::Instant::now();
        let err = super::run_command_with_timeout(
            &mut cmd,
            std::time::Duration::from_millis(250),
            "ssh",
        )
        .unwrap_err();
        assert!(err.contains("timed out"), "unexpected error: {err}");
        assert!(started.elapsed() < std::time::Duration::from_secs(3));
    }
}
