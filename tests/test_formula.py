"""Verify the shared browser and Office equation structure."""

import unittest
from xml.etree import ElementTree as ET

from temperature_load.formula import MATHML, OMML, append_office_math, mathml, split_equation_lines
from temperature_load.server import browser_formulas


class FormulaTests(unittest.TestCase):
    """Check native math nodes for the workbench formula notation."""

    def test_latex_and_engine_notation_get_native_math_nodes(self) -> None:
        """Fractions, roots and paired scripts work in both renderers."""
        expression = r"q_s = \frac{T_{s,i}^4}{\sqrt{R_i}} + (t_c − t_a)/R"
        browser = ET.fromstring(mathml(expression))
        office = ET.Element("paragraph")
        append_office_math(office, expression)
        for name in ("mfrac", "msubsup", "msqrt", "msub"):
            self.assertIsNotNone(browser.find(f".//{{{MATHML}}}{name}"))
        for name in ("f", "sSubSup", "rad", "sSub"):
            self.assertIsNotNone(office.find(f".//{{{OMML}}}{name}"))
        self.assertNotIn(r"\frac", "".join(browser.itertext()))
        self.assertNotIn("q_s", "".join(office.itertext()))

    def test_does_not_promote_text_to_markup(self) -> None:
        """Numbered or user-originated prose cannot create a web element."""
        result = ET.fromstring(mathml("R_层 = 1/h <img>"))
        self.assertIn("<img>", "".join(result.itertext()))
        self.assertIsNone(result.find(".//img"))

    def test_batch_formula_has_one_relation_per_row_and_separate_notes(self) -> None:
        """Separate top-level relations without altering punctuation inside a group."""
        expression = "R_gap = 1/(h′ + h_r)；h′ = λ/δ，Nu′ = 1;\nε = 0.5"
        self.assertEqual(split_equation_lines(expression), (
            "R_gap = 1/(h′ + h_r)", "h′ = λ/δ", "Nu′ = 1", "ε = 0.5",
        ))
        self.assertEqual(split_equation_lines(r"\text{备注；续}；K=1/R"), (r"\text{备注；续}", "K=1/R"))
        trace = {"formula": expression, "substitution": "1 / 2；两侧温度见校核"}
        formulas = browser_formulas({"cases": [{"zones": [{"steps": [trace]}]}]})
        self.assertEqual(len(formulas[expression]), 4)
        self.assertTrue(all("<math " in item["mathml"] for item in formulas[expression]))
        self.assertEqual(formulas[trace["substitution"]][-1], {"text": "两侧温度见校核"})
