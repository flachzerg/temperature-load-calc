"""Headless Blender 4.5 worker script: build airframe bmesh from IR and export assets.

Usage:
    blender --background --factory-startup --python _blender_worker.py -- ir.json out_dir opts.json
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any

import bmesh  # type: ignore[import-not-found]
import bpy  # type: ignore[import-not-found]
from mathutils import Vector  # type: ignore[import-not-found]


def _clear_scene() -> None:
    """Remove all default objects, meshes, materials, and cameras."""
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _create_material(name: str, rgba: tuple[float, float, float, float], metallic: float = 0.0, roughness: float = 0.5) -> Any:
    """Create a simple Principled BSDF material with viewport color for Workbench & glTF."""
    mat = bpy.data.materials.new(name=name)
    mat.diffuse_color = rgba
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf is not None:
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
    return mat


def _link_mesh(name: str, bm: Any, mat: Any, collection: Any, *, color: tuple[float, float, float, float]) -> Any:
    """Convert a bmesh into a linked Blender Mesh object with recalculated normals."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.color = color
    if mat is not None:
        obj.data.materials.append(mat)
    collection.objects.link(obj)
    return obj


def _build_loft_shell(shell: dict[str, Any], mat: Any, collection: Any, *, half_cut: bool = False) -> Any | None:
    """Loft a closed (or longitudinal half-section) shell surface across IR station rings."""
    rings = shell.get("rings") or []
    if len(rings) < 2 or not rings[0]:
        return None
    bm = bmesh.new()
    verts_per_ring = len(rings[0])
    vert_rings: list[list[Any]] = []

    if half_cut:
        # Keep starboard half (y >= 0, contiguous crown -> starboard -> belly) so viewing from port (-Y) opens the cabin.
        half_n = verts_per_ring // 2
        indices = list(range(half_n + 1))
        for ring in rings:
            vr = [bm.verts.new((float(ring[i][0]), float(ring[i][1]), float(ring[i][2]))) for i in indices if i < len(ring)]
            vert_rings.append(vr)
        n_seg = len(vert_rings[0])
        for r_idx in range(len(vert_rings) - 1):
            a, b = vert_rings[r_idx], vert_rings[r_idx + 1]
            for j in range(n_seg - 1):
                try:
                    bm.faces.new((a[j], b[j], b[j + 1], a[j + 1]))
                except ValueError:
                    pass
    else:
        for ring in rings:
            vr = [bm.verts.new((float(pt[0]), float(pt[1]), float(pt[2]))) for pt in ring]
            vert_rings.append(vr)
        for r_idx in range(len(vert_rings) - 1):
            a, b = vert_rings[r_idx], vert_rings[r_idx + 1]
            n_seg = min(len(a), len(b))
            for j in range(n_seg):
                jn = (j + 1) % n_seg
                try:
                    bm.faces.new((a[j], b[j], b[jn], a[jn]))
                except ValueError:
                    pass
        # Cap ends for non-pressurized cones/shells so glTF is watertight.
        if not shell.get("pressurized", True):
            for end_ring in (vert_rings[0], list(reversed(vert_rings[-1]))):
                try:
                    bm.faces.new(end_ring)
                except ValueError:
                    pass

    color = (0.85, 0.88, 0.92, 1.0) if shell.get("pressurized", True) else (0.72, 0.77, 0.82, 1.0)
    return _link_mesh(str(shell.get("id", "shell")), bm, mat, collection, color=color)


