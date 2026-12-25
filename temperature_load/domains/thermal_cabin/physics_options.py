"""Normalize and describe the declarative Chapter 3 physics options."""

from __future__ import annotations

from copy import deepcopy
from math import isfinite
from typing import Any, Mapping

from ...project_io import InputError

PHYSICS_PROFILES: dict[str, dict[str, Any]] = {
    "handoff_compat": {
        "switches": {
            "wall": True, "floor": True, "partitions": True,
            "glazing_conduction": True, "solar_radiation": True,
            "internal_radiation": False, "personnel": True, "equipment": True,
            "anti_icing": False, "leakage": False, "ventilated_gap": False,
            "transient": False,
        },
        "methods": {
            "skin_boundary": "handoff_table", "exterior_h": "none",
            "interior_h": "direct", "air_gap": "handoff_legacy",
            "partition": "simple_1d", "glazing_optics": "single_transmittance",
            "transient_solver": "lumped_bi_lt_01",
        },
    },
    "ch3_steady_full": {
        "switches": {
            "wall": True, "floor": True, "partitions": True,
            "glazing_conduction": True, "solar_radiation": True,
            "internal_radiation": True, "personnel": True, "equipment": True,
            "anti_icing": True, "leakage": True, "ventilated_gap": True,
            "transient": False,
        },
        "methods": {
            "skin_boundary": "coupled_balance_3_67", "exterior_h": "turbulent_plate_3_76p",
            "interior_h": "density_corrected_3_71", "air_gap": "textbook_cavity_3_15_20",
            "partition": "textbook_edge_fin_3_43", "glazing_optics": "multilayer_reflection_3_41",
            "transient_solver": "lumped_bi_lt_01",
        },
    },
    "ch3_transient": {
        "switches": {
            "wall": True, "floor": True, "partitions": True,
            "glazing_conduction": True, "solar_radiation": True,
            "internal_radiation": True, "personnel": True, "equipment": True,
            "anti_icing": True, "leakage": True, "ventilated_gap": True,
            "transient": True,
        },
        "methods": {
            "skin_boundary": "coupled_balance_3_67", "exterior_h": "turbulent_plate_3_76p",
            "interior_h": "density_corrected_3_71", "air_gap": "ventilated_gap_3_36_39",
            "partition": "textbook_edge_fin_3_43", "glazing_optics": "multilayer_reflection_3_41",
            "transient_solver": "implicit_fdm_profile",
        },
    },
    "custom": {
        "switches": {
            "wall": True, "floor": True, "partitions": True,
            "glazing_conduction": True, "solar_radiation": True,
            "internal_radiation": False, "personnel": True, "equipment": True,
            "anti_icing": False, "leakage": False, "ventilated_gap": False,
            "transient": False,
        },
        "methods": {
            "skin_boundary": "handoff_table", "exterior_h": "none",
            "interior_h": "direct", "air_gap": "handoff_legacy",
            "partition": "simple_1d", "glazing_optics": "single_transmittance",
            "transient_solver": "lumped_bi_lt_01",
        },
    },
}

DEFAULT_SWITCHES: dict[str, bool] = deepcopy(PHYSICS_PROFILES["handoff_compat"]["switches"])
DEFAULT_METHODS: dict[str, str] = deepcopy(PHYSICS_PROFILES["handoff_compat"]["methods"])
DEFAULT_TRANSIENT_CONFIG: dict[str, Any] = {
    "duration_s": 3600.0,
    "dt_s": 60.0,
    "spatial_nodes": 12,
    "initial_temp_mode": "steady_start",
}

_METHOD_CHOICES: dict[str, tuple[str, ...]] = {
    "skin_boundary": ("handoff_table", "adiabatic_recovery", "adiabatic_radiation_3_68", "coupled_balance_3_67"),
    "exterior_h": ("none", "laminar_plate_3_76", "turbulent_plate_3_76p"),
    "interior_h": ("direct", "velocity_linear_3_75", "density_corrected_3_71", "cabin_flow_3_73", "passenger_plate_3_72"),
    "air_gap": ("handoff_legacy", "textbook_cavity_3_15_20", "ventilated_gap_3_36_39"),
    "partition": ("simple_1d", "textbook_edge_fin_3_43"),
    "glazing_optics": ("single_transmittance", "multilayer_reflection_3_41"),
    "transient_solver": ("lumped_bi_lt_01", "insulated_series_bi_gt_01", "implicit_fdm_profile"),
}
_INITIAL_TEMP_MODES = ("steady_start", "ambient", "cabin")


