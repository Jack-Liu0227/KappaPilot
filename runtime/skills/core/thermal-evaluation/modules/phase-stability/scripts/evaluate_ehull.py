"""Evaluate single-CIF phase stability (energy above hull) using Mode B:
consistent MatterSim energies over Materials Project competing phases, alongside
Materials Project DFT E_above_hull reference metrics.
"""
import hashlib
import json
import math
from pathlib import Path
import sys

SKILL_ROOT = Path(__file__).resolve().parents[1]
CORE = SKILL_ROOT.parent
sys.path.insert(0, str(CORE / "thermal-screening" / "scripts"))
sys.path.append(str(CORE / "structure-optimization" / "scripts"))
sys.path.append(str(CORE.parents[1] / "materials-design/modules/materials-search" / "scripts"))

from common import (
    PROJECT_ROOT,
    execute,
    file_identity,
    output_parser,
    workspace_path,
    write_csv,
    write_json,
)
from dotenv_loader import load_skill_dotenv
from matter_model import arguments, calculator, read_cif
from relaxation import max_force, optimize


def _select_mp_competing_phases(entries, elements, *, mp_cutoff_ev, max_competing):
    """Retain lowest-energy elemental endpoints plus stable/near-hull phases."""
    from pymatgen.core import Composition

    element_set = set(elements)
    best_endpoints = {}
    selected_compounds = []
    by_formula = {}

    for entry in entries:
        formula_raw = entry.get("formula_pretty")
        struct_dict = entry.get("structure")
        mp_id = entry.get("material_id")
        if not formula_raw or not struct_dict or not mp_id:
            continue
        try:
            comp = Composition(formula_raw, strict=True).reduced_composition
        except Exception:
            continue
        comp_elements = {el.symbol for el in comp.elements}
        if not comp_elements or not comp_elements <= element_set:
            continue
        ehull = entry.get("energy_above_hull")
        ehull_val = float(ehull) if isinstance(ehull, (int, float)) and math.isfinite(ehull) else math.inf
        row = {
            "mp_id": mp_id,
            "formula": comp.reduced_formula,
            "n_elements": len(comp_elements),
            "mp_dft_ehull_eV_per_atom": None if math.isinf(ehull_val) else ehull_val,
            "is_stable": bool(entry.get("is_stable", False)),
            "structure": struct_dict,
        }
        by_formula.setdefault(row["formula"], []).append(row)
        if row["n_elements"] == 1:
            sym = next(iter(comp_elements))
            prev = best_endpoints.get(sym)
            if prev is None or ehull_val < (
                math.inf if prev["mp_dft_ehull_eV_per_atom"] is None else prev["mp_dft_ehull_eV_per_atom"]
            ):
                best_endpoints[sym] = row
        elif row["is_stable"] or ehull_val <= mp_cutoff_ev:
            selected_compounds.append(row)

    missing_endpoints = sorted(element_set - set(best_endpoints))
    if missing_endpoints:
        raise ValueError(f"Materials Project query missing elemental endpoint(s): {', '.join(missing_endpoints)}")

    # Keep only the lowest-E_hull polymorph per compound formula before capping.
    best_per_formula = {}
    for row in selected_compounds:
        prev = best_per_formula.get(row["formula"])
        cur_e = math.inf if row["mp_dft_ehull_eV_per_atom"] is None else row["mp_dft_ehull_eV_per_atom"]
        prev_e = math.inf if prev is None or prev["mp_dft_ehull_eV_per_atom"] is None else prev["mp_dft_ehull_eV_per_atom"]
        if prev is None or cur_e < prev_e:
            best_per_formula[row["formula"]] = row

    ordered_compounds = sorted(
        best_per_formula.values(),
        key=lambda r: (
            not r["is_stable"],
            math.inf if r["mp_dft_ehull_eV_per_atom"] is None else r["mp_dft_ehull_eV_per_atom"],
            r["formula"],
        ),
    )
    remaining_slots = max(0, max_competing - len(best_endpoints))
    endpoints_list = [best_endpoints[sym] for sym in sorted(best_endpoints)]
    return endpoints_list + ordered_compounds[:remaining_slots], by_formula


