# 规格：热载荷全量参数化、精确口径与双口径快照（`thermal-parameterization`）

## ADDED Requirements

### Requirement: 交接包精确计算口径闭环
计算内核 SHALL 对齐 2026-12-20 交接包复算基线并显式消除口径分歧。

#### Scenario: 地面 26 框夹层压力与 4 框前隔板精度对齐
- **WHEN** 使用默认 `examples/handoff_cabin_20261220.json` 计算全部 82 个工况（最大投影与侧向独立两种太阳策略）
- **THEN** 地面 30 个工况的 26 框夹层压力默认采用 `101325 Pa`（`ground_pressure_mode = "sea_level_101325"`），空中 52 个工况采用 `PRESSURE_TABLE[altitude_m] + delta_p_pa`
- **AND** 4 框前端隔板 `K_c` 包含 `plate_thickness_m / plate_lambda` 热阻项
- **AND** 全部 82 工况的结构、太阳、人员、驾驶舱、客舱、总热载荷与 UA 相对交接包未舍入复算脚本的误差均 `< 1e-7 W`（UA `< 1e-7 W/K`）

### Requirement: 唯一持久化所有权的 `EffectiveParameters` 全量参数化
后端 SHALL 从 `project.aircraft`、`project.scenario_sets`、`workflow.strategies`、`workflow.solver` 与实例 `workflow.nodes[].config` 解析不可变的 `EffectiveParameters`，禁止模块常量硬编码拦截用户输入。

#### Scenario: 工程参数单因素扰动真实驱动计算与轨迹
- **WHEN** 单独修改 `inside_convection_w_m2_k`、任意舱段面积或长度、隔热厚度或导热系数、蒙皮或内饰厚度/导热系数、墙内或翼盒有效发射率、任意隔框高/厚/周长、框根宽（`20.8 mm`）或桁根宽（`14.29 mm`）、长桁几何、气密地板几何、4 框或 26 框端隔板几何/压差、透明面导热或太阳光学窗组、人员角色人数或冷天系数、设备实例 `n22` 分舱功率
- **THEN** 物理计算结果、节点 MathML 轨迹代入值及报告快照均按真实物理关系同步变化，绝不出现“校验通过但结果为零变化”的伪编辑

#### Scenario: 动态净面积计算与太阳缓存隔离
- **WHEN** 用户修改任意舱段不透明面积、框周长、长桁有效总长、交叉点数或框/桁根宽
- **THEN** 净面积按 `A_net = A_opaque - frame_root_width * sum(P_i) - stringer_root_width * L_stringer + frame_root_width * stringer_root_width * N_crossing` 动态重算并统一被净蒙皮分带热流与几何轨迹消费
- **AND** 修改人员、设备、`inside_convection_w_m2_k` 或隔热厚度时，32,760 方向太阳扫描缓存保持命中不击穿

### Requirement: 含 LaTeX 符号的参数目录与参数 CSV/JSON 导入导出
后端与前端 SHALL 共享结构化的 `parameter_catalog`，为每个可编辑工程参数提供 LaTeX 符号、显示单位（如 `mm`）、内部单位（如 `m`）、默认值、取值范围及物理依赖节点映射，并支持批量导入导出。

#### Scenario: 参数目录返回 LaTeX 符号与物理依赖映射
- **WHEN** 前端请求 `GET /api/workflows`
- **THEN** 返回的 `parameter_catalog` 为每个参数提供 `id`, `path`, `group`, `label`, `symbol_latex`, `display_unit`, `internal_unit`, `scale`, `default`, `min`, `max`, `owner_node_type`, `affected_node_types`, `main_view_node_id`

#### Scenario: 参数批量 CSV 与 JSON 往返导入导出
- **WHEN** 用户从参数表导出 CSV 或 JSON 参数表、修改其中数值（含标量参数与逐框/逐段/逐窗子表）并重新导入
- **THEN** 系统按显示单位校验并换算后以单条可撤销事务写回完整工程 `project`，无效行或越界数值返回明确中文定位报错且不破坏原工程

### Requirement: 物理计算值与总平衡实际贡献双口径 `ReportSnapshot`
后端 SHALL 在单次计算中区分 `physical_outputs` 与 `applied_contributions / excluded / final_totals`，保证标准工程与含变换/自定义节点的扩展工程均严格闭合。

#### Scenario: 缩放或断开支路时报告与界面分项闭合
- **WHEN** 工作流包含 `transform.heat_scale`、`custom.heat_source` 或断开的结构连线
- **THEN** 第 4 章推导、结构 UA、附录 A 使用 `physical_outputs`，第 5 章包线总平衡、热流分解与包线矩阵使用 `applied_contributions` 并显式列出自定义调整与未计入项，驾驶舱、客舱与总载荷各自精确相加闭合
