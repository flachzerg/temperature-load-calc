# Technical Design: 模块化热载荷工作台 v4

## 1. 视觉基线（已通过 2K 放大质检）

- 主工作台线性流程与 4 列极简参数表：`tmp/v4-designs/01-linear-modular-studio.jpg`
- 4 阶段模块化封装、原位展开、策略热插拔与线性自定义分支：`tmp/v4-designs/06-modular-pipeline-architecture.jpg`（且按用户最终要求：**每张流程模块卡片均保留清晰领域图标**）
- 可交互 3D 包络坐标轴 + 同步可编辑包线表：`tmp/v4-designs/05-interactive-3d-envelope-cube.jpg`
- 侧栏折叠、弹窗背景关闭、快捷键与蓝图联动规范：`tmp/v4-designs/03-ux-interaction-spec-board.jpg`

---

## 2. Track A：后端稳健性、自定义海拔与参考版式 Word（文件边界独占）

### 2.1 独占端口与版本握手（`temperature_load/server.py`）
- 定义 `class ExclusiveThreadingHTTPServer(ThreadingHTTPServer)`：
  - `allow_reuse_address = False`
  - 在 `server_bind(self)` 中，若 `hasattr(socket, "SO_EXCLUSIVEADDRUSE")`，在 `super().server_bind()` 前执行 `self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)`。
- 绑定行为：
  - 显式指定非零 `port`（如 `--port 8765` / `--port 18765`）时，仅绑定该端口；若发生地址占用（`EADDRINUSE` / Windows `10048` / `10013`），直接抛出清晰中文错误并附端口与原始错误码，不再静默共享或吞异常。
  - `--port 0` 保留系统动态分配临时端口行为（供测试与自动化脚本并行运行）。
- `GET /api/workflows` 返回新增 `"api_version": 4`（顶层整数字段，非私有）。

### 2.2 统一确定性海拔气压函数（`workflow_parameters.py` / `handoff.py` / `workflow_traces.py`）
- 在 `temperature_load/workflow_parameters.py` 定义唯一公共函数 `pressure_at_altitude(altitude_m: float) -> float`：
  1. 校验 `altitude_m` 为有限数且在 `[-500.0, 15000.0]` 内，否则抛 `NodeInputError("n16", ...)`。
  2. 若 `altitude_m` 在 `PRESSURE_TABLE` 键中（整数或等价浮点如 `0.0`），**直接返回 `float(PRESSURE_TABLE[int(altitude_m)])`**，保证 14 个标准高度零漂移。
  3. 若在 `[-115.0, 12000.0]` 区间内，查找相邻两表点 `(h0, p0)` 与 `(h1, p1)`，采用**确定性对数线性气压插值**：`p = p0 * (p1 / p0) ** ((altitude_m - h0) / (h1 - h0))`。
  4. 若在 `[-500.0, -115.0)` 使用表底段 `(-115, 0)` 的对数斜率外推；若在 `(12000.0, 15000.0]` 使用等温平流层对数斜率（取 `(11000, 12000)` 段斜率 `ln(19330 / 22630) / 1000`）外推。
- `HandoffScenario.altitude_m: float` 允许浮点（整数输入规范化保留，不强制截断非整数）；`_scenario_from_dict` 校验 `ambient_c in [-100, 100]`、`cabin_c in [-40, 60]`、`mach in [0, 2.0]`（地面允许 `None`）。
- `handoff.py` 与 `workflow_traces.py` 统一调用 `pressure_at_altitude(altitude_m)`，保留 `PRESSURE_TABLE[0]` 作为海平面参考压力常数。
- **恢复系数基准冻结**：保持当前 `handoff.py` 恢复系数函数行为与交接复算程序一致，补充 `-305、-115、-0.305、7619.99、7620、7620.01、7999.99、8000` 回归测试，不在本次 UI 升级中隐式更改物理模型。

