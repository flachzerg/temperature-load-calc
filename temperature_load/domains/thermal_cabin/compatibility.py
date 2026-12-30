"""Preserve the historical solver, effective parameter semantics and evidence ledger."""

from __future__ import annotations

from dataclasses import replace
from math import fsum
from typing import Any

from ...project_io import InputError
from ...workbench.contracts import Row
from ...workflow import NodeRegistry, StrategyRegistry
from ...workflow_application import (
    HandoffRun, _snapshot, _summary, calculate_workflow, snapshot_parameters, workflow_plan,
)
from ...workflow_parameters import EffectiveParameters, _scenario_from_dict, pressure_at_altitude

HANDOFF = "handoff_20261220_v1"
PARAMETRIC = "parametric_cabin_v1"


def legacy_project(project: Row, workflow: Row) -> Row:
    """Map the v3 model container to the frozen v2 input without changing physics."""
    if project["schema_version"] != 3:
        return project
    return {**{key: value for key, value in project.items()
               if key not in ("model", "domain_id", "physics_profile", "workflow_id", "workflow_version")},
            "schema_version": 2, "aircraft": project["model"], "workflow": workflow}


def _edge_partitions(ambient: float, skin: float, cabin: float, pressure: float, limit: int,
                     thickness: float, conductivity: float, params: EffectiveParameters) -> Row:
    """Keep historical partition IDs and expose the direct and skin-fed terms separately."""
    from .ch3_physics import solve_partition_edge_fin

    ends = {}
    for key, part in (("B4", params.b4), ("B26", params.b26)):
        length = 1.1 * part.area_m2 / part.perimeter_m if part.perimeter_m else 0.
        fin = solve_partition_edge_fin(part.area_m2, cabin, ambient, skin,
            part.plate_thickness_m, part.plate_lambda, thickness, conductivity,
            left_h_w_m2_k=params.convection.inside_convection_w_m2_k, right_h_w_m2_k=part.outside_h_w_m2_k,
            perimeter_m=part.perimeter_m, fin_length_m=length)
        ends[key] = dict(partition_id=key, iterations=[], total_w=fin.total_left_w,
                         flat_wall_w=-fin.direct_heat_w, fin_w=fin.edge_left_w, **fin.to_dict())
    return ends


