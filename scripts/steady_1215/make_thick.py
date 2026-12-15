"""Run the frozen 1215 steady-load flow: structure model and ISA envelope.

Outputs ``calc1207{DATA_SUFFIX}.json`` and ``envelope{DATA_SUFFIX}.json`` next to
this script, matching the figures frozen in the 2026-12-16 design freeze:

* 40 C ground (skin 43.76 C, cabin 24 C, dT = 19.76 K): UA cockpit 29.7,
  cabin 63.4, total 93.0 W/K
* ISA+25 ground at 0 m (skin 49.52 C): UA 29.8 / 62.3 / 92.1 W/K
"""

from __future__ import annotations

import os
import pathlib
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent


def run(env_extra: dict[str, str]) -> None:
    env = dict(os.environ)
    env.update(env_extra)
    for script in ("calc1207.py", "envelope_sweep.py"):
        result = subprocess.run(
            [sys.executable, str(HERE / script)],
            env=env,
            cwd=HERE.parents[1],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        print(script, result.returncode)
        if result.returncode:
            print(result.stderr[-800:])
            raise SystemExit(result.returncode)


def main() -> None:
    # 加厚版（全机隔热层 50.8 mm）
    run({"INS_OVERRIDE_MM": "50.8", "DATA_SUFFIX": "_thick"})


if __name__ == "__main__":
    main()