def _normalize_mp_phase_record(item):
    if not isinstance(item, dict):
        return None
    full_props = item.get("Full_Properties") or item.get("full_properties")
    if isinstance(full_props, str) and full_props.strip().startswith("{"):
        try:
            parsed_props = json.loads(full_props)
            if isinstance(parsed_props, dict):
                item = {**parsed_props, **item}
        except ValueError:
            pass
    elif isinstance(full_props, dict):
        item = {**full_props, **item}

    mp_id = item.get("material_id") or item.get("Material_ID")
    formula = item.get("formula_pretty") or item.get("Formula")
    structure = item.get("structure")
    if isinstance(structure, str) and structure.strip().startswith("{"):
        try:
            structure = json.loads(structure)
        except ValueError:
            structure = None
    if not mp_id or not formula or not isinstance(structure, dict):
        return None

    ehull = item.get("energy_above_hull", item.get("Energy_Above_Hull_eV_Atom"))
    try:
        ehull_val = float(ehull) if ehull not in (None, "") else None
    except (TypeError, ValueError):
        ehull_val = None
    is_stable_raw = item.get("is_stable", item.get("Is_Stable", False))
    if isinstance(is_stable_raw, str):
        is_stable = is_stable_raw.strip().lower() == "true"
    else:
        is_stable = bool(is_stable_raw)
    return {
        "material_id": str(mp_id),
        "formula_pretty": str(formula),
        "energy_above_hull": ehull_val,
        "is_stable": is_stable,
        "structure": structure,
    }


def _collect_mp_records(payload, out):
    if isinstance(payload, list):
        for elem in payload:
            _collect_mp_records(elem, out)
        return
    if not isinstance(payload, dict):
        return
    if payload.get("status") == "error":
        raise ValueError(f"Materials Project MCP payload reported error: {payload.get('message') or 'unknown error'}")
    if "content" in payload and isinstance(payload["content"], list):
        for block in payload["content"]:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                text = block["text"].strip()
                if text.startswith("{") or text.startswith("["):
                    _collect_mp_records(json.loads(text), out)
        return
    if any(k in payload for k in ("data", "entries", "phases", "results")):
        for key in ("data", "entries", "phases", "results"):
            if key in payload and payload[key] is not None:
                _collect_mp_records(payload[key], out)
        return
    normalized = _normalize_mp_phase_record(payload)
    if normalized is not None:
        out[normalized["material_id"]] = normalized


def _load_mp_phases_file(path: Path):
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    deduped = {}
    _collect_mp_records(payload, deduped)
    return list(deduped.values())


def _append_selected_mp_phases(selected, by_formula, cand_formula, mp_benchmark, ref_specs, structure_loader):
    for item in sorted(
        by_formula.get(cand_formula, []),
        key=lambda r: math.inf if r["mp_dft_ehull_eV_per_atom"] is None else r["mp_dft_ehull_eV_per_atom"],
    )[:3]:
        mp_benchmark.append({
            "mp_id": item["mp_id"],
            "formula": item["formula"],
            "mp_dft_energy_above_hull_eV_per_atom": item["mp_dft_ehull_eV_per_atom"],
            "is_stable": item["is_stable"],
        })
    for row in selected:
        pmg_struct = structure_loader(row)
        from pymatgen.io.ase import AseAtomsAdaptor

        ref_atoms = AseAtomsAdaptor.get_atoms(pmg_struct)
        ref_specs.append({
            "id": f"{row['mp_id']}:{row['formula']}",
            "mp_id": row["mp_id"],
            "formula": row["formula"],
            "atoms": ref_atoms,
            "mp_dft_ehull_eV_per_atom": row["mp_dft_ehull_eV_per_atom"],
            "is_stable": row["is_stable"],
        })


def _evaluate_atoms(atoms, potential, *, skip_relax, fmax, max_steps, log_path=None):
    atoms.calc = potential
    if skip_relax:
        energy = float(atoms.get_potential_energy())
        if not math.isfinite(energy):
            raise ValueError("MatterSim produced nonfinite energy")
        return {
            "energy_eV": energy,
            "converged": None,
            "relaxation_skipped": True,
            "final_max_force_eV_A": max_force(atoms),
        }
    info = optimize(
        atoms,
        fmax=fmax,
        steps=max_steps,
        relax_cell=True,
        logfile=str(log_path) if log_path is not None else None,
        pressure=0,
    )
    return {
        "energy_eV": float(info["final_energy_eV"]),
        "converged": bool(info["converged"]),
        "relaxation_skipped": False,
        "final_max_force_eV_A": float(info["final_max_force_eV_A"]),
    }


