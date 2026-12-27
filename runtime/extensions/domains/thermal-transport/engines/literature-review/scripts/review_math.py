"""Math notation shared by review manuscript exporters."""
from functools import lru_cache
from io import BytesIO
import re


MATH_SPAN = re.compile(r"(\$\$[^$]+?\$\$|\$[^$\n]+?\$)")
_MATH_COMMANDS = set("""
    alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi
    pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta
    Lambda Xi Pi Sigma Upsilon Phi Psi Omega frac sqrt sum prod int oint iint lim min max log ln
    exp sin cos tan sinh cosh times cdot pm mp le leq ge geq ne neq approx sim simeq equiv propto
    infty partial nabla ell hbar perp parallel angle left right lvert rvert vert lVert rVert
    langle rangle mathrm mathit mathbf mathcal mathbb text operatorname overline bar hat vec dot
    ddot tilde widehat widetilde overrightarrow underbrace overbrace mathsf boldsymbol quad qquad
    to rightarrow leftarrow leftrightarrow in notin subset subseteq cup cap forall exists ldots
    cdots dots div colon circ degree Re Im rm bf big Big bigl bigr Bigl Bigr limits nolimits
""".split())


def math_source(value):
    """Accept ordinary mathematical notation, including balanced TeX groups."""
    text = " ".join(str(value).split())
    if MATH_SPAN.fullmatch(text):
        text = text.strip("$").strip()
    if not text or "^^" in text:
        raise ValueError("Invalid character in manuscript math")
    depth = 0
    for token in re.findall(r"\\[A-Za-z]+|\\.|.", text):
        if token in ("#", "$", "%", "&", "~") or ord(token[0]) < 32:
            raise ValueError("Invalid character in manuscript math")
        if token.startswith("\\") and token[1:] not in _MATH_COMMANDS and token[1:] not in (",", "!", ":", ";", " ", "{", "}", "|", "%", "#", "&", "_"):
            raise ValueError(f"Unsupported manuscript math command: {token}")
        depth += (token == "{") - (token == "}")
        if depth < 0 or token == "\\":
            raise ValueError("Unbalanced manuscript math")
    if depth:
        raise ValueError("Unbalanced manuscript math")
    return text


@lru_cache(maxsize=128)
def math_image(value, size):
    """Return a typeset formula, its dimensions in points and its baseline depth."""
    from matplotlib import rc_context
    from matplotlib.font_manager import FontProperties
    from matplotlib.mathtext import MathTextParser, math_to_image

    expr = "$" + math_source(value) + "$"
    data = BytesIO()
    prop = FontProperties(size=size)
    with rc_context({"text.usetex": False, "mathtext.fontset": "stix", "savefig.bbox": None}):
        width, height, depth, _, _ = MathTextParser("path").parse(expr, dpi=72, prop=prop)
        math_to_image(expr, data, prop=prop, dpi=288, format="png")
    return data.getvalue(), float(width), float(height), float(depth)
