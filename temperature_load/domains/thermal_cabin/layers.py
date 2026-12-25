"""Composable wall and floor layer-stack geometry resolution."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Mapping


@dataclass(frozen=True)
class LayerSpec:
    """One physical or equivalent layer in a series stack."""

    id: str = ""
    name: str = ""
    kind: str = "solid"
    thickness_m: float = 0.0
    thickness_mode: str = "fixed"
    conductivity_w_m_k: float | None = None
    resistance_m2_k_w: float | None = None
    material_id: str | None = None
    enabled: bool = True
    metadata: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        """Validate layer kind and thickness-mode combinations."""
        if self.kind not in {"solid", "air_gap", "fin", "equivalent_resistance"}:
            raise ValueError("kind must be solid, air_gap, fin, or equivalent_resistance")
        if self.thickness_mode not in {"fixed", "derived", "residual", "compressible"}:
            raise ValueError("invalid thickness_mode")
        if self.thickness_m < 0:
            raise ValueError("thickness_m must be non-negative")
        if self.resistance_m2_k_w is not None and self.resistance_m2_k_w < 0:
            raise ValueError("resistance_m2_k_w must be non-negative")


@dataclass(frozen=True)
class LayerStack:
    """Ordered layer stack with a net geometric clearance ``H``."""

    id: str = ""
    name: str = ""
    layers: tuple[LayerSpec, ...] = ()
    net_clearance_m: float = 0.0
    category: str = "wall"
    enabled: bool = True
    metadata: Mapping[str, Any] = field(default_factory=dict)

    @property
    def H(self) -> float:
        """Expose the clearance with the notation used by the flowchart."""
        return self.net_clearance_m

    @property
    def has_air_gap(self) -> bool:
        """Return whether an enabled air-gap layer is present."""
        return any(layer.enabled and layer.kind == "air_gap" for layer in self.layers)

    @classmethod
    def from_mapping(cls, value: Mapping[str, Any]) -> "LayerStack":
        """Construct a stack from JSON-compatible layer dictionaries."""
        layers = tuple(LayerSpec(**item) for item in value.get("layers", ()))
        clearance = value.get("net_clearance_m", value.get("H", value.get("H_m", 0.0)))
        return cls(id=str(value["id"]), name=str(value.get("name", value["id"])), layers=layers,
                   net_clearance_m=float(clearance), category=str(value.get("category", "wall")),
                   enabled=bool(value.get("enabled", True)), metadata=value.get("metadata", {}))


@dataclass(frozen=True)
class ResolvedStack:
    """Resolved thicknesses and diagnostics for a layer stack."""

    stack_id: str
    clearance_m: float
    used_thickness_m: float
    effective_insulation_m: float
    compression_thickness_m: float
    compression_ratio: float
    closure_residual_m: float
    diagnostics: tuple[str, ...]
    resolved_layers: tuple[dict[str, Any], ...]

    @property
    def valid(self) -> bool:
        """Return whether geometric clearance closure is physically non-negative."""
        return self.closure_residual_m >= -1e-12

    @property
    def effective_thickness_m(self) -> float:
        """Return the total resolved thickness."""
        return self.used_thickness_m

    @property
    def compressed_thickness_m(self) -> float:
        """Alias for the amount removed from nominal compressible layers."""
        return self.compression_thickness_m

    @property
    def compression_rate(self) -> float:
        """Alias for compression ratio."""
        return self.compression_ratio

    def to_dict(self) -> dict[str, Any]:
        """Serialize the resolution for rendering and audits."""
        return asdict(self)

    def __getitem__(self, key: str) -> Any:
        """Provide mapping-style access for JSON-oriented callers."""
        return self.to_dict()[key]

    def get(self, key: str, default: Any = None) -> Any:
        """Provide ``dict.get`` compatibility."""
        return self.to_dict().get(key, default)


def _is_insulation(layer: LayerSpec) -> bool:
    """Identify compressible or named insulation layers for reporting."""
    return layer.kind == "solid" and (
        "insulation" in layer.name.lower()
        or "绝热" in layer.name
        or "隔热" in layer.name
        or bool(layer.metadata.get("compressible", False))
        or layer.thickness_mode == "compressible"
    )


def resolve_stack(stack: LayerStack, fin_height_m: float = 0.0) -> ResolvedStack:
    """Resolve stack geometry, automatic residual gaps, and compression.

    Pass 1 sums all fixed and derived geometric layers (excluding ``equivalent_resistance``
    layers, which add series thermal resistance without consuming structural clearance ``H``).
    Pass 2 allocates remaining clearance to compressible layers and then to at most one
    automatic residual air gap while preserving the exact physical layer order.
    """
    if stack.net_clearance_m < 0:
        raise ValueError("net_clearance_m must be non-negative")
    enabled_layers = [layer for layer in stack.layers if layer.enabled and stack.enabled]
    automatic = [layer for layer in enabled_layers if layer.kind == "air_gap" and layer.thickness_mode in {"derived", "residual"}]
    diagnostics: list[str] = []
    if len(automatic) > 1:
        diagnostics.append("multiple automatic air gaps are ambiguous")
    auto_id = automatic[0].id if automatic else None

    # Pass 1: reserve geometric space for every fixed and derived layer first.
    fixed_and_derived_total = 0.0
    fixed_thicknesses: dict[int, float] = {}
    for index, layer in enumerate(enabled_layers):
        if layer.id == auto_id or layer.kind == "equivalent_resistance" or layer.thickness_mode == "compressible":
            continue
        thickness = max(0.0, fin_height_m) if layer.kind == "fin" and layer.thickness_mode == "derived" else layer.thickness_m
        fixed_thicknesses[index] = thickness
        fixed_and_derived_total += thickness

    available = stack.net_clearance_m - fixed_and_derived_total
    remaining = max(0.0, available)
    resolved_slots: list[dict[str, Any] | None] = [None] * len(enabled_layers)
    auto_index: int | None = None
    effective_insulation = 0.0
    compression_thickness = 0.0

    # Pass 2: place all layers in original order, compressing compressible layers into remaining space.
    for index, layer in enumerate(enabled_layers):
        if layer.id == auto_id:
            auto_index = index
            continue
        if layer.kind == "equivalent_resistance":
            resolved_slots[index] = {
                "id": layer.id, "name": layer.name, "kind": layer.kind,
                "thickness_mode": layer.thickness_mode, "thickness_m": layer.thickness_m,
                "nominal_thickness_m": layer.thickness_m, "compressed_m": 0.0,
                "conductivity_w_m_k": layer.conductivity_w_m_k,
                "resistance_m2_k_w": layer.resistance_m2_k_w,
                "consumes_clearance": False,
            }
            continue
        if layer.thickness_mode == "compressible":
            nominal = layer.thickness_m
            thickness = min(nominal, remaining)
            compression_thickness += nominal - thickness
            remaining -= thickness
        else:
            thickness = fixed_thicknesses[index]
        if _is_insulation(layer):
            effective_insulation += thickness
        resolved_slots[index] = {
            "id": layer.id, "name": layer.name, "kind": layer.kind,
            "thickness_mode": layer.thickness_mode, "thickness_m": thickness,
            "nominal_thickness_m": layer.thickness_m, "compressed_m": max(0.0, layer.thickness_m - thickness),
            "conductivity_w_m_k": layer.conductivity_w_m_k,
            "resistance_m2_k_w": layer.resistance_m2_k_w,
            "consumes_clearance": True,
        }

    closure_residual = available if available < -1e-12 else remaining
    if closure_residual < -1e-12:
        diagnostics.append("C < 0: layer thickness exceeds net clearance")
        if auto_index is not None:
            auto = automatic[0]
            resolved_slots[auto_index] = {
                "id": auto.id, "name": auto.name, "kind": auto.kind,
                "thickness_mode": auto.thickness_mode, "thickness_m": 0.0,
                "nominal_thickness_m": auto.thickness_m, "compressed_m": 0.0,
                "conductivity_w_m_k": auto.conductivity_w_m_k,
                "resistance_m2_k_w": auto.resistance_m2_k_w, "automatic": True,
                "consumes_clearance": True,
            }
    elif abs(closure_residual) <= 1e-12:
        diagnostics.append("C == 0: geometric closure blocks an additional gap")
        closure_residual = 0.0
        if auto_index is not None:
            auto = automatic[0]
            resolved_slots[auto_index] = {
                "id": auto.id, "name": auto.name, "kind": auto.kind,
                "thickness_mode": auto.thickness_mode, "thickness_m": 0.0,
                "nominal_thickness_m": auto.thickness_m, "compressed_m": 0.0,
                "conductivity_w_m_k": auto.conductivity_w_m_k,
                "resistance_m2_k_w": auto.resistance_m2_k_w, "automatic": True,
                "consumes_clearance": True,
            }
    elif automatic and auto_index is not None:
        auto = automatic[0]
        resolved_slots[auto_index] = {
            "id": auto.id, "name": auto.name, "kind": auto.kind,
            "thickness_mode": auto.thickness_mode, "thickness_m": remaining,
            "nominal_thickness_m": auto.thickness_m,
            "compressed_m": 0.0, "conductivity_w_m_k": auto.conductivity_w_m_k,
            "resistance_m2_k_w": auto.resistance_m2_k_w, "automatic": True,
            "consumes_clearance": True,
        }
        closure_residual = 0.0
    else:
        diagnostics.append("no air gap specified to close remaining clearance")

    resolved = [slot for slot in resolved_slots if slot is not None]
    total = sum(float(layer["thickness_m"]) for layer in resolved if layer.get("consumes_clearance", True))
    nominal_insulation = sum(layer.thickness_m for layer in enabled_layers if _is_insulation(layer))
    ratio = 0.0 if nominal_insulation <= 0 else compression_thickness / nominal_insulation
    return ResolvedStack(stack_id=stack.id, clearance_m=stack.net_clearance_m,
                         used_thickness_m=total, effective_insulation_m=effective_insulation,
                         compression_thickness_m=compression_thickness,
                         compression_ratio=ratio, closure_residual_m=closure_residual,
                         diagnostics=tuple(diagnostics), resolved_layers=tuple(resolved))
