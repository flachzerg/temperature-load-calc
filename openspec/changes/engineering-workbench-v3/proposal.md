# 变更提案：座舱热载荷工程工作台 v3（`engineering-workbench-v3`）

## 为什么做（Why）

一线热控工程师实机试用与独立工程审计暴露出五项核心缺口，制约工作台从“演示型编排工具”升级为“可直接交付的航空环控工程软件”：

1. **计算口径存在微小偏差与硬编码断链**：地面 26 框夹层压力误加了 `22563 Pa` 飞行压差（30 个地面工况最大偏差 `1.0958 W`），4 框前隔板 `K_c` 少计 2 mm 铝板热阻（最大 `0.000337 W`）；示例 JSON 中的舱内对流系数、长桁数量、框号表、透明面几何、气密地板、端隔板、人员配置等仍写死在 `handoff.py` 与 `workflow_traces.py` 常量中，导致前端即使开放编辑也无法驱动真实重算。
2. **交付 Word 报告与 `02_最终报告` 模板差距大**：当前 v2 Word 导出为 8,098 段流水账纯文本（0 张表格、无分节与封面），而 v1 `report.py` 与 `templates/` 已具备纯标准库 OOXML 表格、分节和编号 OMML 公式能力，尚未复用升级到交接包 6 章 + 附录 A + 28 张表 + 编号公式与推导格式。
3. **自由编排 DAG 对普通热控工程师过于复杂**：稳态座舱热载荷计算主流程本身固定，用户需要默认锁定的标准主流程 + 可插拔计算模块（策略切换与启停），同时保留底层 DAG 引擎供开发者显式切换编排模式。
4. **参数编辑与右栏宽态排版欠缺**：缺乏可切换「列表模式 / 表格模式」、带 LaTeX 数学符号、支持 CSV/JSON 参数导入导出且与画布节点双工高亮联动的参数表；右栏拉宽后布局未适配且无最小画布保护；窄屏 Sankey 曲线被裁切难以辨识；「包线分析」页散点图无实际工程意义且挤占矩阵空间。
5. **主操作动线不够顺手**：「运行工作流」按钮位置偏角落且文案偏开发术语，应改为「开始计算」并置于画布下方易点击位置。

## 做什么（What Changes）

- **能力 1（`thermal-parameterization`）**：修复地面压力（`101325 Pa`）与 B4 `K_c` 口径，建立唯一持久化所有权的 `EffectiveParameters` 全量参数化内核、动态净面积公式（含框根宽 `20.8 mm` / 桁根宽 `14.29 mm`）、分层缓存、含 LaTeX 符号的 `parameter_catalog`、参数 CSV/JSON 批量导入导出，以及区分 `physical_outputs` 与 `applied_contributions` 的双口径 `ReportSnapshot`。
- **能力 2（`delivery-docx-report`）**：复用 v1 纯标准库 OOXML 原语（不破坏 v1 模板与测试），补齐 `w:vMerge` 纵向合并表头并新增交接版 3 分节模板，动态生成完整 6 章 + 附录 A + 28 张规范表 + 53 编号 / 28 无编号 OMML 公式与推导过程的 `.docx` 交付报告；解耦 `scope` 与 `representative_scenario_id`；同步补齐 HTML 太阳热流与 CSV 分舱列。
- **能力 3（`engineering-workbench-ui`）**：按 Prototype 02 现代极简工程设计语言重塑前端工作台：默认「工程模式」+ 显式「编排模式」开关、完整工程统一 Undo/Redo 事务、画布下方浮动「开始计算」主按钮、Limix 拖动右栏（动态限宽保底 `512px` 画布、1280 宽态自动收起左栏）、固定 4 Tab（`参数表` 默认打开，支持 `列表模式 / 表格模式` 切换、LaTeX/MathML 符号渲染、CSV/JSON 参数导入导出与画布双工高亮；`计算书`；`热流分解` 正负零轴双向条形图；`策略 A/B`）、顶栏独立「报告导出」浮层，以及移除散点图后的全高 16 列「包线分析 (82)」工程矩阵与小温差拆解。

## 影响范围（Impact）

- 后端核心：`temperature_load/handoff.py`、`workflow.py`、`workflow_application.py`、`workflow_traces.py`、`workflow_io.py`、`workflow_runtime.py`、`server.py`、`cli.py`、`examples/handoff_cabin_20261220.json`
- 报告引擎：`temperature_load/docx_builder.py`（新增共享原语）、`report.py`、`workflow_report.py`、`templates/handoff_layout.xml`、`templates/handoff_styles.xml`
- 前端工作台：`frontend/src/workflow.jsx`、`frontend/src/workflow/*`（新增参数表与热流分解组件，移除 `EnvelopePlot.jsx` 散点图）
- 验证测试：`tests/test_handoff.py`、`tests/test_workflow_*.py`、`tests/workflow_graph.mjs`、`scripts/check_web.mjs`