### 2.3 参考版式 1:1 Word 报告对齐（`templates/handoff_layout.xml`、`handoff_styles.xml`、`docx_builder.py`、`workflow_report.py`）
以 `docs/热载荷计算交接包_20261220/02_最终报告/热载荷计算隔热层加厚版-太阳最大投影.docx` 为版式基准，同时保留 v3 已修正的准确数值（如 `7000 m ISA+25` 的 `1089.4 W/K`）、可编辑 OMML 公式、双层重复表头与脱敏边界：
- **`docx_builder.py`**：修复 `_fixed_table()` 属性插入顺序——当 `tblPr` 含 `<w:tblStyle>` 时，`<w:tblW>` 必须插入在 `<w:tblStyle>` 之后而非索引 0，确保严格合法的 OOXML schema 顺序。
- **`templates/handoff_layout.xml`**：
  - 在 `<tableStyle><w:tblPr>` 中加入 `<w:tblStyle w:val="TableGrid"/>` 与参考一致的 `<w:tblCellMar><w:top w:w="28" w:type="dxa"/><w:left w:w="48" w:type="dxa"/><w:bottom w:w="28" w:type="dxa"/><w:right w:w="48" w:type="dxa"/></w:tblCellMar>` 与 `<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>`。
  - 三个 `sectPr` 均按参考配置页眉/页脚与分页属性。
- **`templates/handoff_styles.xml`**：
  - 定义 `TableGrid` 表格样式（`w:type="table"`）；
  - 表格正文字号 `HandoffCell` 对齐参考宋体五号 `w:sz="21"`（表题 `HandoffCaption` 常规字重、封面日期独立宋体 `HandoffCoverDate` `w:sz="24"`）。
- **`workflow_report.py`**：
  - 页眉统一为 `座舱结构热载荷计算报告`；
  - 封面严格三行：`座舱蒙皮外壁结构热载荷计算报告` / 动态副标题（如 `隔热层加厚版（全机隔热层 50.8 mm，太阳最大投影 α=51°、γ=42°）`，侧向独立/指定角/私有策略分别按公开参数动态生成，不泄露私有配置）/ `YYYY 年 MM 月`；
  - 章节标题严格对齐参考原文：`1　概述`、`2　输入数据`、`3　计算方法`、`4　计算过程（<动态代表工况描述>）`（按实际代表工况高度/模式/天气生成，不写死 `6000 m`）、`5　包线工况结果`、`6　结论与假设`、`附录 A　小温差工况 UA 异常值`；
  - 全面清除可见文本中的裸 `scenario_id`（代表工况、扩展调整、未收敛提示、附录 A、旧结果回退均改为自然中文 `label`）；
  - 同步更新 `tests/test_workflow_report.py` 断言与新增 `cellMar`/`TableGrid`/无裸 ID/自定义海拔导出回归测试。

---

## 3. Track B：四阶段模块化线性流程与图操作（文件边界独占）

### 3.1 单一投影模型（`frontend/src/workflow/pipelineModel.js`）
作为 **B 与 C 共用的唯一映射源**（B 独占维护，C 只读消费），导出稳定接口：
- `projectModules(workflow, catalog)` -> 返回 4 阶段模型，按 `node.type` 归类标准物理节点（操作始终使用实际实例 `node.id`，兼容非标准 ID 与缺失可选节点；任何未归入 7 个核心模块的实例——含 `custom.*`、`transform.*`、额外 `loads.equipment`、外置插件节点——全部映射为阶段 3+ 动态分支卡，确保老工程零丢失）。
- `moduleForNode(nodeType, port)` -> 返回模块 ID；区分 `glazing.solve` 的 `glazing_heat` 与 `solar_heat`。
- `categoryForGroup(groupId)` & `categoryForModule(moduleId)` -> 映射至 5 大参数展示类别（`envelope_wall / floor_bulkheads / glazing_solar / internal_loads / solver_settings`）。
- `blueprintPartsForNode(nodeType, port)` & `blueprintPartsForGroup(groupId)` & `nodeForBlueprintPart(partId, workflow)` -> **统一修复蓝图错位**（4 框/26 框映射 `partition.endwall` 即默认 `n18`，透明面/太阳映射 `glazing.solve` + 对应端口，地板映射 `floor.solve`）。
- `moduleContributions(caseResult, workflow)` -> **严格读取 `case.sankey.sources` 的签名分舱贡献**，绝不把 `n13 loads.structure` 与 3B/3C 重复累加：
  - 3A `围护壁面与框桁` = `skin_band + frame_stringer`
  - 3B `气密地板与端隔板` = `floor + endwall`
  - 3C `透明面与太阳辐射` = `glazing + solar`
  - 3D `舱内人员与设备` = `personnel + equipment`
  - 3+ 动态自定义卡 = 对应节点的实际计入功率或变换倍率/温差影响值
  - 4 `分舱热平衡与 UA` = `case.total_w`、`cockpit_w`、`cabin_w`、`ua_total_w_k`
