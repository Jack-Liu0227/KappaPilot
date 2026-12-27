"""Write a self-contained, two-column LaTeX manuscript from the shared review blocks."""
import os
from io import BytesIO
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

from common import file_identity, write_bytes, write_text
from review_math import MATH_SPAN, math_source

_TEX_ESCAPE = str.maketrans({
    "\\": r"\textbackslash{}", "&": r"\&", "%": r"\%", "$": r"\$", "#": r"\#", "_": r"\_",
    "{": r"\{", "}": r"\}", "~": r"\textasciitilde{}", "^": r"\textasciicircum{}",
})


def escape_prose(value):
    text = re.sub(r"[\x00-\x1f]", " ", str(value)).translate(_TEX_ESCAPE)
    for glyphs, command in (("₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎", "textsubscript"), ("⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾", "textsuperscript")):
        trans = str.maketrans(glyphs, "0123456789+-=()")
        text = re.sub("[" + glyphs + "]+", lambda m: "\\" + command + "{" + m[0].translate(trans) + "}", text)
    return text


def _tex(value, keys):
    def cite(match):
        nums = []
        for group in match[1].split(","):
            bounds = re.split(r"[-–]", group)
            first, last = int(bounds[0]), int(bounds[-1])
            if not 1 <= first <= last <= len(keys):
                return match[0]
            nums.extend(keys[i - 1] for i in range(first, last + 1))
        return r"\cite{" + ",".join(dict.fromkeys(nums)) + "}"

    spans = MATH_SPAN.split(str(value))
    for i, span in enumerate(spans):
        if i % 2:
            spans[i] = "$" + math_source(span) + "$"
        else:
            prose = escape_prose(span)
            prose = re.sub(r"\*\*([^*]+)\*\*", r"\\textbf{\1}", prose)
            prose = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"\\textit{\1}", prose)
            spans[i] = re.sub(r"\[(\d+(?:\s*[,–-]\s*\d+)*)\]", cite, prose)
    return "".join(spans)


