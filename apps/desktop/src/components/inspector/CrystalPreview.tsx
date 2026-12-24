import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cellFromLattice, crystalVolume, parseCrystal, type CrystalDocument } from "@/lib/crystal";
import type { RelaxationPreview } from "@/lib/relaxationPreview";
import { readStructureFile } from "@/lib/structureFile";
import { walkWorkspace } from "@/components/thread/references";
import {
  crystalConversionIssue, crystalExportInput, serializeCrystalExport, standardizeCrystal,
  type CrystalCellKind,
} from "@/lib/crystalExport";
import { CrystalScene } from "./CrystalScene";
import { CrystalExport } from "./CrystalExport";

const BUTTON = "rounded-input border border-border px-2 py-1 text-xs disabled:opacity-50";
const CELL_KINDS = ["current", "conventional", "primitive"] as const;
interface ConvertedPreview {
  source: CrystalDocument;
  kind: Exclude<CrystalCellKind, "current">;
  document: CrystalDocument;
  spaceGroup: string;
}

export function CrystalPreview({ document: source, selected, onSelect, filename, disabled, relaxation, before, onShowOriginal, comparisonDirectory, candidates, onReference }: {
  document: CrystalDocument; selected: number; onSelect: (index: number) => void; filename: string; disabled: boolean;
  relaxation?: RelaxationPreview | null;
  before: boolean;
  comparisonDirectory?: string;
  candidates?: string[];
  onReference: (preview?: RelaxationPreview) => void;
  onShowOriginal: (show: boolean) => void;
}) {
  const { t } = useTranslation("inspector");
  const [converted, setConverted] = useState<ConvertedPreview | null>(null);
  const [pending, setPending] = useState<{ source: CrystalDocument; kind: CrystalCellKind } | null>(null);
  const [error, setError] = useState<{ source: CrystalDocument; detail: string } | null>(null);
  const [tolerance, setTolerance] = useState("0.001");
  const [previewSelected, setPreviewSelected] = useState(0);
  const [originalSelected, setOriginalSelected] = useState(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), [source]);
  const issue = useMemo(() => crystalConversionIssue(source), [source]);
  const active = converted?.source === source ? converted : null;
  const kind = active?.kind ?? "current";
  const doc = (before ? relaxation?.original : active?.document) ?? source;
  const converting = pending?.source === source;
  const symprec = Number(tolerance);
  const invalidTolerance = !Number.isFinite(symprec) || symprec < 1e-6 || symprec > 0.1;
  const selectAtom = useCallback((index: number) => {
    if (before) setOriginalSelected(index);
    else if (active) setPreviewSelected(index);
    else onSelect(index);
  }, [active, before, onSelect]);

  async function showCell(next: CrystalCellKind) {
    controller.current?.abort();
    setPending(null);
    setError(null);
    if (next === "current") { setConverted(null); return; }
    if (disabled || issue || invalidTolerance) return;
    const operation = new AbortController();
    controller.current = operation;
    setPending({ source, kind: next });
    try {
      const { cell, species } = crystalExportInput(source);
      const result = await standardizeCrystal({ cell, kind: next, symprec }, operation.signal);
      if (operation.signal.aborted) return;
      const document = parseCrystal("preview.vasp", serializeCrystalExport(result.cell, species, "poscar"));
      setConverted({ source, kind: next, document, spaceGroup: result.spaceGroup });
      setPreviewSelected(0);
    } catch (cause) {
      if (!operation.signal.aborted) setError({ source, detail: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      if (controller.current === operation) setPending(null);
    }
  }

  return <>
    {relaxation === null && <ManualReference directory={comparisonDirectory} candidates={candidates} onSelect={onReference} />}
    {relaxation && <section className="space-y-2 border-b border-border p-3 text-xs" aria-label={t("relaxation.title")}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{t(relaxation.manualPath ? "relaxation.manual" : "relaxation.title")}</h3>
        {relaxation.namedPath && <span className="break-all text-muted">{t("relaxation.named", { path: relaxation.namedPath })}</span>}
        {relaxation.manualPath && <><span className="break-all text-muted">{relaxation.manualPath}</span>
          <button type="button" className={BUTTON} onClick={() => onReference()}>{t("relaxation.changeReference")}</button></>}
        {relaxation.precomputed && <span className="rounded bg-surface-2 px-1.5 py-0.5 text-muted">{t("relaxation.precomputed")}</span>}
      </div>
      <div role="group" aria-label={t("relaxation.title")} className="flex flex-wrap gap-1">
        <button type="button" className={`${BUTTON} ${before ? "bg-accent/10" : ""}`} aria-pressed={before}
          onClick={() => { void showCell("current"); onShowOriginal(true); }}>{t(relaxation.manualPath ? "relaxation.reference" : "relaxation.before")}</button>
        <button type="button" className={`${BUTTON} ${before ? "" : "bg-accent/10"}`} aria-pressed={!before}
          onClick={() => { void showCell("current"); onShowOriginal(false); }}>{t(relaxation.manualPath ? "relaxation.opened" : "relaxation.after")}</button>
      </div>
      {relaxation.converged === false && <p role="status" className="text-muted">{t("relaxation.unconverged")}</p>}
      <details>
        <summary className="cursor-pointer">{t(relaxation.manualPath || relaxation.namedPath ? "relaxation.geometry" : "relaxation.changes")}</summary>
        <RelaxationMetrics source={source} relaxation={relaxation} />
      </details>
    </section>}
    {relaxation?.namedPath && <ManualReference directory={comparisonDirectory} replaceNamed onSelect={onReference} />}
    <section hidden={before} className="shrink-0 space-y-2 border-b border-border p-3" aria-label={t("crystalExport.previewTitle")} aria-busy={converting}>
      <div role="group" aria-label={t("crystalExport.cell")} className="flex flex-wrap gap-1">
        {CELL_KINDS.map((cellKind) => <button type="button" key={cellKind} aria-pressed={kind === cellKind}
          className={`${BUTTON} ${kind === cellKind ? "border-accent bg-accent/10 text-text" : "text-muted hover:bg-surface-2"}`}
          disabled={cellKind !== "current" && (disabled || Boolean(issue) || converting || invalidTolerance)}
          onClick={() => void showCell(cellKind)}>{t(`crystalExport.${cellKind}`)}</button>)}
      </div>
      <label className="flex flex-wrap items-center gap-2 text-xs text-muted">{t("crystalExport.tolerance")}
        <input type="number" className="w-24 rounded-input border border-border bg-surface px-2 py-1 text-xs text-text"
          min={0.000001} max={0.1} step="any" value={tolerance} aria-invalid={invalidTolerance} disabled={converting || Boolean(issue)}
          onChange={(event) => { setTolerance(event.target.value); setConverted(null); setError(null); }} />
      </label>
      {converting && <p role="status" className="text-xs text-muted">{t("crystalExport.exporting")}</p>}
      {active && <p role="status" className="text-xs text-muted">{t("crystalExport.previewInfo", { cell: t(`crystalExport.${kind}`), count: doc.atoms.length, spaceGroup: active.spaceGroup })}</p>}
      {active && <p className="text-xs text-muted">{t("crystalExport.previewHint")}</p>}
      {issue && <p className="text-xs text-muted">{t(`crystalExport.issues.${issue}`)}</p>}
      {error?.source === source && <p role="alert" className="text-xs text-error">{t("crystalExport.failed", { error: error.detail })}</p>}
    </section>
    <CrystalScene document={doc} selected={before ? originalSelected : active ? previewSelected : selected} onSelect={selectAtom}
      filename={before ? t(relaxation?.manualPath ? "relaxation.reference" : "relaxation.before") : filename} converted={Boolean(active)} preserveView={Boolean(relaxation)} />
    {!before && <CrystalExport document={doc} filename={filename} kind={kind} disabled={disabled || converting} />}
  </>;
}

function ManualReference({ directory, candidates, replaceNamed, onSelect }: { directory?: string; candidates?: string[]; replaceNamed?: boolean; onSelect: (preview: RelaxationPreview) => void }) {
  const { t } = useTranslation("inspector");
  const [path, setPath] = useState("");
  const listId = useId();
  const [paths, setPaths] = useState<string[] | undefined>(candidates);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function compare() {
    setBusy(true);
    setFailed(false);
    try {
      const file = await readStructureFile({ path: path.trim(), root: "workspace", directory });
      onSelect({ original: parseCrystal(file.path, file.content), manualPath: file.path, precomputed: false, converged: null, energy: null, force: null });
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <details open={candidates?.length ? true : undefined} className="border-b border-border px-3 py-2 text-xs" onToggle={event => {
    if (event.currentTarget.open && !paths) {
      setPaths([]);
      void walkWorkspace(directory).then(files => setPaths(files.filter(file => /\.cif$/i.test(file)))).catch(() => {});
    }
  }}>
    <summary className="cursor-pointer text-accent">{t("relaxation.choose")}</summary>
    <p className="my-2 text-muted">{t(candidates?.length ? "relaxation.ambiguous" : replaceNamed ? "relaxation.changeReference" : "relaxation.unavailable")}</p>
    {candidates?.length ? <div className="max-h-28 overflow-y-auto">{candidates.map(file => <button type="button" key={file} className={BUTTON + " mb-1 mr-1 break-all"} onClick={() => setPath(file)}>{file}</button>)}</div> : null}
    <label className="block text-muted">{t("relaxation.referencePath")}<input className="mt-1 block w-full rounded-input border border-border bg-bg p-1.5 text-text"
      value={path} list={listId} placeholder={t("relaxation.examplePath")} onChange={event => { setPath(event.target.value); setFailed(false); }} /></label>
    <datalist id={listId}>{paths?.map(file => <option key={file} value={file} />)}</datalist>
    <button type="button" className={BUTTON + " mt-2"} disabled={!path.trim() || busy} onClick={() => void compare()}>{t("relaxation.compare")}</button>
    {failed && <p role="alert" className="mt-1 text-error">{t("relaxation.readFailed")}</p>}
  </details>;
}

function RelaxationMetrics({ source, relaxation }: { source: CrystalDocument; relaxation: RelaxationPreview }) {
  const { t, i18n } = useTranslation("inspector");
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumSignificantDigits: 6 });
  const change = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumSignificantDigits: 4, signDisplay: "exceptZero" });
  const first = cellFromLattice(relaxation.original.lattice);
  const last = cellFromLattice(source.lattice);
  const rows = (["a", "b", "c", "alpha", "beta", "gamma"] as const).map((key, i) =>
    ({ name: t(`crystal.cell.${key}`), before: first[i], after: last[i] }));
  rows.push({ name: t("relaxation.volume"), before: crystalVolume(relaxation.original.lattice), after: crystalVolume(source.lattice) });
  if (relaxation.energy) rows.push({ name: t("relaxation.energy"), before: relaxation.energy[0], after: relaxation.energy[1] });
  if (relaxation.force) rows.push({ name: t("relaxation.force"), before: relaxation.force[0], after: relaxation.force[1] });
  return <table className="w-full text-left tabular-nums">
    <thead><tr><td /><th>{t(relaxation.manualPath ? "relaxation.reference" : "relaxation.before")}</th><th>{t(relaxation.manualPath ? "relaxation.opened" : "relaxation.after")}</th><th>{t("relaxation.delta")}</th></tr></thead>
    <tbody>{rows.map((row) => <tr key={row.name} className="border-t border-border">
      <th scope="row" className="py-1 font-normal">{row.name}</th><td>{format.format(row.before)}</td><td>{format.format(row.after)}</td>
      <td>{change.format(row.after - row.before)}</td>
    </tr>)}</tbody>
  </table>;
}
