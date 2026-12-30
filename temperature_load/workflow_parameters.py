"""Immutable handoff inputs and the engineering-unit catalog used for editing and exchange."""

from __future__ import annotations

import csv
import io
import json
from bisect import bisect_left
from copy import deepcopy
from dataclasses import dataclass, replace
from decimal import Decimal
from math import fsum, hypot, isfinite
from typing import Any, Mapping

from .custom_nodes import NodeInputError
from .project_io import InputError, parse_json
from .workflow_circuit import equipment_power
from .workflow_privacy import is_private


PRESSURE_TABLE = {-115: 102710, 0: 101325, 1000: 89870, 2000: 79490, 3000: 70110,
                  4000: 61640, 5000: 54020, 6000: 47180, 7000: 41060, 8000: 35600,
                  9000: 30740, 10000: 26440, 11000: 22630, 12000: 19330}
_PRESSURE_HEIGHTS = tuple(sorted(PRESSURE_TABLE))
_SCENARIO_LIMITS = {
    "altitude_m": (-500.0, 15000.0), "ambient_c": (-100.0, 100.0),
    "cabin_c": (-40.0, 60.0), "mach": (0.0, 2.0),
}


def _check_scenario_number(key: str, value: Any, scenario_id: str | None = None) -> None:
    """Reject non-numbers, non-finite values and out-of-envelope inputs before solving."""
    low, high = _SCENARIO_LIMITS[key]
    if type(value) not in (float, int) or not low <= value <= high:
        raise NodeInputError("n16", f"{key} 必须为 [{low:g}, {high:g}] 内的有限数值", scenario_id)


def pressure_at_altitude(altitude_m: float) -> float:
    """Return static pressure in Pa, extending the end segments in log-pressure space."""
    _check_scenario_number("altitude_m", altitude_m)
    if altitude_m in PRESSURE_TABLE:
        return float(PRESSURE_TABLE[int(altitude_m)])
    upper = min(max(bisect_left(_PRESSURE_HEIGHTS, altitude_m), 1), len(_PRESSURE_HEIGHTS) - 1)
    h0, h1 = _PRESSURE_HEIGHTS[upper - 1], _PRESSURE_HEIGHTS[upper]
    p0, p1 = PRESSURE_TABLE[h0], PRESSURE_TABLE[h1]
    return p0 * (p1 / p0) ** ((altitude_m - h0) / (h1 - h0))


@dataclass(frozen=True)
class HandoffScenario:
    """One resolved row in the 82-case handoff envelope."""

    id: str
    label: str
    weather: str
    mode: str
    altitude_m: float
    ambient_c: float
    mach: float | None
    cold: bool
    cabin_c: float = 24.0
    sky_effective_temp_k: float | None = None
    ground_temp_k: float | None = None
    ground_wind_speed_m_s: float | None = None
    supply_flow_kg_h: float | None = None
    vent_gap_flow_kg_s: float | None = None
    vent_gap_inlet_temp_c: float | None = None
    deicing_active: bool | None = None
    jet_mass_flow_kg_s: float | None = None
    jet_inlet_temp_c: float | None = None
    electric_heat_power_w: float | None = None
    leak_mass_flow_kg_s: float | None = None
    leak_boundary_temp_c: float | None = None
    occupancy_fraction: float | None = None
    avionics_load_fraction: float | None = None
    profile_points: list[dict[str, Any]] | None = None
    transient_excitation: str | dict[str, Any] | None = None
    cooling_capacity_w: float | None = None
    ambient_mode: str | None = None
    isa_delta_c: float | None = None
    speed_mode: str | None = None
    speed_value: float | None = None
    recovery_factor_mode: str | None = None
    recovery_factor: float | None = None
    skin_mode: str | None = None
    skin_c: float | None = None
    solar_mode: str | None = None
    solar_irradiance_w_m2: float | None = None
    cabin_temp_overrides_c: dict[str, float] | None = None
    zone_temperatures: dict[str, float] | None = None


_VNEXT_OPERATING_POINT_FIELDS = (
    "ambient_mode", "isa_delta_c", "speed_mode", "speed_value",
    "recovery_factor_mode", "recovery_factor", "skin_mode", "skin_c",
    "solar_mode", "solar_irradiance_w_m2", "cabin_temp_overrides_c",
    "zone_temperatures",
)


def _scenario_from_dict(value: Mapping[str, Any]) -> HandoffScenario:
    """Convert a v2 scenario row into the typed handoff scenario."""
    for key in ("id", "label", "mode"):
        if not isinstance(value.get(key), str) or not value[key].strip():
            raise NodeInputError("n16", f"无效的工况字段 {key}")
    if value["mode"] not in {"ground", "flight"}:
        raise NodeInputError("n16", "请使用地面或飞行模式", value["id"])
    _check_scenario_number("altitude_m", value.get("altitude_m"), value["id"])
    _check_scenario_number("cabin_c", value.get("cabin_c"), value["id"])
    has_vnext_op = any(value.get(key) is not None for key in _VNEXT_OPERATING_POINT_FIELDS)
    ambient_raw = value.get("ambient_c")
    mach = value.get("mach")
    if has_vnext_op and (ambient_raw is None or (value["mode"] == "flight" and mach is None)):
        from .domains.thermal_cabin.atmosphere import resolve_operating_point

        resolved_op = resolve_operating_point(value)
        if ambient_raw is None:
            ambient_raw = resolved_op["ambient_c"]
        if value["mode"] == "flight" and mach is None:
            mach = resolved_op["mach"]
    _check_scenario_number("ambient_c", ambient_raw, value["id"])
    if mach is not None or value["mode"] == "flight":
        _check_scenario_number("mach", mach, value["id"])
    weather = value.get("weather", value["label"])
    if not isinstance(weather, str) or not isinstance(value.get("cold", False), bool):
        raise NodeInputError("n16", "天气须为文本，冷天标记须为布尔值", value["id"])
    extensions = {key: deepcopy(value[key]) for key in HandoffScenario.__annotations__.keys() & value.keys()
                  if key not in {"id", "label", "weather", "mode", "altitude_m", "ambient_c", "mach", "cold", "cabin_c"}}
    return HandoffScenario(
        id=value["id"], label=value["label"].replace("\u00b7", "|"), weather=weather,
        mode=value["mode"], altitude_m=value["altitude_m"], ambient_c=float(ambient_raw),
        mach=mach, cabin_c=float(value["cabin_c"]), cold=value.get("cold", weather.startswith("冷天")), **extensions,
    )


