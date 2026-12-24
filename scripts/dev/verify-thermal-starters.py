"""Run bounded starter science operations and retain commands, exit codes and artifacts.

Use the provisioned science Python. No packages or models are installed.
Public-source discovery requires --network. This checks operations, not agent reasoning.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
CORE = ROOT / 'runtime/extensions/domains/thermal-transport/engines'


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + '\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace', type=Path, required=True)
    parser.add_argument('--network', action='store_true')
    args = parser.parse_args()
    workspace = args.workspace.resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    demo = workspace / 'ag-chalcogenide-thermal'
    if demo.exists():
        parser.error('Use a fresh verification workspace to preserve previous results')
    shutil.copytree(ROOT / 'examples/ag-chalcogenide-thermal', demo)
    results = {}
    environment = {**os.environ, 'SCIMESH_WORKSPACE_ROOT': str(workspace),
                   'SCIMESH_SCIENCE_PYTHON': sys.executable, 'OMP_NUM_THREADS': '2',
                   'MKL_NUM_THREADS': '2', 'OPENBLAS_NUM_THREADS': '2', 'MPLBACKEND': 'Agg', 'PYTHONUTF8': '1'}

    def run(key, script, *options, timeout=300):
        command = [sys.executable, '-B', str(script), *map(str, options)]
        log = workspace / 'results/verification-logs'
        log.mkdir(parents=True, exist_ok=True)
        print(f'Running {key}...', flush=True)
        started = time.monotonic()
        with (log / f'{key}.stdout.log').open('w', encoding='utf-8') as out, (log / f'{key}.stderr.log').open('w', encoding='utf-8') as err:
            try:
                proc = subprocess.run(command, cwd=workspace, env=environment, stdout=out, stderr=err, timeout=timeout)
                status = {'exit_code': proc.returncode, 'status': 'completed' if proc.returncode == 0 else 'partial' if proc.returncode == 3 else 'failed'}
            except subprocess.TimeoutExpired:
                status = {'exit_code': None, 'status': 'timeout'}
        results[key] = {**status, 'command': command, 'seconds': round(time.monotonic() - started, 2)}
        save(workspace / 'verification.json', results)
        print(f'{key}: {status["status"]}', flush=True)
        return status

    def skill(key, name, operation, *options, timeout=300):
        directory = CORE / name
        if not directory.is_dir():
            directory, = CORE.glob(f"*/modules/{name}")
        return run(key, directory / 'scripts/runtime.py', 'run', operation, *options, timeout=timeout)

    run('thermal', CORE / 'thermal-conductivity-research/scripts/init_research.py', '--run-id', 'starter-verification',
        '--material-system', 'Ag-based chalcogenides', '--target', 'lattice conductivity at 300 K', '--temperature', '300', '--candidate-budget', '2')
    results['thermal']['limitation'] = 'Unexecuted artifact plan. Workflow host save/launch is verified separately.'
    run('analyze', ROOT / 'scripts/dev/verify-thermal-analysis.py', '--workspace', workspace)
    if args.network:
        skill('research-literature', 'literature-search', 'search-papers', '--query', 'Ag2Se thermal conductivity', '--sources', 'crossref', '--limit', '2', '--out-dir', 'results/research-review/literature', timeout=180)
        skill('research-structures', 'materials-search', 'search-materials', '--formula', 'Ag2Se', '--sources', 'mc3d', 'jarvis', 'cod', '--limit', '2', '--out-dir', 'results/research-review/structures', timeout=180)
    else:
        results['research'] = {'status': 'skipped', 'reason': 'Network discovery requires --network.'}
    skill('screening', 'thermal-conductivity', 'predict-conductivity', '--input',
          'ag-chalcogenide-thermal/structures/Ag2Se_orthorhombic.cif', 'ag-chalcogenide-thermal/structures/AgCrSe2_trigonal.cif',
          '--temperature', '300', '--method', 'both', '--out-dir', 'results/screening-300k')
    skill('design', 'crystal-generation', 'generate-crystals', '--formula', 'Ag2Se', '--num-samples', '2', '--max-new-tokens', '800',
          '--known-structures', 'ag-chalcogenide-thermal/structures/Ag2Se_orthorhombic.cif',
          'ag-chalcogenide-thermal/references/crystal_pool/mc3d-Ag2Se-Cmcm.cif', '--out-dir', 'results/crystal-design', timeout=600)
    generation = workspace / 'results/crystal-design/generation.json'
    if generation.is_file():
        for index, candidate in enumerate(json.loads(generation.read_text())['structures'], 1):
            manifest = {'schema_version': 1, 'candidate_id': candidate['candidate_id'], 'stage': 'original',
                        'structure': candidate['structure'], 'coverage': {}, 'comparisons': []}
            materials = workspace / 'results/research-review/structures/materials.json'
            if materials.is_file():
                records = json.loads(materials.read_text())
                manifest['coverage'] = records['coverage']
                for record in records['records']:
                    if record.get('cif'):
                        path = materials.parent / record['cif']
                        manifest['comparisons'].append({'source': record['source'], 'id': record['source_id'],
                            'structure': {'path': path.relative_to(workspace).as_posix(),
                                          'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}})
            relative = f'results/crystal-design/novelty-input-{index}.json'
            save(workspace / relative, manifest)
            skill(f'design-novelty-{index}', 'materials-novelty', 'check-novelty', '--manifest', relative,
                  '--out-dir', f'results/crystal-design/novelty-{index}')
    relax = skill('simulation-relax', 'structure-optimization', 'relax-structure', '--input', 'ag-chalcogenide-thermal/structures/Ag2Se_cubic.cif',
                  '--relax-cell', '--max-steps', '100', '--fmax', '0.03', '--out-dir', 'results/thermal-simulation/relax')
    if relax['status'] == 'completed':
        phonon = skill('simulation-phonon', 'phonon-analysis', 'calculate-phonon', '--input', 'results/thermal-simulation/relax/relaxed.cif',
                      '--supercell', '2', '2', '2', '--out-dir', 'results/thermal-simulation/phonon', timeout=600)
        data = workspace / 'results/thermal-simulation/phonon/phonon.json'
        stable = data.is_file() and json.loads(data.read_text())['min_frequency_THz'] >= -0.05
        if phonon['status'] == 'completed' and stable:
            skill('simulation-transport', 'thermal-conductivity', 'calculate-transport', '--input', 'results/thermal-simulation/relax/relaxed.cif',
                  '--temperature', '300', '--out-dir', 'results/thermal-simulation/transport', timeout=900)
        else:
            results['simulation-transport'] = {'status': 'blocked', 'reason': 'Phonon failure or imaginary modes invalidate harmonic BTE for this fixture.'}
    skill('experiment', 'synthesis-planning', 'check-plan', '--plan', 'ag-chalcogenide-thermal/evidence/ag2se_plan_sample.json',
          '--evidence', 'ag-chalcogenide-thermal/evidence/ag2se_synthesis_evidence.json', '--out-dir', 'results/experiment-proposal')
    skill('experiment-analogue', 'synthesis-planning', 'check-plan', '--plan', 'ag-chalcogenide-thermal/evidence/analogue_plan_sample.json',
          '--evidence', 'ag-chalcogenide-thermal/evidence/analogue_evidence_sample.json', '--out-dir', 'results/experiment-analogue')
    results['artifacts'] = [{'path': p.relative_to(workspace).as_posix(), 'bytes': p.stat().st_size,
                            'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
                           for p in sorted((workspace / 'results').rglob('*')) if p.is_file()]
    save(workspace / 'verification.json', results)
    return int(any(item.get('status') in {'failed', 'timeout'} for item in results.values() if isinstance(item, dict)))


if __name__ == '__main__':
    raise SystemExit(main())
