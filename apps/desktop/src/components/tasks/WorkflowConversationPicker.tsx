import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isHostOwnedSession } from "@/lib/autoReview";
import { useLayoutStore } from "@/lib/layout";
import { projectIdForPath } from "@/lib/projectScope";
import { DRAFT_KEY, draftKeyFor, openDraftScreen, useRuntimeStore } from "@/lib/runtime";
import { useIsMobile } from "@/lib/useIsMobile";
import { samePath } from "@/lib/workspacePath";
import { WorkflowTaskDialog, workflowPrimary } from "./WorkflowTaskDialog";

export function WorkflowConversationPicker({ workspace, title, action, onClose, onSelect }: {
  workspace: string;
  title: string;
  action: string;
  onClose: () => void;
  onSelect: (sessionId: string) => Promise<void>;
}) {
  const { t } = useTranslation("pages");
  const id = useId();
  const mobile = useIsMobile();
  const sessions = useRuntimeStore((state) => state.sessions);
  const acpSessions = useRuntimeStore((state) => state.acpSessions);
  const currentId = useRuntimeStore((state) => state.currentId);
  const available = sessions.filter((session) => !session.parentId && !session.archived && !acpSessions?.[session.id]
    && !isHostOwnedSession(session) && samePath(session.directory, workspace));
  const [selection, setSelection] = useState(() => available.some((session) => session.id === currentId) ? currentId ?? "" : available[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const createdSession = useRef<string | null>(null);

  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      let sessionId = selection || createdSession.current;
      if (!sessionId) {
        const runtime = useRuntimeStore.getState();
        const leaf = mobile ? null : openDraftScreen(projectIdForPath(workspace, runtime.projects), workspace);
        const key = leaf ? draftKeyFor(leaf) : DRAFT_KEY;
        runtime.aimDraft(key, workspace);
        sessionId = await runtime.createDraftSession(key);
        if (leaf) useLayoutStore.getState().bindSession(leaf, sessionId);
        createdSession.current = sessionId;
      }
      await onSelect(sessionId);
    } catch (reason) {
      setError(String(reason));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return <WorkflowTaskDialog title={t("tasks.chooseConversation")} description={title} busy={busy} onClose={onClose}>
    <form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label htmlFor={id} className="block text-xs font-medium text-text">{t("tasks.chooseConversation")}</label>
      <select id={id} value={selection} disabled={busy} onChange={(event) => setSelection(event.target.value)}
        className="w-full rounded-input border border-border bg-bg px-2.5 py-2 text-sm text-text">
        {available.map((session) => <option key={session.id} value={session.id}>{session.title || session.id}</option>)}
        <option value="">{t("tasks.newConversation")}</option>
      </select>
      {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
      <div className="flex justify-end">
        <button type="submit" disabled={busy || (!!selection && !available.some((session) => session.id === selection))} className={workflowPrimary}>{action}</button>
      </div>
    </form>
  </WorkflowTaskDialog>;
}
