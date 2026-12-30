"""Create trace records, signed flows and hover cards from a single case ledger."""

from __future__ import annotations

from functools import lru_cache
from math import fsum, ulp
from typing import Any

from .custom_nodes import CONTEXT, CUSTOM, TRANSFORM, parse_expression, render_masked_notation
from .formula import mathml
from .handoff import CELSIUS_ZERO_K, SIGMA, geometry_for, recovery_factor
from .workflow_circuit import STRUCTURE_PORTS, TOTAL_PORTS
from .workflow import NodeRegistry, StrategyRegistry
from .workflow_parameters import PRESSURE_TABLE, pressure_at_altitude
from .workflow_privacy import PrivacyContext

# The expression strings use the same layout grammar for MathML and Office Math.
EQUATIONS = {
    "geometry.layout": "L_{all}=Σ L_j",
    "surface.inventory": "A_{opaque}=A_{gross}−A_{glass}",
    "geometry.frame_stringer": "b_i=p_i×φ_k×c_{glass}×c_i, A_f=2b_i L_f",
    "surface.net_area": "A_{net}=A_{opaque}−b_f Σ P_i−b_s L_{str}+b_f b_s N_x",
    "structure.band_map": "φ_k=f_k/(Σ f_i), A_k=φ_k A_{net}",
    "structure.fin_region": "η_f=tanh(m_f L_f)/(m_f L_f), m_f=√((2K_f)/(δ_f λ_f)), Φ_f=2K_f b_f L_f η_f Δt",
    "structure.skin_band": ("K_{band}=(δ_s/λ_s+R_{gap}+δ_{i,eff}/λ_i+1/(h′+h_r)+δ_d/λ_d+1/h_c)^{−1}, "
                            "h_r=ε_{eff} σ(T_1+T_2)(T_1²+T_2²), Φ_{band}=Σ K_k A_k Δt"),
    "boundary.materials": "ε_{eff}=1/(1/ε_1+1/ε_2−1), h_c=10.86+4.98v",
    "branch.floor_gate": "I_{floor}=I_C×I_{enabled}",
    "floor.boundary": "R_{ext}=N_g/h_{box}+δ_p/λ_p+δ_s/λ_s",
    "floor.fin_geometry": "A_f=2NLh, A_{root}=NLδ",
    "floor.solve": ("h_{box}=h_{cv}+ε σ(T_1+T_2)(T_1²+T_2²), "
                    "Φ_{floor}=K_b(A−A_{root})(t_a−t_c)+K_f A_f η_f(t_p−t_c)"),
    "loads.structure": "Φ_{struct}=Φ_{band}+Φ_f+Φ_{floor}+Φ_{B1}+Φ_{glass}",
    "glazing.inventory": "A_{glass}=Σ N_i A_i, G_g=Σ U_i N_i A_i",
    "glazing.solve": ("Φ_{glass}=G_g Δt, Φ_{sol,j}=q_s Σ A_i τ_i max(0,n_i⋅s), "
                      "s=(cos(γ)cos(α),cos(γ)sin(α),sin(γ))"),
    "scenario.resolve": "p_c=p_h+Δp, T_h=t_h+273.15",
    "environment.skin_solar": "T_s=T_h(1+f Ma²), q_s=1130+0.05h−(19h²)/7569000",
    "partition.endwall": ("Φ_{B1}=G_b(t_a−t_c)+K_c A_b η_b(t_s−t_{eff}), "
                          "t_{eff}=(K_c t_c+K_a t_a)/(K_c+K_a)"),
    "loads.personnel": "Φ_P=Σ N_i q_i(t_c) k_{cold}",
    "loads.equipment": "Φ_E=I_{enabled} P_E",
    "loads.total_balance": "Φ_{total}=Φ_{struct}+Φ_{sol}+Φ_P+Φ_E+Σ ΔΦ_i",
    "loads.ua": "UA=Φ_{struct}/(t_s−t_c)",
    "transform.temperature_bias": "T_{out}=T_{in}+ΔT",
    "transform.heat_scale": "Φ_{out}=k⋅Φ_{in}",
    "custom.heat_source": "Φ_{src}=(P_{cockpit}+P_{cabin})k_{weather}",
    "custom.scale_factor": "ΔΦ=(f−1)Φ_{total}+b, Φ_{adj}=Φ_{total}+ΔΦ",
}
# Symbol definitions for derived quantities which are not independent input fields.
GLOSSARY = {
    "geometry.layout": (("L_j", "舱段长度", "m"),),
    "geometry.frame_stringer": (("b_i", "折减后分带跨度", "m"), ("p_i", "第 i 框整圈周长", "m"),
                                 ("φ_k", "分带份额", "-"), ("c_i", "框周长折减系数", "-"),
                                 ("A_f", "单带肋片展开面积", "m²"), ("L_f", "肋高", "m")),
    "surface.net_area": (("A_j", "扣窗后舱段面积", "m²"), ("r_j", "净面积系数", "-")),
    "structure.band_map": (("φ_k", "归一化分带份额", "-"), ("f_k", "原始份额", "-"), ("A_k", "带内净面积", "m²")),
    "structure.fin_region": (("η_f", "一维肋效率", "-"), ("m_f", "肋片参数", "1/m"),
                             ("K_f", "包覆层表面换热系数", "W/(m² K)"), ("b_f", "折减后沿向跨度", "m"),
                             ("Φ_f", "单肋热流", "W")),
    "structure.skin_band": (("K_band", "带内传热系数", "W/(m² K)"), ("A_k", "分带净面积", "m²"),
                            ("δ_i,eff", "受压后有效隔热厚度", "m"), ("h′", "气隙对流系数", "W/(m² K)"),
                            ("h_r", "气隙辐射系数", "W/(m² K)"), ("T_1", "外侧壁温", "K"), ("T_2", "内侧壁温", "K")),
    "floor.boundary": (("δ_p", "地板厚度", "m"), ("δ_s", "下蒙皮厚度", "m"), ("λ_p", "铝板导热系数", "W/(m K)")),
    "floor.solve": (("K_b", "桁间传热系数", "W/(m² K)"), ("K_f", "桁表面传热系数", "W/(m² K)"),
                    ("η_f", "地板桁效率", "-"), ("h_box", "翼盒换热系数", "W/(m² K)"),
                    ("h_cv", "空腔对流系数", "W/(m² K)"), ("ε", "翼盒表面发射率", "-"),
                    ("T_1", "翼盒内壁温度", "K"), ("T_2", "外界温度", "K"), ("σ", "辐射常数", "W/(m² K⁴)")),
    "glazing.inventory": (("N_i", "窗片数", "-"), ("U_i", "窗传热系数", "W/(m² K)"), ("A_i", "单片实面积", "m²")),
    "glazing.solve": (("A_i", "单片受光面积", "m²"), ("τ_i", "短波透射率", "-"),
                      ("n_i", "窗外法向量", "-"), ("s", "太阳方向向量", "-"), ("Φ_sol,j", "分舱太阳热流", "W")),
    "scenario.resolve": (("p_h", "外界静压", "Pa"), ("t_h", "大气静温", "°C")),
    "environment.skin_solar": (("T_h", "绝对静温", "K"), ("T_s", "蒙皮绝对温度", "K")),
    "partition.endwall": (("G_b", "平壁热导", "W/K"), ("K_c", "舱内侧换热系数", "W/(m² K)"),
                          ("K_a", "非气密区换热系数", "W/(m² K)"), ("t_eff", "加权边界温度", "°C"),
                          ("η_b", "边缘肋效率", "-"), ("A_b", "隔板面积", "m²"), ("Φ_B1", "端隔板热流", "W")),
    "custom.scale_factor": (("ΔΦ", "裕度增量", "W"), ("Φ_adj", "修正后总载荷", "W")),
}
BRANCHES = (
    ("skin_band", "structure.skin_band", "净蒙皮分带"), ("frame_stringer", "structure.fin_region", "框桁肋片"),
    ("floor", "floor.solve", "气密地板"), ("endwall", "partition.endwall", "端隔板"),
    ("glazing", "glazing.solve", "透明面导热"), ("solar", "glazing.solve", "太阳辐射"),
    ("personnel", "loads.personnel", "人员显热"),
)
PHYSICAL_PORTS = {name: port for (_, port), name in {**STRUCTURE_PORTS, **TOTAL_PORTS}.items()}
DETAIL_OWNERS = {
    "structure.skin_band": ("skin_bands",), "structure.fin_region": ("frames", "stringers"),
    "floor.solve": ("floor",), "partition.endwall": ("partitions",),
    "glazing.solve": ("glazing_conduction", "glazing_optical"), "loads.personnel": ("personnel",),
}
UNITS = {"W": "HeatW", "°C": "TemperatureC", "K": "TemperatureDifferenceK", "m": "LengthM", "m²": "AreaM2",
         "W/K": "ConductanceWPerK", "Pa": "PressurePa", "W/m²": "IrradianceWPerM2"}


