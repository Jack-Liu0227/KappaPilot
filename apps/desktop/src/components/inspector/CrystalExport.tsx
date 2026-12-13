import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CrystalDocument } from "@/lib/crystal";
import {
  crystalConversionIssue, crystalExportInput, serializeCrystalExport,
  type CrystalCellKind, type CrystalExportFormat,
} from "@/lib/crystalExport";

const INPUT = "min-w-0 rounded-input border border-border bg-surface px-2 py-1 text-xs text-text";

export function CrystalExport({ document: doc, filename, kind, disabled }: { document: CrystalDocument; filename: string; kind: CrystalCellKind; disabled: boolean }) {
  const { t } = useTranslation("inspector");
  const [format, setFormat] = useState<CrystalExportFormat>(doc.format);
  const [result, setResult] = useState<{ doc: CrystalDocument; count: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const issue = useMemo(() => crystalConversionIssue(doc), [doc]);

  function exportFile() {
    if (disabled || issue) return;
    setResult(null);
    setError(null);
    try {
      const { cell, species } = crystalExportInput(doc);
      const content = serializeCrystalExport(cell, species, format);
      const url = URL.createObjectURL(new Blob([content], { type: "application/octet-stream" }));
      const link = document.createElement("a");
      link.href = url;
      const stem = (filename.split(/[/\\]/).pop() ?? "structure").replace(/\.(?:cif|vasp)$/i, "");
      link.download = `${stem}-${kind}.${format === "cif" ? "cif" : "vasp"}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setResult({ doc, count: cell.positions.length });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return <section className="shrink-0 space-y-2 border-b border-border p-3" aria-label={t("crystalExport.title")}>
    <p className="text-xs font-medium">{t("crystalExport.title")}</p>
    <fieldset disabled={disabled || Boolean(issue)} className="flex min-w-0 flex-wrap items-end gap-2">
      <p className="py-1 text-xs text-muted">{t(`crystalExport.${kind}`)}</p>
      <label className="flex flex-col gap-1 text-xs text-muted">{t("crystalExport.format")}
        <select className={INPUT} aria-label={t("crystalExport.format")} value={format} onChange={(event) => { setFormat(event.target.value === "cif" ? "cif" : "poscar"); setResult(null); }}>
          <option value="cif">{t("crystalExport.cif")}</option><option value="poscar">{t("crystalExport.poscar")}</option>
        </select>
      </label>
      <button type="button" className={`${INPUT} hover:bg-surface-2 disabled:opacity-50`} onClick={exportFile}>
        {t("crystalExport.download")}
      </button>
    </fieldset>
    <p className="text-xs text-muted">{t(issue ? `crystalExport.issues.${issue}` : "crystalExport.hint")}</p>
    {result?.doc === doc && <p role="status" className="text-xs text-muted">{t("crystalExport.done", { count: result.count })}</p>}
    {error && <p role="alert" className="text-xs text-error">{t("crystalExport.failed", { error })}</p>}
  </section>;
}