def _scenario_sets(project: Mapping) -> tuple[tuple[str, tuple[HandoffScenario, ...]], ...]:
    """Resolve versioned operating points once, keeping them out of geometry and thermal keys."""
    versions = project.get("scenario_sets", [])
    if not isinstance(versions, list):
        raise InputError("scenario_sets 必须为工况集数组")
    sets = {}
    for version in versions:
        key = _object(version, "scenario_sets").get("id")
        if not isinstance(key, str) or not key or key in sets:
            raise InputError(f"工况集标识错误或重复 {key!r}")
        rows = version.get("scenarios")
        if not isinstance(rows, list) or not rows:
            raise InputError(f"工况集 {key} 必须包含工况对象")
        cases = tuple(_scenario_from_dict(_object(row, key)) for row in rows)
        if len({case.id for case in cases}) != len(cases):
            raise InputError(f"工况集 {key} 的工况标识重复")
        sets[key] = cases
    return tuple(sets.items())


@dataclass(frozen=True)
class FrameParams:
    """One frame geometry row from the handoff table."""

    number: int
    height_m: float
    thickness_m: float
    perimeter_m: float


@dataclass(frozen=True)
class SegmentParams:
    """One physical A/B/C/D segment and its frame/stringer bindings."""

    id: str
    name: str
    aggregate: str
    length_m: float
    area_m2: float
    frame_ids: tuple[int, ...]
    stringer_count: int
    stringer_length_m: float
    crossings: int
    has_floor: bool

    @property
    def opaque_skin_area_m2(self) -> float:
        """Expose the persisted spelling while preserving the original kernel API."""
        return self.area_m2

    @property
    def has_airtight_floor(self) -> bool:
        """Return the C segment floor gate."""
        return self.has_floor


FRAME_TABLE: tuple[FrameParams, ...] = (
    FrameParams(4, 0.04819, 0.003, 4.77478),
    FrameParams(5, 0.06360, 0.002, 4.60928),
    FrameParams(6, 0.06350, 0.0016, 4.18344),
    FrameParams(7, 0.06350, 0.0016, 3.74430),
    FrameParams(8, 0.06350, 0.0016, 3.92792),
    FrameParams(9, 0.06400, 0.0016, 3.72406),
    FrameParams(10, 0.06400, 0.0016, 7.36072),
    FrameParams(11, 0.06000, 0.00125, 7.42116),
    FrameParams(24, 0.06000, 0.0016, 7.35174),
    FrameParams(25, 0.06000, 0.0016, 7.33240),
    FrameParams(26, 0.06000, 0.002, 6.94116),
)
FRAMES = tuple(next((f for f in FRAME_TABLE if f.number == n), FrameParams(n, 0.060, 0.00125, 7.42116))
               for n in range(4, 27))

SEGMENTS: tuple[SegmentParams, ...] = (
    SegmentParams("A", "驾驶舱（4–11 框）", "cockpit", 2.513, 18.272, tuple(range(4, 12)), 54, 91.02, 290, False),
    SegmentParams("B", "前中机身（11–16 框）", "cabin", 3.221, 20.34, tuple(range(12, 17)), 54, 173.93, 270, False),
    SegmentParams("C", "前中机身（16–23 框，气密地板）", "cabin", 3.558, 22.50, tuple(range(17, 24)), 36, 124.94, 252, True),
    SegmentParams("D", "后机身（23–26 框）", "cabin", 2.303, 16.60, (24, 25, 26), 54, 124.36, 162, False),
)

@dataclass(frozen=True)
class WallMaterialParams:
    """Shared layers, in SI units."""

    nominal_thickness_m: float = 0.0508
    conductivity_w_m_k: float = 0.038
    skin_thickness_m: float = 0.0015
    skin_lambda: float = 120.8
    liner_thickness_m: float = 0.003
    liner_lambda: float = 0.24
    skin_gap_thickness_m: float = 0.008
    skin_gap_radiation_h: float = 5.0

    @property
    def skin_gap_resistance(self) -> float:
        """Combine parallel gas conduction and radiation at the outer skin."""
        d = self.skin_gap_thickness_m
        return 1 / (AIR_LAMBDA / d + self.skin_gap_radiation_h) if d else 0.0


AIR_LAMBDA = 0.0268


@dataclass(frozen=True)
class ConvectionEmissivityParams:
    """Single surface and already-combined emissivities have different meanings."""

    inside_convection_w_m2_k: float = 12.354
    inside_convection_mode: str = "direct"
    inside_air_speed_m_s: float = 0.30
    wall_hot_emissivity: float = 0.93
    wall_cold_emissivity: float = 0.90
    wingbox_effective_emissivity: float = 0.90

    @staticmethod
    def from_velocity(speed_m_s: float) -> float:
        """Resolve the cabin film coefficient from air speed in metres per second."""
        return 10.86 + 4.98 * speed_m_s

    @property
    def wall_effective_emissivity(self) -> float:
        """Combine the two gray surfaces once."""
        return 1 / (1 / self.wall_hot_emissivity + 1 / self.wall_cold_emissivity - 1)


@dataclass(frozen=True)
class StringerParams:
    """Cross section and material of a longitudinal fin."""

    height_m: float = 0.019
    thickness_m: float = 0.0012
    conductivity: float = 120.8


