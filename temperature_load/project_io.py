"""Read and validate the project schema and tabular operating conditions."""

import csv
import io
import json
import math
import re
import sys
from bisect import bisect_left
from copy import deepcopy
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .workbench.registry import WorkflowRegistry


SCHEMA_PATH = Path(__file__).with_name("project.schema.json")
DEMO_PATH = Path(__file__).resolve().parents[1] / "examples" / "challenger_3500.json"
PROJECT_SCHEMA = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
PROJECT_V3_SCHEMA = json.loads(SCHEMA_PATH.with_name("project.v3.schema.json").read_text(encoding="utf-8"))


class InputError(ValueError):
    """Identify the invalid field or record without hiding its input value."""


def input_error(path: str, message: str, value: Any) -> InputError:
    """Build a consistent field-specific error for CLI and web consumers."""
    return InputError(f"{path}: {message}; received {value!r}")


def unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    """Reject duplicate JSON keys rather than silently taking the last value."""
    result: dict[str, Any] = {}
    for name, value in pairs:
        if name in result:
            raise InputError(f"Duplicate JSON key {name!r}; received {value!r}")
        result[name] = value
    return result


def parse_json(text: str) -> Any:
    """Decode UTF-8 text and preserve positions for malformed JSON."""
    try:
        return json.loads(text.lstrip("\ufeff"), object_pairs_hook=unique_object)
    except json.JSONDecodeError as error:
        line = error.doc.splitlines()[error.lineno-1] if error.doc.splitlines() else ""
        raise input_error(
            f"JSON line {error.lineno}, column {error.colno}", error.msg, line
        ) from error


def validate_value(value: Any, spec: dict[str, Any], path: str) -> None:
    """Check the subset of JSON Schema used by the bundled project contract."""
    if "$ref" in spec:
        spec = PROJECT_SCHEMA["$defs"][spec["$ref"].rsplit("/", 1)[-1]]
    kind = spec["type"]
    if kind == "object":
        if not isinstance(value, dict):
            raise input_error(path, "expected an object", value)
        for name in spec.get("required", []):
            if name not in value:
                raise input_error(f"{path}.{name}", "required field", None)
        fields = spec.get("properties", {})
        for name, item in value.items():
            entry = fields.get(name, spec.get("additionalProperties", False))
            if entry is False:
                raise input_error(f"{path}.{name}", "unknown field", item)
            if entry is not True:
                validate_value(item, entry, f"{path}.{name}")
    elif kind == "array":
        if not isinstance(value, list):
            raise input_error(path, "expected an array", value)
        if not spec.get("minItems", 0) <= len(value) <= spec.get("maxItems", math.inf):
            raise input_error(path, "invalid number of entries", len(value))
        for index, item in enumerate(value):
            validate_value(item, spec["items"], f"{path}[{index}]")
    elif kind == "boolean":
        if type(value) is not bool:
            raise input_error(path, "expected a boolean", value)
    elif kind in {"number", "integer"}:
        if type(value) not in (int, float):
            raise input_error(path, f"expected {kind}", value)
        if abs(value) > sys.float_info.max or not math.isfinite(value):
            raise input_error(path, "number must be finite", value)
        if kind == "integer" and value != int(value):
            raise input_error(path, "expected an integer", value)
        if "minimum" in spec and value < spec["minimum"]:
            raise input_error(path, f"minimum is {spec['minimum']}", value)
        if "exclusiveMinimum" in spec and value <= spec["exclusiveMinimum"]:
            raise input_error(path, f"must be greater than {spec['exclusiveMinimum']}", value)
        if "maximum" in spec and value > spec["maximum"]:
            raise input_error(path, f"maximum is {spec['maximum']}", value)
    elif kind == "string":
        if not isinstance(value, str) or (
            spec.get("minLength", 0) and not value.strip()
        ):
            raise input_error(path, "expected a nonempty string", value)
        if "pattern" in spec and not re.fullmatch(spec["pattern"], value):
            raise input_error(path, "expected a stable ASCII identifier", value)
    if "enum" in spec and value not in spec["enum"]:
        raise input_error(path, f"expected one of {spec['enum']}", value)
    if "const" in spec and value != spec["const"]:
        raise input_error(path, f"expected {spec['const']}", value)


