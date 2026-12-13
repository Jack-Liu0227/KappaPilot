import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCrystal } from "@/lib/crystal";
import * as crystalExport from "@/lib/crystalExport";
import { CrystalView } from "./CrystalView";
import i18n from "@/i18n";

const scene = vi.hoisted(() => {
  const addAtoms = vi.fn();
  const viewer = { addModel: vi.fn(() => ({ addAtoms })), setStyle: vi.fn(), setClickable: vi.fn(),
    setHoverable: vi.fn(), setHoverDuration: vi.fn(), selectedAtoms: vi.fn((): object[] => []), getView: vi.fn(() => [0, 0, 0, 1, 0, 0, 0, 1]), setView: vi.fn(), pngURI: vi.fn(() => "data:image/png;base64,aGVsbG8="),
    addArrow: vi.fn(), addLine: vi.fn(), zoomTo: vi.fn(), zoom: vi.fn(), render: vi.fn(), resize: vi.fn(), clear: vi.fn() };
  return { viewer, addAtoms, createViewer: vi.fn(() => viewer) };
});
vi.mock("3dmol", () => ({ createViewer: scene.createViewer, elementColors: { Jmol: { Si: 0xf0c8a0 } } }));

const POSCAR = "Silicon\n1\n4 0 0\n1 4 0\n0 0 4\nSi\n2\nSelective dynamics\nDirect\n0 0 0 T F T\n0.5 0.5 0.5 F F F\n";
const CIF = "data_test\n_cell_length_a 4\n_cell_length_b 4\n_cell_length_c 4\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\n_space_group_IT_number 1\nloop_\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n_atom_site_occupancy\nSi 0 0 0 0.5\n";

async function editX(value: string) {
  const field = screen.getByLabelText("Coordinate x");
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}
beforeEach(() => {
  scene.viewer.selectedAtoms.mockReturnValue([]);
  scene.viewer.getView.mockReturnValue([0, 0, 0, 1, 0, 0, 0, 1]);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
});
afterEach(async () => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); await i18n.changeLanguage("en"); });

