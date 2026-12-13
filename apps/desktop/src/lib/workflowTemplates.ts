import type { WorkflowDefinition, WorkflowExpert, WorkflowInputField, WorkflowNode } from "@ai4s/sdk";

export type WorkflowTemplateId =
  | "inverse-design"
  | "literature-data"
  | "crystal-design"
  | "ai4kappa-screen"
  | "phonon-spectrum"
  | "phono3py-bte"
  | "synthesis-plan";

export interface WorkflowTemplate {
  id: WorkflowTemplateId;
  version: 1 | 2;
  definition: WorkflowDefinition;
}

function assignment(
  id: string,
  expertId: string,
  goal: string,
  output: string,
  dependsOn: string[] = [],
  inputs: string[] = [],
  viewpoint: string | null = null,
): WorkflowNode {
  return {
    kind: "agent",
    id,
    expertId,
    goal,
    dependsOn,
    viewpoint,
    model: { kind: "inherit-expert" },
    inputs: inputs.map((path) => ({ path, description: "Validated evidence from an earlier workflow assignment." })),
    outputContract: { artifacts: [output], requireEvidence: true },
  };
}

function v2Definition(
  title: string,
  goal: string,
  nodes: WorkflowNode[],
  inputsSchema: WorkflowInputField[],
): WorkflowDefinition {
  return {
    schemaVersion: 2,
    title,
    goal,
    inputsSchema,
    nodes,
    limits: { maxParallelNodes: 2, maxNodes: 12, maxAttempts: 2, maxAssignments: 24 },
  };
}

const DEFAULT_SCOPE_FIELDS: WorkflowInputField[] = [
  {
    key: "materialSystem",
    label: "Material system",
    fieldType: "string",
    required: true,
    defaultValue: "Ag-based chalcogenides (<= 4 elements: Ag + S/Se/Te)",
    description: "Formula, chemical system, or material family (e.g. Ag2Se, Ag8GeTe6).",
  },
  {
    key: "temperatureK",
    label: "Temperature (K)",
    fieldType: "number",
    required: false,
    defaultValue: 300,
    description: "Target temperature in Kelvin (AI4Kappa applies strictly at 300 K).",
  },
  {
    key: "candidateBudget",
    label: "Candidate budget",
    fieldType: "number",
    required: false,
    defaultValue: 2,
    description: "Maximum number of generated or evaluated candidates (1-20).",
  },
  {
    key: "useDemoData",
    label: "Include built-in Ag-chalcogenide demo data",
    fieldType: "boolean",
    required: false,
    defaultValue: true,
    description: "Allow explicit precomputed_demo / synthetic_demo fallbacks when local weights or inputs are absent.",
  },
];

const TARGET_FIELD: WorkflowInputField = {
  key: "target",
  label: "Thermal research target",
  fieldType: "string",
  required: true,
  defaultValue: "lattice thermal conductivity <= 1.0 W/(m K) at 300 K",
  description: "Target lattice conductivity range or threshold in W/(m K).",
};

