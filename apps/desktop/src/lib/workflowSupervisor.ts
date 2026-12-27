export const AUTO_RECOVERY_PREFIX = "[Automatic Workflow Recovery]";
export const WORKFLOW_COMPLETION_PREFIX = "[Workflow Completed]";

export function isAutoRecoveryPrompt(text: string): boolean {
  return text.trimStart().startsWith(AUTO_RECOVERY_PREFIX);
}

export function isWorkflowCompletionPrompt(text: string): boolean {
  return text.trimStart().startsWith(WORKFLOW_COMPLETION_PREFIX);
}
