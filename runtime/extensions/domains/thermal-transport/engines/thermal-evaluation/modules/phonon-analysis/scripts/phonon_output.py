import math

from common import file_identity, write_csv


# Small eigenvalue noise remains after enforcing the acoustic sum rule.
# Require an isolated triplet AND rigid-translation character at Gamma.
GAMMA_TOLERANCE_THZ = 1e-5


def isolated_triplet(values):
    return (len(values) >= 3 and all(abs(x) <= GAMMA_TOLERANCE_THZ for x in values[:3])
            and all(abs(x) > GAMMA_TOLERANCE_THZ for x in values[3:]))


def translation_projections(phonon):
    import numpy as np

    values, vectors = phonon.get_frequencies_with_eigenvectors([0., 0., 0.])
    if not isolated_triplet(values):
        return []
    masses = np.asarray(phonon.primitive.masses)
    weights = np.sqrt(masses / masses.sum())
    modes = vectors[:, :3].reshape(len(masses), 3, 3)
    overlaps = np.einsum("i,ijk->jk", weights, modes)
    scores = np.sum(np.abs(overlaps) ** 2, axis=0)
    return scores.tolist() if np.all(np.abs(scores - 1) < 1e-8) else []


def band_rows(band, projections):
    rows = []
    for segment, (points, distances, arrays) in enumerate(zip(
        band["qpoints"], band["distances"], band["frequencies"], strict=True
    ), 1):
        for point, distance, array in zip(points, distances, arrays, strict=True):
            rigid = bool(projections) and all(x == 0 for x in point) and isolated_triplet(array)
            for mode, frequency in enumerate(array, 1):
                raw = float(frequency)
                if not math.isfinite(raw):
                    raise ValueError("Phonopy produced nonfinite frequencies")
                translation = rigid and mode <= 3
                rows.append({"segment": segment, "q_x": point[0], "q_y": point[1],
                             "q_z": point[2], "distance": distance, "mode": mode,
                             "frequency_THz": 0.0 if translation else raw,
                             "raw_frequency_THz": raw, "gamma_translation": int(translation)})
    return rows


def export(phonon, directory):
    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import pyplot

    band = phonon.get_band_structure_dict()
    projections = translation_projections(phonon)
    rows = band_rows(band, projections)
    if not rows:
        raise ValueError("No phonon frequencies were computed")
    csv = write_csv(directory / "dispersion.csv", rows)
    figure = directory / "dispersion.png"
    phonon.plot_band_structure().savefig(figure, dpi=160, bbox_inches="tight")
    pyplot.close("all")
    return {"csv": str(csv.resolve()), "plot": str(figure.resolve()),
            "csv_identity": file_identity(csv), "plot_identity": file_identity(figure),
            "frequency_unit": "THz", "min_frequency_THz": min(row["frequency_THz"] for row in rows),
            "gamma_translation_tolerance_THz": GAMMA_TOLERANCE_THZ,
            "gamma_translation_projections": projections,
            "gamma_translation_samples": sum(row["gamma_translation"] for row in rows),
            "raw_min_frequency_THz": min(row["raw_frequency_THz"] for row in rows),
            "negative_frequencies_below_minus_0.05_THz": sum(row["frequency_THz"] < -0.05 for row in rows),
            "frequency_values": len(rows)}