def _build_frame_ring(station: dict[str, Any], mat: Any, collection: Any, *, half_cut: bool = False) -> Any | None:
    """Create a solid rib annulus for a frame station."""
    outer = station.get("profile_ring") or []
    inner = station.get("inner_ring") or []
    if len(outer) < 6 or len(outer) != len(inner):
        return None
    half_t = max(0.008, float(station.get("rib_thickness_m", 0.003)) * 2.5)
    bm = bmesh.new()
    n = len(outer)
    selected = list(range(n // 2 + 1)) if half_cut else list(range(n))
    fwd_o = [bm.verts.new((float(outer[i][0]) - half_t, float(outer[i][1]), float(outer[i][2]))) for i in selected]
    fwd_i = [bm.verts.new((float(inner[i][0]) - half_t, float(inner[i][1]), float(inner[i][2]))) for i in selected]
    aft_o = [bm.verts.new((float(outer[i][0]) + half_t, float(outer[i][1]), float(outer[i][2]))) for i in selected]
    aft_i = [bm.verts.new((float(inner[i][0]) + half_t, float(inner[i][1]), float(inner[i][2]))) for i in selected]

    m = len(selected)
    limit = m - 1 if half_cut else m
    for j in range(limit):
        jn = (j + 1) % m
        for quad in (
            (fwd_o[j], fwd_o[jn], fwd_i[jn], fwd_i[j]),
            (aft_i[j], aft_i[jn], aft_o[jn], aft_o[j]),
            (fwd_o[j], aft_o[j], aft_o[jn], fwd_o[jn]),
            (aft_i[j], fwd_i[j], fwd_i[jn], aft_i[jn]),
        ):
            try:
                bm.faces.new(quad)
            except ValueError:
                pass
    return _link_mesh(f"frame_{station['id']}", bm, mat, collection, color=(0.32, 0.39, 0.48, 1.0))


def _build_bulkhead(bh: dict[str, Any], mat: Any, collection: Any) -> Any | None:
    """Create a pressure dome or flat interzone bulkhead mesh."""
    ring = bh.get("ring") or []
    if len(ring) < 6:
        return None
    bm = bmesh.new()
    verts = [bm.verts.new((float(pt[0]), float(pt[1]), float(pt[2]))) for pt in ring]
    dome_depth = float(bh.get("dome_depth_m") or 0.0)
    center = bm.verts.new((float(bh["x_m"]) + dome_depth, 0.0, float(bh["z_center_m"])))
    for i in range(len(verts)):
        inext = (i + 1) % len(verts)
        try:
            bm.faces.new((verts[i], verts[inext], center))
        except ValueError:
            pass
    return _link_mesh(f"bulkhead_{bh['id']}", bm, mat, collection, color=(0.06, 0.46, 0.43, 1.0))


def _build_box(name: str, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, mat: Any, collection: Any, color: tuple[float, float, float, float]) -> Any:
    """Create an axis-aligned rectangular solid."""
    bm = bmesh.new()
    corners = [
        bm.verts.new((x0, y0, z0)), bm.verts.new((x1, y0, z0)),
        bm.verts.new((x1, y1, z0)), bm.verts.new((x0, y1, z0)),
        bm.verts.new((x0, y0, z1)), bm.verts.new((x1, y0, z1)),
        bm.verts.new((x1, y1, z1)), bm.verts.new((x0, y1, z1)),
    ]
    for q in (
        (0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4),
        (2, 3, 7, 6), (0, 4, 7, 3), (1, 2, 6, 5),
    ):
        bm.faces.new([corners[i] for i in q])
    return _link_mesh(name, bm, mat, collection, color=color)


def _build_extruded_quad(name: str, quad_3d: list[list[float]], thickness_vec: tuple[float, float, float], mat: Any, collection: Any, color: tuple[float, float, float, float]) -> Any | None:
    """Extrude a 3D quad panel into a solid tail surface."""
    if len(quad_3d) != 4:
        return None
    bm = bmesh.new()
    tx, ty, tz = thickness_vec
    front = [bm.verts.new((float(p[0]) + tx * 0.5, float(p[1]) + ty * 0.5, float(p[2]) + tz * 0.5)) for p in quad_3d]
    back = [bm.verts.new((float(p[0]) - tx * 0.5, float(p[1]) - ty * 0.5, float(p[2]) - tz * 0.5)) for p in quad_3d]
    bm.faces.new(front)
    bm.faces.new(list(reversed(back)))
    for i in range(4):
        jn = (i + 1) % 4
        bm.faces.new((front[i], back[i], back[jn], front[jn]))
    return _link_mesh(name, bm, mat, collection, color=color)


def _build_wing_box(wing: dict[str, Any], mat: Any, collection: Any) -> Any | None:
    """Extrude the supercritical wing-box airfoil across the carry-through width."""
    profile = wing.get("airfoil_xz") or []
    if len(profile) < 4:
        return None
    hw = float(wing.get("half_width_m") or 1.2)
    bm = bmesh.new()
    left = [bm.verts.new((float(p[0]), -hw, float(p[1]))) for p in profile]
    right = [bm.verts.new((float(p[0]), hw, float(p[1]))) for p in profile]
    bm.faces.new(left)
    bm.faces.new(list(reversed(right)))
    n = len(profile)
    for i in range(n):
        inext = (i + 1) % n
        try:
            bm.faces.new((left[i], right[i], right[inext], left[inext]))
        except ValueError:
            pass
    return _link_mesh("wing_box", bm, mat, collection, color=(0.14, 0.36, 0.68, 1.0))


def _select_section_station(ir: dict[str, Any], frame_id: str | None) -> dict[str, Any] | None:
    """Return the station matching ``frame_id``, or the middle station when omitted."""
    stations = ir.get("stations") or []
    if not stations:
        return None
    if frame_id is not None:
        key = str(frame_id)
        found = next((s for s in stations if str(s.get("id")) == key), None)
        if found is not None:
            return found
    return stations[len(stations) // 2]


def _build_section_slice_scene(
    ir: dict[str, Any],
    target: dict[str, Any],
    col: Any,
    mats: dict[str, Any],
    *,
    half_cut: bool = False,
) -> None:
    """Build a dedicated cross-section slice centered at ``target['x_m']``."""
    x_st = float(target["x_m"])
    slice_half = 0.08
    outer = target.get("profile_ring") or []
    if len(outer) >= 6:
        ring_fwd = [[x_st - slice_half, float(p[1]), float(p[2])] for p in outer]
        ring_aft = [[x_st + slice_half, float(p[1]), float(p[2])] for p in outer]
        _build_loft_shell(
            {"id": f"slice_skin_{target['id']}", "pressurized": bool(target.get("pressurized", True)), "rings": [ring_fwd, ring_aft]},
            mats["shell"], col, half_cut=half_cut,
        )
    _build_frame_ring(target, mats["frame"], col, half_cut=half_cut)

    comps = ir.get("components") or {}
    # Floor bar spanning this station.
    for fl in comps.get("floors") or []:
        if float(fl["x_start_m"]) - 1e-6 <= x_st <= float(fl["x_end_m"]) + 1e-6:
            hw = float(fl.get("half_width_m") or 0.9)
            z = float(fl.get("z_m") or -0.3)
            _build_box(
                f"section_floor_{fl['id']}",
                x_st - slice_half, x_st + slice_half,
                0.0 if half_cut else -hw, hw,
                z - 0.04, z + 0.025,
                mats["floor"], col, (0.72, 0.42, 0.08, 1.0),
            )

    # Wing-box cross-section if active and spanning this station.
    wing = comps.get("wing_box") or {}
    if wing.get("active") and float(wing["x_start_m"]) - 1e-6 <= x_st <= float(wing["x_end_m"]) + 1e-6:
        hw = float(wing.get("half_width_m") or 1.2)
        zb = float(wing.get("z_bottom_m") or -0.8)
        zt = float(wing.get("z_top_m") or -0.3)
        _build_box(
            "section_wing_box",
            x_st - slice_half, x_st + slice_half,
            0.0 if half_cut else -hw, hw,
            min(zb, zt), max(zb, zt),
            mats["wing"], col, (0.14, 0.36, 0.68, 1.0),
        )

    # Windows located in the owning bay near this station.
    matching_seg = None
    for sh in ir.get("loft_shells") or []:
        if sh.get("segment_id") and float(sh["x_start_m"]) - 1e-6 <= x_st <= float(sh["x_end_m"]) + 1e-6:
            matching_seg = sh["segment_id"]
            break
    for win in comps.get("windows") or []:
        pos = win.get("position") or []
        if len(pos) != 3:
            continue
        near_x = abs(float(pos[0]) - x_st) <= 0.85
        in_seg = matching_seg is not None and win.get("segment_id") == matching_seg
        if not (near_x or in_seg):
            continue
        wy, wz = float(pos[1]), float(pos[2])
        wh = float(win.get("height_m") or 0.3)
        _build_box(
            f"section_win_{win['id']}",
            x_st - slice_half * 1.15, x_st + slice_half * 1.15,
            wy - 0.04, wy + 0.04,
            wz - wh * 0.5, wz + wh * 0.5,
            mats["wing"], col, (0.20, 0.55, 0.90, 1.0),
        )


def _setup_camera(ir: dict[str, Any], view: str, width: int, height: int, *, section_station: dict[str, Any] | None = None) -> Any:
    """Create and aim an orthographic camera framing the entire airframe or section slice."""
    bounds = ir["bounds"]
    emp = (ir.get("components") or {}).get("empennage") or {}
    vt = emp.get("vertical_tail") or {}
    xmin, ymin, zmin = (float(v) for v in bounds["min"])
    xmax, ymax, zmax = (float(v) for v in bounds["max"])
    zmax = max(zmax, float(vt.get("z_tip_m", zmax)))

    center = Vector(((xmin + xmax) * 0.5, (ymin + ymax) * 0.5, (zmin + zmax) * 0.5))
    span_x = max(1.0, xmax - xmin)
    span_y = max(1.0, ymax - ymin)
    span_z = max(1.0, zmax - zmin)
    dist = max(span_x, span_y, span_z) * 2.5

    cam_data = bpy.data.cameras.new("BlueprintCam")
    cam_data.type = "ORTHO"
    cam_data.clip_start = 0.05
    cam_data.clip_end = dist * 6.0
    cam_obj = bpy.data.objects.new("BlueprintCam", cam_data)
    bpy.context.scene.collection.objects.link(cam_obj)

    aspect = width / max(1, height)
    if view == "section":
        if section_station is not None:
            sx = float(section_station["x_m"])
            zc = float(section_station.get("z_center_m", 0.0))
            sw = max(0.5, float(section_station.get("width_m", span_y)))
            sh = max(0.5, float(section_station.get("height_m", span_z)))
            center = Vector((sx, 0.0, zc))
            dist = max(sw, sh) * 2.5
            cam_obj.location = Vector((sx - dist, 0.0, zc))
            ortho_w = max(sw * 1.45, sh * aspect * 1.45)
        else:
            cam_obj.location = Vector((xmin - dist, center.y, center.z))
            ortho_w = max(span_y * 1.35, span_z * aspect * 1.35)
    elif view == "iso":
        # Front-port-above 3/4 view: nose left-front, open starboard half visible inside.
        cam_obj.location = center + Vector((-dist * 0.58, -dist * 0.96, dist * 0.42))
        ortho_w = max(span_x * 1.15, span_z * aspect * 1.65)
    else:  # side elevation looking from port (-Y) so nose (-X) is on the left and tail (+X) is on the right
        cam_obj.location = Vector((center.x, -dist, center.z))
        ortho_w = max(span_x * 1.12, span_z * aspect * 1.32)

    cam_data.ortho_scale = ortho_w
    direction = center - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam_obj
    return cam_obj


def _configure_render(scene: Any, style: str, width: int, height: int) -> None:
    """Configure Blender 4.5 Workbench render with crisp Freestyle outlines for blueprints."""
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "OBJECT"
    scene.display.shading.show_cavity = True
    scene.display.shading.show_object_outline = True
    scene.display.shading.object_outline_color = (0.12, 0.16, 0.22)
    scene.display.shading.background_type = "WORLD"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.world = bpy.data.worlds.new("BlueprintWorld")
    if style == "blueprint":
        scene.world.color = (0.985, 0.99, 0.995)
        scene.render.use_freestyle = True
        vl = bpy.context.view_layer
        vl.use_freestyle = True
        fs = vl.freestyle_settings
        if not fs.linesets:
            fs.linesets.new("BlueprintLines")
        ls = fs.linesets[0]
        ls.select_silhouette = True
        ls.select_border = True
        ls.select_crease = True
        if ls.linestyle is not None:
            ls.linestyle.color = (0.08, 0.12, 0.18)
            ls.linestyle.thickness = 1.25
    else:  # cutaway
        scene.world.color = (0.96, 0.97, 0.985)
        scene.render.use_freestyle = False


def _create_materials() -> dict[str, Any]:
    """Create the shared Principled BSDF materials used for full and slice scenes."""
    return {
        "shell": _create_material("SkinShell", (0.86, 0.89, 0.93, 1.0), metallic=0.35, roughness=0.4),
        "nonpress": _create_material("NonPressurized", (0.72, 0.77, 0.82, 1.0), metallic=0.2, roughness=0.55),
        "frame": _create_material("FrameRib", (0.30, 0.37, 0.45, 1.0), metallic=0.6, roughness=0.35),
        "bh": _create_material("Bulkhead", (0.06, 0.46, 0.43, 1.0), metallic=0.45, roughness=0.4),
        "floor": _create_material("FloorDeck", (0.72, 0.42, 0.08, 1.0), metallic=0.3, roughness=0.5),
        "wing": _create_material("WingBox", (0.14, 0.36, 0.68, 1.0), metallic=0.5, roughness=0.38),
        "emp": _create_material("Empennage", (0.80, 0.84, 0.89, 1.0), metallic=0.3, roughness=0.42),
    }


def _loft_z_bounds_at_x(ir: dict[str, Any], x_m: float) -> tuple[float, float] | None:
    """Interpolate the local fuselage/tailcone (z_min, z_max) envelope at axial station ``x_m``."""
    best_span: tuple[float, float] | None = None
    for sh in ir.get("loft_shells") or []:
        rings = sh.get("rings") or []
        if len(rings) < 2 or not rings[0]:
            continue
        ring_xs = [float(r[0][0]) for r in rings if r]
        if len(ring_xs) != len(rings):
            continue
        if x_m < min(ring_xs) - 1e-4 or x_m > max(ring_xs) + 1e-4:
            continue
        for idx in range(len(rings) - 1):
            x0, x1 = ring_xs[idx], ring_xs[idx + 1]
            if (x0 - 1e-4) <= x_m <= (x1 + 1e-4) or (x1 - 1e-4) <= x_m <= (x0 + 1e-4):
                span = x1 - x0
                t = 0.0 if abs(span) < 1e-9 else max(0.0, min(1.0, (x_m - x0) / span))
                z0s = [float(p[2]) for p in rings[idx]]
                z1s = [float(p[2]) for p in rings[idx + 1]]
                z_min = min(z0s) * (1.0 - t) + min(z1s) * t
                z_max = max(z0s) * (1.0 - t) + max(z1s) * t
                best_span = (z_min, z_max) if best_span is None else (min(best_span[0], z_min), max(best_span[1], z_max))
                break
    return best_span


def _embed_vertical_tail_root(ir: dict[str, Any], quad_3d: list[list[float]]) -> list[list[float]]:
    """Extend vertical tail root skirt into the tailcone spine so no gap appears on tapered/upswept tails."""
    if len(quad_3d) != 4:
        return quad_3d
    stations = ir.get("stations") or []
    aft_h = max((float(st.get("height_m", 0.0)) for st in stations if st.get("pressurized", True)), default=1.5)
    if stations:
        press_sts = [st for st in stations if st.get("pressurized", True)]
        aft_h = float((press_sts[-1] if press_sts else stations[-1]).get("height_m", aft_h))
    embedded = [[float(p[0]), float(p[1]), float(p[2])] for p in quad_3d]
    for idx in (0, 1):
        x, y, z_root = embedded[idx]
        z_bounds = _loft_z_bounds_at_x(ir, x)
        if z_bounds is not None:
            z_min, z_max = z_bounds
            local_h = max(0.04, z_max - z_min)
            if idx == 0:
                # Leading root edge already sits near the aft bulkhead crown; only pull down if above outer skin.
                z_target = z_max - local_h * 0.04 if z_root > z_max - local_h * 0.03 else z_root
            else:
                # Seat trailing root edge deeply into the tapered/upswept tailcone spine with zero gap.
                spine_z = z_min + local_h * 0.58
                z_target = max(z_min + local_h * 0.18, min(z_root - 0.12 * aft_h, spine_z))
            embedded[idx] = [x, y, min(z_root, z_target)]
        elif idx == 1:
            embedded[idx] = [x, y, z_root - 0.12 * aft_h]
    return embedded


def _build_full_airframe_scene(
    ir: dict[str, Any],
    col: Any,
    mats: dict[str, Any],
    *,
    half_cut: bool = False,
    frame_id: str | None = None,
) -> None:
    """Construct the complete airframe scene for side/iso views and 3D exports."""
    for sh in ir.get("loft_shells") or []:
        mat = mats["shell"] if sh.get("pressurized", True) else mats["nonpress"]
        _build_loft_shell(sh, mat, col, half_cut=half_cut)

    for st in ir.get("stations") or []:
        # Only build internal rib rings inside the pressurized bulkhead span so unpressurized
        # stations never protrude below a tapered/upswept tailcone or radome.
        if not st.get("pressurized", True):
            continue
        obj = _build_frame_ring(st, mats["frame"], col, half_cut=half_cut)
        if obj is not None and frame_id is not None and str(st.get("id")) == str(frame_id):
            obj.color = (0.73, 0.11, 0.11, 1.0)

    comps = ir.get("components") or {}
    for bh in comps.get("bulkheads") or []:
        _build_bulkhead(bh, mats["bh"], col)

    for fl in comps.get("floors") or []:
        hw = float(fl.get("half_width_m") or 0.9)
        z = float(fl.get("z_m") or -0.3)
        _build_box(
            f"floor_{fl['id']}",
            float(fl["x_start_m"]), float(fl["x_end_m"]),
            0.0 if half_cut else -hw, hw,
            z - 0.035, z + 0.02,
            mats["floor"], col, (0.72, 0.42, 0.08, 1.0),
        )

    wing = comps.get("wing_box") or {}
    if wing.get("active"):
        _build_wing_box(wing, mats["wing"], col)

    emp = comps.get("empennage") or {}
    vt = emp.get("vertical_tail") or {}
    if vt.get("quad_3d"):
        vt_quad = _embed_vertical_tail_root(ir, vt["quad_3d"])
        _build_extruded_quad("vertical_tail", vt_quad, (0.0, 0.09, 0.0), mats["emp"], col, (0.78, 0.83, 0.88, 1.0))
    ht = emp.get("horizontal_tail") or {}
    for key, name in (("quad_starboard_3d", "h_tail_r"), ("quad_port_3d", "h_tail_l")):
        if ht.get(key):
            _build_extruded_quad(name, ht[key], (0.0, 0.0, 0.06), mats["emp"], col, (0.78, 0.83, 0.88, 1.0))


def main() -> None:
    """Parse CLI arguments after ``--``, construct scene, and write requested outputs."""
    argv = sys.argv
    if "--" not in argv:
        raise SystemExit("Expected arguments after --: ir.json out_dir opts.json")
    args = argv[argv.index("--") + 1:]
    ir_path, out_dir_str, opts_path = args[:3]
    ir = json.loads(Path(ir_path).read_text(encoding="utf-8"))
    opts = json.loads(Path(opts_path).read_text(encoding="utf-8"))
    out_dir = Path(out_dir_str)
    out_dir.mkdir(parents=True, exist_ok=True)

    style = str(opts.get("style", "blueprint"))
    view = str(opts.get("view", "side"))
    frame_id = opts.get("frame_id")
    width = max(320, int(opts.get("width", 1280)))
    height = max(240, int(opts.get("height", 480)))
    formats = set(opts.get("formats") or ["png"])
    half_cut = style == "cutaway"
    want_3d = ("glb" in formats) or ("blend" in formats)
    section_station = _select_section_station(ir, frame_id) if view == "section" else None

    _clear_scene()
    scene = bpy.context.scene
    col = scene.collection
    mats = _create_materials()

    if view == "section" and section_station is not None:
        if want_3d:
            # Export full 3D airframe first, then rebuild the dedicated slice for the section PNG.
            _build_full_airframe_scene(ir, col, mats, half_cut=half_cut, frame_id=frame_id)
            if "glb" in formats:
                glb_path = str((out_dir / "model.glb").resolve())
                bpy.ops.export_scene.gltf(filepath=glb_path, export_format="GLB", use_selection=False)
            if "blend" in formats:
                blend_path = str((out_dir / "model.blend").resolve())
                bpy.ops.wm.save_as_mainfile(filepath=blend_path)
            if "png" in formats:
                _clear_scene()
                scene = bpy.context.scene
                col = scene.collection
                mats = _create_materials()
                _build_section_slice_scene(ir, section_station, col, mats, half_cut=half_cut)
                _setup_camera(ir, view, width, height, section_station=section_station)
                _configure_render(scene, style, width, height)
                scene.render.filepath = str((out_dir / "render.png").resolve())
                bpy.ops.render.render(write_still=True)
        elif "png" in formats:
            _build_section_slice_scene(ir, section_station, col, mats, half_cut=half_cut)
            _setup_camera(ir, view, width, height, section_station=section_station)
            _configure_render(scene, style, width, height)
            scene.render.filepath = str((out_dir / "render.png").resolve())
            bpy.ops.render.render(write_still=True)
        return

    _build_full_airframe_scene(ir, col, mats, half_cut=half_cut, frame_id=frame_id)
    _setup_camera(ir, view, width, height, section_station=section_station)
    _configure_render(scene, style, width, height)

    if "png" in formats:
        scene.render.filepath = str((out_dir / "render.png").resolve())
        bpy.ops.render.render(write_still=True)

    if "glb" in formats:
        glb_path = str((out_dir / "model.glb").resolve())
        bpy.ops.export_scene.gltf(filepath=glb_path, export_format="GLB", use_selection=False)

    if "blend" in formats:
        blend_path = str((out_dir / "model.blend").resolve())
        bpy.ops.wm.save_as_mainfile(filepath=blend_path)


if __name__ == "__main__":
    main()
