# Design: Data-Model-First Architecture for Ch.3 Physics, Visual Switches & Bezier Canvas (Rev 2 — Post-Astra Audit)

## 1. 第一性原理：工作流编排在数据模型中的归属与单一真源边界

工程文档（`ProjectDocument`）由三个严格正交的一等域对象组成：

```text
ProjectDocument
├── model (AircraftModel)            ── 飞机本体：固有几何、分层材料热物性、结构拓扑、固有硬件
├── scenario_sets (ScenarioSet[])    ── 运行工况：外部大气、天球/地面辐射边界、飞行剖面时间序列、运行控制状态
└── workflow (CalculationPlan)       ── 计算编排与求解规约（Workflow Orchestration 归属此处）
    ├── id, version
    ├── nodes[], edges[]             ── 计算图 DAG 拓扑
    ├── options (PhysicsOptions)     ── 声明式物理分项开关、公式口径选择与瞬态配置
    └── strategies{}                 ── 既有 v2 交接包策略槽位（与 options 严守职责边界，不做双向同步）
```

### 权威来源矩阵（解决 B2，零冲突）
| 工程类型 | 唯一权威来源 | 兼容性保障 |
|---|---|---|
| `v2` / `v3 handoff` | 既有 `workflow.strategies` 与节点 `enabled`（如 `n22` 默认关闭）负责重叠项；`workflow.options` 负责新增第三章开关/口径 | 缺省 `options` 按原路径执行，164 组误差 `< 5e-9 W`；重复声明且冲突时显式报错 |
| `v3 parametric` / `vnext-1` | `workflow.options` 为唯一计算口径权威；`workflow.strategies` 保持 `{}`，禁止以 `node.enabled=false` 关闭物理项 | 缺省 `options` 自动归约 `handoff_compat`（`equipment` 以实体表内容驱动），78 座客机 13 工况零回归 |
| `equipment_bay` / `legacy-v1` | 不注入任何座舱默认值、选项或 `physics_options_schema` | 严格维持跨领域隔离 |

### Schema 与校验入口（解决 B1）
- 在 `temperature_load/workflow.schema.json` 与 `temperature_load/project.v3.schema.json` 中显式声明 `workflow.options` 可选对象结构。
- `temperature_load/domains/thermal_cabin/physics_options.py` 提供纯函数 `normalize_physics_options(raw_options, *, base_profile="handoff_compat")` 与 `physics_options_schema()`，由 v2 `/api/open`、`workflow_io` 与 `ThermalCabinPack.compile` 共用，严格校验枚举、布尔、有限数及方法依赖，且**绝不原地改写历史文档**；执行链以实际请求传入的 `workflow` 为准。

---

## 2. 冻结接口契约（Wave W0 契约，Tracks 1–4 严格遵守）

### 2.1 `workflow.options` 冻结结构
```json
{
  "profile": "handoff_compat | ch3_steady_full | ch3_transient | custom",
  "switches": {
    "wall": true,
    "floor": true,
    "partitions": true,
    "glazing_conduction": true,
    "solar_radiation": true,
    "internal_radiation": false,
    "personnel": true,
    "equipment": true,
    "anti_icing": false,
    "leakage": false,
    "ventilated_gap": false,
    "transient": false
  },
  "methods": {
    "skin_boundary": "handoff_table | adiabatic_recovery | adiabatic_radiation_3_68 | coupled_balance_3_67",
    "exterior_h": "none | laminar_plate_3_76 | turbulent_plate_3_76p",
    "interior_h": "direct | velocity_linear_3_75 | density_corrected_3_71 | cabin_flow_3_73 | passenger_plate_3_72",
    "air_gap": "handoff_legacy | textbook_cavity_3_15_20 | ventilated_gap_3_36_39",
    "partition": "simple_1d | textbook_edge_fin_3_43",
    "glazing_optics": "single_transmittance | multilayer_reflection_3_41",
    "transient_solver": "lumped_bi_lt_01 | insulated_series_bi_gt_01 | implicit_fdm_profile"
  },
  "transient_config": {
    "duration_s": 3600.0,
    "dt_s": 60.0,
    "spatial_nodes": 12,
    "initial_temp_mode": "steady_start | ambient | cabin"
  }
}
```
注：`/api/workflows?api_version=5` 仅在 `thermal_cabin` 预设上返回 `physics_options_schema`（不污染 `equipment_bay`）。

