"""UUID-preserving frame insertion and deletion transactions with numeric renumbering."""

from __future__ import annotations

import re
from copy import deepcopy
from typing import Any, Sequence
from uuid import uuid4

from ....project_io import InputError
from ....workbench.contracts import Row
from .resolver import resolve_vnext_model
from .schema import finite, normalize_vnext_model

_LABEL_RE = re.compile(r"^(\d+)([A-Za-z]*)$")
_INTERPOLATED_REQUIRED = ("height_m", "thickness_m", "root_width_m", "perimeter_m", "perimeter_factor")
_INTERPOLATED_OPTIONAL = ("section_width_m", "section_height_m", "z_center_m")
_ENVELOPE_REF_KEYS = (
    "frame_id", "fwd_frame_id", "aft_frame_id", "start_frame_id", "end_frame_id",
    "root_frame_id", "tip_frame_id", "attach_frame_id", "spar_fwd_frame_id", "spar_aft_frame_id",
)
_INSERT_MODES = ("shift_renumber", "local_subdivide")
_SECTION_MODES = ("interpolate", "copy_prev")
_RENUMBER_POLICIES = ("shift_following_numeric", "keep_labels", "suffix_legacy")
_SCALE_AREA_MODES = ("geometry_only", "proportional")


def _coverage_fraction(bounds: Row) -> float:
    """Return the circumferential coverage fraction for a segment bounds dict."""
    coverage = bounds.get("coverage", "full")
    if coverage == "full":
        return 1.0
    if coverage in ("left", "right"):
        return 0.5
    frac = bounds.get("sector_fraction")
    return float(frac) if finite(frac) and frac > 0 else 1.0


def _effective_spacing(frame: Row) -> float | None:
    """Return a frame's nominal forward spacing, falling back to interpolated segment spacing."""
    spacing = frame.get("spacing_to_next_m")
    if finite(spacing) and spacing > 0:
        return float(spacing)
    if frame.get("spacing_source") == "segment_length":
        interp = frame.get("interpolated_spacing_m")
        if finite(interp) and interp > 0:
            return float(interp)
    return None


def _shift_label(label: str, delta: int) -> str:
    """Shift leading numeric frame label (including letter suffixes like 5a) by delta."""
    match = _LABEL_RE.match(label.strip()) if isinstance(label, str) else None
    if not match:
        return label
    number = int(match.group(1))
    suffix = match.group(2)
    shifted = number + delta
    if shifted < 0:
        return label
    return f"{shifted}{suffix}"


def _new_labels(prev_label: str, count: int, policy: str) -> list[str]:
    """Generate labels for newly inserted frames according to the selected policy."""
    if policy == "shift_following_numeric":
        match = _LABEL_RE.match(prev_label.strip()) if isinstance(prev_label, str) else None
        if match:
            base = int(match.group(1))
            return [str(base + k) for k in range(1, count + 1)]
        return [f"{prev_label}-{k}" for k in range(1, count + 1)]
    if policy == "suffix_legacy":
        return [f"{prev_label}{chr(96 + k)}" if k <= 26 else f"{prev_label}-{k}" for k in range(1, count + 1)]
    return [f"{prev_label}-{k}" for k in range(1, count + 1)]


def _collect_envelope_refs(node: Any, path: str, target_ids: set[str], hits: list[str]) -> None:
    """Recursively gather frame reference hits inside model.airframe_envelope."""
    if isinstance(node, dict):
        for key, value in node.items():
            sub_path = f"{path}.{key}"
            if key in _ENVELOPE_REF_KEYS and isinstance(value, str) and value in target_ids:
                hits.append(f"{sub_path} -> {value}")
            else:
                _collect_envelope_refs(value, sub_path, target_ids, hits)
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            _collect_envelope_refs(item, f"{path}[{idx}]", target_ids, hits)


def _find_frame_references(model: Row, target_ids: set[str]) -> list[str]:
    """Return human-readable foreign-key paths referencing any frame ID in target_ids."""
    hits: list[str] = []
    for i, seg in enumerate(model.get("segments", [])):
        bounds = seg.get("bounds") if isinstance(seg, dict) else None
        if isinstance(bounds, dict):
            for key in ("start_frame_id", "end_frame_id"):
                val = bounds.get(key)
                if isinstance(val, str) and val in target_ids:
                    hits.append(f"model.segments[{i}].bounds.{key} -> {val}")
    for i, part in enumerate(model.get("partitions", [])):
        val = part.get("frame_id") if isinstance(part, dict) else None
        if isinstance(val, str) and val in target_ids:
            hits.append(f"model.partitions[{i}].frame_id -> {val}")
    for i, station in enumerate(model.get("stringer_stations", [])):
        if isinstance(station, dict):
            for key in ("start_frame_id", "end_frame_id"):
                val = station.get(key)
                if isinstance(val, str) and val in target_ids:
                    hits.append(f"model.stringer_stations[{i}].{key} -> {val}")
    env = model.get("airframe_envelope")
    if env is not None:
        _collect_envelope_refs(env, "model.airframe_envelope", target_ids, hits)
    return hits


