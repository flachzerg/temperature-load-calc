"""Execution, auditing, comparison, and export for parametric cabin models."""

from __future__ import annotations

import csv
import io
import json
import zipfile
from dataclasses import asdict, dataclass
from math import isfinite
from pathlib import Path
from typing import Any, Iterable, Mapping

from ...handoff import fin_efficiency
from .entities import ParametricCabinModel
from .floor import solve_floor
from .gap_solver import solve_gap_stack
from .geometry import (
    net_area, owned_frame_ids_by_segment, resolve_model_geometry,
    resolve_stack_fin_height_m, segment_structural_band_areas,
)
from .layers import LayerStack
from .partitions import solve_partitions


def _value(scenario: Any, name: str, default: Any) -> Any:
    """Read a scenario attribute or mapping key."""
    if isinstance(scenario, Mapping):
        return scenario.get(name, default)
    return getattr(scenario, name, default)


def _outer_boundary_temperature_c(scenario: Any, ambient_c: float) -> tuple[float, str]:
    """Resolve outer wall boundary temperature, accounting for aerodynamic recovery."""
    explicit_skin = _value(scenario, "skin_c", _value(scenario, "skin_temperature_c", None))
    if explicit_skin is not None:
        return float(explicit_skin), "explicit_skin_c"
    mach = float(_value(scenario, "mach", 0.0) or 0.0)
    if mach > 0.0 and not bool(_value(scenario, "ambient_is_skin", False)):
        recovery = float(_value(scenario, "recovery_factor", 0.89) or 0.89)
        t_rec_k = (ambient_c + 273.15) * (1.0 + recovery * 0.2 * mach * mach)
        return t_rec_k - 273.15, "adiabatic_recovery"
    return ambient_c, "ambient_c"


