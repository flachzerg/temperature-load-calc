"""Compile physical collector membership and bind typed source values by instance."""

from __future__ import annotations

from math import fsum, isfinite
from typing import Any, Mapping

from .custom_nodes import CUSTOM, TRANSFORM, NodeInputError

# These ports are boundary conditions, unlike optional terms of either heat collector.
REQUIRED_LINKS = {
    "environment.skin_solar": {"ambient_temperature": "scenario.resolve.ambient_temperature"},
    "surface.net_area": {"opaque_skin_area": "surface.inventory.opaque_skin_area"},
    **{kind: {"skin_temperature": "environment.skin_solar.skin_temperature",
              "cabin_temperature": "scenario.resolve.cabin_temperature"}
       for kind in ("structure.fin_region", "structure.skin_band", "glazing.solve", "partition.endwall")},
    "loads.ua": {
        "skin_temperature": "environment.skin_solar.skin_temperature",
        "cabin_temperature": "scenario.resolve.cabin_temperature",
        "structural_heat": "loads.structure.structural_heat",
    },
}

OPTIONAL_BOUNDARY_LINKS = {
    "surface.inventory": {"gross_skin_area": "geometry.layout.gross_skin_area"},
    "partition.endwall": {"ambient_temperature": "scenario.resolve.ambient_temperature"},
    "floor.boundary": {
        "ambient_temperature": "scenario.resolve.ambient_temperature",
        "cabin_temperature": "scenario.resolve.cabin_temperature",
    },
    "floor.solve": {
        "ambient_temperature": "scenario.resolve.ambient_temperature",
        "cabin_temperature": "scenario.resolve.cabin_temperature",
    },
    "loads.personnel": {"cabin_temperature": "scenario.resolve.cabin_temperature"},
    "partition.interzone": {"cabin_temperature": "scenario.resolve.cabin_temperature"},
}

STRUCTURE_PORTS = {
    ("structure.skin_band", "band_heat"): "skin_band",
    ("structure.fin_region", "frame_heat"): "frame_stringer",
    ("floor.solve", "floor_heat"): "floor",
    ("partition.endwall", "endwall_heat"): "endwall",
    ("glazing.solve", "glazing_heat"): "glazing",
}
TOTAL_PORTS = {
    ("loads.structure", "structural_heat"): "structural",
    ("glazing.solve", "solar_heat"): "solar",
    ("loads.personnel", "personnel_heat"): "personnel",
}
CUSTOM_HEAT_PORTS = ("value", "total_w", "cockpit_w", "cabin_w")
SKIN_SOURCE = "environment.skin_solar.skin_temperature"
TOTAL_SOURCES = (
    *(f"{source}.{name}" for source, name in TOTAL_PORTS),
    *(f"loads.equipment.{name}" for name in ("equipment_heat", "cockpit_w", "cabin_w")),
    *(f"{source}.{name}" for source in CUSTOM for name in CUSTOM_HEAT_PORTS),
)


def allowed_sources(kind: str, port: str) -> tuple[str, ...]:
    """Publish the same physical producer addresses used to validate a connection."""
    boundary = REQUIRED_LINKS.get(kind, {}).get(port) or OPTIONAL_BOUNDARY_LINKS.get(kind, {}).get(port)
    if boundary == SKIN_SOURCE or (kind, port) == ("transform.temperature_bias", "input"):
        return (SKIN_SOURCE, "transform.temperature_bias.output")
    if boundary:
        return (boundary,)
    if port == "heat_terms" and kind == "loads.structure":
        return tuple(f"{source}.{name}" for source, name in STRUCTURE_PORTS)
    if (kind, port) in (("loads.total_balance", "heat_terms"), ("transform.heat_scale", "input")):
        return (*TOTAL_SOURCES, "transform.heat_scale.output")
    return ()


