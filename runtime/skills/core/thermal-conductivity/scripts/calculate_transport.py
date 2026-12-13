"""Calculate lattice conductivity with MatterSim and Phono3py finite displacements."""
import hashlib
from importlib.metadata import version
import math
from pathlib import Path
import sys

from common import execute, file_identity, output_parser, workspace_path, write_csv, write_json

sys.path.append(str(Path(__file__).resolve().parents[2] / "structure-optimization" / "scripts"))
from matter_model import arguments, calculator, read_cif


def displacement_forces(atoms, potential, cell_repeats, amplitude):
    import numpy as np
    from ase import Atoms
    from phono3py import Phono3py
    from phonopy.structure.atoms import PhonopyAtoms

    unit_cell = PhonopyAtoms(symbols=atoms.get_chemical_symbols(), cell=atoms.cell.array,
                             scaled_positions=atoms.get_scaled_positions(), masses=atoms.get_masses())
    phonon = Phono3py(unit_cell, np.diag(cell_repeats), primitive_matrix="auto", log_level=0)
    phonon.generate_displacements(distance=amplitude)
    forces = []
    for displaced in phonon.supercells_with_displacements:
        if displaced is None:
            forces.append(np.zeros((len(phonon.supercell), 3)))
            continue
        structure = Atoms(symbols=displaced.symbols, cell=displaced.cell, pbc=True,
                          scaled_positions=displaced.scaled_positions)
        structure.calc = potential
        result = structure.get_forces()
        if not np.isfinite(result).all():
            raise ValueError("MatterSim returned nonfinite displacement forces")
        forces.append(result - result.mean(axis=0))
    if not forces:
        raise ValueError("Phono3py generated no finite displacements")
    return unit_cell, forces


def solve_with_forces(unit_cell, forces, cell_repeats, mesh, amplitude, temperature, force_constants=None):
    import numpy as np
    from phono3py import Phono3py

    phonon = Phono3py(unit_cell, np.diag(cell_repeats), primitive_matrix="auto", log_level=0)
    phonon.generate_displacements(distance=amplitude)
    phonon.forces = forces
    phonon.produce_fc3(symmetrize_fc3r=True, is_compact_fc=True)
    phonon.produce_fc2(symmetrize_fc2=True, is_compact_fc=True)
    tensor, minimum = conductivity(phonon, mesh, temperature)
    if force_constants is not None:
        force_constants.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(force_constants, fc2=phonon.fc2, fc3=phonon.fc3)
    return {"supercell": list(cell_repeats), "mesh": list(mesh), "displacements": len(forces),
            "conductivity_tensor_W_mK": tensor.tolist(),
            "thermal_conductivity_W_mK": float(tensor[:3].mean()), "min_frequency_THz": minimum,
            "fc2_sha256": hashlib.sha256(phonon.fc2.tobytes()).hexdigest(),
            "fc3_sha256": hashlib.sha256(phonon.fc3.tobytes()).hexdigest(),
            "force_constants": file_identity(force_constants) if force_constants is not None else None}


class SoftModes(ValueError):
    def __init__(self, minimum):
        super().__init__(f"Imaginary phonon modes on the BTE mesh: {minimum:.6g} THz")
        self.minimum = minimum


def conductivity(phonon, mesh, temperature):
    import numpy as np

    phonon.mesh_numbers = mesh
    phonon.init_phph_interaction()
    phonon.run_phonon_solver()
    frequencies, _, _ = phonon.get_phonon_data()
    if not np.isfinite(frequencies).all():
        raise ValueError("Nonfinite phonon frequencies on the BTE mesh")
    minimum = float(np.min(frequencies))
    if minimum < -0.05:
        raise SoftModes(minimum)
    phonon.run_thermal_conductivity(temperatures=[temperature], is_LBTE=False)
    tensor = np.asarray(phonon.thermal_conductivity.kappa).reshape(-1, 6)[0]
    if not np.isfinite(tensor).all() or (tensor[:3] <= 0).any():
        raise ValueError("Phono3py conductivity tensor is nonfinite or nonpositive")
    return tensor, minimum


