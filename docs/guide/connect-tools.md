# Connect research tools

KappaPilot uses a configured model for reasoning, MCP servers for tool and data
access, skills for scientific procedures, and specialists for scoped research
instructions. These are separate from the environment that runs calculations.

## Configure a model

Open **Settings** and choose a built-in provider or add an OpenAI-compatible
or Anthropic-compatible endpoint. Enter credentials through the supported key
field, specify the model IDs served by custom endpoints, and enable the models
you want to use. Select a model in the conversation before starting research.

The endpoint editor supports form and JSON views. Keep API keys out of JSON
shared with others, project files, screenshots, and reports. Credentials belong
in the OS credential store. A local model server needs a reachable compatible
URL and an explicit model ID.

![Model configuration with no provider credentials](../assets/kappapilot-models.webp)

## Enable MCP connectors

Open **Settings > MCP servers** to inspect and enable a connector. Relevant
entries for thermal research include:

| Connector | Purpose | Setup considerations |
| --- | --- | --- |
| Literature search | Search academic sources and retrieve papers | Source reachability and rate limits vary |
| OpenAlex | Literature metadata and citation relationships | Requires Node.js/npx |
| Materials Project | Properties, structures, and phase diagrams | API key and an isolated Python environment |
| Zotero | Local library, PDF text, annotations, and BibTeX | Running Zotero with local API enabled |
| Docling | Structured PDF, table, and formula extraction | Isolated Python environment and parsing resources |
| PubChem | Compound information | Requires Node.js/npx |
| DeepWiki | Repository documentation | Hosted service; repository queries leave the host |
| Hugging Face | Model and dataset discovery | Hosted service with OAuth authentication |

Other discipline connectors remain in the catalog. Enable sources needed by
the study and inspect each entry's package, source, credentials, and install
notes. Python connectors use managed `uv` tooling and shared or isolated
environments. npm connectors require `npx` on PATH. Hosted connectors use
their declared authentication mode.

Review installation and connection requests before approving them, then check
live status. Installation success does not establish endpoint availability or
scientific source coverage. A connector may run code and contact other services.

## Add a custom server

Use the local-command or remote-URL form in Settings. Review the server's
source, authentication, file access, and data handling first. Application
settings own process definitions and credentials. Opening a repository cannot
use project configuration to install a server or start an arbitrary process.
Gateway clients can inspect redacted configuration, but provisioning requires
the host's supported settings path.

## Restrict a project

`<workspace>/.agents/agent.json` can select models and restrict globally
configured connectors:

```json
{
  "schemaVersion": 1,
  "model": "provider/model",
  "agent": {
    "thermal-conductivity": {
      "model": "provider/model",
      "variant": "high"
    }
  },
  "connectors": ["paper-search", "materials-project"]
}
```

Use IDs that exist on the host. Omitting `connectors` keeps the configured
global set; an empty list disables MCP connectors for that project. This file
cannot define commands, URLs, credentials, permissions, or server processes.
Invalid project configuration exposes no MCP connectors.

## Use skills and specialists

The Skills page lists installed skills and specialists. A skill directory
contains `SKILL.md` and optional scripts or templates. Its helper paths resolve
from that directory. Invoke an available skill with
`/<directory-name> <request>`.

![Scientific skills and specialists](../assets/kappapilot-skills.webp)

Project skills can live in `<workspace>/skills/` or
`<workspace>/.agents/skills/`; user skills can live in `~/.agents/skills/`.
App-installed and bundled skills have separate private roots. See
[the skill layout](../../runtime/skills/README.md) for precedence.
Specialists have their own instructions, model choices, skills, and connector
restrictions. The thermal workflow uses those specialists through the existing
host.

## Prepare scientific environments

Model connectivity, MCP connectivity, and calculation readiness are independent.
Use the desktop thermal environment setup or check the developer environment:

```bash
python scripts/dev/setup-thermal-env.py --check
python scripts/dev/fetch-science-models.py --check
```

Missing packages, weights, engines, or incompatible model conditions require
explicit resolution. Approve dependency and model preparation only after
reviewing sources, licenses, downloads, and compute needs. A green connector
status cannot substitute for an applicable scientific method.

## Run a background calculation

If your workspace contains `scripts/fit.py`, you can ask in chat, “Run
`scripts/fit.py` in the background and verify `results/fit.csv` when it finishes.”
The agent can call `compute_submit` with the following arguments.

```json
{
  "title": "Fit the measurements",
  "scriptPath": "scripts/fit.py",
  "timeoutSec": 600,
  "outputArtifacts": ["results/fit.csv"]
}
```

The tool returns a draft or run ID immediately. Review pending approvals in
the conversation's **Tasks** panel. To use the same calculation in a workflow,
add a `code` node with an `id`, `language: "python"`, and the same script path,
timeout and output paths. Both entry points run on the workspace host. Use
`workflow_inspect` with the run ID to view status and artifact receipts, or
`workflow_control` with `action: "cancel"` to stop the run.

## Protect data

Keep provider keys and connector secrets out of `.agents/agent.json`, skill
files, logs, artifacts, screenshots, and exported workspaces. Preserve source
identifiers, retrieved evidence, and incomplete coverage with the results.
The approval policy still applies to commands, deletion, installations, and
remote connections. Local workspace storage does not prevent a selected
remote model or tool from receiving content.