@dataclass(frozen=True)
class FloorParams:
    """Pressure floor and wing box cavity geometry."""

    width_m: float = 2.03124
    length_m: float = SEGMENTS[2].length_m
    plate_thickness_m: float = 0.0015
    plate_lambda: float = 120.8
    beam_count: int = 11
    beam_height_m: float = 0.0445
    beam_thickness_m: float = 0.002
    beam_spacing_m: float = 0.133
    cavity_count: int = 2
    outside_h_w_m2_k: float = 10.86

    @property
    def fin_area_m2(self) -> float:
        """Return both faces of the longitudinal beams."""
        return 2 * self.beam_count * self.length_m * self.beam_height_m

    @property
    def root_area_m2(self) -> float:
        """Return the plate footprint of all beams."""
        return self.beam_count * self.length_m * self.beam_thickness_m


@dataclass(frozen=True)
class BulkheadParams:
    """One end partition and its external film."""

    area_m2: float
    perimeter_m: float
    gap_thickness_m: float
    plate_thickness_m: float = 0.002
    plate_lambda: float = 130.0
    outside_h_w_m2_k: float = 10.86


@dataclass(frozen=True)
class WindowConductionParams:
    """Whole-aircraft count for a conductive glazing group."""

    id: str
    count: int
    area_m2: float
    u_w_m2_k: float

    @property
    def total_area(self) -> float:
        """Return glazed area before any angular reduction."""
        return self.count * self.area_m2


@dataclass(frozen=True)
class WindowOpticalParams:
    """Both front sides or one cabin side, with the opposite normal mirrored in y."""

    id: str
    count: int
    area_m2: float
    nx: float
    ny: float
    nz: float
    transmittance: float


@dataclass(frozen=True)
class PersonnelParams:
    """Role counts and sensible heat at 24 degrees Celsius."""

    pilot_count: int = 2
    observer_count: int = 2
    student_count: int = 3
    instructor_count: int = 3
    resting_count: int = 3
    pilot_sensible_w: float = 150.4
    passenger_sensible_w: float = 75.2
    cold_factor: float = 0.2

    def roles(self, cabin_c: float, cold: bool) -> list[dict[str, Any]]:
        """Retain the reference temperature slope for both activity levels."""
        factor = self.cold_factor if cold else 1.0
        rows = []
        for role in ("pilot", "observer", "student", "instructor", "resting"):
            zone = "cockpit" if role in ("pilot", "observer") else "cabin"
            count = getattr(self, role + "_count")
            unit = (self.passenger_sensible_w + 4.7 * (24 - cabin_c) if role == "resting"
                    else self.pilot_sensible_w + 9.4 * (24 - cabin_c))
            rows.append(dict(role=role, zone=zone, count=count, unit_w=unit, factor=factor, heat_w=count * unit * factor))
        return rows


@dataclass(frozen=True)
class EquipmentParams:
    """Instance-owned device power before connectivity and scaling."""

    cockpit_w: float = 0.0
    cabin_w: float = 0.0


@dataclass(frozen=True)
class SolverParams:
    """Convergence and prescribed gas-film settings."""

    max_iterations: int = 60
    gap_delta_r_tolerance: float = 1e-7
    fixed_gap_h_w_m2_k: float = 5.0


@dataclass(frozen=True)
class EffectiveParameters:
    """Resolved SI inputs. Only the relevant subkeys enter each physics cache."""

    segments: tuple[SegmentParams, ...] = SEGMENTS
    frames: tuple[FrameParams, ...] = FRAMES
    wall: WallMaterialParams = WallMaterialParams()
    convection: ConvectionEmissivityParams = ConvectionEmissivityParams()
    frame_root_width_m: float = 0.0208
    stringer_root_width_m: float = 0.01429
    frame_half_perimeter_ids: tuple[int, ...] = (5, 6, 7, 8)
    net_area_mode: str = "handoff_rounded_6"
    stringer: StringerParams = StringerParams()
    floor: FloorParams = FloorParams()
    b4: BulkheadParams = BulkheadParams(0.58, 2.85946, 0.0)
    b26: BulkheadParams = BulkheadParams(4.0, 6.94, 0.2)
    delta_p_pa: float = 22563.0
    ground_pressure_mode: str = "sea_level_101325"
    glazing_conduction: tuple[WindowConductionParams, ...] = (
        WindowConductionParams("windshield", 2, 0.60, 5.233),
        WindowConductionParams("vent", 2, 0.35, 5.233),
        WindowConductionParams("observation", 2, 0.26, 5.233),
        WindowConductionParams("cabin", 7, 0.07475, 2.645),
    )
    glazing_optical: tuple[WindowOpticalParams, ...] = (
        WindowOpticalParams("windshield", 2, 0.60, 0.600, 0.320, 0.733, 0.63),
        WindowOpticalParams("vent", 2, 0.35, 0.171, 0.887, 0.429, 0.70),
        WindowOpticalParams("observation", 2, 0.26, 0.077, 0.935, 0.346, 0.70),
        WindowOpticalParams("cabin", 5, 0.071, 0.0, 1.0, 0.0, 0.70),
    )
    personnel: PersonnelParams = PersonnelParams()
    equipment: EquipmentParams = EquipmentParams()
    solver: SolverParams = SolverParams()
    strategies: tuple[tuple[str, str], ...] = ()
    scenario_sets: tuple[tuple[str, tuple[HandoffScenario, ...]], ...] = ()
    azimuth_deg: float = 0.0
    elevation_deg: float = 0.0
    prescribed_skin_c: float | None = None

    @property
    def cockpit_glass_m2(self) -> float:
        """Use conduction areas, including both sides, to reduce frame spans."""
        return fsum(w.total_area for w in self.glazing_conduction if w.id != "cabin")

    @property
    def glass_factor(self) -> float:
        """Return the opaque fraction around the cockpit."""
        return 1 - self.cockpit_glass_m2 / (self.segments[0].area_m2 + self.cockpit_glass_m2)


DEFAULTS = EffectiveParameters()

# Units and limits here and in the catalog are SI. Only transport values use display units.
LAMBDA = "W/(m K)"
H_UNIT = "W/(m² K)"
GROUPS = {"segments": "舱段", "wall": "隔热与壁材", "boundary": "对流与辐射", "frames": "逐框几何",
          "stringer": "框桁与净面积", "floor": "气密地板", "bulkheads": "端隔板与压力",
          "glazing_conduction": "透明面导热", "glazing_optical": "太阳光学",
          "personnel": "人员", "equipment": "设备", "solver": "求解器"}