def index_by_id(entries: list[dict[str, Any]], path: str) -> dict[str, dict[str, Any]]:
    """Index entries and reject ambiguous identifiers."""
    index: dict[str, dict[str, Any]] = {}
    for position, entry in enumerate(entries):
        key = entry["id"]
        if key in index:
            raise input_error(f"{path}[{position}].id", "duplicate identifier", key)
        index[key] = entry
    return index


def check_layers(layers: list[dict[str, Any]], path: str) -> None:
    """Enforce the conditionally required inputs for air-gap models."""
    for index, layer in enumerate(layers):
        if layer["type"] == "solid":
            continue
        current = f"{path}[{index}]"
        for field in ("emissivity_hot", "emissivity_cold", "mode"):
            if field not in layer:
                raise input_error(f"{current}.{field}", "required for an air gap", None)
        if layer["mode"] == "fixed" and "fixed_h_w_m2_k" not in layer:
            raise input_error(f"{current}.fixed_h_w_m2_k", "required in fixed mode", None)
        if layer["mode"] == "correlation":
            for field in ("orientation", "height_m", "nu_m2_s"):
                if field not in layer:
                    raise input_error(f"{current}.{field}", "required in correlation mode", None)


def check_aircraft(aircraft: dict[str, Any], path: str = "aircraft") -> dict[str, dict[str, Any]]:
    """Check effective wall area, optical inputs, and shared boundaries."""
    zones = index_by_id(aircraft["zones"], f"{path}.zones")
    for index, zone in enumerate(aircraft["zones"]):
        current = f"{path}.zones[{index}]"
        wall = zone["wall"]
        structure = wall["structure"]
        band_ids = [band["id"] for band in structure["bands"]]
        if len(band_ids) != len(set(band_ids)):
            raise input_error(f"{current}.wall.structure.bands", "duplicate band identifier", band_ids)
        frame_ids = [frame["id"] for frame in structure["frames"]]
        if len(frame_ids) != len(set(frame_ids)):
            raise input_error(f"{current}.wall.structure.frames", "duplicate frame identifier", frame_ids)
        if any(band["frame_insulation_m"] > structure["depth_m"] for band in structure["bands"]):
            raise input_error(f"{current}.wall.structure.bands", "frame insulation exceeds the wall depth", None)
        glazing_area = 0.0
        window_names: set[str] = set()
        for index_g, glass in enumerate(zone.get("glazing", [])):
            glass_path = f"{current}.glazing[{index_g}]"
            if glass["name"] in window_names:
                raise input_error(f"{glass_path}.name", "duplicate window group name", glass["name"])
            window_names.add(glass["name"])
            check_layers(glass["layers"], f"{glass_path}.layers")
            if glass["projected_area_m2"] > glass["area_m2"]:
                raise input_error(
                    f"{glass_path}.projected_area_m2", "exceeds window area", glass["projected_area_m2"]
                )
            if ("transmittance" in glass) == ("optical_layers" in glass):
                raise input_error(glass_path, "supply one transmittance representation", glass)
            for layer in glass.get("optical_layers", []):
                if layer["transmittance"] + layer.get("reflectance", 0) > 1:
                    raise input_error(glass_path, "transmittance plus reflectance exceeds one", layer)
            if glass.get("optical_layers") and all(
                layer.get("reflectance", 0) == 1 for layer in glass["optical_layers"]
            ):
                raise input_error(glass_path, "optical series has a zero denominator", glass["optical_layers"])
            glazing_area += glass["count"] * glass["area_m2"]
        ordinary = sum(band["area_m2"] for band in structure["bands"]) - glazing_area
        if ordinary < -1e-9:
            raise input_error(f"{current}.wall.structure.bands", "window area exceeds the band area", ordinary)
        radiation = zone.get("inner_radiation")
        if radiation is not None and (
            radiation["receiver_area_m2"] > ordinary + 1e-9
            or radiation["source_area_m2"] > radiation["receiver_area_m2"]
            or ("source_c" not in radiation
                and radiation["receiver_area_m2"] + radiation["source_area_m2"] > ordinary + 1e-9)
        ):
            raise input_error(f"{current}.inner_radiation", "invalid source or receiver area", radiation)
    partitions = aircraft.get("partitions", [])
    index_by_id(partitions, f"{path}.partitions")
    for index, boundary in enumerate(partitions):
        key = f"{path}.partitions[{index}]"
        for field in ("from_zone", "to_zone"):
            if boundary[field] == "ambient":
                continue
            if boundary[field] not in zones:
                raise input_error(f"{key}.{field}", "unknown zone identifier", boundary[field])
        if boundary["from_zone"] == boundary["to_zone"]:
            raise input_error(key, "partition sides must be different zones", boundary["from_zone"])
        check_layers(boundary["layers"], f"{key}.layers")
    return zones