const PY_COMMON_HEADER = [
  "import hashlib, itertools, json, os, re, shutil, subprocess, sys",
  "from pathlib import Path",
  "",
  "def find_skill(name):",
  "    roots = []",
  "    for key in ('SCIMESH_SKILLS_DIR', 'SCIMESH_SKILLS_CORE_DIR'):",
  "        v = os.environ.get(key)",
  "        if v:",
  "            roots.extend([Path(v) / name, Path(v)])",
  "    roots.extend([Path('runtime/skills/core') / name, Path('.opencode/skills') / name, Path.home() / '.config/opencode/skills' / name])",
  "    for base in filter(None, [os.environ.get('APPDATA'), os.environ.get('XDG_DATA_HOME'), str(Path.home() / '.local/share'), str(Path.home() / 'Library/Application Support')]):",
  "        roots.append(Path(base) / 'com.kappapilot.app/runtime/agent/skills' / name)",
  "    for root in roots:",
  "        if (root / 'scripts/runtime.py').is_file() or (root / 'scripts/init_research.py').is_file():",
  "            return root",
  "    raise FileNotFoundError(f'Installed skill not found: {name}')",
  "",
  "def run_skill(skill, op, args, timeout=480):",
  "    py = os.environ.get('SCIMESH_SCIENCE_PYTHON') or sys.executable",
  "    env = {**os.environ, 'SCIMESH_WORKSPACE_ROOT': os.getcwd(), 'SCIMESH_SCIENCE_PYTHON': py, 'PYTHONUTF8': '1', 'MPLBACKEND': 'Agg'}",
  "    script = find_skill(skill) / 'scripts/runtime.py'",
  "    return subprocess.run([py, '-B', str(script), 'run', op, *args], env=env, capture_output=True, text=True, timeout=timeout)",
  "",
  "def doctor_skill(skill, op):",
  "    py = os.environ.get('SCIMESH_SCIENCE_PYTHON') or sys.executable",
  "    env = {**os.environ, 'SCIMESH_WORKSPACE_ROOT': os.getcwd(), 'SCIMESH_SCIENCE_PYTHON': py, 'PYTHONUTF8': '1'}",
  "    script = find_skill(skill) / 'scripts/runtime.py'",
  "    return subprocess.run([py, '-B', str(script), 'doctor', op, '--json'], env=env, capture_output=True, text=True, timeout=60)",
  "",
  "def sha256(path):",
  "    return hashlib.sha256(Path(path).read_bytes()).hexdigest()",
  "",
  "def read_ctx():",
  "    p = os.environ.get('SCIMESH_INPUTS_JSON')",
  "    return json.loads(Path(p).read_text(encoding='utf-8')) if p and Path(p).is_file() else {}",
  "",
  "def find_node_outputs(ctx, suffix):",
  "    nodes = ctx.get('nodes') or {}",
  "    if suffix in nodes and isinstance(nodes[suffix], dict):",
  "        return nodes[suffix].get('outputs')",
  "    for k, v in nodes.items():",
  "        if k.endswith('.' + suffix) and isinstance(v, dict) and v.get('outputs') is not None:",
  "            return v.get('outputs')",
  "    return None",
  "",
  "def write_node_out(payload):",
  "    p = os.environ.get('SCIMESH_OUTPUT_JSON')",
  "    if p:",
  "        Path(p).write_text(json.dumps(payload), encoding='utf-8')",
  "",
  "def as_bool(raw, default=True):",
  "    if raw is None or str(raw).strip() == '':",
  "        return default",
  "    return str(raw).strip().lower() in {'true', '1', 'yes'}",
  "",
  "def pick_formula(material, target=''):",
  "    for text in (material, target):",
  "        for m in re.finditer(r'\\b(?:[A-Z][a-z]?\\d*){2,}\\b', text or ''):",
  "            tok = m.group(0)",
  "            if any(c.isdigit() for c in tok) or tok in ('Ag2Se', 'AgCrSe2', 'AgGaSe2', 'Ag2Te', 'Ag2S', 'Ag8GeTe6'):",
  "                return tok",
  "    return 'Ag2Se'",
  "",
  "def parse_cif_elements(cif_path):",
  "    elems = set()",
  "    for line in Path(cif_path).read_text(encoding='utf-8', errors='ignore').splitlines():",
  "        parts = line.split()",
  "        if parts and len(parts) >= 5 and re.fullmatch(r'[A-Z][a-z]?', parts[0]) and parts[0] not in {'H', 'loop_', 'data_'} and re.fullmatch(r'[A-Za-z]+\\d*', parts[1]):",
  "            elems.add(parts[0])",
  "    return sorted(elems) if elems else ['Ag', 'Se']",
  "",
  "def parse_cif_formula(cif_path):",
  "    import math",
  "    text = Path(cif_path).read_text(encoding='utf-8', errors='ignore')",
  "    m = re.search(r\"_chemical_formula_sum\\s+['\\\"]([^'\\\"]+)['\\\"]\", text)",
  "    counts = {}",
  "    if m:",
  "        for el, amt in re.findall(r'([A-Z][a-z]?)(\\d*)', m.group(1)):",
  "            counts[el] = counts.get(el, 0) + (int(amt) if amt else 1)",
  "    if not counts:",
  "        for line in text.splitlines():",
  "            parts = line.split()",
  "            if parts and len(parts) >= 5 and re.fullmatch(r'[A-Z][a-z]?', parts[0]) and parts[0] not in {'H', 'loop_', 'data_'} and re.fullmatch(r'[A-Za-z]+\\d*', parts[1]):",
  "                counts[parts[0]] = counts.get(parts[0], 0) + 1",
  "    if not counts:",
  "        return 'Ag2Se'",
  "    g = 0",
  "    for v in counts.values():",
  "        g = math.gcd(g, v)",
  "    g = max(1, g)",
  "    order = sorted(counts.keys(), key=lambda e: (0 if e == 'Ag' else 2 if e in ('S', 'Se', 'Te') else 1, e))",
  "    return ''.join(f'{e}{\"\" if counts[e] // g == 1 else counts[e] // g}' for e in order)",
  "",
  "def _copy_demo_relaxed(src_cif, out_dir, formula):",
  "    out_dir.mkdir(parents=True, exist_ok=True)",
  "    name = 'AgCrSe2_trigonal' if 'Cr' in (formula or '') else ('Ag2Se_cubic' if 'cubic' in Path(src_cif).name.lower() else 'Ag2Se_orthorhombic')",
  "    base = Path('ag-chalcogenide-thermal/precomputed/relaxed')",
  "    rcif_src, rjson_src = base / f'{name}_relaxed.cif', base / f'{name}_relaxation.json'",
  "    if not (rcif_src.is_file() and rjson_src.is_file()):",
  "        return False",
  "    shutil.copy2(rcif_src, out_dir / 'relaxed.cif')",
  "    info = json.loads(rjson_src.read_text(encoding='utf-8'))",
  "    info['input'] = str(src_cif)",
  "    info['structure'] = (out_dir / 'relaxed.cif').as_posix()",
  "    info['data_origin'] = 'precomputed_demo'",
  "    (out_dir / 'relaxation.json').write_text(json.dumps(info, indent=2) + '\\n', encoding='utf-8')",
  "    return True",
  "",
  "def run_relax_or_demo(src_cif, out_dir, formula, use_demo, timeout=480):",
  "    rel_cif, rel_json = out_dir / 'relaxed.cif', out_dir / 'relaxation.json'",
  "    if doctor_skill('structure-optimization', 'relax-structure').returncode == 0:",
  "        res = run_skill('structure-optimization', 'relax-structure', ['--input', str(src_cif), '--relax-cell', '--fmax', '0.03', '--max-steps', '500', '--out-dir', out_dir.as_posix()], timeout=timeout)",
  "        if res.returncode in (0, 3) and rel_cif.is_file() and rel_json.is_file():",
  "            return True, None",
  "        return False, (res.stderr or res.stdout or f'exit {res.returncode}')",
  "    if use_demo and _copy_demo_relaxed(src_cif, out_dir, formula):",
  "        return True, 'precomputed_demo'",
  "    return False, 'structure-optimization .venv is not installed and useDemoData is false'",
  "",
  "def run_kappa_or_demo(rel_cif, out_dir, formula, use_demo, timeout=240):",
  "    kjson = out_dir / 'thermal_conductivity.json'",
  "    if doctor_skill('thermal-conductivity', 'predict-conductivity').returncode == 0:",
  "        res = run_skill('thermal-conductivity', 'predict-conductivity', ['--input', rel_cif.as_posix(), '--method', 'both', '--temperature', '300', '--out-dir', out_dir.as_posix()], timeout=timeout)",
  "        if res.returncode == 0 and kjson.is_file():",
  "            return True, None",
  "        return False, (res.stderr or res.stdout or f'exit {res.returncode}')",
  "    demo_screen = Path('ag-chalcogenide-thermal/precomputed/screening_300k_demo.json')",
  "    if use_demo and demo_screen.is_file():",
  "        out_dir.mkdir(parents=True, exist_ok=True)",
  "        doc = json.loads(demo_screen.read_text(encoding='utf-8'))",
  "        rows = doc.get('rows') or []",
  "        key_want = 'Cr' if 'Cr' in (formula or '') else 'Ag2Se'",
  "        picked = [dict(r) for r in rows if (key_want in (r.get('formula') or ''))] or rows[:2]",
  "        h = sha256(rel_cif)",
  "        for r in picked:",
  "            r['input'] = rel_cif.as_posix()",
  "            r['input_identity'] = {'path': rel_cif.as_posix(), 'sha256': h}",
  "        doc['rows'] = picked",
  "        doc['failures'] = []",
  "        doc['data_origin'] = 'precomputed_demo'",
  "        kjson.write_text(json.dumps(doc, indent=2) + '\\n', encoding='utf-8')",
  "        return True, 'precomputed_demo'",
  "    return False, 'thermal-conductivity .venv is not installed and useDemoData is false'",
  "",
  "def run_phonon_or_demo(rel_cif, out_dir, use_demo, timeout=480):",
  "    pjson, ppng = out_dir / 'phonon.json', out_dir / 'dispersion.png'",
  "    if doctor_skill('phonon-analysis', 'calculate-phonon').returncode == 0:",
  "        res = run_skill('phonon-analysis', 'calculate-phonon', ['--input', rel_cif.as_posix(), '--supercell', '2', '2', '2', '--out-dir', out_dir.as_posix()], timeout=timeout)",
  "        if res.returncode == 0 and pjson.is_file():",
  "            return True, None",
  "        return False, (res.stderr or res.stdout or f'exit {res.returncode}')",
  "    demo_dir = Path('ag-chalcogenide-thermal/precomputed/transport_demo')",
  "    if use_demo and (demo_dir / 'phonon.json').is_file():",
  "        out_dir.mkdir(parents=True, exist_ok=True)",
  "        for fname in ('dispersion.csv', 'dispersion.png'):",
  "            if (demo_dir / fname).is_file():",
  "                shutil.copy2(demo_dir / fname, out_dir / fname)",
  "        pinfo = json.loads((demo_dir / 'phonon.json').read_text(encoding='utf-8'))",
  "        pinfo['data_origin'] = 'precomputed_demo'",
  "        pjson.write_text(json.dumps(pinfo, indent=2) + '\\n', encoding='utf-8')",
  "        return True, 'precomputed_demo'",
  "    return False, 'phonon-analysis .venv is not installed and useDemoData is false'",
  "",
  "def chemical_subsystems(elements):",
  "    uniq = sorted({e for e in elements if e})",
  "    return ['-'.join(combo) for r in range(1, len(uniq) + 1) for combo in itertools.combinations(uniq, r)]",
  "",
  "def generate_candidates_for_dir(design_dir, material, target, budget, use_demo):",
  "    formula = pick_formula(material, target)",
  "    design_dir.mkdir(parents=True, exist_ok=True)",
  "    known = [p for p in ('ag-chalcogenide-thermal/structures/Ag2Se_orthorhombic.cif', 'ag-chalcogenide-thermal/references/crystal_pool/mc3d-Ag2Se-Cmcm.cif', 'ag-chalcogenide-thermal/references/crystal_pool/mc3d-Ag2Se-1.cif') if use_demo and Path(p).is_file()]",
  "    doc = doctor_skill('crystal-generation', 'generate-crystals')",
  "    origin_mode, data_origin, structures = 'live_crystallm', 'generated_candidate', []",
  "    if doc.returncode == 0:",
  "        cmd = ['--formula', formula, '--num-samples', str(budget), '--max-new-tokens', '800', '--out-dir', str(design_dir)]",
  "        if known:",
  "            cmd.extend(['--known-structures', *known])",
  "        run_skill('crystal-generation', 'generate-crystals', cmd, timeout=540)",
  "        gen_file = design_dir / 'generation.json'",
  "        if gen_file.is_file():",
  "            for item in json.loads(gen_file.read_text(encoding='utf-8')).get('structures', [])[:budget]:",
  "                if Path(item['structure']['path']).is_file():",
  "                    structures.append(item)",
  "    if not structures:",
  "        if not use_demo:",
  "            raise RuntimeError('CrystaLLM model/env is unavailable and useDemoData is false; supply candidate CIFs in the workspace.')",
  "        demo_gen = Path('ag-chalcogenide-thermal/precomputed/design_demo/generation.json')",
  "        (design_dir / 'candidates').mkdir(parents=True, exist_ok=True)",
  "        if demo_gen.is_file():",
  "            origin_mode, data_origin = 'precomputed_design_demo', 'precomputed_demo'",
  "            for item in json.loads(demo_gen.read_text(encoding='utf-8')).get('structures', [])[:budget]:",
  "                src = Path(item['structure']['path'])",
  "                if src.is_file():",
  "                    dst = design_dir / 'candidates' / src.name",
  "                    shutil.copy2(src, dst)",
  "                    cloned = dict(item)",
  "                    cloned['structure'] = {'path': dst.as_posix(), 'sha256': sha256(dst)}",
  "                    cloned['data_origin'] = 'precomputed_demo'",
  "                    structures.append(cloned)",
  "        else:",
  "            origin_mode, data_origin = 'workspace_seed_fallback', 'synthetic_demo'",
  "            for idx, raw_p in enumerate(['ag-chalcogenide-thermal/structures/Ag2Se_orthorhombic.cif', 'ag-chalcogenide-thermal/structures/AgCrSe2_trigonal.cif'][:budget], 1):",
  "                src = Path(raw_p)",
  "                if src.is_file():",
  "                    dst = design_dir / 'candidates' / src.name",
  "                    shutil.copy2(src, dst)",
  "                    h = sha256(dst)",
  "                    structures.append({'candidate_id': f'seed-{idx:02d}-{h[:8]}', 'formula': src.stem.split('_')[0], 'elements': parse_cif_elements(dst), 'origin_type': 'database', 'origins': [raw_p], 'structure': {'path': dst.as_posix(), 'sha256': h}, 'structure_version': 1, 'data_origin': 'synthetic_demo'})",
  "    if not structures:",
  "        raise RuntimeError('No valid candidate CIFs generated or found in workspace.')",
  "    return formula, origin_mode, data_origin, structures",
].join("\n");

const INVERSE_DESIGN_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "material = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].strip() else 'Ag-based chalcogenides'",
  "target = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2].strip() else 'lattice thermal conductivity at 300 K'",
  "try:",
  "    temp_k = float(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3].strip() else 300.0",
  "except ValueError:",
  "    temp_k = 300.0",
  "try:",
  "    budget = max(1, min(20, int(float(sys.argv[4])))) if len(sys.argv) > 4 and sys.argv[4].strip() else 2",
  "except ValueError:",
  "    budget = 2",
  "use_demo = as_bool(sys.argv[5] if len(sys.argv) > 5 else None, True)",
  "",
  "DESIGN_DIR = Path('results/thermal-conductivity/design')",
  "MANIFEST_PATH = DESIGN_DIR / 'manifest.json'",
  "try:",
  "    init_py = find_skill('thermal-conductivity-research') / 'scripts/init_research.py'",
  "    py = os.environ.get('SCIMESH_SCIENCE_PYTHON') or sys.executable",
  "    subprocess.run([py, '-B', str(init_py), '--run-id', 'workflow-thermal', '--material-system', material, '--target', target, '--temperature', str(temp_k), '--candidate-budget', str(budget)], env={**os.environ, 'SCIMESH_WORKSPACE_ROOT': os.getcwd(), 'PYTHONUTF8': '1'}, capture_output=True, text=True, timeout=30)",
  "except Exception:",
  "    pass",
  "",
  "formula, origin_mode, data_origin, structures = generate_candidates_for_dir(DESIGN_DIR, material, target, budget, use_demo)",
  "manifest = {'schema_version': 1, 'material_system': material, 'formula': formula, 'target': target, 'temperature_K': 300 if temp_k <= 0 else temp_k, 'candidate_budget': budget, 'origin_mode': origin_mode, 'data_origin': data_origin, 'structures': structures}",
  "MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out({'ok': True, 'formula': formula, 'origin_mode': origin_mode, 'data_origin': data_origin, 'candidate_count': len(structures), 'manifest': str(MANIFEST_PATH.as_posix()), 'candidate_cifs': [s['structure']['path'] for s in structures]})",
].join("\n");

