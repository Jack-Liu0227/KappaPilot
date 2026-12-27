// KappaPilot's OpenCode plugin: what the app adds to every session.
//
// - The host tools: present_artifact, ssh_connect, computer.
// - The host UI contract (how to display an artifact) on every model request.
// - The browser lease: one browser per conversation, launched as Settings say.
// - The conversation a shell command runs for, as OSD_ORIGIN_SESSION, so `osd`
//   called from inside a conversation says where it comes from. The gateway
//   records it in the audit log and limits how fast one conversation may
//   message others, so two agents cannot talk to each other without end.
//
// OpenCode supplies `@opencode/plugin` to the plugins it loads; nothing here is
// installed from npm.
import { Plugin } from "@opencode/plugin";
import { ARTIFACT_PRESENTATION_SYSTEM, presentArtifact, presentArtifactTool, type PresentInput } from "./artifact";
import { applyBrowserLease } from "./browser";
import { removeConfigCredentials, ShellOrigins } from "./origin";
import { computerTool, runComputer } from "./computer";
import { sshConnect, sshConnectTool } from "./ssh";
import { isPolicyBlocked, registerAgentProfile } from "./agent-profile";
import { enforceModelPolicy } from "./model-policy";
import {
  WORKFLOW_ORCHESTRATION_SYSTEM,
  buildSessionWorkflowContext,
  computeSubmitTool,
  submitCompute,
  controlWorkflowRun,
  inspectWorkflowRun,
  listWorkflowCapabilities,
  listWorkflowExperts,
  listWorkflowTemplates,
  patchComposedWorkflow,
  prepareWorkflowTemplate,
  runComposedWorkflow,
  saveComposedWorkflow,
  validateComposedWorkflow,
  workflowControlTool,
  workflowInspectTool,
  workflowListCapabilitiesTool,
  workflowListExpertsTool,
  workflowListTemplatesTool,
  workflowPatchNodeTool,
  workflowPrepareTemplateTool,
  workflowRunTool,
  workflowSaveTool,
  workflowValidateTool,
  type ComputeSubmission,
  type ComposeWorkflowInput,
  type ComposeWorkflowNodeInput,
} from "./workflow";

type ToolContext = {
  sessionID: string;
  agent: string;
  messageID: string;
  id: string;
  signal?: AbortSignal;
};