- `strategySlotsForModule(module, workflow, catalog)` -> 从模块包含的真实节点 `strategy_slots` 动态收集策略接口并按 `interface_id` 去重（覆盖全部 9 个真实接口，同步展示 `n06/n07` 共享策略与外部插件策略）。

### 3.2 四阶段线性流程组件（`ModularPipeline.jsx` + `modular-pipeline.css`）
- **保留全部领域图标（必选）**：每个核心模块卡与动态分支卡均在标题左侧渲染清晰 `lucide-react` 图标：
  - Stage 1 `边界与工况`：`ThermometerSun`
  - Stage 2 `舱段与净面积`：`Plane`
  - Stage 3A `围护壁面与框桁`：`Layers`
  - Stage 3B `气密地板与端隔板`：`Grid2x2`
  - Stage 3C `透明面与太阳辐射`：`Sun`
  - Stage 3D `舱内人员与设备`：`Users`
  - Stage 3+ 动态分支：`Plug`（自定义热源/插件）/ `SlidersHorizontal`（倍率/温度变换）/ `Cpu`（附加设备）
  - Stage 4 `分舱热平衡与 UA`：`Scale`
- **原位展开子步骤**：点击卡片展开箭头，在卡内展示封装子步骤的中文名称与实时数值（绝不暴露裸 `n04`/`n16` ID）；点击任一子步骤触发 `onSelectStep(nodeId, port)` 打开右侧 `公式过程`。
- **原位策略热插拔（含伴随参数事务）**：
  - 无参数策略（如 `insulation.effective`、`floor.transfer`、`personnel.sensible`、`ua.definition`、`solar.effective_area/side_independent`、`max_projection_scan_1deg`）点击立即提交。
  - 带参数策略（`solar.effective_area/direct_projection` 需 `azimuth_deg / elevation_deg`；`skin.boundary/prescribed` 需 `skin_c`；`gap.transfer/fixed_h` 需 `fixed_gap_h_w_m2_k`）在弹层内展开简洁参数表单，校验后以**单次事务**提交策略 + 对应节点配置/solver，取消不留半成品。
- **线性 `+ 添加自定义分支` 槽位**：
  - 严格使用真实注册类型：`custom.heat_source`（接入 `loads.total_balance.heat_terms`，不碰 `loads.ua`）、`transform.heat_scale`（拆分一条已接入总平衡的合法热流边）、`custom.scale_factor`（整机裕度系数）、`transform.temperature_bias`（明确区分**净蒙皮局部偏置**与**全局共享蒙皮偏置**），以及运行时检测到的外置 Python 插件（经 `portsFor()` 校验前置端口，不可接时禁选并说明原因）。
  - 开关启停统一修改节点 `enabled`（不靠单独改 `apply_to_total` 失效）；删除变换节点走增强后的 `removeSteps()`。

### 3.3 修复 `graph.js` 的共享变换删除（`frontend/src/workflow/graph.js`）
- 增强 `removeSteps(graph, nodeIds, catalog)`：支持 **1 对 N 共享变换节点**（如全局 `transform.temperature_bias` 扇出到 `n07/n06/n15/n18/n21`），删除时为每条下游出边递归寻找合法上游源端口，完整还原原终端边 ID、顺序与属性；若存在无法无损恢复的公式引用或断链，拒绝删除并返回清晰错误提示，不破坏原图。
- 保留 `tests/workflow_graph.mjs` 底层图契约测试，新增 1 对 N 共享温度偏置删除恢复与 `pipelineModel.js` 单测。

### 3.4 B -> C 冻结接口契约
```jsx
<ModularPipeline
  draft={draft}
  catalog={catalog}
  current={current}
  traces={traces}
  selectedNodeId={selected}
  selectedPort={selectedPort}
  expandedModules={expandedModules}
  onToggleExpand={toggleModuleExpand}
  stale={stale}
  busy={busy}
  onSelectModule={selectModule}
  onSelectStep={selectStep}
  onOpenInspector={openInspector}
  onCommit={commitWorkflow}
  onChangeStrategy={changeStrategy}
  onHover={setBlueprintHover}
  onRecalculate={recalculate}
/>
```

