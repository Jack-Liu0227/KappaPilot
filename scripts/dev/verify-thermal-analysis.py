"""Reproduce the synthetic thermal demo analysis with explicit provenance."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import shutil


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace', type=Path, required=True)
    args = parser.parse_args()
    from pymatgen.core import Composition
    import matplotlib
    matplotlib.use('Agg')
    from matplotlib import pyplot as plt
    workspace = args.workspace.resolve()
    source = workspace / 'ag-chalcogenide-thermal/data/ag_chalcogenide_kappa_measurements.csv'
    with source.open(newline='', encoding='utf-8') as stream:
        rows = list(csv.DictReader(stream))
    for row in rows:
        elements = {str(e) for e in Composition(row['formula']).elements}
        assert 'Ag' in elements and elements & {'S', 'Se', 'Te'} and len(elements) <= 4
        assert row['data_origin'] == 'synthetic_demo' and not row['source_doi']
        total, lattice, electronic = (float(row[key]) for key in ('kappa_total_W_mK', 'kappa_lattice_W_mK', 'kappa_electronic_W_mK'))
        assert min(total, lattice, electronic) >= 0 and abs(total - lattice - electronic) < 1e-8
    output = workspace / 'results/thermal-analysis'
    output.mkdir(parents=True, exist_ok=True)
    fig, axis = plt.subplots(figsize=(7, 4))
    for formula in sorted({r['formula'] for r in rows}):
        selected = sorted((r for r in rows if r['formula'] == formula), key=lambda r: float(r['temperature_K']))
        axis.plot([float(r['temperature_K']) for r in selected], [float(r['kappa_lattice_W_mK']) for r in selected], 'o-', label=formula)
    axis.set(xlabel='Temperature (K)', ylabel='Lattice conductivity (W/(m K))', title='Synthetic demo data')
    axis.legend(fontsize=7)
    fig.savefig(output / 'kappa-vs-temperature.png', dpi=160, bbox_inches='tight')
    plt.close(fig)
    selected = [r for r in rows if float(r['temperature_K']) == 300]
    fig, axis = plt.subplots(figsize=(9, 4))
    lattice = [float(r['kappa_lattice_W_mK']) for r in selected]
    labels = [r['formula'] for r in selected]
    axis.bar(labels, lattice, label='Lattice')
    axis.bar(labels, [float(r['kappa_electronic_W_mK']) for r in selected], bottom=lattice, label='Electronic')
    axis.set(ylabel='Conductivity (W/(m K))', title='300 K breakdown: synthetic demo data')
    axis.tick_params(axis='x', rotation=40)
    axis.legend()
    fig.savefig(output / '300k-breakdown.png', dpi=160, bbox_inches='tight')
    plt.close(fig)
    shutil.copyfile(source, output / 'audited-data.csv')
    result = {'status': 'completed', 'rows': len(rows), 'data_origin': 'synthetic_demo',
              'input_sha256': hashlib.sha256(source.read_bytes()).hexdigest(), 'unit': 'W/(m K)', 'measurement_claims': False}
    (output / 'summary.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    (output / 'report.md').write_text(
        f'# Thermal analysis verification\n\nAudited {len(rows)} synthetic rows. All contain Ag and a chalcogen with at most four elements. '
        'Total conductivity equals lattice plus electronic conductivity. These plots test the analysis workflow; '
        'the values are not experimental measurements or verified literature findings.\n', encoding='utf-8')
    shutil.copyfile(Path(__file__), output / 'reproduce.py')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
