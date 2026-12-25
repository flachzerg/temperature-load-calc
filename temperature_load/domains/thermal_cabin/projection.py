"""Presentation metadata for the historical thermal workflow."""

from ...workbench.contracts import Row
from ...workbench.projection import projection


# Model reads are independent of the solver's typed port connections.
MODEL_INPUTS = (
    ("n01", "n02", "舱段与骨架范围"),
    ("n01", "n03", "舱段起止框"),
    ("n01", "n09", "气密地板所属舱段"),
    ("n01", "n14", "透明面所属舱段"),
    ("n02", "n14", "透明面面积"),
    ("n03", "n04", "框桁占用面积"),
    ("n03", "n06", "隔框与长桁截面"),
    ("n04", "n05", "净蒙皮面积"),
    ("n05", "n06", "分带框桁跨度"),
    ("n05", "n07", "各分带净面积"),
    ("n08", "n06", "框桁材料与换热系数"),
    ("n08", "n07", "壁面材料与换热系数"),
    ("n08", "n12", "地板材料与换热系数"),
    ("n08", "n18", "隔板材料与换热系数"),
    ("n09", "n10", "气密地板边界启用条件"),
    ("n09", "n12", "气密地板计算开关"),
    ("n10", "n11", "地板结构与空腔范围"),
    ("n10", "n12", "地板外侧热阻"),
    ("n11", "n12", "地板梁与桁间面积"),
    ("n14", "n15", "窗片几何与光学参数"),
    ("n16", "n10", "地板边界温度"),
    ("n16", "n12", "地板内外温度"),
    ("n16", "n19", "人员显热修正工况"),
    ("n16", "n22", "设备运行工况"),
)


CABIN_STAGES = ["飞机本体与环境工况", "并行热载荷模块组", "分舱热平衡与 UA"]


def module_edges(geometry: str, boundary: str, wall: str, floor: str, glazing: str,
                 internal: str, balance: str) -> list[Row]:
    """Build independent aircraft and scenario inputs for both cabin manifests."""
    surfaces = (wall, floor, glazing)
    branches = (*surfaces, internal)
    return [
        {"id": f"{source}->{target}", "source": source, "target": target, "physical": True}
        for source, targets in ((geometry, surfaces), (boundary, branches),
                                *((branch, (balance,)) for branch in branches))
        for target in targets
    ]


def view_projection(*, include_dependencies: bool = True) -> Row:
    """Map physical steps to three stages and seven editor modules."""
    metrics = [("total_w", "总热载荷", "W"), ("cockpit_w", "驾驶舱", "W"), ("cabin_w", "客舱", "W"),
               ("ua_total_w_k", "等效热导", "W/K")]
    view = projection(CABIN_STAGES, [
        (1, "mod_geometry", "飞机本体与几何闭合", ["geometry.layout", "surface.inventory", "geometry.frame_stringer",
                                              "surface.net_area"]),
        (1, "mod_boundary", "环境工况与边界推导", ["scenario.resolve", "environment.skin_solar"]),
        (2, "mod_wall", "围护壁面与框桁", ["boundary.materials", "structure.band_map", "structure.fin_region",
                                       "structure.skin_band"]),
        (2, "mod_floor_endwall", "气密地板与隔板", ["branch.floor_gate", "floor.boundary", "floor.fin_geometry",
                                                 "partition.endwall", "floor.solve"]),
        (2, "mod_glazing_solar", "透明面与太阳辐射", ["glazing.inventory", "glazing.solve"]),
        (2, "mod_internal", "舱内人员与设备", ["loads.equipment", "loads.personnel"]),
        (3, "mod_balance", "分舱热平衡与 UA", ["loads.structure", "loads.ua", "loads.total_balance"]),
    ], metrics, [("label", "工况", ""), ("weather", "天气", ""), ("altitude_m", "高度", "m"),
                 ("ambient_c", "环境温度", "°C"), ("t_skin_c", "蒙皮温度", "°C"),
                 ("structural_w", "结构热载荷", "W"), *metrics],
        [("ground_hot", "地面最大", "total_w", "max"), ("air_hot", "空中最大", "total_w", "max"),
         ("cold_extreme", "冷天最小", "total_w", "min")], ["docx", "html", "csv", "json"],
        {"blueprint": "AircraftBlueprint", "sankey": "Sankey", "envelope": "Envelope",
         "geometry": "GeometryEditor", "stack": "StackEditor", "floor": "FloorEditor"})
    view["module_edges"] = module_edges(*(module["id"] for module in view["modules"]))
    view["replace_real_edges"] = True
    if include_dependencies:
        view["model_dependencies"] = [
            {"id": f"dep:{source}->{target}", "from": source, "to": target, "label": label, "kind": "model_input"}
            for source, target, label in MODEL_INPUTS
        ]
    return view