---

## 4. Track C：工作台主壳、5 组 4 列参数表、蓝图与完整 UX（文件边界独占）

### 4.1 后端握手守卫、去旧 DAG、工作台会话态（`workflow.jsx` + `main.jsx` + `workbench.css`）
- 隐藏 `Canvas.jsx`（停止在 `workflow.jsx` 中渲染旧 ReactFlow DAG，默认主舞台仅渲染 `<AircraftBlueprint>` + `<ModularPipeline>` + 底部浮动 `开始计算`）。
- 严格握手校验：`bootstrap?.api_version === 4 && Array.isArray(bootstrap?.parameter_catalog?.groups) && bootstrap.parameter_catalog.groups.length > 0`；不满足时顶部显示明确中文诊断横幅（提示清理旧端口服务进程并重启）。
- 会话态提升至 `workflow.jsx`：
  - 工况权威源改为 `history.present.project.scenario_sets`（按 `scenario_id` 关联 `run.cases` 映射结果），删除/替换工况后自动保证 `caseId` 有效（无有效焦点时提交省略 `scenario_id`）；禁止删除最后一条工况。
  - 将 `Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z` 撤销重做、`(` `[` `]` 侧栏折叠、`Ctrl+1/2` 视图切换、`Alt+1..4` 右栏标签切换统一收归 `workflow.jsx`，屏蔽 `INPUT / TEXTAREA / SELECT / contentEditable`、IME `isComposing` 及模态框打开状态。
  - 保留右栏 Tab 状态与滚动位置（不再通过切换 Tab 卸载丢失参数筛选），记忆 `expandedModules`、左栏筛选与 3D 相机视角（从包线返回主流程不强行清空筛选，仅在显式点击极值书签且当前筛选遮蔽目标时提示并清除）。
  - 侧栏尺寸：`224px` 左栏 + 最小 `512px` 中栏 + `360–860px`（默认 `440px`，双击分割线复位 `440px`）右栏；右栏 `>= 680px` 自动收起左栏；窄视口 `< 1120px` 自动允许左栏收起或响应式自适应，绝不挤爆中栏。

### 4.2 极简左栏工况树与去 AI 蓝图（`workflow.jsx` + `AircraftBlueprint.jsx`）
- 左栏取消堆叠边框卡片与彩色胶囊，改为无边框 1px 细线分组树：`工况 82` + 搜索 + `全部 / 空中 / 地面` 三段切换 + 折叠 3 行 `环控选型极值` 书签 + 按天气分组的 30px 细线行（`高度 | 蒙皮温 | 总载荷`，`tabular-nums`）。
- `AircraftBlueprint.jsx` 移除 `CAD-26F`、`关联高亮` 等 AI kicker，统一消费 `pipelineModel.js` 的 `blueprintPartsForNode / blueprintPartsForGroup / nodeForBlueprintPart`，点击 4 框/26 框准确选中 `partition.endwall` 并定位右侧 `地板与端隔板` 类别。

### 4.3 5 组 4 列现代参数表与统一弹窗关闭（`ParameterPanel.jsx` + `Inspector.jsx`）
- `ParameterPanel.jsx` 彻底移除 12 项纵向侧栏与 `"定位"` 十字列；顶部采用 **5 类工程下拉选择器**（`全部参数` + `围护结构 / 地板与端隔板 / 透明面与太阳 / 人员与设备 / 求解与精度`，附每类已改计数），默认直接展示现代 4 列宽表（`参数 | 符号 | 数值 | 与默认差值`，单位淡色内嵌输入框右侧）。
- 保留全部底层 `item.group / id / path / scale / readonly` 与设备 `n22`、风速换热联动、CSV/JSON 导入导出契约；显示层将 `交接默认值` 改为 `默认` / `基准: 默认`，将 `B4 / B26` 展示为 `4 框前隔板 / 26 框后隔板`，清除全部 `n04 / n16` 徽标与 `U+00B7`。
- 行悬停直接调用 `onHover` 联动顶部机身蓝图浮起与对应模块高亮。
- `Inspector.jsx` 统一 `requestClose()` 路径（覆盖背景遮罩点击、关闭按钮、`Esc`、关联跳转）：记录 `pointerdown` 是否直接落在 `<dialog>` 遮罩上防止框内拖选文字误关；修复旧设备参数 `editableConfig` 初始误判 dirty 的问题；`dirty === true` 时在弹窗顶部展示非破坏性确认条（`放弃修改 / 继续编辑`）。

