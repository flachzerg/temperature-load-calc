"""Pure geometry resolution for parametric cabin entities."""

from __future__ import annotations

from dataclasses import replace
from math import fsum
from typing import Any, Iterable, Mapping

from .entities import FrameEntity, ParametricCabinModel, SegmentEntity


def resolve_frame_stations(frames: Iterable[FrameEntity]) -> tuple[FrameEntity, ...]:
    """Accumulate frame stations from ``spacing_to_next_m`` in order."""
    ordered = sorted(tuple(frames), key=lambda frame: (frame.order, frame.id))
    x = float(ordered[0].x_m) if ordered and ordered[0].x_m is not None else 0.0
    resolved: list[FrameEntity] = []
    for index, frame in enumerate(ordered):
        if frame.spacing_to_next_m < 0:
            raise ValueError(f"negative frame spacing for {frame.id}")
        resolved.append(replace(frame, x_m=x))
        if index < len(ordered) - 1:
            x += frame.spacing_to_next_m
    return tuple(resolved)


def frame_station_map(frames: Iterable[FrameEntity]) -> dict[str, float]:
    """Return resolved station coordinates keyed by frame ID."""
    return {frame.id: float(frame.x_m or 0.0) for frame in resolve_frame_stations(frames)}


def segment_length_m(segment: SegmentEntity, frames: Mapping[str, FrameEntity] | Iterable[FrameEntity]) -> float:
    """Return the distance between a segment's resolved frame stations."""
    if isinstance(frames, Mapping):
        lookup = frames
    else:
        lookup = {frame.id: frame for frame in resolve_frame_stations(frames)}
    try:
        left = lookup[segment.start_frame_id]
        right = lookup[segment.end_frame_id]
    except KeyError as exc:
        raise KeyError(f"segment {segment.id} references unknown frame {exc.args[0]}") from exc
    x_left = left.x_m if isinstance(left, FrameEntity) else float(left)
    x_right = right.x_m if isinstance(right, FrameEntity) else float(right)
    if x_left is None or x_right is None:
        raise ValueError("frames must be resolved before computing segment length")
    length = float(x_right - x_left)
    if length < 0:
        raise ValueError(f"segment {segment.id} has reversed frame bounds")
    return length


def _owned_interval(segment: SegmentEntity, index: int, total: int) -> tuple[bool, bool]:
    """Return left/right closed flags using the shared-boundary convention."""
    left = segment.boundary_left_closed if segment.boundary_left_closed is not None else (index == 0)
    right = segment.boundary_right_closed if segment.boundary_right_closed is not None else True
    return left, right


def owned_frame_ids_by_segment(model: ParametricCabinModel) -> dict[str, tuple[str, ...]]:
    """Assign each frame inside segment spans to at most one owning segment.

    Shared boundary frames follow ``boundary_left_closed`` / ``boundary_right_closed``
    and global uniqueness so parallel or adjacent segments never double-count a frame.
    """
    ordered_frames = sorted(model.frames, key=lambda frame: (frame.order, frame.id))
    order_of = {frame.id: idx for idx, frame in enumerate(ordered_frames)}
    claimed: set[str] = set()
    result: dict[str, tuple[str, ...]] = {}
    total = len(model.segments)
    for index, segment in enumerate(model.segments):
        if segment.start_frame_id not in order_of or segment.end_frame_id not in order_of:
            result[segment.id] = ()
            continue
        i_start = order_of[segment.start_frame_id]
        i_end = order_of[segment.end_frame_id]
        if i_end < i_start:
            result[segment.id] = ()
            continue
        left_closed, right_closed = _owned_interval(segment, index, total)
        owned: list[str] = []
        for idx in range(i_start, i_end + 1):
            if idx == i_start and not left_closed:
                continue
            if idx == i_end and not right_closed:
                continue
            fid = ordered_frames[idx].id
            if fid not in claimed:
                claimed.add(fid)
                owned.append(fid)
        result[segment.id] = tuple(owned)
    return result


def resolve_stack_fin_height_m(
    stack_metadata: Mapping[str, Any] | None,
    model: ParametricCabinModel,
    segment: SegmentEntity | None = None,
) -> float:
    """Resolve the single authoritative fin height for previews, /resolve, and solves.

    Uses ``metadata.reference_frame_id`` when present and valid; otherwise falls back to
    the segment's ``start_frame_id`` (matching the UI editor contract).
    """
    frame_lookup = {frame.id: frame for frame in model.frames}
    ref_id = stack_metadata.get("reference_frame_id") if isinstance(stack_metadata, Mapping) else None
    if ref_id and ref_id in frame_lookup:
        return max(0.0, float(frame_lookup[ref_id].height_m or 0.0))
    if segment is not None and segment.start_frame_id in frame_lookup:
        return max(0.0, float(frame_lookup[segment.start_frame_id].height_m or 0.0))
    return 0.0


