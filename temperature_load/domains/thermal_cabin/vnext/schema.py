"""Typed JSON input checks and independent templates for segment-owned aircraft."""

from __future__ import annotations

from copy import deepcopy
from math import isfinite
from typing import Any

from ....project_io import InputError
from ....workbench.contracts import Row

VERSION = "vnext-1"
BEAM_FIELDS = ("perimeter_m", "fin_length_m", "conductivity_w_m_k", "top_area_m2",
               "bottom_area_m2", "side_area_m2", "conduction_area_m2")
THERMAL_DEFAULTS = dict(skin_thickness_m=.0015, skin_conductivity_w_m_k=120.8,
                        insulation_thickness_m=.0508, insulation_conductivity_w_m_k=.038,
                        liner_thickness_m=.003, liner_conductivity_w_m_k=.24,
                        cabin_convection_mode="direct", cabin_h_w_m2_k=12.354,
                        cabin_velocity_m_s=.3, emissivity_hot=.93, emissivity_cold=.90,
                        reference_density_kg_m3=1.225, adjacent_bay_h_w_m2_k=12.354,
                        cabin_h_correlation="velocity_linear_3_75")
LAYOUT_CLASSES = ("auto", "canopy", "jet", "airliner")
TAIL_CONFIGS = ("auto", "conventional", "t-tail")
ENGINE_MOUNTS = ("auto", "none", "aft-fuselage", "underwing")
CROSS_SECTION_SHAPES = ("circle", "ellipse", "double_bubble")
SEGMENT_ROLES = ("auto", "radome", "cockpit", "cabin_fwd", "cabin_mid", "cabin_aft",
                 "cargo_fwd", "cargo_aft", "tail_cone", "equipment_bay")
UNDERFLOOR_FEATURES = ("none", "wingbox_carrythrough", "cargo_bay", "landing_gear_bay",
                       "equipment_bay", "fuel_tank")
STATION_ROLES = ("auto", "normal", "pressure_bulkhead_fwd", "pressure_bulkhead_aft",
                 "zone_divider", "wing_spar_fwd", "wing_spar_aft", "interpolated")


def standard_materials() -> list[Row]:
    """Return fresh SI material templates with optional transient and radiation properties."""
    rows = (
        ("aluminium", "铝合金", 120.8, "metal", 2700.0, 900.0, 0.84, 0.20),
        ("al7075", "7075 铝合金", 130.0, "metal", 2810.0, 960.0, 0.84, 0.20),
        ("insulation", "玻璃纤维棉", 0.038, "insulation", 30.0, 840.0, 0.90, 0.50),
        ("polyimide_foam", "聚酰亚胺泡沫", 0.035, "insulation", 50.0, 1100.0, 0.90, 0.50),
        ("liner", "内饰板", 0.24, "liner", 1200.0, 1300.0, 0.90, 0.40),
        ("carpet", "羊毛毯", 0.043, "felt", 180.0, 1400.0, 0.90, 0.60),
        ("pmma", "有机玻璃", 1.15, "glass", 1190.0, 1470.0, 0.90, 0.10),
    )
    return [dict(id=key, name=name, conductivity_w_m_k=k, kind=kind, density_kg_m3=rho,
                 specific_heat_j_kg_k=cp, thermal_diffusivity_m2_s=k / (rho * cp),
                 emissivity_ir=eps, solar_absorptivity=alpha)
            for key, name, k, kind, rho, cp, eps, alpha in rows]


