import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Braces, Check, Code2, Copy, Maximize2, X } from "lucide-react";
import { CodeEditor, editorLanguage, type CodeEditorHandle, type CodeEditorLanguage } from "@/components/code-editor/CodeEditor";
import { FileEditor } from "@/components/code-editor/FileEditor";
import { cn } from "@/lib/cn";

const LANGUAGE_BADGES: Record<CodeEditorLanguage, { label: string; indent: string }> = {
  python: { label: "Python", indent: "4sp" },
  r: { label: "R", indent: "4sp" },
  shell: { label: "Shell", indent: "2sp" },
  json: { label: "JSON", indent: "2sp" },
  markdown: { label: "Template", indent: "2sp" },
  text: { label: "Text", indent: "2sp" },
};

export function WorkflowCodeField({
  value,
  language = "python",
  label,
  ariaLabel,
  placeholder,
  minHeightPx = 128,
  maxHeightPx = 280,
  lineNumbers = true,
  readOnly = false,
  variables = [],
  errorHint,
  onChange,
  onFocusHandle,
  onFormatJson,
}: {
  value: string;
  language?: string;
  label?: string;
  ariaLabel?: string;
  placeholder?: string;
  minHeightPx?: number;
  maxHeightPx?: number;
  lineNumbers?: boolean;
  readOnly?: boolean;
  variables?: string[];
  errorHint?: string | null;
  onChange: (next: string) => void;
  onFocusHandle?: (handle: CodeEditorHandle | null) => void;
  onFormatJson?: () => void;
}) {
  const { t } = useTranslation("pages");
  const resolvedLang = editorLanguage(language);
  const badge = LANGUAGE_BADGES[resolvedLang];
  const inlineRef = useRef<CodeEditorHandle | null>(null);
  const modalRef = useRef<CodeEditorHandle | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showVars, setShowVars] = useState(false);

  const lineCount = value ? value.split(/\r?\n/).length : 0;

  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [expanded]);

  const handleCopy = useCallback(() => {
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }, [value]);

  const insertToken = useCallback((token: string, targetModal: boolean) => {
    const handle = targetModal ? modalRef.current : inlineRef.current;
    if (handle) {
      handle.insert(token);
    } else {
      onChange(`${value}${token}`);
    }
    setShowVars(false);
  }, [onChange, value]);

  return (
    <div className="space-y-1">
      <div className="overflow-hidden rounded-xl border border-border bg-surface shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border-faint bg-surface-2/55 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <Code2 size={12} className="shrink-0 text-accent" aria-hidden={true} />
            <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] font-semibold text-text">
              {badge.label}
            </span>
            <span className="font-mono text-[10px] text-muted">
              {t("workflows.studio.codeMeta", {
                lines: lineCount,
                indent: badge.indent,
                defaultValue: "{{lines}}L · {{indent}}",
              })}
            </span>
            {errorHint && (
              <span className="rounded bg-error/10 px-1.5 py-0.5 text-[10px] font-medium text-error">
                {errorHint}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            {variables.length > 0 && !readOnly && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowVars((open) => !open)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                    showVars
                      ? "border-accent/50 bg-accent/10 text-accent"
                      : "border-border bg-surface text-muted hover:text-text",
                  )}
                  title={t("workflows.studio.insertVarTitle", { defaultValue: "Insert variable at cursor" })}
                >
                  <span>{t("workflows.studio.varTokenBadge", { defaultValue: "{{#var#}}" })}</span>
                </button>
                {showVars && (
                  <div className="absolute right-0 top-full z-30 mt-1 max-h-48 w-64 overflow-y-auto rounded-xl border border-border bg-surface p-1.5 shadow-lg">
                    <div className="px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                      {t("workflows.studio.insertVarHeading", { defaultValue: "Insert variable at cursor" })}
                    </div>
                    {variables.map((token) => (
                      <button
                        key={token}
                        type="button"
                        onClick={() => insertToken(token, false)}
                        className="block w-full truncate rounded-lg px-2 py-1 text-left font-mono text-[10px] text-text hover:bg-surface-2 hover:text-accent"
                      >
                        {token}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {onFormatJson && !readOnly && (
              <button
                type="button"
                onClick={onFormatJson}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] font-medium text-muted transition-colors hover:text-text"
                title={t("workflows.studio.formatJson", { defaultValue: "Format JSON" })}
              >
                <Braces size={10} />
                <span>{t("workflows.studio.formatJsonShort", { defaultValue: "Format" })}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleCopy}
              aria-label={t("workflows.studio.copyCode", { defaultValue: "Copy content" })}
              title={t("workflows.studio.copyCode", { defaultValue: "Copy content" })}
              className="rounded-md p-1 text-muted transition-colors hover:bg-surface hover:text-text"
            >
              {copied ? <Check size={12} className="text-ok" /> : <Copy size={12} />}
            </button>

            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-label={t("workflows.studio.expandCodeEditor", { defaultValue: "Expand editor" })}
              title={t("workflows.studio.expandCodeEditor", { defaultValue: "Expand editor" })}
              className="rounded-md p-1 text-muted transition-colors hover:bg-surface hover:text-accent"
            >
              <Maximize2 size={12} />
            </button>
          </div>
        </div>

        <CodeEditor
          value={value}
          language={resolvedLang}
          readOnly={readOnly}
          lineNumbers={lineNumbers}
          minHeight={`${minHeightPx}px`}
          maxHeight={`${maxHeightPx}px`}
          placeholder={placeholder}
          ariaLabel={ariaLabel ?? label}
          handleRef={inlineRef}
          onFocus={() => onFocusHandle?.(inlineRef.current)}
          onChange={onChange}
          className="rounded-none border-0"
        />
      </div>

      {expanded && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={label ?? ariaLabel ?? t("workflows.studio.expandedEditorTitle", { defaultValue: "Code editor" })}
          className="fixed inset-0 z-50 flex items-center justify-center bg-bg/75 p-4 backdrop-blur-xs"
        >
          <div className="flex h-[min(86vh,780px)] w-[min(94vw,1120px)] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2/60 px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Code2 size={15} className="shrink-0 text-accent" aria-hidden={true} />
                <span className="truncate text-sm font-semibold text-text">
                  {label ?? ariaLabel ?? badge.label}
                </span>
                <span className="rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-[10px] font-semibold text-text">
                  {badge.label}
                </span>
                <span className="font-mono text-[11px] text-muted">
                  {t("workflows.studio.codeMeta", {
                    lines: lineCount,
                    indent: badge.indent,
                    defaultValue: "{{lines}}L · {{indent}}",
                  })}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {onFormatJson && !readOnly && (
                  <button
                    type="button"
                    onClick={onFormatJson}
                    className="inline-flex items-center gap-1 rounded-button border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text hover:bg-surface-2"
                  >
                    <Braces size={12} />
                    <span>{t("workflows.studio.formatJson", { defaultValue: "Format JSON" })}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 rounded-button border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text hover:bg-surface-2"
                >
                  {copied ? <Check size={12} className="text-ok" /> : <Copy size={12} />}
                  <span>{t("workflows.studio.copyCode", { defaultValue: "Copy content" })}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  aria-label={t("workflows.studio.closeEditor", { defaultValue: "Close editor" })}
                  className="inline-flex items-center gap-1 rounded-button bg-accent px-3 py-1 text-xs font-medium text-accent-fg hover:bg-accent/90"
                >
                  <X size={13} />
                  <span>{t("workflows.studio.doneEditing", { defaultValue: "Done" })}</span>
                </button>
              </div>
            </div>

            {variables.length > 0 && !readOnly && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-border-faint bg-surface-2/35 px-4 py-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                  {t("workflows.studio.insertOrCopyVar", { defaultValue: "Variables (click to insert or copy)" })}
                </span>
                {variables.map((token) => (
                  <button
                    key={token}
                    type="button"
                    onClick={() => insertToken(token, true)}
                    className="rounded-md border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text transition-colors hover:border-accent/50 hover:text-accent"
                  >
                    {token}
                  </button>
                ))}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-hidden">
              <FileEditor
                value={value}
                language={resolvedLang === "shell" ? "shell" : resolvedLang === "r" ? "r" : resolvedLang}
                prose={resolvedLang === "markdown" || resolvedLang === "text"}
                readOnly={readOnly}
                ariaLabel={ariaLabel ?? label}
                handleRef={modalRef}
                onChange={onChange}
                onSave={() => setExpanded(false)}
                className="h-full rounded-none border-0"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function WorkflowJsonField({
  value,
  emptyFallback = {},
  allowRawText = false,
  label,
  ariaLabel,
  minHeightPx = 96,
  maxHeightPx = 240,
  variables = [],
  onChangeValue,
  onFocusHandle,
}: {
  value: unknown;
  emptyFallback?: unknown;
  allowRawText?: boolean;
  label?: string;
  ariaLabel?: string;
  minHeightPx?: number;
  maxHeightPx?: number;
  variables?: string[];
  onChangeValue: (parsed: unknown) => void;
  onFocusHandle?: (handle: CodeEditorHandle | null) => void;
}) {
  const { t } = useTranslation("pages");
  const serialize = (val: unknown) => {
    if (val === undefined || val === null) return "";
    if (typeof val === "string") return val;
    return JSON.stringify(val, null, 2);
  };

  const [text, setText] = useState(() => serialize(value));
  const [parseError, setParseError] = useState<string | null>(null);
  const lastSerializedRef = useRef(text);

  useEffect(() => {
    const incoming = serialize(value);
    if (incoming !== lastSerializedRef.current) {
      lastSerializedRef.current = incoming;
      setText(incoming);
      setParseError(null);
    }
  }, [value]);

  const commitText = (next: string) => {
    setText(next);
    const trimmed = next.trim();
    if (!trimmed) {
      setParseError(null);
      lastSerializedRef.current = "";
      onChangeValue(emptyFallback);
      return;
    }
    try {
      const parsed = JSON.parse(trimmed);
      setParseError(null);
      lastSerializedRef.current = next;
      onChangeValue(parsed);
    } catch {
      if (allowRawText) {
        setParseError(null);
        lastSerializedRef.current = next;
        onChangeValue(next);
      } else {
        setParseError(t("workflows.studio.invalidJson", { defaultValue: "Invalid JSON" }));
      }
    }
  };

  const formatJson = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      const formatted = JSON.stringify(parsed, null, 2);
      setText(formatted);
      setParseError(null);
      lastSerializedRef.current = formatted;
      onChangeValue(parsed);
    } catch {
      setParseError(t("workflows.studio.invalidJson", { defaultValue: "Invalid JSON" }));
    }
  };

  return (
    <WorkflowCodeField
      value={text}
      language={allowRawText && typeof value === "string" && !text.trim().startsWith("{") && !text.trim().startsWith("[") ? "text" : "json"}
      label={label}
      ariaLabel={ariaLabel}
      minHeightPx={minHeightPx}
      maxHeightPx={maxHeightPx}
      variables={variables}
      errorHint={parseError}
      onChange={commitText}
      onFocusHandle={onFocusHandle}
      onFormatJson={formatJson}
    />
  );
}