def segment_area_m2(
    segment: SegmentEntity,
    frames: Mapping[str, FrameEntity] | Iterable[FrameEntity],
    *,
    all_segments: Iterable[SegmentEntity] = (),
    rounding: str = "exact",
) -> float:
    """Compute gross or explicit opaque area for one segment.

    ``handoff_rounded_6`` rounds the final area to six decimal places to preserve
    the historical handoff convention.
    """
    if segment.area_mode == "opaque_given":
        area = float(segment.area_m2 or 0.0)
    else:
        length = segment_length_m(segment, frames)
        lookup = frames if isinstance(frames, Mapping) else {frame.id: frame for frame in resolve_frame_stations(frames)}
        left = lookup[segment.start_frame_id]
        right = lookup[segment.end_frame_id]
        left_h = left.height_m if isinstance(left, FrameEntity) else 0.0
        right_h = right.height_m if isinstance(right, FrameEntity) else 0.0
        left_p = left.perimeter_m if isinstance(left, FrameEntity) else 0.0
        right_p = right.perimeter_m if isinstance(right, FrameEntity) else 0.0
        if segment.width_m is not None:
            area = length * segment.width_m
        elif segment.height_m is not None:
            area = length * segment.height_m
        elif left_p or right_p:
            area = length * (left_p + right_p) / 2.0
        elif left_h or right_h:
            area = length * (left_h + right_h)
        else:
            area = length
    if rounding == "handoff_rounded_6":
        return round(area, 6)
    if rounding != "exact":
        raise ValueError("rounding must be exact or handoff_rounded_6")
    return area


def net_area(
    segment: SegmentEntity,
    model: ParametricCabinModel,
    *,
    opaque_area_m2: float | None = None,
    rounding: str = "exact",
) -> float:
    """Return segment area after subtracting windows and explicit opaque area."""
    gross_or_opaque = segment_area_m2(segment, model.frames, all_segments=model.segments, rounding="exact")
    if opaque_area_m2 is not None:
        area = float(opaque_area_m2)
    elif segment.area_mode == "opaque_given":
        area = gross_or_opaque
    else:
        window_area = fsum(
            window.count * window.area_m2
            for window in model.windows
            if window.segment_id == segment.id
        )
        area = max(0.0, gross_or_opaque - window_area)
    return round(area, 6) if rounding == "handoff_rounded_6" else area