def _export_hull_plot(hull, candidate_entry, candidate_ehull, elements, phase_rows, out_dir):
    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import pyplot as plt

    plot_path = out_dir / "phase_hull.png"
    fig, (ax_left, ax_right) = plt.subplots(1, 2, figsize=(9.8, 4.1))

    if len(elements) == 2:
        el_a, el_b = sorted(elements)
        stable_pts = []
        unstable_pts = []
        cand_pt = (0.0, 0.0)
        for entry in hull.entries:
            x_b = entry.composition.get_atomic_fraction(el_b)
            form_e = hull.get_form_energy_per_atom(entry)
            if entry is candidate_entry:
                cand_pt = (x_b, form_e)
                if entry in hull.stable_entries:
                    stable_pts.append((x_b, form_e, entry.name, True))
            elif entry in hull.stable_entries:
                stable_pts.append((x_b, form_e, entry.name, False))
            else:
                unstable_pts.append((x_b, form_e, entry.name))
        stable_pts.sort(key=lambda p: p[0])
        if stable_pts:
            ax_left.plot([p[0] for p in stable_pts], [p[1] for p in stable_pts], "-", color="#0f766e", lw=1.8, label="Lower convex envelope")
            ref_stable = [p for p in stable_pts if not p[3]]
            if ref_stable:
                ax_left.scatter([p[0] for p in ref_stable], [p[1] for p in ref_stable], color="#0f766e", s=36, zorder=4, label="Hull phases")
            for x, y, name, _is_cand in stable_pts:
                ax_left.annotate(name, (x, y), xytext=(0, -11), textcoords="offset points", ha="center", fontsize=7.5)
        if unstable_pts:
            ax_left.scatter([p[0] for p in unstable_pts], [p[1] for p in unstable_pts], marker="^", color="#94a3b8", s=36, label="Near-hull competing")
        ax_left.scatter([cand_pt[0]], [cand_pt[1]], marker="*", color="#dc2626", s=140, zorder=5, label=f"Candidate ({candidate_ehull:.4f} eV/atom)")
        ax_left.set_xlabel(f"Atomic fraction x({el_b}) in {el_a}-{el_b}")
        ax_left.set_ylabel("MatterSim formation energy (eV/atom)")
        ax_left.set_title("Binary Convex Hull (MatterSim Reference)")
        ax_left.grid(True, linestyle="--", alpha=0.35)
        ax_left.legend(fontsize=8)
    else:
        ranked = sorted(phase_rows, key=lambda r: (not r["is_candidate"], r["mattersim_e_above_hull_eV_per_atom"]))[:10]
        labels = [r["id"] for r in ranked]
        vals = [r["mattersim_e_above_hull_eV_per_atom"] for r in ranked]
        colors = ["#dc2626" if r["is_candidate"] else "#0f766e" for r in ranked]
        y_pos = list(range(len(labels)))
        ax_left.barh(y_pos, vals, color=colors)
        ax_left.set_yticks(y_pos)
        ax_left.set_yticklabels(labels, fontsize=8)
        ax_left.invert_yaxis()
        ax_left.axvline(0.05, color="#f59e0b", linestyle="--", lw=1.2, label="0.05 eV/atom threshold")
        ax_left.set_xlabel("MatterSim E_above_hull (eV/atom)")
        ax_left.set_title(f"{'-'.join(sorted(elements))} Hull Distance Ranking")
        ax_left.grid(axis="x", linestyle="--", alpha=0.35)
        ax_left.legend(fontsize=8)

    comp_rows = [r for r in phase_rows if r["is_candidate"] or r["in_decomposition"]]
    bar_labels = [r["id"] for r in comp_rows]
    ms_vals = [r["mattersim_e_above_hull_eV_per_atom"] for r in comp_rows]
    has_mp = any(r["mp_dft_ehull_eV_per_atom"] is not None for r in comp_rows)
    x = list(range(len(bar_labels)))
    width = 0.36 if has_mp else 0.55
    ax_right.bar([i - (width / 2 if has_mp else 0.0) for i in x], ms_vals, width=width, color="#2563eb", label="MatterSim Mode B")
    if has_mp:
        mp_x = [i + width / 2 for i, r in enumerate(comp_rows) if r["mp_dft_ehull_eV_per_atom"] is not None]
        mp_y = [r["mp_dft_ehull_eV_per_atom"] for r in comp_rows if r["mp_dft_ehull_eV_per_atom"] is not None]
        ax_right.bar(mp_x, mp_y, width=width, color="#64748b", label="MP DFT reference")
        for i, r in enumerate(comp_rows):
            if r["mp_dft_ehull_eV_per_atom"] is None:
                ax_right.text(i + width / 2, 0.002, "N/A", ha="center", va="bottom", fontsize=7, color="#64748b")
    ax_right.axhline(0.05, color="#f59e0b", linestyle="--", lw=1.0, label="Near-hull (0.05)")
    ax_right.set_xticks(x)
    ax_right.set_xticklabels(bar_labels, rotation=25, ha="right", fontsize=8)
    ax_right.set_ylabel("E_above_hull (eV/atom)")
    ax_right.set_title("Mode B vs MP DFT Reference" if has_mp else "Candidate & Decomposition E_hull")
    ax_right.grid(axis="y", linestyle="--", alpha=0.35)
    ax_right.legend(fontsize=8)

    fig.tight_layout()
    fig.savefig(plot_path, dpi=160, bbox_inches="tight")
    plt.close(fig)
    return file_identity(plot_path)