@dataclass(frozen=True)
class ParametricCabinRun:
    """Reusable runner for arbitrary parametric cabin entity graphs."""

    model: ParametricCabinModel
    default_wall_u_w_m2_k: float = 0.8
    default_window_u_w_m2_k: float = 3.0
    default_inside_h_w_m2_k: float = 12.354
    project_floor_enabled: bool | None = None

    def plan(self) -> dict[str, Any]:
        """Return a deterministic execution plan and geometry counts."""
        geometry = resolve_model_geometry(self.model)
        return {
            "model_id": geometry.id,
            "profile": "parametric_cabin_v1",
            "zones": [zone.id for zone in geometry.zones],
            "frames": [{"id": frame.id, "label": frame.label, "order": frame.order, "x_m": frame.x_m} for frame in geometry.frames],
            "segments": [segment.id for segment in geometry.segments],
            "floors": [floor.id for floor in geometry.floors],
            "bulkheads": [bulkhead.id for bulkhead in geometry.bulkheads],
            "counts": {"zones": len(geometry.zones), "frames": len(geometry.frames), "segments": len(geometry.segments),
                       "floors": len(geometry.floors), "bulkheads": len(geometry.bulkheads)},
        }

    def resolve_geometry(self) -> ParametricCabinModel:
        """Resolve cumulative frame stations and return the model copy."""
        return resolve_model_geometry(self.model)

    def execute_case(self, scenario: Any, audit: bool = True) -> dict[str, Any]:
        """Execute one weather case and maintain physical and applied ledgers."""
        model = self.resolve_geometry()
        ambient = float(_value(scenario, "ambient_temperature_c", _value(scenario, "ambient_c", 0.0)))
        outer_temp, outer_source = _outer_boundary_temperature_c(scenario, ambient)
        cabin_default = float(_value(scenario, "cabin_temperature_c", _value(scenario, "cabin_c", 24.0)))
        inside_h = float(model.metadata.get("inside_h_w_m2_k", self.default_inside_h_w_m2_k)) if isinstance(model.metadata, Mapping) else self.default_inside_h_w_m2_k
        window_u_default = float(model.metadata.get("window_u_w_m2_k", self.default_window_u_w_m2_k)) if isinstance(model.metadata, Mapping) else self.default_window_u_w_m2_k
        zone_temperature_map = _value(scenario, "zone_temperatures", None) or {}
        temperatures: dict[str, float] = {}
        for zone in model.zones:
            override = zone_temperature_map.get(zone.id, _value(scenario, f"{zone.id}_temperature_c", None))
            if override is not None:
                temperatures[zone.id] = float(override)
            elif zone.cabin_temperature_c is not None:
                temperatures[zone.id] = float(zone.cabin_temperature_c)
            else:
                temperatures[zone.id] = cabin_default

        stack_lookup: dict[str, LayerStack] = {}
        for item in model.layer_stacks:
            stack_obj = LayerStack.from_mapping(item) if isinstance(item, Mapping) else item
            stack_lookup[stack_obj.id] = stack_obj
        rib_stack_map = model.metadata.get("rib_stacks", {}) if isinstance(model.metadata, Mapping) else {}
        ownership = owned_frame_ids_by_segment(model)
        segment_lookup = {segment.id: segment for segment in model.segments}

        physical_outputs: dict[str, Any] = {
            "outer_temperature_c": outer_temp,
            "outer_temperature_source": outer_source,
            "segments": {},
            "windows_by_id": {},
            "floors_by_id": {},
            "partitions_by_id": {},
            "internal_loads_by_id": {},
        }
        applied: list[dict[str, Any]] = []
        excluded: list[dict[str, Any]] = []
        node_traces: list[dict[str, Any]] = []
        segment_totals: dict[str, float] = {}
        zone_totals: dict[str, float] = {zone.id: 0.0 for zone in model.zones}

        # 1. Segments: partition opaque area into net-skin band + structural frame/stringer rib band.
        for segment in model.segments:
            zone_temp = temperatures.get(segment.zone_id, cabin_default)
            delta = outer_temp - zone_temp
            area = net_area(segment, model, rounding="exact")
            bands = segment_structural_band_areas(segment, model, opaque_area_m2=area, owned_frames=ownership)
            skin_area = bands["net_skin_area_m2"]
            rib_area = bands["rib_area_m2"]
            solver_trace: dict[str, Any] | None = None
            rib_trace: dict[str, Any] | None = None

            skin_stack = stack_lookup.get(segment.layer_stack_id) if segment.layer_stack_id else None
            if skin_stack is not None:
                fin_h = resolve_stack_fin_height_m(skin_stack.metadata, model, segment)
                solved = solve_gap_stack(skin_stack, outer_temp, zone_temp, fin_height_m=fin_h, surface_h_w_m2_k=inside_h)
                if not solved.converged or not isfinite(solved.heat_flux_w_m2):
                    raise ValueError(f"segment {segment.id} layer stack did not converge: {solved.diagnostics}")
                skin_heat = skin_area * solved.heat_flux_w_m2
                solver_trace = solved.to_dict()
            else:
                skin_heat = skin_area * self.default_wall_u_w_m2_k * delta

            rib_heat = 0.0
            if rib_area > 0.0:
                rib_stack_id = rib_stack_map.get(segment.id) if isinstance(rib_stack_map, Mapping) else None
                rib_stack = stack_lookup.get(rib_stack_id) if rib_stack_id else None
                if rib_stack is not None:
                    rib_fin_h = resolve_stack_fin_height_m(rib_stack.metadata, model, segment)
                    rib_solved = solve_gap_stack(rib_stack, outer_temp, zone_temp, fin_height_m=rib_fin_h, surface_h_w_m2_k=inside_h)
                    if not rib_solved.converged or not isfinite(rib_solved.heat_flux_w_m2):
                        raise ValueError(f"segment {segment.id} rib stack did not converge: {rib_solved.diagnostics}")
                    rib_heat = rib_area * rib_solved.heat_flux_w_m2
                    rib_trace = rib_solved.to_dict()
                else:
                    fin_h = resolve_stack_fin_height_m(None, model, segment) or 0.05
                    _, eff = fin_efficiency(inside_h, 0.0015, fin_h, 120.8)
                    rib_u = inside_h * eff
                    rib_heat = rib_area * rib_u * delta

            heat = skin_heat + rib_heat
            row = {
                "segment_id": segment.id, "zone_id": segment.zone_id, "area_m2": area,
                "net_skin_area_m2": skin_area, "rib_area_m2": rib_area,
                "frame_area_m2": bands["frame_area_m2"], "stringer_area_m2": bands["stringer_area_m2"],
                "skin_heat_w": skin_heat, "rib_heat_w": rib_heat, "heat_w": heat,
                "u_w_m2_k": (heat / area / delta if area and delta else self.default_wall_u_w_m2_k),
                "status": "solved",
            }
            if solver_trace is not None:
                row["gap_solver"] = solver_trace
            if rib_trace is not None:
                row["rib_solver"] = rib_trace
            physical_outputs["segments"][segment.id] = row
            segment_totals[segment.id] = heat
            zone_totals[segment.zone_id] = zone_totals.get(segment.zone_id, 0.0) + heat
            applied.append({"id": f"segment:{segment.id}", "kind": "segment_wall", "zone_id": segment.zone_id, "heat_w": heat})
            node_traces.append({"node_id": f"segment:{segment.id}", "formula": "Q = Q_skin + Q_rib", "inputs": row, "output_w": heat})

        # 2. Windows: explicit glazing conduction and solar transmission paths.
        solar_irradiance = float(_value(scenario, "solar_irradiance_w_m2",
                                        model.metadata.get("solar_irradiance_w_m2", 0.0) if isinstance(model.metadata, Mapping) else 0.0) or 0.0)
        for window in model.windows:
            segment = segment_lookup.get(window.segment_id)
            zone_id = segment.zone_id if segment else (model.zones[0].id if model.zones else None)
            zone_temp = temperatures.get(zone_id, cabin_default) if zone_id else cabin_default
            conduction_area = max(0.0, float(window.count) * float(window.area_m2))
            conduction_w = window_u_default * conduction_area * (outer_temp - zone_temp)
            optical_area = max(0.0, float(window.effective_optical_count) * float(window.effective_optical_area_m2))
            solar_w = solar_irradiance * optical_area * max(0.0, float(window.transmittance))
            total_win_w = conduction_w + solar_w
            w_row = {
                "window_id": window.id, "segment_id": window.segment_id, "zone_id": zone_id,
                "count": window.count, "area_m2": conduction_area, "optical_area_m2": optical_area,
                "u_w_m2_k": window_u_default, "conduction_w": conduction_w, "solar_w": solar_w, "heat_w": total_win_w,
            }
            physical_outputs["windows_by_id"][window.id] = w_row
            if zone_id:
                zone_totals[zone_id] = zone_totals.get(zone_id, 0.0) + total_win_w
            applied.append({"id": f"window:{window.id}", "kind": "window", "zone_id": zone_id, "heat_w": total_win_w})
            node_traces.append({"node_id": f"window:{window.id}", "formula": "Q = U A ΔT + q_s A_opt τ", "inputs": w_row, "output_w": total_win_w})

        # 3. Floors: enforce project + SegmentEntity.floor_enabled + floor instance + branch gates, with per-zone temperature.
        project_floor_enabled = model.project_floor_enabled if self.project_floor_enabled is None else self.project_floor_enabled
        for floor in model.floors:
            segment = segment_lookup.get(floor.segment_id)
            zone_id = segment.zone_id if segment else None
            zone_temp = temperatures.get(zone_id, cabin_default) if zone_id else cabin_default
            seg_gate = True if segment is None else bool(segment.floor_enabled)
            gated_floor = floor.__class__(**{
                **asdict(floor),
                "project_floor_enabled": project_floor_enabled and floor.project_floor_enabled,
                "segment_floor_enabled": seg_gate and floor.segment_floor_enabled,
            })
            result = solve_floor(gated_floor, outer_temp, zone_temp, inside_h_w_m2_k=inside_h)
            physical_outputs["floors_by_id"][floor.id] = result.to_dict()
            if result.status == "skipped":
                excluded.append({"id": f"floor:{floor.id}", "reason": result.diagnostics[0] if result.diagnostics else "floor_gate_closed", "heat_w": 0.0})
            elif result.status != "solved" or not result.converged:
                raise ValueError(f"floor {floor.id} failed to converge: {result.diagnostics}")
            else:
                if zone_id:
                    zone_totals[zone_id] = zone_totals.get(zone_id, 0.0) + result.heat_w
                applied.append({"id": f"floor:{floor.id}", "kind": "floor", "zone_id": zone_id, "heat_w": result.heat_w})
                node_traces.append({"node_id": f"floor:{floor.id}", "formula": "Q = U A ΔT", "inputs": result.to_dict(), "output_w": result.heat_w})

        # 4. Bulkheads: use authoritative zone_temperatures and outer_temp.
        partition_results = solve_partitions(
            model.bulkheads, model.zones,
            ambient_temperature_c=outer_temp,
            inside_h_w_m2_k=inside_h,
            zone_temperatures=temperatures,
        )
        physical_outputs["partitions_by_id"] = {key: value.to_dict() for key, value in partition_results.items()}
        for partition_id, result in partition_results.items():
            for zone_id, heat in result.contributions.items():
                zone_totals[zone_id] = zone_totals.get(zone_id, 0.0) + heat
                applied.append({"id": f"partition:{partition_id}:{zone_id}", "kind": "bulkhead", "zone_id": zone_id, "heat_w": heat})
            node_traces.append({"node_id": f"partition:{partition_id}", "formula": "Q = U A (T_l - T_r)", "inputs": result.to_dict(), "output_w": result.heat_w})

        # 5. Optional internal & auxiliary loads declared on scenario or model metadata.
        internal_map = _value(scenario, "internal_loads_w", None)
        if internal_map is None and isinstance(model.metadata, Mapping):
            internal_map = model.metadata.get("internal_loads_w")
        if isinstance(internal_map, Mapping):
            default_zone_id = model.zones[0].id if model.zones else None
            for load_id, spec in internal_map.items():
                if isinstance(spec, Mapping):
                    load_w = float(spec.get("heat_w", 0.0))
                    z_id = str(spec.get("zone_id") or default_zone_id or "")
                else:
                    load_w = float(spec)
                    z_id = default_zone_id or ""
                if not isfinite(load_w):
                    raise ValueError(f"non-finite internal load {load_id!r}")
                physical_outputs["internal_loads_by_id"][str(load_id)] = {"id": str(load_id), "zone_id": z_id, "heat_w": load_w}
                if z_id:
                    zone_totals[z_id] = zone_totals.get(z_id, 0.0) + load_w
                applied.append({"id": f"internal:{load_id}", "kind": "internal_load", "zone_id": z_id, "heat_w": load_w})
                node_traces.append({"node_id": f"internal:{load_id}", "formula": "Q = Q_internal", "inputs": {"heat_w": load_w}, "output_w": load_w})

        final_total = sum(zone_totals.values())
        if not isfinite(final_total):
            raise ValueError("parametric cabin calculation produced non-finite total heat load")
        interzone_credits = [credit for result in partition_results.values() if result.kind == "interzone"
                             for credit in result.contributions.values()]
        final_totals = {"total_w": final_total, "by_zone": zone_totals, "by_segment": segment_totals,
                        "partition_conservation_w": sum(interzone_credits)}
        sankey = [{"source": "ambient", "target": item["id"], "value_w": item["heat_w"]} for item in applied]
        return {
            "scenario_id": str(_value(scenario, "id", _value(scenario, "scenario_id", "case"))),
            "outer_temp_c": outer_temp,
            "scenario": scenario if isinstance(scenario, Mapping) else asdict(scenario) if hasattr(scenario, "__dataclass_fields__") else repr(scenario),
            "physical_outputs": physical_outputs, "applied_contributions": applied, "excluded": excluded,
            "final_totals": final_totals, "node_traces": node_traces, "sankey": sankey,
            "mathml": {"segment": "Q = Q_skin + Q_rib", "bulkhead": "Q = U A (T_l - T_r)"},
            "audit": audit,
        }

    def run_batch(self, scenarios: Iterable[Any]) -> list[dict[str, Any]]:
        """Execute cases in input order."""
        return [self.execute_case(scenario) for scenario in scenarios]

    def compare_case(self, left: Any, right: Any) -> dict[str, Any]:
        """Compare two cases by total, zone, and segment heat loads."""
        left_result = left if isinstance(left, Mapping) and "final_totals" in left else self.execute_case(left)
        right_result = right if isinstance(right, Mapping) and "final_totals" in right else self.execute_case(right)
        left_totals = left_result["final_totals"]
        right_totals = right_result["final_totals"]
        return {"left_scenario_id": left_result["scenario_id"], "right_scenario_id": right_result["scenario_id"],
                "delta_total_w": right_totals["total_w"] - left_totals["total_w"],
                "delta_by_zone": {zone: right_totals["by_zone"].get(zone, 0.0) - left_totals["by_zone"].get(zone, 0.0)
                                  for zone in set(left_totals["by_zone"]) | set(right_totals["by_zone"])}}

    def summarize(self, cases: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
        """Summarize a sequence of case results."""
        rows = tuple(cases)
        return {"case_count": len(rows), "totals_w": [row["final_totals"]["total_w"] for row in rows],
                "min_total_w": min((row["final_totals"]["total_w"] for row in rows), default=0.0),
                "max_total_w": max((row["final_totals"]["total_w"] for row in rows), default=0.0),
                "case_ids": [row.get("scenario_id", "case") for row in rows]}

    def build_snapshot(self, cases: Iterable[Mapping[str, Any]] | Mapping[str, Any]) -> dict[str, Any]:
        """Build a serializable run snapshot containing plan and result traces."""
        rows = [cases] if isinstance(cases, Mapping) else list(cases)
        return {"profile": "parametric_cabin_v1", "plan": self.plan(), "cases": rows, "summary": self.summarize(rows)}

    @staticmethod
    def export_json(value: Any, path: str | Path | None = None) -> str:
        """Export a value to JSON and optionally write it to a file."""
        text = json.dumps(value, ensure_ascii=False, indent=2, default=str)
        if path is not None:
            Path(path).write_text(text, encoding="utf-8")
        return text

    @staticmethod
    def export_csv(cases: Iterable[Mapping[str, Any]], path: str | Path | None = None) -> str:
        """Export case totals as CSV."""
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(("scenario_id", "total_w"))
        for case in cases:
            writer.writerow((case.get("scenario_id", "case"), case.get("final_totals", {}).get("total_w", 0.0)))
        text = output.getvalue()
        if path is not None:
            Path(path).write_text(text, encoding="utf-8", newline="")
        return text

    @staticmethod
    def export_html(value: Any, path: str | Path | None = None) -> str:
        """Export an embedded JSON audit snapshot as standalone HTML."""
        payload = json.dumps(value, ensure_ascii=False, indent=2, default=str).replace("<", "&lt;")
        text = f"<!doctype html><meta charset='utf-8'><title>Parametric cabin audit</title><pre>{payload}</pre>"
        if path is not None:
            Path(path).write_text(text, encoding="utf-8")
        return text

    @staticmethod
    def export_docx(value: Any, path: str | Path) -> Path:
        """Write a minimal standards-compliant DOCX audit document."""
        target = Path(path)
        document_xml = "<?xml version='1.0' encoding='UTF-8' standalone='yes'?><w:document xmlns:w='http://schemas.openxmlformats.org/wordprocessingml/2006/main'><w:body><w:p><w:r><w:t>Parametric cabin audit</w:t></w:r></w:p></w:body></w:document>"
        content_types = "<?xml version='1.0' encoding='UTF-8' standalone='yes'?><Types xmlns='http://schemas.openxmlformats.org/package/2006/content-types'><Default Extension='rels' ContentType='application/vnd.openxmlformats-package.relationships+xml'/><Default Extension='xml' ContentType='application/xml'/><Override PartName='/word/document.xml' ContentType='application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'/></Types>"
        rels = "<?xml version='1.0' encoding='UTF-8' standalone='yes'?><Relationships xmlns='http://schemas.openxmlformats.org/package/2006/relationships'><Relationship Id='rId1' Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument' Target='word/document.xml'/></Relationships>"
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("[Content_Types].xml", content_types)
            archive.writestr("_rels/.rels", rels)
            archive.writestr("word/document.xml", document_xml)
        return target
