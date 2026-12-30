"""Emit fresh native aircraft cases and compact physical ledgers for the Node parity suite."""

from __future__ import annotations

import json
from copy import deepcopy
from statistics import median
from time import perf_counter
from typing import Any

from temperature_load.domains.thermal_cabin.pack import ParametricAdapter, parametric_catalog
from temperature_load.domains.thermal_cabin.vnext.adapter import (
    HANDOFF, PARAMETRIC_BASELINES, derive_from_baseline,
)
from temperature_load.example_3_1 import verify_example
from temperature_load.project_io import DEMO_PATH
from temperature_load.workflow_io import load_catalog_project

Row = dict[str, Any]


def ledger(case: Row) -> Row:
    """Keep every load path, signed allocation, and optional transient sample."""
    physical = case["physical_outputs"]
    return dict(id=case["scenario_id"], outer_temp_c=case["outer_temp_c"], **case["final_totals"],
                paths=case["applied_contributions"],
                walls={key: [row["skin_heat_w"], row["rib_heat_w"]]
                       for key, row in physical["segments"].items()},
                transient=case.get("transient_series", {}).get("points", []))


def reference(project: Row, options: Row | None = None, timed: bool = False) -> Row:
    """Benchmark warmed runs separately from JSON transport and catalogue loading."""
    scenarios = [s for group in project["scenario_sets"] for s in group["scenarios"]]
    graph = {**project["workflow"], "options": options or {}}
    run = ParametricAdapter(project, graph).run
    cases = run.run_batch(scenarios)
    times = []
    if timed:
        for _ in range(5):
            start = perf_counter()
            run.run_batch(scenarios)
            times.append((perf_counter() - start) * 1000)
    return dict(project=project, options=options, cases=[ledger(c) for c in cases],
                median_ms=median(times) if times else None)


def main() -> None:
    """Exercise all catalogue cases and independent changes to Chapter 3 inputs."""
    results = {}
    for key in [HANDOFF, *PARAMETRIC_BASELINES]:
        project = derive_from_baseline(key)
        entry = reference(project, timed=key == HANDOFF)
        if key == HANDOFF:
            entry["legacy"] = load_catalog_project(DEMO_PATH.with_name("handoff_cabin_20261220.json"))
        else:
            build, scenarios, _ = PARAMETRIC_BASELINES[key]
            entry["legacy"] = dict(schema_version=3, model=build().to_dict(), scenario_sets=scenarios())
        results[key] = entry
    project = derive_from_baseline(HANDOFF)
    project["scenario_sets"] = [dict(id="physics", scenarios=[
        dict(id="hot", ambient_c=42., solar_irradiance_w_m2=900., wingbox_c=45.),
        dict(id="cold", ambient_c=-34., mach=.63, altitude_m=7000., cold=True, wingbox_c=-17.)])]
    model = project["model"]
    model["internal_radiations"] = [dict(id="panel", zone_id="cabin", area_m2=2.3,
                                         source_segment_id=model["segments"][1]["id"], view_factor=.8)]
    gap = model["segments"][0]["wall"]["net_skin"]["outer_gap"]
    gap.update(enabled=True, thickness_mode="fixed", thickness_m=.006)
    for name, options in {
        "radiation": dict(switches=dict(internal_radiation=True)),
        "auto": dict(methods=dict(interior_h="density_corrected_3_71")),
        "lumped": dict(switches=dict(transient=True)),
        "series": dict(switches=dict(transient=True), methods=dict(transient_solver="insulated_series_bi_gt_01"),
                       transient_config=dict(initial_temp_mode="cabin", duration_s=120., dt_s=20.)),
        "steady": dict(profile="ch3_steady_full"),
        "transient": dict(profile="ch3_transient", transient_config=dict(duration_s=300., dt_s=30.)),
    }.items():
        results[name] = reference(project, options)
    project = deepcopy(project)
    model = project["model"]
    model["partitions"][0].update(perimeter_m=2.86, fin_length_m=.24)
    model["segments"][0]["wall"]["ventilation"] = dict(thickness_m=.01, mass_flow_kg_s=.02,
                                                        channel_width_m=.8, flow_length_m=1.1)
    model["segments"][0]["windows"][0].update(optical_layers=[dict(tau=.7, rho=.1), dict(tau=.8, rho=.12)],
                                               inner_secondary_heat_fraction=.25)
    model["deicing_systems"] = [dict(id="film", zone_id="cockpit", type="electric_film", power_w=100.)]
    model["leakage_paths"] = [dict(id="seal", zone_id="cabin", mass_flow_kg_s=.01)]
    for row in project["scenario_sets"][0]["scenarios"]:
        row.update(profile_points=[dict(time_s=0., ambient_c=30.), dict(time_s=125., ambient_c=3.)])
    results["hardware"] = reference(project, dict(profile="ch3_transient",
                                      transient_config=dict(duration_s=125., dt_s=30., initial_temp_mode="cabin")))
    unified = deepcopy(project)
    unified["scenario_sets"][0]["scenarios"] = [
        dict(id="isa-speed", mode="flight", ambient_mode="isa_offset", isa_delta_c=15.,
             altitude_m=4300., speed_mode="tas_kt", speed_value=360., recovery_factor_mode="handoff_poly"),
        dict(id="fixed", mode="flight", ambient_c=10., altitude_m=1200., mach=.6,
             recovery_factor_mode="fixed", recovery_factor=.19),
    ]
    results["operating_point"] = reference(unified)
    for item in parametric_catalog()["presets"]:
        if item["catalog_role"] != "aircraft_baseline":
            continue
        for profile in ("handoff_compat", "ch3_steady_full", "ch3_transient"):
            results["catalog/" + item["id"] + "/" + profile] = reference(item["default_project"], dict(profile=profile))
    print(json.dumps(dict(example=verify_example(), results=results), ensure_ascii=True, allow_nan=False))


if __name__ == "__main__":
    main()