@lru_cache(maxsize=512)
def rendered(expression: str) -> str:
    """Cache immutable XML, avoiding thousands of identical element serializations."""
    return mathml(expression)


def field(name: str, value: Any, unit: str = "-", label: str = "") -> dict:
    """Retain exact numerical values and presentation metadata together."""
    return {"name": name, "value": value, "unit": unit, "label": label or name,
            "semantic_type": UNITS.get(unit, "Scalar")}


def display(entry: dict) -> str:
    """Format the card's main value without rounding the underlying ledger."""
    value = entry["value"]
    if value is None:
        return "/"
    if isinstance(value, float):
        value = f"{value:.3f}" if entry["unit"] == "m²" else f"{value:.6g}"
    return str(value) + (" " + entry["unit"] if entry["unit"] not in ("", "-") else "")


def context_values(case: dict) -> dict:
    """Expose only finite scalar variables to configured formulas, using physical producer values."""
    physical = case.get("physical_outputs", {})
    return {**{key: case[key] for key in ("t_skin_c", "t_cabin_c", "altitude_m", "q_solar_w_m2", "structural_w",
                                         "total_w", "cockpit_w", "cabin_w", "cold", "scenario_id")},
            "solar_w": physical.get("solar", case["solar_w"]),
            "delta_t_k": case["t_skin_c"] - case["t_cabin_c"],
            "personnel_w": physical.get("personnel", sum(case["personnel_w"].values())),
            **{("end_partition_w" if name == "endwall" else name + "_w"): physical.get(name, value)
               for name, value in case["branches_w"].items()}}


def _balance_terms(physical: dict, options: dict) -> dict[str, dict]:
    """Apply collector gains to raw physical totals and their signed zone splits exactly once."""
    scales = options.get("transform_plan", {}).get("total_term_scales", {})
    terms = {}
    for name, symbol, label in (
        ("structural", "Φ_struct", "结构热流"),
        ("solar", "Φ_sol", "透射太阳热流"),
        ("personnel", "Φ_P", "人员热流"),
    ):
        if name in options["total_terms"]:
            factor = scales.get(name, 1.0)
            left, right = physical[name + "_by_zone"]
            terms[name] = {**field(symbol, physical[name] * factor, "W", label),
                           "cockpit_w": left * factor, "cabin_w": right * factor}
    return terms