def handoff_controls(
    controls: Row,
    options: Row,
    scenario: Row,
    aircraft: Row,
    *,
    operating_point: Row | None = None,
) -> Row:
    """Apply independent gates and Chapter 3 kernels before producing historical DAG artifacts."""
    from ...handoff import BUILTIN_STRATEGIES, solar_flux
    from .ch3_physics import solve_multilayer_glazing
    from .parametric_run import _uses_unified_operating_point, cavity_transfer, interior_h, skin_boundary

    effective_scenario = scenario
    unified_op: Row | None = operating_point if operating_point is not None else controls.get("_resolved_operating_point")
    if unified_op is None and _uses_unified_operating_point(scenario):
        from .atmosphere import resolve_operating_point

        unified_op = resolve_operating_point(scenario)
    if unified_op is not None:
        effective_scenario = {
            **scenario,
            "ambient_c": unified_op["ambient_c"],
            "ambient_temperature_c": unified_op["ambient_c"],
            "mach": unified_op["mach"],
            "altitude_m": unified_op["altitude_m"],
            "solar_irradiance_w_m2": unified_op["solar_irradiance_w_m2"],
        }
    switches, methods = options["switches"], options["methods"]
    kernels = controls["kernels"].copy()
    defaults = controls["physical_defaults"].copy()
    plugins = controls["plugin_strategies"].copy()
    local = {**controls, "kernels": kernels, "physical_defaults": defaults, "plugin_strategies": plugins}
    if unified_op is not None:
        local["effective_scenario"] = effective_scenario
        local["operating_point"] = unified_op
    for gate, flag, node in (("wall", "skin_enabled", "structure.skin_band"),
                             ("wall", "fin_enabled", "structure.fin_region"), ("floor", "floor_enabled", "floor.solve"),
                             ("partitions", "endwall_enabled", "partition.endwall"),
                             ("personnel", "personnel_enabled", "loads.personnel")):
        if not switches[gate]:
            local[flag] = False
            defaults.pop(node, None)
    if not switches["floor"]:
        local["floor_default_w"] = None
    params = controls["parameters"]
    conv = params.convection
    pressure = pressure_at_altitude(effective_scenario["altitude_m"])
    if effective_scenario["mode"] == "flight" or params.ground_pressure_mode == "pressurized":
        pressure += params.delta_p_pa
    elif params.ground_pressure_mode == "sea_level_101325":
        pressure = 101325.
    h = interior_h({**effective_scenario, "cabin_pressure_pa": pressure},
                   {"cabin_velocity_m_s": conv.inside_air_speed_m_s, **aircraft},
                   effective_scenario["cabin_c"], conv.inside_convection_w_m2_k, methods["interior_h"])
    params = replace(params, convection=replace(conv, inside_convection_w_m2_k=h))
    if methods["skin_boundary"] != "handoff_table" and controls["environment_enabled"]:
        if unified_op is not None:
            flux = float(unified_op["solar_irradiance_w_m2"])
        elif effective_scenario.get("solar_irradiance_w_m2") is not None:
            flux = float(effective_scenario["solar_irradiance_w_m2"])
        else:
            flux = solar_flux(effective_scenario["altitude_m"], effective_scenario["cold"])
        u = 1. / (1. / h + params.wall.nominal_thickness_m / params.wall.conductivity_w_m_k)
        balance = skin_boundary(effective_scenario, methods, aircraft.get("outer_surface", {}),
                                effective_scenario["cabin_c"], flux, u if switches["wall"] else 0.,
                                operating_point=unified_op)
        local.update(skin_boundary="prescribed", prescribed_skin_c=balance["skin_temperature_c"], skin_balance=balance)
        kernels["skin.boundary"] = BUILTIN_STRATEGIES["skin.boundary", "prescribed"].implementation
    if methods["air_gap"] != "handoff_legacy":
        kernels["gap.transfer"] = cavity_transfer
    if methods["partition"] == "textbook_edge_fin_3_43":
        kernels["partition.transfer"] = _edge_partitions
    if not switches["glazing_conduction"]:
        params = replace(params, glazing_conduction=tuple(replace(w, u_w_m2_k=0.) for w in params.glazing_conduction))
        if "glazing.solve" in defaults:
            defaults["glazing.solve"] = {**defaults["glazing.solve"], "glazing_heat": 0.}
    if not switches["solar_radiation"]:
        params = replace(params, glazing_optical=tuple(replace(w, transmittance=0.) for w in params.glazing_optical))
        for key in ("solar.effective_area", "solar.transmittance"):
            plugins.pop(key, None)
        if "glazing.solve" in defaults:
            defaults["glazing.solve"] = {**defaults["glazing.solve"], "solar_heat": 0.}
    elif methods["glazing_optics"] == "multilayer_reflection_3_41":
        windows = {w["id"]: w for w in aircraft.get("glazing_optical", [])}
        optical = []
        for window in params.glazing_optical:
            spec = windows.get(window.id, {})
            layers = spec.get("optical_layers") or spec.get("layers") or [{"tau": window.transmittance}]
            gain = solve_multilayer_glazing(layers, 1., 1., secondary_inward_fraction=spec.get(
                "secondary_inward_fraction", spec.get("inner_secondary_heat_fraction", 0.)))
            optical.append(replace(window, transmittance=gain.inward_heat_w))
        params = replace(params, glazing_optical=tuple(optical))
    local["parameters"] = params
    factor = scenario.get("avionics_load_fraction", 1.) if switches["equipment"] else 0.
    if factor != 1.:
        for key in ("devices", "connected_devices"):
            local[key] = {uid: {name: value * factor for name, value in powers.items()}
                          for uid, powers in controls[key].items()}
        for key in ("equipment_w", "equipment_cockpit_w", "equipment_cabin_w"):
            local[key] *= factor
    return local


def handoff_sources(case: Row, scenario: Row, aircraft: Row, options: Row, controls: Row) -> list[Row]:
    """Build independent sources for the existing balance without introducing new graph nodes."""
    from .parametric_run import CH3_CHANNELS, auxiliary_loads

    eff_scenario = controls.get("effective_scenario", scenario)
    physical = case["physical_outputs"]
    if "skin_balance" in controls:
        physical["skin_balance"] = controls["skin_balance"]
    if "occupancy_fraction" in eff_scenario:
        fraction = eff_scenario["occupancy_fraction"]
        physical["personnel_by_zone"] = tuple(value * fraction for value in physical["personnel_by_zone"])
        physical["personnel"] = sum(physical["personnel_by_zone"])
        for role in case["detail_breakdown"]["personnel"]:
            role["factor"] *= fraction
            role["heat_w"] *= fraction
    zone_temps = case.get("zone_temperatures") or {}
    temperatures = {
        "cockpit": zone_temps.get("cockpit", eff_scenario["cabin_c"]),
        "cabin": zone_temps.get("cabin", eff_scenario["cabin_c"]),
    }
    auxiliary_loads(aircraft, eff_scenario, temperatures, case["t_skin_c"], options["switches"], physical)
    sources = []
    for key, (table, label, _) in CH3_CHANNELS.items():
        rows = physical.get(table, {})
        if not rows or not controls["terminal"]:
            continue
        values = {zone + "_w": fsum(row["heat_w"] for row in rows.values() if row["zone_id"] == zone)
                  for zone in temperatures}
        total = sum(values.values())
        sources.append(dict(id=key, label=label, category=key, port="total_heat", source_type="loads.total_balance",
                            total_w=total, value=total, status="passed", **values))
    return sources