const INVERSE_SIMULATE_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "MANIFEST_PATH = Path('results/thermal-conductivity/design/manifest.json')",
  "RELAX_ROOT = Path('results/thermal-conductivity/relaxation')",
  "PHONON_ROOT = Path('results/thermal-conductivity/phonon')",
  "KAPPA_ROOT = Path('results/thermal-conductivity/kappa')",
  "SCREEN_DIR = Path('results/thermal-conductivity/screening')",
  "TRANSPORT_DIR = Path('results/thermal-conductivity/transport')",
  "",
  "def parse_target(target_text):",
  "    cleaned = re.sub(r'\\b\\d+(?:\\.\\d+)?\\s*[Kk]\\b', '', target_text or '')",
  "    nums = [float(x) for x in re.findall(r'\\b\\d+(?:\\.\\d+)?\\b', cleaned) if float(x) > 0]",
  "    if len(nums) >= 2:",
  "        lo, hi = min(nums[0], nums[1]), max(nums[0], nums[1])",
  "        if lo < hi:",
  "            return {'kind': 'range', 'min': lo, 'max': hi}",
  "    return {'kind': 'point', 'value': nums[0]} if nums else {'kind': 'point', 'value': 1.0}",
  "",
  "manifest = json.loads(MANIFEST_PATH.read_text(encoding='utf-8'))",
  "run_bte = as_bool(sys.argv[5] if len(sys.argv) > 5 else None, False)",
  "use_demo = as_bool(sys.argv[6] if len(sys.argv) > 6 else None, True)",
  "SCREEN_DIR.mkdir(parents=True, exist_ok=True)",
  "screen_candidates, phonon_analyses, details = [], [], {}",
  "for item in manifest.get('structures', []):",
  "    cid = item['candidate_id']",
  "    orig_cif = item['structure']['path']",
  "    rel_dir, pho_dir, kap_dir = RELAX_ROOT / cid, PHONON_ROOT / cid, KAPPA_ROOT / cid",
  "    formula_val = item.get('formula') or (parse_cif_formula(orig_cif) if Path(orig_cif).is_file() else 'Ag2Se')",
  "    run_relax_or_demo(orig_cif, rel_dir, formula_val, use_demo, timeout=480)",
  "    rel_json, rel_cif = rel_dir / 'relaxation.json', rel_dir / 'relaxed.cif'",
  "    rec = {'candidate_id': cid, 'formula': formula_val, 'elements': item.get('elements', ['Ag', 'Se']), 'structure_version': item.get('structure_version', 1), 'origin_type': item.get('origin_type', 'generated'), 'structure': item['structure']}",
  "    if item.get('origin_type') == 'generated' and item.get('generation'):",
  "        rec['generation'] = item['generation']",
  "    else:",
  "        rec['origins'] = item.get('origins', [orig_cif])",
  "    if rel_json.is_file() and rel_cif.is_file():",
  "        rec['relaxation'] = {'path': rel_json.as_posix(), 'sha256': sha256(rel_json)}",
  "        run_phonon_or_demo(rel_cif, pho_dir, use_demo, timeout=480)",
  "        ok_k, _ = run_kappa_or_demo(rel_cif, kap_dir, formula_val, use_demo, timeout=240)",
  "        kap_json = kap_dir / 'thermal_conductivity.json'",
  "        if ok_k and kap_json.is_file():",
  "            rec['prediction'] = {'path': kap_json.as_posix(), 'sha256': sha256(kap_json)}",
  "    screen_candidates.append(rec)",
  "    pho_json, pho_png = pho_dir / 'phonon.json', pho_dir / 'dispersion.png'",
  "    pho_info = json.loads(pho_json.read_text(encoding='utf-8')) if pho_json.is_file() else {}",
  "    if pho_json.is_file() and pho_info.get('status') == 'completed':",
  "        phonon_analyses.append({'candidate_id': cid, 'artifact': {'path': pho_json.as_posix(), 'sha256': sha256(pho_json)}})",
  "    details[cid] = {'relaxed_cif': rel_cif.as_posix() if rel_cif.is_file() else None, 'relaxation_json': rel_json.as_posix() if rel_json.is_file() else None, 'phonon_json': pho_json.as_posix() if pho_json.is_file() else None, 'dispersion_png': pho_png.as_posix() if pho_png.is_file() else None, 'min_frequency_THz': pho_info.get('min_frequency_THz')}",
  "",
  "elem_sets = [set(c['elements']) for c in screen_candidates if c.get('elements')]",
  "req = sorted(set.intersection(*elem_sets)) if elem_sets else ['Ag']",
  "if not req:",
  "    req = ['Ag']",
  "input_manifest = {'schema_version': 1, 'required_elements': req, 'excluded_elements': [], 'temperature_K': 300, 'property': 'lattice_thermal_conductivity', 'unit': 'W/(m K)', 'target': parse_target(manifest.get('target', '')), 'recommendation_limit': 3, 'candidates': screen_candidates}",
  "manifest_file = SCREEN_DIR / 'screening_input.json'",
  "manifest_file.write_text(json.dumps(input_manifest, indent=2) + '\\n', encoding='utf-8')",
  "rank_res = run_skill('thermal-screening', 'rank-candidates', ['--manifest', manifest_file.as_posix(), '--out-dir', SCREEN_DIR.as_posix()], timeout=120)",
  "if rank_res.returncode != 0:",
  "    raise RuntimeError(f'thermal-screening failed: {rank_res.stderr or rank_res.stdout}')",
  "phonon_idx = SCREEN_DIR / 'phonon_index.json'",
  "phonon_idx.write_text(json.dumps({'schema_version': 1, 'analyses': phonon_analyses}, indent=2) + '\\n', encoding='utf-8')",
  "screening_doc = json.loads((SCREEN_DIR / 'screening.json').read_text(encoding='utf-8'))",
  "shortlist = screening_doc.get('shortlist') or screening_doc.get('candidates') or []",
  "top_id = shortlist[0]['candidate_id'] if shortlist else None",
  "top_info = details.get(top_id, {}) if top_id else {}",
  "transport_json_path, transport_png_path, bte_mode = None, None, 'skipped'",
  "stable_top = [row for row in shortlist if isinstance(details.get(row['candidate_id'], {}).get('min_frequency_THz'), (int, float)) and details[row['candidate_id']]['min_frequency_THz'] >= -0.05]",
  "if run_bte:",
  "    if stable_top:",
  "        bte_cif = details[stable_top[0]['candidate_id']]['relaxed_cif']",
  "        run_skill('thermal-conductivity', 'calculate-transport', ['--input', bte_cif, '--temperature', '300', '--timeout-seconds', '900', '--out-dir', TRANSPORT_DIR.as_posix()], timeout=960)",
  "        if (TRANSPORT_DIR / 'transport.json').is_file() and json.loads((TRANSPORT_DIR / 'transport.json').read_text(encoding='utf-8')).get('status') == 'completed':",
  "            transport_json_path, bte_mode = (TRANSPORT_DIR / 'transport.json').as_posix(), 'live_mattersim_phono3py'",
  "        if transport_json_path and (TRANSPORT_DIR / 'transport_summary.png').is_file():",
  "            transport_png_path = (TRANSPORT_DIR / 'transport_summary.png').as_posix()",
  "    if transport_json_path is None and use_demo and Path('ag-chalcogenide-thermal/precomputed/transport_demo/transport.json').is_file():",
  "        transport_json_path = 'ag-chalcogenide-thermal/precomputed/transport_demo/transport.json'",
  "        transport_png_path = 'ag-chalcogenide-thermal/precomputed/transport_demo/transport_summary.png'",
  "        bte_mode = 'precomputed_demo_baseline'",
  "summary = {'top_candidate': top_id, 'origin_mode': manifest.get('origin_mode'), 'data_origin': manifest.get('data_origin'), 'candidates': details, 'phonon_index': phonon_idx.as_posix(), 'screening_json': (SCREEN_DIR / 'screening.json').as_posix(), 'comparison_csv': (SCREEN_DIR / 'comparison.csv').as_posix(), 'bte_mode': bte_mode, 'transport_json': transport_json_path, 'transport_summary_png': transport_png_path}",
  "(SCREEN_DIR / 'summary.json').write_text(json.dumps(summary, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out({'ok': True, 'top_candidate': top_id, 'relaxed_cif': top_info.get('relaxed_cif'), 'dispersion_png': top_info.get('dispersion_png'), 'screening_json': summary['screening_json'], 'comparison_csv': summary['comparison_csv'], 'summary_json': (SCREEN_DIR / 'summary.json').as_posix(), 'transport_json': transport_json_path, 'transport_summary_png': transport_png_path, 'bte_mode': bte_mode})",
].join("\n");

const RESOLVE_QUERY_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "material = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].strip() else 'Ag2Se'",
  "formula = pick_formula(material)",
  "elems = sorted(set(re.findall(r'[A-Z][a-z]?', formula))) or ['Ag', 'Se']",
  "chemsys_m = re.search(r'\\b([A-Z][a-z]?(?:-[A-Z][a-z]?){1,3})\\b', material)",
  "if chemsys_m:",
  "    elems = sorted({e for e in chemsys_m.group(1).split('-') if e})",
  "subsystems = chemical_subsystems(elems)[:15]",
  "chemsys = '-'.join(sorted(elems))",
  "out_dir = Path('results/research-analysis')",
  "out_dir.mkdir(parents=True, exist_ok=True)",
  "info = {'material_system': material, 'formula': formula, 'chemsys': chemsys, 'elements': elems, 'subsystems': subsystems}",
  "(out_dir / 'query_scope.json').write_text(json.dumps(info, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out(info)",
].join("\n");