def compile_transforms(
    nodes: Mapping[str, Mapping[str, Any]], endpoints: dict, writers: dict, configs: dict, states: dict,
) -> tuple[dict, dict]:
    """Trace each terminal edge to its original writer while retaining executable intermediate links."""
    traces: dict[str, dict] = {}
    resolved = {}
    term_scales: dict[str, float] = {}
    equipment_scales: dict[str, float] = {}
    custom_scales: dict[str, float] = {}
    zone_scales: dict[str, dict[str, float]] = {}
    skin_paths: dict[str, tuple[str, ...]] = {}
    for key, config in configs.items():
        node = nodes[key]
        kind = node["type"]
        enabled = states[key] == "active"
        if not enabled and node.get("on_disabled", "skip_branch") != "skip_branch":
            raise NodeInputError(key, "物理变换停用时仅支持 skip_branch 恒等透传")
        parameter = "offset_k" if kind == "transform.temperature_bias" else "factor"
        effective = config[parameter] if enabled else TRANSFORM[kind][3][parameter]
        traces[key] = {"type": kind, "enabled": enabled, parameter: effective, "targets": []}

    for edge, (source, port, target, inlet) in endpoints.items():
        if target in configs:
            continue
        chain: list[str] = []
        root, outlet = source, port
        while root in configs:
            if root in chain:
                raise NodeInputError(root, "变换链存在环路 (cycle)")
            chain.append(root)
            if (root, "input") not in writers:
                raise NodeInputError(root, "缺少变换输入", port="input")
            root, outlet = writers[root, "input"]
        chain.reverse()
        kind, sink = nodes[root]["type"], nodes[target]["type"]
        resolved[edge] = root, outlet, target, inlet
        for key in chain:
            trace = traces[key]
            trace.update(root_node_id=root, root_type=kind, root_port=outlet,
                         source=".".join(writers[key, "input"]))
            trace["targets"].append(f"{target}.{inlet}")
        if REQUIRED_LINKS.get(sink, {}).get(inlet) == SKIN_SOURCE:
            if chain and f"{kind}.{outlet}" != SKIN_SOURCE:
                raise NodeInputError(source, "温度偏置仅允许来自蒙皮温度", port="input")
            skin_paths[target] = tuple(chain)
            continue
        if (sink, inlet) != ("loads.total_balance", "heat_terms"):
            if chain:
                raise NodeInputError(source, f"变换不允许接入 {target}.{inlet}", port="output")
            continue
        if chain and f"{kind}.{outlet}" not in TOTAL_SOURCES:
            raise NodeInputError(source, "倍率仅允许用于总平衡热流支路", port="input")
        factor = 1.0
        for key in chain:
            factor *= traces[key]["factor"]
            if not isfinite(factor):
                raise NodeInputError(key, "串联热流倍率超过有限数值范围")
        if (kind, outlet) in TOTAL_PORTS:
            term_scales[TOTAL_PORTS[kind, outlet]] = factor
        elif chain and (kind in CUSTOM or kind == "loads.equipment"):
            scales = custom_scales if kind in CUSTOM else equipment_scales
            if outlet in ("cockpit_w", "cabin_w"):
                # Two independently wired zones need not have a common multiplier.
                zones = zone_scales.setdefault(root, {})
                zones[outlet] = factor
                if len(set(zones.values())) > 1:
                    scales.pop(root, None)
                    continue
            scales[root] = factor

    for key, trace in traces.items():
        if not trace["targets"]:
            raise NodeInputError(key, "变换链缺少有效物理目标", port="output")
        trace["targets"].sort()
    global_offset = 0.0
    branch_offsets = {}
    for target, path in skin_paths.items():
        if not path:
            continue
        offset = fsum(traces[key]["offset_k"] for key in path)
        if nodes[target]["type"] == "structure.skin_band":
            branch_offsets["skin_band"] = offset
        elif len(skin_paths) > 1 and all(other == path for other in skin_paths.values()):
            global_offset = offset
            branch_offsets.clear()
            break
        else:
            raise NodeInputError(path[-1], "局部温度偏置仅支持净蒙皮分带，其余蒙皮消费者须共享全局偏置链", port="output")
    return {
        "global_skin_offset_k": global_offset, "branch_skin_offsets": branch_offsets,
        "total_term_scales": term_scales, "equipment_scales": equipment_scales,
        "custom_scales": custom_scales, "zone_scales": zone_scales, "transform_traces": traces,
    }, resolved


