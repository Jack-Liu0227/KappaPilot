# Use KappaPilot from a browser

KappaPilot's authenticated gateway serves the shared React interface in desktop
and phone browsers. Research execution happens on the host. Browser access
does not move calculations, credentials, or native applications onto the phone.

## Open a desktop gateway

Enable Remote Access in the desktop Settings, choose the supported access mode,
and open its displayed link in the browser. Authenticate using the host's
supported token or account sign-in flow. Keep gateway tokens private and avoid
putting them in reports, screenshots, public links, or source control.

Use loopback access for local browsing. Network exposure requires an explicit
host configuration and a trusted connection path. Do not assume that a local
HTTP server provides transport encryption across an untrusted network.

## Start a development gateway

From a prepared source checkout:

```bash
pnpm dev:web
```

This prepares and launches the host gateway, agent runtime, and browser client.
`pnpm dev:ui` starts only Vite and cannot execute agent sessions.

If using a prepared `osd` distribution with matching bundled resources, start
an isolated headless instance with absolute paths:

```bash
osd server --workspace /absolute/path/to/study --state-dir /absolute/path/to/state --resources /absolute/path/to/resources
```

On Windows, use absolute Windows paths and quote paths containing spaces. Open
the printed local URL and authenticate with that instance's gateway token.
An isolated state directory has its own sessions and configuration; it does
not copy credentials from another install. Configure its provider explicitly.
`osd --help` lists available server and client options.

## Browser capabilities

Use sessions, files, projects, workflows, skills, and supported settings through
the shared interface. Research scope and approval rules remain the same. The
phone layout shows the active pane when there is insufficient space for splits.
Native dialogs and local-kernel controls are hidden when unavailable.

<img src="../assets/kappapilot-mobile.webp" width="360" alt="KappaPilot research setup in a phone-width browser">

Host files stay on the host. A remote model or connector still receives the
content required for an operation. Review requested tool access before
approving commands, installations, deletion, or remote connections.

## Check execution evidence

A headless host can maintain workspace Git snapshots, but some provenance
JSONL and run-index writes originate in desktop client code. Check the actual
files and receipts for your execution path instead of assuming that browser,
headless, and native runs produce identical records.

If the runtime is unavailable, check that the host process is still running,
the browser is authenticated, and a configured model is enabled. Calculations
also need the scientific environment and model assets described in
[connect tools](./connect-tools.md).