def _build_inserted_frame(
    prev: Row,
    nxt: Row | None,
    *,
    t: float,
    label: str,
    spacing_to_next_m: float | None,
    section_mode: str,
    existing_ids: set[str],
    has_station_role: bool,
) -> Row:
    """Create a single new frame station without modifying any existing frame UUID."""
    uid = f"frame-{uuid4().hex[:12]}"
    while uid in existing_ids:
        uid = f"frame-{uuid4().hex[:12]}"
    existing_ids.add(uid)

    frame: Row = {
        "id": uid,
        "label": label,
        "order": 0,
        "spacing_to_next_m": spacing_to_next_m,
        "material_id": prev.get("material_id", "aluminium"),
    }
    interpolate = section_mode == "interpolate" and nxt is not None
    for key in _INTERPOLATED_REQUIRED:
        pv = prev.get(key)
        nv = nxt.get(key) if nxt is not None else None
        if key == "perimeter_m" and pv is None and prev.get("perimeter_mode") == "segment_equivalent":
            frame[key] = None
            frame["perimeter_mode"] = "segment_equivalent"
        elif interpolate and finite(pv) and finite(nv):
            frame[key] = float(pv) + t * (float(nv) - float(pv))
        else:
            frame[key] = deepcopy(pv)
    for key in _INTERPOLATED_OPTIONAL:
        pv = prev.get(key)
        nv = nxt.get(key) if nxt is not None else None
        if interpolate and finite(pv) and finite(nv):
            frame[key] = float(pv) + t * (float(nv) - float(pv))
        elif pv is not None:
            frame[key] = deepcopy(pv)
    if prev.get("spacing_source") == "segment_length":
        frame["spacing_source"] = "segment_length"
        frame["interpolated_spacing_m"] = spacing_to_next_m
    if has_station_role or prev.get("station_role") is not None:
        frame["station_role"] = "interpolated"
    return frame


