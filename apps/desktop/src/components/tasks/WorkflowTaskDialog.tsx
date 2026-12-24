import { useId, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import type { WorkflowInputField } from "@ai4s/sdk";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { usePaneScope } from "@/components/session/PaneScope";
import { cn } from "@/lib/cn";
import { workflowFieldLabel } from "@/lib/workflowPresentation";

export const workflowButton = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-input border border-border px-2.5 py-1.5 text-xs font-medium text-text hover:bg-surface-2 disabled:opacity-45";
export const workflowPrimary = cn(workflowButton, "border-accent bg-accent text-accent-fg hover:bg-accent/90");
const inputClass = "w-full min-w-0 rounded-input border border-border bg-bg px-2.5 py-1.5 text-sm text-text";

export function WorkflowTaskDialog({ title, description, busy, onClose, children }: {
  title: string;
  description: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const pane = usePaneScope();
  const { t } = useTranslation("pages");
  return <Dialog.Root open modal={!pane} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal container={pane ?? undefined}>
      {pane ? <div className="absolute inset-0 z-50 bg-black/40" role="presentation" onClick={() => { if (!busy) onClose(); }} />
        : <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />}
      <div className={cn(pane ? "absolute" : "fixed", "pointer-events-none inset-0 z-50 grid place-items-center p-3 sm:p-5")}>
        <Dialog.Content className="pointer-events-auto max-h-full w-full max-w-md overflow-y-auto rounded-card border border-border bg-surface p-4 shadow-card sm:p-5"
          onInteractOutside={pane ? (event) => event.preventDefault() : undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
          }}
          tabIndex={-1}>
          <div className="flex min-w-0 items-start gap-3">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="break-words text-lg font-semibold text-text">{title}</Dialog.Title>
              <Dialog.Description className="mt-1 break-words text-sm text-muted">{description}</Dialog.Description>
            </div>
            <Dialog.Close disabled={busy} className="rounded-input p-1.5 text-muted hover:bg-surface-2" aria-label={t("tasks.later")}>
              <X size={17} aria-hidden />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </div>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function WorkflowDecisionForm({ fields, defaults, busy, error, confirm, reject, secondary, onConfirm, onReject, onSecondary }: {
  fields?: readonly WorkflowInputField[];
  defaults?: Record<string, unknown>;
  busy: boolean;
  error?: string | null;
  confirm: string;
  reject?: string;
  secondary?: string;
  onConfirm: (values: Record<string, unknown>) => void;
  onReject?: () => void;
  onSecondary?: () => void;
}) {
  const { t } = useTranslation("pages");
  const fieldId = useId();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries((fields ?? []).map((field) => {
    const value = defaults?.[field.key] ?? field.defaultValue;
    return [field.key, value == null ? "" : typeof value === "string" ? value : JSON.stringify(value)];
  })));
  const [validation, setValidation] = useState<string | null>(null);
  const submit = () => {
    const parsed: Record<string, unknown> = Object.create(null);
    for (const field of fields ?? []) {
      const value = values[field.key] ?? "";
      const label = workflowFieldLabel(t, field.label);
      if (!value.trim()) {
        if (field.required) {
          setValidation(t("tasks.requiredField", { field: label }));
          return;
        }
        continue;
      }
      try {
        if (field.fieldType === "json") parsed[field.key] = JSON.parse(value);
        else if (field.fieldType === "number") {
          const number = Number(value);
          if (!Number.isFinite(number)) throw new Error();
          parsed[field.key] = number;
        } else if (field.fieldType === "boolean") parsed[field.key] = value === "true";
        else parsed[field.key] = value;
      } catch {
        setValidation(t("tasks.invalidField", { field: label }));
        return;
      }
    }
    setValidation(null);
    onConfirm(parsed);
  };

  return <form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); submit(); }}>
    {(fields ?? []).map((field, index) => {
      const id = `${fieldId}-${index}`;
      const value = values[field.key] ?? "";
      const label = workflowFieldLabel(t, field.label);
      const update = (next: string) => { setValues((current) => ({ ...current, [field.key]: next })); setValidation(null); };
      return <div key={field.key} className="space-y-1">
        <label className="block text-xs font-medium text-text" htmlFor={id} title={field.key}>{label}{field.required && " *"}</label>
        {field.fieldType === "boolean" ? <select id={id} className={inputClass} value={value} disabled={busy} onChange={(event) => update(event.target.value)}>
          <option value="">{t("tasks.selectValue")}</option>
          <option value="true">{t("tasks.trueValue")}</option>
          <option value="false">{t("tasks.falseValue")}</option>
        </select> : field.fieldType === "json" ? <textarea id={id} rows={3} className={inputClass} value={value} disabled={busy} onChange={(event) => update(event.target.value)} />
          : <input id={id} className={inputClass} inputMode={field.fieldType === "number" ? "decimal" : undefined} value={value} disabled={busy} onChange={(event) => update(event.target.value)} />}
      </div>;
    })}
    {(validation || error) && <p role="alert" className="break-words text-sm text-error">{validation ?? error}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      {reject && <button type="button" className={workflowButton} disabled={busy} onClick={onReject}>{reject}</button>}
      {secondary && <button type="button" className={workflowButton} disabled={busy} onClick={onSecondary}>{secondary}</button>}
      <button type="submit" className={workflowPrimary} disabled={busy}>{confirm}</button>
    </div>
  </form>;
}
