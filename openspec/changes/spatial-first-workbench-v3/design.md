# Design: 空间对象驱动工作台与 TS 求解运行时架构

## 1. 定稿原型参考

本次实现以 4 页 2K/4K gflow 定稿原型为视觉基线（已通过 100% 切片核验，零 AI kicker）：
- Page 1（机体建模 · 分舱总装台）：`tmp/gflow_v3_prototypes/final/01-modeling-segment-4k.jpg`
- Page 2（机体建模 · 框桁批量表与纯剖面联动）：`tmp/gflow_v3_prototypes/final/02-modeling-frames-section-2k.jpg`
- Page 3（工况包线 82 · 实时物理推导）：`tmp/gflow_v3_prototypes/final/03-scenarios-envelope-2k.jpg`
- Page 4（结果与对比 · A/B 权衡、桑基热流与 3D 包络曲面）：`tmp/gflow_v3_prototypes/final/04-results-compare-2k.jpg`（注：按用户验收反馈，**移除桑基图上方 `整机 | 驾驶舱 | 客舱` 分舱切换按钮**，并增加桑基热流路径与右侧温区悬停 → 蓝图高亮联动）。

## 2. 模块与职责分工

### Track A：后端逻辑与 TS 求解引擎（Codex Astra）

| 模块路径 | 职责 |
|---|---|
| `packages/thermal-core/src/compare.ts` | 纯函数 A/B 方案差值对比引擎：给定 `(projectA, runA, projectB, runB)`，输出制冷/制热极值差值（W 及 %）、按传热路径（外壁净蒙皮/框桁肋片/气密地板/外端隔板/透明面导热/太阳辐射/内热源）ΔW、按温区 ΔW、按舱段 ΔW、结构差异摘要（如绝热棉厚度 Δmm、总框数 Δ、净蒙皮面积 Δm²）。 |
| `packages/thermal-core/src/workbenchBridge.ts` | 将 `packages/thermal-core` 的 `solveBatch` / `resolveVnextModel` 适配为前端 `WorkflowWorkbench` 消费的 `WorkbenchRunPayload`：`run_id`, `scenario_set_id`, `active_case_id`, `active_case_detail`（含完整 `sankey.sources` / `sankey.zones` / `sankey.targets` / `sankey.balance`、`segment_loads`、`zone_loads`）、`cases[]`、`envelope_summary` 与按节点 ID 查询的 `traces`（公式过程）。 |
| `frontend/src/workbench/engine/solverWorker.ts` | 浏览器 Dedicated Web Worker 入口，封装 `workbenchBridge` 并按请求 `id` 并发响应。 |
| `frontend/src/workbench/engine/solverRuntime.js` | 前端统一计算调度层：对原生 `vnext-1` `thermal_cabin` 工程直接走 TS Web Worker（`<20 ms` 实时解算，SSR/测试无 Worker 时自动回退到同步 TS 执行），并暴露 `solveWorkflowLocally`、`getLocalNodeTrace`、`compareRuns`；对 `equipment_bay` / 自定义拓扑 / 报告导出无缝路由回 Python HTTP API。 |
| `frontend/vite.config.mjs` | 增加 `@thermal-core` alias 指向 `../packages/thermal-core/src`，确保 Vite 8 零依赖打包 TS 核心与 Worker。 |

### Track B：空间对象驱动 4 页前端工作台（Antigravity）

| 模块路径 | 职责 |
|---|---|
| `frontend/src/workbench/layout/VerticalUtilityRail.jsx` & `.css` | 最右 38px 极简竖排图标工具条：收纳 `计算选项`、`撤销`、`重做`、`保存方案`、`导出报告`、`蓝图图层`、`专注全高`、`高级编排`、底部 `外形包络设置` 与 `主题切换`。 |
| `frontend/src/workbench/layout/SolverActionStrip.jsx` | 蓝图与流程图正下方 36px 专属解算状态带：显示空间焦点面包屑、热/冷极值（或 A/B 对比摘要）、收敛指示灯、`运行计算` 主按钮。 |
| `frontend/src/domains/thermal_cabin/design/SegmentAssemblyPanel.jsx` | 空间对象驱动「分舱总装台」：舱段条带（`全机默认 | 驾驶舱 | 主客舱 ... | + 新增舱段`）+ 单屏 3 列热工检查器（`边界与面积` + 面积闭合条、`壁板铺层` + 剖面微图与 U 值 + 默认/覆写、`窗、地板与内热源`）。 |
| `frontend/src/domains/thermal_cabin/design/AircraftDesignDock.jsx` | 重构建模模式为 `分舱总装 | 框桁批量表 | 材料与默认`；将非气密外轮廓配置抽离为独立组件供右侧工具条「外形」弹窗复用，不再霸占首屏。 |
| `frontend/src/domains/thermal_cabin/views/BlueprintViewport.jsx` | 增加 `热流叠加` 开关并在机身上方显示各舱段/温区实时热负荷标签；支持接收 `hoverPart`（含 `source: "heat"` 的路径键与 `group: "zones"` 的温区键），实现桑基图 ↔ 蓝图实时悬停高亮。 |
| `frontend/src/workflow/HeatBreakdown.jsx` | 移除冗余 `整机 | 驾驶舱 | 客舱` 分舱按钮；悬停左侧路径条/流带或右侧温区卡片均向 `onHoverHeat` 发送结构化目标，触发蓝图联动；支持展示 A/B 路径 `ΔW`。 |
| `frontend/src/workflow/SchemeCompareTable.jsx` | 结果页 `A/B 差值表` 子视图，渲染 `compare.ts` 输出的极值对比、路径差值与结构参数差异。 |
| `frontend/src/workbench/production/FleetRail.jsx` & `main.jsx` | 左侧 `机型方案` 支持无感派生工作分支（改锁定基准机首笔即派生轻量方案，取消计算前强制拦截弹窗）+ 勾选 2 方案触发 `对比已选 (2)` / `对比中 (2)`。 |

## 3. 兼容与验证策略

- 原有 Python 392 项单元测试与 `verify-reference` 保持 100% 通过。
- TS 求解器全部模块与桥接/对比引擎由 `node --test packages/thermal-core/tests/*.test.ts` 全量覆盖。
- 前端设计系统门禁（0 原生控件、0 硬编码 hex、3 主题 WCAG AA）与 Headless Chrome 7 模块 E2E（[check_web.mjs](file:///D:/Desktop2/temperature-load-calc/scripts/check_web.mjs)）全面更新并验证通过。
