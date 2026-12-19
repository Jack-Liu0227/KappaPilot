"""Normalize exact compositions, chemical systems and the bundled family."""
import re
from fractions import Fraction

SYMBOLS = set("""H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn
Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd
Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf
Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og""".split())
TOKEN = re.compile(r"([A-Z][a-z]?)(\d+(?:\.\d+)?)?")


def composition(formula):
    tokens = TOKEN.findall(formula)
    if not tokens or "".join(a + b for a, b in tokens) != formula:
        raise ValueError("Supply a chemical formula or a hyphenated chemical system")
    counts = {}
    for element, amount in tokens:
        n = Fraction(amount or "1")
        if element not in SYMBOLS or n <= 0:
            raise ValueError("Invalid element or stoichiometry")
        counts[element] = counts.get(element, 0) + n
    return {e: n / sum(counts.values()) for e, n in counts.items()}


def scope_for(material):
    value = material.strip().translate(str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789"))
    if re.fullmatch(r"(?:Ag-based chalcogenides|Ag基硫族化物)(?:\s*[\(（].*[\)）])?", value):
        return {"required_elements": ["Ag"], "any_of": ["S", "Se", "Te"], "max_elements": 4}
    parts = value.split("-")
    if len(parts) > 1 and all(e in SYMBOLS for e in parts):
        return {"required_elements": sorted(set(parts)), "max_elements": len(set(parts))}
    return {"required_elements": sorted(composition(value)), "formula": value}


def matches(scope, formula):
    comp = composition(formula)
    if scope.get("formula"):
        return comp == composition(scope["formula"])
    return (set(scope["required_elements"]) <= comp.keys()
            and len(comp) <= scope["max_elements"]
            and ("any_of" not in scope or bool(comp.keys() & set(scope["any_of"]))))
