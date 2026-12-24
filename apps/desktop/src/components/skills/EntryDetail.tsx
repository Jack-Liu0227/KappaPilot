import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogTier, ResearchOperation } from "@ai4s/sdk";
import { Bot, FolderOpen, Loader2, Puzzle, Wrench, X } from "lucide-react";
import { MarkdownViewer } from "@/components/markdown-viewer/MarkdownViewer";
import { readArtifact, revealArtifact } from "@/lib/artifactFile";
import { isTauri } from "@/lib/tauri";
import { isGatewayWeb } from "@/lib/webMode";
import { toast } from "@/lib/toast";
import { workflowFieldLabel } from "@/lib/workflowPresentation";

/** What the detail view needs about one skill or agent. */
export interface EntryDetailTarget {
  id?: string;
  kind: "skill" | "agent";
  name: string;
  description: string;
  /** Where the runtime loaded it from (skills only): a SKILL.md path. */
  location?: string;
  /** Already-translated source or mode label. */
  label?: string;
  content?: string;
  tier?: CatalogTier;
  packageId?: string;
  overridden?: boolean;
  enabled?: boolean;
}

/** The SKILL.md body without its frontmatter: name and description are
 *  already the dialog's header. */
export function skillBody(markdown: string): string {
  return markdown.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "").trim();
}

/** A file the desktop can open: an absolute path (the runtime's `<built-in>`
 *  skill has none), and never in the web client, which cannot reach the host disk. */
function readablePath(location?: string): string | null {
  if (!location || !isTauri || isGatewayWeb) return null;
  return /^(\/|[A-Za-z]:[\\/])/.test(location) ? location : null;
}

/**
 * One skill or agent, opened from its card: the full description, and for a
 * skill the instructions the agent actually reads (its SKILL.md), with the
 * file one click from Finder. Read-only — editing a skill is editing its file.
 */

