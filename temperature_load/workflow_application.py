"""Execute built-in v2 workflows and shape the frozen WorkflowResult contract."""

from __future__ import annotations

import hashlib
import json
from dataclasses import replace
from math import isfinite
from typing import Any, Mapping

from .application import calculate_batch
from .custom_nodes import CUSTOM, NodeInputError
from .workflow_traces import context_values, decorate_case
from .handoff import (
    BUILTIN_STRATEGIES, INS_LAMBDA, HandoffScenario, PRESSURE_TABLE, SEGMENTS,
    calculate_handoff_case, invoke_plugin_strategy,
)
from .project_io import InputError, validate_project, select_version, index_by_id
from .workflow import PortSpec, WorkflowError, _resolve_port, builtin_node_registry, builtin_strategy_registry, validate_workflow
from .workflow import WorkflowDefinition, WorkflowExecutor
from .workflow_io import effective_workflow
from .workflow_circuit import case_artifact_splits, case_artifacts, circuit
from .workflow_privacy import redact


HANDOFF_WORKFLOW_ID = "handoff-cabin-20261220"


def handoff_workflow() -> dict[str, Any]:
    """Return the executable graph for frames ①–⑰ and its cross nodes."""
    nodes = [
        ("n01", "geometry.layout"), ("n02", "surface.inventory"),
        ("n03", "geometry.frame_stringer"), ("n04", "surface.net_area"),
        ("n05", "structure.band_map"), ("n06", "structure.fin_region"),
        ("n07", "structure.skin_band"), ("n08", "boundary.materials"),
        ("n09", "branch.floor_gate"), ("n10", "floor.boundary"),
        ("n11", "floor.fin_geometry"), ("n12", "floor.solve"),
        ("n13", "loads.structure"), ("n14", "glazing.inventory"),
        ("n15", "glazing.solve"), ("n16", "scenario.resolve"),
        ("n17", "environment.skin_solar"), ("n18", "partition.endwall"),
        ("n19", "loads.personnel"), ("n20", "loads.total_balance"),
        ("n22", "loads.equipment"),
        ("n21", "loads.ua"),
    ]
    edges = [
        {"id": "e16_17", "from": "n16.ambient_temperature", "to": "n17.ambient_temperature"},
        {"id": "e17_07", "from": "n17.skin_temperature", "to": "n07.skin_temperature"},
        {"id": "e17_06", "from": "n17.skin_temperature", "to": "n06.skin_temperature"},
        {"id": "e17_15", "from": "n17.skin_temperature", "to": "n15.skin_temperature"},
        {"id": "e17_18", "from": "n17.skin_temperature", "to": "n18.skin_temperature"},
        {"id": "e16_07c", "from": "n16.cabin_temperature", "to": "n07.cabin_temperature"},
        {"id": "e16_06c", "from": "n16.cabin_temperature", "to": "n06.cabin_temperature"},
        {"id": "e16_15c", "from": "n16.cabin_temperature", "to": "n15.cabin_temperature"},
        {"id": "e16_18c", "from": "n16.cabin_temperature", "to": "n18.cabin_temperature"},
        {"id": "e02_04", "from": "n02.opaque_skin_area", "to": "n04.opaque_skin_area"},
        {"id": "e07_13", "from": "n07.band_heat", "to": "n13.heat_terms"},
        {"id": "e06_13", "from": "n06.frame_heat", "to": "n13.heat_terms"},
        {"id": "e12_13", "from": "n12.floor_heat", "to": "n13.heat_terms"},
        {"id": "e18_13", "from": "n18.endwall_heat", "to": "n13.heat_terms"},
        {"id": "e15g_13", "from": "n15.glazing_heat", "to": "n13.heat_terms"},
        {"id": "e13_20", "from": "n13.structural_heat", "to": "n20.heat_terms"},
        {"id": "e15s_20", "from": "n15.solar_heat", "to": "n20.heat_terms"},
        {"id": "e19_20", "from": "n19.personnel_heat", "to": "n20.heat_terms"},
        {"id": "e22_20", "from": "n22.equipment_heat", "to": "n20.heat_terms"},
        {"id": "e13_21", "from": "n13.structural_heat", "to": "n21.structural_heat"},
        {"id": "e17_21s", "from": "n17.skin_temperature", "to": "n21.skin_temperature"},
        {"id": "e16_21c", "from": "n16.cabin_temperature", "to": "n21.cabin_temperature"},
    ]
    return {
        "id": HANDOFF_WORKFLOW_ID, "version": 1, "preset": HANDOFF_WORKFLOW_ID,
        "nodes": [{"id": node_id, "type": node_type, "enabled": node_id != "n22",
                   "disabled_reason": "参考版未计入" if node_id == "n22" else ""} for node_id, node_type in nodes],
        "edges": edges,
        "strategies": {
            "skin.boundary": "flight_recovery_table_v1",
            "gap.transfer": "natural_radiation_v1",
            "insulation.effective": "compressed_effective_thickness",
            "solar.effective_area": "max_projection_scan_1deg",
            "solar.transmittance": "layer_reflection_absorption",
            "floor.transfer": "double_cavity_fin_v1",
            "partition.transfer": "endwall_b1_26frame_pressurized",
            "personnel.sensible": "handoff_cold_factor_0_2",
            "ua.definition": "per_case_structural_delta_t",
        },
        "solver": {"gap_delta_r_tolerance": 1e-7, "max_iterations": 60},
    }


