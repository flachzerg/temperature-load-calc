# 《飞行器环境控制》第三章待扩展公式与参数全量调研

> 来源教材：[（公开）飞行器环境控制_寿荣中 何慧姗 编著(1).pdf](file:///D:/Desktop2/temperature-load-calc/docs/（公开）飞行器环境控制_寿荣中%20何慧姗%20编著(1).pdf)（第三章《3 座舱热载荷》，印刷页 62–113 / PDF 页 63–114；跨章补充 §1.2、§2.4、§5.2–5.3、§10.1）
> 对照基线：`AircraftModel vnext-1`（`schema.py` / `adapter.py` / `resolver.py` / `parametric_run.py` / `floor.py` / `partitions.py` / `handoff.py`）

---

## 1. 第三章完整章节与热/湿载荷分项覆盖总览

| 教材节号 | 内容 / 分项 | 公式号 | 印刷页 / PDF 页 | `vnext-1` 覆盖状态 | 现状说明 |
|---|---|---|---|---|---|
| 3.1 | 稳态总热平衡 $\Phi_T = \Phi_W+\Phi_B+\Phi_S+\Phi_R+\Phi_P+\Phi_E+\Phi_D+\Phi_L$ | (3-1) | 62–63 / 63–64 | **部分实现** | 汇总壁/窗/地板/隔板/人员/设备，缺 $\Phi_R$、$\Phi_D$、$\Phi_L$ |
| 3.1.1-1(1) | 简单组合外壁 + 框/桁条肋片 $\Phi_W = \Phi_1+\Phi_2$ | (3-2)–(3-12) | 64–66 / 65–67 | **已实现** | `net_skin` / `rib` / `stringers` 分层导热与肋片效率已纳入 |
| 3.1.1-1(2) | 带静止空气夹层组合外壁（自然对流 + 辐射迭代） | (3-13)–(3-25) | 66–68 / 67–69 | **部分实现** | `handoff.air_h` 缺少腔高 $h$（误用 `delta_m**(1/9)` 而非 `(delta_m/h)**(1/9)`），缺水平/倾斜式 (3-19)/(3-20)，未标记 $2000 < Gr' \le 2\times 10^4$ 过渡区 |
| 3.1.1-1(3) | 内有空气流动的夹层组合外壁（强迫通风夹层） | (3-26)–(3-39) | 68–71 / 69–72 | **未实现** | 无夹层沿程温变、排气效率 $\eta_d$ 及逆向暖风送入模型 |
| 3.1.1-2 | 透明表面太阳辐射 $\Phi_S = \tau q_s A_p$ 与多层透射率 | (3-40)–(3-42) | 71–73 / 72–74 | **部分实现** | 缺多层 $\tau_i,\rho_i$ 多次反射与吸收二次放热项；散射/地面云层反照率为教材外工程扩展 |
| 3.1.1-3(1) | 简单组合隔舱壁 $\Phi_B$（含边缘肋片） | (3-43)–(3-46) | 72–74 / 73–75 | **部分实现** | `handoff.py` 仅对 B4/B26 实现；`partitions.py` `_u_value` 缺双侧膜阻、合并金属与隔热导热系数、漏掉边缘肋片项 |
| 3.1.1-3(2) | 带空气夹层的地板与地板梁肋片 | (3-47)–(3-58) | 74–76 / 75–77 | **已实现** | `floor.py` `_solve_textbook_beam_fin` 已按开尔文加权二分法实现 |
| 3.1.1-4 | 座舱壁内表面之间长波辐射 $\Phi_R$ | (3-59), (3-59′), (3-60) | 76 / 77 | **未实现** | 缺内表面辐射角系数、非对称内壁温差与发射率耦合 |
| 3.1.2-1 | 人体热载荷 $\Phi_P$（显热 + 潜热/散湿） | 图 3-12, 表 3-1 | 77–78 / 78–79 | **部分实现** | 仅显热线性项；缺活动等级、潜热/散湿量、开式/再循环制冷区别 |
| 3.1.2-2 | 电子与电气设备热载荷 $\Phi_E = \sum 1000 P_i(1-\eta_i)$ | (3-61), 表 3-2 | 78 / 79 | **部分实现** | 仅集中 `equipment_w`；缺额定功率 $P_i$、效率 $\eta_i$、占空比、排风去向 |
| 3.1.2-3 | 热空气防冰装置热载荷 $\Phi_D$（平/曲面射流） | (3-62)–(3-65) | 78–80 / 79–81 | **未实现** | 无喷口流量、射流温度衰减与局部换热系数 $h_j$ |
| 3.1.2-4 | 空气泄漏热载荷 $\Phi_L = q_{m,L} c_p (t_c - t_L)$ | (3-66) | 79–80 / 80–81 | **未实现** | 无漏气流量、漏气位置温度、密封缝隙模型 |
| 3.1.3-1 | 蒙皮外表面热平衡 $t_s$ 与恢复温度 $T_e$ | (3-67)–(3-69) | 80–81 / 81–82 | **部分实现** | `flight` 模式调用 `handoff.flight_skin` 绕过 `recovery_factor`；`ground` 用经验华氏公式，未联立 (3-67)/(3-68) 外辐射+对流平衡 |
| 3.1.3-2 | 舱内/邻舱对流换热系数 $h_c, h_a$ | (3-70)–(3-75), 表 3-3 | 82–83 / 83–84 | **部分实现** | `velocity` 模式 `10.86+4.98v` 缺密度修正 $\sqrt{\rho_c/\rho_0}$（(3-71)），无邻舱 $h_a$ 独立公式 |
| 3.1.3-3 | 舱外对流换热系数 $h_o$ 与 Eckert 参考温度 | (3-76), (3-76′), (3-77) | 83–84 / 84–85 | **未实现** | 无层流/湍流局部平板 $Nu$ 及可压缩参考温度 $T^*$ |
| 3.1.4 | 稳态热载荷近似估算回归式 | (3-78)–(3-80) | 92 / 93 | **未实现** | 概念阶段早期校验参考 |
| 3.2.1 | 非绝热壁瞬态热载荷（$Bi < 0.1$ 集总热容：蒙皮/框桁/隔板/地板） | (3-81)–(3-98) | 93–97 / 94–98 | **未实现** | §3.2 瞬态模块覆盖率为 0% |
| 3.2.2-1 | 绝热壁瞬态传热（$Bi > 0.1$，$t_c, h_i$ 恒定） | (3-99)–(3-108) | 98–100 / 99–101 | **未实现** | 无傅里叶数 $Fo$、特征值级数解及 $F_1(Bi,\xi,Fo)$ |
| 3.2.2-2 | 制冷能力恒定时座舱瞬时温升（含设备热容 $m_E c_E$、壁温滞后 $\Psi$） | (3-109)–(3-129) | 100–109 / 101–110 | **未实现** | 无多壁面叠加、非均质等效 $(a/\delta^2)_{\text{eff}}$、设备热容与 $\Psi$ 修正 |
| 3.2.2-3 | 一般变边界条件瞬态隐式有限差分法 | (3-130)–(3-131), (3-99″) | 109–111 / 110–112 | **未实现** | 无飞行剖面驱动的一维隐式差分（追赶法）求解器 |
| 跨章 §1.2 / §10.1 | 湿空气物性、座舱湿平衡与增/除湿量 | (1-15)–(1-27), (10-1)–(10-8) | 11–19, 302–306 | **未实现** | 无湿度、潜热与凝结负荷计算 |
| 跨章 §2.4 | 座舱允许漏气率参考 | — | 53–56 / 54–57 | **未实现** | 美标 `0.342 V^(2/3)+0.23 kg/min`（$V<8.5\text{ m}^3$）、苏标 `6–12 kg/(h·m³)` |
| 跨章 §5.2–5.3 | 热空气/电加热壁板与风挡防冰除雾 | — | 137–141 / 138–142 | **未实现** | 电热丝网/导电膜风挡功率可达 $1.5\text{ W/cm}^2$，内表面控温 28–32 °C |

---

## 2. 飞机本体（Aircraft Model）待扩展参数清单

| 所属实体 | 待扩展参数（建议字段与 SI 单位） | 对应物理作用 / 教材依据 |
|---|---|---|
| `materials[]` | `density_kg_m3` ($\rho$), `specific_heat_j_kg_k` ($c$), `thermal_diffusivity_m2_s` ($a=\lambda/(\rho c)$), `emissivity_ir` ($\varepsilon$), `solar_absorptivity` ($\alpha_{sw}$) | 透传材料源数据，支撑瞬态热容与外/内表面辐射 |
| `zones[]` | `volume_m3` ($V$), `thermal_mass_j_k` ($mc_p$), `pressure_pa` / `nominal_delta_p_pa`, `air_exchange_mode` (`fresh_only`/`recirculating`), `target_rh` | 漏气率估计（§2.4）、密度修正 $\sqrt{\rho_c/\rho_0}$、湿平衡与瞬态储能 |
| `segments[].wall` / `air_gaps` | `cavity_height_m` ($h$), `orientation` (`vertical`/`horizontal_hot_below`/`horizontal_hot_above`/`inclined`), `tilt_deg`, `emissivity_outer`/`emissivity_inner`；通风夹层：`is_ventilated`, `channel_width_m` ($l$), `flow_length_m` ($b$), `rib_fin_height_m` ($L$), `flow_direction` | 修复气隙腔高与倾角 (3-16)–(3-20)；支持强迫通风夹层 (3-26)–(3-39) |
| `segments[].wall`（外表面） | `outer_emissivity` ($\varepsilon_o$), `outer_solar_absorptivity` ($\alpha_{sw}$), `characteristic_length_x_m` ($x$), `boundary_layer_regime`, `projected_area_ratio` ($A_p/A$) | 蒙皮外辐射+对流热平衡 (3-67)–(3-68) 与外流 $h_o$ (3-76)/(3-76′) |
| `segments[]`（内表面辐射） | `inner_surface_area_m2` ($A_u$), `inner_emissivity` ($\varepsilon_u$), `view_factor_matrix` / `radiative_target` + $\varphi_{ij}$ | 内表面间长波辐射 $\Phi_R$ (3-59)–(3-60) |
| `partitions[]` | 分离 `metal_thickness_m`, `metal_conductivity_w_m_k`, `insulation_thickness_m`, `insulation_conductivity_w_m_k`；增 `perimeter_m` ($u$), `edge_fin_geometry`, `adjacent_h_w_m2_k` ($h_a$), `adjacent_kind` | 修复双侧膜阻与边缘肋片 (3-43)–(3-46)，支撑邻舱/设备舱/燃油箱隔壁 |
| `windows[]` | 多层栈 `layers[]`（`thickness_m`, `material_id`, `transmittance_tau`, `reflectance_rho`, `absorptance_alpha`）、`inner_secondary_heat_fraction`, `has_gap_airflow`, `projected_area_mode` | 多层玻璃多次反射 (3-41)、吸收二次放热及双层通气观测窗 |
| `internal_loads[]` | 人员：`role`, `activity_level`, `body_area_m2`；设备：`rated_power_w` ($P_i$), `efficiency` ($\eta_i$), `thermal_mass_j_k` ($m_E c_E$), `heat_transfer_area_m2` ($A_E$), `cooling_routing`, `duty_cycle` | 人体潜热/散湿、设备净发热 (3-61) 与瞬态蓄热 (3-122)–(3-126) |
| `deicing_systems[]`（新实体） | `type` (`hot_air_jet`/`electric_film`/`electric_wire`), `surface_ref_id`, `geometry`, `slot_width_b_m` ($b$), `jet_length_x_m` ($x$), `heat_area_m2` ($A_j$), `max_power_density_w_m2`, `target_inner_temp_c` | 热空气防冰 (3-62)–(3-65) 与电热风挡/壁板除雾（§5.2–5.3） |
| `leakage_paths[]`（新实体） | `zone_id`, `location_type`, `equivalent_orifice_area_m2` ($C_d A_e$) / `allowable_leak_rate_kg_s`, `ref_delta_p_pa` | 空气泄漏热载荷 $\Phi_L$ (3-66) 与 §2.4 校核 |
| `ducts[]`（新实体） | `zone_id`, `supply_inlet_port`, `duct_surface_area_m2`, `duct_u_w_m2_k`, `recirculation_ratio`, `sidewall_velocity_model` | 送风管散热、壁面风速-流量耦合与再循环湿平衡 |
| `thermal_defaults` | `cabin_h_correlation`, `adjacent_bay_h_w_m2_k`, `reference_density_kg_m3` ($\rho_0$) | 统一内外/邻舱对流关联式与密度修正 |

---

## 3. 运行工况（Scenario / Operating Condition）待扩展参数清单

| 工况维度 | 待扩展参数（建议字段与 SI 单位） | 对应公式 / 适用场景 |
|---|---|---|
| 太阳辐射与天球边界 | `solar_direct_w_m2` ($q_s$), `solar_diffuse_w_m2`（外扩）, `ground_cloud_albedo`（外扩）, `sun_azimuth_deg`/`sun_elevation_deg`, `sky_effective_temp_k` ($T_{\text{eff}}$), `ground_temp_k` ($T_g$), `ground_emissivity` ($\varepsilon_g$) | (3-67)/(3-68) 外表面辐射边界 |
| 大气湿度与潜热 | `ambient_rh` ($\varphi_h$) / `ambient_humidity_ratio` ($d_h$), `ambient_pressure_pa`, `include_latent_load`, `recirc_dehumidifier_bypass_X` | §1.2 (1-19)–(1-23)、§10.1 (10-1)–(10-8)、MIL-STD-210A 湿热包线 |
| 气动加热与高速边界 | `mach`, `altitude_m`, `ambient_temp_c`, `recovery_factor_mode`, `skin_boundary_solver`, `ground_wind_speed_m_s` | (3-67)–(3-69)、(3-76)–(3-77) |
| 引气与通风状态 | `bleed_supply_flow_kg_s` ($q_m$), `supply_inlet_temp_c` ($t_{\text{in}}$), `recirculation_flow_kg_s` ($q_{m,r}$), `vent_gap_flow_kg_s`, `vent_gap_inlet_temp_c`, `cooling_capacity_w` | (3-33)–(3-39)、(3-73)–(3-74)、(3-109)、(10-1) |
| 防冰 / 除雾 / 壁板加热 | `deicing_active`, `jet_mass_flow_kg_s` ($q_{m,j}$), `jet_inlet_temp_c` ($t_{\text{in},j}$), `electric_heat_power_w`, `electric_duty_cycle` | (3-62)–(3-65) 及 §5.2–5.3 |
| 人员与设备运行状态 | `occupancy_fraction`, `activity_profile`, `avionics_load_fraction`, `equipment_duty_overrides` | §3.1.3-4 极端热/冷状态组合、表 3-2 |
| 泄漏与非气密邻舱边界 | `leak_mass_flow_kg_s` ($q_{m,L}$) / `cabin_delta_p_pa`, `leak_boundary_temp_c` ($t_L$), `adjacent_bay_temps_c` | (3-66) 与 (3-43) 邻舱边界 |
| 瞬态飞行剖面 | `profile_points[]`（`time_s`, `altitude_m`, `mach`, `ambient_temp_c`, `solar_w_m2`, `supply_flow_kg_s`, `supply_temp_c`, `cooling_capacity_w`, `internal_heat_w`）或指数激励 `delta_T_k`, `time_constant_C_1_s` | §3.2.1 (3-84)、§3.2.2 (3-100)/(3-130)–(3-131) |

---

## 4. 现行代码优先核查的 4 处稳态偏差与分阶段路线

### 优先核查的 4 处偏差
1. `partitions.py` `_u_value`：缺邻舱对流膜阻 `1/h_a`、合并金属/隔热导热系数、漏掉式 (3-43)–(3-46) 边缘肋片（`handoff.py` 仅在 B4/B26 实现）。
2. `handoff.py` `air_h`：使用 `delta_m**(1/9)` 漏掉腔高 `h`（应为 `(delta_m/h)**(1/9)`），缺水平/倾斜式 (3-19)/(3-20)，未对 $2000<Gr'\le 2\times 10^4$ 发出过渡区警告。
3. `parametric_run.py` `_aircraft_case`：`flight` 模式被 `handoff.flight_skin` 覆盖而绕过 `recovery_factor`；`ground` 模式采用经验华氏公式而非求解 (3-67)/(3-68)。
4. `workflow_parameters.py` `10.86+4.98v` 缺密度修正 $\sqrt{\rho_c/\rho_0}$（(3-71)），且 `adapter.py` 未将材料 $\rho, c, \varepsilon$ 透传到 `vnext-1`。

### P1 / P2 渐进路线
- **P1（稳态精度闭环与低风险 Schema 预留）**：修复上述 4 处偏差；补齐 $h_o$（(3-76)/(3-76′)/(3-77)）、蒙皮外热平衡 (3-67)/(3-68)、内壁辐射 $\Phi_R$ (3-59)–(3-60)、泄漏 $\Phi_L$ (3-66) 与设备净功率 (3-61)；在 `materials[]`/`zones[]` 预留可选物理属性字段。
- **P2（多物理场耦合与瞬态仿真）**：通风夹层 (3-26)–(3-39)、多层玻璃反射/吸收二次放热、热空气/电热防冰 (3-62)–(3-65)、湿平衡与潜热 (1-19)–(1-23)/(10-1)–(10-8)、瞬态集总热容 (3-81)–(3-98) 与变边界一维隐式有限差分 (3-99″)/(3-130′)/(3-131′)。
