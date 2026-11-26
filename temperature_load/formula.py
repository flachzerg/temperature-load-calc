"""Render the engineering formula notation as native browser and Office math."""

import re
from dataclasses import dataclass
from functools import lru_cache
from xml.etree import ElementTree as ET

MATHML = "http://www.w3.org/1998/Math/MathML"
OMML = "http://schemas.openxmlformats.org/officeDocument/2006/math"
M = f"{{{OMML}}}"
TOKEN = re.compile(
    r"\\[A-Za-z]+|\\.|(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?"
    r"|[A-Za-z]+|[\u0370-\u03ff]+|[\u3400-\u9fff]+|[₀₁₂₃₄₅₆₇₈₉]+"
    r"|[⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+|\s+|.", re.DOTALL,
)
OPEN = {"(": ")", "[": "]", "{": "}"}
SCRIPT = "₀₁₂₃₄₅₆₇₈₉⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹"
NORMAL = str.maketrans(SCRIPT, "0123456789−+0123456789")
GREEK = dict(zip(
    "alpha beta gamma delta epsilon eta kappa lambda mu nu rho sigma tau phi omega".split(),
    "α β γ δ ε η κ λ μ ν ρ σ τ φ ω".split(), strict=True,
))
SYMBOLS = dict(zip(
    "cdot times sum prod approx le ge pm to pi Delta Phi Sigma".split(),
    "· × ∑ ∏ ≈ ≤ ≥ ± → π Δ Φ Σ".split(), strict=True,
)) | GREEK


RELATION_START = re.compile(r"\s*(?:[A-Za-z\u0370-\u03ff][^，,；;\n]{0,30}|\d+)\s*(?:=|≈|≤|≥)")


def split_equation_lines(expression: str) -> tuple[str, ...]:
    """Separate top-level relations while preserving notation inside math groups."""
    stack: list[str] = []
    start = 0
    rows: list[str] = []
    delimiters = OPEN | {"（": "）"}
    for position, token in enumerate(expression):
        if token in delimiters:
            stack.append(delimiters[token])
        elif stack and token == stack[-1]:
            stack.pop()
        elif not stack and (
            token in "；;\n" or (
                token == "，" and RELATION_START.match(expression, position + 1)
            )
        ):
            value = expression[start:position].strip()
            if value:
                rows.append(value)
            start = position + 1
    last = expression[start:].strip()
    if last:
        rows.append(last)
    return tuple(rows)


@dataclass(frozen=True)
class Term:
    """One reusable math expression node, including its visible text or children."""

    kind: str
    text: str = ""
    children: tuple["Term", ...] = ()


class FormulaReader:
    """Read nested factors, scripts, roots and fractions without evaluating them."""

    def __init__(self, expression: str) -> None:
        """Prepare a finite token sequence from the engine's formula text."""
        self.tokens = TOKEN.findall(expression.strip().replace(r"\(", "").replace(r"\)", ""))
        self.position = 0

    def peek(self) -> str:
        """Look ahead without consuming the current token."""
        return self.tokens[self.position] if self.position < len(self.tokens) else ""

    def take(self) -> str:
        """Consume one token, returning an empty marker at the end."""
        value = self.peek()
        if value:
            self.position += 1
        return value

    def whitespace(self) -> None:
        """Consume spaces around an explicit mathematical operand."""
        while self.peek().isspace():
            self.take()

    def primary(self) -> Term:
        """Read a single group, literal or supported LaTeX command."""
        token = self.take()
        command = token.removeprefix("\\")
        if token in OPEN:
            body = self.row(OPEN[token])
            has_close = self.peek() == OPEN[token]
            if has_close:
                self.take()
            if token == "{":
                return body
            return Term("group", token + (OPEN[token] if has_close else ""), (body,))
        if token.startswith("\\"):
            if command in {"left", "right", "displaystyle"}:
                return self.primary()
            if command in {"frac", "dfrac", "tfrac"}:
                self.whitespace()
                numerator = self.primary()
                self.whitespace()
                return Term("fraction", children=(numerator, self.primary()))
            if command in {"sqrt", "mathrm", "text", "operatorname"}:
                self.whitespace()
                argument = self.primary()
                return Term("root", children=(argument,)) if command == "sqrt" else argument
            token = SYMBOLS.get(command, " " if command in {",", ";", " ", "quad", "!"} else token)
        if token == "√":
            self.whitespace()
            argument = self.primary()
            if argument.kind == "group":
                argument = argument.children[0]
            return Term("root", children=(argument,))
        return Term("literal", token)

    def factor(self) -> Term:
        """Attach subscript, superscript and prime markers to their base."""
        base = self.primary()
        sub = sup = None
        while token := self.peek():
            if token in {"_", "^"}:
                self.take()
                self.whitespace()
                operand = self.primary()
                if token == "_":
                    sub = operand
                else:
                    sup = operand
            elif token[0] in SCRIPT:
                value = Term("literal", self.take().translate(NORMAL))
                if token[0] in SCRIPT[:10]:
                    sub = value
                else:
                    sup = value
            elif token in {"'", "′"}:
                base = Term("row", children=(base, Term("literal", "′")))
                self.take()
            else:
                break
        if sub is not None and sup is not None:
            return Term("both", children=(base, sub, sup))
        if sub is not None or sup is not None:
            return Term("sub" if sub is not None else "sup", children=(base, sub or sup))
        return base

    def row(self, until: str = "") -> Term:
        """Read a row and convert unambiguous slash operands into layout fractions."""
        terms: list[Term] = []
        while (value := self.peek()) and value != until:
            if value in {r"\right", r"\left"}:
                self.take()
                continue
            if value == "/":
                self.take()
                self.whitespace()
                while terms and terms[-1].text.isspace():
                    terms.pop()
                if terms and is_operand(terms[-1]) and (
                    self.peek() in OPEN or self.peek().startswith("\\") or self.peek()[:1].isalnum()
                ):
                    numerator = terms.pop()
                    if numerator.kind == "group" and terms and is_operand(terms[-1]):
                        numerator = Term("row", children=(terms.pop(), numerator))
                    terms.append(Term("fraction", children=(numerator, self.factor())))
                else:
                    terms.append(Term("literal", "/"))
            else:
                terms.append(self.factor())
        return Term("row", children=tuple(terms))