def _finite_positive(value: Any, path: str, *, integer: bool = False) -> float:
    """Validate a finite positive scalar and return it as a float."""
    if type(value) not in (int, float) or not isfinite(value) or value <= 0 or (integer and type(value) is not int):
        raise InputError(f"{path}: 必须是有限正数")
    return float(value)


def _profile_matches(options: Mapping[str, Any], profile: str) -> bool:
    """Return whether switches and methods exactly match a named profile."""
    reference = PHYSICS_PROFILES[profile]
    return options["switches"] == reference["switches"] and options["methods"] == reference["methods"]


def normalize_physics_options(raw: Mapping[str, Any] | None, *, base_profile: str = "handoff_compat") -> dict[str, Any]:
    """Return a validated deep copy of Chapter 3 options without mutating the input."""
    if base_profile not in PHYSICS_PROFILES:
        raise InputError(f"base_profile: 未知物理配置 {base_profile!r}")
    if raw is None:
        raw = {}
    if not isinstance(raw, Mapping):
        raise InputError("workflow.options: 必须是对象")
    source = deepcopy(dict(raw))
    explicit_profile = source.get("profile")
    if explicit_profile is not None and explicit_profile not in (*PHYSICS_PROFILES, "custom"):
        raise InputError("workflow.options.profile: 枚举值无效")
    base = deepcopy(PHYSICS_PROFILES[base_profile])
    switches = source.get("switches", {})
    methods = source.get("methods", {})
    transient_config = source.get("transient_config", {})
    if not isinstance(switches, Mapping) or not isinstance(methods, Mapping) or not isinstance(transient_config, Mapping):
        raise InputError("workflow.options.switches methods transient_config: 必须是对象")
    for key, value in switches.items():
        if key not in DEFAULT_SWITCHES:
            raise InputError(f"workflow.options.switches.{key}: 未知开关")
        if type(value) is not bool:
            raise InputError(f"workflow.options.switches.{key}: 必须是布尔值")
        base["switches"][key] = value
    for key, value in methods.items():
        if key not in _METHOD_CHOICES or value not in _METHOD_CHOICES[key]:
            raise InputError(f"workflow.options.methods.{key}: 方法枚举值无效")
        base["methods"][key] = value
    config = deepcopy(DEFAULT_TRANSIENT_CONFIG)
    for key, value in transient_config.items():
        if key not in config:
            raise InputError(f"workflow.options.transient_config.{key}: 未知字段")
        config[key] = value
    config["duration_s"] = _finite_positive(config["duration_s"], "workflow.options.transient_config.duration_s")
    config["dt_s"] = _finite_positive(config["dt_s"], "workflow.options.transient_config.dt_s")
    config["spatial_nodes"] = int(_finite_positive(config["spatial_nodes"], "workflow.options.transient_config.spatial_nodes", integer=True))
    if config["spatial_nodes"] < 2:
        raise InputError("workflow.options.transient_config.spatial_nodes: 至少为二")
    if config["initial_temp_mode"] not in _INITIAL_TEMP_MODES:
        raise InputError("workflow.options.transient_config.initial_temp_mode: 枚举值无效")
    if base["methods"]["air_gap"] == "ventilated_gap_3_36_39" and not base["switches"]["ventilated_gap"]:
        raise InputError("workflow.options.methods.air_gap: 通风夹层方法要求开启通风夹层开关")
    if base["switches"]["transient"] and base["methods"]["transient_solver"] == "lumped_bi_lt_01":
        pass
    if not base["switches"]["transient"] and base["methods"]["transient_solver"] != "lumped_bi_lt_01" and explicit_profile != "custom":
        raise InputError("workflow.options.methods.transient_solver: 瞬态方法要求开启瞬态开关")
    result: dict[str, Any] = {"profile": explicit_profile or base_profile, "switches": base["switches"],
                              "methods": base["methods"], "transient_config": config}
    if result["profile"] != "custom":
        if not _profile_matches(result, result["profile"]):
            result["profile"] = "custom"
    else:
        result["profile"] = "custom"
    return result