def finish_handoff(case: Row, options: Row, controls: Row, scenario: Row, sources: list[Row], totals: Row) -> Row:
    """Publish additional balance inputs and split edge heat out of the existing endwall source."""
    from ...workflow_traces import field, rendered
    from .parametric_run import CH3_CHANNELS, transient_series

    sankey = case["sankey"]
    records = case["node_traces"]
    balance = next(record for record in records.values() if record["node_type"] == "loads.total_balance")
    if sources:
        case.update(totals, final_totals=dict(totals), opposite_sign_zones=totals["cockpit_w"] * totals["cabin_w"] < 0)
        for source in sources:
            key = source["id"]
            source["node_id"] = balance["node_id"]
            sankey["sources"].append(source)
            case["applied_contributions"][key] = {name: source[name] for name in ("cockpit_w", "cabin_w", "total_w")}
            case[key + "_applied_w"] = source["total_w"]
            if balance["formula_text"] != "Φ_{private}":
                table, title, formula = CH3_CHANNELS[key]
                balance.setdefault("additional_terms", []).append(dict(id=key, title=title, formula_text=formula,
                    formula_mathml=rendered(formula), substitutions=list(case["physical_outputs"][table].values()),
                    total_w=source["total_w"]))
                term = field(formula.split(" = ")[0], source["total_w"], "W", source["label"])
                balance["inputs_grouped"][0]["items"].append(term)
                balance["substitutions"].append(term)
                balance["formula_text"] += "+" + term["name"]
        for target in sankey["targets"]:
            target["total_w"] = target["value"] = case[target["id"] + "_w"]
    if options["methods"]["partition"] == "textbook_edge_fin_3_43":
        source = next((row for row in sankey["sources"] if row["id"] == "endwall"), None)
        ends = case["detail_breakdown"].get("partitions", {})
        if source and ends:
            gain = controls["transform_plan"]["total_term_scales"].get("structural", 1.)
            edge = dict(source, id="bulkhead_edge", label=CH3_CHANNELS["bulkhead_edge"][1])
            for name, key in (("cockpit_w", "B4"), ("cabin_w", "B26")):
                edge[name] = ends.get(key, {}).get("fin_w", 0.) * gain
                source[name] -= edge[name]
            edge["value"] = edge["total_w"] = edge["cockpit_w"] + edge["cabin_w"]
            source["value"] = source["total_w"] = source["cockpit_w"] + source["cabin_w"]
            sankey["sources"].append(edge)
    for trace in records.values():
        if trace["formula_text"] == "Φ_{private}":
            continue
        kind = trace["node_type"]
        if kind == "environment.skin_solar" and "skin_balance" in controls:
            detail = controls["skin_balance"]
            trace["section"] = detail
            method = options["methods"]["skin_boundary"]
            if method == "adiabatic_recovery":
                op = controls.get("operating_point")
                if op and op.get("skin_source") in ("explicit_skin_c", "specified", "ambient_c", "ambient"):
                    pass
                else:
                    if op and op.get("solar_source") == "specified":
                        solar_suffix = ", q_s=q_{s,input}"
                    elif case.get("cold") or (op and op.get("solar_source") in ("handoff_cold_zero", "cold_zero")):
                        solar_suffix = ", q_s=0"
                    else:
                        solar_suffix = ", q_s=1130+0.05h−(19h²)/7569000"
                    if "recovery_factor_effective" in detail:
                        trace["formula_text"] = "T_s=(T_a+273.15)(1+f Ma²)−273.15" + solar_suffix
                        trace["substitutions"].extend([
                            field("f", detail["recovery_factor_effective"], "-", "集总恢复因子"),
                            field("r_equiv", detail["r_equiv"], "-", "等效恢复系数"),
                        ])
                    else:
                        trace["formula_text"] = "T_s=(T_a+273.15)(1+0.2 r Ma²)−273.15" + solar_suffix
            else:
                trace["formula_text"] = "h_o(T_r−T_s)+q_{rad}+α q_s=" + ("K(T_s−T_c)" if method == "coupled_balance_3_67" else "0")
                trace["substitutions"].extend([field("h_o", detail["exterior_h"]["h_o_w_m2_k"], "W/(m² K)", "外表面对流系数"),
                                               field("T_r", detail["recovery_c"], "°C", "恢复温度")])
        elif kind == "partition.endwall" and options["methods"]["partition"] == "textbook_edge_fin_3_43":
            trace["formula_text"] = "Φ_{end}=Σ(UA(T_a−T_c)+η_b h_c A_b(T_s−T_c))"
        elif kind != "loads.total_balance" or not sources:
            continue
        trace["formula_notation"] = trace["formula_text"]
        trace["formula_mathml"] = rendered(trace["formula_text"])
        trace["hover_summary"].update(formula_text=trace["formula_text"], formula_mathml=trace["formula_mathml"])
    incoming = fsum(row["total_w"] for row in sankey["sources"])
    residual = incoming - case["total_w"]
    zone_residuals = {zone: fsum(row[zone + "_w"] for row in sankey["sources"]) - case[zone + "_w"]
                      for zone in ("cockpit", "cabin")}
    passed = abs(residual) <= 1e-4 and all(abs(value) <= 1e-4 for value in zone_residuals.values())
    sankey["balance"] = dict(input_w=incoming, output_w=case["total_w"], residual_w=residual,
                             tolerance_w=1e-4, passed=passed, zone_residuals_w=zone_residuals)
    if options["switches"]["transient"]:
        eff_scenario = controls.get("effective_scenario", scenario)
        p = controls["parameters"]
        defaults = dict(insulation_thickness_m=p.wall.nominal_thickness_m,
                        insulation_conductivity_w_m_k=p.wall.conductivity_w_m_k, skin_thickness_m=p.wall.skin_thickness_m)
        case["transient_series"] = transient_series(options, eff_scenario, case["t_skin_c"], case["t_cabin_c"],
            p.convection.inside_convection_w_m2_k, fsum(seg.area_m2 for seg in p.segments), case["total_w"],
            case["branches_w"]["skin_band"] + case["branches_w"]["frame_stringer"], defaults)
    return case