def solve_imported(atoms, paths, temperature):
    import h5py
    import numpy as np
    import phono3py

    settings, fc2, fc3 = (workspace_path(path) for path in paths)
    for path, datasets in ((fc2, ("force_constants", "p2s_map", "physical_unit")),
                           (fc3, ("fc3", "p2s_map", "fc3_nonzero_indices"))):
        with h5py.File(path, "r") as handle:
            for name in datasets:
                link = handle.get(name, getlink=True)
                if link is None:
                    continue
                if not isinstance(link, h5py.HardLink):
                    raise ValueError("Imported force constant datasets must be stored in the supplied HDF5 file")
                data = handle[name]
                if not isinstance(data, h5py.Dataset) or data.is_virtual or data.external:
                    raise ValueError("Imported force constant datasets must be stored in the supplied HDF5 file")
    phonon = phono3py.load(settings, fc2_filename=fc2, fc3_filename=fc3, produce_fc=False, is_nac=False, symmetrize_fc=False)
    cell = phonon.unitcell
    # CIF stores lengths and angles. ASE can reconstruct the same lattice in
    # a different Cartesian frame from the Phono3py YAML.
    rotation = np.linalg.solve(cell.cell, atoms.cell.array)
    if (list(cell.symbols) != atoms.get_chemical_symbols()
            or not np.allclose(rotation.T @ rotation, np.eye(3), rtol=0, atol=1e-5)):
        raise ValueError("Phono3py YAML unit cell and atom order must match the input CIF")
    difference = cell.scaled_positions - atoms.get_scaled_positions()
    if not np.allclose(difference - np.round(difference), 0, rtol=0, atol=1e-5):
        raise ValueError("Phono3py YAML atomic positions must match the input CIF")
    if phonon.fc2 is None or phonon.fc3 is None or not np.isfinite(phonon.fc2).all() or not np.isfinite(phonon.fc3).all():
        raise ValueError("Expected finite Phono3py fc2 and fc3 arrays compatible with the YAML")
    rows = []
    for mesh in ((9, 9, 9), (13, 13, 13)):
        tensor, minimum = conductivity(phonon, mesh, temperature)
        xx, yy, zz, yz, xz, xy = tensor
        matrix = np.array([[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]])
        rotated = rotation.T @ matrix @ rotation
        tensor = rotated[(0, 1, 2, 1, 0, 0), (0, 1, 2, 2, 2, 1)]
        rows.append({"supercell": phonon.supercell_matrix.tolist(), "mesh": list(mesh), "displacements": None,
                     "conductivity_tensor_W_mK": tensor.tolist(), "min_frequency_THz": minimum,
                     "thermal_conductivity_W_mK": float(tensor[:3].mean())})
    return rows


def solve(atoms, potential, cell_repeats, mesh, amplitude, temperature, force_constants=None):
    unit_cell, forces = displacement_forces(atoms, potential, cell_repeats, amplitude)
    return solve_with_forces(unit_cell, forces, cell_repeats, mesh, amplitude, temperature, force_constants)


def export_summary(result, out_dir):
    import matplotlib
    matplotlib.use("Agg")
    from matplotlib import pyplot as plt

    rows = []
    for stage, item in zip(("coarse_mesh", "refined_mesh", "refined_supercell"), result["calculations"]):
        t = item["conductivity_tensor_W_mK"]
        rows.append({
            "stage": stage,
            "supercell": "x".join(map(str, item["supercell"])) if isinstance(item["supercell"][0], int) else str(item["supercell"]),
            "mesh": "x".join(map(str, item["mesh"])),
            "displacements": item["displacements"],
            "temperature_K": result["temperature_K"],
            "kappa_xx_W_mK": t[0],
            "kappa_yy_W_mK": t[1],
            "kappa_zz_W_mK": t[2],
            "thermal_conductivity_W_mK": item["thermal_conductivity_W_mK"],
            "converged": result["converged"],
        })
    csv_path = write_csv(out_dir / "transport_summary.csv", rows)

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(8.8, 3.6))
    labels = [f"{r['supercell']}\n({r['mesh']})" for r in rows]
    means = [r["thermal_conductivity_W_mK"] for r in rows]
    ax1.bar(labels, means, color=["#64748b", "#3b82f6", "#0f766e"], width=0.55)
    ax1.set_ylabel("Lattice conductivity (W/(m K))")
    ax1.set_title(f"Convergence at {result['temperature_K']:g} K ({result['convergence_status']})")
    ax1.grid(axis="y", linestyle="--", alpha=0.35)

    final_t = result["calculations"][-1]["conductivity_tensor_W_mK"]
    comp_labels = ["xx", "yy", "zz", "Mean"]
    comp_values = [final_t[0], final_t[1], final_t[2], result["thermal_conductivity_W_mK"]]
    ax2.bar(comp_labels, comp_values, color=["#1d4ed8", "#0284c7", "#0d9488", "#111827"], width=0.55)
    ax2.set_ylabel("Conductivity (W/(m K))")
    ax2.set_title("Directional tensor & isotropic mean")
    ax2.grid(axis="y", linestyle="--", alpha=0.35)

    fig.tight_layout()
    plot_path = out_dir / "transport_summary.png"
    fig.savefig(plot_path, dpi=160, bbox_inches="tight")
    plt.close(fig)
    return file_identity(csv_path), file_identity(plot_path)


