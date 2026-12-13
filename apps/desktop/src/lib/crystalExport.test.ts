// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { analyze_cell, initSync } from "@spglib/moyo-wasm";
import { crystalVolume, fractionalToCartesian, parseCrystal } from "./crystal";
import { crystalConversionIssue, crystalExportInput, serializeCrystalExport } from "./crystalExport";

const SILICON = "Silicon\n1\n5.43 0 0\n0 5.43 0\n0 0 5.43\nSi\n8\nDirect\n0 0 0\n0 0.5 0.5\n0.5 0 0.5\n0.5 0.5 0\n0.25 0.25 0.25\n0.25 0.75 0.75\n0.75 0.25 0.75\n0.75 0.75 0.25\n";
const BCC = "data_bcc\n_cell_length_a 3\n_cell_length_b 3\n_cell_length_c 3\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\n_space_group_IT_number 229\nloop_\n_space_group_symop_operation_xyz\n'x,y,z'\n'x+1/2,y+1/2,z+1/2'\nloop_\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n_atom_site_occupancy\nFe 0 0 0 1\n";

beforeAll(() => {
  const require = createRequire(import.meta.url);
  const bytes = readFileSync(join(dirname(require.resolve("@spglib/moyo-wasm")), "moyo_wasm_bg.wasm"));
  initSync({ module: bytes });
});

describe("crystal conversion with the bundled symmetry engine", () => {
  it("reduces diamond silicon to two sites and restores eight conventional sites", () => {
    const source = parseCrystal("POSCAR", SILICON);
    const { cell, species } = crystalExportInput(source);
    const result = analyze_cell(JSON.stringify(cell), 0.001, "Standard");
    expect(result.number).toBe(227);
    expect(result.prim_std_cell.positions).toHaveLength(2);
    const primitive = parseCrystal("primitive.vasp", serializeCrystalExport(result.prim_std_cell, species, "poscar"));
    expect(crystalVolume(primitive.lattice)).toBeCloseTo(crystalVolume(source.lattice) / 4, 8);
    const restored = analyze_cell(JSON.stringify(crystalExportInput(primitive).cell), 0.001, "Standard");
    const conventional = parseCrystal("conventional.cif", serializeCrystalExport(restored.std_cell, species, "cif"));
    expect(conventional.atoms).toHaveLength(8);
    expect(crystalVolume(conventional.lattice)).toBeCloseTo(160.103007, 7);
    expect(conventional.atoms.every((atom) => atom.element === "Si" && atom.occupancy === 1)).toBe(true);
  });

  it("expands explicit CIF symmetry before primitive reduction and exports explicit P1 sites", () => {
    const doc = parseCrystal("bcc.cif", BCC);
    expect(doc.atoms).toHaveLength(1);
    const { cell, species } = crystalExportInput(doc);
    expect(cell.positions).toHaveLength(2);
    const result = analyze_cell(JSON.stringify(cell), 0.001, "Standard");
    expect(result.number).toBe(229);
    expect(result.prim_std_cell.positions).toHaveLength(1);
    const current = parseCrystal("current.cif", serializeCrystalExport(cell, species, "cif"));
    expect(current.atoms).toHaveLength(2);
    expect(current.symmetry).toEqual([{ id: "1", expression: "x,y,z" }]);
  });

  it("retains chemical identities when a two-species cubic cell becomes primitive", () => {
    const salt = parseCrystal("POSCAR", "CsCl\n1\n4 0 0\n0 4 0\n0 0 4\nCs Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n");
    const { cell, species } = crystalExportInput(salt);
    const result = analyze_cell(JSON.stringify(cell), 0.001, "Standard");
    expect(result.number).toBe(221);
    for (const format of ["cif", "poscar"] as const) {
      const doc = parseCrystal(format === "cif" ? "salt.cif" : "POSCAR", serializeCrystalExport(result.prim_std_cell, species, format));
      expect(doc.atoms.map((atom) => atom.element).sort()).toEqual(["Cl", "Cs"]);
      expect(crystalVolume(doc.lattice)).toBeCloseTo(64, 8);
    }
  });

  it("preserves a skewed cell metric and fractional sites across CIF and POSCAR exports", () => {
    const source = parseCrystal("POSCAR", "Skewed\n1\n3 1 0\n0 4 1\n1 0 5\nO Si\n1 1\nDirect\n0.1 0.2 0.3\n0.6 0.7 0.8\n");
    const { cell, species } = crystalExportInput(source);
    for (const format of ["cif", "poscar"] as const) {
      const converted = parseCrystal(format === "cif" ? "skewed.cif" : "POSCAR", serializeCrystalExport(cell, species, format));
      expect(crystalVolume(converted.lattice)).toBeCloseTo(61, 8);
      expect(converted.atoms.map((atom) => atom.fractional)).toEqual([[0.1, 0.2, 0.3], [0.6, 0.7, 0.8]]);
      const distance = (doc: typeof source) => Math.hypot(...fractionalToCartesian([0.5, 0.5, 0.5], doc.lattice));
      expect(distance(converted)).toBeCloseTo(distance(source), 9);
    }
  });

  it("blocks incomplete symmetry, partial occupancy and constrained sites", () => {
    expect(crystalConversionIssue(parseCrystal("bcc.cif", BCC.replace("Fe 0 0 0 1", "Fe 0 0 0 0.5")))).toBe("occupancy");
    expect(crystalConversionIssue(parseCrystal("bcc.cif", BCC.replace("'x,y,z'\n'x+1/2,y+1/2,z+1/2'", "'x,y,z'\n'unsupported'")))).toBe("symmetry");
    const constrained = parseCrystal("POSCAR", SILICON.replace("Direct", "Selective dynamics\nDirect").replaceAll(/^(0.*)$/gm, "$1 F F F"));
    expect(crystalConversionIssue(constrained)).toBe("metadata");
    expect(() => crystalExportInput(constrained)).toThrow("unsupported crystal model");
  });
});
