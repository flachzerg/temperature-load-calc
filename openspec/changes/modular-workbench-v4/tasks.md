# Tasks: 模块化热载荷工作台 v4（互斥所有权并行分工）

> **所有权铁律**：Track A / B / C / D 严格按以下唯一可写文件清单并行执行，禁止跨边界写文件；接口契约严格遵守 `design.md` 中冻结的 4 项契约。

## Track A — 后端独占端口、自定义海拔气压与参考版式 1:1 Word 报告
**唯一可写文件**：`temperature_load/server.py`、`workflow_parameters.py`、`handoff.py`、`workflow_traces.py`、`workflow_report.py`、`docx_builder.py`、`templates/handoff_layout.xml`、`templates/handoff_styles.xml`、`tests/test_*.py`（禁止触碰任何前端或 `scripts/` 文件）。

- [x] **A1**: 在 `server.py` 实现 `ExclusiveThreadingHTTPServer`（`allow_reuse_address = False` + Windows `SO_EXCLUSIVEADDRUSE`，显式非零端口冲突快失败、`--port 0` 动态分配），并在 `/api/workflows` 返回 `"api_version": 4`；补齐独占绑定与版本握手测试。
- [x] **A2**: 在 `workflow_parameters.py` 实现 `pressure_at_altitude(altitude_m: float) -> float`（14 标准高度精确命中 `PRESSURE_TABLE`，`[-500, 15000]` 确定性对数线性插值/外推），允许 `HandoffScenario.altitude_m` 浮点，并在 `handoff.py` 与 `workflow_traces.py` 统一调用；冻结恢复系数历史口径并补全边界单测与 164 工况精度回归。
- [x] **A3**: 修正 `docx_builder.py` `_fixed_table` 属性顺序（`tblStyle` 在 `tblW` 之前），按 `热载荷计算隔热层加厚版-太阳最大投影.docx` 1:1 补齐 `handoff_layout.xml`（`tblCellMar 28/48 dxa`、`TableGrid`、`tblLook`）、`handoff_styles.xml`（`TableGrid`、`HandoffCell=21`、`HandoffCoverDate`）、`workflow_report.py`（参考章节标题、动态代表工况第 4 章标题、含公开太阳角的封面副标题、清洗全部裸 `scenario_id`）；同步更新并扩充 `tests/test_workflow_report.py`。

## Track B — 四阶段线性模块化流程、领域图标与共享变换图修复
**唯一可写文件**：`frontend/src/workflow/pipelineModel.js`、`ModularPipeline.jsx`、`modular-pipeline.css`、`graph.js`、`Creator.jsx`、`Elements.jsx`、`tests/workflow_graph.mjs` 及新增模块模型单测（禁止触碰 `workflow.jsx`、`Inspector.jsx`、参数表、蓝图、包线与后端）。

- [x] **B1**: 创建 `frontend/src/workflow/pipelineModel.js`，导出冻结映射接口（`projectModules`、`moduleForNode`、`categoryForGroup`、`categoryForModule`、`blueprintPartsForNode`、`blueprintPartsForGroup`、`nodeForBlueprintPart`、`moduleContributions`、`strategySlotsForModule`），按 `node.type` 归类、按实例 `id` 操作、严格读取 `case.sankey.sources` 杜绝 `n13` 重复累加、动态读取全部 9 个真实策略接口并修复 4/26 框蓝图映射。
- [x] **B2**: 创建 `frontend/src/workflow/ModularPipeline.jsx` 与 `modular-pipeline.css`，实现 4 阶段水平线性管线（每张核心/动态卡片均配清晰 `lucide-react` 领域图标）、卡片内原位展开中文子步骤、9 类策略热插拔弹层（含指定太阳角/指定蒙皮温/固定气隙换热的单事务参数表单）、设备 `n22` 行内开关、线性 `+ 添加自定义分支`（`custom.heat_source` / `transform.heat_scale` / `custom.scale_factor` / 局部与全局 `transform.temperature_bias` / 经 `portsFor()` 校验的外置插件）。
- [x] **B3**: 增强 `frontend/src/workflow/graph.js` 的 `removeSteps()` 支持 1 对 N 共享温度偏置无损恢复全部下游边（无法恢复时显式拒绝），并在 `tests/workflow_graph.mjs` 补充共享偏置删除恢复、老工程多设备/公式/插件兼容与 `pipelineModel` 单测。