def insert_frames_and_renumber(
    model: Row,
    after_frame_id: str,
    count: int,
    *,
    spacing_m: float | None = None,
    mode: str = "shift_renumber",
    section_mode: str = "interpolate",
    renumber_policy: str = "shift_following_numeric",
    scale_area: str = "geometry_only",
) -> tuple[Row, Row]:
    """Insert frames after a station UUID, preserving existing IDs and shifting numeric labels.

    Args:
        model: Editable vnext-1 aircraft model dictionary.
        after_frame_id: UUID of the existing frame after which to insert.
        count: Number of frames to insert (strict positive integer).
        spacing_m: Optional spacing per inserted bay (m) for ``shift_renumber``.
        mode: ``"shift_renumber"`` (extends fuselage length) or ``"local_subdivide"``.
        section_mode: ``"interpolate"`` (linear between neighbors) or ``"copy_prev"``.
        renumber_policy: ``"shift_following_numeric"``, ``"keep_labels"``, or ``"suffix_legacy"``.
        scale_area: ``"geometry_only"`` (default, warns on explicit area) or ``"proportional"``.

    Returns:
        Tuple of ``(updated_model, summary)`` where ``summary`` records inserted IDs,
        renumbered labels, length change, affected segments, warnings, and validation state.
    """
    updated = normalize_vnext_model(model)
    if not isinstance(after_frame_id, str) or not after_frame_id.strip():
        raise InputError("请指定插入位置的隔框 ID")
    if type(count) is not int or count < 1:
        raise InputError("插框数量必须为正整数")
    if mode not in _INSERT_MODES:
        raise InputError(f"不支持的插框模式：{mode!r}")
    if section_mode not in _SECTION_MODES:
        raise InputError(f"不支持的截面插值模式：{section_mode!r}")
    if renumber_policy not in _RENUMBER_POLICIES:
        raise InputError(f"不支持的重编号策略：{renumber_policy!r}")
    if scale_area not in _SCALE_AREA_MODES:
        raise InputError(f"不支持的面积联动模式：{scale_area!r}")

    old_report = resolve_vnext_model(updated)
    frames = sorted(deepcopy(updated["frame_stations"]), key=lambda f: f.get("order", 0))
    if not frames:
        raise InputError("模型不包含任何隔框")
    id_to_idx = {f["id"]: i for i, f in enumerate(frames)}
    if after_frame_id not in id_to_idx:
        raise InputError(f"未找到指定隔框：{after_frame_id}")

    idx = id_to_idx[after_frame_id]
    prev = frames[idx]
    nxt = frames[idx + 1] if idx + 1 < len(frames) else None
    prev_spacing = _effective_spacing(prev)
    existing_ids = set(id_to_idx)
    has_station_role = any(f.get("station_role") is not None for f in frames)

    warnings: list[str] = []
    delta_length_m = 0.0
    inserted_spacing_list: list[float | None]

    if mode == "shift_renumber":
        if spacing_m is not None:
            if not finite(spacing_m) or spacing_m <= 0:
                raise InputError("插框间距必须为正有限数值")
            step_spacing = float(spacing_m)
        elif prev_spacing is not None:
            step_spacing = prev_spacing
        else:
            raise InputError("无法自动推断插框间距，请显式指定 spacing_m")
        delta_length_m = count * step_spacing
        if nxt is None:
            tail_val = 0.0 if prev.get("spacing_to_next_m") == 0 else None
            prev["spacing_to_next_m"] = step_spacing
            if prev.get("spacing_source") == "segment_length":
                prev["interpolated_spacing_m"] = step_spacing
            inserted_spacing_list = [step_spacing] * (count - 1) + [tail_val]
        else:
            # Keep prev->new_1 equal to the original bay spacing so total length increases by exactly count * step_spacing.
            inserted_spacing_list = [step_spacing] * count
    else:
        if nxt is None:
            raise InputError("局部细分模式不能在最后一框之后插入")
        if prev_spacing is None:
            raise InputError("目标区间缺少有效正间距，无法执行局部细分")
        sub_spacing = prev_spacing / (count + 1)
        prev["spacing_to_next_m"] = sub_spacing
        if prev.get("spacing_source") == "segment_length":
            prev["interpolated_spacing_m"] = sub_spacing
        inserted_spacing_list = [sub_spacing] * count

    labels = _new_labels(str(prev.get("label", prev["id"])), count, renumber_policy)
    new_frames = [
        _build_inserted_frame(
            prev, nxt,
            t=(k + 1) / (count + 1),
            label=labels[k],
            spacing_to_next_m=inserted_spacing_list[k],
            section_mode=section_mode,
            existing_ids=existing_ids,
            has_station_role=has_station_role,
        )
        for k in range(count)
    ]

    renumbered: list[Row] = []
    if renumber_policy == "shift_following_numeric":
        for f in frames[idx + 1:]:
            old_label = str(f.get("label", f["id"]))
            new_label = _shift_label(old_label, count)
            if new_label != old_label:
                f["label"] = new_label
                renumbered.append({"frame_id": f["id"], "old_label": old_label, "new_label": new_label})

    base_order = frames[0].get("order", 0) if type(frames[0].get("order")) is int else 0
    combined = frames[:idx + 1] + new_frames + frames[idx + 1:]
    for i, f in enumerate(combined):
        f["order"] = base_order + i
    updated["frame_stations"] = combined

    # Update cross-span segments (stringers and optional proportional skin area).
    affected_segment_ids: list[str] = []
    for seg in updated.get("segments", []):
        bounds = seg.get("bounds") if isinstance(seg, dict) else None
        if not isinstance(bounds, dict):
            continue
        s_id, e_id = bounds.get("start_frame_id"), bounds.get("end_frame_id")
        if s_id not in id_to_idx or e_id not in id_to_idx:
            continue
        if not (id_to_idx[s_id] <= idx < id_to_idx[e_id]):
            continue
        affected_segment_ids.append(seg["id"])
        for stringer in seg.get("stringers", []):
            s_count = int(stringer.get("count", 1)) if type(stringer.get("count")) is int else 1
            if stringer.get("crossings") is not None and type(stringer.get("crossings")) is int:
                stringer["crossings"] = stringer["crossings"] + s_count * count
            if mode == "shift_renumber" and stringer.get("total_length_m") is not None and finite(stringer.get("total_length_m")):
                stringer["total_length_m"] = float(stringer["total_length_m"]) + s_count * delta_length_m
        skin_area = seg.get("skin_area")
        if mode == "shift_renumber" and isinstance(skin_area, dict):
            basis = skin_area.get("basis")
            if basis in ("opaque_given", "gross_given"):
                if scale_area == "proportional" and finite(skin_area.get("value_m2")):
                    perims = [float(f["perimeter_m"]) for f in new_frames if finite(f.get("perimeter_m"))]
                    avg_p = sum(perims) / len(perims) if perims else (
                        float(prev["perimeter_m"]) if finite(prev.get("perimeter_m")) else 0.0
                    )
                    delta_area = avg_p * delta_length_m * _coverage_fraction(bounds)
                    skin_area["value_m2"] = float(skin_area["value_m2"]) + delta_area
                else:
                    warnings.append(
                        f"舱段 {seg.get('name', seg['id'])} 使用显式给定面积（{basis}），插框后未自动缩放面积，请手动核对。"
                    )

    updated["revision"] = int(updated.get("revision", 1)) + 1
    new_report = resolve_vnext_model(updated)
    summary: Row = {
        "operation": "insert",
        "after_frame_id": after_frame_id,
        "mode": mode,
        "section_mode": section_mode,
        "renumber_policy": renumber_policy,
        "scale_area": scale_area,
        "inserted_frame_ids": [f["id"] for f in new_frames],
        "inserted_labels": [f["label"] for f in new_frames],
        "renumbered": renumbered,
        "delta_length_m": delta_length_m,
        "old_length_m": old_report["resolved"].get("length_m", 0.0),
        "new_length_m": new_report["resolved"].get("length_m", 0.0),
        "affected_segment_ids": affected_segment_ids,
        "warnings": warnings,
        "revision": updated["revision"],
        "valid": new_report["valid"],
        "diagnostics": new_report["diagnostics"],
    }
    return updated, summary


