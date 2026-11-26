"""Verify completeness and escaping at the standalone calculation book boundary."""

from html.parser import HTMLParser
import unittest

from temperature_load.application import calculate_batch, selected_project
from temperature_load.calculation_book import generate_calculation_book
from temperature_load.project_io import DEMO_PATH, load_project


class BookParser(HTMLParser):
    """Collect trace identities, equation structures, and internal anchors from HTML."""

    def __init__(self) -> None:
        """Start with no sections, links, or steps visited."""
        super().__init__()
        self.case = ""
        self.zone = ""
        self.steps: list[tuple[str, str, str]] = []
        self.iterations = 0
        self.ids: list[str] = []
        self.links: list[str] = []
        self.tags: set[str] = set()
        self.attributes: set[str] = set()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        """Record the nested path of each trace, along with portable-resource markers."""
        values = {key: value or "" for key, value in attrs}
        self.tags.add(tag)
        self.attributes.update(values)
        if "id" in values:
            self.ids.append(values["id"])
        if "href" in values:
            self.links.append(values["href"])
        if "data-scenario-id" in values:
            self.case = values["data-scenario-id"]
        if "data-zone-id" in values:
            self.zone = values["data-zone-id"]
        if "data-step-id" in values:
            self.steps.append((self.case, self.zone, values["data-step-id"]))
        if "data-iteration" in values:
            self.iterations += 1


class CalculationBookTests(unittest.TestCase):
    """Compare all six public cases and adversarial text to the resulting document."""

    def test_demo_contains_every_step_and_iteration_in_original_order(self) -> None:
        """Preserve recurring step IDs in every case and cabin, with complete iterations."""
        project = load_project(DEMO_PATH)
        batch = calculate_batch(project)
        cases = batch["cases"]
        expected = [(case["scenario_id"], zone["zone_id"], step["id"])
                    for case in cases for zone in case["zones"] for step in zone["steps"]]
        iterations = sum(len(step.get("iterations", [])) for case in cases for zone in case["zones"] for step in zone["steps"])
        content = generate_calculation_book(selected_project(project, batch), cases).decode("utf-8")
        parser = BookParser()
        parser.feed(content)
        self.assertEqual(expected, parser.steps)
        self.assertGreater(iterations, 0)
        self.assertEqual(iterations, parser.iterations)
        self.assertTrue({"math", "mfrac", "msub", "details"}.issubset(parser.tags))
        self.assertEqual(len(parser.ids), len(set(parser.ids)))
        self.assertTrue(all(link.startswith("#") and link[1:] in parser.ids for link in parser.links))
        self.assertIn("残差", content)
        self.assertIn("工程输入快照", content)

    def test_user_text_cannot_create_tags_attributes_or_remote_resources(self) -> None:
        """Treat user-authored title, reference, formula, snapshot, and iteration values as text."""
        injected = '<script src="https://example.org/script.js">alert(1)</script>'
        project = {"schema_version": 1, "aircraft": {"name": injected, "sources": [injected]}, "scenario_sets": []}
        zone = {"zone_id": injected, "name": injected, "cabin_c": 20, "skin_c": 21,
                "total_w": 1.25, "cooling_w": 1.25, "heating_w": 0, "loads_w": {"wall": 1.25},
                "steps": [{"id": injected, "section": injected, "title": injected, "reference": injected,
                           "formula": injected, "substitution": injected, "value": 1.25, "unit": injected,
                           "iterations": [{"iteration": 1, "residual_w": 0.000012345678, injected: injected}]}]}
        cases = [{"scenario_id": injected, "label": injected, "mode": "ground", "altitude_m": 0, "ambient_c": 25,
                  "zones": [zone], "total_w": 1.25, "cooling_w": 1.25, "heating_w": 0}]
        content = generate_calculation_book(project, cases).decode("utf-8")
        parser = BookParser()
        parser.feed(content)
        self.assertEqual(parser.steps, [(injected, injected, injected)])
        self.assertFalse({"script", "link", "iframe"} & parser.tags)
        self.assertTrue(parser.attributes.isdisjoint({"src", "onload", "onerror"}))
        self.assertIn("&lt;script", content)
        self.assertIn("1.2345678e-05", content)