def _project_hash(project: Mapping[str, Any]) -> str:
    """Return a deterministic hash without exposing local input paths."""
    encoded = json.dumps(project, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _scenario_from_dict(value: Mapping[str, Any]) -> HandoffScenario:
    """Convert a v2 scenario row into the typed handoff scenario."""
    for key in ("id", "label", "mode"):
        if not isinstance(value.get(key), str) or not value[key].strip():
            raise NodeInputError("n16", f"无效的工况字段 {key}")
    for key in ("ambient_c", "cabin_c", "altitude_m"):
        if type(value.get(key)) not in (float, int) or not isfinite(value[key]):
            raise NodeInputError("n16", f"{key} 必须为有限数值", value["id"])
    if value["mode"] not in {"ground", "flight"} or value["altitude_m"] not in PRESSURE_TABLE:
        raise NodeInputError("n16", "请使用地面或飞行模式及压力表支持的高度", value["id"])
    mach = value.get("mach")
    if (mach is not None or value["mode"] == "flight") and (
            type(mach) not in (int, float) or not isfinite(mach) or mach < 0):
        raise NodeInputError("n16", "请提供有效的飞行马赫数", value["id"])
    weather = value.get("weather", value["label"])
    if not isinstance(weather, str) or not isinstance(value.get("cold", False), bool):
        raise NodeInputError("n16", "天气须为文本，冷天标记须为布尔值", value["id"])
    return HandoffScenario(
        id=value["id"], label=value["label"].replace("\u00b7", "|"), weather=weather,
        mode=value["mode"], altitude_m=int(value["altitude_m"]), ambient_c=float(value["ambient_c"]),
        mach=mach, cabin_c=float(value["cabin_c"]), cold=value.get("cold", weather.startswith("冷天")),
    )


def _selected_handoff_scenarios(project: Mapping[str, Any], scenario_set_id: str | None) -> list[HandoffScenario]:
    """Resolve the explicit handoff envelope rows from a project snapshot."""
    selected = select_version(dict(project), scenario_set_id)
    rows = selected.get("scenarios")
    if not isinstance(rows, list) or not rows or not all(isinstance(row, dict) for row in rows):
        raise InputError("工况集必须包含工况对象")
    index_by_id(rows, "scenarios")
    return [_scenario_from_dict(item) for item in rows]


def _workflow_controls(
    workflow: Mapping[str, Any], project: Mapping[str, Any], plan: dict,
    strategy_registry: Any | None = None,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    """Resolve node flags, conditions, strategies, and equipment config into physics controls."""
    nodes = {node["id"]: node for node in workflow["nodes"]}
    strategies = {**handoff_workflow()["strategies"], **workflow.get("strategies", {})}
    strategy_registry = strategy_registry or builtin_strategy_registry()
    kernels: dict[str, Any] = {}
    plugin_strategies: dict[str, Any] = {}
    for interface_id, strategy_id in strategies.items():
        try:
            _, impl = strategy_registry.get(str(interface_id), str(strategy_id))
        except WorkflowError as error:
            raise InputError(str(error)) from error
        if (interface_id, strategy_id) in BUILTIN_STRATEGIES:
            kernels[interface_id] = impl
        else:
            plugin_strategies[interface_id] = impl
    states: dict[str, dict[str, Any]] = {}
    for node_id, node in nodes.items():
        branch = plan["branch_states"][node_id]
        enabled = branch == "active"
        status = "active" if enabled else ("disabled" if branch == "disabled" else "skipped")
        if not enabled and node.get("on_disabled", "skip_branch") == "error":
            raise NodeInputError(node_id, "该节点禁止停用")
        if not enabled and node.get("type") == "loads.equipment" and node.get("on_disabled", "skip_branch") == "use_default":
            status = "defaulted"
            reason = "采用默认输出"
        else:
            is_private = node_id in plan["privacy"].private
            reason = "" if enabled else ("节点未启用" if is_private else str(node.get("disabled_reason") or "节点未启用"))
        states[node_id] = {"status": status, "reason": reason}
    ids = {node["type"]: key for key, node in nodes.items()}

    def active(kind: str) -> bool:
        """Find active physical instances by declared type rather than preset ID."""
        return kind in ids and states[ids[kind]]["status"] == "active"

    boundary_config = nodes[ids["environment.skin_solar"]].get("config", {})
    solver = workflow.get("solver", {})
    limit = solver.get("max_iterations", 60)
    tolerance = solver.get("gap_delta_r_tolerance", 1e-7)
    if type(limit) is not int or not 1 <= limit <= 1000:
        raise NodeInputError("solver", "max_iterations 必须为 1 至 1000 的整数")
    if type(tolerance) not in (float, int) or not isfinite(tolerance) or tolerance <= 0:
        raise NodeInputError("solver", "gap_delta_r_tolerance 必须为有限正数")
    raw_segments = project["aircraft"].get("segments")
    if not isinstance(raw_segments, list) or not raw_segments:
        raise InputError("aircraft.segments: expected a nonempty array")
    available = index_by_id(raw_segments, "aircraft.segments")
    missing_segments = [s.id for s in SEGMENTS if s.id not in available]
    if missing_segments:
        raise InputError(f"aircraft.segments: missing required segments {missing_segments!r}")
    segments = tuple(replace(s, area_m2=float(available[s.id]["opaque_skin_area_m2"])) for s in SEGMENTS)
    if any(not isfinite(s.area_m2) or s.area_m2 <= 0 for s in segments):
        raise NodeInputError("n02", "不透明蒙皮面积必须为有限正数")
    for seg_id, seg in available.items():
        if "has_airtight_floor" in seg and type(seg["has_airtight_floor"]) is not bool:
            raise InputError(f"aircraft.segments.{seg_id}.has_airtight_floor: expected boolean; received {seg['has_airtight_floor']!r}")
    has_airtight_floor = available["C"].get("has_airtight_floor", True)
    floor_nodes = ("branch.floor_gate", "floor.boundary", "floor.fin_geometry", "floor.solve")
    floor_default_w: float | None = None
    floor_cascade_off = not has_airtight_floor or not all(active(n) for n in floor_nodes[:-1])
    if floor_cascade_off:
        for kind in floor_nodes[1:]:
            if active(kind):
                nid = ids[kind]
                mode = nodes[nid].get("on_disabled", "skip_branch")
                if mode == "error":
                    raise NodeInputError(nid, "地板分支未启用且该节点禁止跳过")
                states[nid] = {"status": "skipped", "reason": "地板分支未启用"}
    physical_defaults: dict[str, dict[str, float]] = {}
    defaultable_ports = {
        "floor.solve": {"floor_heat"},
        "loads.personnel": {"personnel_heat"},
        "glazing.solve": {"glazing_heat", "solar_heat"},
        "structure.skin_band": {"band_heat"},
        "structure.fin_region": {"frame_heat", "stringer_heat"},
        "partition.endwall": {"endwall_heat"},
    }
    for kind, allowed_ports in defaultable_ports.items():
        nid = ids.get(kind)
        if not nid or states[nid]["status"] == "active":
            continue
        if nodes[nid].get("on_disabled", "skip_branch") != "use_default":
            continue
        defaults = nodes[nid].get("config", {}).get("default_outputs", {})
        if not isinstance(defaults, Mapping) or not defaults:
            raise NodeInputError(nid, "缺少 default_outputs")
        unknown = set(defaults) - allowed_ports
        if unknown:
            raise NodeInputError(nid, f"默认输出包含未知端口 {sorted(unknown)!r}")
        parsed: dict[str, float] = {}
        for pname, pval in defaults.items():
            if type(pval) not in (int, float) or not isfinite(pval):
                raise NodeInputError(nid, f"默认输出 {pname} 须为有限数值")
            parsed[pname] = float(pval)
        physical_defaults[kind] = parsed
        states[nid] = {"status": "defaulted", "reason": "采用默认输出"}
    if "floor.solve" in physical_defaults:
        floor_default_w = physical_defaults["floor.solve"]["floor_heat"]
    glazing = nodes.get(ids.get("glazing.solve"), {}).get("config", {})
    insulation = project["aircraft"].get("insulation")
    if not isinstance(insulation, Mapping):
        raise InputError("aircraft.insulation: expected an object")
    nominal = insulation.get("nominal_thickness_m")
    if type(nominal) not in (int, float) or not isfinite(nominal) or nominal <= 0:
        raise InputError("aircraft.insulation.nominal_thickness_m: expected a finite positive number")
    conductivity = insulation.get("conductivity_w_m_k", INS_LAMBDA)
    if type(conductivity) not in (int, float) or not isfinite(conductivity) or conductivity <= 0:
        raise InputError("aircraft.insulation.conductivity_w_m_k: expected a finite positive number")
    insulation_m = nominal
    insulation_used = active("structure.skin_band") or active("structure.fin_region") or active("floor.solve")
    if insulation_used and "insulation.effective" in plugin_strategies:
        raw_ins = invoke_plugin_strategy(
            plugin_strategies["insulation.effective"], (nominal,),
            {"nominal_thickness_m": nominal, "nominal": nominal, "insulation_thickness_m": nominal},
        )
        insulation_m = float(
            raw_ins["insulation_thickness_m"]
            if isinstance(raw_ins, Mapping) and "insulation_thickness_m" in raw_ins
            else raw_ins
        )
    controls = {
        "segments": segments, "strategies": strategies, "plugin_strategies": plugin_strategies,
        "has_airtight_floor": has_airtight_floor,
        "floor_default_w": floor_default_w,
        "physical_defaults": physical_defaults,
        "environment_enabled": active("environment.skin_solar"),
        "solar_strategy": strategies["solar.effective_area"],
        "azimuth_deg": float(glazing.get("azimuth_deg", 0)), "elevation_deg": float(glazing.get("elevation_deg", 0)),
        "skin_enabled": active("structure.skin_band"), "fin_enabled": active("structure.fin_region"),
        "floor_enabled": active("floor.solve") or floor_default_w is not None,
        "glazing_enabled": active("glazing.solve"),
        "endwall_enabled": active("partition.endwall"), "personnel_enabled": active("loads.personnel"),
        "ua_enabled": active("loads.ua"),
        "partition_strategy": strategies["partition.transfer"], "max_iterations": limit,
        "gap_delta_r_tolerance": tolerance, **circuit(nodes, plan, states, project["aircraft"]),
        "gap_strategy": strategies.get("gap.transfer", "natural_radiation_v1"),
        "fixed_gap_h_w_m2_k": float(workflow.get("solver", {}).get("fixed_gap_h_w_m2_k", 5.0)),
        "skin_boundary": strategies.get("skin.boundary", "flight_recovery_table_v1"),
        "skin_offset_k": plan["transform_plan"]["global_skin_offset_k"],
        "balance_id": ids["loads.total_balance"],
        "prescribed_skin_c": boundary_config.get("skin_c"),
        "insulation_strategy": strategies.get("insulation.effective", "compressed_effective_thickness"),
        "insulation_thickness_m": insulation_m, "nominal_insulation_m": nominal,
        "insulation_conductivity": conductivity, "kernels": kernels,
        "floor_strategy": strategies.get("floor.transfer", "double_cavity_fin_v1"),
        "personnel_strategy": strategies.get("personnel.sensible", "handoff_cold_factor_0_2"),
    }
    for key in ("equipment_w", "fixed_gap_h_w_m2_k", "insulation_thickness_m", "azimuth_deg", "elevation_deg"):
        if not isfinite(controls[key]):
            raise InputError(f"{key} 必须为有限数值")
    if controls["fixed_gap_h_w_m2_k"] <= 0 or controls["insulation_thickness_m"] <= 0:
        raise InputError("换热系数及隔热厚度必须为正")
    if controls["skin_boundary"] == "prescribed" and controls["prescribed_skin_c"] is None:
        raise NodeInputError("n17", "指定蒙皮温度时请填写 skin_c")
    return controls, states


def _case_controls(scenario: HandoffScenario, options: dict[str, Any]) -> dict[str, Any]:
    """Resolve a local offset against this point's selected boundary, evaluating the strategy once."""
    offset = options["transform_plan"]["branch_skin_offsets"].get("skin_band", 0.0)
    if not offset or not options["skin_enabled"] or not options["environment_enabled"]:
        return options
    plugins = options["plugin_strategies"].copy()
    boundary = plugins.pop("skin.boundary", None)
    if boundary is None:
        skin_c = options["kernels"]["skin.boundary"](scenario, options["prescribed_skin_c"])
    else:
        raw = invoke_plugin_strategy(
            boundary, (scenario.ambient_c, scenario.altitude_m, scenario.mach, scenario.cold),
            {"ambient_c": scenario.ambient_c, "altitude_m": scenario.altitude_m, "mach": scenario.mach,
             "cold": scenario.cold, "mode": scenario.mode, "cabin_c": scenario.cabin_c, "scenario_id": scenario.id},
        )
        skin_c = float(raw["skin_c"] if isinstance(raw, Mapping) else raw)
    # Reuse the resolved reference for every other branch, including UA, in the same solve.
    prescribed = BUILTIN_STRATEGIES["skin.boundary", "prescribed"].implementation
    return {**options, "plugin_strategies": plugins, "kernels": {**options["kernels"], "skin.boundary": prescribed},
            "prescribed_skin_c": skin_c, "branch_skin_c": {"skin_band": skin_c + options["skin_offset_k"] + offset}}


def _sum_zones(totals: dict[str, Any], balance_id: str, scenario_id: str) -> None:
    """Use the two signed zones as the authoritative total, including after custom corrections."""
    total = totals["cockpit_w"] + totals["cabin_w"]
    if not isfinite(total):
        raise NodeInputError(balance_id, "分舱热流之和超过有限数值范围", scenario_id, port="heat_terms")
    totals["total_w"] = total


def _apply_balance_scales(case: dict[str, Any], options: dict[str, Any]) -> None:
    """Collect signed zone contributions without altering producer artifacts or structural UA."""
    physical = case["physical_outputs"]
    physical["structural"] = case["structural_w"]
    physical["structural_by_zone"] = case["structural_cockpit_w"], case["structural_cabin_w"]
    scales = options["transform_plan"]["total_term_scales"]

    def contribution(name: str) -> tuple[float, float]:
        """Apply only the gain on a connected total-balance edge."""
        if name not in options["total_terms"]:
            return 0.0, 0.0
        left, right = physical[name + "_by_zone"]
        factor = scales.get(name, 1.0)
        return left * factor, right * factor

    personnel = contribution("personnel")
    solar = contribution("solar")
    structure = contribution("structural")
    for index, zone in enumerate(("cockpit", "cabin")):
        case["personnel_w"][zone] = personnel[index]
        case["solar_by_zone_w"][zone] = solar[index]
        case[zone + "_w"] = personnel[index] + solar[index] + structure[index] + options[f"equipment_{zone}_w"]
    case["solar_w"] = sum(solar)
    _sum_zones(case, options["balance_id"], case["scenario_id"])


def _summary(cases: list[dict]) -> dict:
    """Select extrema using signed, unrounded totals after every custom correction."""
    ground = [row for row in cases if row["mode"] == "ground"]
    flight = [row for row in cases if row["mode"] == "flight"]
    cold = [row for row in cases if row.get("cold", False)]
    extremes = {}
    for name, rows, choose in (("ground_hot", ground, max), ("air_hot", flight, max), ("cold_extreme", cold, min)):
        winner = choose(rows, key=lambda row: row["total_w"], default=None)
        extremes[name] = {key: winner[key] for key in ("scenario_id", "label", "total_w")} if winner else None
    return {"total_cases": len(cases), "ground_cases": len(ground), "air_cases": len(flight),
            "passed_cases": sum(item.get("status", "passed") == "passed" for item in cases),
            "warning_cases": sum(item.get("status") == "warning" for item in cases), "extremes": extremes}


def _focus(cases: list[dict], scenario_id: str | None) -> dict:
    """Choose the explicit point or the same hottest flight point for plans and calculations."""
    if scenario_id is not None:
        return next(row for row in cases if row["scenario_id"] == scenario_id)
    return max((row for row in cases if row["mode"] == "flight"), key=lambda row: row["total_w"], default=cases[0])


class HandoffRun:
    """Compile once and execute the physical kernels and editable DAG against each operating point."""

    def __init__(
        self, project: Mapping[str, Any], workflow: Mapping[str, Any], *,
        node_registry: Any | None = None, strategy_registry: Any | None = None,
    ) -> None:
        """Build a shared, validated plan and an input-specific provenance record."""
        self.project = project
        self.definition = WorkflowDefinition.from_dict(workflow)
        self.registry = node_registry or builtin_node_registry()
        self.strategies = strategy_registry or builtin_strategy_registry()
        self.plan = validate_workflow(self.definition, self.registry, project=project)
        if not self.plan["valid"]:
            raise NodeInputError(self.plan["node_id"] or "workflow", " | ".join(self.plan["errors"]), port=self.plan["port"])
        self.nodes = {item["id"]: item for item in self.definition.nodes}
        legacy_only = {"compat.legacy_v1", "partition.interzone"}
        for key, node in self.nodes.items():
            if node["type"] in legacy_only:
                raise NodeInputError(key, "该节点类型不适用于座舱工作流")
        self.executor = WorkflowExecutor(self.registry)
        self.options, self.states = _workflow_controls(workflow, project, self.plan, self.strategies)
        self.provenance = redact({"source_id": project.get("provenance", {}).get("source_id", "handoff"),
                                  "visibility": project.get("provenance", {}).get("visibility", "local"),
                                  "content_hash": _project_hash({**project, "workflow": workflow})})

    def run(self, scenario: HandoffScenario, *, audit: bool = True, override: dict | None = None) -> dict:
        """Apply enabled custom outputs once, independently of visual fan-out or multiple consumers."""
        options = self.options if override is None else override
        case = calculate_handoff_case(scenario, options["solar_strategy"], _case_controls(scenario, options))
        _apply_balance_scales(case, options)
        context = {**context_values(case), "terminal": options["terminal"]}
        execution = self.executor.execute(
            self.definition, prepared=self.plan, case=context,
            initial_inputs=case_artifacts(self.nodes, case, options, self.states),
            artifact_splits=case_artifact_splits(self.nodes, case, options, self.states),
            project=self.project,
        )
        # Custom sources are already scaled by the executor.
        for totals in (execution["totals"], *execution["balance_totals"].values()):
            _sum_zones(totals, options["balance_id"], scenario.id)
        states = self.states.copy()
        for key, runtime in execution["nodes"].items():
            if runtime["status"] == "defaulted":
                states[key] = {"status": "defaulted", "reason": "采用默认输出"}
            elif runtime["status"] == "skipped" and states[key]["status"] == "active":
                reason = "上游未启用，已跳过" if key in self.plan["privacy"].private else runtime["reason"]
                states[key] = {"status": "skipped", "reason": self.plan["privacy"].diagnostic(reason)}
        if not audit:
            case.update(execution["totals"], workflow_node_states=states,
                        execution_order=execution["execution_order"], stages=execution["stages"])
            return case
        return decorate_case(case, options, states, self.nodes, self.plan, execution,
                             self.registry, self.strategies, self.provenance)

    def compare(self, scenario: HandoffScenario, request: Mapping[str, str] | None, active: dict) -> dict:
        """Re-run both strategies on the selected case with the same extensions and zone allocations."""
        if request is None:
            request = {"interface_id": "solar.effective_area", "strategy_a": "max_projection_scan_1deg",
                       "strategy_b": "side_independent"}
        if not isinstance(request, Mapping):
            raise InputError("策略对比参数必须为对象")
        interface = request["interface_id"]
        result = {"interface_id": interface}
        for name in ("strategy_a", "strategy_b"):
            strategy = request[name]
            spec = self.strategies.get(interface, strategy)[0]
            if strategy == self.options["strategies"][interface]:
                case = active
            else:
                graph = {**self.definition.raw, "strategies": {**self.options["strategies"], interface: strategy}}
                options, _ = _workflow_controls(graph, self.project, self.plan, self.strategies)
                case = self.run(scenario, audit=False, override=options)
            if interface == "partition.transfer":
                left = case["segments"][0]["endwall_w"]
                right = case["segments"][-1]["endwall_w"]
            elif interface.startswith("solar."):
                left, right = case["solar_by_zone_w"]["cockpit"], case["solar_by_zone_w"]["cabin"]
            else:
                left, right = case["cockpit_w"], case["cabin_w"]
            result[name] = {
                "id": strategy, "title": spec.title, "value_w": left + right,
                "total_w": case["total_w"], "cockpit_w": left, "cabin_w": right,
                "ua_total_w_k": case.get("ua_total_w_k"),
                "ua_cockpit_w_k": case.get("ua_cockpit_w_k"),
                "ua_cabin_w_k": case.get("ua_cabin_w_k"),
            }
        for label, value in (("delta_w", "value_w"), ("delta_total_w", "total_w")):
            result[label] = result["strategy_b"][value] - result["strategy_a"][value]
        ua_a = result["strategy_a"]["ua_total_w_k"]
        ua_b = result["strategy_b"]["ua_total_w_k"]
        if interface == "ua.definition":
            result["unit"] = "W/K"
            result["delta_ua_w_k"] = (ua_b - ua_a) if (ua_a is not None and ua_b is not None) else None
        return result


def _select(scenarios: list[HandoffScenario], scenario_id: str | None, single: bool) -> list[HandoffScenario]:
    """Check focus independently of scope so an unknown selection never returns another point."""
    if single and not scenario_id:
        raise InputError("单工况预览需要 scenario_id")
    if scenario_id is not None:
        selected = [s for s in scenarios if s.id == scenario_id]
        if not selected:
            raise InputError(f"scenario_id: unknown scenario {scenario_id!r}")
        if single:
            return selected
    return scenarios


def calculate_workflow(
    project: Mapping[str, Any], workflow: Mapping[str, Any] | None = None,
    scenario_set_id: str | None = None, scenario_id: str | None = None,
    compare_strategies: Mapping[str, str] | None = None, *, single_case_only: bool | None = None,
    node_registry: Any | None = None, strategy_registry: Any | None = None,
) -> dict[str, Any]:
    """Run a full HTTP batch or the existing explicit Python/CLI single-point selection."""
    graph = workflow if workflow is not None else project.get("workflow")
    if single_case_only is not None and type(single_case_only) is not bool:
        raise InputError("single_case_only 必须为布尔值")
    single = scenario_id is not None if single_case_only is None else single_case_only
    if not isinstance(project.get("aircraft"), dict) or not isinstance(project.get("provenance", {}), dict):
        raise InputError("飞机参数与来源信息必须为对象")
    if project.get("schema_version") == 1 or (isinstance(graph, Mapping) and graph.get("id") == "legacy-v1-compat"):
        source = {k: v for k, v in project.items() if k in ("aircraft", "scenario_sets", "solar_profiles")}
        source["schema_version"] = 1
        validate_project(source)
        graph = graph if graph is not None else effective_workflow(source)
        definition = WorkflowDefinition.from_dict(graph)
        if definition.id != "legacy-v1-compat" or any(n["type"] != "compat.legacy_v1" for n in definition.nodes):
            raise InputError("v1 工程仅支持只读兼容工作流")
        legacy = calculate_batch(source, scenario_set_id)
        if scenario_id is not None and not any(row["scenario_id"] == scenario_id for row in legacy["cases"]):
            raise InputError(f"scenario_id: unknown scenario {scenario_id!r}")
        if single:
            legacy["cases"] = [row for row in legacy["cases"] if row["scenario_id"] == scenario_id]
        return redact({"schema_version": 2, "workflow_id": graph["id"], "workflow_version": 1, "workflow": graph,
                "project_hash": _project_hash(project), "scenario_set_id": legacy["scenario_set_id"],
                "strategy_versions": {}, "active_case_id": scenario_id or legacy["cases"][0]["scenario_id"],
                "envelope_summary": _summary(legacy["cases"]), "cases": legacy["cases"],
                "ab_comparison": None, "legacy_view": legacy})
    if project.get("schema_version") != 2 or not isinstance(graph, dict) or graph.get("id") != HANDOFF_WORKFLOW_ID:
        raise InputError("请选择 v2 座舱工作流及工程")
    run = HandoffRun(project, graph, node_registry=node_registry, strategy_registry=strategy_registry)
    selected = select_version(dict(project), scenario_set_id)
    scenarios = _select(_selected_handoff_scenarios(project, selected["id"]), scenario_id, single)
    results = [run.run(scenario) for scenario in scenarios]
    summary = _summary(results)
    active_id = _focus(results, scenario_id)["scenario_id"]
    index = next(i for i, item in enumerate(scenarios) if item.id == active_id)
    comparison = run.compare(scenarios[index], compare_strategies, results[index])
    legacy_rows = [{key: value for key, value in case.items() if key in (
        "scenario_id", "label", "mode", "altitude_m", "ambient_c", "total_w", "cockpit_w", "cabin_w")}
                   for case in results]
    safe_graph = run.plan["privacy"].graph({**graph, "edges": run.plan["edges"]})
    return redact({"schema_version": 2, "workflow_id": graph["id"], "workflow_version": graph["version"],
            "workflow": safe_graph, "project_hash": run.provenance["content_hash"],
            "scenario_set_id": selected["id"], "strategy_versions": run.options["strategies"],
            "active_case_id": active_id, "provenance": run.provenance, "envelope_summary": summary,
            "cases": results, "ab_comparison": comparison, "legacy_view": {"schema_version": 1, "cases": legacy_rows}})


def select_result_case(result: Mapping[str, Any], scenario_id: str) -> dict:
    """Slice a cached run without mutating its full batch or retaining another point's comparison."""
    cases = [case for case in result["cases"] if case["scenario_id"] == scenario_id]
    if not cases:
        raise InputError(f"scenario_id: unknown scenario {scenario_id!r}")
    subset = {**result, "cases": cases, "active_case_id": scenario_id, "envelope_summary": _summary(cases)}
    if result.get("active_case_id") != scenario_id:
        subset["ab_comparison"] = None
    if "legacy_view" in result:
        view = result["legacy_view"]
        subset["legacy_view"] = {**view, "cases": [c for c in view["cases"] if c["scenario_id"] == scenario_id]}
    return subset


def workflow_trace(result: Mapping[str, Any], node_id: str, scenario_id: str | None = None) -> dict[str, Any]:
    """Locate built-ins by type or instance ID and custom records by unique instance ID."""
    cases = [row for row in result["cases"] if scenario_id is None or row["scenario_id"] == scenario_id]
    if not cases:
        raise InputError(f"scenario_id: unknown scenario {scenario_id!r}")
    selected = []
    for case in cases:
        records = case.get("node_traces", {})
        trace = records.get(node_id)
        if trace is None:
            matches = [item for item in records.values() if item["node_type"] == node_id]
            if len(matches) > 1:
                raise NodeInputError(node_id, "存在多个同类型实例，请指定实例 ID")
            trace = matches[0] if matches else None
        if trace is None:
            raise NodeInputError(node_id, "找不到对应的计算记录")
        selected.append({"scenario_id": case["scenario_id"], "trace": trace, "node_traces": records})
    return {"node_id": node_id, "instance_id": selected[0]["trace"]["node_id"], "cases": selected}


def workflow_plan(
    project: Mapping[str, Any], workflow: Mapping[str, Any], scenario_set_id: str | None = None,
    scenario_id: str | None = None, single_case_only: bool = False, *,
    node_registry: Any | None = None, strategy_registry: Any | None = None,
) -> dict:
    """Validate every active expression against its real inputs before returning plan stages."""
    if not isinstance(project.get("aircraft"), dict) or not isinstance(project.get("provenance", {}), dict):
        raise InputError("飞机参数与来源信息必须为对象")
    if workflow.get("id") == HANDOFF_WORKFLOW_ID:
        run = HandoffRun(project, workflow, node_registry=node_registry, strategy_registry=strategy_registry)
        report, registry = run.plan, run.registry
        scenarios = _select(_selected_handoff_scenarios(project, scenario_set_id), scenario_id, single_case_only)
        states = run.states
        if any(registry.executor(node["type"]) for node in run.nodes.values()):
            observations = []
            for scenario in scenarios:
                row = run.run(scenario, audit=False)
                observations.append({name: row[name] for name in (
                    "scenario_id", "mode", "total_w", "execution_order", "stages", "workflow_node_states"
                )})
            focus = _focus(observations, scenario_id)
            states = focus["workflow_node_states"]
            report = {**report, "execution_order": focus["execution_order"], "stages": focus["stages"]}
        report = {**report, "branch_states": {key: item["status"] for key, item in states.items()}}
    else:
        registry = node_registry or builtin_node_registry()
        report = validate_workflow(workflow, registry, project=project)
        if not report["valid"]:
            raise NodeInputError(report["node_id"] or "workflow", " | ".join(report["errors"]))
        if workflow.get("id") != "legacy-v1-compat" or report["custom_configs"]:
            raise InputError("请选择可用的工作流，v1 工作流仅供只读复核")
    nodes = {item["id"]: item for item in workflow["nodes"]}
    privacy = report["privacy"]
    pub_id, pub_alias = privacy.public_id, privacy.alias
    downstream = report["downstream_impact"]
    levels = report["stages"]
    entries = []
    for key in report["execution_order"]:
        item = nodes[key]
        spec = registry.get(item["type"])
        is_private = key in privacy.private
        safe = privacy.node(item)
        node_config = {"visibility": "redacted"} if is_private else safe.get("config", {})
        node_title = node_config.get("label", spec.title)
        resolved_outputs = []
        for port in spec.outputs:
            resolved = _resolve_port(spec, port.name, True, item)
            if is_private and resolved.unit != "W":
                resolved = PortSpec(resolved.name, resolved.value_type, "Scalar", "-")
            resolved_outputs.append(resolved.to_dict())
        safe_position = safe.get("position")
        entries.append({"id": pub_id(key), "type": spec.type, "title": node_title,
                        "enabled": item.get("enabled", True), "branch_state": report["branch_states"][key],
                        "inputs": spec.to_dict()["inputs"], "outputs": resolved_outputs,
                        "strategy_id": next((workflow.get("strategies", {}).get(slot.interface_id, slot.default_strategy_id)
                                             for slot in spec.strategy_slots), None),
                        "downstream_ids": [pub_id(d) for d in downstream[key]], "position": safe_position, "config": node_config,
                        "upstream_variables": [pub_alias(src) for src in report["custom_upstream"].get(key, [])]
                        + [f"{pub_alias(src)}__{port}" for src, port, _ in report["bindings"].get(key, [])]})
    stages = [{"id": f"stage-{i+1}", "node_ids": [pub_id(key) for key in levels if levels[key] == i]}
              for i in sorted(set(levels.values()))]
    public = {
        "valid": report["valid"],
        "errors": report["errors"],
        "warnings": [privacy.diagnostic(message) for message in report["warnings"]],
        "execution_order": [pub_id(k) for k in report["execution_order"]],
        "branch_states": {pub_id(k): v for k, v in report["branch_states"].items()},
        "downstream_impact": {pub_id(k): [pub_id(d) for d in vals] for k, vals in report["downstream_impact"].items()},
    }
    return redact({**public, "plan": {**public, "nodes": entries, "stages": stages, "missing_inputs": []}})