describe("CrystalView", () => {
  it("shows matched before/after data in the same viewer and updates its labels in Chinese", async () => {
    const original = parseCrystal("original.cif", CIF);
    const relaxed = CIF.replace("_cell_length_a 4", "_cell_length_a 5");
    render(<CrystalView filename="relaxed.cif" text={relaxed} relaxation={{ original, energy: [-10, -12], force: [1.2, 0.01], converged: true, precomputed: false }} />);
    await waitFor(() => expect(scene.addAtoms).toHaveBeenCalled());
    await userEvent.click(screen.getByText("Cell, energy and force changes"));
    expect(screen.getByRole("row", { name: "Total energy (eV) -10 -12 -2" })).toBeInTheDocument();
    scene.viewer.selectedAtoms.mockReturnValue([{}]);
    scene.viewer.zoomTo.mockClear();
    await act(async () => { await i18n.changeLanguage("zh-Hans"); });
    await userEvent.click(screen.getByRole("button", { name: "弛豫前" }));
    expect(screen.getByRole("button", { name: "弛豫前" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(scene.viewer.setView).toHaveBeenCalled());
    expect(scene.viewer.zoomTo).not.toHaveBeenCalled();
    expect(screen.getByLabelText("弛豫前 晶体查看器")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "源文件原子表" })).not.toBeInTheDocument();
  });

  it("zooms in on an upward wheel delta and zooms out on the opposite delta", async () => {
    render(<CrystalView filename="cell.cif" text={CIF} />);
    const canvas = screen.getByLabelText("cell.cif crystal viewer");
    await waitFor(() => expect(scene.viewer.zoom).toHaveBeenCalled());
    scene.viewer.zoom.mockClear();
    fireEvent.wheel(canvas, { deltaY: -120 });
    fireEvent.wheel(canvas, { deltaY: 120 });
    fireEvent.wheel(canvas, { deltaY: -120, ctrlKey: true });
    expect(scene.viewer.zoom).toHaveBeenCalledTimes(2);
    expect(scene.viewer.zoom.mock.calls[0][0]).toBeGreaterThan(1);
    expect(scene.viewer.zoom.mock.calls[1][0]).toBeLessThan(1);
  });
  it("previews a primitive cell, selects its own atoms, and restores the unmodified source", async () => {
    const standardize = vi.spyOn(crystalExport, "standardizeCrystal").mockResolvedValue({ ok: true,
      cell: { lattice: { basis: [2, 2, 0, 0, 2, 2, 2, 0, 2] }, positions: [[0, 0, 0]], numbers: [1] }, spaceGroup: "I m -3 m (229)" });
    const onSave = vi.fn(async () => {});
    const unconstrained = "Cell\n1\n4 0 0\n0 4 0\n0 0 4\nSi\n2\nDirect\n0 0 0\n0.5 0.5 0.5\n";
    render(<CrystalView filename="POSCAR" text={unconstrained} onSave={onSave} />);
    await waitFor(() => expect(scene.addAtoms).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: "Primitive cell" }));
    expect(await screen.findByText("Primitive cell · 1 atom · I m -3 m (229)")).toBeInTheDocument();
    await waitFor(() => expect(scene.addAtoms.mock.calls.slice(-1)[0]?.[0]).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Primitive cell" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Save$/ })).toBeDisabled();
    expect(screen.getByLabelText("Vector 1 · x (Å)")).toHaveValue("4");
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(3);
    act(() => scene.viewer.setClickable.mock.calls.slice(-1)[0]?.[2]({ serial: 0, properties: { sourceIndex: 0 } }));
    expect(screen.getByRole("region", { name: "Atom details" })).toHaveTextContent("Preview atom 1 · Si");
    expect(standardize.mock.calls[0][0]).toMatchObject({ kind: "primitive", symprec: 0.001 });
    await userEvent.click(screen.getByRole("button", { name: "Current cell" }));
    await waitFor(() => expect(scene.addAtoms.mock.calls.slice(-1)[0]?.[0]).toHaveLength(2));
    expect(screen.getByRole("button", { name: "Current cell" })).toHaveAttribute("aria-pressed", "true");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("cancels a conversion when restoring the current cell and ignores its late result", async () => {
    let finish: (value: Awaited<ReturnType<typeof crystalExport.standardizeCrystal>>) => void = () => {};
    const standardize = vi.spyOn(crystalExport, "standardizeCrystal").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const text = "Cell\n1\n4 0 0\n0 4 0\n0 0 4\nSi\n1\nDirect\n0 0 0\n";
    render(<CrystalView filename="POSCAR" text={text} />);
    await userEvent.click(screen.getByRole("button", { name: "Primitive cell" }));
    expect(screen.getByText("Converting...")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Current cell" }));
    expect(standardize.mock.calls[0][1].aborted).toBe(true);
    await act(async () => finish({ ok: true, cell: { lattice: { basis: [2, 0, 0, 0, 2, 0, 0, 0, 2] }, positions: [[0, 0, 0]], numbers: [1] }, spaceGroup: "P m -3 m (221)" }));
    expect(screen.getByRole("button", { name: "Current cell" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Converting...")).not.toBeInTheDocument();
  });
  it("is read-only without a host writer while keeping the atom table available", async () => {
    render(<CrystalView filename="POSCAR" text={POSCAR} />);
    expect(screen.getByLabelText("Coordinate x")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Source atom table" })).toBeInTheDocument();
    expect(screen.getByText(/host has not enabled editing/)).toBeInTheDocument();
    await waitFor(() => expect(scene.addAtoms).toHaveBeenCalled());
    expect(scene.viewer.addLine).toHaveBeenCalledTimes(12);
  });
  it("edits a source coordinate and explicitly saves exactly the source atom count", async () => {
    const onSave = vi.fn(async (_text: string) => {});
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={onSave} />);
    await editX("0.25");
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const doc = parseCrystal("POSCAR", onSave.mock.calls[0][0]);
    expect(doc.atoms).toHaveLength(2);
    expect(doc.atoms[0].fractional[0]).toBe(0.25);
    expect(doc.atoms[0].selective).toEqual([true, false, true]);
    expect(await screen.findByText("No unsaved changes")).toBeInTheDocument();
  });
  it("edits POSCAR lattice vectors while keeping fractional source positions fixed", async () => {
    const onSave = vi.fn(async (_text: string) => {});
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText("Vector 1 · x (Å)"), { target: { value: "8" } });
    fireEvent.blur(screen.getByLabelText("Vector 1 · x (Å)"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const doc = parseCrystal("POSCAR", onSave.mock.calls[0][0]);
    expect(doc.lattice[0]).toEqual([8, 0, 0]);
    expect(doc.atoms[1].fractional).toEqual([0.5, 0.5, 0.5]);
  });
  it("edits a simple CIF cell and preserves the supported source site loop", async () => {
    const onSave = vi.fn(async (_text: string) => {});
    render(<CrystalView filename="cell.cif" text={CIF.replace("0 0 0 0.5", "0 0 0 1")} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText("a (Å)"), { target: { value: "7" } });
    fireEvent.blur(screen.getByLabelText("a (Å)"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const doc = parseCrystal("cell.cif", onSave.mock.calls[0][0]);
    expect(doc.lattice[0]).toEqual([7, 0, 0]);
    expect(doc.atoms).toHaveLength(1);
    expect(doc.atoms[0].occupancy).toBe(1);
  });
  it("converts Cartesian input using the actual nonorthogonal lattice", async () => {
    const onSave = vi.fn(async (_text: string) => {});
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={onSave} />);
    await userEvent.selectOptions(screen.getByLabelText("Coordinate input"), "cartesian");
    await editX("2");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const doc = parseCrystal("POSCAR", onSave.mock.calls[0][0]);
    expect(doc.atoms[0].fractional).toEqual([0.5, 0, 0]);
    expect(doc.coordinateMode).toBe("direct");
  });
  it("undoes a coordinate change and resets edits to the current source", async () => {
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={async () => {}} />);
    await editX("0.25");
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByLabelText("Coordinate x")).toHaveValue("0");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await editX("0.4");
    await userEvent.click(screen.getByRole("button", { name: "Reset / reload source" }));
    expect(screen.getByLabelText("Coordinate x")).toHaveValue("0");
    expect(screen.getByText("No unsaved changes")).toBeInTheDocument();
  });
  it("keeps dirty edits after a failed host save and reports the error", async () => {
    const onSave = vi.fn(async () => { throw new Error("Permission denied"); });
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={onSave} />);
    await editX("0.25");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Permission denied");
    expect(screen.getByLabelText("Coordinate x")).toHaveValue("0.25");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });
  it("blocks overwriting an incoming conflict, retains edits, then reloads on reset", async () => {
    const onSave = vi.fn(async () => {});
    const { rerender } = render(<CrystalView filename="POSCAR" text={POSCAR} onSave={onSave} />);
    await editX("0.25");
    const changed = POSCAR.replace("0 0 0 T", "0.75 0 0 T");
    rerender(<CrystalView filename="POSCAR" text={changed} onSave={onSave} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("source changed");
    expect(screen.getByLabelText("Coordinate x")).toHaveValue("0.25");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Reset / reload source" }));
    expect(screen.getByLabelText("Coordinate x")).toHaveValue("0.75");
    expect(onSave).not.toHaveBeenCalled();
  });
  it("also detects conflicts before a focused input has been committed", async () => {
    const { rerender } = render(<CrystalView filename="POSCAR" text={POSCAR} onSave={async () => {}} />);
    fireEvent.change(screen.getByLabelText("Coordinate x"), { target: { value: "0.2" } });
    rerender(<CrystalView filename="POSCAR" text={POSCAR.replace("Silicon", "External edit")} onSave={async () => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("source changed");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });
  it("disables editing while the host is saving", () => {
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={async () => {}} saving />);
    expect(screen.getByLabelText("Coordinate x")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Saving..." })).toBeDisabled();
  });
  it("blocks duplicate writes while an asynchronous save is pending", async () => {
    let finish: () => void = () => {};
    const onSave = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={onSave} />);
    await editX("0.25");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Saving..." })).toBeDisabled();
    expect(screen.getByLabelText("Coordinate x")).toBeDisabled();
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(await screen.findByText("No unsaved changes")).toBeInTheDocument();
  });
  it("keeps a conflict when a different source arrives during an asynchronous save", async () => {
    let finish: () => void = () => {};
    const onSave = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const { rerender } = render(<CrystalView filename="POSCAR" text={POSCAR} onSave={onSave} />);
    await editX("0.25");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    rerender(<CrystalView filename="POSCAR" text={POSCAR.replace("Silicon", "Concurrent change")} onSave={onSave} />);
    await act(async () => { finish(); });
    expect(screen.getByRole("alert")).toHaveTextContent("source changed");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByLabelText("Coordinate x")).toHaveValue("0.25");
  });
  it("paginates source sites without silently dropping atoms", async () => {
    const many = "Sites\n1\n4 0 0\n0 4 0\n0 0 4\nSi\n101\nDirect\n" + Array.from({ length: 101 }, () => "0 0 0").join("\n");
    render(<CrystalView filename="POSCAR" text={many} />);
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(101);
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(2);
    expect(screen.getByText("Source atom 101 · Si")).toBeInTheDocument();
  });
  it("keeps CIFs with partial occupancy read-only even with a writer", async () => {
    const onSave = vi.fn(async () => {});
    render(<CrystalView filename="sample.cif" text={CIF} onSave={onSave} />);
    expect(screen.getByText(/partial or zero occupancy/)).toBeInTheDocument();
    expect(screen.getByLabelText("Coordinate x")).toBeDisabled();
    expect(screen.getByLabelText("a (Å)")).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(scene.addAtoms).toHaveBeenCalled());
  });
  it("maps a clicked periodic image back to its source atom", async () => {
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={async () => {}} />);
    await waitFor(() => expect(scene.addAtoms).toHaveBeenCalled());
    await userEvent.selectOptions(screen.getByLabelText("Display cells"), "2");
    await waitFor(() => expect(scene.addAtoms.mock.calls.slice(-1)[0]?.[0]).toHaveLength(16));
    const atoms: unknown = scene.addAtoms.mock.calls.slice(-1)[0]?.[0];
    expect(atoms).toEqual(expect.arrayContaining([expect.objectContaining({ properties: { sourceIndex: 1 } })]));
    const callback: (atom: { properties: { sourceIndex: number } }) => void = scene.viewer.setClickable.mock.calls.slice(-1)[0]?.[2];
    fireEvent.click(screen.getByRole("button", { name: "1" }));
    // 3Dmol's callback is the GPU boundary. The editor itself is exercised directly.
    act(() => callback({ properties: { sourceIndex: 1 } }));
    expect(screen.getByText("Source atom 2 · Si")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getByRole("button", { name: "2" })).toHaveAttribute("aria-pressed", "true");
  });
  it("shows periodic coordinates on hover and toggles sticks without rebuilding the scene", async () => {
    render(<CrystalView filename="POSCAR" text={POSCAR} />);
    await waitFor(() => expect(scene.viewer.setHoverable).toHaveBeenCalled());
    await userEvent.selectOptions(screen.getByLabelText("Display cells"), "2");
    await waitFor(() => expect(scene.addAtoms.mock.calls.slice(-1)[0]?.[0]).toHaveLength(16));
    expect(scene.viewer.addLine.mock.calls.some(([line]) => line.end.x === 10)).toBe(true);
    const [, , hover, unhover] = scene.viewer.setHoverable.mock.calls.slice(-1)[0];
    act(() => hover({ serial: 15 }));
    const card = screen.getByRole("tooltip");
    expect(card).toHaveTextContent("Fractional · 1.5, 1.5, 1.5");
    expect(card).toHaveTextContent("Cartesian · 7.5, 6, 6 Å");
    expect(card).toHaveTextContent("Cell offset · 1, 1, 1");
    expect(within(screen.getByRole("table")).getByRole("button", { name: "1" })).toHaveAttribute("aria-pressed", "true");
    act(() => unhover());
    const builds = scene.addAtoms.mock.calls.length;
    await userEvent.selectOptions(screen.getByLabelText("Display style"), "atoms");
    expect(scene.viewer.setStyle.mock.calls.slice(-1)[0]?.[1]).not.toHaveProperty("stick");
    expect(scene.addAtoms).toHaveBeenCalledTimes(builds);
  });
  it("refits periodic copies while preserving rotation and retains the camera during coordinate edits", async () => {
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={async () => {}} />);
    await waitFor(() => expect(scene.addAtoms).toHaveBeenCalled());
    const view = [1, 2, 3, 4, 5, 6, 7, 8];
    scene.viewer.selectedAtoms.mockReturnValue([{}]);
    scene.viewer.getView.mockReturnValue(view);
    const initialZooms = scene.viewer.zoomTo.mock.calls.length;
    await userEvent.selectOptions(screen.getByLabelText("Display cells"), "2");
    await waitFor(() => expect(scene.addAtoms.mock.calls.slice(-1)[0]?.[0]).toHaveLength(16));
    expect(scene.viewer.setView).toHaveBeenCalledWith(view);
    expect(scene.viewer.zoomTo).toHaveBeenCalledTimes(initialZooms + 1);
    const zooms = scene.viewer.zoomTo.mock.calls.length;
    await editX("0.25");
    await waitFor(() => expect(scene.addAtoms.mock.calls.slice(-1)[0]?.[0]?.[0].x).toBe(1));
    expect(scene.viewer.setView).toHaveBeenLastCalledWith(view);
    expect(scene.viewer.zoomTo).toHaveBeenCalledTimes(zooms);
    await userEvent.click(screen.getByRole("button", { name: "Fit structure" }));
    expect(scene.viewer.zoomTo).toHaveBeenCalledTimes(zooms + 1);
  });

  it("pins clicked image details for touch users and selects the source row", async () => {
    render(<CrystalView filename="POSCAR" text={POSCAR} />);
    await waitFor(() => expect(scene.viewer.setClickable).toHaveBeenCalled());
    const click = scene.viewer.setClickable.mock.calls.slice(-1)[0][2];
    act(() => click({ serial: 1, properties: { sourceIndex: 1 } }));
    const details = screen.getByRole("region", { name: "Atom details" });
    expect(details).toHaveTextContent("Source atom 2 · Si");
    expect(details).toHaveTextContent("Cartesian · 2.5, 2, 2 Å");
    expect(within(screen.getByRole("table")).getByRole("button", { name: "2" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(details).getByRole("button", { name: "Close atom details" }));
    expect(screen.queryByRole("region", { name: "Atom details" })).not.toBeInTheDocument();
  });

  it("downloads a PNG and reports an invalid image without modifying the structure", async () => {
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const onSave = vi.fn(async () => {});
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={onSave} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Save PNG" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Save PNG" }));
    expect(download).toHaveBeenCalledTimes(1);
    const link = download.mock.instances[0];
    expect(link).toBeInstanceOf(HTMLAnchorElement);
    if (!(link instanceof HTMLAnchorElement)) throw new Error("Expected a PNG download link");
    expect(link.download).toBe("POSCAR.png");
    expect(link.href).toMatch(/^data:image\/png/);
    scene.viewer.pngURI.mockReturnValueOnce("data:text/plain,bad");
    await userEvent.click(screen.getByRole("button", { name: "Save PNG" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not export the preview image.");
    expect(download).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("returns to the complete single cell when boundary neighbors exceed the display cap", async () => {
    const sites = Array.from({ length: 1500 }, (_, i) => `Si${i} Si ${i / 1500} 0 0 1`).join("\n");
    const text = CIF.replace("_atom_site_type_symbol", "_atom_site_label\n_atom_site_type_symbol")
      .replace("Si 0 0 0 0.5", sites)
      + "loop_\n_geom_bond_atom_site_label_1\n_geom_bond_atom_site_label_2\n_geom_bond_site_symmetry_2\nSi0 Si1 1_655\n";
    render(<CrystalView filename="large.cif" text={text} />);
    await waitFor(() => expect(scene.addAtoms).toHaveBeenCalled());
    await userEvent.selectOptions(screen.getByLabelText("Display cells"), "2");
    await waitFor(() => expect(scene.addAtoms.mock.calls.slice(-1)[0]?.[0]).toHaveLength(12_000));
    await userEvent.click(screen.getByLabelText("Boundary neighbors"));
    await waitFor(() => expect(scene.addAtoms.mock.calls.slice(-1)[0]?.[0]).toHaveLength(1500));
    expect(screen.getByLabelText("Display cells")).toHaveValue("1");
    expect(screen.getByLabelText("Boundary neighbors")).not.toBeChecked();
    expect(screen.getByText(/Showing the complete single cell/)).toBeInTheDocument();
  });

  it("keeps table editing available without WebGL", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={async () => {}} />);
    expect(await screen.findByText(/3D preview needs WebGL/)).toBeInTheDocument();
    expect(screen.getByLabelText("Coordinate x")).toBeEnabled();
    expect(scene.createViewer).not.toHaveBeenCalled();
  });
  it("rejects blank numeric input without changing the source model", async () => {
    render(<CrystalView filename="POSCAR" text={POSCAR} onSave={async () => {}} />);
    await editX("");
    expect(screen.getByRole("alert")).toHaveTextContent("finite numeric");
    expect(screen.getByLabelText("Coordinate x")).toHaveValue("0");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });
  it("reports malformed input without invoking the renderer", () => {
    render(<CrystalView filename="POSCAR" text="not a crystal" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid or unsupported POSCAR");
    expect(scene.createViewer).not.toHaveBeenCalled();
  });
});