def delete_frames_and_renumber(
    model: Row,
    frame_ids: Sequence[str],
    *,
    merge_spacing: bool = True,
    renumber_policy: str = "shift_following_numeric",
) -> tuple[Row, Row]:
    """Delete unreferenced frames, optionally merge spacing, and reverse-shift numeric labels.

    Args:
        model: Editable vnext-1 aircraft model dictionary.
        frame_ids: Sequence of frame UUIDs to delete.
        merge_spacing: When True (default), merge deleted bay spacing into predecessor to preserve length.
        renumber_policy: ``"shift_following_numeric"`` (default) or ``"keep_labels"``.

    Returns:
        Tuple of ``(updated_model, summary)``.

    Raises:
        InputError: If fewer than 2 frames would remain, IDs are invalid, or any frame is referenced.
    """
    updated = normalize_vnext_model(model)
    if renumber_policy not in _RENUMBER_POLICIES:
        raise InputError(f"不支持的重编号策略：{renumber_policy!r}")
    if not isinstance(frame_ids, (list, tuple, set)) or not frame_ids:
        raise InputError("请指定要删除的隔框 ID 列表")

    ordered_ids: list[str] = []
    seen: set[str] = set()
    for fid in frame_ids:
        if not isinstance(fid, str) or not fid.strip():
            raise InputError("待删除的隔框 ID 无效")
        if fid not in seen:
            ordered_ids.append(fid)
            seen.add(fid)

    old_report = resolve_vnext_model(updated)
    frames = sorted(deepcopy(updated["frame_stations"]), key=lambda f: f.get("order", 0))
    id_to_idx = {f["id"]: i for i, f in enumerate(frames)}
    missing = [fid for fid in ordered_ids if fid not in id_to_idx]
    if missing:
        raise InputError(f"未找到以下隔框：{', '.join(missing)}")
    if len(frames) - len(seen) < 2:
        raise InputError("删除后至少需要保留两道隔框")

    refs = _find_frame_references(updated, seen)
    if refs:
        raise InputError("无法删除被结构引用的隔框：" + "；".join(refs))

    deleted_indices = sorted(id_to_idx[fid] for fid in ordered_ids)
    deleted_labels = [str(frames[i].get("label", frames[i]["id"])) for i in deleted_indices]
    affected_segment_ids: list[str] = []
    warnings: list[str] = []

    # Update cross-span stringers before removing frames so indices match original frame list.
    for seg in updated.get("segments", []):
        bounds = seg.get("bounds") if isinstance(seg, dict) else None
        if not isinstance(bounds, dict):
            continue
        s_id, e_id = bounds.get("start_frame_id"), bounds.get("end_frame_id")
        if s_id not in id_to_idx or e_id not in id_to_idx:
            continue
        s_idx, e_idx = id_to_idx[s_id], id_to_idx[e_id]
        enclosed = [d for d in deleted_indices if s_idx < d < e_idx]
        if not enclosed:
            continue
        affected_segment_ids.append(seg["id"])
        removed_len = sum(_effective_spacing(frames[d]) or 0.0 for d in enclosed)
        for stringer in seg.get("stringers", []):
            s_count = int(stringer.get("count", 1)) if type(stringer.get("count")) is int else 1
            if stringer.get("crossings") is not None and type(stringer.get("crossings")) is int:
                stringer["crossings"] = max(0, stringer["crossings"] - s_count * len(enclosed))
            if not merge_spacing and stringer.get("total_length_m") is not None and finite(stringer.get("total_length_m")):
                stringer["total_length_m"] = max(0.0, float(stringer["total_length_m"]) - s_count * removed_len)

    # Synchronize optional UI frame_groups against pre-deletion ordered frames.
    raw_groups = updated.get("frame_groups")
    if isinstance(raw_groups, list) and raw_groups:
        next_groups: list[Row] = []
        for grp in raw_groups:
            if not isinstance(grp, dict):
                continue
            s_idx = id_to_idx.get(grp.get("start_frame_id"))
            e_idx = id_to_idx.get(grp.get("end_frame_id"))
            if s_idx is None or e_idx is None:
                continue
            lo, hi = (s_idx, e_idx) if s_idx <= e_idx else (e_idx, s_idx)
            surviving = [frames[k]["id"] for k in range(lo, hi + 1) if frames[k]["id"] not in seen]
            if surviving:
                next_groups.append({
                    **grp,
                    "start_frame_id": surviving[0],
                    "end_frame_id": surviving[-1],
                })
        updated["frame_groups"] = next_groups

    # Remove from highest index downward so predecessor spacing merging handles consecutive deletes cleanly.
    for d_idx in reversed(deleted_indices):
        removed = frames.pop(d_idx)
        del_spacing = _effective_spacing(removed) or 0.0
        if merge_spacing and d_idx > 0 and d_idx <= len(frames):
            if d_idx < len(frames):
                prev = frames[d_idx - 1]
                prev_s = _effective_spacing(prev) or 0.0
                prev["spacing_to_next_m"] = prev_s + del_spacing
                if prev.get("spacing_source") == "segment_length":
                    prev["interpolated_spacing_m"] = prev_s + del_spacing
            else:
                frames[d_idx - 1]["spacing_to_next_m"] = 0.0 if removed.get("spacing_to_next_m") == 0 else None
        elif merge_spacing and d_idx == 0 and finite(updated.get("reference_datum_m")):
            updated["reference_datum_m"] = float(updated["reference_datum_m"]) + del_spacing

    # Reverse-renumber surviving frames based on how many deleted frames preceded each.
    renumbered: list[Row] = []
    if renumber_policy == "shift_following_numeric":
        for f in frames:
            orig_i = id_to_idx[f["id"]]
            shift = sum(1 for d in deleted_indices if d < orig_i)
            if shift:
                old_label = str(f.get("label", f["id"]))
                new_label = _shift_label(old_label, -shift)
                if new_label != old_label:
                    f["label"] = new_label
                    renumbered.append({"frame_id": f["id"], "old_label": old_label, "new_label": new_label})

    base_order = frames[0].get("order", 0) if type(frames[0].get("order")) is int else 0
    for i, f in enumerate(frames):
        f["order"] = base_order + i
    updated["frame_stations"] = frames
    updated["revision"] = int(updated.get("revision", 1)) + 1
    new_report = resolve_vnext_model(updated)
    old_len = old_report["resolved"].get("length_m", 0.0)
    new_len = new_report["resolved"].get("length_m", 0.0)
    summary: Row = {
        "operation": "delete",
        "deleted_frame_ids": ordered_ids,
        "deleted_labels": deleted_labels,
        "merge_spacing": merge_spacing,
        "renumber_policy": renumber_policy,
        "renumbered": renumbered,
        "old_length_m": old_len,
        "new_length_m": new_len,
        "delta_length_m": new_len - old_len,
        "affected_segment_ids": affected_segment_ids,
        "warnings": warnings,
        "revision": updated["revision"],
        "valid": new_report["valid"],
        "diagnostics": new_report["diagnostics"],
    }
    return updated, summary