def solar_value(
    scenario: dict[str, Any], profile: dict[str, Any], path: str
) -> tuple[float, dict[str, Any]]:
    """Interpolate irradiance only within the profile's declared altitude basis."""
    height = scenario["altitude_m"]
    if profile["altitude_basis"] == "agl":
        if "ground_elevation_m" not in scenario:
            raise input_error(f"{path}.ground_elevation_m", "required for an AGL solar profile", None)
        height -= scenario["ground_elevation_m"]
    points = profile["points"]
    heights = [point["altitude_m"] for point in points]
    index = bisect_left(heights, height)
    if index < len(heights) and heights[index] == height:
        lo = hi = points[index]
        weight = 0.0
    elif index == 0 or index == len(heights):
        raise input_error(f"{path}.altitude_m", f"solar profile {profile['id']} range is {heights[0]}–{heights[-1]} m", height)
    else:
        lo, hi = points[index-1], points[index]
        weight = (height-lo["altitude_m"]) / (hi["altitude_m"]-lo["altitude_m"])
    return lo["solar_w_m2"] + weight * (hi["solar_w_m2"]-lo["solar_w_m2"]), {
        "profile_id": profile["id"], "source": profile["source"], "altitude_basis": profile["altitude_basis"],
        "evaluation_altitude_m": height, "lower_altitude_m": lo["altitude_m"], "upper_altitude_m": hi["altitude_m"],
        "lower_solar_w_m2": lo["solar_w_m2"], "upper_solar_w_m2": hi["solar_w_m2"], "weight": weight,
    }


def check_scenario(
    scenario: dict[str, Any],
    zones: dict[str, dict[str, Any]],
    profiles: dict[str, dict[str, Any]],
    path: str,
) -> None:
    """Check scenario requirements that depend on the selected aircraft and mode."""
    if "skin_c" not in scenario:
        if scenario["mode"] == "ground" and "h_outside_w_m2_k" not in scenario:
            raise input_error(f"{path}.h_outside_w_m2_k", "required for ground skin balance", None)
        if scenario["mode"] == "flight":
            speeds = [key for key in ("mach", "true_airspeed_m_s") if key in scenario]
            if len(speeds) != 1:
                raise input_error(path, "flight requires either Mach or true airspeed", speeds)
            mach = scenario.get("mach")
            if mach is None:
                speed_of_sound = math.sqrt(1.4 * 287 * (scenario["ambient_c"] + 273.15))
                mach = scenario["true_airspeed_m_s"] / speed_of_sound
            if (mach >= 2 or scenario["altitude_m"] >= 16000) and "h_outside_w_m2_k" not in scenario:
                raise input_error(f"{path}.h_outside_w_m2_k", "required outside the recovery-temperature approximation range", None)
    if "solar_profile_id" in scenario:
        profile_id = scenario["solar_profile_id"]
        if profile_id not in profiles or "solar_w_m2" in scenario:
            raise input_error(f"{path}.solar_profile_id", "supply one known solar profile or a direct value", profile_id)
        solar_value(scenario, profiles[profile_id], path)
    overrides = scenario.get("zone_overrides", {})
    for zone in overrides:
        if zone not in zones:
            raise input_error(f"{path}.zone_overrides.{zone}", "unknown zone", zone)
    for zone_id, zone in zones.items():
        settings = overrides.get(zone_id, {})
        current = f"{path}.zone_overrides.{zone_id}"
        if settings.get("leak_kg_s", 0) > 0 and "leak_c" not in settings:
            raise input_error(f"{current}.leak_c", "required for positive leakage flow", None)
        windows = {glass["name"]: glass["area_m2"] for glass in zone.get("glazing", [])}
        for name, projection in settings.get("window_projection_m2", {}).items():
            if name not in windows or projection > windows[name]:
                raise input_error(f"{current}.window_projection_m2.{name}", "unknown window or projection exceeds its area", projection)


