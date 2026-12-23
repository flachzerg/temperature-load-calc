# 技术设计：`engineering-workbench-v3`

## 1. 架构与视觉基准
- **前端视觉基准**：以定稿的 2K 原型 [01-engineering-mode-default-2k.jpg](file:///D:/Desktop2/temperature-load-calc/tmp/v3-prototypes/01-engineering-mode-default-2k.jpg)、[02-wide-param-table-and-heat-split-2k.jpg](file:///D:/Desktop2/temperature-load-calc/tmp/v3-prototypes/02-wide-param-table-and-heat-split-2k.jpg)、[03-envelope-matrix-and-export-2k.jpg](file:///D:/Desktop2/temperature-load-calc/tmp/v3-prototypes/03-envelope-matrix-and-export-2k.jpg) 为准，整体样式以第 2 张图的现代极简航空工程工作台为锚点（`#F7F9F9` 点阵画布、`#FFFFFF` 纯白卡片与侧栏、`1px #DCE5E5` 细分隔线、`#155B60` 品牌深青、`#EAF3F3` 选中底色、`#B45309` 暖琥珀得热、`#0E7490` 冷青散热）。
- **核心约束**：后端纯 Python 3.11 标准库（零第三方依赖），前端单包 Vite 产物严格保持 3 个文件（`index.html`, `assets/workbench.css`, `assets/workbench.js`），不新增 npm/PyPI 依赖。

## 2. 后端设计（`temperature_load/`）

### 2.1 参数化与分层缓存（`handoff.py`, `workflow_parameters.py`）
- 新增 `temperature_load/workflow_parameters.py`：
  - 定义 `EffectiveParameters`（含不可变子结构 `WallMaterialParams`, `ConvectionEmissivityParams`, `SegmentParams`, `FrameParams`, `StringerParams`, `FloorParams`, `BulkheadParams`, `WindowConductionParams`, `WindowOpticalParams`, `PersonnelParams`），提供 `resolve_effective_parameters(project, workflow)` 与 `parameter_catalog(project, workflow)`（含 `symbol_latex`、`display_unit`、`internal_unit`、`scale`、`min`、`max`、`owner_node_type`、`affected_node_types`、`main_view_node_id`）。
  - 提供参数表 CSV/JSON 序列化与反序列化工具 `export_parameters_csv/json` 与 `import_parameters_csv/json`（供前端纯本地导入导出或后端 `/api/workflow/parameters/*` 复用）。
- 改造 `temperature_load/handoff.py`：
  - 修复地面 26 框压力默认 `101325 Pa`（`ground_pressure_mode` 可选 `sea_level_101325` / `ambient_altitude` / `pressurized`）与 4 框前隔板 `K_c` 补齐 `plate_thickness_m / plate_lambda`。
  - 实现动态净面积公式 `A_net = A_opaque - frame_root_width_m * sum(P_i) - stringer_root_width_m * L_stringer + frame_root_width_m * stringer_root_width_m * N_crossing`，`net_skin_heat()` 直接消费 `band.net_area`。
  - 将全部旧全局常量与 `lru_cache` 替换为以不可变子参数 dataclass 为键的 4 级分层缓存（逐框几何 / 净面积分带 / 32,760 方向太阳扫描 / 热阻路径）。
  - 在物理求解结果中返回 `detail_breakdown`（23 带净蒙皮、逐框/逐长桁、地板双空腔与桁、B4/B26 平壁/肋片/迭代终值、逐窗导热与太阳投影、人员角色分解），供第 4 章报告与前端直接使用。

### 2.2 双口径快照与导出契约（`workflow_application.py`, `workflow_traces.py`, `server.py`）
- `calculate_workflow()` 在服务端 `RUN_CACHE` 缓存完整 `ReportSnapshot`（区分 `physical_outputs`、`applied_contributions`、`excluded`、`final_totals`，并保留经 `PrivacyContext` 脱敏后的工程生效参数快照），同时保持返回给前端的 `compact_workflow_result` 体积 `< 6 MiB`。
- `workflow_traces.py` 全部改读 `EffectiveParameters` 生效值，消除重复硬编码；保留 `sankey.sources` 并补充 `port` / `source_type` 精确字段供前端「热流分解」使用；为每个工况返回 `delta_t_k`、`small_delta_t`、`opposite_sign_zones`、`ua_numerator_breakdown`（`wall_w`, `floor_w`, `partition_w`）供包线矩阵与附录 A 零二次计算直接渲染。
- `/api/workflow/export` 支持 `scope`（`"envelope"` | `"case"`）与 `representative_scenario_id`（默认 `"air-ISA-6000"`），旧 `scenario_id` 参数保持向后兼容。

### 2.3 交付级 Word 报告引擎（`docx_builder.py`, `workflow_report.py`, `templates/handoff_*.xml`）
- 从 `report.py` 抽取无状态的纯标准库 OOXML 原语到 `temperature_load/docx_builder.py`，补齐 `w:vMerge` 纵向合并表头（`v_merge="restart" | "continue"`）与表格宽度一致校验；`report.py` 继续调用原 `layout.xml` / `styles.xml` 确保 v1 测试 100% 不受影响。
- 新增 `templates/handoff_layout.xml`（3 分节：纵向 `8958 twip` / 横向 `15024 twip` / 纵向 `8958 twip`）与 `templates/handoff_styles.xml`（黑体 24/16/14 pt、宋体 10.5/9.5 pt + Times New Roman）。
- 重写 `generate_workflow_docx()`：基于脱敏后的 `ReportSnapshot` 动态生成封面 + 6 章 + 附录 A + 28 张表（含 14 列 `vMerge` 双层表头热流表与 6 列 UA 表）+ 无边框 `7484/1474 twip` 编号 OMML 公式表（53 编号 + 28 无编号）；同步升级 `generate_workflow_html()`（修正太阳热流 W 列）与 `generate_workflow_csv()`（补齐分舱热源列）。

## 3. 前端设计（`frontend/src/workflow*`）

### 3.1 统一完整工程事务与双模式能力闸门（`workflow.jsx`, `Canvas.jsx`, `Elements.jsx`）
- `historyReducer` 状态升级为 `{project, scenarioSetId, compare}`；所有计算、预览、验证与工程 JSON 保存共用 `serializeCalculationPayload(project, scenarioSetId, compare)`。
- 顶栏增加轻量分段切换器 `工程模式`（默认）| `编排模式`；画布能力由 `canEditTopology = editorMode === "developer"` 统一门控（涵盖键盘删除、右键菜单、节点复制、端口连线、边工具栏、拖入创建），Undo/Redo 始终可用。
- 画布底部中央放置现代浮动主按钮 **`开始计算`**（带轻微毛玻璃/阴影悬浮胶囊，过期时切品牌高亮「重新计算」，计算中显示旋转加载「计算中…」，与左下角缩放控制条互不遮挡），顶栏移除「运行工作流」，新增独立 **`报告导出`** 按钮与浮层面板（`ExportPopover`）。

### 3.2 右侧可拖动侧边栏、双模式参数表与热流分解（`ParameterPanel.jsx`, `HeatBreakdown.jsx`, `workbench.css`）
- 右栏动态最大宽 `rightMax = Math.min(Math.round(studioW * 0.72), studioW - leftRailW - 512)`；`1280px` 视口拉宽至 `>= 720px` 时自动折叠左工况栏至 `38px`（带 40px 回差防抖动）；顶部摘要条在 `>= 540px` 自动压成单行 KPI 横条。
- 固定 4 Tab：`参数表`（默认）| `计算书` | `热流分解` | `策略 A/B`。
- 新增 `frontend/src/workflow/ParameterPanel.jsx`：
  - 工具栏：`列表模式` / `表格模式` 切换胶囊、搜索框、`仅看已改 (N)`、`导入参数`（CSV/JSON 文件选择）、`导出参数`（CSV / JSON 下拉）、分级还原（单行 / 本组 / 全部）；
  - 复用 `Formula.jsx` 的轻量 MathML 渲染器（或专用 `MathSymbol` 组件）将每个参数的 `symbol_latex` 渲染为清晰数学符号（含上下标如 $\delta_{\text{ins}}$, $\lambda_{\text{ins}}$, $h_c$, $\varepsilon_{\text{eff}}$, $A_{\text{skin}}$, $\Delta P$）；
  - **列表模式**：分组折叠卡片（支持悬停/聚焦即双工高亮画布受影响节点，点击画布节点平滑滚动定位）；
  - **表格模式**（Prototype 02 风格）：左侧分组目录（宽态并排、窄态顶部紧凑分组条）+ 右侧多列工程表格（含标量参数表及逐段、逐框、逐窗结构化子表，展示 `参数/框号 | 符号 | 数值 | 单位 | 默认值/差值 | 定位`）；
  - 输入体验：编辑期暂存本地草稿字符串，Enter/失焦提交 1 条 Undo 历史，Esc 取消。
- 新增 `frontend/src/workflow/HeatBreakdown.jsx`：替代窄屏裁切的 Sankey，按 Prototype 02 渲染共享 `0 W` 零轴的正负双向水平条形图 + 精密明细表，支持 `整机 / 驾驶舱 / 客舱` 切换、绝对贡献和占比、未计入项列表，点击任意行精准高亮画布节点。

### 3.3 「包线分析 (82)」矩阵重构（`Envelope.jsx`, `envelope.css`）
- 移除 `EnvelopePlot.jsx` 散点图，取消 `48vh` 高度上限让工程矩阵铺满视口；
- 顶部 3 张极值卡片增加分项占比微型堆叠条（结构 / 太阳 / 人员 / 设备）；
- 筛选条支持：`全部` | `地面` | `空中` | `极值` | `冷热相反` | `小温差 UA` | `未收敛` + 天气下拉 + 搜索 + 列配置；
- 表格展示 14+ 工程列并支持点击小温差行内联展开附录 A 分子拆解（`Φ_wall + Φ_floor + Φ_partition`），保留画布透视返回后的筛选/排序/滚动位置。
