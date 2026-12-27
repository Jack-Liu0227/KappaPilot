import { describe, expect, it } from "vitest";
import { isAutoRecoveryPrompt, isWorkflowCompletionPrompt } from "./workflowSupervisor";

describe("workflow notifications from the host", () => {
  it("recognizes a recovery or completion notification only at the start of a message", () => {
    expect(isAutoRecoveryPrompt("  [Automatic Workflow Recovery] A node failed")).toBe(true);
    expect(isWorkflowCompletionPrompt("[Workflow Completed] Artifacts are ready")).toBe(true);
    expect(isAutoRecoveryPrompt("Explain [Automatic Workflow Recovery]")).toBe(false);
    expect(isWorkflowCompletionPrompt("[Automatic Workflow Recovery]")).toBe(false);
  });
});