def is_operand(term: Term) -> bool:
    """Identify terms that can sit on either side of a slash."""
    return term.kind != "literal" or term.text[:1].isalnum()


@lru_cache(maxsize=512)
def parse_formula(expression: str) -> Term:
    """Parse a formula used in this application, retaining unknown tokens as text."""
    return FormulaReader(expression).row()


def _browser_term(term: Term) -> ET.Element:
    """Map one math node to its element in the MathML namespace."""
    if term.kind in {"row", "group"}:
        node = ET.Element("mrow")
        if term.kind == "group":
            ET.SubElement(node, "mo").text = term.text[0]
        node.extend(map(_browser_term, term.children))
        if term.kind == "group" and len(term.text) == 2:
            ET.SubElement(node, "mo").text = term.text[-1]
        return node
    if term.kind == "literal":
        value = term.text
        if value[:1].isdigit() or re.fullmatch(r"\.\d+", value):
            tag = "mn"
        elif re.search(r"[\u3400-\u9fff]", value) or value.isspace():
            tag = "mtext"
            if value.isspace():
                value = " "
        else:
            tag = "mi" if value[:1].isalpha() else "mo"
        node = ET.Element(tag)
        node.text = value
        return node
    names = {"fraction": "mfrac", "root": "msqrt", "sub": "msub", "sup": "msup", "both": "msubsup"}
    node = ET.Element(names[term.kind])
    node.extend(map(_browser_term, term.children))
    return node


def mathml(expression: str) -> str:
    """Serialize a display equation with escaped user and engine text."""
    node = ET.Element("math", {"xmlns": MATHML, "display": "block"})
    node.append(_browser_term(parse_formula(expression)))
    return ET.tostring(node, encoding="unicode")


def _office_text(parent: ET.Element, value: str) -> None:
    """Write a text run preserving intentional spaces within a math expression."""
    if not value:
        return
    run = ET.SubElement(parent, M + "r")
    text = ET.SubElement(run, M + "t", {"{http://www.w3.org/XML/1998/namespace}space": "preserve"})
    text.text = value


def _office_term(parent: ET.Element, term: Term) -> None:
    """Write editable Office math, merging sequential text runs where possible."""
    if term.kind in {"row", "group"}:
        literal = term.text[:1] if term.kind == "group" else ""
        for child in term.children:
            if child.kind == "literal":
                literal += child.text
            else:
                _office_text(parent, literal)
                literal = ""
                _office_term(parent, child)
        if term.kind == "group" and len(term.text) == 2:
            literal += term.text[-1]
        _office_text(parent, literal)
    elif term.kind == "literal":
        _office_text(parent, term.text)
    elif term.kind == "root":
        node = ET.SubElement(parent, M + "rad")
        properties = ET.SubElement(node, M + "radPr")
        ET.SubElement(properties, M + "degHide", {M + "val": "1"})
        ET.SubElement(node, M + "deg")
        _office_term(ET.SubElement(node, M + "e"), term.children[0])
    else:
        kind, fields = {
            "fraction": ("f", ("num", "den")),
            "sub": ("sSub", ("e", "sub")),
            "sup": ("sSup", ("e", "sup")),
            "both": ("sSubSup", ("e", "sub", "sup")),
        }[term.kind]
        node = ET.SubElement(parent, M + kind)
        for field, child in zip(fields, term.children, strict=True):
            _office_term(ET.SubElement(node, M + field), child)


def append_office_math(parent: ET.Element, expression: str) -> None:
    """Insert a native Office Math expression into an existing Word paragraph."""
    _office_term(ET.SubElement(parent, M + "oMath"), parse_formula(expression))