def run():
    load_skill_dotenv(SKILL_ROOT, PROJECT_ROOT)
    parser = output_parser("Evaluate single-CIF energy_above_hull with MatterSim + Materials Project competing phases")
    arguments(parser)
    parser.add_argument("--fmax", type=float, default=0.03, help="Force convergence criterion in eV/A")
    parser.add_argument("--max-steps", type=int, default=150, help="Max BFGS relaxation steps per structure")
    parser.add_argument("--skip-relax", action="store_true", help="Evaluate MatterSim single-point energies without relaxation")
    parser.add_argument("--mp-cutoff-ev", type=float, default=0.10, help="Include MP competing phases with E_hull <= cutoff")
    parser.add_argument("--mp-limit", type=int, default=120, help="Max MP summary records fetched across subsystems")
    parser.add_argument("--max-competing", type=int, default=24, help="Max competing phases evaluated locally")
    parser.add_argument("--mp-phases", type=Path, default=None, help="Optional Materials Project competing phases JSON captured via materials-project MCP")
    parser.add_argument("--reference-cifs", nargs="+", type=Path, default=[], help="Optional local reference CIFs for offline runs")
    args = parser.parse_args()

    from pymatgen.analysis.phase_diagram import PDEntry, PhaseDiagram
    from pymatgen.io.ase import AseAtomsAdaptor
    from materials.providers import materials_project

    input_identity = file_identity(args.input)
    cand_atoms = read_cif(args.input)
    cand_structure = AseAtomsAdaptor.get_structure(cand_atoms)
    elements = sorted({el.symbol for el in cand_structure.composition.elements})
    cand_formula = cand_structure.composition.reduced_formula

    args.out_dir.mkdir(parents=True, exist_ok=True)
    potential = calculator(args.model_path, args.device)
    with args.model_path.open("rb") as stream:
        model_sha256 = hashlib.file_digest(stream, "sha256").hexdigest()

    cand_eval = _evaluate_atoms(
        cand_atoms,
        potential,
        skip_relax=args.skip_relax,
        fmax=args.fmax,
        max_steps=args.max_steps,
        log_path=args.out_dir / "candidate_relaxation.log",
    )
    cand_relaxed_path = args.out_dir / "candidate_relaxed.cif"
    cand_atoms.write(cand_relaxed_path, format="cif")
    cand_relaxed_struct = AseAtomsAdaptor.get_structure(cand_atoms)
    cand_entry = PDEntry(cand_relaxed_struct.composition, cand_eval["energy_eV"], name=f"candidate:{cand_formula}")

    ref_specs = []
    mp_benchmark = []
    coverage = "local_references"

    if args.reference_cifs:
        for idx, ref_path in enumerate(args.reference_cifs, 1):
            resolved_ref = workspace_path(ref_path)
            ref_atoms = read_cif(resolved_ref)
            ref_struct = AseAtomsAdaptor.get_structure(ref_atoms)
            ref_comp = ref_struct.composition
            ref_specs.append({
                "id": f"local-{idx}:{ref_comp.reduced_formula}",
                "mp_id": None,
                "formula": ref_comp.reduced_formula,
                "atoms": ref_atoms,
                "mp_dft_ehull_eV_per_atom": None,
                "is_stable": None,
            })
        ref_elements = {el.symbol for s in ref_specs for el in AseAtomsAdaptor.get_structure(s["atoms"]).composition.elements}
        missing = sorted(set(elements) - ref_elements)
        if missing:
            raise ValueError(f"Offline --reference-cifs missing elemental endpoint(s): {', '.join(missing)}")
    elif args.mp_phases:
        resolved_phases = workspace_path(args.mp_phases)
        raw_entries = _load_mp_phases_file(resolved_phases)
        if not raw_entries:
            raise RuntimeError(f"No usable Materials Project competing phases with structures found in {args.mp_phases}")
        coverage = "mcp_materials_project"
        selected, by_formula = _select_mp_competing_phases(
            raw_entries, elements, mp_cutoff_ev=args.mp_cutoff_ev, max_competing=args.max_competing
        )
        _append_selected_mp_phases(selected, by_formula, cand_formula, mp_benchmark, ref_specs, materials_project.structure)
    else:
        raw_entries, pages, coverage = materials_project.competing_structures(
            elements, args.mp_limit, include_hull_fields=True
        )
        if not raw_entries:
            raise RuntimeError(f"No Materials Project competing phases returned (coverage={coverage})")
        selected, by_formula = _select_mp_competing_phases(
            raw_entries, elements, mp_cutoff_ev=args.mp_cutoff_ev, max_competing=args.max_competing
        )
        _append_selected_mp_phases(selected, by_formula, cand_formula, mp_benchmark, ref_specs, materials_project.structure)

    entries = [cand_entry]
    evaluated_specs = [{
        "id": cand_entry.name,
        "mp_id": None,
        "formula": cand_formula,
        "atoms_count": len(cand_relaxed_struct),
        "energy_eV": cand_eval["energy_eV"],
        "energy_eV_per_atom": cand_eval["energy_eV"] / len(cand_relaxed_struct),
        "mp_dft_ehull_eV_per_atom": mp_benchmark[0]["mp_dft_energy_above_hull_eV_per_atom"] if mp_benchmark else None,
        "converged": cand_eval["converged"],
        "is_candidate": True,
        "entry": cand_entry,
    }]
    for spec in ref_specs:
        ref_eval = _evaluate_atoms(
            spec["atoms"],
            potential,
            skip_relax=args.skip_relax,
            fmax=args.fmax,
            max_steps=args.max_steps,
        )
        pmg_relaxed = AseAtomsAdaptor.get_structure(spec["atoms"])
        entry = PDEntry(pmg_relaxed.composition, ref_eval["energy_eV"], name=spec["id"])
        entries.append(entry)
        evaluated_specs.append({
            "id": spec["id"],
            "mp_id": spec["mp_id"],
            "formula": spec["formula"],
            "atoms_count": len(pmg_relaxed),
            "energy_eV": ref_eval["energy_eV"],
            "energy_eV_per_atom": ref_eval["energy_eV"] / len(pmg_relaxed),
            "mp_dft_ehull_eV_per_atom": spec["mp_dft_ehull_eV_per_atom"],
            "converged": ref_eval["converged"],
            "is_candidate": False,
            "entry": entry,
        })

    hull = PhaseDiagram(entries)
    decomp, cand_distance = hull.get_decomp_and_e_above_hull(cand_entry)
    cand_distance = float(cand_distance)
    decomp_names = {phase.name for phase in decomp}

    phase_rows = []
    for item in evaluated_specs:
        ms_ehull = float(hull.get_e_above_hull(item["entry"]))
        phase_rows.append({
            "id": item["id"],
            "mp_id": item["mp_id"],
            "formula": item["formula"],
            "is_candidate": item["is_candidate"],
            "in_decomposition": item["id"] in decomp_names,
            "atoms_count": item["atoms_count"],
            "mattersim_energy_eV": round(item["energy_eV"], 6),
            "mattersim_energy_eV_per_atom": round(item["energy_eV_per_atom"], 6),
            "mattersim_e_above_hull_eV_per_atom": round(ms_ehull, 6),
            "mp_dft_ehull_eV_per_atom": item["mp_dft_ehull_eV_per_atom"],
            "converged": item["converged"],
        })

    csv_identity = file_identity(write_csv(args.out_dir / "competing_phases.csv", phase_rows))
    plot_identity = _export_hull_plot(hull, cand_entry, cand_distance, elements, phase_rows, args.out_dir)

    if file_identity(args.input) != input_identity:
        raise ValueError("Input structure changed during stability evaluation")

    result = {
        "schema_version": 2,
        "status": "completed",
        "method": "mode_b_mattersim_uniform_hull_with_mp_competing_phases",
        "candidate_formula": cand_formula,
        "elements": elements,
        "input_identity": input_identity,
        "relaxed_structure": file_identity(cand_relaxed_path),
        "relaxation_skipped": args.skip_relax,
        "fmax_eV_A": None if args.skip_relax else args.fmax,
        "model_sha256": model_sha256,
        "reference_coverage": coverage,
        "competing_phase_count": len(ref_specs),
        "energy_above_hull_eV_per_atom": cand_distance,
        "stable_on_hull": cand_distance <= 1e-6,
        "near_hull_0p05_eV": cand_distance <= 0.05,
        "decomposition": [{"id": phase.name, "amount": float(amount)} for phase, amount in decomp.items()],
        "mp_dft_benchmark": mp_benchmark,
        "competing_phases_csv": csv_identity,
        "hull_plot": plot_identity,
    }
    result["stability"] = file_identity(write_json(args.out_dir / "stability.json", result))
    return result


if __name__ == "__main__":
    raise SystemExit(execute(run))
