"""Crystal stoichiometry & curated solid-state synthesis SOP templates (STAR Methods aligned)."""
from pathlib import Path
import re

ELEMENT_WEIGHTS = {
    "Ag": 107.8682, "S": 32.06, "Se": 78.971, "Te": 127.60,
    "Cu": 63.546, "Ge": 72.63, "Sn": 118.71, "Sb": 121.76, "Bi": 208.9804,
    "Pb": 207.2, "Ga": 69.723, "In": 114.818, "Si": 28.085, "P": 30.97376,
    "Cl": 35.45, "Br": 79.904, "I": 126.9045, "Mg": 24.305, "Zn": 65.38,
    "Cd": 112.414, "Al": 26.9815, "Fe": 55.845, "Mn": 54.938, "Ti": 47.867,
}

ELEMENT_FORMS = {
    "Ag": ("Ag shot / powder", "≥ 99.99%", "Weigh in dry air or inert glovebox; store away from sulfur vapor."),
    "S": ("S pieces / flakes", "≥ 99.999%", "Volatile above 400 °C; load carefully and ensure gradual ramp."),
    "Se": ("Se granules / shot", "≥ 99.999%", "Toxic & volatile; weigh in fume hood/glovebox, avoid rapid heating."),
    "Te": ("Te lumps / powder", "≥ 99.999%", "Remove surface oxide if tarnished; handle inside glovebox."),
    "Ge": ("Ge pieces", "≥ 99.999%", "High melting point (938 °C); crush finely before ampoule charging."),
    "Sn": ("Sn shot", "≥ 99.999%", "Clean metallic shot; avoid moisture."),
    "Sb": ("Sb chunks", "≥ 99.999%", "Avoid oxidation prior to sealing."),
    "Bi": ("Bi needles / shot", "≥ 99.999%", "Low melting point (271 °C)."),
    "Cu": ("Cu shot / powder", "≥ 99.999%", "Remove surface oxide via dilute acid/H2 rinse if needed."),
}


def inspect_structure(cif_path):
    """Extract crystallographic metadata and elemental stoichiometry from a CIF."""
    info = {
        "space_group": None,
        "crystal_system": None,
        "lattice": None,
        "density_g_cm3": None,
        "composition": {},
    }
    if not cif_path or not Path(cif_path).is_file():
        return info
    try:
        from pymatgen.core import Structure
        from pymatgen.symmetry.analyzer import SpacegroupAnalyzer

        struct = Structure.from_file(str(cif_path))
        sga = SpacegroupAnalyzer(struct)
        info["space_group"] = sga.get_space_group_symbol()
        info["crystal_system"] = sga.get_crystal_system()
        info["lattice"] = (
            round(struct.lattice.a, 4), round(struct.lattice.b, 4), round(struct.lattice.c, 4),
            round(struct.lattice.alpha, 2), round(struct.lattice.beta, 2), round(struct.lattice.gamma, 2),
        )
        info["density_g_cm3"] = round(float(struct.density), 3)
        reduced = struct.composition.reduced_composition
        info["composition"] = {str(el): float(amt) for el, amt in reduced.get_el_amt_dict().items()}
    except Exception:
        pass
    return info


def parse_formula_counts(formula):
    counts = {}
    for el, num in re.findall(r"([A-Z][a-z]?)(\d*(?:\.\d+)?)", str(formula or "")):
        counts[el] = counts.get(el, 0.0) + (float(num) if num else 1.0)
    return counts


def compute_batch_precursors(formula, cif_info, batch_mass_g=5.0, zh=True):
    """Build a stoichiometric 5.0 g charge table tagged strictly as proposed."""
    counts = cif_info.get("composition") or parse_formula_counts(formula)
    if not counts:
        return []
    molar_mass = sum(ELEMENT_WEIGHTS.get(el, 60.0) * amt for el, amt in counts.items())
    if molar_mass <= 0:
        return []
    moles_compound = batch_mass_g / molar_mass
    rows = []
    for el, amt in counts.items():
        form, purity, note = ELEMENT_FORMS.get(
            el, (f"{el} high-purity element", "≥ 99.99%", "Verify moisture sensitivity and vapor pressure before sealing.")
        )
        mw = ELEMENT_WEIGHTS.get(el, 60.0)
        mass_g = round(moles_compound * amt * mw, 4)
        rows.append({
            "element": el,
            "material": form,
            "purity": purity,
            "stoich_ratio": round(amt, 4),
            "batch_mass_g": mass_g,
            "batch_mmol": round(moles_compound * amt * 1000.0, 2),
            "role": "reactant",
            "basis": "proposed",
            "note": note if not zh else _zh_precursor_note(el, note),
        })
    return rows