def check_profiles(profiles: list[dict[str, Any]], path: str) -> dict[str, dict[str, Any]]:
    """Check that the profile illuminance knots can be interpolated unambiguously."""
    indexed = index_by_id(profiles, path)
    for name, profile in indexed.items():
        heights = [point["altitude_m"] for point in profile["points"]]
        if any(left >= right for left, right in zip(heights, heights[1:])):
            raise input_error(f"{path}.{name}.points", "altitudes must be strictly increasing", heights)
    return indexed


def validate_project(project: Any, *, node_registry: Any | None = None,
                     workflow_registry: "WorkflowRegistry | None" = None) -> dict[str, Any]:
    """Validate schema version, version-bound geometry, and all operating conditions."""
    if isinstance(project, dict) and project.get("schema_version") in (2, 3):
        from .workflow_io import validate_v2_project, validate_v3_project

        if project["schema_version"] == 3:
            return validate_v3_project(project, workflow_registry)
        return validate_v2_project(project, node_registry=node_registry)
    validate_value(project, PROJECT_SCHEMA, "project")
    default_zones = check_aircraft(project["aircraft"])
    default_profiles = check_profiles(project.get("solar_profiles", []), "solar_profiles")
    sets = index_by_id(project["scenario_sets"], "scenario_sets")
    for name, version in sets.items():
        path = f"scenario_sets.{name}.scenarios"
        zones = (
            check_aircraft(version["aircraft"], f"scenario_sets.{name}.aircraft")
            if "aircraft" in version else default_zones
        )
        profiles = (
            check_profiles(version["solar_profiles"], f"scenario_sets.{name}.solar_profiles")
            if "solar_profiles" in version else default_profiles
        )
        index_by_id(version["scenarios"], path)
        for index, scenario in enumerate(version["scenarios"]):
            check_scenario(scenario, zones, profiles, f"{path}[{index}]")
    return project


def load_project(source: Path | str, *, node_registry: Any | None = None,
                 workflow_registry: "WorkflowRegistry | None" = None) -> dict[str, Any]:
    """Read a project path or decode project JSON text and validate it."""
    text = source.read_text(encoding="utf-8-sig") if isinstance(source, Path) else source
    return validate_project(parse_json(text), node_registry=node_registry, workflow_registry=workflow_registry)


def select_version(project: dict[str, Any], set_id: str | None) -> dict[str, Any]:
    """Return an explicit scenario version, permitting omission only for a single version."""
    versions = index_by_id(project["scenario_sets"], "scenario_sets")
    if set_id is None:
        if len(versions) != 1:
            raise input_error("scenario_set", "choose a scenario set ID", list(versions))
        set_id = next(iter(versions))
    if set_id not in versions:
        raise input_error("scenario_set", "unknown scenario set ID", set_id)
    return versions[set_id]


def prepare_cases(project: dict[str, Any], set_id: str | None) -> list[dict[str, Any]]:
    """Copy the selected version and preserve every input used in solar interpolation."""
    version = select_version(project, set_id)
    selected = deepcopy(version["scenarios"])
    profiles = index_by_id(version.get("solar_profiles", project.get("solar_profiles", [])), "solar_profiles")
    for case in selected:
        profile_id = case.get("solar_profile_id")
        if profile_id is not None:
            profile = profiles[profile_id]
            case["solar_w_m2"], case["solar_interpolation"] = solar_value(case, profile, case["id"])
            case["solar_source"] = profile["source"]
        else:
            case.setdefault("solar_w_m2", 0)
    return selected


