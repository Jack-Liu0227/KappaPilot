import type { MoyoCell } from "@spglib/moyo-wasm";
import { BRAND_NAME } from "@ai4s/shared";
import { CRYSTAL_LIMITS, cellFromLattice, validateLattice, type CrystalDocument, type Lattice } from "./crystal";
import { crystalRenderBasis } from "./crystalScene";

export type CrystalCellKind = "current" | "conventional" | "primitive";
export type CrystalExportFormat = "cif" | "poscar";

export function crystalConversionIssue(doc: CrystalDocument): "occupancy" | "symmetry" | "metadata" | null {
  if (doc.warnings.includes("unknownOccupancy") || doc.atoms.some((atom) => atom.occupancy !== null && atom.occupancy !== 1)) return "occupancy";
  if (doc.warnings.includes("multipleBlocks") || doc.warnings.includes("poscarTail") ||
    doc.atoms.some((atom) => atom.selective?.some((flag) => !flag))) return "metadata";
  if (!crystalRenderBasis(doc).canExpand) return "symmetry";
  return null;
}

/** Symmetry-expanded source cell, never the display's periodic or boundary copies. */
export function crystalExportInput(doc: CrystalDocument): { cell: MoyoCell; species: string[] } {
  if (crystalConversionIssue(doc)) throw new Error("Incomplete or unsupported crystal model");
  const species = [...new Set(doc.atoms.map((atom) => atom.element))];
  const sites = crystalRenderBasis(doc).sites;
  const [a, b, c] = doc.lattice;
  return { species, cell: {
    lattice: { basis: [a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]] },
    positions: sites.map(({ fractional: [x, y, z] }) => [x, y, z]),
    // Moyo treats numbers as species identifiers, so each element gets a unique positive ID.
    numbers: sites.map(({ sourceIndex }) => species.indexOf(doc.atoms[sourceIndex].element) + 1),
  } };
}

const number = (value: number) => Number(value.toPrecision(13)).toString();

/** Write a new geometry-only file. CIF uses explicit sites in P1, not inferred asymmetric sites. */
export function serializeCrystalExport(cell: MoyoCell, species: readonly string[], format: CrystalExportFormat): string {
  const b = cell.lattice.basis;
  const lattice: Lattice = [[b[0], b[1], b[2]], [b[3], b[4], b[5]], [b[6], b[7], b[8]]];
  validateLattice(lattice);
  if (!cell.positions.length || cell.positions.length > CRYSTAL_LIMITS.displayAtoms || cell.positions.length !== cell.numbers.length ||
    cell.positions.some((p) => p.some((v) => !Number.isFinite(v))) ||
    cell.numbers.some((n) => !Number.isInteger(n) || !species[n - 1])) throw new Error("Invalid converted crystal");
  const positions = cell.positions.map((p) => p.map((v) => number(v - Math.floor(v))));
  if (format === "poscar") {
    const present = species.map((element, i) => ({ element, indexes: cell.numbers.flatMap((n, j) => n === i + 1 ? [j] : []) })).filter(({ indexes }) => indexes.length);
    return [`${BRAND_NAME} crystal export`, "1", ...lattice.map((v) => v.map(number).join(" ")),
      present.map(({ element }) => element).join(" "), present.map(({ indexes }) => indexes.length).join(" "), "Direct",
      ...present.flatMap(({ indexes }) => indexes.map((i) => positions[i].join(" "))), ""].join("\n");
  }
  const tags = ["length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma"];
  return ["data_kappapilot", ...cellFromLattice(lattice).map((v, i) => `_cell_${tags[i]} ${number(v)}`),
    "_space_group_IT_number 1", "_space_group_name_H-M_alt 'P 1'", "loop_", "_space_group_symop_operation_xyz", "'x,y,z'",
    "loop_", "_atom_site_label", "_atom_site_type_symbol", "_atom_site_fract_x", "_atom_site_fract_y", "_atom_site_fract_z", "_atom_site_occupancy",
    ...positions.map((p, i) => `${species[cell.numbers[i] - 1]}${i + 1} ${species[cell.numbers[i] - 1]} ${p.join(" ")} 1`), ""].join("\n");
}

export interface CrystalStandardizeRequest { cell: MoyoCell; kind: Exclude<CrystalCellKind, "current">; symprec: number }
export type CrystalStandardizeResponse = { ok: true; cell: MoyoCell; spaceGroup: string } | { ok: false; error: string };

export function standardizeCrystal(request: CrystalStandardizeRequest, signal: AbortSignal): Promise<Extract<CrystalStandardizeResponse, { ok: true }>> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error("Conversion cancelled")); return; }
    const worker = new Worker(new URL("./crystalStandardize.worker.ts", import.meta.url), { type: "module" });
    const finish = () => { clearTimeout(timeout); signal.removeEventListener("abort", abort); worker.terminate(); };
    const abort = () => { finish(); reject(new Error("Conversion cancelled")); };
    const timeout = setTimeout(() => { finish(); reject(new Error("Symmetry analysis timed out")); }, 30_000);
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = (event: MessageEvent<CrystalStandardizeResponse>) => {
      finish();
      if (event.data.ok) resolve(event.data);
      else reject(new Error(event.data.error));
    };
    worker.onerror = () => { finish(); reject(new Error("Could not load the local symmetry engine")); };
    worker.postMessage(request);
  });
}
