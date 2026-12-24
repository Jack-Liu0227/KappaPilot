---
name: remote-compute
description: Run, monitor, fetch, and record heavy scientific jobs on user-configured SSH servers or Slurm clusters with full provenance.
metadata:
  version: "2.0"
  extension: research-infra
---

# Remote compute over SSH / Slurm

Follow the full protocol and provenance helper in `research-planning/modules/remote-compute/GUIDE.md` and `record_run.py`:

- Inspect `.kappapilot/compute.json` for user-configured machines; use `ssh_connect` if interactive credentials are needed.
- Launch detached SSH or `sbatch` Slurm jobs in per-run remote directories, capture `env.txt` + logs + artifacts into a fresh `results/<job>/<timestamp>/` directory, and register every finished run with `record_run.py` (`--surface ssh|hpc`, `--code`, `--output`, `--hardware`).
- Suitable for `executionProfile: "remote-async"` workloads (e.g., full Phono3py BTE, AIMD, NEB, DFT).