class HandoffAdapter:
    """Implement CompiledRun over one shared, validated historical calculation."""

    def __init__(self, project: Row, workflow: Row, nodes: NodeRegistry | None, strategies: StrategyRegistry | None) -> None:
        """Compile exactly once, retaining the original v1 read-only path."""
        self.source = project
        self.project = legacy_project(project, workflow)
        if workflow["id"] != "legacy-v1-compat":
            self.project = {**self.project, "workflow": workflow}
        self.workflow = workflow
        self.registries = {"node_registry": nodes, "strategy_registry": strategies}
        self.run = (None if workflow["id"] == "legacy-v1-compat"
                    else HandoffRun(self.project, workflow, **self.registries))

    @property
    def default_validation_mode(self) -> str:
        """Preserve observed plans for extension graphs and static plans for fixed topology."""
        if self.run and any(self.run.registry.executor(node["type"]) for node in self.run.nodes.values()):
            return "observed"
        return "static"

    def plan(self, **options: Any) -> Row:
        """Reuse public plan projection, optionally observing plugin branches."""
        return workflow_plan(self.project, self.workflow, **options, **self.registries, _compiled=self.run)

    def execute_case(self, scenario: Row) -> Row:
        """Evaluate a single historical operating point using the original kernel."""
        if self.run is None:
            return self.calculate(scenario_id=scenario["id"], single_case_only=True)["cases"][0]
        return self.run.run(_scenario_from_dict(scenario))

    def compare_case(self, scenario: Row, request: Row | None, active: Row) -> Row | None:
        """Evaluate both variants with identical controls."""
        return self.run.compare(_scenario_from_dict(scenario), request, active) if self.run else None

    def summarize(self, cases: list[Row]) -> Row:
        """Retain signed ground, flight and cold extrema."""
        return _summary(cases)

    def build_snapshot(self, cases: list[Row], representative: str) -> Row:
        """Build the original dual ledger from visible effective inputs."""
        if self.run is None:
            raise InputError("The read-only v1 workflow has no report ledger")
        return dict(_snapshot(cases, snapshot_parameters(self.run), representative))

    def calculate(self, **options: Any) -> Row:
        """Delegate legacy response shaping and retain v3 identity for new projects."""
        result = calculate_workflow(self.project, self.workflow, **options, **self.registries, _compiled=self.run)
        if self.source["schema_version"] == 3:
            result.update(domain_id=self.source["domain_id"], physics_profile=HANDOFF)
        return result