### 2.2 第三章稳态物理内核 `ch3_physics.py` 修订规约（解决 B3 / I1）
全系统符号约定统一为 **进舱热流为正（W）**，并显式处理每处特殊情况：
1. **静止气隙自然对流（式 3-15~3-20）**：`solve_still_air_gap(thickness_m, t_hot_c, t_cold_c, *, cavity_height_m=0.5, orientation="vertical", tilt_deg=90.0, emissivity_eff=0.84)`。
   - 厚度 $\le 0$ 跳过返回 0 阻；等温辐射用 $\varepsilon_{\text{eff}}\sigma(T_1+T_2)(T_1^2+T_2^2)$ 消除相减抵消；
   - 竖直 $Gr'_\delta \le 2000 \Rightarrow Nu=1$；$2\times10^4 \le Gr'_\delta \le 2\times10^5 \Rightarrow 0.18\,Gr'^{1/4}(\delta/h)^{1/9}$；$2\times10^5 < Gr'_\delta \le 1.1\times10^7 \Rightarrow 0.065\,Gr'^{1/3}(\delta/h)^{1/9}$；$2000 < Gr'_\delta < 2\times10^4$ 采用对数插值并标注 `"engineering_extension:air_gap_transition_regime"`；超上限标注 `"out_of_range:air_gap_grashof"`；
   - 水平热面在下：$Gr'_\delta < 10^4 \Rightarrow Nu=1$（标注低 Gr 导热区）；$10^4 \le Gr' \le 4\times10^5 \Rightarrow 0.195\,Gr'^{1/4}$；$Gr' > 4\times10^5 \Rightarrow 0.068\,Gr'^{1/3}$；热面在上 $Nu=1$；倾斜按 $\sin^2\theta / \cos^2\theta$ 加权并标注工程扩展。
2. **强迫通风夹层（式 3-26~3-39）**：`solve_ventilated_gap(...)`。
   - 流量 $q_m \le 10^{-9}\text{ kg/s}$ 自动切回静止模型并标注告警；
   - 令 $x = \varphi b$，$\eta_d = 1 + \text{expm1}(-x)/x$（$x < 10^{-5}$ 用泰勒级数 $x/2 - x^2/6 + x^3/24$）；
   - 统一进舱为正：排气模式 $\Phi_{\text{in}} = (KA)\eta_d(t_s - t_c)$；逆向送风 $\Phi_{\text{in}} = (KA)\eta_d(t_s - t_c) + K_c A(t_{\text{in}} - t_c)(1 - \eta_d)$。
3. **多层透明面光学（式 3-41~3-42）**：`solve_multilayer_glazing(layers, irradiance_w_m2, projected_area_m2, *, secondary_inward_fraction=0.0)`。
   - 单层直接透传；多层计算 $\tau_{\text{eff}} = \frac{\prod\tau_i}{1-\prod\rho_i}$（保护分母 $> 10^{-9}$）、有效反射率 $\rho_{\text{eff}}$ 与吸收率 $\alpha_{\text{eff}} = \max(0, 1 - \tau_{\text{eff}} - \rho_{\text{eff}})$ 满足光学守恒，二次向舱放热 $q_{\text{sec}} = f_{\text{in}}\alpha_{\text{eff}} q_s A_p$。