def validate_handoff_options_consistency(options: Mapping[str, Any], strategies: Mapping[str, Any] | None,
                                         nodes: list[Mapping[str, Any]] | tuple[Mapping[str, Any], ...] | None) -> None:
    """Reject contradictory declarations between handoff strategies and options."""
    if not isinstance(options, Mapping):
        raise InputError("workflow.options: 必须是对象")
    strategies = strategies or {}
    if isinstance(nodes, Mapping):
        nodes = list(nodes.values())
    nodes = nodes or []
    switches = options.get("switches", {})
    option_strategy_map = {
        "wall": "wall", "floor": "floor", "partitions": "partitions",
        "solar.effective_area": "solar_radiation", "radiation": "internal_radiation",
        "equipment": "equipment", "personnel": "personnel", "leakage": "leakage",
    }
    for strategy_key, strategy_value in strategies.items():
        field = option_strategy_map.get(strategy_key)
        if field is None:
            continue
        if field in switches and type(switches[field]) is bool:
            enabled = switches[field]
            if strategy_value in ("disabled", "off", False) and enabled:
                raise InputError(f"workflow handoff 冲突：策略 {strategy_key} 声明关闭，但 options.{field} 已开启")
            if strategy_value in ("enabled", "on", True) and not enabled:
                raise InputError(f"workflow handoff 冲突：策略 {strategy_key} 声明开启，但 options.{field} 已关闭")
    for node in nodes:
        if not isinstance(node, Mapping):
            continue
        node_id = node.get("id", "")
        enabled = node.get("enabled")
        field = {"wall": "wall", "floor": "floor", "partition": "partitions", "radiation": "internal_radiation",
                 "equipment": "equipment", "personnel": "personnel", "leakage": "leakage"}.get(str(node_id).lower())
        if field and type(enabled) is bool and field in switches and enabled != switches[field]:
            raise InputError(f"workflow handoff 冲突：节点 {node_id} 与 options.{field} 重复声明且不一致")


def physics_options_schema() -> dict[str, Any]:
    """Return frontend-ready Chinese groups and formula references."""
    return {
        "title": "第三章物理计算选项",
        "profiles": [{"value": key, "label": label} for key, label in (
            ("handoff_compat", "交接兼容"), ("ch3_steady_full", "第三章稳态完整"),
            ("ch3_transient", "第三章瞬态"), ("custom", "自定义"),
        )],
        "switches": [{"key": key, "label": label, "type": "boolean"} for key, label in (
            ("wall", "外壁传热"), ("floor", "地板传热"), ("partitions", "隔板传热"),
            ("glazing_conduction", "透明面导热"), ("solar_radiation", "太阳辐射"),
            ("internal_radiation", "舱内长波辐射"), ("personnel", "人员散热"),
            ("equipment", "设备散热"), ("anti_icing", "防冰热载荷"), ("leakage", "漏气热载荷"),
            ("ventilated_gap", "通风夹层"), ("transient", "瞬态求解"),
        )],
        "methods": [{"key": key, "label": key.replace("_", " "), "choices": list(choices)}
                    for key, choices in _METHOD_CHOICES.items()],
        "transient_config": [
            {"key": "duration_s", "label": "计算时长", "unit": "s", "minimum": 1.0},
            {"key": "dt_s", "label": "时间步长", "unit": "s", "minimum": 1.0},
            {"key": "spatial_nodes", "label": "空间节点数", "unit": "个", "minimum": 2},
            {"key": "initial_temp_mode", "label": "初始温度模式", "choices": list(_INITIAL_TEMP_MODES)},
        ],
        "formulas": [
            {"id": "3-15 to 3-20", "label": "静止气隙自然对流"},
            {"id": "3-26 to 3-39", "label": "通风夹层换热"},
            {"id": "3-41 to 3-42", "label": "多层透明面光学"},
            {"id": "3-43 to 3-46", "label": "隔板边缘肋片"},
            {"id": "3-59 to 3-60", "label": "舱内长波辐射"},
            {"id": "3-67 to 3-77", "label": "蒙皮边界和对流"},
            {"id": "3-81 to 3-131", "label": "瞬态热传递"},
        ],
    }

