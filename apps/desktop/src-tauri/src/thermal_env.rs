// Shared Python 3.12 thermal science environment (`<app-data>/runtime/thermal-env`),
// provisioned via the bundled `uv` sidecar on explicit user request.
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(serde::Serialize)]
pub struct ThermalEnvStatus {
    pub installed: bool,
    pub python: Option<String>,
    pub env_dir: String,
}

fn env_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("runtime")
        .join("thermal-env"))
}

fn python_bin(dir: &PathBuf) -> PathBuf {
    #[cfg(windows)]
    return dir.join("Scripts").join("python.exe");
    #[cfg(not(windows))]
    return dir.join("bin").join("python");
}

/// Report whether the shared thermal science Python 3.12 environment is present.
#[tauri::command]
pub async fn thermal_env_status(app: AppHandle) -> Result<ThermalEnvStatus, String> {
    crate::run_blocking(move || {
        let dir = env_dir(&app)?;
        let py = python_bin(&dir);
        let installed = if py.is_file() {
            let mut command = crate::runtime::quiet_command(&py);
            command.args(["-B", "-c", "import torch, pandas, scipy, matplotlib, phono3py, phonopy, seekpath, pypdf, fontTools, docx, openpyxl, reportlab; from pymatgen.core import Structure; from mattersim.forcefield import MatterSimCalculator; from mattersim.datasets.utils import threebody_indices; from importlib.metadata import version; assert phonopy.__version__.startswith('2.48') and version('mattersim') == '1.2.2'"]);
            command
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            command.status().map(|status| status.success()).unwrap_or(false)
        } else {
            false
        };
        Ok(ThermalEnvStatus {
            installed,
            python: installed.then(|| py.to_string_lossy().to_string()),
            env_dir: dir.to_string_lossy().to_string(),
        })
    })
    .await
}