WINDOWS = {"windshield": "主风挡", "vent": "通风窗", "observation": "观察窗", "cabin": "客舱舷窗"}
NODES = {"n01": "geometry.layout", "n02": "surface.inventory", "n03": "geometry.frame_stringer",
         "n04": "surface.net_area", "n05": "structure.band_map", "n06": "structure.fin_region",
         "n07": "structure.skin_band", "n08": "boundary.materials", "n09": "branch.floor_gate",
         "n10": "floor.boundary", "n11": "floor.fin_geometry", "n12": "floor.solve", "n13": "loads.structure",
         "n14": "glazing.inventory", "n15": "glazing.solve", "n16": "scenario.resolve",
         "n18": "partition.endwall", "n19": "loads.personnel", "n20": "loads.total_balance",
         "n21": "loads.ua", "n22": "loads.equipment"}


@dataclass(frozen=True)
class Field:
    """A typed scalar or table column with a single persisted owner."""

    label: str
    symbol: str
    nodes: str
    unit: str = "-"
    low: float = 1e-12
    high: float = 1e6
    kind: str = "number"
    choices: tuple[str, ...] = ()

    def check(self, value: Any, path: str) -> Any:
        """Validate internal data without accepting booleans as numbers."""
        if self.kind == "enum":
            if value not in self.choices:
                raise InputError(f"{path} 必须为 {self.choices} 之一，收到 {value!r}")
        elif self.kind == "ids":
            if (not isinstance(value, (list, tuple)) or any(type(n) is not int or not 4 <= n <= 26 for n in value)
                    or len(value) != len(set(value))):
                raise InputError(f"{path} 必须为不重复的 4 至 26 框号列表，收到 {value!r}")
            return tuple(value)
        elif self.kind == "boolean":
            if type(value) is not bool:
                raise InputError(f"{path} 必须为布尔值，收到 {value!r}")
        elif (type(value) not in (int, float) or not self.low <= value <= self.high or not isfinite(value)
              or (self.kind == "integer" and type(value) is not int)):
            name = "整数" if self.kind == "integer" else "有限数值"
            raise InputError(f"{path} {self.label} 必须为 [{self.low}, {self.high}] 内的{name}，收到 {value!r}")
        return value


WALL = {
    "nominal_thickness_m": Field("名义隔热厚度", r"\delta_{\mathrm{ins}}", "07 06 12 18", "mm"),
    "conductivity_w_m_k": Field("隔热层导热系数", r"\lambda_{\mathrm{ins}}", "07 06 12 18", LAMBDA),
    "skin_thickness_m": Field("蒙皮厚度", r"\delta_s", "07 10 12", "mm"),
    "skin_lambda": Field("蒙皮导热系数", r"\lambda_s", "07 06 12", LAMBDA),
    "liner_thickness_m": Field("内饰板厚度", r"\delta_d", "07 06 18", "mm"),
    "liner_lambda": Field("内饰板导热系数", r"\lambda_d", "07 06 18", LAMBDA),
    "skin_gap_thickness_m": Field("蒙皮侧气隙厚度", r"\delta_{\mathrm{gap}}", "07 06", "mm", 0),
    "skin_gap_radiation_h": Field("蒙皮侧气隙辐射系数", r"h_{\mathrm{rad}}", "07 06", H_UNIT, 0),
}
BOUNDARY = {
    "inside_convection_mode": Field("舱内对流模式", r"M_c", "08 06 07 12 18", kind="enum", choices=("direct", "velocity")),
    "inside_convection_w_m2_k": Field("舱内对流系数", "h_c", "08 06 07 12 18", H_UNIT),
    "inside_air_speed_m_s": Field("舱内风速", "v", "08 06 07 12 18", "m/s", 0, 100),
    "wall_hot_emissivity": Field("壁面热侧发射率", r"\varepsilon_1", "08 06 07 18", "-", 1e-12, 1),
    "wall_cold_emissivity": Field("壁面冷侧发射率", r"\varepsilon_2", "08 06 07 18", "-", 1e-12, 1),
    "wingbox_effective_emissivity": Field("翼盒有效发射率", r"\varepsilon_{\mathrm{eff}}", "10 12", "-", 0, 1),
}
ROOTS = {
    "frame_root_width_m": Field("框根宽", "b_f", "04 05 07", "mm", 0),
    "stringer_root_width_m": Field("桁根宽", "b_s", "04 05 07", "mm", 0),
    "frame_half_perimeter_ids": Field("按半周长计算的框号", "I_f", "03 06", kind="ids"),
    "net_area_mode": Field("净面积精度", "M_A", "04 05 07", kind="enum", choices=("handoff_rounded_6", "exact")),
}
PRESSURE = {
    "delta_p_pa": Field("座舱压差", r"\Delta P", "16 18", "Pa", 0),
    "ground_pressure_mode": Field("地面夹层压力模式", "M_p", "16 18", kind="enum",
                                  choices=("sea_level_101325", "ambient_altitude", "pressurized")),
}
STRINGER = {
    "height_m": Field("桁高", "H_s", "03 06", "mm"),
    "thickness_m": Field("桁厚", r"\delta_f", "03 06", "mm"),
    "lambda": Field("长桁导热系数", r"\lambda_f", "06", LAMBDA),
}
FLOOR = {
    "width_m": Field("地板宽度", "B_p", "11 12", "m"),
    "length_m": Field("地板长度", "L_p", "11 12", "m"),
    "plate_thickness_m": Field("地板厚度", r"\delta_p", "10 12", "mm"),
    "plate_lambda": Field("地板导热系数", r"\lambda_p", "10 12", LAMBDA),
    "beam_count": Field("地板桁数", "N_f", "11 12", "-", 0, 1000, "integer"),
    "beam_height_m": Field("地板桁高", "H_f", "11 12", "mm"),
    "beam_thickness_m": Field("地板桁厚", r"\delta_f", "11 12", "mm"),
    "beam_spacing_m": Field("地板桁间距", "s_f", "11 12", "mm"),
    "cavity_count": Field("空腔数量", "N_g", "10 12", "-", 1, 100, "integer"),
    "outside_h_w_m2_k": Field("翼盒对流系数", "h_o", "10 12", H_UNIT),
}
BULKHEAD = {
    "area_m2": Field("面积", "A_b", "18", "m²"),
    "perimeter_m": Field("周长", "P_b", "18", "m"),
    "plate_thickness_m": Field("板厚", r"\delta_b", "18", "mm"),
    "plate_lambda": Field("导热系数", r"\lambda_b", "18", LAMBDA),
    "gap_thickness_m": Field("夹层厚度", r"\delta_g", "18", "mm", 0),
    "outside_h_w_m2_k": Field("外侧换热系数", "h_o", "18", H_UNIT),
}
PERSONNEL = {
    **{key + "_count": Field(label + "人数", rf"N_{{\mathrm{{{key}}}}}", "19", "-", 0, 10000, "integer")
       for key, label in (("pilot", "驾驶员"), ("observer", "观察员"), ("student", "学员"),
                          ("instructor", "教员"), ("resting", "休息"))},
    "pilot_sensible_w": Field("驾驶员型单位显热（24 °C）", "q_p", "19", "W", 0),
    "passenger_sensible_w": Field("乘客型单位显热（24 °C）", "q_s", "19", "W", 0),
    "cold_factor": Field("冷天修正系数", "k_c", "19", "-", 0, 1),
}
EQUIPMENT = {"cockpit_w": Field("驾驶舱设备功率", "P_c", "22", "W", -1e12, 1e12),
             "cabin_w": Field("客舱设备功率", "P_b", "22", "W", -1e12, 1e12)}