def import_solar_points(text: str) -> list[dict[str, Any]]:
    """Read a UTF-8 CSV with altitude_m and solar_w_m2 and validate its ordering."""
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")), strict=True)
    points: list[dict[str, Any]] = []
    try:
        required = {"altitude_m", "solar_w_m2"}
        if len(reader.fieldnames or []) != 2 or set(reader.fieldnames or []) != required:
            raise input_error("Solar CSV header", "expected altitude_m and solar_w_m2", reader.fieldnames)
        for row in reader:
            path = f"Solar CSV row {reader.line_num}"
            if set(row) != required or any(value is None for value in row.values()):
                raise input_error(path, "expected two columns", row)
            point: dict[str, Any] = {}
            for key, value in row.items():
                try:
                    point[key] = float(value)
                except ValueError as error:
                    raise input_error(f"{path}.{key}", "expected a number", value) from error
            validate_value(point, PROJECT_SCHEMA["$defs"]["solarPoint"], path)
            points.append(point)
    except csv.Error as error:
        raise InputError(f"Solar CSV line {reader.line_num}: {error}") from error
    if not points:
        raise input_error("Solar CSV", "expected at least one altitude", points)
    check_profiles([{"id": "import", "points": points}], "Solar CSV")
    return points


def import_scenarios(text: str) -> list[dict[str, Any]]:
    """Read scenario CSV with header names from the schema and zone.<id>.<field> overrides."""
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")), strict=True)
    scenario_schema = PROJECT_SCHEMA["$defs"]["scenario"]
    fields = scenario_schema["properties"]
    zone_fields = PROJECT_SCHEMA["$defs"]["override"]["properties"]
    try:
        columns = reader.fieldnames or []
    except csv.Error as error:
        raise InputError(f"CSV header: {error}") from error
    if not columns or len(columns) != len(set(columns)):
        raise input_error("CSV header", "expected distinct column names", columns)
    logical_columns = ["id" if column == "scenario_id" else column for column in columns]
    if len(logical_columns) != len(set(logical_columns)):
        raise input_error("CSV header", "choose id or scenario_id as the case identifier", columns)
    missing = set(scenario_schema["required"]) - set(logical_columns)
    if missing:
        raise input_error("CSV header", "missing required columns", sorted(missing))
    definitions: dict[str, tuple[list[str], dict[str, Any]]] = {}
    for column in columns:
        key = "id" if column == "scenario_id" else column
        parts = key.split(".")
        if len(parts) == 3 and parts[0] == "zone" and parts[2] in zone_fields:
            validate_value(parts[1], fields["id"], f"CSV header {column}")
            definitions[column] = (parts[1:], zone_fields[parts[2]])
        elif key in fields and fields[key].get("type") in {"number", "integer", "string"}:
            definitions[column] = (parts, fields[key])
        else:
            raise input_error("CSV header", "unknown scalar column", column)
    result: list[dict[str, Any]] = []
    try:
        for row in reader:
            row_path = f"CSV row {reader.line_num}"
            if None in row or any(item is None for item in row.values()):
                raise input_error(row_path, "column count does not match the header", row)
            scenario: dict[str, Any] = {}
            for column, (destination, spec) in definitions.items():
                text_value = row[column].strip()
                if not text_value:
                    continue
                try:
                    value = {"number": float, "integer": int, "string": str}[spec["type"]](text_value)
                except ValueError as error:
                    raise input_error(f"{row_path}.{column}", f"expected {spec['type']}", text_value) from error
                if len(destination) == 2:
                    zone, name = destination
                    scenario.setdefault("zone_overrides", {}).setdefault(zone, {})[name] = value
                else:
                    scenario[destination[0]] = value
            validate_value(scenario, scenario_schema, row_path)
            result.append(scenario)
    except csv.Error as error:
        raise InputError(f"CSV line {reader.line_num}: {error}") from error
    if not result:
        raise input_error("CSV", "expected at least one scenario", result)
    index_by_id(result, "CSV scenarios")
    return result
