"""Regression test for the frozen 1215 steady-load flow (scripts/steady_1215)."""

from __future__ import annotations

import importlib.util
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
FLOW = HERE.parent / "scripts" / "steady_1215"


class Steady1215Test(unittest.TestCase):
    def test_frozen_numbers(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = pathlib.Path(tmp_dir)
            for name in ("calc1207.py", "envelope_sweep.py"):
                shutil.copy(FLOW / name, tmp / name)
            env = dict(os.environ, INS_OVERRIDE_MM="50.8", DATA_SUFFIX="")
            for script in ("calc1207.py", "envelope_sweep.py"):
                subprocess.run(
                    [sys.executable, str(tmp / script)],
                    env=env, cwd=tmp, check=True, capture_output=True, text=True,
                    encoding="utf-8", errors="replace",
                )

            calc = json.loads((tmp / "calc1207.json").read_text(encoding="utf-8"))
            envelope = json.loads((tmp / "envelope.json").read_text(encoding="utf-8"))

            spec = importlib.util.spec_from_file_location("steady1215_calc", tmp / "calc1207.py")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)

            hot = next(c for c in calc["conditions"] if c["id"] == "hot")
            delta_t = hot["t_s"] - hot["t_c"]
            glass = module.glazing_heat(hot["t_s"], hot["t_c"])
            by_section = {"A": 0.0, "B": 0.0, "C": 0.0, "D": 0.0}
            for group in ("bands", "frames", "stringers"):
                for row in calc[group]:
                    by_section[row["section"]] += row["phi_hot"]
            floor = sum(f["total"] for f in calc["floors"] if f["condition"] == "hot")
            partitions = {p["id"]: p["heat"] for p in calc["partitions"]
                          if p.get("condition") == "hot"}
            cockpit = by_section["A"] + partitions["B4"] + glass["cockpit"]
            cabin = (by_section["B"] + by_section["C"] + by_section["D"] + floor
                     + partitions["B26"] + glass["cabin"])

            self.assertAlmostEqual(cockpit / delta_t, 29.7, delta=0.15)
            self.assertAlmostEqual(cabin / delta_t, 63.4, delta=0.15)
            self.assertAlmostEqual((cockpit + cabin) / delta_t, 93.0, delta=0.2)

            isa25 = next(r for r in envelope["ground"]
                         if r["weather"] == "ISA+25" and r["altitude_m"] == 0)
            self.assertAlmostEqual(isa25["ua"], 92.1, delta=0.3)

    def test_flow_script_files_exist(self) -> None:
        for name in ("calc1207.py", "envelope_sweep.py", "make_thick.py"):
            self.assertTrue((FLOW / name).is_file(), name)


if __name__ == "__main__":
    unittest.main()
