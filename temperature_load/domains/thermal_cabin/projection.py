"""Presentation metadata for the historical thermal workflow."""

from ...workbench.contracts import Row
from ...workbench.projection import projection


def view_projection() -> Row:
    """Map physical steps to the four stages and seven editor modules."""
    metrics = [("total_w", "总热载荷", "W"), ("cockpit_w", "驾驶舱", "W"), ("cabin_w", "客舱", "W"),
               ("ua_total_w_k", "等效热导", "W/K")]
    return projection(["工况边界", "几何", "分项换热", "热平衡"], [
        (1, "mod_boundary", "边界与工况", ["scenario.resolve", "environment.skin_solar"]),
        (2, "mod_geometry", "舱段与净面积", ["geometry.layout", "surface.inventory", "geometry.frame_stringer",
                                        "surface.net_area"]),
        (3, "mod_wall", "围护壁面与框桁", ["boundary.materials", "structure.band_map", "structure.fin_region",
                                       "structure.skin_band"]),
        (3, "mod_floor_endwall", "气密地板与端隔板", ["branch.floor_gate", "floor.boundary", "floor.fin_geometry",
                                                 "partition.endwall", "floor.solve"]),
        (3, "mod_glazing_solar", "透明面与太阳辐射", ["glazing.inventory", "glazing.solve"]),
        (3, "mod_internal", "舱内人员与设备", ["loads.equipment", "loads.personnel"]),
        (4, "mod_balance", "分舱热平衡与 UA", ["loads.structure", "loads.ua", "loads.total_balance"]),
    ], metrics, [("label", "工况", ""), ("weather", "天气", ""), ("altitude_m", "高度", "m"),
                 ("ambient_c", "环境温度", "°C"), ("t_skin_c", "蒙皮温度", "°C"),
                 ("structural_w", "结构热载荷", "W"), *metrics],
        [("ground_hot", "地面最大", "total_w", "max"), ("air_hot", "空中最大", "total_w", "max"),
         ("cold_extreme", "冷天最小", "total_w", "min")], ["docx", "html", "csv", "json"],
        {"blueprint": "AircraftBlueprint", "sankey": "Sankey", "envelope": "Envelope",
         "geometry": "GeometryEditor", "stack": "StackEditor", "floor": "FloorEditor"})
