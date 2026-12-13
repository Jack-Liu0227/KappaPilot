import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeConfigCredentials } from "../../../../runtime/osd-plugin/origin";
import { controlWorkflowRun, normalizeWorkflowDefinition, patchComposedWorkflow, runComposedWorkflow } from "../../../../runtime/osd-plugin/workflow";

describe("osd-plugin workflow self-orchestration", () => {
  it("strips gateway file pointer and secrets from child shell environments", () => {
    const env: Record<string, string | undefined> = {
      PATH: "/usr/bin",
      OSD_SECRET_KEY: "secret",
      KAPPAPILOT_GATEWAY_FILE: "/tmp/gateway.txt",
    };
    removeConfigCredentials(env);
    expect(env.PATH).toBe("/usr/bin");
    expect(env.OSD_SECRET_KEY).toBeUndefined();
    expect(env.KAPPAPILOT_GATEWAY_FILE).toBeUndefined();
  });

  it("normalizes compact agent-assembled workflow definitions into host schema", () => {
    const def = normalizeWorkflowDefinition({
      title: "Literature cross-check",
      goal: "Verify claims across independent perspectives",
      nodes: [
        { id: "support", expertId: "literature-researcher", goal: "Find supporting studies" },
        { id: "challenge", expertId: "literature-researcher", goal: "Find contradicting studies", viewpoint: "Skeptical" },
        { kind: "template", id: "join", dependsOn: ["support", "challenge"] },
      ],
    });
    expect(def.schemaVersion).toBe(1);
    expect(def.limits).toEqual({ maxParallelNodes: 2, maxNodes: 12, maxAttempts: 2, maxAssignments: 24 });
    expect(def.nodes[0]).toMatchObject({ kind: "agent", id: "support", model: { kind: "inherit-expert" }, outputContract: { artifacts: [], requireEvidence: false } });
    expect(def.nodes[1]).toMatchObject({ viewpoint: "Skeptical" });
    expect(def.nodes[2]).toEqual({ kind: "template", id: "join", dependsOn: ["support", "challenge"], template: "join" });
  });

  it("registers an agent workflow once for conversation approval and never starts it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kappapilot-workflow-draft-"));
    const file = join(dir, "gateway.txt");
    await writeFile(file, "port 1\ntoken fixture\n");
    const requests: { operation: string; input: { requestId?: string; draftId?: string; prepared?: unknown } }[] = [];
    vi.stubEnv("KAPPAPILOT_GATEWAY_FILE", file);
    vi.stubGlobal("fetch", vi.fn(async (_url: string, request: RequestInit) => {
      const body = JSON.parse(String(request.body));
      requests.push(body);
      if (body.operation === "prepareRun") return Response.json({ id: body.input.requestId });
      return Response.json({ draft: {}, runId: null });
    }));
    try {
      const context = { sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_1" };
      const input = { title: "Test run", goal: "Run check", wait: false, nodes: [{ id: "step1", expertId: "research", goal: "Do check" }] };
      const first = JSON.parse(await runComposedWorkflow(context, "/workspace", input));
      const repeated = JSON.parse(await runComposedWorkflow(context, "/workspace", input));
      expect(first).toMatchObject({ awaitingStart: true, draftId: expect.any(String) });
      expect(repeated.draftId).toBe(first.draftId);
      expect(requests.map((request) => request.operation)).toEqual(["prepareRun", "inspectPrepared", "prepareRun", "inspectPrepared"]);
      expect(requests[0].input.prepared).toEqual({ ownerSessionId: "ses_1" });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await unlink(file);
      await rmdir(dir);
    }
  });

  it("normalizes v2 deterministic hybrid nodes and human review", () => {
    const def = normalizeWorkflowDefinition({
      title: "Hybrid check",
      goal: "Run script, branch, and human gate",
      nodes: [
        { kind: "code", id: "prep", language: "python", script: "print(1)" },
        { kind: "if_else", id: "route", dependsOn: ["prep"], branches: [{ id: "pass", label: "Pass", condition: "true" }], defaultBranchId: "fail" },
        { kind: "human_gate", id: "review", dependsOn: ["route"], when: { sourceNode: "route", branchId: "pass" }, prompt: "Confirm?" },
      ],
    });
    expect(def.schemaVersion).toBe(2);
    expect(def.nodes[0]).toMatchObject({ kind: "code", id: "prep", language: "python" });
    expect(def.nodes[2]).toMatchObject({ kind: "human_gate", when: { sourceNode: "route", branchId: "pass" } });

  });

  it("patches composed workflows incrementally and gates workflow_control actions", async () => {
    const rawResult = await patchComposedWorkflow("/workspace", "ses_1", {
      validate: false,
      definition: {
        title: "Patchable DAG",
        goal: "Remove failing branch and attach retryable http node",
        nodes: [
          { kind: "if_else", id: "branch", branches: [{ id: "yes", label: "Yes", condition: "true" }], defaultBranchId: "no" },
          { kind: "template", id: "down", dependsOn: ["branch"], when: { sourceNode: "branch", branchId: "yes" }, template: "jinja", source: "ok" },
        ],
      },
      removeNodeIds: ["branch"],
      upsertNodes: [
        {
          kind: "http",
          id: "down",
          dependsOn: [],
          method: "GET",
          url: "https://example.org",
          onError: "continue",
          retryPolicy: { maxRetries: 2, backoffMs: 500 },
        },
      ],
    });
    const parsed = JSON.parse(rawResult) as { definition: { nodes: Array<Record<string, unknown>> } };
    expect(parsed.definition.nodes).toHaveLength(1);
    expect(parsed.definition.nodes[0]).toMatchObject({
      kind: "http",
      id: "down",
      onError: "continue",
      retryPolicy: { maxRetries: 2, backoffMs: 500 },
    });

    const assert = vi.fn(async () => { throw new Error("Control denied"); });
    await expect(
      controlWorkflowRun(
        { permission: { assert } },
        { sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_1" },
        "/workspace",
        { runId: "run_1", action: "pause" },
      ),
    ).rejects.toThrow("Control denied");
    expect(assert).toHaveBeenCalledWith(expect.objectContaining({
      action: "workflow_control",
      resources: ["run_1:pause"],
    }));

    await expect(
      controlWorkflowRun(
        { permission: { assert } },
        { sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_2" },
        "/workspace",
        { runId: "run_1", action: "retry" },
      ),
    ).rejects.toThrow("nodeId is required");
  });
});