def run():
    parser = output_parser(__doc__)
    arguments(parser)
    parser.add_argument("--temperature", type=float, required=True)
    parser.add_argument("--force-constants", type=Path, nargs=3, metavar=("PHONO3PY_YAML", "FC2_HDF5", "FC3_HDF5"))
    args = parser.parse_args()
    if not math.isfinite(args.temperature) or args.temperature <= 0:
        raise ValueError("Transport temperature must be finite and positive")
    identity = file_identity(args.input)
    atoms = read_cif(args.input)
    if args.force_constants:
        provenance = [file_identity(path) for path in args.force_constants]
        try:
            calculations = solve_imported(atoms, args.force_constants, args.temperature)
        except SoftModes as error:
            return blocked(args, identity, error)
        if file_identity(args.input) != identity or [file_identity(path) for path in args.force_constants] != provenance:
            raise ValueError("Transport inputs changed during execution")
        value = calculations[-1]["thermal_conductivity_W_mK"]
        mesh_difference = abs(value - calculations[0]["thermal_conductivity_W_mK"]) / value
        return finish(args, identity, calculations, mesh_difference, None, {
            "force_source": "imported_force_constants", "inputs": dict(zip(("phono3py_yaml", "fc2", "fc3"), provenance)),
        })
    potential = calculator(args.model_path, args.device)
    try:
        unit_cell_222, forces_222 = displacement_forces(atoms, potential, (2, 2, 2), 0.03)
        coarse = solve_with_forces(unit_cell_222, forces_222, (2, 2, 2), (9, 9, 9), 0.03, args.temperature)
        refined_mesh = solve_with_forces(unit_cell_222, forces_222, (2, 2, 2), (13, 13, 13), 0.03, args.temperature)
        refined_cell = solve(atoms, potential, (3, 3, 3), (13, 13, 13), 0.03, args.temperature,
                             args.out_dir / "force_constants.npz")
    except SoftModes as error:
        return blocked(args, identity, error)
    value = refined_cell["thermal_conductivity_W_mK"]
    mesh_difference = abs(refined_mesh["thermal_conductivity_W_mK"] - coarse["thermal_conductivity_W_mK"]) / value
    cell_difference = abs(value - refined_mesh["thermal_conductivity_W_mK"]) / value
    if file_identity(args.input) != identity:
        raise ValueError("Transport input changed during execution")
    with args.model_path.open("rb") as stream:
        model_hash = hashlib.file_digest(stream, "sha256").hexdigest()
    return finish(args, identity, [coarse, refined_mesh, refined_cell], mesh_difference, cell_difference, {
        "force_source": "mattersim", "model_sha256": model_hash,
    })


def blocked(args, identity, error):
    result = {"schema_version": 1, "status": "blocked", "reason": "imaginary_modes", "input_identity": identity,
              "min_frequency_THz": error.minimum, "temperature_K": args.temperature}
    write_json(args.out_dir / "transport.json", result)
    return {**result, "status": "partial"}


def finish(args, identity, calculations, mesh_difference, cell_difference, provenance):
    converged = cell_difference is not None and max(mesh_difference, cell_difference) <= 0.1
    convergence = "converged" if converged else "supercell_unverified" if cell_difference is None and mesh_difference <= 0.1 else "not_converged"
    software = {"phono3py": version("phono3py"), "phonopy": version("phonopy")}
    if provenance["force_source"] == "mattersim":
        software["mattersim"] = version("mattersim")
    result = {"schema_version": 1, "status": "completed", "converged": converged, **provenance,
              "convergence_status": convergence,
              "temperature_K": args.temperature, "unit": "W/(m K)", "input_identity": identity,
              "method": "phono3py_rta", "software": software,
              "thermal_conductivity_W_mK": calculations[-1]["thermal_conductivity_W_mK"],
              "tensor_order": ["xx", "yy", "zz", "yz", "xz", "xy"],
              "mesh_relative_difference": mesh_difference, "supercell_relative_difference": cell_difference,
              "convergence_tolerance": 0.1, "calculations": calculations}
    summary_csv, summary_plot = export_summary(result, args.out_dir)
    result["summary_csv"] = summary_csv
    result["summary_plot"] = summary_plot
    result["transport"] = file_identity(write_json(args.out_dir / "transport.json", result))
    return result


if __name__ == "__main__":
    raise SystemExit(execute(run))