def _builtin_values(
    case: dict, options: dict, extensions: dict, physical: dict, privacy: PrivacyContext,
    *, balance_terms: dict, post_tb: set[str] | None = None, balance_total_w: float | None = None,
) -> dict[str, tuple[list, list]]:
    """Record the actual physical operands and the results for each audited calculation."""
    p = options["parameters"]
    segments = p.segments
    bands = geometry_for(p)
    conv, material, f = p.convection, p.wall, p.floor
    opaque = fsum(item.area_m2 for item in segments)
    net = fsum(b.net_area for rows in bands for b in rows)
    glass = fsum(w.total_area for w in p.glazing_conduction)
    branches = case["branches_w"]
    floor = case["node_traces"].get("floor.solve", {}).get("outputs", {})
    ends = case["node_traces"].get("partition.endwall", {}).get("outputs", {})
    area = case["solar_effective_area_m2"]
    boundaries = physical.get("effective_boundaries", {})
    skin = field("t_s", boundaries.get("skin_c", case["t_skin_c"]), "°C", "蒙皮温度")
    band_skin = field("t_s", boundaries.get("skin_band_skin_c", skin["value"]), "°C", "分带蒙皮温度")
    cabin = field("t_c", boundaries.get("cabin_c", case["t_cabin_c"]), "°C", "舱内温度")
    ambient = field("t_a", case["ambient_c"], "°C", "外界静温")
    height = field("h", case["altitude_m"], "m", "高度")
    dt = field("Δt", skin["value"] - cabin["value"], "K", "蒙皮与舱内温差")
    dt_band = field("Δt", band_skin["value"] - cabin["value"], "K", "分带蒙皮与舱内温差")
    sun = field("q_s", case["q_solar_w_m2"], "W/m²", "太阳辐照度")
    solar_prod = field("Φ_sol", physical.get("solar", case["solar_w"]), "W", "透射太阳热流")
    ins = field("δ_i", options["nominal_insulation_m"], "m", "名义隔热厚度")
    structure = field("Φ_struct", case["structural_w"], "W", "结构热流")
    gains_prod = field("Φ_P", physical.get("personnel", sum(case["personnel_w"].values())), "W", "人员热流")
    totals = list(balance_terms.values())
    totals.extend(field(privacy.public_id(key), amounts["equipment_heat"], "W", "设备 " + privacy.public_id(key))
                  for key, amounts in options["connected_devices"].items())
    post = post_tb or set()
    totals.extend(field(privacy.public_id(key), record["applied"]["total_w"], "W", "附加热流 " + privacy.public_id(key))
                  for key, record in extensions.items() if record["included"] and key not in post)
    wall = field("A_opaque", opaque, "m²", "扣窗后面积")
    windows = field("A_glass", glass, "m²", "透明面实面积")
    surface = field("A_net", net, "m²", "净蒙皮面积")
    convection = field("h_c", conv.inside_convection_w_m2_k, "W/(m² K)", "舱内对流系数")
    pressure = field("p_c", case["pressure_pa"], "Pa", "座舱压力")
    film = field("ε_eff", conv.wall_effective_emissivity, "-", "有效发射率")
    k = field("k_cold", case["personnel_factor"], "-", "人员修正系数")
    op = case.get("operating_point") or physical.get("operating_point")
    factor = (op["recovery_factor_effective"] if isinstance(op, dict) and op.get("recovery_factor_effective") is not None
              else (0.18 if case["cold"] else recovery_factor(case["altitude_m"])))
    area_fields = [field("A_eq", area["total"], "m²", "太阳等效面积"),
                   field("A_eq_cockpit", area["cockpit"], "m²", "驾驶舱等效面积"),
                   field("A_eq_cabin", area["cabin"], "m²", "客舱等效面积")]
    directions = [field("α", area["direction"][0], "°", "方位角"), field("γ", area["direction"][1], "°", "高度角")]
    if options["solar_strategy"] == "side_independent":
        directions = [field("γ_cockpit", 90, "°", "驾驶舱顶照"), field("α_cabin", 90, "°", "客舱侧照"),
                      field("γ_cabin", 0, "°", "客舱高度角")]
    env = [ambient, height]
    op_skin_src = op.get("skin_source") if isinstance(op, dict) else None
    if op_skin_src in ("ambient_c", "ambient"):
        pass
    elif op_skin_src in ("explicit_skin_c", "specified") or (options["skin_boundary"] == "prescribed" and "skin_balance" not in options):
        prescribed_val = options.get("prescribed_skin_c")
        if prescribed_val is None and isinstance(op, dict):
            prescribed_val = op.get("skin_c")
        env.append(field("t_input", prescribed_val, "°C", "给定蒙皮温度"))
    elif case["mode"] == "flight" and options["skin_boundary"] != "ground_envelope_v1":
        env.extend([field("f", factor, "-", "恢复系数"), field("Ma", case["mach"], "-", "马赫数")])
    if isinstance(op, dict) and op.get("solar_source") == "specified":
        env.append(field("q_{s,input}", case["q_solar_w_m2"], "W/m²", "给定太阳辐照度"))
    frame_count = sum(len(item.frame_ids) for item in segments)
    length = f.length_m
    fin_area = field("A_f", f.fin_area_m2, "m²", "地板桁展开面积")
    root = field("A_root", f.root_area_m2, "m²", "地板桁占位")
    hbox = floor.get("h_box")
    heat = {key: field("Φ_" + key, branches[key], "W", title) for key, _, title in BRANCHES[:5]}
    prod_heat = {key: field("Φ_" + key, physical.get(key, branches[key]), "W", title) for key, _, title in BRANCHES[:5]}
    conductance = field("G_g", fsum(w.total_area * w.u_w_m2_k for w in p.glazing_conduction), "W/K", "透明面热导")
    return {
        "geometry.layout": ([field("L_" + s.id, s.length_m, "m", s.name) for s in segments],
                            [field("L_all", sum(s.length_m for s in segments), "m", "总长度")]),
        "surface.inventory": ([field("A_gross", opaque + glass, "m²", "毛面积"), windows], [wall]),
        "geometry.frame_stringer": ([field("N_frame", frame_count, "-", "框数"),
                                     field("c_glass", p.glass_factor, "-", "驾驶舱折减"),
                                     field("I_half", list(p.frame_half_perimeter_ids), "-", "半周长框号"),
                                     *[field(f"P_{r.number}", r.perimeter_m, "m", f"{r.number} 框周长") for r in p.frames],
                                     *[field(f"N_{s.id}", s.stringer_count, "-", f"{s.id} 段长桁数") for s in segments]],
                                    [field("b", fsum(span for rows in bands for b in rows for _, span in b.frame_spans),
                                           "m", "有效框周长"), field("L_str", sum(s.stringer_length_m for s in segments),
                                                               "m", "长桁总长度")]),
        "surface.net_area": ([wall, field("b_f", p.frame_root_width_m, "m", "框根宽"),
                              field("b_s", p.stringer_root_width_m, "m", "长桁根宽"),
                              *[field("A_" + s.id, s.area_m2, "m²", s.name) for s in segments],
                              *[field("L_" + s.id, s.stringer_length_m, "m", "长桁总长") for s in segments],
                              *[field("N_" + s.id, s.crossings, "-", "交叉数") for s in segments]] + [field("r_" + s.id, sum(b.net_area for b in rows) / s.area_m2, "-", "净面积比")
                                      for s, rows in zip(segments, bands)], [surface, field("A_root", opaque-net, "m²", "占位")]),
        "structure.band_map": ([surface] + [field("φ_" + b.band_id, b.share, "-", b.label)
                                           for rows in (bands[0], bands[1]) for b in rows],
                               [field("N_band", sum(map(len, bands)), "-", "分带数"), surface]),
        "structure.fin_region": ([dt, ins, convection, field("λ_f", p.stringer.conductivity, "W/(m K)", "肋片导热系数"),
                                  field("L_f", p.stringer.height_m, "m", "长桁高度"), field("δ_f", p.stringer.thickness_m, "m", "长桁厚度"),
                                  field("λ_s", material.skin_lambda, "W/(m K)", "隔框导热系数"),
                                  *[field(f"H_{r.number}", r.height_m, "m", f"{r.number} 框高") for r in p.frames],
                                  *[field(f"δ_{r.number}", r.thickness_m, "m", f"{r.number} 框厚") for r in p.frames]],
                                 [prod_heat["frame_stringer"], field("Φ_frame", sum(s["frame_w"] for s in case["segments"]), "W", "框"),
                                  field("Φ_stringer", sum(s["stringer_w"] for s in case["segments"]), "W", "长桁")]),
        "structure.skin_band": ([band_skin, cabin, dt_band, surface, ins,
                                 field("λ_i", options["insulation_conductivity"], "W/(m K)", "隔热层导热系数"),
                                 field("R_gap", material.skin_gap_resistance, "m² K/W", "蒙皮侧气隙热阻"), convection, film,
                                 field("δ_air", material.skin_gap_thickness_m, "m", "蒙皮气隙"),
                                 field("h_rad", material.skin_gap_radiation_h, "W/(m² K)", "气隙辐射"),
                                 field("σ", SIGMA, "W/(m² K⁴)", "辐射常数"),
                                 field("δ_s", material.skin_thickness_m, "m", "蒙皮厚度"), field("λ_s", material.skin_lambda, "W/(m K)", "蒙皮导热系数"),
                                 field("δ_d", material.liner_thickness_m, "m", "内饰板厚度"), field("λ_d", material.liner_lambda, "W/(m K)", "内饰板导热系数")],
                                [prod_heat["skin_band"]]),
        "boundary.materials": ([field("ε_1", conv.wall_hot_emissivity, "-", "外侧发射率"), field("ε_2", conv.wall_cold_emissivity, "-", "内侧发射率"),
                                field("v", conv.inside_air_speed_m_s, "m/s", "舱内流速")
                                if conv.inside_convection_mode == "velocity" else convection], [film, convection]),
        "branch.floor_gate": ([field("I_C", int(options.get("has_airtight_floor", True)), "-", "C 段气密地板"),
                               field("I_enabled", int(options["floor_enabled"]), "-", "分支开关")],
                              [field("I_floor", int(options["floor_enabled"]), "-", "计入地板")]),
        "floor.boundary": ([ambient, cabin, field("ε", conv.wingbox_effective_emissivity, "-", "翼盒有效发射率"),
                            field("N_g", f.cavity_count, "-", "空腔数"), field("h_cv", f.outside_h_w_m2_k, "W/(m² K)"),
                            field("δ_p", f.plate_thickness_m, "m"), field("λ_p", f.plate_lambda, "W/(m K)"),
                            field("h_box", hbox, "W/(m² K)", "翼盒换热系数")],
                           [field("R_ext", floor.get("r_ext"), "m² K/W", "外侧热阻")]),
        "floor.fin_geometry": ([field("N", f.beam_count, "-", "桁数"), field("L", length, "m", "地板长度"),
                                field("s", f.beam_spacing_m, "m", "桁间距"), field("h", f.beam_height_m, "m", "桁高"), field("δ", f.beam_thickness_m, "m", "桁厚")], [fin_area, root]),
        "floor.solve": ([ambient, cabin, ins, fin_area, root, field("A", length * f.width_m, "m²", "地板面积")],
                        [prod_heat["floor"], field("Φ_bay", floor.get("bay_heat_w", 0), "W", "桁间热流"),
                         field("Φ_fin", floor.get("fin_heat_w", 0), "W", "地板桁热流")]
                        + ([field("t_p", floor.get("panel_c"), "°C", "面板温度")] if floor.get("panel_c") is not None else [])),
        "loads.structure": ([term for key, term in heat.items() if key in options["structure_terms"]], [structure]),
        "glazing.inventory": ([field("A_front", p.cockpit_glass_m2, "m²", "驾驶舱玻璃"),
                               field("A_side", p.glazing_conduction[-1].total_area, "m²", "客舱玻璃"),
                               *[field(key + "_" + w.id, value, unit) for w in p.glazing_conduction
                                 for key, value, unit in (("N", w.count, "-"), ("A", w.area_m2, "m²"), ("U", w.u_w_m2_k, "W/(m² K)"))]], [windows, conductance]),
        "glazing.solve": ([dt, conductance, sun, *directions,
                           *[field(key + "_" + w.id, value, unit) for w in p.glazing_optical
                             for key, value, unit in (("N", w.count, "-"), ("A", w.area_m2, "m²"), ("τ", w.transmittance, "-"),
                                                      ("nx", w.nx, "-"), ("ny", w.ny, "-"), ("nz", w.nz, "-"))]], [prod_heat["glazing"], solar_prod, *area_fields]),
        "scenario.resolve": ([height, ambient, cabin, field("p_h", pressure_at_altitude(case["altitude_m"]), "Pa", "外界静压"),
                              field("Δp", p.delta_p_pa, "Pa", "座舱压差")],
                             [pressure, field("T_h", ambient["value"] + CELSIUS_ZERO_K, "K", "大气静温")]),
        "environment.skin_solar": (env, [{**skin, "value": skin["value"] - options.get("skin_offset_k", 0.0)}, sun]),
        "partition.endwall": ([ambient, skin, cabin, pressure, convection, ins,
                              *[field(k + "_" + name, value, unit, name + " " + k)
                                for name, b in (("B4", p.b4), ("B26", p.b26)) if name in ends
                                for k, value, unit in (("A", b.area_m2, "m²"), ("P", b.perimeter_m, "m"),
                                                       ("δ_gap", b.gap_thickness_m, "m"), ("δ", b.plate_thickness_m, "m"),
                                                       ("λ", b.plate_lambda, "W/(m K)"), ("h", b.outside_h_w_m2_k, "W/(m² K)"))]],
                              [prod_heat["endwall"]] + [field("Φ_" + name, part["total_w"], "W", name)
                                                   for name, part in ends.items()]),
        "loads.personnel": (
            [cabin, field("cold", int(case["cold"]), "-", "冷天标记")]
            if "personnel.sensible" in (options.get("plugin_strategies") or {})
            else [cabin, k, *[field("N_" + r["role"], r["count"]) for r in case["detail_breakdown"]["personnel"]],
                  field("q_p", p.personnel.pilot_sensible_w, "W", "驾驶员型基准显热"),
                  field("q_s", p.personnel.passenger_sensible_w, "W", "乘客型基准显热")],
            [gains_prod],
        ),
        "loads.total_balance": (totals, [field("Φ_total", case["total_w"] if balance_total_w is None else balance_total_w, "W", "总载荷")]),
        "loads.ua": ([structure, skin, cabin, dt],
                     [field("UA", case["ua_total_w_k"], "W/K", "总 UA"),
                      field("UA_cockpit", case["ua_cockpit_w_k"], "W/K", "驾驶舱 UA"),
                      field("UA_cabin", case["ua_cabin_w_k"], "W/K", "客舱 UA")]),
    }


