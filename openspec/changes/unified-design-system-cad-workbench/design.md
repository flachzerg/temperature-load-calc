# Design: Unified Design System, Headerless Workbench, Modular 3-Stage Canvas & Parametric CAD Blueprint

## 1. 单一设计系统与 3 级悬浮体系（Track A）
- 在 `frontend/src/styles.css` 定义 `--ds-*` 权威令牌：色彩、字体栈（`HarmonyOS Sans SC` + `JetBrains Mono`）、字号阶梯（`11/12/13/14/17px`）、控件高度阶梯（`24/28/32/40px`）、圆角（`4/5/6/8/12/16/999px`）、阴影与统一 `z-index`（`Popover 2700 < HoverCard 2800 < Tooltip 2900 < Select 3100`）。
- 根治 `SlidingTabContainer`：`tabs-bar.css` 将 `is-underline .wf-sliding-indicator` 提至 `z-index: 2`，所有直接子按钮背景透明、`is-underline` 子项 `border-radius: 0`，非激活项仅用极淡半透 hover。
- 根部仅保留 `main.jsx` 唯一 `<TooltipProvider>`；抽离 `frontend/src/workbench/ui/AppTooltip.jsx` 统一全站短提示（`side` / `align` / `shortcut` / 禁用态包裹 / 点击关闭防动画残影），清除工具栏重复原生 `title`。

## 2. 无顶栏三栏网格、双侧对称拉伸与统一工况表（Track B）
- 删除 `.workflow-workbench > .project-header`（仅保留 v1 `ClassicWorkbench` 顶栏）及 `header-case-pill`。
- `.workflow-workbench` 改为单层三栏全出血网格（`100dvh`）：`left | main | right`，左右栏共用 `usePaneResize.js` + `ResizableWorkbenchPane.jsx`（左 `240–520px` 默认 `300px`，右 `360–860px` 默认 `440px`，1px 内边缘手柄、双击复位、`localStorage` 持久化、中心画布 `>= 512px` 保护、36px 折叠窄轨）。
- 顶栏核心控件迁移：Studio 左上角悬浮 `[计算流程 | 包线分析]` + `[工程模式 | 编排模式]`，右上角悬浮 `[状态/待重算▾ | 保存 | 导出▾]`（Page 2 悬浮蓝图下移至 `top: 56px` 零压盖）；Envelope 模式嵌入顶部 48px 控制条；撤销/重做唯一收敛至画布左下操作盘。
- 左栏净化：标题改为「机型」；移除 Page 1 `.fleet-chips`（全收进 HoverCard）；移除 Page 2 `.tno-scenario-bar` 下拉条（改为工况搜索行右侧 26×26px 低调图标 Popover + 包线页管理）；用 `UnifiedCaseList` + `normalizeCaseModel.js` 彻底统一 v2/v3/vNext 工况表格。

## 3. 3 阶段 7 模块双源并行画布与统一正交避障连线（Track B）
- 后端 `projection.py` / `pack.py` 与前端 `pipelineModel.js` / `projection.js` 统一为 **3 阶段 · 7 模块双源并行拓扑**：
  - Stage 1（并行双起点）：上 `01 飞机本体与几何闭合`、下 `02 环境工况与边界推导`；
  - Stage 2（四路并行求解）：`03 围护壁面与框桁`、`04 气密地板与隔板`、`05 透明面与太阳辐射`、`06 舱内人员与设备`；
  - Stage 3（汇合终端）：`07 分舱热平衡与 UA`。
  - 物理边：`01 → {03, 04, 05}`，`02 → {03, 04, 05, 06}`，`{03, 04, 05, 06} → 07`（天然无跨卡长绕线，v2 与 v3/vNext 拓扑一致）。
- 抽离 `frontend/src/workflow/edgeRouting.js`：工程模式 `ModuleEdge` 与编排模式 `MetricEdge` / `ModelDependency` 全部采用 **圆角正交避障布线（`radius = 10px`、平行通道错开、拐弯惩罚避障）**，策略子边保留垂直虚线。
- 删除 `canvas.css:24-27` `.wf-run` 偏右规则，锁定底部严格居中；重构 `.wf-bottom` 为单行分组操作条（彻底删除 720px 下的 3 行网格）。

## 4. 深蓝底高精度参数化航空 CAD 蓝图引擎（Track C）
- 在 `frontend/src/domains/thermal_cabin/blueprint/` 建立单一参数化内核（`spec.js` / `geometry.js` / `paths.js` / `aeroBlueprint.css` / `AircraftElevation.jsx` / `index.js`），保留用户确认的 **深蓝工程蓝图底（`#0d2230`）** + 淡青微格坐标网 + ISO 128-2 线宽层级（`1.4 / 0.95 / 0.55 / 0.5px`）。
- 统一适配 v2 / v3 / vNext 真实参数（含 `perimeter_m = 0` 时按地板宽 $W_f/0.86$ 反推等效直径、重叠左右舱段映射上下双层剖面、真实 G1/G2 雷达罩与 38–42° 风挡阶梯、$4/3$ 弧矢球面压力隔框、双线 `0.30D` 地板梁、翼身整流罩 + 超临界翼根翼型、背鳍后掠垂尾与 T 尾/常规尾自动匹配、跑道形 stadium 舷窗、3 级站位智能抽稀）。
- 彻底删除无意义的蓝图放大弹窗与 `scale(1.03)` 漂浮位移，改为原地高精度高亮 + 适中画幅悬浮与一键折叠。

## 5. 5 步纯飞机本体编辑器（Track D）
- 移除原 Step 06 工况，聚焦 5 步纯飞机本体建模：`01 机身骨架`、`02 结构几何`、`03 壁面与物性`、`04 气密地板`、`05 透明面`。
- 保存空白机型时自动附带可计算的默认兼容工况包引用（或沿用既有工况包），保存并计算后直接进入主工作台 Page 2 并可在主工作台/包线页自由切换 M×N 工况包。
- `editor.css` 全面迁移至 `--ds-*` 令牌，修复主按钮 hover、1px 细拖拽条、斑马纹与冻结列、删除全局 `strong` 染红及重复 `TooltipProvider`，右侧预览挂载深蓝底高精度参数化蓝图并传入真实 `windows`。