/// Provision the shared Python 3.12 thermal science environment with the bundled `uv`.
#[tauri::command]
pub async fn setup_thermal_env(app: AppHandle) -> Result<ThermalEnvStatus, String> {
    let dir = env_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let py = python_bin(&dir);
    if !py.is_file() {
        crate::uv::create_venv(&app, "thermal", &dir).await?;
    }
    let py_str = py.to_string_lossy().to_string();

    #[cfg(not(target_os = "macos"))]
    {
        crate::uv::run_uv(
            &app,
            "thermal",
            vec![
                "pip".into(),
                "install".into(),
                "--python".into(),
                py_str.clone(),
                "--index-url".into(),
                "https://download.pytorch.org/whl/cpu".into(),
                "--extra-index-url".into(),
                "https://pypi.org/simple".into(),
                "torch==2.6.0".into(),
                "torchvision==0.21.0".into(),
                "torchaudio==2.6.0".into(),
            ],
            "uv pip install (torch)",
        )
        .await?;
    }
    #[cfg(target_os = "macos")]
    {
        crate::uv::run_uv(
            &app,
            "thermal",
            vec![
                "pip".into(),
                "install".into(),
                "--python".into(),
                py_str.clone(),
                "torch==2.6.0".into(),
                "torchvision==0.21.0".into(),
                "torchaudio==2.6.0".into(),
            ],
            "uv pip install (torch)",
        )
        .await?;
    }

    let mut args = vec![
        "pip".into(),
        "install".into(),
        "--python".into(),
        py_str.clone(),
        "numpy==2.2.6".into(),
        "scipy>=1.12,<2".into(),
        "pandas>=2.1,<3".into(),
        "pymatgen==2025.6.14".into(),
        "ase>=3.23,<4".into(),
        "seekpath>=2.2,<3".into(),
        "phonopy>=2.48,<2.49".into(),
        "phono3py==3.26.0".into(),
        "matplotlib>=3.8,<4".into(),
        "e3nn==0.5.8".into(),
        "pypdf>=5,<8".into(),
        "fonttools>=4.58,<5".into(),
        "python-docx>=1.1,<2".into(),
        "openpyxl>=3.1,<4".into(),
        "reportlab>=4,<5".into(),
    ];
    #[cfg(not(windows))]
    args.push("mattersim==1.2.2".into());
    #[cfg(windows)]
    args.extend([
        "ziglang==0.14.1".into(),
        "cython>=3,<4".into(),
        "torch-geometric".into(),
        "torchmetrics".into(),
        "torch-ema".into(),
        "torch-runstats".into(),
        "deprecated".into(),
        "loguru".into(),
        "scikit-learn".into(),
    ]);
    crate::uv::run_uv(&app, "thermal", args, "uv pip install (thermal stack)").await?;

    #[cfg(windows)]
    {
        let script = r#"
import hashlib, json, os, shutil, subprocess, sys, sysconfig, tarfile, urllib.request
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
if subprocess.run([sys.executable, "-B", "-c", "from importlib import metadata; from mattersim.forcefield import MatterSimCalculator; from mattersim.datasets.utils import threebody_indices; assert metadata.version('mattersim') == '1.2.2'"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode != 0:
    url = "https://files.pythonhosted.org/packages/fd/d4/860edc78d9f2f0b455cbd9a9a00186845c6b2f3694467ba89091870fa690/mattersim-1.2.2.tar.gz"
    sha = "b1ce486d4bc3fae38395dd4b16d21486e012aedcce2fec30994d9a19fb80e6e0"
    cache = Path(sys.executable).resolve().parents[1] / "mattersim-1.2.2.tar.gz"
    if not (cache.is_file() and hashlib.file_digest(cache.open("rb"), "sha256").hexdigest() == sha):
        req = urllib.request.Request(url, headers={"User-Agent": "KappaPilot/1.0"})
        with urllib.request.urlopen(req, timeout=180) as r, cache.open("wb") as o:
            shutil.copyfileobj(r, o)
        if hashlib.file_digest(cache.open("rb"), "sha256").hexdigest() != sha:
            cache.unlink(missing_ok=True)
            raise ValueError("mattersim archive checksum mismatch")
    import numpy
    site = Path(sysconfig.get_path("purelib"))
    with TemporaryDirectory(dir=site) as scratch:
        build = Path(scratch)
        package = build / "mattersim"
        with tarfile.open(cache) as upstream:
            for member in upstream:
                parts = PurePosixPath(member.name).parts
                if not member.isfile() or parts[:1] != ("mattersim-1.2.2",) or ".." in parts:
                    continue
                target = package / "LICENSE.txt" if parts[1:] == ("LICENSE.txt",) else (package.joinpath(*parts[3:]) if parts[1:3] == ("src", "mattersim") else None)
                if target is None:
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with upstream.extractfile(member) as s, target.open("wb") as o:
                    shutil.copyfileobj(s, o)
        entry = package / "datasets/utils/threebody_indices.pyx"
        source = build / "threebody_indices.c"
        subprocess.run([sys.executable, "-m", "cython", "-3", "-o", str(source), str(entry)], check=True)
        dll = Path(sys.base_prefix) / f"python{sys.version_info.major}{sys.version_info.minor}.dll"
        output = entry.with_suffix(".pyd")
        subprocess.run([sys.executable, "-m", "ziglang", "cc", "-target", "x86_64-windows-gnu", "-O2", "-shared", "-DMS_WIN64", "-DNPY_NO_DEPRECATED_API=NPY_1_24_API_VERSION", "-I" + sysconfig.get_path("include"), "-I" + numpy.get_include(), str(source), str(dll), "-o", str(output)], cwd=build, check=True)
        dst = site / "mattersim"
        if dst.exists():
            dst.rename(build / "previous")
        package.rename(dst)
        dist_info = site / "mattersim-1.2.2.dist-info"
        dist_info.mkdir(parents=True, exist_ok=True)
        (dist_info / "METADATA").write_text("Metadata-Version: 2.1\nName: mattersim\nVersion: 1.2.2\n", encoding="utf-8")
        (dist_info / "INSTALLER").write_text("uv\n", encoding="utf-8")
"#;
        let out = tokio::task::spawn_blocking(move || {
            let mut cmd = crate::runtime::quiet_command(&py);
            cmd.args(["-B", "-c", script]);
            cmd.output()
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!(
                "MatterSim Windows build failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
    }

    let status = thermal_env_status(app).await?;
    if !status.installed {
        return Err("Thermal environment dependency checks failed; retry setup to repair the environment.".into());
    }
    Ok(status)
}