def _equation(kind: str, case: dict, options: dict) -> str:
    """Select the formula for the actual operating regime and active strategies."""
    plugins = options.get("plugin_strategies") or {}
    p = options["parameters"]
    if kind == "boundary.materials" and p.convection.inside_convection_mode == "direct":
        return "ε_{eff}=1/(1/ε_1+1/ε_2−1), h_c=h_{input}"
    if kind == "scenario.resolve" and case["mode"] == "ground" and p.ground_pressure_mode != "pressurized":
        return ("p_c=p_h" if p.ground_pressure_mode == "ambient_altitude" else f"p_c={PRESSURE_TABLE[0]}") + ", T_h=t_h+273.15"
    if kind == "environment.skin_solar":
        op = case.get("operating_point") if isinstance(case.get("operating_point"), dict) else None
        if "skin.boundary" in plugins:
            skin = "t_s=f_{plugin}(t_a,h,Ma)"
        elif op and op.get("skin_source") in ("ambient_c", "ambient"):
            skin = "t_s=t_a"
        elif options["skin_boundary"] == "prescribed" or (op and op.get("skin_source") in ("explicit_skin_c", "specified")):
            skin = "t_s=t_{input}"
        elif case["mode"] == "ground" or options["skin_boundary"] == "ground_envelope_v1":
            skin = "t_s=t_a" if case["cold"] else "t_s=t_a+9.52−0.0005×(h/0.3048)"
        elif op:
            skin = "t_s=(t_a+273.15)(1+f Ma²)−273.15"
        else:
            skin = "T_s=T_h(1+f Ma²)"
        if op and op.get("solar_source") == "specified":
            solar = ", q_s=q_{s,input}"
        elif case["cold"] or (op and op.get("solar_source") in ("handoff_cold_zero", "cold_zero")):
            solar = ", q_s=0"
        else:
            solar = ", q_s=1130+0.05h−(19h²)/7569000"
        return skin + solar
    if kind == "loads.personnel" and "personnel.sensible" in plugins:
        return "Φ_P=f_{plugin}(t_c,cold)"
    if kind == "loads.ua" and "ua.definition" in plugins:
        return "UA=f_{plugin}(Φ_{struct},t_s,t_c)"
    if kind == "floor.solve":
        if "floor.transfer" in plugins:
            return "Φ_{floor}=f_{plugin}(t_a,t_c,δ_i)"
        if options["floor_strategy"] == "legacy_series_floor":
            return "Φ_{floor}=K_b(A−A_{root})(t_a−t_c)"
    if kind == "partition.endwall" and "partition.transfer" in plugins:
        return "Φ_{end}=f_{plugin}(t_a,t_s,t_c,p)"
    if kind == "glazing.solve" and ("solar.effective_area" in plugins or "solar.transmittance" in plugins):
        return "Φ_g=G_g Δt, Φ_S=f_{plugin}(q_s,A_{eq})"
    if kind == "structure.skin_band":
        if "gap.transfer" in plugins or "insulation.effective" in plugins:
            return "K_{band}=f_{plugin}(δ_i,δ_{gap},h′), Φ_{band}=Σ K_k A_k Δt"
        if options["gap_strategy"] != "natural_radiation_v1":
            gas = "h′=λ_{air}/δ_{gap}" if options["gap_strategy"] == "pure_conduction" else "h′=h_{fixed}"
            return "K_{band}=(δ_s/λ_s+R_{gap}+δ_{i,eff}/λ_i+1/h′+δ_d/λ_d+1/h_c)^{−1}, " + gas
    if kind == "structure.fin_region" and ("insulation.effective" in plugins or "gap.transfer" in plugins):
        return "Φ_f=f_{plugin}(δ_i,δ_{gap},Δt)"
    return EQUATIONS[kind]