const KAPPA_ANALYSIS_SCRIPT = [
  PY_COMMON_HEADER,
  "import csv, statistics, struct, zlib",
  "",
  "def _write_fallback_png(path, stats_rows):",
  "    w, h = 640, 320",
  "    rows_px = [bytearray([248, 250, 252] * w) for _ in range(h)]",
  "    vals = [max(0.0, float(s.get('mean_kappa_W_mK') or 0)) for s in stats_rows] or [1.0]",
  "    vmax = max(max(vals), 1.0) * 1.15",
  "    bar_w = max(24, min(90, (w - 80) // max(1, len(vals) * 2)))",
  "    step_x = (w - 80) // max(1, len(vals))",
  "    for idx, val in enumerate(vals):",
  "        x0 = 40 + idx * step_x + max(0, (step_x - bar_w) // 2)",
  "        bh = max(4, int((val / vmax) * (h - 70)))",
  "        for y in range(h - 40 - bh, h - 40):",
  "            row = rows_px[y]",
  "            for x in range(x0, min(w - 20, x0 + bar_w)):",
  "                off = x * 3",
  "                row[off], row[off + 1], row[off + 2] = 37, 99, 235",
  "    raw = b''.join(b'\\x00' + bytes(r) for r in rows_px)",
  "    def chunk(tag, data):",
  "        return struct.pack('!I', len(data)) + tag + data + struct.pack('!I', zlib.crc32(tag + data) & 0xffffffff)",
  "    png = b'\\x89PNG\\r\\n\\x1a\\n' + chunk(b'IHDR', struct.pack('!IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')",
  "    Path(path).write_bytes(png)",
  "",
  "out_dir = Path('results/research-analysis')",
  "out_dir.mkdir(parents=True, exist_ok=True)",
  "ctx = read_ctx()",
  "mp_out = find_node_outputs(ctx, 'mp_materials_query') or {}",
  "mp_records = []",
  "for block in (mp_out.get('content') or []):",
  "    txt = (block.get('text', '') if isinstance(block, dict) else '').strip()",
  "    if not (txt.startswith('{') or txt.startswith('[')):",
  "        continue",
  "    try:",
  "        parsed = json.loads(txt)",
  "    except Exception:",
  "        continue",
  "    if isinstance(parsed, dict):",
  "        items = parsed.get('data')",
  "        if isinstance(items, list):",
  "            mp_records.extend(items)",
  "        elif parsed.get('material_id'):",
  "            mp_records.append(parsed)",
  "    elif isinstance(parsed, list):",
  "        mp_records.extend(parsed)",
  "mp_path = out_dir / 'mp_materials.json'",
  "mp_path.write_text(json.dumps({'status': 'success', 'count': len(mp_records), 'data': mp_records}, indent=2) + '\\n', encoding='utf-8')",
  "",
  "use_demo = as_bool(sys.argv[4] if len(sys.argv) > 4 else None, True)",
  "csv_arg = sys.argv[5].strip() if len(sys.argv) > 5 and sys.argv[5].strip() else ''",
  "candidates = [Path(csv_arg)] if csv_arg else []",
  "if use_demo:",
  "    candidates.append(Path('ag-chalcogenide-thermal/data/ag_chalcogenide_kappa_measurements.csv'))",
  "csv_path = next((p for p in candidates if p.is_file()), None)",
  "if csv_path is None:",
  "    raise RuntimeError('No thermal conductivity measurement CSV found in workspace and useDemoData is false.')",
  "",
  "rows = list(csv.DictReader(csv_path.open('r', encoding='utf-8', errors='replace')))",
  "by_formula = {}",
  "for r in rows:",
  "    f = (r.get('formula') or r.get('Formula') or 'Unknown').strip()",
  "    try:",
  "        kl = float(r.get('kappa_lattice_W_mK') or r.get('kappa_total_W_mK') or '')",
  "    except ValueError:",
  "        continue",
  "    by_formula.setdefault(f, []).append((kl, float(r.get('temperature_K') or 300), r.get('data_origin', 'workspace')))",
  "stats = []",
  "for formula, vals in sorted(by_formula.items()):",
  "    ks = [v[0] for v in vals]",
  "    stats.append({'formula': formula, 'count': len(ks), 'mean_kappa_W_mK': round(statistics.mean(ks), 4), 'min_kappa_W_mK': round(min(ks), 4), 'max_kappa_W_mK': round(max(ks), 4), 'origins': sorted({v[2] for v in vals})})",
  "plot_path = out_dir / 'kappa_comparison.png'",
  "try:",
  "    import matplotlib",
  "    matplotlib.use('Agg')",
  "    import matplotlib.pyplot as plt",
  "    fig, ax = plt.subplots(figsize=(7.2, 4.2))",
  "    if stats:",
  "        ax.bar([s['formula'] for s in stats], [s['mean_kappa_W_mK'] for s in stats], color='#2563eb')",
  "        ax.axhline(1.0, color='#f59e0b', linestyle='--', lw=1.2, label='1.0 W/(m K) threshold')",
  "        ax.set_ylabel('Mean thermal conductivity [W/(m K)]')",
  "        ax.set_title('Phase-resolved thermal conductivity comparison')",
  "        ax.tick_params(axis='x', rotation=25)",
  "        ax.grid(axis='y', linestyle='--', alpha=0.35)",
  "        ax.legend(fontsize=8)",
  "    else:",
  "        ax.text(0.5, 0.5, 'No numeric W/(m K) rows parsed', ha='center', va='center')",
  "    fig.tight_layout()",
  "    fig.savefig(plot_path, dpi=160, bbox_inches='tight')",
  "    plt.close(fig)",
  "except ImportError:",
  "    _write_fallback_png(plot_path, stats)",
  "summary = {'csv_path': csv_path.as_posix(), 'row_count': len(rows), 'mp_material_count': len(mp_records), 'group_stats': stats, 'plot_path': plot_path.as_posix(), 'mp_materials_path': mp_path.as_posix()}",
  "(out_dir / 'analysis_summary.json').write_text(json.dumps(summary, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out(summary)",
].join("\n");

const CRYSTAL_GENERATE_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "material = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].strip() else 'Ag2Se'",
  "try:",
  "    budget = max(1, min(20, int(float(sys.argv[2])))) if len(sys.argv) > 2 and sys.argv[2].strip() else 2",
  "except ValueError:",
  "    budget = 2",
  "use_demo = as_bool(sys.argv[3] if len(sys.argv) > 3 else None, True)",
  "DESIGN_DIR = Path('results/crystal-design')",
  "formula, origin_mode, data_origin, structures = generate_candidates_for_dir(DESIGN_DIR, material, '', budget, use_demo)",
  "all_elems = sorted({e for s in structures for e in (s.get('elements') or [])}) or ['Ag', 'Se']",
  "subsystems = chemical_subsystems(all_elems)[:15]",
  "manifest = {'schema_version': 1, 'material_system': material, 'formula': formula, 'origin_mode': origin_mode, 'data_origin': data_origin, 'elements': all_elems, 'subsystems': subsystems, 'structures': structures}",
  "gen_out = DESIGN_DIR / 'generation.json'",
  "gen_out.write_text(json.dumps(manifest, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out({'ok': True, 'formula': formula, 'elements': all_elems, 'subsystems': subsystems, 'manifest': gen_out.as_posix(), 'candidate_count': len(structures)})",
].join("\n");

const CRYSTAL_RELAX_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "use_demo = as_bool(sys.argv[1] if len(sys.argv) > 1 else None, True)",
  "DESIGN_DIR = Path('results/crystal-design')",
  "RELAX_DIR = DESIGN_DIR / 'relaxation'",
  "gen_data = json.loads((DESIGN_DIR / 'generation.json').read_text(encoding='utf-8'))",
  "relaxed_items = []",
  "for item in gen_data.get('structures', []):",
  "    cid = item['candidate_id']",
  "    src_cif = item['structure']['path']",
  "    rdir = RELAX_DIR / cid",
  "    formula_val = item.get('formula') or (parse_cif_formula(src_cif) if Path(src_cif).is_file() else 'Ag2Se')",
  "    ok_rel, _ = run_relax_or_demo(src_cif, rdir, formula_val, use_demo, timeout=480)",
  "    rel_cif = rdir / 'relaxed.cif'",
  "    if ok_rel and rel_cif.is_file():",
  "        relaxed_items.append({'candidate_id': cid, 'formula': formula_val, 'elements': item.get('elements') or parse_cif_elements(rel_cif), 'relaxed_cif': rel_cif.as_posix(), 'relaxation_json': (rdir / 'relaxation.json').as_posix(), 'data_origin': item.get('data_origin', gen_data.get('data_origin'))})",
  "if not relaxed_items:",
  "    raise RuntimeError('No structures relaxed successfully in crystal-design.')",
  "out_path = DESIGN_DIR / 'relaxed_manifest.json'",
  "out_path.write_text(json.dumps({'items': relaxed_items}, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out({'relaxed_count': len(relaxed_items), 'relaxed_manifest': out_path.as_posix(), 'primary_cif': relaxed_items[0]['relaxed_cif']})",
].join("\n");

