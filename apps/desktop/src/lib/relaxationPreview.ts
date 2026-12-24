import { listDir, previewUrl, readArtifact } from "./artifactFile";
import { walkWorkspace } from "@/components/thread/references";
import { parseCrystal, type CrystalDocument } from "./crystal";
import { readStructureFile } from "./structureFile";
import { isGatewayWeb } from "./webMode";

type Metric = readonly [number, number];
const MAX_RECEIPT_BYTES = 64 * 1024;

export interface RelaxationPreview {
  original: CrystalDocument;
  manualPath?: string;
  namedPath?: string;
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
    const file = await readArtifact(path, "workspace", directory);
    if (file?.encoding !== "utf8" || file.size > MAX_RECEIPT_BYTES) throw new Error("Cannot read relaxation record");
    return file.data;
  }
  const url = await previewUrl(path, "workspace", directory, { exact: true });
  if (!url) throw new Error("Missing relaxation record");
  const response = await fetch(url);
  if (!response.ok || Number(response.headers.get("Content-Length")) > MAX_RECEIPT_BYTES) throw new Error("Cannot read relaxation record");
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_RECEIPT_BYTES) throw new Error("Relaxation record is too large");
  return new TextDecoder().decode(bytes);
}

function identity(value: unknown) {
  const item = record(value);
  if (typeof item?.path !== "string" || typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.sha256)) return null;
  const path = item.path.replace(/\\/g, "/");
  return path.split("/").some((part) => !part || part === ".." || part === ".") || path.includes(":") ? null : { path, hash: item.sha256 };
}

async function verifiedPair(raw: string, hash: string, directory?: string): Promise<RelaxationPreview> {
  const manifest = record(JSON.parse(raw));
  if (!manifest || identity(manifest.structure_identity)?.hash !== hash) throw new Error("Relaxed structure does not match");
  const snapshot = identity(manifest.original_identity);
  const input = identity(manifest.input_identity);
  if (snapshot && input && snapshot.hash !== input.hash) throw new Error("Conflicting input identities");
  for (const before of [snapshot, input]) {
    if (!before) continue;
    const original = await readStructureFile({ path: before.path, root: "workspace", directory }).catch(() => null);
    if (original?.hash !== before.hash) continue;
    return {
      original: parseCrystal(before.path, original.content),
      energy: metric(manifest.initial_energy_eV, manifest.final_energy_eV),
      force: metric(manifest.initial_max_force_eV_A, manifest.final_max_force_eV_A),
      converged: typeof manifest.converged === "boolean" ? manifest.converged : null,
      precomputed: manifest.data_origin === "precomputed_demo",
    };
  }
  throw new Error("No matching original structure");
}

export class AmbiguousReference extends Error {
  constructor(readonly paths: string[]) { super("Multiple matching initial structures"); }
}

async function byName(path: string, directory?: string): Promise<RelaxationPreview | undefined> {
  const parent = path.slice(0, path.lastIndexOf("/") + 1);
  const name = path.slice(parent.length).toLowerCase();
  const match = /^(?:(.+?)[_.-])?relaxed\.cif$/.exec(name) ?? /^relaxed[_.-](.+)\.cif$/.exec(name);
  if (!match) return;
  const stem = match[1];
  const labels = ["initial", "original", "input", "before", "unrelaxed"];
  const names = new Set((stem ? [stem, ...labels.flatMap(label => ["_", "-", "."].flatMap(sep => [stem + sep + label, label + sep + stem]))] : labels).map(value => value + ".cif"));
  const eligible = (file: string) => file !== path && names.has(file.split("/").pop()!.toLowerCase());
  const nearby = await listDir(parent.replace(/\/$/, ""), "workspace", directory);
  let choices = nearby.filter(entry => !entry.isDir && !entry.link && eligible(entry.path)).map(entry => entry.path);
  if (!choices.length && stem) choices = (await walkWorkspace(directory)).filter(eligible);
  if (choices.length > 1) throw new AmbiguousReference(choices.sort());
  if (!choices.length) return;
  const original = await readStructureFile({ path: choices[0], root: "workspace", directory });
  return { original: parseCrystal(choices[0], original.content), namedPath: choices[0], energy: null, force: null, converged: null, precomputed: false };
}

export async function loadRelaxationPreview(path: string, hash: string, directory?: string): Promise<RelaxationPreview | undefined> {
  const relative = path.replace(/\\/g, "/");
  if (!/\.cif$/i.test(relative) || relative.includes(":") || relative.split("/").some(part => !part || part === "." || part === "..")) return undefined;
  const receipts = new Set([
    relative.replace(/(?:_relaxed)?\.cif$/i, "_relaxation.json").replace(/(^|\/)relaxed_relaxation\.json$/i, "$1relaxation.json"),
    relative.replace(/[^/]+$/, "relaxation.json"),
  ]);
  const report = /^(.*)\/verified\/structures\/([^/]+)\.cif$/i.exec(relative);
  if (report) {
    const raw = await readReceipt(report[1] + "/relaxed_manifest.json", directory).catch(() => "null");
    const structures = record(JSON.parse(raw))?.structures;
    const rows = Array.isArray(structures) ? structures.map(record).filter((row) => identity(row?.relaxed_structure)?.hash === hash) : [];
    const named = rows.filter((row) => row?.candidate_id === report[2]);
    const matches = named.length ? named : rows;
    const receipt = matches.length === 1 && identity(matches[0]?.relaxation);
    if (receipt) {
      const original = identity(matches[0]?.structure);
      if (globalThis.crypto?.subtle) {
        const rawReceipt = await readReceipt(receipt.path, directory);
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawReceipt));
        if (Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") !== receipt.hash) throw new Error("Changed relaxation receipt");
        return verifiedPair(rawReceipt, hash, directory);
      }
      if (original) return verifiedPair(JSON.stringify({ structure_identity: matches[0]?.relaxed_structure, input_identity: matches[0]?.structure }), hash, directory);
    }
  }
  for (const receipt of receipts) {
    const raw = await readReceipt(receipt, directory).catch(() => null);
    if (raw !== null && identity(record(JSON.parse(raw))?.structure_identity)?.hash === hash) return verifiedPair(raw, hash, directory);
    if (raw !== null && receipt.endsWith("_relaxation.json")) throw new Error("Changed relaxed structure");
  }
  const named = await byName(relative, directory);
  if (named) return named;
  throw new Error("No matching relaxation record");
}
