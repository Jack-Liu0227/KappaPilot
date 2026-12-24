---
name: modal-run
description: Execute heavy GPU or elastic cloud compute jobs on the user's Modal account and record reproducible outputs into workspace provenance.
metadata:
  version: "2.0"
  extension: research-infra
---

# Cloud compute on Modal

Follow the protocol in `research-planning/modules/modal-run/GUIDE.md` and `record_run.py`:

- Verify the user's local `modal` CLI and authentication (`~/.modal.toml`) without handling or storing tokens.
- Write reproducible, seed-fixed Modal scripts with pinned `modal.Image` dependencies inside the workspace, capture outputs into an immutable `results/<job>/<timestamp>/` directory, and record every completed run via `record_run.py --surface modal`.