4. **组合隔舱壁与边缘肋片（式 3-43~3-46）**：`solve_partition_edge_fin(...)`。
   - 分离金属 $(\delta_m, \lambda_m)$ 与隔热层 $(\delta_{\text{ins}}, \lambda_{\text{ins}})$，计入双侧膜阻 $1/h_c$ 与 $1/h_a$；
   - $A$ 严格为 $\text{m}^2$；$u \le 0$ 或 $\delta_m \le 0$ 关闭边缘肋片项；$m_b L_{\text{eff}} < 10^{-6}$ 时 $\eta_b = 1$；
   - **舱间隔板守恒拆账**：直接舱间传热记 $\pm Q_{\text{direct}}$（两舱抵消为 0），边缘肋片从蒙皮向两舱传入的 $Q_{\text{edge,left}}$、$Q_{\text{edge,right}}$ 记为外部源项 `bulkhead_edge`，不强行抵消。
5. **内表面长波辐射 $\Phi_R$（式 3-59~3-60）**：`solve_internal_radiation(...)`；使用无抵消形式 $h_r = \varepsilon_n \sigma(T_1+T_2)(T_1^2+T_2^2)$；标注 `replaces_convection=False`（独立辐射通道，避免与接收壁对流重复入账）。
6. **人员（图 3-12/表 3-1）与设备 $\Phi_E$（式 3-61）**：`solve_personnel_ch3(...)`（返回显热 `sensible_w`、潜热参考 `latent_w`、散湿量 `moisture_g_h`）与 `solve_equipment_ch3(...)`（$P_i(1-\eta_i)\cdot\text{duty}\cdot f_{\text{avionics}}$，区分 `to_cabin` 与 `exhausted`）。
7. **防冰射流 $\Phi_D$（式 3-62~3-65）与电热风挡（§5.2–5.3）**：`solve_anti_icing(...)`；按图 3-14 经验衰减函数 $\eta_j(x/b)$ 数值积分局部射流温度 $t_j(x)$ 与换热系数 $h_j(x)$；电热膜按 `inward_fraction` 计入向舱热流。
8. **空气泄漏 $\Phi_L$（式 3-66，解决 B3 符号）与 §2.4 校核**：`solve_air_leakage(mass_flow_kg_s, cabin_c, boundary_c, *, direction="outflow", cp=1005.0, cabin_volume_m3=None)`。
   - **冷气外泄（教材默认 `direction="outflow"`，例 3-1 = +108.8 W）**：$\Phi_L = q_{m,L} c_p (t_c - t_L)$（进入座舱冷量抵消 / 等效增加制冷负荷，与 `example_3_1.py:146` 一致）；
   - **外气渗入（`direction="inflow"`）**：$\Phi_L = q_{m,L} c_p (t_L - t_c)$；
   - 当提供 `cabin_volume_m3` 时返回 §2.4 美标/苏标允许漏气率对比诊断。
9. **外流 $h_o$（式 3-76/3-76′/3-77）、蒙皮热平衡（式 3-67/3-68）与舱内 $h_c$（式 3-70~3-75）**：
   - `solve_exterior_h(ambient_c, skin_c, recovery_c, mach, altitude_m, x_m, *, regime="turbulent", wind_speed_m_s=0.0)`：计算 Eckert 参考温度 $T^* = 0.28 T_h + 0.5 T_s + 0.22 T_e$ 及定性温度物性；地面静止无风（$Ma=0, v_{\text{wind}}\le 0.05$）切自然对流底值（如 $h_{o,\text{nat}}$）避免 $h_o=0$ 除零。
   - `solve_skin_balance(...)`：按单位面积残差（式 3-67 含 $K(t_s-t_c)$；式 3-68 仅忽略壁传热项），每轮同步更新 $T^*$、$h_o$ 与辐射项，采用括区间保护牛顿/二分混合求根，温差 $< 10^{-6}\text{ K}$ 且热流残差 $< 10^{-4}\text{ W/m}^2$ 双判据收敛；`sky_effective_temp_k` 显式来自工况参数（缺省按 `mode=="ground"` 取 `228 K`，高空巡航 `altitude_m > 0` 且 `mode=="flight"` 取 `0 K`，不设硬编码 5 km 魔法阈值）。
   - `solve_interior_h(...)`：严格区分式 `(3-73)/(3-74)` 的流量单位 **`kg/h`** 与能量平衡质量流量 **`kg/s`**；密度修正 `(3-71)` 计入 $\sqrt{\rho_c/\rho_0}$。
   - `estimate_steady_regression_3_78(...)`：实现式 `(3-78)–(3-80)` 单座歼击机地面经验回归并显式标注适用范围。

