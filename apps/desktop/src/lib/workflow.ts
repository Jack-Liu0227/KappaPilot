import { WorkflowClient } from "@ai4s/sdk";
import { isTauri } from "./tauri";
import { gatewayOrigin, gatewayToken, isGatewayWeb } from "./webMode";

const gatewayReads = new Set(["list", "experts", "inspect", "events", "export", "taskSummaries", "inspectPrepared", "library", "researchCatalog"]);

export function workflowUrl(ref: { run?: string; draft?: string; editRun?: string; saved?: string; template?: string; workspace?: string; session?: string }): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(ref)) if (value) query.set(key, value);
  return query.size ? `/workflows?${query}` : "/workflows";
}

export function newWorkflowRequestId(): string {
  // Gateway clients can use a plain HTTP connection on a private network.
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function downloadWorkflowJson(name: string, value: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Host calls stay behind the SDK; the UI never speaks to OpenCode directly. */
export function getWorkflowClient(workspace?: string): WorkflowClient | null {
  if (isGatewayWeb) {
    return new WorkflowClient({
      async request(operation, input, selectedWorkspace) {
        const token = gatewayToken();
        const read = gatewayReads.has(operation);
        const params = new URLSearchParams({ input: JSON.stringify(input) });
        if (selectedWorkspace) params.set("workspace", selectedWorkspace);
        const route = read ? `${operation}?${params}` : "request";
        const response = await fetch(`${gatewayOrigin()}/v1/workflows/${route}`, {
          method: read ? "GET" : "POST",
          headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          ...(read ? {} : { body: JSON.stringify({ operation, input, workspace: selectedWorkspace ?? null }) }),
        });
        const value: unknown = await response.json();
        if (!response.ok) {
          const error = typeof value === "object" && value !== null && "error" in value && typeof value.error === "string" ? value.error : "Workflow request failed";
          throw new Error(error);
        }
        return value;
      },
    }, workspace);
  }
  if (isTauri) {
    return new WorkflowClient({
      async request(operation, input, selectedWorkspace) {
        const { invoke } = await import("@tauri-apps/api/core");
        return invoke<unknown>("workflow_request", { operation, input, workspace: selectedWorkspace ?? null });
      },
    }, workspace);
  }
  return null;
}