SOLVER = {"max_iterations": Field("最大迭代次数", "N", "07 06 12 18", "-", 1, 1000, "integer"),
          "gap_delta_r_tolerance": Field("气隙热阻收敛阈值", r"\epsilon_R", "07 06", "m² K/W", 1e-30),
          "fixed_gap_h_w_m2_k": Field("固定气隙换热系数", "h_g", "07 06", H_UNIT)}
WINDOW = {"count": Field("数量", "N", "14 15", "-", 0, 10000, "integer"),
          "area_m2": Field("单窗面积", "A", "14 15", "m²")}
TABLES = {
    "segments": {
        "opaque_skin_area_m2": Field("蒙皮面积", r"A_{\mathrm{skin},%s}", "02 03 04 05 06 07", "m²"),
        "length_m": Field("舱段长度", "L_{%s}", "01 03 04 06 07 12", "m"),
        "stringer_count": Field("长桁数", "N_{s,%s}", "03 04 06 07", "-", 0, 10000, "integer"),
        "stringer_length_m": Field("长桁有效总长", "L_{s,%s}", "03 04 06 07", "m", 0),
        "crossings": Field("框桁交叉数", "N_{x,%s}", "03 04 07", "-", 0, 100000, "integer"),
        "has_airtight_floor": Field("气密地板", "I_{%s}", "09 10 11 12", kind="boolean"),
    },
    "frames": {"height_m": Field("框高", "H_{%s}", "03 06", "mm"),
               "thickness_m": Field("框厚", r"\delta_{%s}", "03 06", "mm"),
               "perimeter_m": Field("整框周长", "P_{%s}", "03 04 05 06 07", "m")},
    "glazing_conduction": {**{k: replace(v, nodes="14 15 03 06") for k, v in WINDOW.items()},
                           "u_w_m2_k": Field("传热系数", "U", "14 15", H_UNIT)},
    "glazing_optical": {**WINDOW, "transmittance": Field("透射率", r"\tau", "14 15", "-", 0, 1),
                        **{"n" + a: Field(f"法向 {a}", "n_" + a, "14 15", "-", -1, 1) for a in "xyz"}},
}


def _object(raw: Any, path: str) -> Mapping[str, Any]:
    """Require a JSON object before looking up defaults."""
    if not isinstance(raw, Mapping):
        raise InputError(f"{path} 必须为对象")
    return raw


def _values(raw: Any, path: str, columns: dict[str, Field], defaults: Any) -> dict:
    """Resolve one SI block with the same validation used on import."""
    source = _object(raw, path)
    result = {}
    for key, field in columns.items():
        attr = "conductivity" if key == "lambda" else key
        result[attr] = field.check(source.get(key, getattr(defaults, attr)), f"{path}.{key}")
    return result


def _rows(aircraft: Mapping, table: str) -> dict:
    """Index sparse overrides by physical identity, independent of input order."""
    raw = aircraft.get(table, [])
    if not isinstance(raw, list):
        raise InputError(f"aircraft.{table} 必须是数组")
    identity = "number" if table == "frames" else "id"
    keys = {getattr(item, identity) for item in getattr(DEFAULTS, table)}
    result = {}
    for index, item in enumerate(raw):
        key = _object(item, f"{table}[{index}]").get(identity)
        if type(key) is not (int if table == "frames" else str) or key not in keys or key in result:
            raise InputError(f"{table}[{index}].{identity} 标识错误或重复，收到 {key!r}")
        result[key] = item
    if table == "segments" and set(result) != keys:
        raise InputError("aircraft.segments 必须包含 A、B、C、D 四段")
    return result


def _segments(aircraft: Mapping) -> tuple[SegmentParams, ...]:
    """Scale measured effective spans and crossing counts only when not independently specified."""
    rows = _rows(aircraft, "segments")
    segments = []
    for base in SEGMENTS:
        raw = rows[base.id]
        path = "aircraft.segments." + base.id
        if raw.get("aggregate", base.aggregate) != base.aggregate or "opaque_skin_area_m2" not in raw:
            raise InputError(f"{path} 必须提供蒙皮面积并保留原分舱")
        values = _values(raw, path, TABLES["segments"], base)
        count, length = values["stringer_count"], values["length_m"]
        ratio = count / base.stringer_count
        if "stringer_length_m" not in raw:
            values["stringer_length_m"] = base.stringer_length_m * ratio * (length / base.length_m)
        if "crossings" not in raw:
            values["crossings"] = round(base.crossings * ratio)
        if not count and (values["stringer_length_m"] or values["crossings"]):
            raise InputError(f"{path} 长桁数为零时总长和交叉数应为零")
        if values["has_airtight_floor"] and not base.has_floor:
            raise InputError(f"{path} 气密地板仅可位于 C 段")
        segments.append(replace(base, area_m2=values.pop("opaque_skin_area_m2"),
                                has_floor=values.pop("has_airtight_floor"), **values))
    return tuple(segments)