def scale_contribution(key: str, values: dict[str, float], transforms: dict, total_port: str) -> dict[str, float]:
    """Scale selected collector ports without changing raw producer artifacts or inferring shares from net heat."""
    zones = transforms["zone_scales"].get(key)
    if zones:
        left = values["cockpit_w"] * zones.get("cockpit_w", 1.0)
        right = values["cabin_w"] * zones.get("cabin_w", 1.0)
        result = {"cockpit_w": left, "cabin_w": right, total_port: left + right}
    else:
        scales = transforms["equipment_scales" if total_port == "equipment_heat" else "custom_scales"]
        if key not in scales:
            return values
        result = {port: value * scales[key] for port, value in values.items()}
    if not all(isfinite(value) for value in result.values()):
        raise NodeInputError(key, "变换后分舱热流超过有限数值范围")
    return result


def equipment_power(node: dict, aircraft: Mapping[str, Any], *, defaulted: bool = False) -> dict:
    """Resolve a split load, single cabin power, or disabled default_outputs per device."""
    config = node.get("config", {})
    if defaulted:
        defaults = config.get("default_outputs", {})
        if not isinstance(defaults, Mapping) or not defaults:
            raise NodeInputError(node["id"], "缺少 default_outputs")
        unknown_keys = set(defaults) - {"equipment_heat", "cockpit_w", "cabin_w"}
        if unknown_keys:
            raise NodeInputError(node["id"], f"设备 default_outputs 包含未知端口 {sorted(unknown_keys)!r}")
        if "cockpit_w" in defaults or "cabin_w" in defaults:
            left = defaults.get("cockpit_w", 0.0)
            right = defaults.get("cabin_w", 0.0)
            total = defaults.get("equipment_heat", left + right) if (type(left) in (int, float) and type(right) in (int, float)) else None
        elif "equipment_heat" in defaults:
            left, right, total = 0.0, defaults["equipment_heat"], defaults["equipment_heat"]
        else:
            raise NodeInputError(node["id"], "设备 default_outputs 须包含 equipment_heat、cockpit_w 或 cabin_w")
        if any(type(v) not in (int, float) or not isfinite(v) for v in (left, right, total)):
            raise NodeInputError(node["id"], "设备默认输出须为有限数值")
        if abs(float(total) - (float(left) + float(right))) > 1e-9:
            raise NodeInputError(node["id"], "设备默认输出 equipment_heat 须等于 cockpit_w + cabin_w")
        return {"cockpit_w": float(left), "cabin_w": float(right), "equipment_heat": float(total)}
    if "cockpit_w" in config or "cabin_w" in config:
        left, right = config.get("cockpit_w", 0.0), config.get("cabin_w", 0.0)
    else:
        fallback = aircraft.get("equipment_w", 0.0) if node["id"] == "n22" else 0.0
        left, right = 0.0, config.get("power_w", config.get("equipment_w", fallback))
    if any(type(v) not in (int, float) or not isfinite(v) for v in (left, right)) or not isfinite(left + right):
        raise NodeInputError(node["id"], "设备功率须为有限数值")
    return {"cockpit_w": float(left), "cabin_w": float(right), "equipment_heat": float(left + right)}


def circuit(nodes: dict, plan: dict, states: dict, aircraft: dict) -> dict:
    """Resolve two independent heat collectors without relying on edge or instance names."""
    ids = {node["type"]: key for key, node in nodes.items() if node["type"] not in CUSTOM and node["type"] not in TRANSFORM}
    transforms = plan["transform_plan"]
    structure, total = set(), set()
    devices = {
        key: equipment_power(nodes[key], aircraft, defaulted=(states[key]["status"] == "defaulted"))
        for key in sorted(nodes)
        if nodes[key]["type"] == "loads.equipment"
    }
    connected = set()
    terminal = states[ids["loads.total_balance"]]["status"] == "active"
    for source, port, target, inlet in plan["resolved_endpoints"].values():
        if inlet != "heat_terms" or states[target]["status"] != "active" or states[source]["status"] not in {"active", "defaulted"}:
            continue
        kind, sink = nodes[source]["type"], nodes[target]["type"]
        if sink == "loads.structure":
            name = STRUCTURE_PORTS.get((kind, port))
            if name is None:
                raise NodeInputError(source, "结构汇总仅接受五条结构传热支路", port=port)
            structure.add(name)
        elif sink == "loads.total_balance":
            if kind in CUSTOM:
                continue
            if source in devices:
                connected.add((source, port))
                continue
            name = TOTAL_PORTS.get((kind, port))
            if name is None:
                raise NodeInputError(source, "总平衡仅接受结构、太阳、人员、设备与自定义热流", port=port)
            total.add(name)
    applied = {}
    for key, powers in devices.items():
        if (key, "equipment_heat") in connected:
            applied[key] = powers
        elif any(src == key for src, _ in connected):
            split = {zone: powers[zone] if (key, zone) in connected else 0.0 for zone in ("cockpit_w", "cabin_w")}
            applied[key] = {**split, "equipment_heat": sum(split.values())}
        if key in applied:
            applied[key] = scale_contribution(key, applied[key], transforms, "equipment_heat")
    return {"structure_terms": structure, "total_terms": total, "terminal": terminal,
            "transform_plan": transforms,
            "devices": devices, "connected_devices": applied,
            "equipment_w": fsum(v["equipment_heat"] for v in applied.values()),
            "equipment_cockpit_w": fsum(v["cockpit_w"] for v in applied.values()),
            "equipment_cabin_w": fsum(v["cabin_w"] for v in applied.values()),
            "equipment_enabled": bool(applied)}