const HULL_STABILITY_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "DESIGN_DIR = Path('results/crystal-design')",
  "STAB_DIR = DESIGN_DIR / 'stability'",
  "try:",
  "    cutoff = float(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].strip() else 0.10",
  "except ValueError:",
  "    cutoff = 0.10",
  "ctx = read_ctx()",
  "loop_out = find_node_outputs(ctx, 'mp_subsystems_loop') or {}",
  "mp_payloads = [it['mp_fetch'] for it in (loop_out.get('results') or []) if isinstance(it, dict) and it.get('mp_fetch')]",
  "phases_path = DESIGN_DIR / 'mp_phases.json'",
  "if mp_payloads:",
  "    phases_path.write_text(json.dumps(mp_payloads, indent=2) + '\\n', encoding='utf-8')",
  "elif not phases_path.is_file() or phases_path.stat().st_size == 0:",
  "    raise RuntimeError('Materials Project MCP returned no competing-phase payloads; ensure materials-project MCP is enabled and connected.')",
  "relaxed = json.loads((DESIGN_DIR / 'relaxed_manifest.json').read_text(encoding='utf-8'))",
  "doc_ehull = doctor_skill('phase-stability', 'evaluate-ehull')",
  "if doc_ehull.returncode != 0:",
  "    raise RuntimeError('phase-stability runtime (.venv) is not ready for evaluate-ehull: configure the science virtual environment before running live MatterSim Mode B hull evaluation.')",
  "evaluations = []",
  "errors = []",
  "for item in relaxed.get('items', []):",
  "    cid = item['candidate_id']",
  "    out_sub = STAB_DIR / cid",
  "    res = run_skill('phase-stability', 'evaluate-ehull', ['--input', item['relaxed_cif'], '--mp-phases', phases_path.as_posix(), '--mp-cutoff-ev', str(cutoff), '--out-dir', out_sub.as_posix()], timeout=900)",
  "    stab_json = out_sub / 'stability.json'",
  "    if res.returncode != 0 or not stab_json.is_file():",
  "        errors.append(f'{cid}: {res.stderr or res.stdout}')",
  "        continue",
  "    stab_doc = json.loads(stab_json.read_text(encoding='utf-8'))",
  "    evaluations.append({'candidate_id': cid, 'energy_above_hull_eV_per_atom': stab_doc.get('energy_above_hull_eV_per_atom'), 'stable_on_hull': stab_doc.get('stable_on_hull'), 'near_hull_0p05_eV': stab_doc.get('near_hull_0p05_eV'), 'stability_json': stab_json.as_posix(), 'competing_phases_csv': (out_sub / 'competing_phases.csv').as_posix(), 'phase_hull_png': (out_sub / 'phase_hull.png').as_posix(), 'reference_coverage': stab_doc.get('reference_coverage')})",
  "if not evaluations:",
  "    raise RuntimeError('evaluate-ehull failed for all candidates: ' + '; '.join(errors))",
  "summary_path = DESIGN_DIR / 'summary.json'",
  "summary_path.write_text(json.dumps({'mp_phases_json': phases_path.as_posix(), 'evaluations': evaluations, 'errors': errors}, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out({'evaluation_count': len(evaluations), 'mp_phases_json': phases_path.as_posix(), 'summary_json': summary_path.as_posix(), 'primary_ehull': evaluations[0].get('energy_above_hull_eV_per_atom') if evaluations else None})",
].join("\n");

const SCREEN_RELAX_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "OUT = Path('results/ai4kappa-screening')",
  "OUT.mkdir(parents=True, exist_ok=True)",
  "material = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].strip() else 'Ag-based chalcogenides'",
  "budget = max(1, min(20, int(float(sys.argv[3])))) if len(sys.argv) > 3 and sys.argv[3].strip() else 2",
  "use_demo = as_bool(sys.argv[4] if len(sys.argv) > 4 else None, True)",
  "cifs = sorted(p for p in Path('.').glob('**/*.cif') if not any(part in {'.git', '.venv', 'results', 'ag-chalcogenide-thermal'} for part in p.parts))[:budget]",
  "candidates = [{'candidate_id': f'ws-{i:02d}-{sha256(p)[:8]}', 'path': p.as_posix(), 'data_origin': 'workspace'} for i, p in enumerate(cifs, 1)]",
  "if not candidates and use_demo:",
  "    seed = Path('ag-chalcogenide-thermal/structures/Ag2Se_orthorhombic.cif')",
  "    if seed.is_file():",
  "        candidates.append({'candidate_id': 'demo-Ag2Se', 'path': seed.as_posix(), 'data_origin': 'synthetic_demo'})",
  "    demo_gen = Path('ag-chalcogenide-thermal/precomputed/design_demo/generation.json')",
  "    if demo_gen.is_file():",
  "        for item in json.loads(demo_gen.read_text(encoding='utf-8')).get('structures', []):",
  "            p = Path(item['structure']['path'])",
  "            if p.is_file() and len(candidates) < budget:",
  "                candidates.append({'candidate_id': item['candidate_id'], 'path': p.as_posix(), 'data_origin': 'precomputed_demo'})",
  "if not candidates:",
  "    raise RuntimeError('No workspace CIFs found for AI4Kappa screening and useDemoData is false.')",
  "relaxed = []",
  "for c in candidates:",
  "    rdir = OUT / 'relaxation' / c['candidate_id']",
  "    formula_val = parse_cif_formula(c['path'])",
  "    ok_rel, _ = run_relax_or_demo(c['path'], rdir, formula_val, use_demo, timeout=480)",
  "    rcif, rjson = rdir / 'relaxed.cif', rdir / 'relaxation.json'",
  "    if ok_rel and rcif.is_file():",
  "        relaxed.append({**c, 'formula': parse_cif_formula(rcif), 'elements': parse_cif_elements(rcif), 'relaxed_cif': rcif.as_posix(), 'relaxation_json': rjson.as_posix(), 'structure': {'path': c['path'], 'sha256': sha256(c['path'])}})",
  "if not relaxed:",
  "    raise RuntimeError('Relaxation failed for all candidate structures.')",
  "man = OUT / 'relaxed_manifest.json'",
  "man.write_text(json.dumps({'material_system': material, 'items': relaxed}, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out({'relaxed_count': len(relaxed), 'relaxed_manifest': man.as_posix()})",
].join("\n");

const SCREEN_PREDICT_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "OUT = Path('results/ai4kappa-screening')",
  "temp_k = float(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].strip() else 300.0",
  "use_demo = as_bool(sys.argv[3] if len(sys.argv) > 3 else None, True)",
  "relaxed = json.loads((OUT / 'relaxed_manifest.json').read_text(encoding='utf-8'))",
  "preds = []",
  "for item in relaxed['items']:",
  "    kdir = OUT / 'kappa' / item['candidate_id']",
  "    ok_k, origin_override = run_kappa_or_demo(Path(item['relaxed_cif']), kdir, item.get('formula', 'Ag2Se'), use_demo, timeout=240)",
  "    kjson = kdir / 'thermal_conductivity.json'",
  "    if ok_k and kjson.is_file():",
  "        rec = {**item, 'prediction_json': kjson.as_posix()}",
  "        if origin_override:",
  "            rec['data_origin'] = origin_override",
  "        preds.append(rec)",
  "if not preds:",
  "    raise RuntimeError('AI4Kappa predict-conductivity failed on all candidates.')",
  "mismatch = abs(temp_k - 300.0) > 1e-6",
  "pman = OUT / 'predictions_manifest.json'",
  "pman.write_text(json.dumps({'requested_temperature_K': temp_k, 'model_temperature_K': 300, 'temperature_mismatch_warning': mismatch, 'items': preds}, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out({'predicted_count': len(preds), 'temperature_mismatch_warning': mismatch, 'predictions_manifest': pman.as_posix()})",
].join("\n");

const SCREEN_RANK_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "OUT = Path('results/ai4kappa-screening')",
  "SDIR = OUT / 'screening'",
  "SDIR.mkdir(parents=True, exist_ok=True)",
  "target = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].strip() else '1.0'",
  "nums = [float(x) for x in re.findall(r'\\b\\d+(?:\\.\\d+)?\\b', re.sub(r'\\b\\d+(?:\\.\\d+)?\\s*[Kk]\\b', '', target)) if float(x) > 0]",
  "target_spec = {'kind': 'point', 'value': nums[0] if nums else 1.0}",
  "pman = json.loads((OUT / 'predictions_manifest.json').read_text(encoding='utf-8'))",
  "cands = [{'candidate_id': i['candidate_id'], 'formula': i['formula'], 'elements': i['elements'], 'structure_version': 1, 'origin_type': 'database', 'origins': [i['path']], 'structure': i['structure'], 'relaxation': {'path': i['relaxation_json'], 'sha256': sha256(i['relaxation_json'])}, 'prediction': {'path': i['prediction_json'], 'sha256': sha256(i['prediction_json'])}} for i in pman['items']]",
  "elem_sets = [set(c['elements']) for c in cands]",
  "req = sorted(set.intersection(*elem_sets)) if elem_sets and set.intersection(*elem_sets) else ['Ag']",
  "s_in = SDIR / 'screening_input.json'",
  "s_in.write_text(json.dumps({'schema_version': 1, 'required_elements': req, 'excluded_elements': [], 'temperature_K': 300, 'property': 'lattice_thermal_conductivity', 'unit': 'W/(m K)', 'target': target_spec, 'recommendation_limit': 5, 'candidates': cands}, indent=2) + '\\n', encoding='utf-8')",
  "res = run_skill('thermal-screening', 'rank-candidates', ['--manifest', s_in.as_posix(), '--out-dir', SDIR.as_posix()], timeout=120)",
  "if res.returncode != 0:",
  "    raise RuntimeError(f'rank-candidates failed: {res.stderr or res.stdout}')",
  "write_node_out({'screening_json': (SDIR / 'screening.json').as_posix(), 'comparison_csv': (SDIR / 'comparison.csv').as_posix()})",
].join("\n");

