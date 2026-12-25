"""Generic exterior and inter-zone bulkhead heat-transfer calculations."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Mapping

from .entities import BulkheadEntity, ZoneEntity


@dataclass(frozen=True)
class PartitionResult:
    """One solved bulkhead and its zone credits."""

    bulkhead_id: str
    kind: str
    heat_w: float
    left_zone_id: str | None
    right_zone_id: str | None
    ambient_temperature_c: float
    left_temperature_c: float
    right_temperature_c: float | None
    contributions: Mapping[str, float]
    diagnostics: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        """Serialize the partition result."""
        return asdict(self)

    def __getitem__(self, key: str) -> Any:
        """Provide mapping-style access for ledger consumers."""
        return self.to_dict()[key]


def _u_value(bulkhead: BulkheadEntity, inside_h_w_m2_k: float) -> float:
    """Return a one-dimensional bulkhead U value."""
    resistance = 1.0 / max(inside_h_w_m2_k, 1e-12)
    resistance += bulkhead.insulation_m / max(bulkhead.conductivity_w_m_k, 1e-12) if bulkhead.insulation_m else 0.0
    resistance += bulkhead.thickness_m / max(bulkhead.conductivity_w_m_k, 1e-12) if bulkhead.thickness_m and bulkhead.conductivity_w_m_k else 0.0
    return 0.0 if resistance <= 0 else 1.0 / resistance


def solve_partition(
    bulkhead: BulkheadEntity,
    zones: Mapping[str, ZoneEntity],
    *,
    ambient_temperature_c: float = 0.0,
    specified_temperature_c: float | None = None,
    inside_h_w_m2_k: float = 12.354,
    zone_temperatures: Mapping[str, float] | None = None,
) -> PartitionResult:
    """Solve a bulkhead once and assign signed credits to adjacent zones."""
    def temp_of(zone: ZoneEntity) -> float:
        if zone_temperatures is not None and zone.id in zone_temperatures:
            return float(zone_temperatures[zone.id])
        return float(zone.cabin_temperature_c)

    if bulkhead.kind == "interzone":
        left = zones[bulkhead.left_zone_id or ""]
        right = zones[bulkhead.right_zone_id or ""]
        t_left = temp_of(left)
        t_right = temp_of(right)
        u = _u_value(bulkhead, inside_h_w_m2_k)
        q = u * bulkhead.area_m2 * (t_left - t_right)
        contributions = {left.id: -q, right.id: q}
        return PartitionResult(bulkhead.id, bulkhead.kind, q, left.id, right.id,
                               ambient_temperature_c, t_left, t_right,
                               contributions, ("interzone_single_solve",))
    zone_id = bulkhead.left_zone_id or bulkhead.right_zone_id
    if zone_id is None or zone_id not in zones:
        raise ValueError(f"bulkhead {bulkhead.id} requires a zone")
    zone = zones[zone_id]
    t_zone = temp_of(zone)
    boundary = bulkhead.specified_ambient_c if bulkhead.kind == "specified" and bulkhead.specified_ambient_c is not None else (
        ambient_temperature_c if specified_temperature_c is None else specified_temperature_c)
    u = _u_value(bulkhead, inside_h_w_m2_k)
    q = u * bulkhead.area_m2 * (boundary - t_zone)
    return PartitionResult(bulkhead.id, bulkhead.kind, q, zone.id, None, boundary,
                           t_zone, None, {zone.id: q}, ("exterior_single_solve",))


def solve_partitions(
    bulkheads: tuple[BulkheadEntity, ...],
    zones: tuple[ZoneEntity, ...],
    **kwargs: Any,
) -> dict[str, PartitionResult]:
    """Solve every bulkhead by ID."""
    lookup = {zone.id: zone for zone in zones}
    return {bulkhead.id: solve_partition(bulkhead, lookup, **kwargs) for bulkhead in bulkheads}


def zone_partition_totals(results: Mapping[str, PartitionResult]) -> dict[str, float]:
    """Aggregate signed partition credits by zone."""
    totals: dict[str, float] = {}
    for result in results.values():
        for zone_id, value in result.contributions.items():
            totals[zone_id] = totals.get(zone_id, 0.0) + value
    return totals