## Track C — 工作台主壳、5 组 4 列参数表、蓝图去冗余与完整 UX 闭环
**唯一可写文件**：`frontend/src/workflow.jsx`、`frontend/src/workflow/Inspector.jsx`、`ParameterPanel.jsx`、`AircraftBlueprint.jsx`、`HeatBreakdown.jsx`、`Formula.jsx`、`main.jsx`、`Delivery.jsx`、`workbench.css`、`panels.css`、`parameter-panel.css`、`aircraft-blueprint.css`、`heat-breakdown.css`（禁止触碰 B 的图模型/组件、D 的包线组件与全部 Python）。

- [x] **C1**: 重构 `ParameterPanel.jsx` 与 `parameter-panel.css`：移除 12 项纵栏与 `"定位"` 十字列，采用 5 类工程下拉 + 默认 4 列宽表（单位内嵌输入框），保留全部底层 `group/path/scale/readonly/n22/导入导出` 契约，清理 `交接默认值` / `B4` / `B26` / `n04` / `n16` / `U+00B7`，行悬停联动蓝图与模块高亮。
- [x] **C2**: 清理 `AircraftBlueprint.jsx` 与 `aircraft-blueprint.css` 中的 `CAD-26F`、`关联高亮` 等 AI kicker，统一消费 `pipelineModel.js` 的蓝图映射修复 4/26 框错位点击。
- [x] **C3**: 重构 `workflow.jsx`、`main.jsx`、`Inspector.jsx`、`workbench.css`、`panels.css`：隐藏旧 DAG 接入 `<ModularPipeline>` 与 `<EnvelopeView>` 新事务契约；强校验 `api_version === 4` 握手；重写极简无边框左栏工况树与现代等宽字体栈；将工况权威态、焦点自动修正、会话级筛选/滚动/展开/3D 相机记忆、全局 `Ctrl+Z/Y` / `[` / `]` / `Ctrl+1..2` / `Alt+1..4` 提升至 `workflow.jsx`；实现侧栏折叠/限宽（`360–860px`、双击复位 `440px`、中栏 `>= 512px`）与 `Inspector` 统一 `requestClose()` 背景点击/指针源/未保存保护。

## Track D — 可交互 3D 包络坐标轴、同步编辑表与工况 CSV
**唯一可写文件**：`frontend/src/workflow/Envelope3D.jsx`、`Envelope.jsx`、`envelope.css`、`envelopeModel.js`、`scenarioCsv.js` 及新增独立 JS 测试（禁止触碰 `workflow.jsx`、`graph.js`、后端与通用 CSS）。

- [x] **D1**: 创建 `frontend/src/workflow/envelopeModel.js` 与 `Envelope3D.jsx`，实现零依赖原生 3D 坐标立方体（`X: 环境温度/蒙皮温度`、`Y: 海拔高度`、`Z: 整机/驾驶舱/客舱/UA`，禁止动态 `import()` 拆 chunk），支持拖拽旋转、滚轮缩放、5 种正交/透视预设、半透明零基准面（动态单位 `W`/`W/K`）、分模式分天气族有序三角网格曲面、三大极值浮标、悬停三向虚线垂足与全部退化边界保护（单工况、零跨度、全零、`UA=null`、稳健/全范围缩放）。
- [x] **D2**: 创建 `frontend/src/workflow/scenarioCsv.js` 并重构 `Envelope.jsx` 与 `envelope.css`：48px 单行 `设计控制包络` 指标带 + 58%/42% 3D 与编辑表双区布局（支持全宽切换）、单元格直改、`+ 新增工况`、删行保护、RFC-4180 工况 CSV 导入导出、统一通过 C 的 `onCommitScenarios` 走 Undo/Redo，并修复 `Numerator()` 严格使用 `ua_numerator_breakdown.wall_w + floor_w + partition_w`；补充独立模型/CSV 单测。

## Track E — 集成构建、真实浏览器全量验收与终审
**唯一可写文件**：`scripts/check_web.mjs`、OpenSpec 任务勾选状态与验收构建产物（在 A/B/C/D 全部完成后执行）。

- [x] **E1**: 执行全量 Python 单测（`uv run --no-sync python -m unittest discover -s tests`）、JS 图/模块/包线单测、前端构建（`pnpm --dir frontend run build`，确认 3 个静态入口完整无多余拆包依赖），并更新运行 `scripts/check_web.mjs` 完成 V01–V15 全量浏览器实机验收（含 4 阶段流程图标、隐藏旧 DAG、3D 包络旋转/切视图/改工况重算、5 组 4 列参数表、蓝图联动、侧栏折叠、弹窗背景关闭、0 console error、0 `U+00B7`）。
- [x] **E2**: 派发最终冷启动 Astra 代码与实机证据终审，清零全部确认问题后交付。