def _table(aircraft: Mapping, name: str) -> tuple:
    """Merge frame or glazing overrides with the complete ordered reference table."""
    rows = _rows(aircraft, name)
    result = []
    for base in getattr(DEFAULTS, name):
        key = base.number if name == "frames" else base.id
        values = _values(rows.get(key, {}), f"aircraft.{name}.{key}", TABLES[name], base)
        result.append(replace(base, **values))
    return tuple(result)


def resolve_effective_parameters(project: Mapping, workflow: Mapping) -> EffectiveParameters:
    """Read aircraft physics, instance equipment and workflow settings without mutating the project."""
    aircraft = _object(project.get("aircraft"), "aircraft")
    insulation = _object(aircraft.get("insulation"), "aircraft.insulation")
    if "nominal_thickness_m" not in insulation:
        raise InputError("aircraft.insulation.nominal_thickness_m 必填")
    layers = dict(aircraft)
    for key in ("nominal_thickness_m", "conductivity_w_m_k"):
        layers[key] = insulation.get(key, getattr(DEFAULTS.wall, key))
    wall = _values(layers, "aircraft", WALL, DEFAULTS.wall)
    conv = _values(aircraft, "aircraft", BOUNDARY, DEFAULTS.convection)
    if conv["inside_convection_mode"] == "velocity":
        conv["inside_convection_w_m2_k"] = ConvectionEmissivityParams.from_velocity(conv["inside_air_speed_m_s"])
    segments = _segments(aircraft)
    floor = FloorParams(**_values(aircraft.get("floor", {}), "aircraft.floor", FLOOR,
                                  replace(DEFAULTS.floor, length_m=segments[2].length_m)))
    if (floor.beam_count * floor.beam_thickness_m >= floor.width_m or
            floor.beam_count > 1 and (floor.beam_spacing_m < floor.beam_thickness_m or
            (floor.beam_count - 1) * floor.beam_spacing_m + floor.beam_thickness_m > floor.width_m)):
        raise InputError("aircraft.floor 地板桁超出板宽或互相重叠，请检查桁数、间距和厚度")
    ends = _object(aircraft.get("bulkheads", {}), "aircraft.bulkheads")
    equipment = EquipmentParams()
    angles = {"azimuth_deg": 0.0, "elevation_deg": 0.0}
    prescribed = None
    nodes = workflow.get("nodes")
    if not isinstance(nodes, list):
        raise InputError("workflow.nodes 必须为节点数组")
    for node in nodes:
        _object(node, "workflow.nodes")
        config = _object(node.get("config", {}), "workflow.nodes.config")
        if node.get("type") == "environment.skin_solar":
            prescribed = config.get("skin_c")
            if prescribed is not None and (type(prescribed) not in (int, float) or not isfinite(prescribed)):
                raise NodeInputError(node["id"], "skin_c 必须为有限温度")
        if node.get("type") == "glazing.solve":
            for key in angles:
                value = config.get(key, 0.0)
                if type(value) not in (int, float) or not isfinite(value):
                    raise NodeInputError(node["id"], f"{key} 必须为有限角度")
                angles[key] = value
        if node.get("type") == "loads.equipment" and node.get("id") == "n22":
            power = equipment_power(node, aircraft)
            equipment = EquipmentParams(power["cockpit_w"], power["cabin_w"])
    params = EffectiveParameters(
        segments=segments, frames=_table(aircraft, "frames"), wall=WallMaterialParams(**wall),
        convection=ConvectionEmissivityParams(**conv), floor=floor, equipment=equipment,
        **_values(aircraft, "aircraft", ROOTS, DEFAULTS), **_values(aircraft, "aircraft", PRESSURE, DEFAULTS),
        stringer=StringerParams(**_values(aircraft.get("stringer", {}), "aircraft.stringer", STRINGER, DEFAULTS.stringer)),
        b4=BulkheadParams(**_values(ends.get("B4", {}), "bulkheads.B4", BULKHEAD, DEFAULTS.b4)),
        b26=BulkheadParams(**_values(ends.get("B26", {}), "bulkheads.B26", BULKHEAD, DEFAULTS.b26)),
        glazing_conduction=_table(aircraft, "glazing_conduction"), glazing_optical=_table(aircraft, "glazing_optical"),
        personnel=PersonnelParams(**_values(aircraft.get("personnel", {}), "aircraft.personnel", PERSONNEL, DEFAULTS.personnel)),
        solver=SolverParams(**_values(workflow.get("solver", {}), "workflow.solver", SOLVER, DEFAULTS.solver)),
        strategies=tuple(sorted(workflow.get("strategies", {}).items())), scenario_sets=_scenario_sets(project),
        prescribed_skin_c=prescribed, **angles,
    )
    for window in params.glazing_optical:
        norm = hypot(window.nx, window.ny, window.nz)
        if not 0.995 <= norm <= 1.005:
            raise InputError(f"glazing_optical.{window.id} 法向量须为单位向量（当前模长 {norm:.4f}）")
    for segment in segments:
        net_area(segment, params.frames, params.frame_root_width_m, params.stringer_root_width_m, params.net_area_mode)
    return params