def export_latex_package(review, parts, folder, zh):
    latex_dir = Path(folder) / "latex"
    sections_dir, figures_dir = latex_dir / "sections", latex_dir / "figures"
    sections_dir.mkdir(parents=True, exist_ok=True)
    figures_dir.mkdir(exist_ok=True)
    written = {}

    def register(path):
        written[path.relative_to(folder).as_posix()] = file_identity(path)

    bib = latex_dir / "References.bib"
    shutil.copyfile(Path(folder) / bib.name, bib)
    register(bib)
    keys = [p[2] for p in parts if p[0] == "reference"]
    if any(not re.fullmatch(r"[\w-]+", key) for key in keys):
        raise ValueError("Invalid bibliography key")

    front, sections = [], []
    body = front
    for pos, item in enumerate(parts):
        kind, value = item[:2]
        if kind in ("title", "meta", "reference", "table_note"):
            continue
        if kind == "heading":
            heading = re.sub(r"^\d+\.?\s+", "", value)
            if heading.casefold() in ("references", "参考文献"):
                continue
            body = [rf"\section{{{_tex(heading, keys)}}}"]
            sections.append(body)
        elif kind in ("abstract", "quote") and body is front:
            abstract = re.sub(r"^\*\*(?:Abstract|摘要)[:：]\*\*\s*", "", value)
            front.extend([r"\begin{abstract}", _tex(abstract, keys), r"\end{abstract}"])
        elif kind in ("subheading", "subsubheading"):
            heading = re.sub(r"^\d+(?:\.\d+)+\.?\s+", "", value)
            command = "subsubsection" if kind == "subsubheading" else "subsection"
            if body is front:
                command += "*"
            body.append(rf"\{command}{{{_tex(heading, keys)}}}")
        elif kind == "equation":
            body.extend([r"\begin{equation}", math_source(value) + rf" \tag{{{int(item[2])}}}", r"\end{equation}"])
        elif kind == "figure":
            src = Path(folder) / value
            target = figures_dir / f"figure_{item[3]}{src.suffix.lower()}"
            shutil.copyfile(src, target)
            register(target)
            caption = re.sub(r"^(?:Figure|图)\s*\d+\.\s*", "", item[2])
            body.extend([r"\begin{figure*}[tbp]", r"\centering",
                         rf"\includegraphics[width=.85\textwidth,height=.36\textheight,keepaspectratio]{{figures/{target.name}}}",
                         rf"\caption{{{_tex(caption, keys)}}}", r"\end{figure*}"])
        elif kind == "table":
            headers, rows = item[1:]
            wide = len(headers) >= 4
            env = "table*" if wide else "table"
            body.extend([rf"\begin{{{env}}}[tbp]", r"\centering\small"])
            if pos and parts[pos-1][0] == "table_caption":
                caption = re.sub(r"^(?:Table|表)\s*\d+\.\s*", "", parts[pos-1][1])
                body.append(rf"\caption{{{_tex(caption, keys)}}}")
            body.extend([rf"\begin{{tabularx}}{{\linewidth}}{{@{{}}*{{{len(headers)}}}{{>{{\raggedright\arraybackslash}}X}}@{{}}}}",
                         r"\toprule", " & ".join(rf"\textbf{{{_tex(h, keys)}}}" for h in headers) + r" \\", r"\midrule"])
            body.extend(" & ".join(_tex(c, keys) for c in row) + r" \\" for row in rows)
            body.extend([r"\bottomrule", r"\end{tabularx}"])
            if pos+1 < len(parts) and parts[pos+1][0] == "table_note":
                body.append(r"\par\smallskip\raggedright\footnotesize " + _tex(parts[pos+1][1], keys))
            body.append(rf"\end{{{env}}}")
        elif kind in ("body", "quote"):
            body.append(_tex(value, keys) + r"\par")

    inputs = []
    for idx, body in enumerate(sections, 1):
        path = sections_dir / f"{idx:02}.tex"
        register(write_text(path, "\n".join(body) + "\n"))
        inputs.append(rf"\input{{sections/{idx:02}}}")

    title = parts[0][1]
    authors = (review.get("manuscript") or {}).get("authors") or []
    doc_class = r"\documentclass[twocolumn,10pt,a4paper,fontset=fandol]{ctexart}" if zh else r"\documentclass[twocolumn,10pt,a4paper]{article}"
    main = [doc_class, r"\usepackage[margin=1.7cm,columnsep=.65cm]{geometry}", r"\usepackage{amsmath,amssymb,graphicx,booktabs,tabularx,placeins}",
            r"\usepackage{fontspec}",
            r"\setmainfont{texgyretermes-regular.otf}[BoldFont=texgyretermes-bold.otf,ItalicFont=texgyretermes-italic.otf,BoldItalicFont=texgyretermes-bolditalic.otf]",
            r"\usepackage[numbers,sort&compress]{natbib}", r"\renewcommand{\bibfont}{\small}", r"\setlength{\bibsep}{3pt}",
            r"\usepackage[hidelinks]{hyperref}", r"\setlength{\emergencystretch}{2em}", r"\raggedbottom",
            r"\begin{document}"]
    if keys:
        main.append(r"\nocite{" + ",".join(keys) + "}")
    main.extend([r"\twocolumn[{", r"\begin{@twocolumnfalse}", r"{\LARGE\bfseries " + _tex(title, keys) + r"\par}\medskip"])
    if authors:
        main.append(r"{\large " + ", ".join(escape_prose(a) for a in authors) + r"\par}\medskip")
    main.extend([*front, r"\medskip\end{@twocolumnfalse}", "}]", *inputs])
    if keys:
        main.extend([r"\FloatBarrier", r"\bibliographystyle{unsrtnat}", r"\bibliography{References}"])
    main.append(r"\end{document}")
    register(write_text(latex_dir / "main.tex", "\n".join(main) + "\n"))
    command = "xelatex -no-shell-escape -interaction=nonstopmode -halt-on-error main.tex"
    steps = [command, "bibtex main", command, command] if keys else [command, command]
    register(write_text(latex_dir / "compile.sh", '#!/bin/sh\nset -eu\ncd "$(dirname "$0")"\n' + "\n".join(steps) + "\n"))
    bundle = BytesIO()
    with ZipFile(bundle, "w", compression=ZIP_DEFLATED) as archive:
        for name in written:
            path = Path(folder) / name
            archive.write(path, arcname=path.relative_to(latex_dir).as_posix())
    register(write_bytes(Path(folder) / "Literature_Review_LaTeX.zip", bundle.getvalue()))
    return written


def compile_latex(folder, with_bibliography):
    latex_dir = Path(folder) / "latex"
    latex = shutil.which("xelatex")
    bibtex = shutil.which("bibtex")
    if not latex or (with_bibliography and not bibtex):
        raise FileNotFoundError("Compiling the manuscript requires XeLaTeX and, for citations, BibTeX")
    with tempfile.TemporaryDirectory(dir=latex_dir) as tmp:
        work = Path(tmp)
        for name in ("sections", "figures"):
            shutil.copytree(latex_dir / name, work / name)
        for name in ("main.tex", "References.bib"):
            shutil.copyfile(latex_dir / name, work / name)
        cmd = [latex, "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", "main.tex"]
        steps = [cmd, [bibtex, "main"], cmd, cmd] if with_bibliography else [cmd, cmd]
        for step in steps:
            result = subprocess.run(step, cwd=work, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    timeout=90, env={**os.environ, "openin_any": "p", "openout_any": "p"})
            if result.returncode:
                log = result.stdout.decode("utf-8", errors="replace")
                reason = next((s for s in log.splitlines() if s.startswith("!")), log[-320:])
                raise ValueError(f"{Path(step[0]).stem} failed: {reason}")
        target = latex_dir / "main.pdf"
        (work / "main.pdf").replace(target)
        return file_identity(target)
