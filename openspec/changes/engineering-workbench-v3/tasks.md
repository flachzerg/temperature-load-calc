# 实施任务清单：`engineering-workbench-v3`

## 1. 阶段一：后端口径收敛、全量参数化与双口径快照
- [x] 1.1 修复 `temperature_load/handoff.py` 地面 26 框夹层压力默认 `101325 Pa`（支持 `ground_pressure_mode`）与 4 框前隔板 `K_c` 铝板热阻，更新精确回归测试断言使 82 工况双太阳版本误差 `< 1e-7 W`
- [x] 1.2 新建 `temperature_load/workflow_parameters.py`，实现 `EffectiveParameters`、含 `symbol_latex` 与物理依赖映射的 `parameter_catalog` 及参数 CSV/JSON 往返导入导出解析器
- [x] 1.3 改造 `temperature_load/handoff.py` 接入全部 P0 参数与动态净面积公式（含框根宽 `20.8 mm` / 桁根宽 `14.29 mm`），替换为 4 级分层缓存并采集代表工况逐项明细
- [x] 1.4 同步改造 `temperature_load/workflow_traces.py`、`workflow_application.py`、`workflow_io.py`、`server.py` 与 `cli.py`：输出双口径 `ReportSnapshot`、暴露 `parameter_catalog`、解耦 `/api/workflow/export` 的 `scope` 与 `representative_scenario_id`、返回工况 `delta_t_k` / `small_delta_t` / `opposite_sign_zones` / `ua_numerator_breakdown`
- [x] 1.5 补充并运行后端单测（82 点双版本精确回归、全字段单因素扰动、分层缓存命中次数与响应耗时/体积测试）

## 2. 阶段二：交付级 Word（`.docx`）与 HTML/CSV 报告升级
- [x] 2.1 从 `temperature_load/report.py` 抽取共享纯标准库 OOXML 原语到 `temperature_load/docx_builder.py`，增量支持 `w:vMerge` 纵向合并表头与宽度校验，确保 v1 `tests/test_report.py` 100% 通过
- [x] 2.2 新增 `temperature_load/templates/handoff_layout.xml` 与 `handoff_styles.xml`（3 分节纵/横/纵 A4、封面隐藏页眉页脚、黑体/宋体/Times New Roman、7484/1474 公式表）
- [x] 2.3 升级 `temperature_load/workflow_report.py`：动态生成对齐 `02_最终报告` 的封面 + 6 章 + 附录 A + 28 张规范表 + 编号 OMML 公式与推导过程；同步修复 HTML 太阳热流列与 CSV 分舱热源列；严格验证脱敏边界
- [x] 2.4 补充 `tests/test_workflow_report.py` OOXML 节点级断言（分节、表格数、纵向合并表头、OMML 分式/上下标、动态改数联动、小温差附录、双口径闭合与脱敏校验）

## 3. 阶段三：现代工程工作台 UI/UX 全面重构（Prototype 02 风格）
- [x] 3.1 升级 `frontend/src/workflow.jsx`：统一完整工程 `project` Undo/Redo 事务、默认「工程模式」+ 顶栏「编排模式」切换、画布下方浮动「开始计算」主按钮、顶栏独立「报告导出」浮层（含范围与第 4 章典型工况选择）
- [x] 3.2 改造 `frontend/src/workflow/Canvas.jsx`、`Elements.jsx`、`canvas.css`：统一 `canEditTopology` 能力闸门、定制工程只读兼容徽标、支持外部参数编辑触发的双工节点高亮与「关联编辑 / 已修改」标记（不触发 `fitView`）
- [x] 3.3 新建 `frontend/src/workflow/ParameterPanel.jsx` 与样式：实现「列表模式 / 表格模式」切换、LaTeX/MathML 符号渲染、分组目录与逐段/逐框/逐窗多列子表、参数 CSV/JSON 导入导出、单字段/分组/全部恢复与画布双向高亮联动
- [x] 3.4 新建 `frontend/src/workflow/HeatBreakdown.jsx` 并改造右栏三态响应式排版（`workbench.css`）：实现 6000 m ISA 等冷热相反工况的零轴正负双向条形图 + 精密明细表，落实 `512px` 最小画布限宽与 `1280px` 宽态自动折左栏
- [x] 3.5 重构 `frontend/src/workflow/Envelope.jsx` 与 `envelope.css`（移除 `EnvelopePlot.jsx` 散点图）：落地顶部 3 张极值分项构成卡、铺满视口的 16 列工程包线矩阵、多维筛选（冷热相反/小温差/未收敛）与内联小温差分子拆解

## 4. 阶段四：全量构建与端到端实机验收
- [x] 4.1 更新 `tests/workflow_graph.mjs` 与 `scripts/check_web.mjs`（覆盖工程/编排双模式、画布「开始计算」、参数表列表/表格切换与 LaTeX 符号、CSV/JSON 参数导入导出、双工高亮、右栏宽态折左栏、热流双向条形图、去散点图包线矩阵与 Word 交付报告导出）
- [x] 4.2 运行全量验证：`pnpm --dir frontend run build`（3 文件产物）、`node tests/workflow_graph.mjs`、`uv run --no-sync python -m unittest discover -s tests`、`verify-reference --summary`、`WORKFLOW_SCREENSHOTS=1 node scripts/check_web.mjs` 与实机截图目视复核