def net_area(segment: SegmentParams, frames: tuple[FrameParams, ...], frame_width: float,
             stringer_width: float, mode: str) -> float:
    """Subtract whole-frame and stringer footprints, restoring doubly subtracted intersections."""
    perimeter = fsum(frames[n - 4].perimeter_m for n in segment.frame_ids)
    area = (segment.area_m2 - frame_width * perimeter - stringer_width * segment.stringer_length_m
            + frame_width * stringer_width * segment.crossings)
    if mode == "handoff_rounded_6":
        area = round(area / segment.area_m2, 6) * segment.area_m2
    if not 0 < area <= segment.area_m2:
        raise InputError(f"舱段 {segment.id} 净面积 {area} m² 无效，请检查框桁尺寸及交叉数")
    return area


def _catalog_item(key: str, path: str, group: str, field: Field, default: Any, current: Any,
                  *, label: str = "", row: str = "") -> dict:
    """Describe one editable value. Paths use logical table keys instead of array positions."""
    node_ids = ["n" + n for n in field.nodes.split()]
    affected = [NODES[n] for n in node_ids]
    if any(n in node_ids for n in ("n06", "n07", "n12", "n18")) or group == "glazing_conduction":
        affected.extend(("loads.structure", "loads.ua"))
    affected.append("loads.total_balance")
    symbol = field.symbol % row if "%s" in field.symbol else field.symbol
    return dict(id=key, path=path, group=group, label=label + field.label, symbol_latex=symbol,
                display_unit=field.unit, internal_unit="m" if field.unit == "mm" else field.unit,
                scale=1000 if field.unit == "mm" else 1, default=default, value=current,
                min=field.low if field.kind in ("number", "integer") else None,
                max=field.high if field.kind in ("number", "integer") else None,
                kind=field.kind, choices=list(field.choices), owner_node_type=affected[0],
                affected_node_types=affected, main_view_node_id=node_ids[0])


def parameter_catalog(project: Mapping, workflow: Mapping) -> dict[str, Any]:
    """Return complete row metadata with SI defaults and current values."""
    p = resolve_effective_parameters(project, workflow)
    items = []
    blocks = [
        ("wall", "wall", "", WALL), ("convection", "boundary", "", BOUNDARY),
        ("", "stringer", "", ROOTS), ("stringer", "stringer", "stringer.", STRINGER),
        ("floor", "floor", "floor.", FLOOR), ("", "bulkheads", "", PRESSURE),
        ("b4", "bulkheads", "bulkheads.B4.", BULKHEAD), ("b26", "bulkheads", "bulkheads.B26.", BULKHEAD),
        ("personnel", "personnel", "personnel.", PERSONNEL), ("solver", "solver", "solver.", SOLVER),
    ]
    if any(n["id"] == "n22" and n["type"] == "loads.equipment" and not is_private(n) for n in workflow["nodes"]):
        blocks.append(("equipment", "equipment", "equipment.", EQUIPMENT))
    for attr, group, prefix, fields in blocks:
        for name, field in fields.items():
            key = prefix + name
            if name in ("nominal_thickness_m", "conductivity_w_m_k"):
                key = "insulation." + name
            path = "aircraft." + key
            if group == "equipment":
                path = "workflow.nodes.n22.config." + name
            if group == "solver":
                path = "workflow." + key
            value_key = "conductivity" if name == "lambda" else name
            default = getattr(getattr(DEFAULTS, attr, DEFAULTS), value_key)
            current = getattr(getattr(p, attr, p), value_key)
            label = attr.upper() + " " if attr in ("b4", "b26") else ""
            items.append(_catalog_item(key, path, group, field, default, current, label=label))
    tables = {}
    for table, columns in TABLES.items():
        identity = "number" if table == "frames" else "id"
        rows = []
        for base, actual in zip(getattr(DEFAULTS, table), getattr(p, table), strict=True):
            row = getattr(base, identity)
            label = WINDOWS.get(row, f"{row} 框" if table == "frames" else f"{row} 段")
            cells = []
            for name, field in columns.items():
                key = f"{table}.{row}.{name}"
                item = _catalog_item(key, "aircraft." + key, table, field, getattr(base, name), getattr(actual, name),
                                     label=label + " ", row=str(row))
                item["column"] = name
                item["readonly"] = name == "has_airtight_floor" and row != "C"
                cells.append(item)
            rows.append({identity: row, "label": label, "items": cells})
        tables[table] = {"id": table, "key": identity, "columns": list(columns), "rows": rows}
    return {"groups": [{"id": k, "label": v} for k, v in GROUPS.items()], "scalar_items": items, "table_schemas": tables}


def _items(project: Mapping, workflow: Mapping) -> dict[str, dict]:
    """Flatten catalog rows into a single transport namespace."""
    catalog = parameter_catalog(project, workflow)
    items = catalog["scalar_items"]
    for table in catalog["table_schemas"].values():
        for row in table["rows"]:
            items.extend(row["items"])
    return {item["id"]: item for item in items}


def _display(item: dict) -> Any:
    """Scale decimal millimetres without introducing binary round-trip drift."""
    if item["scale"] == 1:
        return item["value"]
    return float(Decimal(str(item["value"])) * item["scale"])


def export_parameters_json(project: Mapping, workflow: Mapping) -> str:
    """Serialize stable parameter identities and editable display values only."""
    rows = [{"id": key, "value": _display(item), "unit": item["display_unit"]}
            for key, item in _items(project, workflow).items()]
    return json.dumps({"version": 1, "items": rows}, ensure_ascii=False, indent=2, allow_nan=False)


def export_parameters_csv(project: Mapping, workflow: Mapping) -> str:
    """Write display units, with JSON literals for lists and booleans."""
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(("id", "value", "unit"))
    for key, item in _items(project, workflow).items():
        value = _display(item)
        writer.writerow((key, value if isinstance(value, str) else json.dumps(value), item["display_unit"]))
    return output.getvalue()


def _assign(project: dict, item: dict, value: Any) -> None:
    """Write one verified path without materializing unrelated derived overrides."""
    root, *keys, leaf = item["path"].split(".")
    parent = project[root]
    if keys and (keys[0] in TABLES or keys[0] == "nodes"):
        table, identity, *keys = keys
        column = "number" if table == "frames" else "id"
        target = int(identity) if column == "number" else identity
        rows = parent.setdefault(table, [])
        row = next((r for r in rows if r[column] == target), None)
        if row is None:
            row = {column: target}
            rows.append(row)
        parent = row
    for key in keys:
        parent = parent.setdefault(key, {})
    parent[leaf] = list(value) if item["kind"] == "ids" else value


