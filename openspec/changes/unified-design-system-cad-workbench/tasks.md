# Tasks: Unified Design System, Headerless Workbench & Parametric CAD Blueprint

## Track A · 设计系统、Tab 下划线根治与 3 级 Hover/Tooltip 统一
- [x] A1. 在 `frontend/src/styles.css` 建立 `--ds-*` 单一全局令牌层并兼容映射既有模块别名
- [x] A2. 修复 `frontend/src/workflow/tabs-bar.css` 与 `TabsBar.jsx`（`is-underline .wf-sliding-indicator` `z-index: 2`、子项透明底与零下圆角），一次性消除全站 6 处 Tab 下划线断裂
- [x] A3. 统一 `tooltip.tsx`、`hover-card.tsx`、`popover.tsx` 与 `AppTooltip.jsx` 3 级悬浮体系，移除重复 `TooltipProvider`、修复「编辑机型」「收起左栏」「仅显示已修改参数」及 `ParameterPanel` / `Formula` / `ModularPipeline` / `Envelope3D` 悬浮异常

## Track B · 无顶栏架构、双侧对称拉伸、统一工况表与 3 阶段 7 模块正交画布
- [x] B1. 实现 `usePaneResize.js` 与 `ResizableWorkbenchPane.jsx`，拆除 `.workflow-workbench` 顶栏与 `header-case-pill`，建立 100dvh 三栏全出血网格与左右对称拖拽拉伸
- [x] B2. 净化左栏（去「生产线」、去 Page 1 `.fleet-chips`、去 Page 2 工况包下拉框改为低调图标 Popover）并实现唯一 `UnifiedCaseList` + `normalizeCaseModel.js` 统一 v2/v3/vNext 工况表格
- [x] B3. 升级后端 `projection.py` / `pack.py` / `catalog.py` 与前端 `pipelineModel.js` / `projection.js` 为 3 阶段 7 模块双源并行拓扑（`01 飞机本体` 与 `02 环境工况` 并行解耦）
- [x] B4. 实现 `edgeRouting.js` 统一全图圆角正交避障连线，锁定 `.wf-run` 严格居中，重构 `.wf-bottom` 为单行操作条并调整悬浮蓝图至 `top: 56px`

## Track C · 深蓝底高精度参数化航空 CAD 蓝图引擎
- [x] C1. 构建 `frontend/src/domains/thermal_cabin/blueprint/` 参数化引擎（`spec.js`, `geometry.js`, `paths.js`, `aeroBlueprint.css`, `AircraftElevation.jsx`, `index.js`），采用 `#0d2230` 深蓝蓝图底与 ISO 128-2 线宽层级
- [x] C2. 替换 `ThermalCatalogSilhouette.jsx`、`DynamicCabinBlueprint.jsx`、`AircraftBlueprint.jsx`，彻底删除放大弹窗与 `scale(1.03)` 漂浮位移

## Track D · 5 步纯飞机本体编辑器与视觉统一
- [x] D1. 将 `frontend/src/domains/thermal_cabin/editor/` 精简为 5 步纯飞机本体编辑器（移除 Step 06 工况并保持 M×N 工况包无损透传与默认可算闭环）
- [x] D2. 重构 `editor.css` 全面对齐 `--ds-*` 与 `gflow` 2K 原型，修复主按钮 hover、1px 细拖拽条、斑马纹与冻结列，右侧接入深蓝底高精度参数化蓝图与真实 `windows`

## Track E · 教材第三章扩展公式与参数调研（只读规划）
- [x] E1. 由 Helium 通读《飞行器环境控制》第三章，输出按「飞机本体扩展参数 / 工况边界扩展参数 / 求解公式」分类的后续扩展清单

## Track F · 集成构建与全量端到端验收
- [x] F1. 联调 `main.jsx` 及全量单测断言更新，执行 `npm --prefix frontend run build`（验证严格 3 个 dist 文件、0 新依赖）
- [x] F2. 全量通过 JS 测试套件、Python `unittest`、`verify-reference --summary`、`scripts/check_web.mjs` Chrome E2E 与实机截图核查