---

## 5. Track D：可交互 3D 包络工作区与同步编辑表（文件边界独占）

### 5.1 C -> D 冻结接口契约
```jsx
<EnvelopeView
  scenarioSet={selectedScenarioSet}
  result={run}
  currentCaseId={caseId}
  camera={envelopeCamera}
  onCameraChange={setEnvelopeCamera}
  stale={stale}
  busy={busy}
  onCommitScenarios={commitScenarios}
  onRecalculate={recalculate}
  onPivot={chooseCase}
  onUndo={undo}
  onRedo={redo}
/>
```

### 5.2 3D 坐标模型与退化保护（`envelopeModel.js` + `Envelope3D.jsx`）
- 纯 JS/React/SVG 3D 投影（**禁止动态 `import()` 拆 chunk**，保持固定 3 个静态资源文件）。
- 坐标轴：
  - `X`：`环境温度 (°C)`（默认）或 `蒙皮温度 (°C)`
  - `Y`：`海拔高度 (m)`
  - `Z`：`整机热载荷 (W)`（默认）、`驾驶舱载荷 (W)`、`客舱载荷 (W)`、`等效热导 UA (W/K)`
- 退化与边界保护（强制单测覆盖）：
  - 单工况或任意轴零跨度：自动扩展最小对称显示跨度，严禁除以 0 产生 `NaN / Infinity`；
  - 全零热流：居中对称小跨度并清晰绘制零平面；纯正/纯负区间明确控制零平面位置不画错误切面；
  - `UA` 模式：`zero_delta_t / null` 工况在 3D 跳过而不伪造 `0 W/K` 点（右侧表格完整保留并标 `/`）；提供 `稳健缩放（抗小温差极值拉伸）` 与 `全范围缩放` 切换，溢界点在顶面标注真实值；零平面文案动态使用正确单位（`W` 或 `W/K`）；
  - 曲面三角化：严格按 `(mode, weather)` 有序海拔分组构造，仅对四角有效且同模式相邻天气格生成半透明曲面，绝不跨地面/空中或无序导入行乱连假曲面；
  - 极值重合或同坐标重叠点：按 `scenario_id` 独立命中，浮标自动错位防重叠。
- 交互：左键拖拽旋转、滚轮缩放、5 个预设视角按钮（`3D 透视 / 温度-热量 / 海拔-热量 / 温度-海拔 / 重置视角`）、底部图层复选框（`包络曲面 / 零热流面 / 地面 / 空中 / 垂足投影`）、悬停三向虚线垂足 + 浮卡 + 同步高亮右侧表格行、单击直接 `onPivot(scenario_id)`。

### 5.3 同步可编辑包线表与工况 CSV（`Envelope.jsx` + `scenarioCsv.js` + `envelope.css`）
- 顶部 48px 单行 `设计控制包络` 指标带（3 项可点击极值 + 收敛汇总）。
- 右侧 42% 同步表格（含全宽展开切换）：
  - `编辑工况输入` 标签：直改 `ambient_c / altitude_m / cabin_c / mach / mode / weather / cold`，支持 `+ 新增工况`、删行（最后一行禁删）、`导入 CSV`、`导出 CSV`（完整 RFC-4180 解析，支持 BOM/CRLF/引号/逗号、严格布尔解析、地面空 Mach -> `null`、整批失败回滚、保留原始输入精度与稳定 `id`）。
  - `结果明细` 标签：完整展示蒙皮温度、ΔT、分项热流、驾/客/总载荷、UA 与状态；修复 `Numerator()` 严格按 `ua_numerator_breakdown.wall_w + floor_w + partition_w` 呈现物理分子拆解，明确区分已计入结构热流与 UA 物理分子。