function latticeWorkflow(mode: "phonons" | "bte"): WorkflowNode {
  const importPaths = mode === "bte" ? ["phono3pyYaml", "fc2Path", "fc3Path"] : [];
  return {
    kind: "code",
    id: mode === "bte" ? "bte_transport" : "phonon_spectrum",
    dependsOn: [],
    language: "python",
    args: ["structurePath", "relaxationPath", "phononPath", "temperatureK", "useDemoData", ...importPaths].map((key) => `{{#inputs.${key}#}}`),
    timeoutSec: mode === "bte" ? 2500 : 1100,
    inputs: [],
    outputContract: { artifacts: [], requireEvidence: true },
    script: [
      PY_COMMON_HEADER,
      "cif, relaxation, phonons, temperature, demo, *force_constants = sys.argv[1:]",
      mode === "bte"
        ? "fallback = 'ag-chalcogenide-thermal/precomputed/transport_demo/primitive_input.cif'"
        : "fallback = 'ag-chalcogenide-thermal/structures/Ag2Se_cubic.cif'",
      "if not cif and as_bool(demo) and not any(force_constants): cif = fallback",
      "if not cif: raise ValueError('Select a crystal CIF or enable the built-in example')",
      "if any(force_constants) and not all(force_constants): raise ValueError('Imported BTE requires all three Phono3py files')",
      `options = ['--mode', '${mode}', '--input', cif, '--temperature', temperature or '300']`,
      "if relaxation: options += ['--relaxation', relaxation]",
      "if phonons: options += ['--phonons', phonons]",
      "if any(force_constants): options += ['--force-constants', *force_constants]",
      `proc = run_skill('thermal-conductivity', 'run-lattice-workflow', options, timeout=${mode === "bte" ? 2410 : 1060})`,
      "if proc.returncode: raise RuntimeError((proc.stdout + proc.stderr)[-1200:])",
      "result = json.loads(proc.stdout)",
      "result['_artifacts'] = result.pop('artifacts')",
      "write_node_out(result)",
    ].join("\n"),
  };
}

function latticeFile(key: string, label: string): WorkflowInputField {
  return { key, label, fieldType: "filePath", required: false, defaultValue: "" };
}

const LATTICE_FIELDS: WorkflowInputField[] = [
  ...DEFAULT_SCOPE_FIELDS.filter(({ key }) => key !== "candidateBudget"),
  latticeFile("structurePath", "Target crystal structure (CIF)"),
  latticeFile("relaxationPath", "Matching relaxation record (optional)"),
  latticeFile("phononPath", "Matching phonon record (optional)"),
];

const SYNTH_CHECK_SCRIPT = [
  PY_COMMON_HEADER,
  "",
  "OUT = Path('results/synthesis-plan')",
  "OUT.mkdir(parents=True, exist_ok=True)",
  "use_demo = as_bool(sys.argv[2] if len(sys.argv) > 2 else None, True)",
  "doc = doctor_skill('synthesis-planning', 'check-plan')",
  "plan_in = OUT / 'plan.json' if (OUT / 'plan.json').is_file() and (OUT / 'evidence.json').is_file() else None",
  "ev_in = OUT / 'evidence.json' if plan_in else None",
  "if plan_in is None:",
  "    ws_plans = sorted(OUT.glob('plan*.json'))",
  "    ws_evs = sorted(OUT.glob('evidence*.json'))",
  "    if ws_plans and ws_evs:",
  "        plan_in, ev_in = ws_plans[0], ws_evs[0]",
  "if plan_in is None and use_demo:",
  "    for pp, ep in ((Path('ag-chalcogenide-thermal/evidence/analogue_plan_sample.json'), Path('ag-chalcogenide-thermal/evidence/analogue_evidence_sample.json')), (Path('ag-chalcogenide-thermal/evidence/ag2se_plan_sample.json'), Path('ag-chalcogenide-thermal/evidence/ag2se_synthesis_evidence.json'))):",
  "        if pp.is_file() and ep.is_file():",
  "            plan_in, ev_in = pp, ep",
  "            break",
  "if not plan_in or not ev_in:",
  "    raise RuntimeError('No paired synthesis plan/evidence JSON files found in workspace and useDemoData is false.')",
  "checked = run_skill('synthesis-planning', 'check-plan', ['--plan', plan_in.as_posix(), '--evidence', ev_in.as_posix(), '--out-dir', (OUT / 'checked').as_posix()], timeout=120)",
  "checked_file = OUT / 'checked' / 'checked-plan.json'",
  "if checked.returncode != 0 or not checked_file.is_file():",
  "    raise RuntimeError(f'synthesis-planning check-plan failed: {checked.stderr or checked.stdout}')",
  "summary = {'doctor_exit_code': doc.returncode, 'plan_input': plan_in.as_posix(), 'evidence_input': ev_in.as_posix(), 'check_exit_code': checked.returncode, 'checked_plan_json': checked_file.as_posix()}",
  "(OUT / 'check_summary.json').write_text(json.dumps(summary, indent=2) + '\\n', encoding='utf-8')",
  "write_node_out(summary)",
].join("\n");