def _import(project: Mapping, workflow: Mapping, rows: list, csv_input: bool) -> tuple[dict, dict]:
    """Validate an entire patch on an isolated copy before publishing either object."""
    if not isinstance(rows, list) or not rows:
        raise InputError("参数表必须包含数据行")
    catalog = _items(project, workflow)
    result = deepcopy({**project, "workflow": workflow})
    seen = set()
    submitted: dict[str, Any] = {}
    changes: dict[str, Any] = {}
    for i, row in enumerate(rows, 2 if csv_input else 1):
        if not isinstance(row, dict) or set(row) != {"id", "value", "unit"}:
            raise InputError(f"参数表第 {i} 行需要 id、value、unit 三列")
        key = row["id"]
        if not isinstance(key, str) or key not in catalog or key in seen:
            raise InputError(f"参数表第 {i} 行标识未知或重复 {key!r}")
        seen.add(key)
        item = catalog[key]
        path = f"参数表第 {i} 行 {key}"
        if row["unit"] != item["display_unit"]:
            raise InputError(f"{path} 单位应为 {item['display_unit']}")
        value = row["value"]
        if csv_input and item["kind"] != "enum":
            try:
                value = json.loads(value)
            except (ValueError, TypeError) as exc:
                raise InputError(f"{path} 无效的数值或列表 {value!r}") from exc
        if item["scale"] != 1 and type(value) in (float, int):
            value = float(Decimal(str(value)) / item["scale"])
        field = Field(item["label"], item["symbol_latex"], "", item["display_unit"],
                      item["min"], item["max"], item["kind"], tuple(item["choices"]))
        value = field.check(value, path)
        if item.get("readonly") and value != item["value"]:
            raise InputError(f"{path} 不允许移动气密地板")
        submitted[key] = value
        if value != item["value"]:
            changes[key] = value
    mode = changes.get("inside_convection_mode", catalog["inside_convection_mode"]["value"])
    speed, coefficient = "inside_air_speed_m_s", "inside_convection_w_m2_k"
    inactive_keys: set[str] = set()
    if mode == "velocity":
        velocity = changes.get(speed, catalog[speed]["value"])
        derived = ConvectionEmissivityParams.from_velocity(velocity)
        if coefficient in changes and abs(changes.pop(coefficient) - derived) > 1e-9:
            raise InputError(f"{coefficient} 与风速公式不匹配，按当前风速应为 {derived}")
        inactive_keys.add(coefficient)
        if "inside_convection_mode" in changes or speed in changes:
            result["aircraft"].pop(coefficient, None)
            changes[speed] = velocity
    elif "inside_convection_mode" in changes:
        if speed in changes:
            raise InputError(f"{speed} 与所选舱内对流模式 {mode} 不匹配")
        inactive_keys.add(speed)
        result["aircraft"].pop(speed, None)
        changes.setdefault(coefficient, submitted.get(coefficient, catalog[coefficient]["value"]))
    elif speed in changes:
        raise InputError(f"{speed} 与所选舱内对流模式 {mode} 不匹配")
    if any(k.startswith("equipment.") for k in changes):
        for key in ("equipment.cockpit_w", "equipment.cabin_w"):
            changes.setdefault(key, submitted.get(key, catalog[key]["value"]))

    def _is_derived(key: str) -> bool:
        return key == "floor.length_m" or (key.startswith("segments.") and key.endswith((".stringer_length_m", ".crossings")))

    for key, value in changes.items():
        if not _is_derived(key):
            _assign(result, catalog[key], value)
    for key in sorted(k for k in submitted if _is_derived(k)):
        parent_changed = False
        if key == "floor.length_m":
            parent_changed = "segments.C.length_m" in changes
        else:
            _, seg_id, leaf = key.split(".")
            parent_changed = (
                f"segments.{seg_id}.stringer_count" in changes
                or (leaf == "stringer_length_m" and f"segments.{seg_id}.length_m" in changes)
            )
        if key in changes or parent_changed:
            _assign(result, catalog[key], submitted[key])
    updated = result["workflow"]
    final_items = _items(result, updated)
    for key, expected in submitted.items():
        if key in inactive_keys:
            continue
        actual = final_items[key]["value"]
        if isinstance(expected, float) and isinstance(actual, float):
            if abs(expected - actual) > 1e-9:
                raise InputError(f"参数 {key} 导入后生效值 {actual} 与导入值 {expected} 不一致")
        elif actual != expected:
            raise InputError(f"参数 {key} 导入后生效值 {actual!r} 与导入值 {expected!r} 不一致")
    return result, updated


def import_parameters_json(project: Mapping, workflow: Mapping, text: str) -> tuple[dict, dict]:
    """Import a complete JSON table or a subset of identified rows."""
    if not isinstance(text, str):
        raise InputError("JSON 参数表必须为文本")
    try:
        data = parse_json(text.lstrip("\ufeff"))
    except (ValueError, RecursionError) as exc:
        raise InputError(f"JSON 参数表解析失败，{exc}") from exc
    if not isinstance(data, dict) or set(data) != {"version", "items"} or type(data["version"]) is not int or data["version"] != 1:
        raise InputError("JSON 参数表需要 version=1 和 items 数组")
    return _import(project, workflow, data["items"], False)


def import_parameters_csv(project: Mapping, workflow: Mapping, text: str) -> tuple[dict, dict]:
    """Require a unique three-column header and identify malformed CSV lines."""
    if not isinstance(text, str):
        raise InputError("CSV 参数表必须为文本")
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff"), newline=""), strict=True)
    try:
        if reader.fieldnames != ["id", "value", "unit"]:
            raise InputError("CSV 参数表表头必须为 id,value,unit")
        return _import(project, workflow, list(reader), True)
    except csv.Error as exc:
        raise InputError(f"CSV 参数表第 {reader.line_num} 行格式错误，{exc}") from exc
