"""Immutable parametric cabin entities used by the thermal-cabin domain.

The entities deliberately contain geometry and bookkeeping data only.  Thermal
physics is implemented in the sibling modules so the same model can be used by
editors, serializers, and batch calculations.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field, fields, replace
from typing import Any, Mapping, Self


def _stable_id(prefix: str, value: str) -> str:
    """Return a deterministic identifier for an entity label."""
    cleaned = "-".join(value.strip().split()) or "item"
    return f"{prefix}:{cleaned}"


@dataclass(frozen=True)
class ZoneEntity:
    """A thermally controlled cabin zone."""

    id: str
    name: str = ""
    label: str | None = None
    cabin_temperature_c: float = 24.0
    ambient_temperature_c: float | None = None
    order: int = 0
    group: str | None = None
    metadata: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        """Accept ``label`` as a serialization-friendly alias for ``name``."""
        if not self.name and self.label:
            object.__setattr__(self, "name", self.label)


@dataclass(frozen=True)
class FrameEntity:
    """A fuselage frame station with optional section geometry."""

    id: str
    label: str
    order: int
    spacing_to_next_m: float = 0.0
    height_m: float = 0.0
    thickness_m: float = 0.0
    perimeter_m: float = 0.0
    x_m: float | None = None

    @classmethod
    def create(cls, label: str, order: int, **kwargs: Any) -> "FrameEntity":
        """Construct a frame with a stable ID derived from its label and order."""
        return cls(id=_stable_id("frame", f"{order}-{label}"), label=label, order=order, **kwargs)


@dataclass(frozen=True)
class SegmentEntity:
    """A surface segment bounded by two frame IDs."""

    id: str
    name: str
    start_frame_id: str
    end_frame_id: str
    zone_id: str
    area_mode: str = "gross"
    area_m2: float | None = None
    boundary_left_closed: bool | None = None
    boundary_right_closed: bool | None = None
    width_m: float | None = None
    height_m: float | None = None
    layer_stack_id: str | None = None
    floor_enabled: bool = True
    metadata: Mapping[str, Any] = field(default_factory=dict)

    @property
    def edge_fin_geometry(self) -> str | None:
        """Return the optional edge-fin geometry discriminator."""
        value = self.metadata.get("edge_fin_geometry")
        return value if isinstance(value, str) else None

    @property
    def outer_surface(self) -> Mapping[str, Any]:
        """Return optional outer-surface boundary properties."""
        value = self.metadata.get("outer_surface", {})
        return value if isinstance(value, Mapping) else {}

    @property
    def ventilation(self) -> Mapping[str, Any]:
        """Return optional ventilated-gap properties."""
        value = self.metadata.get("ventilation", {})
        return value if isinstance(value, Mapping) else {}

    @property
    def internal_radiations(self) -> tuple[Mapping[str, Any], ...]:
        """Return optional internal radiation rows owned by the segment."""
        value = self.metadata.get("internal_radiations", ())
        return tuple(value) if isinstance(value, (list, tuple)) else ()

    def __post_init__(self) -> None:
        """Validate the segment area mode and non-negative explicit area."""
        if self.area_mode not in {"gross", "opaque_given"}:
            raise ValueError("area_mode must be 'gross' or 'opaque_given'")
        if self.area_m2 is not None and self.area_m2 < 0:
            raise ValueError("area_m2 must be non-negative")


@dataclass(frozen=True)
class StringerProfile:
    """Typical stringer cross-section and conductivity."""

    id: str
    name: str
    height_m: float
    thickness_m: float
    conductivity_w_m_k: float
    pitch_m: float | None = None
    area_m2: float | None = None


@dataclass(frozen=True)
class StringerRun:
    """Stringer distribution over a frame interval."""

    id: str
    name: str
    start_frame_id: str
    end_frame_id: str
    profile_id: str
    count: int = 1
    source: str = "computed"
    per_string_overrides: tuple[float, ...] = ()
    area_m2: float | None = None

    def __post_init__(self) -> None:
        """Validate source and per-string override cardinality."""
        if self.source not in {"computed", "measured", "override"}:
            raise ValueError("source must be computed, measured, or override")
        if self.count < 0:
            raise ValueError("count must be non-negative")
        if self.per_string_overrides and len(self.per_string_overrides) != self.count:
            raise ValueError("per_string_overrides length must equal count")


@dataclass(frozen=True)
class BulkheadEntity:
    """Exterior, inter-zone, or specified-temperature bulkhead."""

    id: str
    name: str
    frame_id: str | None = None
    left_zone_id: str | None = None
    right_zone_id: str | None = None
    kind: str = "exterior"
    specified_ambient_c: float | None = None
    area_m2: float = 0.0
    thickness_m: float = 0.0
    conductivity_w_m_k: float = 0.0
    insulation_m: float = 0.0
    emissivity: float = 0.5
    metadata: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        """Validate bulkhead kind and zone topology."""
        if self.kind not in {"exterior", "interzone", "specified"}:
            raise ValueError("kind must be exterior, interzone, or specified")
        if self.kind == "interzone" and (not self.left_zone_id or not self.right_zone_id):
            raise ValueError("interzone bulkheads require left_zone_id and right_zone_id")

    @property
    def metal_thickness_m(self) -> float | None:
        """Return the optional independent metal thickness."""
        return self.metadata.get("metal_thickness_m")

    @property
    def metal_conductivity_w_m_k(self) -> float | None:
        """Return the optional independent metal conductivity."""
        return self.metadata.get("metal_conductivity_w_m_k")

    @property
    def insulation_thickness_m(self) -> float | None:
        """Return the optional independent insulation thickness."""
        return self.metadata.get("insulation_thickness_m")

    @property
    def insulation_conductivity_w_m_k(self) -> float | None:
        """Return the optional independent insulation conductivity."""
        return self.metadata.get("insulation_conductivity_w_m_k")

    @property
    def edge_fin_geometry(self) -> str | None:
        """Return the optional edge-fin geometry discriminator."""
        value = self.metadata.get("edge_fin_geometry")
        return value if isinstance(value, str) else None


@dataclass(frozen=True)
class BandEntity:
    """Area fraction assigned to a structural or skin band."""

    id: str
    name: str
    segment_id: str
    fraction: float
    area_m2: float | None = None
    kind: str = "skin"

    def __post_init__(self) -> None:
        """Validate a band fraction."""
        if self.fraction < 0:
            raise ValueError("fraction must be non-negative")


@dataclass(frozen=True)
class WindowEntity:
    """Window geometry shared by conduction and optics by default."""

    id: str
    name: str
    segment_id: str
    count: int
    area_m2: float
    optical_count: int | None = None
    optical_area_m2: float | None = None
    transmittance: float = 0.0
    emissivity: float = 0.5
    normal: tuple[float, float, float] = (1.0, 0.0, 0.0)
    metadata: Mapping[str, Any] = field(default_factory=dict)

    @property
    def layers(self) -> tuple[Mapping[str, Any], ...]:
        """Return optical layers under either editor spelling."""
        value = self.metadata.get("optical_layers", self.metadata.get("layers", ()))
        return tuple(value) if isinstance(value, (list, tuple)) else ()

    @property
    def optical_layers(self) -> tuple[Mapping[str, Any], ...]:
        """Return the normalized optical layer sequence."""
        return self.layers

    @property
    def inner_secondary_heat_fraction(self) -> float:
        """Return the inward fraction of absorbed optical heat."""
        return float(self.metadata.get("inner_secondary_heat_fraction", 0.0))

    @property
    def has_gap_airflow(self) -> bool:
        """Return whether the window gap is ventilated."""
        return bool(self.metadata.get("has_gap_airflow", False))

    @property
    def projected_area_mode(self) -> str:
        """Return the projected-area convention."""
        return str(self.metadata.get("projected_area_mode", "normal"))

    @property
    def effective_optical_count(self) -> int:
        """Return the explicit optical count or shared geometric count."""
        return self.count if self.optical_count is None else self.optical_count

    @property
    def effective_optical_area_m2(self) -> float:
        """Return the explicit optical area or shared geometric area."""
        return self.area_m2 if self.optical_area_m2 is None else self.optical_area_m2


@dataclass(frozen=True)
class FloorEntity:
    """A floor instance with project, segment, and branch gates."""

    id: str
    name: str
    segment_id: str
    model: str = "double_cavity_fin_v1"
    project_floor_enabled: bool = True
    segment_floor_enabled: bool = True
    branch_enabled: bool = True
    area_m2: float = 0.0
    insulation_m: float = 0.0508
    insulation_conductivity_w_m_k: float = 0.038
    beam_u: float | None = None
    beam_length_m: float | None = None
    beam_conductivity_w_m_k: float | None = None
    a1_m2: float | None = None
    a2_m2: float | None = None
    a3_m2: float | None = None
    a4_m2: float | None = None
    carpet_enabled: bool = False
    carpet_thickness_m: float = 0.0
    carpet_conductivity_w_m_k: float = 0.043
    # Flowchart/PPTX symbols are retained as aliases for exchange and audit.
    u: float | None = None
    L: float | None = None
    lambda_: float | None = None
    A1: float | None = None
    A2: float | None = None
    A3: float | None = None
    A4: float | None = None

    @property
    def floor_active(self) -> bool:
        """Return the three-factor physical floor gate."""
        return self.project_floor_enabled and self.segment_floor_enabled and self.branch_enabled


@dataclass(frozen=True)
class MaterialSpec:
    """Named material conductivity and optional surface properties."""

    id: str
    name: str
    conductivity_w_m_k: float
    emissivity: float = 0.5
    density_kg_m3: float | None = None
    specific_heat_j_kg_k: float | None = None
    metadata: Mapping[str, Any] = field(default_factory=dict)

    @property
    def thermal_diffusivity_m2_s(self) -> float | None:
        """Return optional thermal diffusivity."""
        value = self.metadata.get("thermal_diffusivity_m2_s")
        return float(value) if value is not None else None

    @property
    def emissivity_ir(self) -> float | None:
        """Return optional infrared emissivity."""
        value = self.metadata.get("emissivity_ir")
        return float(value) if value is not None else None

    @property
    def solar_absorptivity(self) -> float | None:
        """Return optional short-wave absorptivity."""
        value = self.metadata.get("solar_absorptivity")
        return float(value) if value is not None else None


@dataclass(frozen=True)
class ParametricCabinModel:
    """Complete immutable model graph for a parametric cabin."""

    id: str
    name: str
    zones: tuple[ZoneEntity, ...] = ()
    frames: tuple[FrameEntity, ...] = ()
    segments: tuple[SegmentEntity, ...] = ()
    stringer_profiles: tuple[StringerProfile, ...] = ()
    stringer_runs: tuple[StringerRun, ...] = ()
    bulkheads: tuple[BulkheadEntity, ...] = ()
    bands: tuple[BandEntity, ...] = ()
    windows: tuple[WindowEntity, ...] = ()
    floors: tuple[FloorEntity, ...] = ()
    materials: tuple[MaterialSpec, ...] = ()
    layer_stacks: tuple[Any, ...] = ()
    internal_radiations: tuple[Mapping[str, Any], ...] = ()
    deicing_systems: tuple[Mapping[str, Any], ...] = ()
    leakage_paths: tuple[Mapping[str, Any], ...] = ()
    ducts: tuple[Mapping[str, Any], ...] = ()
    project_floor_enabled: bool = True
    metadata: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        """Reject duplicate IDs because references rely on stable uniqueness."""
        groups = (self.zones, self.frames, self.segments, self.stringer_profiles, self.stringer_runs,
                  self.bulkheads, self.bands, self.windows, self.floors, self.materials)
        for group in groups:
            ids = [item.id for item in group]
            if len(ids) != len(set(ids)):
                raise ValueError("entity IDs must be unique within each entity collection")

    def entity_index(self) -> dict[str, Any]:
        """Return a lookup index containing every entity by stable ID."""
        index: dict[str, Any] = {}
        for group in (self.zones, self.frames, self.segments, self.stringer_profiles, self.stringer_runs,
                      self.bulkheads, self.bands, self.windows, self.floors, self.materials):
            index.update({item.id: item for item in group})
        return index

    def to_dict(self) -> dict[str, Any]:
        """Serialize the model into JSON-compatible primitive values."""
        return asdict(self)

    @classmethod
    def from_dict(cls, value: Mapping[str, Any]) -> Self:
        """Deserialize a model from a JSON-compatible mapping."""
        def rows(name: str, entity_type: Any) -> tuple[Any, ...]:
            allowed = {item.name for item in fields(entity_type)}
            result = []
            for raw in value.get(name, ()):
                if not isinstance(raw, Mapping):
                    continue
                row = {key: item for key, item in raw.items() if key in allowed}
                for key in ("outer_surface", "ventilation"):
                    if key in row and not isinstance(row[key], Mapping):
                        row[key] = {}
                for key in ("internal_radiations", "layers", "optical_layers"):
                    if key in row and not isinstance(row[key], (list, tuple)):
                        row[key] = ()
                    elif key in row:
                        row[key] = tuple(row[key])
                result.append(entity_type(**row))
            return tuple(result)
        return cls(
            id=str(value["id"]), name=str(value.get("name", value["id"])),
            zones=rows("zones", ZoneEntity), frames=rows("frames", FrameEntity),
            segments=rows("segments", SegmentEntity), stringer_profiles=rows("stringer_profiles", StringerProfile),
            stringer_runs=rows("stringer_runs", StringerRun), bulkheads=rows("bulkheads", BulkheadEntity),
            bands=rows("bands", BandEntity), windows=rows("windows", WindowEntity),
            floors=rows("floors", FloorEntity), materials=rows("materials", MaterialSpec),
            layer_stacks=tuple(value.get("layer_stacks", ())),
            internal_radiations=tuple(value.get("internal_radiations", ())),
            deicing_systems=tuple(value.get("deicing_systems", ())),
            leakage_paths=tuple(value.get("leakage_paths", ())),
            ducts=tuple(value.get("ducts", ())),
            project_floor_enabled=bool(value.get("project_floor_enabled", True)),
            metadata=value.get("metadata", {}),
        )

    def with_frames(self, frames: tuple[FrameEntity, ...]) -> "ParametricCabinModel":
        """Return a copy with resolved frame stations."""
        return replace(self, frames=frames)
