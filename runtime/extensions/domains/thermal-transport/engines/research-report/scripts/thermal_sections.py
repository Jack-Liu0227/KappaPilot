"""Render a thermal report using only checked scientific fields."""
import csv
from io import StringIO
import math
import re

from common import file_identity, read_json
from report_delivery import checked_bytes, clean_text, public_url


def text(value):
    return clean_text(value if value is not None else "").replace("\n", " ").replace("\r", " ").translate(
        str.maketrans({"|": r"\|", "[": r"\[", "]": r"\]", "<": "&lt;", ">": "&gt;"})
    )


def number(value, missing):
    return f"{value:.6g}" if type(value) in {int, float} and math.isfinite(value) else missing


def table(lines, headers, rows):
    lines.extend(("| " + " | ".join(headers) + " |", "| " + " | ".join(["---"] * len(headers)) + " |"))
    lines.extend("| " + " | ".join(map(str, row)) + " |" for row in rows)
    lines.append("")


def verified_json(identity):
    if file_identity(identity["path"]) != identity:
        raise ValueError("Report evidence is missing or changed")
    return read_json(identity["path"])


def png(identity):
    data = checked_bytes(identity)
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("A checked figure must be a PNG")
    return data


def structure_files(row, attachments):
    import json
    from pymatgen.core import Structure
    from pymatgen.symmetry.analyzer import SpacegroupAnalyzer

    ident = row["candidate_id"]
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", ident):
        raise ValueError("Candidate ID is unsuitable for an attachment name")
    cif = checked_bytes(row["relaxed_structure"])
    structure = Structure.from_str(cif.decode("utf-8-sig"), fmt="cif")
    data = structure.as_dict()
    if Structure.from_dict(data) != structure:
        raise ValueError("The exported JSON does not reproduce the checked CIF")
    prefix = "structures/" + ident
    attachments[prefix + ".cif"] = cif
    attachments[prefix + "_pymatgen.json"] = (
        json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    ).encode("utf-8")
    analyzer = SpacegroupAnalyzer(structure)
    symmetry = analyzer.get_symmetry_dataset()
    representatives, contacts = set(), []
    for site in structure:
        if site.species_string in representatives or len(representatives) == 4:
            continue
        representatives.add(site.species_string)
        neighbors = structure.get_neighbors(site, 5)
        if neighbors:
            nearest = min(neighbors, key=lambda neighbor: neighbor.nn_distance)
            contacts.append(f"{site.species_string}–{nearest.species_string} {nearest.nn_distance:.3f} Å")
    return {"group": analyzer.get_space_group_symbol() if symmetry is not None else None,
            "wyckoff": ", ".join(dict.fromkeys(
                f"{site.species_string} {letter}" for site, letter in zip(structure, symmetry.wyckoffs)
            )) if symmetry is not None else None,
            "lattice": (*structure.lattice.abc, *structure.lattice.angles), "contacts": ", ".join(contacts)}


def phonon_summary(row, attachments, *, export):
    if not row.get("phonon"):
        return {}
    evidence = verified_json(row["phonon"])
    if evidence.get("status") != "completed" or evidence.get("input_identity") != row.get("relaxed_structure"):
        return {}
    csv_text = checked_bytes(evidence["csv_identity"]).decode("utf-8-sig")
    modes = list(csv.DictReader(StringIO(csv_text)))
    frequencies = [float(mode["frequency_THz"]) for mode in modes]
    if not frequencies or not all(math.isfinite(value) for value in frequencies):
        raise ValueError("Phonon evidence must contain finite frequencies")
    negative = [mode for mode, value in zip(modes, frequencies) if value < 0]
    result = {"count": len(negative), "sample_count": len(frequencies), "minimum": min(frequencies),
              "negative": sorted(negative, key=lambda mode: float(mode["frequency_THz"]))[:3]}
    if export and evidence.get("plot_identity"):
        name = "figures/" + row["candidate_id"] + "_phonon.png"
        attachments[name] = png(evidence["plot_identity"])
        result["figure"] = name
    return result


def literature_records(paths):
    searches, catalogues, papers = [], [], {}
    for path in paths:
        summary = read_json(path)
        searches.append({"summary": file_identity(path), "complete": bool(summary.get("search_complete")),
                         "date": summary.get("date"), "formula_evidence": summary.get("formula_evidence", {})})
        for catalogue in summary["catalogues"]:
            catalogues.append({"query": clean_text(catalogue["query"]),
                               "catalogue": catalogue["catalogue"],
                               "search_complete": bool(summary.get("search_complete")),
                               "date": summary.get("date")})
            checked_bytes(catalogue["catalogue"])
            for item in catalogue.get("papers", []):
                ident = item["paper_id"]
                record = papers.setdefault(ident, {})
                for field in ("title", "authors", "year", "venue", "doi", "abstract"):
                    if item.get(field):
                        record[field] = clean_text(item[field])
                record["url"] = public_url(item.get("doi_url") or item.get("url"))
                if item.get("fulltext"):
                    if file_identity(item["fulltext"]["path"]) != item["fulltext"]:
                        raise ValueError("Literature full text changed after collection")
                    record["fulltext"] = item["fulltext"]
                for field in ("sources", "queries"):
                    if item.get(field):
                        record[field] = list(dict.fromkeys([*record.get(field, []), *item[field]]))
    return searches, catalogues, papers


def literature_benchmarks(review, papers):
    def reported_number(value):
        literal = format(value, "g")
        padding = "0*" if "." in literal else r"(?:\.0+)?"
        return r"(?<![\d.+-])" + re.escape(literal) + padding

    matches, rejected = [], 0
    entries = review.get("thermal_benchmarks", [])
    if not isinstance(entries, list):
        return [], 1
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("paper_id"), str):
            rejected += 1
            continue
        paper = papers.get(entry.get("paper_id"), {})
        start, end = entry.get("start"), entry.get("end")
        values = (entry.get("temperature_K"), entry.get("conductivity_W_mK"))
        unit = entry.get("source_unit")
        if (not paper.get("fulltext") or not isinstance(entry.get("formula"), str) or not entry["formula"]
                or entry.get("evidence_type") not in ("measured", "calculated")
                or entry.get("property") != "lattice"
                or not isinstance(unit, str) or not re.fullmatch(
                    r"W(?:\s*/\s*\(m[ ·⋅]?K\)|\s*/\s*m[ /·]?K|[ ·⋅]m[−-]1[ ·⋅]K[−-]1|[ ·⋅]m⁻¹[ ·⋅]K⁻¹)", unit)
                or not all(type(value) in {int, float} and math.isfinite(value) and value > 0 for value in values)
                or type(start) is not int or type(end) is not int or not 0 <= start < end <= start + 1500):
            rejected += 1
            continue
        fulltext = checked_bytes(paper["fulltext"]).decode("utf-8-sig")
        passage = fulltext[start:end]
        if (end > len(fulltext) or entry["formula"] not in passage.translate(str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789"))
                or not re.search(r"lattice thermal conductivity|\bκ\s*_?L\b|晶格热导率", passage, re.I)
                or not re.search(reported_number(values[0]) + r"\s*K(?![a-zA-Z])", passage)
                or not re.search(reported_number(values[1]) + r"\s*" + re.escape(unit), passage)):
            rejected += 1
            continue
        matches.append({key: entry[key] for key in (
            "paper_id", "formula", "evidence_type", "property", "temperature_K",
            "conductivity_W_mK", "source_unit", "start", "end"
        )})
    return matches, rejected