/** Editable built-in workflows aligned with the 6 opening-remarks cards. */
export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  {
    id: "inverse-design",
    version: 1,
    definition: v2Definition(
      "Run inverse design & experiments (300 K)",
      "4-stage 300 K inverse-design and experiment cycle for {{#inputs.materialSystem#}} ({{#inputs.target#}}, budget <= {{#inputs.candidateBudget#}}).",
      [
        {
          kind: "code",
          id: "design_candidates",
          dependsOn: [],
          language: "python",
          args: ["{{#inputs.materialSystem#}}", "{{#inputs.target#}}", "{{#inputs.temperatureK#}}", "{{#inputs.candidateBudget#}}", "{{#inputs.useDemoData#}}"],
          script: INVERSE_DESIGN_SCRIPT,
          timeoutSec: 600,
          inputs: [],
          outputContract: { artifacts: ["results/thermal-conductivity/design/manifest.json"], requireEvidence: true },
        },
        {
          kind: "code",
          id: "simulate_screen",
          dependsOn: ["design_candidates"],
          language: "python",
          args: ["{{#inputs.materialSystem#}}", "{{#inputs.target#}}", "{{#inputs.temperatureK#}}", "{{#inputs.candidateBudget#}}", "{{#inputs.runMatterSimBTE#}}", "{{#inputs.useDemoData#}}"],
          script: INVERSE_SIMULATE_SCRIPT,
          timeoutSec: 1800,
          inputs: [{ path: "results/thermal-conductivity/design/manifest.json", description: "Generated and validated candidate CIF manifest." }],
          outputContract: {
            artifacts: [
              "results/thermal-conductivity/screening/screening.json",
              "results/thermal-conductivity/screening/comparison.csv",
              "results/thermal-conductivity/screening/summary.json",
            ],
            requireEvidence: true,
          },
        },
        assignment(
          "plan_synthesis",
          "experiment-planner",
          "Read results/thermal-conductivity/screening/screening.json, results/thermal-conductivity/screening/summary.json, and workspace evidence (using ag-chalcogenide-thermal/evidence/analogue_plan_sample.json and analogue_evidence_sample.json when present). Propose an unexecuted synthesis, XRD phase identification, and 300 K LFA/Hall verification plan, run synthesis-planning check-plan under results/thermal-conductivity/experiment/, distinguish published/analogue/proposed/unresolved parameters, and write results/thermal-conductivity/experiment-plan.md.",
          "results/thermal-conductivity/experiment-plan.md",
          ["simulate_screen"],
          ["results/thermal-conductivity/screening/screening.json", "results/thermal-conductivity/screening/summary.json"],
        ),
        assignment(
          "deliver_report",
          "data-analyst",
          "Inspect all outputs referenced in results/thermal-conductivity/screening/summary.json, results/thermal-conductivity/screening/comparison.csv, and results/thermal-conductivity/experiment-plan.md. Write results/thermal-conductivity/report.md separating generated/precomputed_demo, AI4Kappa Kappa-P/Kappa-MTP, Phono3py BTE, and unexecuted experiment proposals, and call present_artifact(display=\"inline\") on key outputs.",
          "results/thermal-conductivity/report.md",
          ["design_candidates", "simulate_screen", "plan_synthesis"],
          [
            "results/thermal-conductivity/design/manifest.json",
            "results/thermal-conductivity/screening/screening.json",
            "results/thermal-conductivity/screening/comparison.csv",
            "results/thermal-conductivity/screening/summary.json",
            "results/thermal-conductivity/experiment-plan.md",
          ],
        ),
      ],
      [
        ...DEFAULT_SCOPE_FIELDS.slice(0, 1),
        TARGET_FIELD,
        ...DEFAULT_SCOPE_FIELDS.slice(1),
        {
          key: "runMatterSimBTE",
          label: "Run MatterSim Phono3py BTE on top stable CIF",
          fieldType: "boolean",
          required: false,
          defaultValue: false,
        },
      ],
    ),
  },
  {
    id: "literature-data",
    version: 1,
    definition: v2Definition(
      "Literature survey & conductivity analysis",
      "Query Materials Project via materials-project MCP alongside fast free literature sources for {{#inputs.materialSystem#}} (~{{#inputs.temperatureK#}} K), then analyze conductivity data in Python.",
      [
        {
          kind: "code",
          id: "resolve_query",
          dependsOn: [],
          language: "python",
          args: ["{{#inputs.materialSystem#}}"],
          script: RESOLVE_QUERY_SCRIPT,
          timeoutSec: 120,
          inputs: [],
          outputContract: { artifacts: ["results/research-analysis/query_scope.json"], requireEvidence: true },
        },
        assignment(
          "literature_search",
          "literature-researcher",
          "Search fast free scholarly and open structure sources (crossref, arxiv; cod, mc3d; budget <= {{#inputs.candidateBudget#}}) for {{#inputs.materialSystem#}} near {{#inputs.temperatureK#}} K. Preserve DOIs/IDs, phases, methods, and uncertainty in results/research-analysis/literature.md.",
          "results/research-analysis/literature.md",
          ["resolve_query"],
          ["results/research-analysis/query_scope.json"],
        ),
        {
          kind: "tool",
          id: "mp_materials_query",
          dependsOn: ["resolve_query"],
          serverId: "materials-project",
          toolName: "fetch_full_material_data",
          arguments: {
            chemsys: "{{#nodes.resolve_query.outputs.chemsys#}}",
            num_results: 15,
          },
          outputContract: { artifacts: [], requireEvidence: false },
        },
        {
          kind: "template",
          id: "data_join",
          dependsOn: ["literature_search", "mp_materials_query"],
          template: "join",
          joinMode: "all",
        },
        {
          kind: "code",
          id: "kappa_analysis",
          dependsOn: ["data_join"],
          language: "python",
          args: [
            "{{#inputs.materialSystem#}}",
            "{{#inputs.temperatureK#}}",
            "{{#inputs.candidateBudget#}}",
            "{{#inputs.useDemoData#}}",
            "{{#inputs.measurementCsv#}}",
            "{{#nodes.mp_materials_query.outputs.isError | default('')#}}",
          ],
          script: KAPPA_ANALYSIS_SCRIPT,
          timeoutSec: 240,
          inputs: [],
          outputContract: {
            artifacts: [
              "results/research-analysis/mp_materials.json",
              "results/research-analysis/analysis_summary.json",
              "results/research-analysis/kappa_comparison.png",
            ],
            requireEvidence: true,
          },
        },
        assignment(
          "research_report",
          "data-analyst",
          "Synthesize results/research-analysis/literature.md, results/research-analysis/mp_materials.json, results/research-analysis/analysis_summary.json, and kappa_comparison.png into results/research-analysis/report.md, keeping W/(m K) units, methods, and synthetic_demo/precomputed_demo provenance explicit, and call present_artifact(display=\"inline\").",
          "results/research-analysis/report.md",
          ["kappa_analysis"],
          [
            "results/research-analysis/literature.md",
            "results/research-analysis/mp_materials.json",
            "results/research-analysis/analysis_summary.json",
            "results/research-analysis/kappa_comparison.png",
          ],
        ),
      ],
      [
        ...DEFAULT_SCOPE_FIELDS,
        {
          key: "measurementCsv",
          label: "Conductivity CSV path",
          fieldType: "filePath",
          required: false,
          defaultValue: "ag-chalcogenide-thermal/data/ag_chalcogenide_kappa_measurements.csv",
          description: "Optional workspace CSV path in W/(m K).",
        },
      ],
    ),
  },
  {
    id: "crystal-design",
    version: 1,
    definition: v2Definition(
      "Generate crystals & stability hull (Ehull)",
      "Generate and relax candidate structures for {{#inputs.materialSystem#}}, fetch competing subsystem phases via materials-project MCP, and compute Mode B energy_above_hull.",
      [
        {
          kind: "code",
          id: "crystal_generate",
          dependsOn: [],
          language: "python",
          args: ["{{#inputs.materialSystem#}}", "{{#inputs.candidateBudget#}}", "{{#inputs.useDemoData#}}"],
          script: CRYSTAL_GENERATE_SCRIPT,
          timeoutSec: 600,
          inputs: [],
          outputContract: { artifacts: ["results/crystal-design/generation.json"], requireEvidence: true },
        },
        {
          kind: "code",
          id: "crystal_relax",
          dependsOn: ["crystal_generate"],
          language: "python",
          args: ["{{#inputs.useDemoData#}}"],
          script: CRYSTAL_RELAX_SCRIPT,
          timeoutSec: 900,
          inputs: [{ path: "results/crystal-design/generation.json", description: "Candidate CIF manifest and subsystem list." }],
          outputContract: { artifacts: ["results/crystal-design/relaxed_manifest.json"], requireEvidence: true },
        },
        {
          kind: "loop",
          id: "mp_subsystems_loop",
          dependsOn: ["crystal_relax"],
          mode: "for_each",
          itemsExpr: "nodes.crystal_generate.outputs.subsystems",
          maxIterations: 15,
          bodyNodes: [
            {
              kind: "tool",
              id: "mp_fetch",
              dependsOn: [],
              serverId: "materials-project",
              toolName: "fetch_full_material_data",
              arguments: {
                chemsys: "{{#loop.item#}}",
                num_results: 50,
              },
              outputContract: { artifacts: [], requireEvidence: false },
            },
          ],
          outputContract: { artifacts: [], requireEvidence: false },
        },
        {
          kind: "code",
          id: "hull_stability",
          dependsOn: ["crystal_relax", "mp_subsystems_loop"],
          language: "python",
          args: ["{{#inputs.mpCutoffEv#}}", "{{#nodes.mp_subsystems_loop.outputs.iterations#}}"],
          script: HULL_STABILITY_SCRIPT,
          timeoutSec: 1800,
          inputs: [{ path: "results/crystal-design/relaxed_manifest.json", description: "Relaxed candidate CIF manifest." }],
          outputContract: {
            artifacts: [
              "results/crystal-design/mp_phases.json",
              "results/crystal-design/summary.json",
            ],
            requireEvidence: true,
          },
        },
        assignment(
          "stability_report",
          "materials-simulation",
          "Review results/crystal-design/summary.json and per-candidate stability.json / competing_phases.csv / phase_hull.png under results/crystal-design/stability/. Keep MatterSim Mode B hull energies strictly separate from MP DFT benchmarks, write results/crystal-design/report.md, and call present_artifact(display=\"inline\") on key CIFs and hull figures.",
          "results/crystal-design/report.md",
          ["hull_stability"],
          ["results/crystal-design/summary.json", "results/crystal-design/mp_phases.json"],
        ),
      ],
      [
        ...DEFAULT_SCOPE_FIELDS,
        {
          key: "mpCutoffEv",
          label: "MP competing phase cutoff (eV/atom)",
          fieldType: "number",
          required: false,
          defaultValue: 0.10,
        },
      ],
    ),
  },
  {
    id: "ai4kappa-screen",
    version: 1,
    definition: v2Definition(
      "AI4Kappa 300 K lattice conductivity screening",
      "Relax CIFs and compute separate Kappa-P and Kappa-MTP 300 K lattice thermal conductivity rankings for {{#inputs.materialSystem#}}.",
      [
        {
          kind: "code",
          id: "screen_relax",
          dependsOn: [],
          language: "python",
          args: ["{{#inputs.materialSystem#}}", "{{#inputs.temperatureK#}}", "{{#inputs.candidateBudget#}}", "{{#inputs.useDemoData#}}"],
          script: SCREEN_RELAX_SCRIPT,
          timeoutSec: 600,
          inputs: [],
          outputContract: { artifacts: ["results/ai4kappa-screening/relaxed_manifest.json"], requireEvidence: true },
        },
        {
          kind: "code",
          id: "screen_predict",
          dependsOn: ["screen_relax"],
          language: "python",
          args: ["{{#inputs.materialSystem#}}", "{{#inputs.temperatureK#}}", "{{#inputs.useDemoData#}}"],
          script: SCREEN_PREDICT_SCRIPT,
          timeoutSec: 480,
          inputs: [{ path: "results/ai4kappa-screening/relaxed_manifest.json", description: "Relaxed candidate CIF manifest." }],
          outputContract: { artifacts: ["results/ai4kappa-screening/predictions_manifest.json"], requireEvidence: true },
        },
        {
          kind: "code",
          id: "screen_rank",
          dependsOn: ["screen_predict"],
          language: "python",
          args: ["{{#inputs.target#}}"],
          script: SCREEN_RANK_SCRIPT,
          timeoutSec: 240,
          inputs: [{ path: "results/ai4kappa-screening/predictions_manifest.json", description: "AI4Kappa prediction manifest." }],
          outputContract: {
            artifacts: [
              "results/ai4kappa-screening/screening/screening.json",
              "results/ai4kappa-screening/screening/comparison.csv",
            ],
            requireEvidence: true,
          },
        },
        assignment(
          "screen_report",
          "data-analyst",
          "Review results/ai4kappa-screening/predictions_manifest.json, results/ai4kappa-screening/screening/screening.json, and comparison.csv. Keep Kappa-P and Kappa-MTP strictly separate in W/(m K), note any mismatch between requested {{#inputs.temperatureK#}} K and AI4Kappa's 300 K applicability without extrapolating, write results/ai4kappa-screening/report.md, and call present_artifact(display=\"inline\").",
          "results/ai4kappa-screening/report.md",
          ["screen_rank"],
          [
            "results/ai4kappa-screening/predictions_manifest.json",
            "results/ai4kappa-screening/screening/screening.json",
            "results/ai4kappa-screening/screening/comparison.csv",
          ],
        ),
      ],
      [
        ...DEFAULT_SCOPE_FIELDS.slice(0, 1),
        TARGET_FIELD,
        ...DEFAULT_SCOPE_FIELDS.slice(1),
      ],
    ),
  },
  {
    id: "phonon-spectrum",
    version: 1,
    definition: v2Definition(
      "Phonon spectrum & dynamical stability",
      "Calculate harmonic dispersion for a crystal and report imaginary modes and the matching relaxation evidence.",
      [latticeWorkflow("phonons")],
      LATTICE_FIELDS,
    ),
  },
  {
    id: "phono3py-bte",
    version: 2,
    definition: v2Definition(
      "BTE lattice thermal conductivity",
      "Calculate the Phono3py RTA conductivity tensor at {{#inputs.temperatureK#}} K from a CIF or a matched Phono3py YAML and force constants.",
      [latticeWorkflow("bte")],
      [
        ...LATTICE_FIELDS,
        latticeFile("phono3pyYaml", "Phono3py YAML (optional for imported force constants)"),
        latticeFile("fc2Path", "Second-order force constants (fc2.hdf5)"),
        latticeFile("fc3Path", "Third-order force constants (fc3.hdf5)"),
      ],
    ),
  },
  {
    id: "synthesis-plan",
    version: 1,
    definition: v2Definition(
      "Recommend experiments & check evidence",
      "Validate synthesis evidence with synthesis-planning check-plan and draft an unexecuted preparation plus XRD/LFA/Hall plan for {{#inputs.materialSystem#}}.",
      [
        {
          kind: "code",
          id: "synth_check",
          dependsOn: [],
          language: "python",
          args: ["{{#inputs.materialSystem#}}", "{{#inputs.useDemoData#}}"],
          script: SYNTH_CHECK_SCRIPT,
          timeoutSec: 180,
          inputs: [],
          outputContract: { artifacts: ["results/synthesis-plan/check_summary.json"], requireEvidence: true },
        },
        assignment(
          "synth_report",
          "experiment-planner",
          "Review results/synthesis-plan/check_summary.json and its checked-plan output. Draft an unexecuted preparation plus XRD, LFA, and Hall characterization plan for {{#inputs.materialSystem#}} around {{#inputs.temperatureK#}} K under results/synthesis-plan/synthesis-plan.md, explicitly separating published, analogue (with offsets), proposed, and unresolved parameters, and call present_artifact(display=\"inline\").",
          "results/synthesis-plan/synthesis-plan.md",
          ["synth_check"],
          ["results/synthesis-plan/check_summary.json"],
        ),
      ],
      DEFAULT_SCOPE_FIELDS,
    ),
  },
];

