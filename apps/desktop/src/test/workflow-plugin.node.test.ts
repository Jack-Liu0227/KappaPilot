import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeConfigCredentials } from "../../../../runtime/osd-plugin/origin";
import { buildSessionWorkflowContext, controlWorkflowRun, inspectWorkflowRun, normalizeWorkflowDefinition, patchComposedWorkflow, runComposedWorkflow, submitCompute, workflowControlTool } from "../../../../runtime/osd-plugin/workflow";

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
      expect(requests[0].input.prepared).toEqual({ ownerSessionId: "ses_1", originMessageId: "msg_1" });

      const job = { title: "Simulate", scriptPath: "sim.py", args: ["4"], timeoutSec: 300, outputArtifacts: ["result.csv"] };
      const computeContext = { ...context, id: "call_compute" };
      const compute = JSON.parse(await submitCompute(computeContext, "/workspace", job));
      expect(compute.awaitingStart).toBe(true);
      expect(JSON.parse(await submitCompute(computeContext, "/workspace", job)).draftId).toBe(compute.draftId);
      expect(requests[4]).toMatchObject({ operation: "prepareRun", input: {
        prepared: { ownerSessionId: "ses_1", originMessageId: "msg_1" },
        definition: { nodes: [{ kind: "code", language: "python", scriptPath: "sim.py", args: ["4"], timeoutSec: 300,
          outputContract: { artifacts: ["result.csv"] } }] },
      } });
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

  it("supports recover_and_continue and repair_fork on failed workflows", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kappapilot-workflow-repair-"));
    const file = join(dir, "gateway.txt");
    await writeFile(file, "port 1\ntoken fixture\n");
    const calls: Array<{ operation: string; input: Record<string, unknown> }> = [];
    vi.stubEnv("KAPPAPILOT_GATEWAY_FILE", file);
    vi.stubGlobal("fetch", vi.fn(async (_url: string, request: RequestInit) => {
      const body = JSON.parse(String(request.body)) as { operation: string; input: Record<string, unknown> };
      calls.push(body);
      if (body.operation === "inspect") {
        return Response.json({ runId: "run_1", engine: "langgraph", title: "Test", status: "failed", control: "running", sequence: 1017, assignmentsStarted: 1, nodes: [] });
      }
      if (body.operation === "events") return Response.json([{ sequence: 1017, kind: "node.log" }]);
      if (body.operation === "control") {
        return Response.json({ runId: "run_1", engine: "langgraph", title: "Test", status: "running", control: "running", sequence: 5, assignmentsStarted: 1, nodes: [] });
      }
      if (body.operation === "repairFork") {
        return Response.json({ runId: "run_2", parentRunId: "run_1", engine: "langgraph", title: "Test", status: "running", control: "running", sequence: 1, assignmentsStarted: 0, nodes: [] });
      }
      return Response.json({});
    }));
    try {
      const okAssert = vi.fn(async () => {});
      const recovered = JSON.parse(await controlWorkflowRun(
        { permission: { assert: okAssert } },
        { sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_3" },
        "/workspace",
        { runId: "run_1", action: "recover_and_continue" },
      ));
      expect(recovered.status).toBe("running");
      expect(calls[1]).toEqual({
        operation: "control",
        input: { runId: "run_1", command: { kind: "recoverAndContinue", expectedSequence: 1017, forceInterrupt: true } },
        workspace: "/workspace",
      });

      const forked = JSON.parse(await controlWorkflowRun(
        { permission: { assert: okAssert } },
        { sessionID: "ses_1", agent: "build", messageID: "msg_2", id: "call_4" },
        "/workspace",
        { runId: "run_1", action: "repair_fork", inputs: { temperatureK: 400 } },
      ));
      expect(forked.runId).toBe("run_2");
      expect(calls[2].operation).toBe("repairFork");
      expect(calls[2].input).toMatchObject({ runId: "run_1", inputs: { temperatureK: 400 }, reuseSuccessful: true, forceInterrupt: true });
      expect(workflowControlTool.input.properties.action.enum).toContain("cancel");
      await controlWorkflowRun(
        { permission: { assert: okAssert } },
        { sessionID: "ses_1", agent: "build", messageID: "msg_3", id: "call_5" },
        "/workspace", { runId: "run_2", action: "cancel" },
      );
      expect(okAssert).toHaveBeenCalledWith(expect.objectContaining({ resources: ["run_2:cancel"] }));
      expect(calls[3]).toMatchObject({ operation: "control", input: { runId: "run_2", command: { kind: "cancel" } } });
      const inspected = JSON.parse(await inspectWorkflowRun("/workspace", "ses_1", "run_1"));
      expect(calls[calls.length - 1]).toMatchObject({ operation: "events", input: { runId: "run_1", afterSequence: 1002 } });
      expect(inspected.recentEvents[0].sequence).toBe(1017);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await unlink(file);
      await rmdir(dir);
    }
  });

  it("summarizes latest workflow lineage for session context injection", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kappapilot-workflow-ctx-"));
    const file = join(dir, "gateway.txt");
    await writeFile(file, "port 1\ntoken fixture\n");
    vi.stubEnv("KAPPAPILOT_GATEWAY_FILE", file);
    vi.stubGlobal("fetch", vi.fn(async () =>
      Response.json({
        runs: [
          {
            runId: "wf_old",
            parentRunId: null,
            ownerSessionId: "ses_1",
            title: "Inverse design",
            status: "failed",
            updatedAt: 100,
            nodes: [{ node: { id: "design_candidates" }, status: "failed", error: "No pymatgen", attempts: [] }],
          },
          {
            runId: "wf_new",
            parentRunId: "wf_old",
            ownerSessionId: "ses_1",
            title: "Inverse design",
            status: "recovery_required",
            updatedAt: 200,
            nodes: [
              { node: { id: "design_candidates" }, status: "complete", attempts: [{ artifacts: [{ path: "results/manifest.json" }] }] },
              { node: { id: "simulate_screen" }, status: "recovery_required", error: "Host restarted", attempts: [] },
            ],
          },
        ],
        drafts: [],
      }),
    ));
    try {
      const ctx = await buildSessionWorkflowContext("/workspace", "ses_1");
      expect(ctx).toContain("wf_new");
      expect(ctx).toContain("forked from wf_old");
      expect(ctx).toContain("simulate_screen(recovery_required: Host restarted)");
      expect(ctx).toContain("results/manifest.json");
      expect(ctx).not.toContain("- Run wf_old ");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await unlink(file);
      await rmdir(dir);
    }
  });
});
