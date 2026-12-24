import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadRelaxationPreview } from "./relaxationPreview";

const host = vi.hoisted(() => ({ ticket: vi.fn(), structure: vi.fn(), list: vi.fn(), walk: vi.fn() }));
vi.mock("@/components/thread/references", () => ({ walkWorkspace: host.walk }));
vi.mock("./artifactFile", () => ({ previewUrl: host.ticket, listDir: host.list }));
vi.mock("./webMode", () => ({ isGatewayWeb: true }));
vi.mock("./structureFile", () => ({ readStructureFile: host.structure }));

const base = "results/thermal-conductivity/run-one";
const path = base + "/verified/structures/candidate.cif";
const final = { path: base + "/round-1/relaxed.cif", sha256: "a".repeat(64) };
const original = { path: "structures/input.cif", sha256: "b".repeat(64) };
const receipt = { input_identity: original, structure_identity: final, converged: true, initial_energy_eV: -1, final_energy_eV: -2 };
const record = JSON.stringify(receipt);
const ref = { path: base + "/round-1/relaxation.json", sha256: createHash("sha256").update(record).digest("hex") };
const candidate = { candidate_id: "candidate", relaxed_structure: final, relaxation: ref, structure: original };
const cif = "data_Si\n_cell_length_a 4\n_cell_length_b 4\n_cell_length_c 4\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\nloop_\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\nSi 0 0 0\n";
const files = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("crypto", webcrypto);
  files.clear(); files.set(base + "/relaxed_manifest.json", JSON.stringify({ structures: [candidate] })); files.set(ref.path, record);
  host.ticket.mockImplementation(async (requested) => files.has(requested) ? requested : null);
  vi.stubGlobal("fetch", vi.fn(async (requested) => new Response(files.get(requested))));
  host.structure.mockResolvedValue({ hash: original.sha256, content: cif });
  host.list.mockResolvedValue([]);
  host.walk.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllGlobals());

it.each([["structures/Cmcm_relaxed.cif", "structures/Cmcm.cif"], ["run/relaxed.cif", "run/original.cif"], ["out/relaxed-Cmcm.cif", "out/Cmcm_initial.cif"]])("compares %s with its unique sibling without inventing a calculation receipt", async (relaxed, namedPath) => {
  host.list.mockResolvedValue([{ path: namedPath, isDir: false }]);
  const result = await loadRelaxationPreview(relaxed, final.sha256, "/owner");
  expect(result).toMatchObject({ namedPath, energy: null, force: null, converged: null });
  expect(host.structure).toHaveBeenCalledExactlyOnceWith({ path: namedPath, root: "workspace", directory: "/owner" });
  expect(host.walk).not.toHaveBeenCalled();
});

it("does not choose between ambiguous workspace names or search globally for a generic relaxed.cif", async () => {
  host.walk.mockResolvedValue(["inputs/cmcm.cif", "archive/cmcm_initial.cif"]);
  await expect(loadRelaxationPreview("run/cmcm_relaxed.cif", final.sha256, "/owner")).rejects.toMatchObject({ paths: ["archive/cmcm_initial.cif", "inputs/cmcm.cif"] });
  expect(host.structure).not.toHaveBeenCalled();
  host.walk.mockClear();
  await expect(loadRelaxationPreview("run/relaxed.cif", final.sha256, "/owner")).rejects.toThrow();
  expect(host.walk).not.toHaveBeenCalled();
});

it("opens a report-exported CIF using only its run manifest and the two pinned structures", async () => {
  const result = await loadRelaxationPreview(path, final.sha256, "/owner");
  expect(result?.energy).toEqual([-1, -2]);
  expect(host.ticket.mock.calls).toEqual([base + "/relaxed_manifest.json", ref.path].map(file => [file, "workspace", "/owner", { exact: true }]));
  expect(host.structure).toHaveBeenCalledExactlyOnceWith({ path: original.path, directory: "/owner", root: "workspace" });
});

it("refuses a changed receipt, a changed original and an ambiguous report copy", async () => {
  files.set(ref.path, JSON.stringify({ ...receipt, final_energy_eV: -99 }));
  await expect(loadRelaxationPreview(path, final.sha256, "/owner")).rejects.toThrow();
  expect(host.structure).not.toHaveBeenCalled();
  files.set(ref.path, record);
  host.structure.mockResolvedValue({ hash: final.sha256, content: cif });
  await expect(loadRelaxationPreview(path, final.sha256, "/owner")).rejects.toThrow();
  files.set(base + "/relaxed_manifest.json", JSON.stringify({ structures: [candidate, { ...candidate, candidate_id: "other" }] }));
  await expect(loadRelaxationPreview(base + "/verified/structures/renamed.cif", final.sha256, "/owner")).rejects.toThrow();
});
