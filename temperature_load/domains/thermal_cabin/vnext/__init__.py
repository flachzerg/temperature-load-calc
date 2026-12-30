"""Public editable aircraft API for the thermal cabin domain."""

from .adapter import (
    CompiledAircraft, blank_aircraft_project, compatibility_projection, compile_vnext_to_parametric,
    derive_from_baseline, project_to_vnext,
)
from .frame_ops import delete_frames_and_renumber, insert_frames_and_renumber
from .resolver import resolve_aircraft_project, resolve_vnext_model, validate_vnext_model
from .schema import VERSION, normalize_vnext_model, standard_materials

__all__ = ["CompiledAircraft", "VERSION", "blank_aircraft_project", "compatibility_projection",
           "compile_vnext_to_parametric", "delete_frames_and_renumber", "derive_from_baseline",
           "insert_frames_and_renumber", "normalize_vnext_model", "project_to_vnext",
           "resolve_aircraft_project", "resolve_vnext_model", "standard_materials", "validate_vnext_model"]