def _zh_precursor_note(el, fallback):
    mapping = {
        "Ag": "建议于干燥气氛或手套箱中称量，避免硫属蒸气污染表面。",
        "S": "400 °C 以上蒸气压较高，需缓慢升温并采用厚壁高真空石英管以防爆管。",
        "Se": "有毒且易挥发，须在手套箱/通风橱操作并控制初期升温速率。",
        "Te": "称量前检查表面氧化膜，建议在氩气手套箱中装管。",
        "Ge": "高熔点组元（938 °C），需充分研磨或延长高温熔融保温以确保均匀反应。",
        "Sn": "避免受潮氧化，使用高纯金属粒。",
        "Sb": "防止表面氧化，建议氩气保护装料。",
        "Bi": "低熔点金属（271 °C），宜配合分段阶梯升温。",
        "Cu": "使用前确认无表面氧化层。",
    }
    return mapping.get(el, "封装前核查原料纯度、含水率与高温蒸气压。")


def _route_family(formula, elements):
    elems = set(elements)
    if "Ag" in elems and elems & {"S", "Se", "Te"}:
        if len(elems) <= 2:
            return "ag_binary_chalcogenide"
        return "ag_multinary_chalcogenide"
    return "general_solid_state"


def build_synthesis_prototype(formula, temperature_K, target_kind, cif_path=None, zh=True):
    """Return structured SOP steps, equipment, parameters, verification & controls (all marked proposed)."""
    cif_info = inspect_structure(cif_path)
    counts = cif_info.get("composition") or parse_formula_counts(formula)
    elements = sorted(counts.keys())
    family = _route_family(formula, elements)
    precursors = compute_batch_precursors(formula, cif_info, batch_mass_g=5.0, zh=zh)

    if family == "ag_binary_chalcogenide":
        is_telluride = "Te" in elements
        is_sulfide = "S" in elements
        melt_temp_c = 950 if is_telluride else (880 if is_sulfide else 920)
        anneal_temp_c = 110 if "Se" in elements else 130
        sps_temp_c = 420 if is_telluride else 400
        phase_note = (
            "Ag2Se 约在 133 °C (406 K) 存在正交 β-相向超离子立方 α-相的可逆相变，退火与 SPS 降温速率直接影响室温目标物相纯度。"
            if "Se" in elements and zh else
            "Ag2Te 约在 145 °C (418 K) 存在单斜-立方相变，需在退火及 DSC 表征中确认室温目标相稳定性。"
            if "Te" in elements and zh else
            "Control post-sintering annealing below the superionic transition window and verify room-temperature phase by XRD/DSC."
        )
        steps_rows = [
            {
                "step": 1,
                "operation": "原料预处理与手套箱配料" if zh else "Precursor drying & Ar-glovebox charging",
                "vessel": "氩气手套箱 (< 0.5 ppm O2/H2O) + 碳膜预涂/洁净高纯石英管" if zh else "Ar glovebox + dry carbon-coated/clean fused quartz ampoule",
                "profile": "按 5.0 g 批次化学计量比精密称量 (±0.1 mg)，混匀装管" if zh else "Weigh stoichiometric charge for 5.0 g batch (±0.1 mg) and load into ampoule",
                "qc": "记录每批实际称量质量；挥发性硫属组元须密封防损失" if zh else "Record exact precursor weights; guard volatile chalcogens against loss",
            },
            {
                "step": 2,
                "operation": "高真空石英管封装" if zh else "High-vacuum quartz ampoule sealing",
                "vessel": "涡轮分子泵真空封装台 + 氢氧焰喷灯" if zh else "Turbomolecular vacuum manifold + oxy-hydrogen torch",
                "profile": "抽真空至 < 1×10⁻³ Pa (或充高纯 Ar 保护至 ~0.02 MPa) 后熔封，外包石英棉并置入防护套管" if zh else "Evacuate to < 1e-3 Pa, flame-seal, wrap in quartz wool inside safety sleeve",
                "qc": "封口气密性检验；防止高温下 S/Se/Te 蒸气压引起爆管" if zh else "Verify seal integrity; mitigate chalcogen vapor overpressure",
            },
            {
                "step": 3,
                "operation": "分段熔融合成与均匀化退火" if zh else "Stepwise melting & homogenization",
                "vessel": "程控摇摆管式炉/箱式炉" if zh else "Programmable rocking/box furnace",
                "profile": (f"1–2 °C/min 升至 450 °C 保温 4 h 预反应；随后 3 °C/min 升至 {melt_temp_c} °C 保温 12 h 并轻微摇匀；"
                            f"随炉缓冷至 {anneal_temp_c}–{anneal_temp_c + 40} °C 退火 48 h，禁止未经评估直接淬火" if zh else
                            f"Ramp 1–2 °C/min to 450 °C (hold 4 h), then 3 °C/min to {melt_temp_c} °C (hold 12 h with gentle rocking); "
                            f"furnace-cool to {anneal_temp_c}–{anneal_temp_c + 40} °C and anneal 48 h"),
                "qc": f"取铸锭断面粉末测 pXRD 初检；{phase_note}" if zh else f"Run pXRD on crushed ingot; {phase_note}",
            },
            {
                "step": 4,
                "operation": "粉碎过筛与致密化烧结 (SPS)" if zh else "Pulverization & Spark Plasma Sintering (SPS)",
                "vessel": "玛瑙研钵/氩气保护球磨 + Φ12.7 mm 石墨模具" if zh else "Agate mortar in Ar + 12.7 mm graphite die (BN-lined)",
                "profile": (f"手研并过 200 目筛；真空或 Ar 下 {sps_temp_c}–{sps_temp_c + 30} °C、40–50 MPa 轴向压力保温 5–10 min，保压冷至 150 °C 以下"
                            if zh else f"Grind & sieve (< 75 μm); SPS at {sps_temp_c}–{sps_temp_c + 30} °C under 40–50 MPa for 5–10 min"),
                "qc": "阿基米德法测相对密度 (目标 ≥ 95%)；避免模具碳污染与晶粒异常长大" if zh else "Verify Archimedes relative density >= 95%; line die with BN/graphite foil",
            },
            {
                "step": 5,
                "operation": "二次去应力退火与切片标定" if zh else "Post-SPS stress-relief anneal & machining",
                "vessel": "真空退火炉 + 低速金刚石线切割机" if zh else "Vacuum annealing tube + low-speed diamond wire saw",
                "profile": (f"烧结块体在 {anneal_temp_c} °C 真空退火 12–24 h；分别切取垂直/平行压制方向的 LFA 圆片 (Φ10×1.5 mm) 与电输运长条 (2×2×10 mm)"
                            if zh else f"Anneal sintered pellet at {anneal_temp_c} °C for 12–24 h; cut oriented LFA discs & Hall/Seebeck bars"),
                "qc": "明确标注压制方向与测试方向；若低热导率，需与同相参照组匹配孔隙率" if zh else "Tag pressing vs measurement direction; match porosity against phase-matched control",
            },
            {
                "step": 6,
                "operation": "300 K 全套物相及热电输运测量" if zh else "Phase, microstructure & 300 K transport verification",
                "vessel": "pXRD + SEM/EDS + DSC + LFA + Hall/4探针" if zh else "pXRD + SEM/EDS + DSC + LFA + Hall/4-probe",
                "profile": "独立制备至少 3 个平行批次 (及同相参照组)，于 300 K 分别测得 D、Cp、ρ_bulk、σ，计算 κ_total = D·ρ_bulk·Cp 与 κ_e = LσT 后求 κ_L = κ_total − κ_e"
                if zh else "Prepare 3 independent batches per arm; measure D, Cp, density, sigma at 300 K and separate kappa_e = L*sigma*T",
                "qc": "偏离目标晶相或含杂相样品须单独隔离，不得并入最终统计" if zh else "Quarantine off-phase or impure specimens prior to statistical comparison",
            },
        ]
        params = [
            {"name": "vacuum_sealing_pressure", "value": 1e-3, "unit": "Pa", "basis": "proposed",
             "rationale": "Standard high-vacuum quartz sealing threshold to suppress Ag/chalcogen oxidation during high-T melting."},
            {"name": "melting_homogenization_temp", "value": melt_temp_c, "unit": "°C", "basis": "proposed",
             "rationale": f"Proposed above-liquidus soak for binary Ag chalcogenide melt homogenization; refine against DSC/DTA before execution."},
            {"name": "post_anneal_temp", "value": anneal_temp_c, "unit": "°C", "basis": "proposed",
             "rationale": "Proposed sub-transition annealing window to stabilize the room-temperature polymorph and relieve SPS stress."},
            {"name": "sps_pressure", "value": 45, "unit": "MPa", "basis": "proposed",
             "rationale": "Typical uniaxial SPS consolidation pressure targeting >= 95% theoretical density with controlled grain growth."},
        ]
    elif family == "ag_multinary_chalcogenide":
        steps_rows = [
            {
                "step": 1,
                "operation": "多组元计量配料与预干燥" if zh else "Multinary stoichiometric charging & drying",
                "vessel": "氩气手套箱 + 碳涂层高纯石英管" if zh else "Ar glovebox + carbon-coated quartz ampoule",
                "profile": "按 5.0 g 批次精确称量所有前驱体，避免挥发性 S/Se/Te 沾壁" if zh else "Weigh stoichiometric elements for 5.0 g batch inside Ar glovebox",
                "qc": "严格核对各组元摩尔比，记录微量掺杂/化学偏离" if zh else "Audit stoichiometry and mass balance",
            },
            {
                "step": 2,
                "operation": "高真空封装与防护" if zh else "High-vacuum sealing",
                "vessel": "分子泵抽空系统 (< 10⁻³ Pa)" if zh else "High-vacuum sealing line (< 1e-3 Pa)",
                "profile": "低温段真空封装；高硫/硒压体系采用厚壁石英管加不锈钢防护套" if zh else "Flame-seal under < 1e-3 Pa with secondary containment",
                "qc": "确认管壁无微裂纹及残余气体" if zh else "Inspect seal and wall thickness",
            },
            {
                "step": 3,
                "operation": "阶梯升温熔融 + 中间研磨再退火" if zh else "Stepwise melting + intermediate regrinding & annealing",
                "vessel": "程控管式炉" if zh else "Programmable tube furnace",
                "profile": "1 °C/min 升至 450 °C (6 h) -> 2 °C/min 升至 950–1000 °C (24 h)；缓冷至 550 °C 保温 72 h；取出研磨压片后再于 550 °C 真空退火 72 h"
                if zh else "Ramp slowly to 450 °C (6 h) -> 950–1000 °C (24 h); cool to 550 °C (72 h); regrind/repelletize and anneal 72 h at 550 °C",
                "qc": "多元硫族化合物易现包晶杂相，必须经二次研磨退火后测 pXRD 验证单相" if zh else "Mandatory intermediate regrinding and pXRD check to eliminate peritectic impurity phases",
            },
            {
                "step": 4,
                "operation": "SPS 致密化烧结" if zh else "SPS consolidation",
                "vessel": "火花等离子烧结炉 (Ar/真空)" if zh else "Spark Plasma Sintering system",
                "profile": "450–550 °C、45 MPa 保压 8–10 min，随炉冷却" if zh else "450–550 °C, 45 MPa, 8–10 min hold",
                "qc": "测试阿基米德密度 (≥ 95%) 并用 SEM-EDS 面扫核查成分偏析" if zh else "Check Archimedes density (>= 95%) and SEM-EDS elemental uniformity",
            },
            {
                "step": 5,
                "operation": "300 K 物相、电输运与热导分离测试" if zh else "300 K structural & transport characterization",
                "vessel": "pXRD + SEM/EDS + LFA + DSC + Hall" if zh else "pXRD + SEM/EDS + LFA + DSC + Hall",
                "profile": "同相参照组与候选组各独立制备 3 批；测量后按 κ_L = κ_total − LσT 严格分离电子贡献" if zh else "3 independent batches per arm; measure D, Cp, density, sigma and separate kappa_e",
                "qc": "杂相超限或致密度不匹配样本隔离记录" if zh else "Quarantine off-phase or porosity-mismatched samples",
            },
        ]
        params = [
            {"name": "vacuum_sealing_pressure", "value": 1e-3, "unit": "Pa", "basis": "proposed",
             "rationale": "High vacuum sealing minimizes chalcogenide oxidation at elevated reaction temperatures."},
            {"name": "homogenization_anneal_temp", "value": 550, "unit": "°C", "basis": "proposed",
             "rationale": "Proposed sub-solidus diffusion annealing with intermediate regrinding to suppress secondary phases."},
            {"name": "sps_pressure", "value": 45, "unit": "MPa", "basis": "proposed",
             "rationale": "Proposed uniaxial SPS pressure for dense bulk pellets suitable for LFA/Hall testing."},
        ]
    else:
        steps_rows = [
            {
                "step": 1,
                "operation": "化学计量称量与混料" if zh else "Stoichiometric weighing & homogenization",
                "vessel": "分析天平 + 玛瑙研钵/球磨罐" if zh else "Analytical balance + agate mortar / ball mill",
                "profile": "按 5.0 g 批次称量高纯前驱体并充分混匀压坯" if zh else "Weigh precursors for 5.0 g batch, mix and cold-press green pellet",
                "qc": "依据空气/水敏性决定是否在惰性手套箱中封装" if zh else "Assess air/moisture sensitivity prior to loading",
            },
            {
                "step": 2,
                "operation": "高温固相反应与中间研磨" if zh else "Solid-state calcination & intermediate regrinding",
                "vessel": "惰性气氛/真空管式炉 (兼容坩埚/石英管)" if zh else "Controlled-atmosphere/vacuum tube furnace",
                "profile": "按目标体系熔点约 0.6–0.8 Tm 分段保温反应 12–24 h，中间出炉研磨再压片退火" if zh else "React 12–24 h under controlled atmosphere with intermediate regrind & pXRD check",
                "qc": "pXRD 验证主相形成及杂相消除" if zh else "Verify phase formation by pXRD before sintering",
            },
            {
                "step": 3,
                "operation": "致密烧结与取向加工" if zh else "Densification & specimen machining",
                "vessel": "SPS / 热压炉 + 精密切割机" if zh else "SPS / hot press + precision cutter",
                "profile": "致密烧结至相对密度 ≥ 95%，加工 LFA 圆片及电输运试样" if zh else "Consolidate to >= 95% relative density and machine LFA/Hall specimens",
                "qc": "测定体积密度、孔隙率并标注各向异性取向" if zh else "Measure bulk density, porosity, and crystal/pressing orientation",
            },
            {
                "step": 4,
                "operation": f"{temperature_K:g} K 物相与晶格热导率验证" if zh else f"{temperature_K:g} K phase & thermal conductivity validation",
                "vessel": "pXRD + LFA + DSC + Hall/4探针" if zh else "pXRD + LFA + DSC + Hall/4-probe",
                "profile": "独立制备 3 批，对比同相参照组并分离电子热导贡献" if zh else "3 batches per arm; compare against phase-matched control and separate kappa_e",
                "qc": "传播热扩散率、比热、密度与电导率误差" if zh else "Propagate diffusivity, Cp, density, and conductivity uncertainties",
            },
        ]
        params = [
            {"name": "target_relative_density", "value": 95, "unit": "%", "basis": "proposed",
             "rationale": "Minimum bulk densification target so measured thermal transport is not dominated by pore scattering."},
        ]

    step_strings = [f"Step {r['step']} · {r['operation']}: {r['profile']}" for r in steps_rows]
    equipment = [
        "Ar glovebox & analytical balance (±0.1 mg)",
        "High-vacuum quartz ampoule sealing station (< 1e-3 Pa)",
        "Programmable box/tube furnace",
        "Spark Plasma Sintering (SPS) or hot press",
        "Powder XRD (with Rietveld refinement) & SEM-EDS",
        "Laser Flash Apparatus (LFA), DSC (Cp), Archimedes density, and Hall / 4-probe system",
    ]
    verification = [
        "pXRD + Rietveld refinement verifying target crystal phase & space group (quarantine any off-phase specimen).",
        "Archimedes bulk density (>= 95% theoretical) and SEM-EDS compositional homogeneity check.",
        "DSC scan across 250–500 K to verify absence of unintended phase transitions near target temperature.",
        f"Co-located LFA diffusivity, DSC Cp, and Hall/4-probe electrical conductivity at {temperature_K:g} K to separate kappa_L = kappa_total - L*sigma*T.",
    ]
    decision_criteria = [
        f"Target objective ({target_kind}) evaluated against phase- and porosity-matched control across 3 independent batches at {temperature_K:g} K; withhold claim if uncertainty interval crosses threshold.",
    ]
    return {
        "route_family": family,
        "cif_info": cif_info,
        "precursors": precursors,
        "equipment": equipment,
        "steps": step_strings,
        "step_rows": steps_rows,
        "parameters": params,
        "verification": verification,
        "decision_criteria": decision_criteria,
    }