export default Plugin.define({
  id: "kappapilot-desktop",
  async setup(ctx: any) {
    const cleanupAgentProfile = await registerAgentProfile(ctx);
    // The folder a session works in: tools run for many sessions, and the
    // plugin's own location is only where it was loaded.
    const workspaceOf = async (sessionID: string): Promise<string> => {
      const session = await ctx.session.get({ sessionID });
      const directory = session?.location?.directory;
      if (typeof directory !== "string" || !directory) throw new Error("this session has no workspace folder");
      return directory;
    };

    await ctx.tool.transform((editor: any) => {
      editor.add({
        name: "scimesh_validation",
        description: "An inert model compatibility fixture. Returns READY without any external effects.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { codemode: false },
        execute: async (_input: unknown, context: ToolContext) => {
          if (context.agent !== "model-tool-validation") throw new Error("The validation fixture is restricted to explicit model tests");
          return { content: "SCIMESH_VALIDATION_READY" };
        },
      });
      // Called directly, never through Code Mode: the app recognizes these
      // calls by name to act on them (show the artifact, open the sign-in).
      editor.add({
        ...presentArtifactTool,
        options: { codemode: false },
        execute: async (input: PresentInput, context: ToolContext) => ({
          content: await presentArtifact(await workspaceOf(context.sessionID), input),
        }),
      });
      editor.add({
        ...sshConnectTool,
        options: { codemode: false },
        execute: async (input: { host: string }, context: ToolContext) => ({
          content: await sshConnect(input, context.signal),
        }),
      });
      editor.add({
        ...computerTool,
        options: { codemode: false },
        execute: async (input: Record<string, unknown>, context: ToolContext) => {
          // Reading the screen is reading the user's mail and messages, so the
          // whole tool is gated: the rules decide (approve mode asks once,
          // "always" saves it), and a deny blocks it.
          await ctx.permission.assert({
            sessionID: context.sessionID,
            agent: context.agent,
            source: { type: "tool", messageID: context.messageID, id: context.id },
            action: "computer",
            resources: [String(input.app ?? input.action ?? "*")],
            save: ["*"],
          });
          const { output, screenshotPath } = await runComputer(input);
          return screenshotPath
            ? { content: [{ type: "text", text: output }, { type: "file", uri: `file://${screenshotPath}`, mime: "image/png" }] }
            : { content: output };
        },
      });
      editor.add({
        ...workflowListExpertsTool,
        options: { codemode: false },
        execute: async (_input: unknown, context: ToolContext) => ({
          content: await listWorkflowExperts(await workspaceOf(context.sessionID), context.sessionID),
        }),
      });
      editor.add({
        ...workflowListCapabilitiesTool,
        options: { codemode: false },
        execute: async (_input: unknown, context: ToolContext) => ({
          content: await listWorkflowCapabilities(await workspaceOf(context.sessionID), context.sessionID),
        }),
      });
      editor.add({
        ...workflowListTemplatesTool,
        options: { codemode: false },
        execute: async (_input: unknown, context: ToolContext) => ({
          content: await listWorkflowTemplates(await workspaceOf(context.sessionID), context.sessionID),
        }),
      });
      editor.add({
        ...workflowPrepareTemplateTool,
        options: { codemode: false },
        execute: async (
          input: {
            templateId: string;
            scope?: "project" | "builtin" | "extension" | "recipe";
            inputs?: Record<string, unknown>;
            title?: string;
            wait?: boolean;
            waitForApproval?: boolean;
            timeoutSeconds?: number;
          },
          context: ToolContext,
        ) => ({
          content: await prepareWorkflowTemplate(
            context,
            await workspaceOf(context.sessionID),
            input,
          ),
        }),
      });
      editor.add({
        ...workflowValidateTool,
        options: { codemode: false },
        execute: async (input: ComposeWorkflowInput, context: ToolContext) => ({
          content: await validateComposedWorkflow(
            await workspaceOf(context.sessionID),
            context.sessionID,
            input,
          ),
        }),
      });
      editor.add({
        ...workflowSaveTool,
        options: { codemode: false },
        execute: async (
          input: ComposeWorkflowInput & { id?: string; expectedVersion?: number },
          context: ToolContext,
        ) => ({
          content: await saveComposedWorkflow(
            ctx,
            context,
            await workspaceOf(context.sessionID),
            input,
          ),
        }),
      });
      editor.add({
        ...computeSubmitTool,
        options: { codemode: false },
        execute: async (input: ComputeSubmission, context: ToolContext) => ({
          content: await submitCompute(context, await workspaceOf(context.sessionID), input),
        }),
      });
      editor.add({
        ...workflowRunTool,
        options: { codemode: false },
        execute: async (input: ComposeWorkflowInput, context: ToolContext) => ({
          content: await runComposedWorkflow(
            context,
            await workspaceOf(context.sessionID),
            input,
          ),
        }),
      });
      editor.add({
        ...workflowInspectTool,
        options: { codemode: false },
        execute: async (input: { runId: string }, context: ToolContext) => ({
          content: await inspectWorkflowRun(
            await workspaceOf(context.sessionID),
            context.sessionID,
            input.runId,
          ),
        }),
      });
      editor.add({
        ...workflowPatchNodeTool,
        options: { codemode: false },
        execute: async (
          input: {
            definition: ComposeWorkflowInput;
            upsertNodes?: ComposeWorkflowNodeInput[];
            removeNodeIds?: string[];
            validate?: boolean;
          },
          context: ToolContext,
        ) => ({
          content: await patchComposedWorkflow(
            await workspaceOf(context.sessionID),
            context.sessionID,
            input,
          ),
        }),
      });
      editor.add({
        ...workflowControlTool,
        options: { codemode: false },
        execute: async (
          input: Parameters<typeof controlWorkflowRun>[3],
          context: ToolContext,
        ) => ({
          content: await controlWorkflowRun(
            ctx,
            context,
            await workspaceOf(context.sessionID),
            input,
          ),
        }),
      });
    });

    await ctx.session.hook("context", async (event: any) => {
      if (event.agent === "model-validation" || event.agent === "model-tool-validation") return;
      event.system.push({ type: "text", text: ARTIFACT_PRESENTATION_SYSTEM });
      event.system.push({ type: "text", text: WORKFLOW_ORCHESTRATION_SYSTEM });
      const sessionID = typeof event.sessionID === "string" ? event.sessionID : null;
      if (sessionID) {
        try {
          const session = await ctx.session.get({ sessionID });
          const directory = session?.location?.directory;
          const isWorkflowChild = Boolean(session?.metadata?.ai4s?.workflowRunId || session?.parentID);
          if (typeof directory === "string" && directory && !isWorkflowChild) {
            const summary = await buildSessionWorkflowContext(directory, sessionID);
            if (summary) event.system.push({ type: "text", text: summary });
          }
        } catch {
          // Never block a chat turn if workflow state cannot be inspected.
        }
      }
    });
    await ctx.session.hook("context", (event: import("./model-policy").ModelContext) =>
      enforceModelPolicy(event, process.env.OPENCODE_CONFIG_DIR));

    // A shell command's session is known to the tool call, not to the shell it
    // creates (OpenCode sets OPENCODE_SESSION_ID only after this hook runs).
    // The tool call is the step just before, so it leaves the command and its
    // session here and the shell picks them up by command text. Two sessions
    // starting the identical command in the same instant could swap; that
    // costs a mislabelled audit line, never a command.
    const shellOrigins = new ShellOrigins();

    await ctx.tool.hook("execute.before", async (event: any) => {
      if (event.sessionID) {
        try {
          const workspace = await workspaceOf(event.sessionID);
          const blocked = isPolicyBlocked(workspace, event.tool, event.input);
          if (blocked) throw new Error(blocked);
        } catch (err) {
          if (err instanceof Error && err.message.includes("disabled by workspace policy")) throw err;
        }
      }
      applyBrowserLease(event.tool, event.input, event.sessionID);
      if (event.tool === "shell") shellOrigins.expect(event.input?.command, event.sessionID);
    });

    // `osd` reads OSD_ORIGIN_SESSION. A terminal the user opens has none.
    await ctx.shell.hook("create.before", (event: any) => {
      if (event.env) removeConfigCredentials(event.env);
      const session = shellOrigins.take(event.command);
      if (session && event.env) event.env.OSD_ORIGIN_SESSION = session;
    });
    return cleanupAgentProfile;
  },
});