def _custom_values(
    kind: str, config: dict, execution: dict, case: dict, *, hidden_vars: set[str] | None = None,
) -> tuple[str, str, list, list]:
    """Explain scalar evaluation using the same variable bindings as the interpreter."""
    before = execution.get("inputs", {})
    outputs = execution.get("outputs", {})
    notation = EQUATIONS.get(kind, "")
    text = notation
    hidden = hidden_vars or set()
    if kind == "custom.formula":
        text = config["expression"]
        _, names, notation = parse_expression(text)
        variables = {v["name"]: v for v in config["variables"]}
        inputs = []
        for name in names:
            variable = variables.get(name, {})
            label, unit = CONTEXT.get(name, (name, execution.get("units", {}).get(name, "-")))
            if name in hidden:
                inputs.append(field(name, None, "W" if unit == "W" else "-", label))
            else:
                inputs.append(field(name, variable.get("value", before.get(name)), variable.get("unit", unit), label))
        if not inputs:
            inputs = [field("constant", outputs.get("value"), config["unit"], "常量")]
    elif kind == "custom.heat_source":
        inputs = [field("P_cockpit", config["cockpit_w"], "W", "驾驶舱热源"),
                  field("P_cabin", config["cabin_w"], "W", "客舱热源"),
                  field("k_weather", config["cold_factor"] if case["cold"] else 1.0, "-", "天气系数")]
    else:
        inputs = [field("Φ_total", before.get("total_w"), "W", "修正前总载荷"),
                  field("f", config["factor"], "-", "裕度系数"), field("b", config["offset_w"], "W", "固定偏置")]
    return text, notation, inputs, [field("value", outputs.get("value", 0.0), config.get("unit", "W"), "节点输出")]


def _source(key: str, node_id: str, label: str, total: float, left: float, right: float, status: str) -> dict:
    """Keep the two signed cabin streams and the public value alias together."""
    return {"id": key, "node_id": node_id, "label": label, "total_w": total, "value": total,
            "cockpit_w": left, "cabin_w": right, "status": status}


def _balance_sources(sources: list[dict], case: dict, physical_count: int) -> None:
    """Close binary rounding gaps between branch order and the zone-first physical ledger."""
    columns = ("cockpit_w", "cabin_w", "total_w")
    if all(sum(row[name] for row in sources) == case[name] for name in columns):
        return
    # Opposite zone loads can cancel even when their individual magnitudes are large.
    magnitude = sum(abs(row["cockpit_w"]) + abs(row["cabin_w"]) for row in sources)
    tolerance = (len(sources) + 2) * ulp(magnitude)
    for name in columns:
        values = [row[name] for row in sources]
        target = case[name]
        delta = target - sum(values)
        # Only absorb floating-point accumulation error, never a missing physical term.
        if abs(delta) > tolerance:
            raise ValueError(f"{case['scenario_id']}: Sankey {name} mismatch {values!r} vs {target!r}")
    # With cancellation the last addend may be too large to represent the residual.
    # Keep equipment and custom inputs exact, including all zero zone allocations.
    for index in reversed(range(physical_count)):
        closing = sources[index]
        others = sources[:index] + sources[index + 1:]
        residuals = {}
        for name in columns:
            subtotal = sum(row[name] for row in others)
            if subtotal + closing[name] == case[name]:
                continue
            remainder = case[name] - subtotal
            if (not closing[name] or abs(remainder - closing[name]) > tolerance
                    or subtotal + remainder != case[name]):
                break
            residuals[name] = remainder
        else:
            closing.update(residuals)
            closing["value"] = closing["total_w"]
            sources[:] = [*others, closing]
            return