def normalize_vnext_model(model: Row) -> Row:
    """Copy the editable model, allowing optional collections but never inventing geometry."""
    if not isinstance(model, dict) or model.get("model_version") != VERSION:
        raise InputError("model.model_version 必须为 vnext-1")
    result = deepcopy(model)
    for key in ("frame_stations", "stringer_stations", "segments", "partitions", "zones", "internal_loads"):
        result.setdefault(key, [])
    for key in ("internal_radiations", "deicing_systems", "leakage_paths", "ducts"):
        result.setdefault(key, [])
    if not isinstance(result.get("materials"), list):
        result["materials"] = standard_materials()
    for material in result["materials"]:
        if not isinstance(material, dict):
            continue
        material.setdefault("density_kg_m3", None)
        material.setdefault("specific_heat_j_kg_k", None)
        material.setdefault("thermal_diffusivity_m2_s", None)
        material.setdefault("emissivity_ir", material.get("emissivity"))
        material.setdefault("solar_absorptivity", None)
    defaults = result.get("thermal_defaults")
    if not isinstance(defaults, dict) or not isinstance(result["segments"], list):
        return result
    for segment in result["segments"]:
        if not isinstance(segment, dict) or not isinstance(segment.get("wall"), dict):
            continue
        wall = segment["wall"]
        wall.setdefault("bands", [])
        for region in ("rib", "net_skin"):
            section = wall.get(region)
            if not isinstance(section, dict):
                continue
            for key in ("skin", "insulation", "liner"):
                layer = section.setdefault(key, {})
                if isinstance(layer, dict):
                    for field in ("thickness_m", "conductivity_w_m_k"):
                        layer.setdefault(field, defaults.get(key + "_" + field))
            for key in ("inner_gap", "outer_gap"):
                gap = section.get(key)
                if isinstance(gap, dict):
                    for field in ("emissivity_hot", "emissivity_cold"):
                        gap.setdefault(field, defaults.get(field))
    return result


def finite(value: Any) -> bool:
    """Accept JSON numbers only, excluding booleans and nonfinite values."""
    return type(value) in (float, int) and abs(value) <= 1.7976931348623157e308 and isfinite(value)


class Checks:
    """Accumulate editor diagnostics while permitting a partial geometry preview."""

    def __init__(self) -> None:
        """Create a request-local diagnostic list."""
        self.items: list[Row] = []

    def issue(self, path: str, step: int, message: str, severity: str = "error") -> None:
        """Attach one actionable diagnostic to a canonical project field."""
        item = dict(path=path, step=step, message=message, severity=severity)
        if item not in self.items:
            self.items.append(item)

    def obj(self, value: Any, path: str, step: int) -> Row:
        """Require an object before descending into its fields."""
        if isinstance(value, dict):
            return value
        self.issue(path, step, "请填写结构参数")
        return {}

    def rows(self, value: Any, path: str, step: int, *, identity: bool = True) -> list[Row]:
        """Validate record arrays and stable unique IDs within the collection."""
        if not isinstance(value, list):
            self.issue(path, step, "请提供表格数据")
            return []
        seen: set[str] = set()
        result = []
        for i, row in enumerate(value):
            key = f"{path}[{i}]"
            row = self.obj(row, key, step)
            if identity:
                uid = row.get("id")
                if not isinstance(uid, str) or not uid.strip() or uid in seen:
                    self.issue(key + ".id", step, "标识不能为空或重复")
                    row = {**row, "id": key}
                seen.add(row["id"])
            result.append(row)
        return result

    def number(self, row: Row, key: str, path: str, step: int, *, low: float | None = 0,
               positive: bool = False, high: float | None = None, integer: bool = False) -> float:
        """Check bounds without coercing text, booleans or nulls to valid inputs."""
        value = row.get(key)
        if (finite(value) and (not integer or type(value) is int) and (low is None or value >= low)
                and (not positive or value > 0) and (high is None or value <= high)):
            return value
        hint = "整数" if integer else "数值"
        if positive:
            hint = "正" + hint
        elif low is not None:
            hint += f"，最小值为 {low:g}"
        if high is not None:
            hint += f"，最大值为 {high:g}"
        self.issue(path + "." + key, step, "请填写有效" + hint)
        return 0.

    def choice(self, row: Row, key: str, choices: tuple[str, ...], path: str, step: int) -> str:
        """Validate a discriminator without enabling an unintended branch."""
        if row.get(key) in choices:
            return row[key]
        self.issue(path + "." + key, step, "请选择有效类型")
        return ""

    def flag(self, row: Row, key: str, path: str, step: int) -> bool:
        """Allow only explicit boolean switches."""
        if type(row.get(key)) is not bool:
            self.issue(path + "." + key, step, "请设置启用状态")
        return row.get(key) is True

    def ref(self, row: Row, key: str, ids: set[str], path: str, step: int) -> str:
        """Return a validated reference or a preview-only empty identifier."""
        value = row.get(key)
        if isinstance(value, str) and value in ids:
            return value
        self.issue(path + "." + key, step, "请选择已定义的对象")
        return ""
