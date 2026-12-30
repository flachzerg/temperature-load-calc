"""First-principles airframe geometry IR, SVG fallback, and Blender 4.5 blueprint pipeline."""

from .blender_generator import detect_blender, render_airframe_blueprint
from .ir import LAYER_INDEX, RING_SAMPLES, SCHEMA_VERSION, build_airframe_geometry_ir
from .svg_fallback import render_annotated_blueprint_png, render_ir_svg

__all__ = [
    "LAYER_INDEX",
    "RING_SAMPLES",
    "SCHEMA_VERSION",
    "build_airframe_geometry_ir",
    "detect_blender",
    "render_airframe_blueprint",
    "render_annotated_blueprint_png",
    "render_ir_svg",
]