def _iteration_history(raw: dict) -> tuple[list, dict, bool]:
    """Show the slowest unresolved path first and retain all independent iteration histories."""
    paths = raw.get("paths", {})
    histories = [history for history in paths.values() if history]
    if not histories:
        histories = [raw["iterations"]] if raw.get("iterations") else []
    primary = max(histories, key=lambda rows: (not rows[-1]["accepted"], len(rows), abs(rows[-1]["delta_r"])),
                  default=[])
    return primary, paths, all(rows[-1]["accepted"] for rows in histories)


def decorate_case(case: dict, options: dict, states: dict, nodes: dict, plan: dict, execution: dict,
                  registry: NodeRegistry, strategies: StrategyRegistry, provenance: dict) -> dict:
    """Connect node-level observations, diagram edges and cabin totals without recalculating physics."""
    extensions = execution["extensions"]
    case.update(execution["totals"])
    physical = case["physical_outputs"]
    case["custom_w"] = sum(item["applied"]["total_w"] for item in extensions.values())
    ids = {item["type"]: key for key, item in nodes.items() if item["type"] not in CUSTOM}
    tb_id = ids.get("loads.total_balance")
    post_tb = execution["post"]
    tb_totals = execution.get("balance_totals", {}).get(tb_id) if tb_id else None
    privacy: PrivacyContext = plan["privacy"]
    local_boundary = physical.get("effective_boundaries", {}).get("local_boundary_modified", False)
    balance_terms = _balance_terms(physical, options)
    structural_scale = options.get("transform_plan", {}).get("total_term_scales", {}).get("structural", 1.0)
    values = _builtin_values(
        case, options, extensions, physical, privacy, balance_terms=balance_terms,
        post_tb=post_tb, balance_total_w=tb_totals["total_w"] if tb_totals else None,
    )
    records, overlay, edges = {}, {}, {}
    sources, excluded = [], []
    by_kind = {}
    pub_id = privacy.public_id
    private_nodes = privacy.private

    for key in private_nodes:
        kind = nodes[key]["type"]
        for section in DETAIL_OWNERS.get(kind, ()):
            case["detail_breakdown"].pop(section, None)
        if kind == "structure.skin_band":
            for segment in case["segments"]:
                segment.pop("traces", None)
        if kind == "glazing.solve":
            if isinstance(case.get("solar_effective_area_m2"), dict):
                case["solar_effective_area_m2"].pop("direction", None)
            glazing_trace = case.get("node_traces", {}).get("glazing.solve")
            if isinstance(glazing_trace, dict) and isinstance(glazing_trace.get("section"), dict):
                glazing_trace["section"].pop("direction", None)
    physical["equipment_by_zone"] = tuple(
        fsum(device[zone] for key, device in options["devices"].items()
             if key not in private_nodes and states[key]["status"] in ("active", "defaulted"))
        for zone in ("cockpit_w", "cabin_w")
    )
    physical["equipment"] = sum(physical["equipment_by_zone"])
    for name, kind, title in BRANCHES:
        node_id = ids.get(kind)
        if node_id is None:
            continue
        if name in case["branches_w"]:
            prod_left, prod_right = physical["branches_by_zone"][name]
            included = name in options["structure_terms"] and "structural" in balance_terms
            if included:
                left, right = prod_left * structural_scale, prod_right * structural_scale
                total = case["branches_w"][name] * structural_scale
        else:
            prod_left, prod_right = physical[name + "_by_zone"]
            included = name in balance_terms
            if included:
                term = balance_terms[name]
                left, right, total = term["cockpit_w"], term["cabin_w"], term["value"]
        if included:
            sources.append({**_source(name, pub_id(node_id), title, total, left, right, "passed"),
                            "port": PHYSICAL_PORTS[name], "source_type": kind,
                            "category": "structural" if name in case["branches_w"] else name})
        else:
            excluded.append({"node_id": pub_id(node_id), "label": title, "source_type": kind,
                             "port": PHYSICAL_PORTS[name], "reason": states[node_id]["reason"] or "未接入汇总",
                             **({} if node_id in private_nodes else {
                                 "cockpit_w": prod_left, "cabin_w": prod_right, "total_w": prod_left + prod_right})})
        by_kind.setdefault(kind, (prod_left, prod_right))
    physical_count = len(sources)
    by_kind["loads.structure"] = case["structural_cockpit_w"], case["structural_cabin_w"]
    by_kind["loads.total_balance"] = (
        (tb_totals["cockpit_w"], tb_totals["cabin_w"]) if tb_totals else (case["cockpit_w"], case["cabin_w"])
    )

    limited = privacy.disclosures(plan, execution, options["connected_devices"])

    def visible(source: str, port: str) -> bool:
        """Respect the publication boundary of each contributing port."""
        return source not in limited or port in limited[source]

    def source_metadata(key: str, device: bool) -> dict:
        """Identify the actual collected outlet before the original ID is masked."""
        ports = plan["balance_ports"].get(key, set())
        port = next(iter(ports)) if len(ports) == 1 else ("equipment_heat" if device else "total_w")
        return {"source_type": nodes[key]["type"], "category": "equipment" if device else "custom", "port": port}

    for key in execution["execution_order"]:
        node = nodes[key]
        kind = node["type"]
        spec = registry.get(kind)
        state = states[key]
        status = "passed" if state["status"] == "active" else state["status"]
        slots = []
        for slot in spec.strategy_slots:
            chosen = options["strategies"].get(slot.interface_id, slot.default_strategy_id)
            strategy = strategies.get(slot.interface_id, chosen)[0]
            slots.append({"interface_id": slot.interface_id, "strategy_id": chosen, "label": strategy.title})
        strategy_id = slots[0]["strategy_id"] if slots else kind
        title = spec.title
        reason = state["reason"]
        is_private_node = key in private_nodes
        if kind in CUSTOM:
            config = plan["custom_configs"][key]
            is_private = is_private_node
            title = spec.title if is_private else config["label"]
            extension = extensions.get(key, {})
            delta = extension.get("outputs", {})
            unit = config.get("unit", "W")
            out_unit = "-" if is_private and unit != "W" else unit
            if is_private:
                text = notation = "Φ_{private}"
                inputs = []
                outputs = [field("value", None, out_unit, "节点输出")]
            else:
                hidden_vars = {name for ref, (_, names) in plan["consumed"][key].items()
                               if not visible(*ref.rsplit(".", 1)) for name in names}
                text, notation, inputs, outputs = _custom_values(kind, config, extension, case, hidden_vars=hidden_vars)
            if key in limited:
                outputs[0]["value"] = extension["applied"]["total_w"] if extension.get("included") else None
            if extension.get("included"):
                gain = extension["applied"]
                sources.append({**_source(pub_id(key), pub_id(key), title, gain["total_w"], gain["cockpit_w"],
                                          gain["cabin_w"], status), **source_metadata(key, False)})
            else:
                if extension.get("relayed"):
                    reason = reason or "已串联至下游公式，不重复直计总载荷"
                else:
                    reason = reason or ("总平衡未启用" if not options["terminal"] else "仅输出，不计入总载荷")
                excluded.append({"node_id": pub_id(key), "label": title, "reason": reason})
            for zone, label in (("cockpit_w", "驾驶舱输出"), ("cabin_w", "客舱输出")):
                value = delta.get(zone, 0.0) if visible(key, zone) else None
                outputs.append(field(zone, value, out_unit, label))
        elif kind in TRANSFORM:
            transform = plan["transform_plan"]["transform_traces"][key]
            ref = transform["source"]
            status = execution["nodes"][key]["status"]
            if status == "bypassed":
                reason = "变换已停用，恒等透传"
            temperature = kind == "transform.temperature_bias"
            unit = "°C" if temperature else "W"
            title = node["config"].get("label", spec.title)
            text = notation = EQUATIONS[kind]
            source, port = ref.rsplit(".", 1)
            source_visible = visible(source, port)
            if nodes[source]["type"] in TRANSFORM and source_visible:
                # An identity relay must preserve the preceding port's publication boundary.
                source_visible = records[pub_id(source)]["outputs"][0]["value"] is not None
            incoming = execution["artifacts"].get(ref) if source_visible else None
            outgoing = execution["artifacts"].get(key + ".output") if source_visible and visible(key, "output") else None
            inputs = [field("input", incoming, unit, "输入温度" if temperature else "输入热流"),
                      field("offset_k", transform["offset_k"], "K", "温度偏置") if temperature
                      else field("factor", transform["factor"], "-", "热流倍率")]
            outputs = [field("output", outgoing, unit, "输出温度" if temperature else "输出热流")]
            if outgoing is not None and key + ".output" in execution["artifact_splits"]:
                left, right = execution["artifact_splits"][key + ".output"]
                outputs.extend([field("cockpit_w", left, "W", "驾驶舱"), field("cabin_w", right, "W", "客舱")])
        elif kind == "loads.equipment":
            equipment_config = node["config"]
            is_private = is_private_node
            if not is_private:
                title = equipment_config.get("label", spec.title)
            device = options["devices"][key]
            applied = options["connected_devices"].get(key)
            inputs = [] if is_private else [field("P_" + zone, device[zone], "W", label)
                                            for zone, label in (("cockpit_w", "驾驶舱设备功率"), ("cabin_w", "客舱设备功率"))]
            outputs = []
            for name, label in (("equipment_heat", "设备功率"), ("cockpit_w", "驾驶舱"), ("cabin_w", "客舱")):
                if is_private:
                    eq_val = (
                        None if applied is None
                        else (applied[name] if (name == "equipment_heat" or visible(key, name)) else None)
                    )
                else:
                    eq_val = device[name] if status in {"passed", "defaulted"} else 0.0
                outputs.append(field(name, eq_val, "W", label))
            if applied is not None:
                sources.append({**_source(pub_id(key), pub_id(key), title, applied["equipment_heat"], applied["cockpit_w"],
                                          applied["cabin_w"], status), **source_metadata(key, True)})
            else:
                reason = reason or "未接入总热平衡"
                excluded.append({"node_id": pub_id(key), "label": title, "reason": reason})
            text = notation = "Φ_E=P_{cockpit}+P_{cabin}"
        elif kind in values:
            inputs, outputs = values[kind]
            text = notation = _equation(kind, case, options)
            if kind in by_kind:
                left, right = by_kind[kind]
                outputs.extend([field("cockpit_w", left, "W", "驾驶舱"), field("cabin_w", right, "W", "客舱")])
            if kind in ("loads.structure", "loads.total_balance"):
                target = "Φ_{struct}" if kind == "loads.structure" else "Φ_{total}"
                text = notation = target + "=" + ("+".join(i["name"] for i in inputs) or "0")
            elif kind == "partition.endwall" and "partition.transfer" not in (options.get("plugin_strategies") or {}):
                mode = "Φ_4" if options["partition_strategy"] == "endwall_b1_4frame" else "Φ_4+Φ_{26}"
                text = notation = f"Φ_{{end}}={mode}, " + notation
        else:
            runtime_node = execution["nodes"].get(key, {})
            raw_out = runtime_node.get("outputs", {})
            inputs = []
            if not is_private_node:
                for target, ref in plan["incoming"][key]:
                    port = spec.port(target, output=False)
                    value = execution["artifacts"].get(ref) if visible(*ref.rsplit(".", 1)) else None
                    inputs.append(field(target, value, port.unit))
            outputs = [field(p.name, raw_out.get(p.name) if visible(key, p.name) else None, p.unit)
                       for p in spec.outputs] or [field("status", status, "-", "插件状态")]
            text = notation = "Φ_{plugin}"
        if is_private_node:
            title = spec.title
            inputs = []
            if kind in TRANSFORM or (kind in values and kind != "loads.equipment"):
                outputs = [field("value", None, "-", "节点输出")]
                text = notation = "Φ_{private}"
        raw = case["node_traces"].get(kind, {}) if status == "passed" and not is_private_node else {}
        iterations, paths, converged = _iteration_history(raw)
        warnings = []
        if not converged:
            status = case["status"] = "warning"
            reason = f"达到 {options['max_iterations']} 轮上限，未收敛"
            warnings.append(reason)
        if kind == "loads.ua" and abs(case["t_skin_c"] - case["t_cabin_c"]) < 5:
            warnings.append("小温差会放大地板、端隔板与蒙皮的边界差异，温差为零时 UA 无定义。")
        if kind == "loads.ua" and local_boundary and not is_private_node:
            warnings.append("包含局部蒙皮边界修正，当前 UA 为参考温差下的等效热导指标。")
        if key in privacy.aliases and not is_private_node:
            notation = render_masked_notation(text, lambda name: privacy.text(key, name))
            text = privacy.text(key, text)
            inputs = [{**i, "name": privacy.text(key, i["name"]), "label": privacy.text(key, i["label"])}
                      for i in inputs]
        summary = reason or ("已收敛" if iterations and iterations[-1]["accepted"] else "已计算")
        strategy_title = "、".join(slot["label"] for slot in slots) or spec.title
        formula = rendered(notation)
        metrics = inputs if kind in TRANSFORM or kind == "structure.skin_band" else (outputs[1:] or inputs)
        card = {"formula_mathml": formula, "formula_text": text, "strategy_label": strategy_title,
                "value_text": display(outputs[0]), "status_text": summary,
                "key_metrics": [{"label": item["label"], "value": display(item)} for item in metrics[:3]]}
        substitutions = list(inputs)
        if not is_private_node and kind == "structure.skin_band" and options["gap_strategy"] == "fixed_h":
            substitutions.append(field("h_fixed", options["fixed_gap_h_w_m2_k"], "W/(m² K)", "给定气隙系数"))
        if not is_private_node and kind == "glazing.solve":
            substitutions.append(field("solar_effective_area_m2", round(case["solar_effective_area_m2"]["total"], 6), "m²"))
        out_key = pub_id(key)
        trace_id = f"{case['scenario_id']}:{out_key}"
        symbol_key = tuple((item["name"], item["label"], item["unit"]) for item in substitutions + outputs)
        # Symbols repeat for almost every point. Share per run so redaction copies each table once.
        symbol_tables = options.setdefault("symbol_tables", {})
        symbol_id = kind, symbol_key
        if symbol_id not in symbol_tables:
            symbols = {code: {"symbol": code, "name": name, "unit": unit} for code, name, unit in symbol_key}
            for symbol, name, unit in GLOSSARY.get(kind, ()):
                symbols.setdefault(symbol, {"symbol": symbol, "name": name, "unit": unit})
            symbol_tables[symbol_id] = list(symbols.values())
        records[out_key] = {
            "iteration_paths": paths, "converged": converged, "max_iterations": options["max_iterations"],
            "gap_delta_r_tolerance": options["gap_delta_r_tolerance"],
            "trace_id": trace_id, "node_id": out_key, "node_type": kind, "title": title,
            "strategy_id": strategy_id, "strategy_title": strategy_title, "active_subnodes": slots,
            "status": status, "status_summary": summary, "inputs_grouped": [{"group": "计算输入", "items": inputs}],
            "outputs": outputs, "formula_text": text, "formula_notation": notation, "formula_mathml": formula,
            "symbols": symbol_tables[symbol_id],
            "substitutions": substitutions, "iterations": iterations, "warnings": warnings,
            "provenance": provenance, "report_anchor": "workflow-" + trace_id,
            "downstream_node_ids": [pub_id(d) for d in plan["downstream_impact"][key]], "hover_summary": card,
        }
        if raw.get("section") is not None:
            records[out_key]["section"] = raw["section"]
        if local_boundary and kind in {"structure.skin_band", "loads.ua"} and not is_private_node:
            records[out_key]["local_boundary_modified"] = True
        overlay[out_key] = {"status": status, "badge_value": card["value_text"], "subtitle": summary,
                            "skipped_reason": reason if status in {"disabled", "skipped"} else "",
                            "active_subnodes": slots, "hover_card": card, "converged": converged}
    for edge_id, (src, port, dst, _) in plan["endpoints"].items():
        active = all(overlay[pub_id(k)]["status"] in {"passed", "defaulted", "warning", "bypassed"} for k in (src, dst))
        trace = records[pub_id(src)]
        port_names = {"solar_heat": "Φ_sol", "ambient_temperature": "t_a", "cabin_temperature": "t_c",
                      "skin_temperature": "t_s", "stringer_heat": "Φ_stringer"}
        identifier = port_names.get(port, port)
        out = next((item for item in trace["outputs"] + trace["substitutions"] if item["name"] == identifier),
                   trace["outputs"][0])
        if active and trace["node_type"] not in TRANSFORM and f"{src}.{port}" in execution["artifacts"]:
            src_node = nodes[src]
            src_private = src in privacy.private
            edge_unit = out["unit"] if out["unit"] not in ("", "-") else "W"
            if src_node["type"] == "custom.formula":
                raw_unit = plan["custom_configs"][src].get("unit", "W")
                edge_unit = ("W" if raw_unit == "W" else "-") if src_private else raw_unit
            edge_val = None if not visible(src, port) else execution["artifacts"][f"{src}.{port}"]
            out = field(port, edge_val, edge_unit)
        edges[edge_id] = {"active": active, "label": display(out) if active else "未计入",
                          "heat_w": out["value"] if active and out["unit"] == "W" else None, "skipped": not active}
    _balance_sources(sources, case, physical_count)
    contributions = {}
    for category in ("structural", "solar", "personnel", "equipment", "custom"):
        items = [s for s in sources if s["category"] == category]
        contributions[category] = {k: fsum(s[k] for s in items) for k in ("cockpit_w", "cabin_w", "total_w")}
        case[category + "_applied_w"] = contributions[category]["total_w"]
    dt = case["t_skin_c"] - case["t_cabin_c"]
    numerator = physical.get("ua_numerator_breakdown")
    if not isinstance(numerator, dict):
        branches = case["branches_w"]
        numerator = {"wall_w": fsum(branches[k] for k in ("skin_band", "frame_stringer", "glazing")),
                     "floor_w": branches["floor"], "partition_w": branches["endwall"]}
    physical.update(ua_numerator_breakdown=numerator, ua_total_w_k=case["ua_total_w_k"],
                    ua_cockpit_w_k=case["ua_cockpit_w_k"], ua_cabin_w_k=case["ua_cabin_w_k"])
    case.update(delta_t_k=dt, small_delta_t=1e-12 < abs(dt) < 5.0, zero_delta_t=abs(dt) <= 1e-12,
                opposite_sign_zones=case["cockpit_w"] * case["cabin_w"] < 0,
                ua_numerator_breakdown=numerator, applied_contributions=contributions,
                excluded=excluded, final_totals={k: case[k] for k in ("cockpit_w", "cabin_w", "total_w")})
    for entry in sources:
        entry["status"] = overlay[entry["node_id"]]["status"]
    case["converged"] = all(item["converged"] for item in records.values())
    targets = [{"id": name, "label": label, "total_w": case[name+"_w"], "value": case[name+"_w"]}
               for name, label in (("cockpit", "驾驶舱"), ("cabin", "客舱"))]
    sankey = {"sources": sources, "targets": targets, "excluded": excluded}
    pub_states = {pub_id(key): state for key, state in states.items()}
    case.update(node_traces=records, graph_overlay={"nodes": overlay, "edges": edges, "sankey": sankey},
                sankey=sankey, workflow_node_states=pub_states, workflow_strategies=options["strategies"])
    return case