export function workflowRequiresMpMcp(definition: WorkflowDefinition): boolean {
  return workflowNodes(definition.nodes).some(
    (node) => node.kind === "tool" && node.serverId === "materials-project",
  );
}

export function instantiateWorkflowTemplate(template: WorkflowTemplate): WorkflowDefinition {
  return structuredClone(template.definition);
}

/** Expand a reusable workflow into independent, namespaced nodes. */
export function insertWorkflowModule(target: WorkflowDefinition, source: WorkflowDefinition, predecessor: string | null = null): WorkflowDefinition {
  if (workflowNodes(target.nodes).length + workflowNodes(source.nodes).length > target.limits.maxNodes) throw new Error("The module exceeds this workflow's node limit.");
  if (predecessor && !target.nodes.some((node) => node.id === predecessor)) throw new Error("The module predecessor is unavailable.");
  const base = source.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "workflow";
  let index = 1;
  let namespace = `module-${base}-${index}`;
  while (target.nodes.some((node) => node.id.startsWith(`${namespace}.`)) || target.inputsSchema?.some((field) => field.key.startsWith(`${namespace}_`))) namespace = `module-${base}-${++index}`;
  const encoder = new TextEncoder();
  const ids = new Map<string, string>(source.nodes.map((node, position) => {
    let localId = node.id;
    if (encoder.encode(localId).length > 70) {
      localId = "";
      for (const character of node.id) {
        if (encoder.encode(localId + character).length > 60) break;
        localId += character;
      }
      localId += `-${position + 1}`;
    }
    return [node.id, `${namespace}.${localId}`];
  }));
  const inputKeys = new Map([...new Set([...(source.inputsSchema ?? []).map((field) => field.key), ...Object.keys(source.defaultInputs ?? {})])].map((key, position) => [key, `${namespace}_input_${position + 1}`]));
  const path = (value: string) => value.startsWith("results/") ? `results/modules/${namespace}/${value.slice(8)}` : `workflows/modules/${namespace}/${value}`;
  const paths = [...new Set(workflowNodes(source.nodes).flatMap((node) => {
    const inputs = "inputs" in node && Array.isArray(node.inputs) ? node.inputs.map((input) => input.path) : [];
    const artifacts = "outputContract" in node && node.outputContract ? node.outputContract.artifacts : [];
    return [...inputs, ...artifacts];
  }))].sort((first, second) => second.length - first.length);
  // A single pass rewrites Unicode directories and prevents rewriting inserted paths again.
  const references = new RegExp([...paths.filter(Boolean).map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "(?:workflows|results)/[^\\s\"'<>(),;!?]+"].join("|"), "g");
  const text = (value: string, mapping: ReadonlyMap<string, string>): string => value.replace(references, path)
    .replace(/nodes\.([A-Za-z0-9_.-]+)/g, (token, reference: string) => {
      const id = [...mapping.keys()].sort((a, b) => b.length - a.length).find((candidate) => reference === candidate || reference.startsWith(`${candidate}.`));
      return id ? `nodes.${mapping.get(id)}${reference.slice(id.length)}` : token;
    }).replace(/inputs\.([A-Za-z0-9_-]+)/g, (token, key: string) => inputKeys.has(key) ? `inputs.${inputKeys.get(key)}` : token);
  function rewriteValue(value: unknown, mapping: ReadonlyMap<string, string>): unknown {
    if (typeof value === "string") return text(value, mapping);
    if (Array.isArray(value)) return value.map((item) => rewriteValue(item, mapping));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewriteValue(item, mapping)]));
    return value;
  }
  const rewriteNode = (node: WorkflowNode, mapping: ReadonlyMap<string, string>, connectPredecessor: boolean): WorkflowNode => {
    const id = mapping.get(node.id);
    if (!id) throw new Error("The module contains an invalid node identity.");
    const dependsOn = node.dependsOn.map((dependency) => {
      const mapped = mapping.get(dependency);
      if (!mapped) throw new Error("The module contains an unavailable dependency.");
      return mapped;
    });
    if (connectPredecessor && predecessor && dependsOn.length === 0) dependsOn.push(predecessor);
    const when = node.when ? { ...node.when, sourceNode: mapping.get(node.when.sourceNode) ?? node.when.sourceNode } : node.when;
    const base = { ...node, id, dependsOn, ...(when !== undefined ? { when } : {}) };
    const inputs = "inputs" in node && node.inputs ? node.inputs.map((input) => ({ ...input, path: path(input.path), description: input.description ? text(input.description, mapping) : input.description })) : [];
    const outputContract = "outputContract" in node && node.outputContract ? { ...node.outputContract, artifacts: node.outputContract.artifacts.map(path) } : undefined;
    switch (node.kind) {
      case "agent": return { ...node, ...base, kind: "agent", goal: text(node.goal, mapping), inputs, outputContract: outputContract ?? node.outputContract };
      case "llm": return { ...node, ...base, kind: "llm", userPrompt: text(node.userPrompt, mapping), systemPrompt: node.systemPrompt ? text(node.systemPrompt, mapping) : node.systemPrompt, inputs, outputContract };
      case "code": return { ...node, ...base, kind: "code", script: node.script ? text(node.script, mapping) : node.script, scriptPath: node.scriptPath ? path(node.scriptPath) : node.scriptPath, args: node.args?.map((value) => text(value, mapping)), inputs, outputContract };
      case "tool": return { ...node, ...base, kind: "tool", arguments: Object.fromEntries(Object.entries(node.arguments ?? {}).map(([key, value]) => [key, rewriteValue(value, mapping)])), outputContract };
      case "http": return { ...node, ...base, kind: "http", url: text(node.url, mapping), body: rewriteValue(node.body, mapping), headers: Object.fromEntries(Object.entries(node.headers ?? {}).map(([key, value]) => [key, text(value, mapping)])), query: Object.fromEntries(Object.entries(node.query ?? {}).map(([key, value]) => [key, text(value, mapping)])), outputContract };
      case "template": return { ...node, ...base, kind: "template", source: node.source ? text(node.source, mapping) : node.source };
      case "if_else": return { ...node, ...base, kind: "if_else", branches: node.branches.map((branch) => ({ ...branch, condition: text(branch.condition, mapping) })) };
      case "human_gate": return { ...node, ...base, kind: "human_gate", prompt: text(node.prompt, mapping), reviewArtifacts: node.reviewArtifacts?.map(path) };
      case "subworkflow": return { ...node, ...base, kind: "subworkflow", inputMapping: Object.fromEntries(Object.entries(node.inputMapping ?? {}).map(([key, value]) => [key, text(value, mapping)])) };
      case "loop": {
        const nested = new Map([...mapping, ...node.bodyNodes.map((child) => [child.id, child.id] satisfies [string, string])]);
        return { ...node, ...base, kind: "loop", itemsExpr: node.itemsExpr ? text(node.itemsExpr, mapping) : node.itemsExpr, conditionExpr: node.conditionExpr ? text(node.conditionExpr, mapping) : node.conditionExpr, bodyNodes: node.bodyNodes.map((child) => rewriteNode(child, nested, false)), outputContract };
      }
    }
  };
  const nodes = source.nodes.map((node) => rewriteNode(node, ids, true));
  const inputsSchema = [...(target.inputsSchema ?? []), ...(source.inputsSchema ?? []).map((field) => ({ ...structuredClone(field), key: inputKeys.get(field.key) ?? field.key }))];
  const defaultInputs = { ...target.defaultInputs, ...Object.fromEntries(Object.entries(source.defaultInputs ?? {}).map(([key, value]) => [inputKeys.get(key) ?? key, structuredClone(value)])) };
  return { ...target, schemaVersion: target.schemaVersion === 2 || source.schemaVersion === 2 ? 2 : 1, title: target.title || source.title, goal: target.goal || text(source.goal, ids), nodes: [...target.nodes, ...nodes], ...(inputsSchema.length ? { inputsSchema } : {}), ...(Object.keys(defaultInputs).length ? { defaultInputs } : {}) };
}

export function missingWorkflowExperts(definition: WorkflowDefinition, experts: readonly WorkflowExpert[]): string[] {
  const loaded = new Set(experts.map((expert) => expert.id));
  return [...new Set(workflowNodes(definition.nodes).flatMap((node) => node.kind === "agent" && !loaded.has(node.expertId) ? [node.expertId || "?"] : []))];
}

export function workflowNodes(nodes: readonly WorkflowNode[]): WorkflowNode[] {
  return nodes.flatMap((node) => node.kind === "loop" ? [node, ...workflowNodes(node.bodyNodes)] : [node]);
}