### 2.3 第三章瞬态物理内核 `ch3_transient.py` 修订规约（解决 B4）
1. **非绝热壁集总热容 `solve_transient_lumped(...)`**（$Bi = h\delta/\lambda \le 0.1$，式 3-81~3-98）：
   - 当 $|\zeta_s - C| < 10^{-9}\max(1, C)$ 时自动采用解析极限 $\Delta t_s(\tau) = \Delta T[1 - (1 + C\tau)e^{-C\tau}]$；
   - 计算框/桁条滞后 $\varphi_{\text{stringer}}, \varphi_{\text{frame}}$ 与隔板/地板集总响应。
2. **绝热壁一维级数与恒冷温升 `solve_transient_insulated_series(...)`**（$Bi > 0.1$，式 3-99~3-129）：
   - 恒舱温计算 $F_1(Bi,\xi,Fo)$；恒冷工况计算无量纲参数 **$A, B$ 与 $F_2(A,\xi,Fo), F_3(A,\xi,Fo)$**（式 3-112~3-115），支持非均质等效 $(a/\delta^2)_{\text{eff}}$、设备热容 $m_E c_E$ 与内壁温滞后 $\Psi = 0.0913 A + 0.7829/\xi$；
   - 特征方程 $\tan\mu_n = -\mu_n / Bi$ 在 $((n-\frac12)\pi, n\pi)$ 精确括根（$Bi \to 0$ 收敛至 $(n-\frac12)\pi$），$\xi \approx \mu_n^2$ 采用解析极限，按残差自适应截断项数（最多 60 项，残差 $< 10^{-10}$），禁止固定 10 项；
   - **黄金验证**：测试覆盖教材 **例 3-2**（720 s，书载座舱温升约 41.5 K）。
3. **变边界飞行剖面一维隐式有限差分 `solve_transient_implicit_fdm(...)`**（式 3-99″/3-130′/3-131′）：
   - 对多层壁面离散层间串联热阻与节点热容 $\rho_i c_i \Delta x_i$，并将式 `(3-124)` 规范为量纲一致的 $C_E(T_E^{n+1}-T_E^n)/\Delta t = h_i A_E (T_c^{n+1} - T_E^{n+1})$，联立座舱空气与壁面内表面能量方程，用后向欧拉三对角 Thomas 求解器时间步进；
   - 单测强制包含网格加密与时间步减半收敛检验。

### 2.4 画布贝塞尔回归与领域隔离 UI（解决 I3）
- `Elements.jsx`：工程模式模块边、编排模式端口边、只读 `modelDep` 依赖边统一使用 `@xyflow/react` 的 `getBezierPath({sourceX, sourceY, sourcePosition: Position.Right, targetX, targetY, targetPosition: Position.Left, curvature: 0.25})`；策略挂载子边维持 `straight` 垂直虚线。
- `Canvas.jsx` 与 `workbench/graph/projection.js`：移除正交 `routeEdges` 依赖与拖动时正交重算；`edgeRouting.js` 保留平滑贝塞尔导出与向后兼容接口。
- `PhysicsOptionsBar.jsx` 放入 `frontend/src/domains/thermal_cabin/views/`，通过 `domains/thermal_cabin/index.js` 注册到 `domainUI.physicsOptions`，由 `workflow.jsx` 通过通用插槽渲染并调用 `commitProject` 写回 `project.workflow.options`（完整支持 Undo/Redo），严保 `frontend/src/workbench/` 零座舱词汇！
- `workflow_runtime.py` 与 `workbench/runtime.py`：批算列表压缩裁剪 `transient_series`，仅在 `active_case_detail` 中完整返回瞬态时间历程。