export function EntryDetail({ entry, onClose, tools = [], onSelectTool, onManage, onToggleEnabled }: {
  entry: EntryDetailTarget;
  onClose: () => void;
  tools?: ResearchOperation[];
  onSelectTool?: (toolId: string) => void;
  onManage?: (id: string) => void;
  onToggleEnabled?: (id: string, enabled: boolean) => Promise<void>;
}) {
  const { t } = useTranslation("pages");
  const path = readablePath(entry.location);
  const [body, setBody] = useState<string | null>(() => entry.content ? skillBody(entry.content) : null);
  const [state, setState] = useState<"loading" | "ready" | "failed">(path && !entry.content ? "loading" : "ready");
  const [savingClass, setSavingClass] = useState(false);
  const [classError, setClassError] = useState("");

  useEffect(() => {
    if (!path) return;
    let live = true;
    readArtifact(path, "disk")
      .then((file) => {
        if (!live) return;
        if (file?.encoding === "utf8") {
          setBody(skillBody(file.data));
          setState("ready");
        } else setState("failed");
      })
      .catch(() => live && setState("failed"));
    return () => {
      live = false;
    };
  }, [path]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const Icon = entry.kind === "agent" ? Bot : Puzzle;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={entry.name}
        className="flex max-h-full w-[720px] max-w-full flex-col overflow-hidden rounded-card border border-border bg-surface shadow-card"
      >
        <header className="flex items-start gap-3 border-b border-faint px-5 py-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] border border-border bg-surface-2">
            <Icon size={18} strokeWidth={1.5} className="text-muted" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="min-w-0 truncate text-[16px] font-medium text-text">{entry.name}</h2>
              {entry.label && (
                <span className="shrink-0 whitespace-nowrap rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">
                  {entry.label}
                </span>
              )}
            </div>
            {entry.description && (
              <p className="mt-1 text-[13px] leading-relaxed text-muted">{entry.description}</p>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label={t("skills.detail.close")}
            className="rounded-input p-1 text-muted hover:bg-surface-2 hover:text-text"
          >
            <X size={16} />
          </button>
        </header>

        {(path || body || tools.length > 0 || (entry.kind === "skill" && entry.id && onManage)) && (
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 space-y-5">
            {entry.kind === "skill" && entry.id && onManage && (
              <section aria-label={t("skills.classification.heading")} className="space-y-2 rounded-card border border-border bg-bg p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium text-text">{t("skills.classification.heading")}</h3>
                  <div className="flex items-center gap-2">
                    {entry.overridden && (
                      <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                        {t("skills.classification.overridden")}
                      </span>
                    )}
                    {entry.id && onToggleEnabled && (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={entry.enabled !== false}
                        disabled={savingClass}
                        onClick={() => {
                          if (!entry.id) return;
                          setSavingClass(true);
                          setClassError("");
                          void onToggleEnabled(entry.id, entry.enabled === false)
                            .catch((err) => setClassError(String(err)))
                            .finally(() => setSavingClass(false));
                        }}
                        className="rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-text hover:bg-surface-2 disabled:opacity-50"
                      >
                        {entry.enabled === false ? t("skills.skillsListSection.disabled") : t("skills.toolsGovernance.enabled")}
                      </button>
                    )}
                  </div>
                </div>
                <button type="button" className="rounded-input border border-border px-3 py-1.5 text-xs text-accent" onClick={() => onManage(entry.id!)}>{t("skills.matrix.skills")}</button>
                {classError && <p role="alert" className="text-xs text-warn">{classError}</p>}
              </section>
            )}
            {tools.length > 0 && (
              <section aria-label={t("skills.research.tools")} className="space-y-2 rounded-card border border-border bg-bg p-3.5">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-text">
                  <Wrench size={13} aria-hidden className="text-accent" />
                  {t("skills.research.linkedTools")} ({tools.length})
                </h3>
                <ul className="space-y-2">
                  {tools.map((tool) => (
                    <li key={tool.id} className="flex flex-wrap items-start justify-between gap-2 rounded-input border border-faint bg-surface px-3 py-2 text-xs">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <code className="font-mono text-[11px] font-medium text-text">{tool.id}</code>
                          {tool.executionProfile && (
                            <span className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted">{tool.executionProfile}</span>
                          )}
                        </div>
                        <p className="text-muted">{tool.title}</p>
                        <p className="text-[11px] text-muted">
                          {t("skills.research.parameters")}: {tool.fields.map((f) => `${workflowFieldLabel(t, f.label)}${f.required ? "*" : ""}`).join(", ") || "—"}
                        </p>
                      </div>
                      {onSelectTool && (
                        <button type="button" onClick={() => onSelectTool(tool.id)}
                          className="shrink-0 rounded-input border border-border px-2.5 py-1 text-[11px] text-accent hover:bg-surface-2">
                          {t("skills.research.openTool")}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {path && state === "loading" ? (
              <p className="flex items-center gap-2 text-[13px] text-muted">
                <Loader2 size={13} className="animate-spin" />
                {t("skills.detail.loading")}
              </p>
            ) : path && state === "failed" ? (
              <p className="text-[13px] text-muted">{t("skills.detail.unreadable")}</p>
            ) : body ? (
              <MarkdownViewer className="text-[14px]">{body}</MarkdownViewer>
            ) : path ? (
              <p className="text-[13px] text-muted">{t("skills.detail.empty")}</p>
            ) : null}
          </div>
        )}

        {path && (
          <footer className="flex items-center gap-3 border-t border-faint px-5 py-3">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" title={path}>
              {path}
            </span>
            <button
              onClick={() =>
                void revealArtifact(path, "disk").catch((e) =>
                  toast.error(String(e instanceof Error ? e.message : e)),
                )
              }
              className="inline-flex shrink-0 items-center gap-1.5 rounded-input border border-border px-2.5 py-1.5 text-[13px] text-text hover:bg-surface-2"
            >
              <FolderOpen size={13} strokeWidth={1.5} />
              {t("skills.detail.reveal")}
            </button>
          </footer>
        )}
      </div>
    </div>
  );
}