def case_artifacts(nodes: dict, case: dict, options: dict, states: dict) -> dict[str, Any]:
    """Expose the numerical output of each physical producer, even when used only as a formula input."""
    raw = case["physical_outputs"]
    opaque_area = fsum(seg.area_m2 for seg in options["segments"])
    net_area = fsum(trace["area_m2"] for seg in case["segments"] for trace in seg["traces"])
    values: dict[str, dict[str, Any]] = {
        **{kind: {port: raw[name]} for (kind, port), name in STRUCTURE_PORTS.items()},
        "surface.inventory": {"opaque_skin_area": opaque_area},
        "surface.net_area": {"net_skin_area": net_area},
        "scenario.resolve": {"ambient_temperature": case["ambient_c"], "cabin_temperature": case["t_cabin_c"]},
        # The solver has already applied the global offset. Replay starts at the raw boundary.
        "environment.skin_solar": {"skin_temperature": case["t_skin_c"] - options.get("skin_offset_k", 0.0)},
        "loads.structure": {"structural_heat": case["structural_w"]},
        "loads.personnel": {"personnel_heat": raw["personnel"]},
        "loads.total_balance": {"total_heat": case["total_w"]},
        "loads.ua": {"ua": case["ua_total_w_k"]},
    }
    values["glazing.solve"]["solar_heat"] = raw["solar"]
    values["structure.fin_region"]["stringer_heat"] = raw["stringer"]
    return {f"{key}.{port}": value for key, node in nodes.items() if states[key]["status"] in {"active", "defaulted"}
            for port, value in options["devices"].get(key, values.get(node["type"], {})).items()}


def case_artifact_splits(nodes: dict, case: dict, options: dict, states: dict) -> dict[str, tuple[float, float]]:
    """Expose exact physical (cockpit_w, cabin_w) splits so pass-through formulas preserve zone shares."""
    raw = case["physical_outputs"]
    by_branch = raw.get("branches_by_zone", {})
    splits: dict[str, dict[str, tuple[float, float]]] = {
        kind: {port: by_branch[name]}
        for (kind, port), name in STRUCTURE_PORTS.items()
        if name in by_branch
    }
    splits["loads.structure"] = {"structural_heat": (case["structural_cockpit_w"], case["structural_cabin_w"])}
    splits["loads.personnel"] = {"personnel_heat": raw.get("personnel_by_zone", (0.0, 0.0))}
    splits.setdefault("glazing.solve", {})["solar_heat"] = raw.get("solar_by_zone", (0.0, 0.0))
    splits["loads.total_balance"] = {"total_heat": (case["cockpit_w"], case["cabin_w"])}
    result: dict[str, tuple[float, float]] = {}
    for key, node in nodes.items():
        if states[key]["status"] not in {"active", "defaulted"}:
            continue
        if key in options["devices"]:
            dev = options["devices"][key]
            result[f"{key}.equipment_heat"] = (dev["cockpit_w"], dev["cabin_w"])
            result[f"{key}.cockpit_w"] = (dev["cockpit_w"], 0.0)
            result[f"{key}.cabin_w"] = (0.0, dev["cabin_w"])
            continue
        for port, pair in splits.get(node["type"], {}).items():
            result[f"{key}.{port}"] = pair
    return result