def segment_structural_band_areas(
    segment: SegmentEntity,
    model: ParametricCabinModel,
    *,
    opaque_area_m2: float | None = None,
    owned_frames: Mapping[str, tuple[str, ...]] | None = None,
) -> dict[str, float]:
    """Partition opaque segment area into frame/stringer rib bands and net-skin band.

    Honors explicit ``BandEntity`` rows when defined on the segment; otherwise computes
    frame area from uniquely owned frames and stringer area from overlapping ``StringerRun``
    entities (including ``per_string_overrides`` and ``measured``/``override`` explicit areas).
    """
    resolved = resolve_model_geometry(model)
    frame_lookup = {frame.id: frame for frame in resolved.frames}
    opaque = net_area(segment, resolved, rounding="exact") if opaque_area_m2 is None else max(0.0, float(opaque_area_m2))
    seg_len = segment_length_m(segment, frame_lookup)

    # Check explicit BandEntity definitions on this segment first.
    seg_bands = [band for band in resolved.bands if band.segment_id == segment.id]
    if seg_bands:
        rib_area = 0.0
        skin_area = 0.0
        for band in seg_bands:
            band_area = float(band.area_m2) if band.area_m2 is not None else opaque * band.fraction
            if band.kind in {"frame", "stringer", "rib", "fin"}:
                rib_area += max(0.0, band_area)
            else:
                skin_area += max(0.0, band_area)
        rib_area = min(opaque, rib_area)
        if skin_area <= 0.0:
            skin_area = max(0.0, opaque - rib_area)
        else:
            skin_area = min(max(0.0, opaque - rib_area), skin_area)
        return {
            "opaque_area_m2": opaque,
            "frame_area_m2": rib_area,
            "stringer_area_m2": 0.0,
            "rib_area_m2": rib_area,
            "net_skin_area_m2": skin_area,
        }

    # Compute frame footprint from uniquely owned frames (no double-counting on shared boundaries).
    ownership = owned_frames if owned_frames is not None else owned_frame_ids_by_segment(resolved)
    owned_ids = ownership.get(segment.id, ())
    equiv_perimeter = opaque / seg_len if seg_len > 0 else 0.0
    frame_area = 0.0
    for fid in owned_ids:
        frame = frame_lookup.get(fid)
        if frame is None or frame.thickness_m <= 0:
            continue
        arc = frame.perimeter_m if frame.perimeter_m > 0 else equiv_perimeter
        frame_area += frame.thickness_m * arc

    # Compute stringer footprint from overlapping runs.
    profiles = {profile.id: profile for profile in resolved.stringer_profiles}
    x1 = float(frame_lookup[segment.start_frame_id].x_m or 0.0)
    x2 = float(frame_lookup[segment.end_frame_id].x_m or 0.0)
    stringer_area = 0.0
    for run in resolved.stringer_runs:
        if run.start_frame_id not in frame_lookup or run.end_frame_id not in frame_lookup:
            continue
        rx1 = float(frame_lookup[run.start_frame_id].x_m or 0.0)
        rx2 = float(frame_lookup[run.end_frame_id].x_m or 0.0)
        overlap = max(0.0, min(x2, rx2) - max(x1, rx1))
        if overlap <= 0.0:
            continue
        run_len = max(rx2 - rx1, 1e-12)
        if run.source in {"measured", "override"} and run.area_m2 is not None:
            stringer_area += max(0.0, float(run.area_m2)) * (overlap / run_len)
        else:
            profile = profiles.get(run.profile_id)
            if run.per_string_overrides:
                width_sum = fsum(max(0.0, float(val)) for val in run.per_string_overrides)
            elif profile is not None:
                width_sum = run.count * max(0.0, profile.thickness_m)
            else:
                width_sum = 0.0
            # Scale parallel segments sharing the same span proportionally to avoid over-assigning stringers.
            overlapping_segs = [
                other for other in resolved.segments
                if other.start_frame_id in frame_lookup and other.end_frame_id in frame_lookup
                and max(0.0, min(float(frame_lookup[other.end_frame_id].x_m or 0.0), rx2)
                        - max(float(frame_lookup[other.start_frame_id].x_m or 0.0), rx1)) > 0
                and other.start_frame_id == segment.start_frame_id and other.end_frame_id == segment.end_frame_id
            ]
            share = 1.0 / max(1, len(overlapping_segs))
            stringer_area += overlap * width_sum * share

    rib_area = min(opaque, frame_area + stringer_area)
    net_skin = max(0.0, opaque - rib_area)
    return {
        "opaque_area_m2": opaque,
        "frame_area_m2": min(opaque, frame_area),
        "stringer_area_m2": min(max(0.0, opaque - min(opaque, frame_area)), stringer_area),
        "rib_area_m2": rib_area,
        "net_skin_area_m2": net_skin,
    }


def shared_boundary_frames(model: ParametricCabinModel) -> set[str]:
    """Return frame IDs shared by at least two segments."""
    counts: dict[str, int] = {}
    for segment in model.segments:
        counts[segment.start_frame_id] = counts.get(segment.start_frame_id, 0) + 1
        counts[segment.end_frame_id] = counts.get(segment.end_frame_id, 0) + 1
    return {frame_id for frame_id, count in counts.items() if count > 1}


def unique_stringer_frame_ids(model: ParametricCabinModel) -> set[str]:
    """Return frame IDs counted once for stringer and fin calculations."""
    result: set[str] = set()
    for run in model.stringer_runs:
        result.add(run.start_frame_id)
        result.add(run.end_frame_id)
    return result


def resolve_model_geometry(model: ParametricCabinModel) -> ParametricCabinModel:
    """Return a copy with cumulative frame stations resolved."""
    return model.with_frames(resolve_frame_stations(model.frames))


def segment_lengths(model: ParametricCabinModel) -> dict[str, float]:
    """Return all segment lengths keyed by segment ID."""
    resolved = resolve_model_geometry(model)
    lookup = {frame.id: frame for frame in resolved.frames}
    return {segment.id: segment_length_m(segment, lookup) for segment in resolved.segments}
