import { previewUrl, readArtifact } from "./artifactFile";
import { parseCrystal, type CrystalDocument } from "./crystal";
import { readStructureFile } from "./structureFile";
import { isGatewayWeb } from "./webMode";

type Metric = readonly [number, number];
const MAX_RECEIPT_BYTES = 64 * 1024;

export interface RelaxationPreview {
  original: CrystalDocument;
  energy: Metric | null;
  force: Metric | null;
  converged: boolean | null;
  precomputed: boolean;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : null;
}

function metric(before: unknown, after: unknown): Metric | null {
  return typeof before === "number" && Number.isFinite(before) && typeof after === "number" && Number.isFinite(after)
    ? [before, after] : null;
}

async function readReceipt(path: string, directory?: string): Promise<string> {
  if (!isGatewayWeb) {
    // Desktop preview URLs do not allow cross-origin fetches from the webview.
    const file = await readArtifact(path, "workspace");
    if (file?.encoding !== "utf8" || file.size > MAX_RECEIPT_BYTES) throw new Error("Cannot read relaxation record");
    return file.data;
  }
  const url = await previewUrl(path, "workspace", directory);
  if (!url) throw new Error("Missing relaxation record");
  const response = await fetch(url);
  if (!response.ok || Number(response.headers.get("Content-Length")) > MAX_RECEIPT_BYTES) throw new Error("Cannot read relaxation record");
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_RECEIPT_BYTES) throw new Error("Relaxation record is too large");
  return new TextDecoder().decode(bytes);
}

/** The read endpoints authorize the workspace and resolve symlinks. Both CIFs must match the receipt. */
export async function loadRelaxationPreview(path: string, hash: string, directory?: string): Promise<RelaxationPreview | undefined> {
  const relative = path.replace(/\\/g, "/");
  const receiptPath = relative.replace(/(^|[/_])relaxed\.cif$/i, "$1relaxation.json");
  if (receiptPath === relative) return undefined;
  const manifest = record(JSON.parse(await readReceipt(receiptPath, directory)));
  const after = record(manifest?.structure_identity);
  const before = record(manifest?.original_identity) ?? record(manifest?.input_identity);
  if (!manifest || after?.path !== relative || after.sha256 !== hash || typeof before?.path !== "string" || typeof before.sha256 !== "string") {
    throw new Error("Relaxation record does not match this structure");
  }
  const original = await readStructureFile({ path: before.path, root: "workspace", directory });
  if (original.hash !== before.sha256) throw new Error("Original structure changed since relaxation");
  return {
    original: parseCrystal(before.path, original.content),
    energy: metric(manifest.initial_energy_eV, manifest.final_energy_eV),
    force: metric(manifest.initial_max_force_eV_A, manifest.final_max_force_eV_A),
    converged: typeof manifest.converged === "boolean" ? manifest.converged : null,
    precomputed: manifest.data_origin === "precomputed_demo",
  };
}
