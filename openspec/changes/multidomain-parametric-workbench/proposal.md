# Proposal: 多领域可插拔工作台与动态参数化机身热载荷建模（Phase 2A + 2B + 3）

## 背景与核心问题

当前座舱热载荷工作台（v4 / PR #5）已具备模块化画布、统一策略编辑与三维包络，但存在两类结构性局限：

1. **单一机型拓扑硬编码**：后端与前端写死了 4 舱段（A/B/C/D）、23 框（4–26 框）、固定端隔板（B4/B26）、仅 C 段气密地板、单气隙壁面及双温区（驾驶舱/客舱），无法表达《流程图.pptx》所要求的任意框/桁/隔板/舱段建模、逐舱段壁面与地板层叠勾选（含第二层空气夹层、无气隙、毛毡）以及条件门控。
2. **领域与工作台强耦合**：热载荷专有概念（`aircraft`、分舱 `cockpit_w/cabin_w`、固定 4 阶段 7 模块 `CORE`、策略伴随字段常量）散落在 Shell、执行器、参数表、Diff 与路由中，新计算流程无法以独立领域包即插即用。
3. **前端组件一致性不足**：工作台内部仍存在部分手写控件（自定义下拉/复选/弹层/开关），未完全统一至已注册的 shadcn/ui + Radix 现代组件体系，高认知负荷的层叠压缩与站位关系缺少直观可视化表达。

## 变更范围

1. **Track A — 后端多领域插件底座与第二领域实证（Phase 2A + 3 后端）**：
   - 新增 `temperature_load/workbench/`（`WorkflowRegistry`、`DomainPack`、`CompiledRun`、`EntitySchema`、结构化字段绑定、`view_projection` 清单、运行缓存与导出调度）与 `project.v3.schema.json`。
   - 启用 `StrategySpec.params_schema`（采用隐私安全的 `binding` 作用域，规避 `workflow_privacy.py` 路径脱敏冲突）。
   - 下沉既有热载荷至 `temperature_load/domains/thermal_cabin/`，保留 `handoff_20261220_v1` 独立兼容求解器与 164 工况 100% 数值回归，同时保留 API v4、v1/v2 工程与旧两参数插件兼容；新增 `?api_version=5`、`/api/schema/v3`、`/api/workflow/catalog`、`/api/workflow/resolve`。
   - 独立新增第二个后端领域包 `temperature_load/domains/equipment_bay/`（设备舱一维稳态换热），零修改前端 Shell 验证即插即用闭环。
2. **Track B — 《流程图.pptx》①–⑰ 动态参数化机身实体与多层热路求解引擎（Phase 2B 后端）**：
   - 新增动态实体模型（`zones / frames / segments / stringer_profiles / stringer_runs / bulkheads / bands / windows / floors`）、稳定 ID 引用、共享边界框防重归属与 `computed / measured / override` 来源标记。
   - 实现 `LayerStack`（净空 `H` 自动压缩、肋片区有无气隙、净蒙皮区单/双/无气隙）与耦合多气隙同步迭代求解器（`gap_solver.py`）、地板条件门控 ⑨ 与多实例地板（`floor.py`）、任意外端与舱间隔板（`partitions.py`）、动态双账本与追踪/报告（`parametric_run.py`）。
   - 提供真实异构预设：交接包 v2→v3 迁移对照、教材例 3-1 超声速单座舱（无气隙 + 毛毯地板 + 10 框）、4 温区多舱演示预设。
3. **Track C — 现代组件注册与通用工作台 Shell（Phase 2A + 3 前端）**：
   - 基于已安装的 `radix-ui@1.4.3` 在 `frontend/src/components/ui/` 补全注册 `switch / popover / tooltip / toggle-group / separator / scroll-area`，全面复用已注册现代组件，消除原生 `<select>`、原生 `<input type="checkbox">` 及手写弹层。
   - 抽取 `frontend/src/workbench/`（`domainUI` 插槽注册、`SchemaForm`、`EntityTable`、`LayerChecklist`、清单驱动 `projection.js`、`usePreview.js`），全面消费后端 `params_schema` 与 `view_projection`，实现无前端插件的新领域零硬编码完整运行。
4. **Track D — 热载荷可视化领域插件（Phase 2B 前端）**：
   - 落地 `frontend/src/domains/thermal_cabin/`：`GeometryEditor`（可视化框站位标尺 + 动态实体表）、`StackEditor` + `StackSection`（按真实比例渲染的 SVG 多层壁面剖面与压缩可视化）、`FloorEditor`（门控与地板/梁/毛毡可视化剖面）、动态 `AircraftBlueprint` 适配。
   - 严守 UI/UX 原则：图标优先于文字、复杂物理关系图形化、零 AI kicker、绝不为通过特定用例做过拟合硬编码。

## 非目标（Out of Scope）

- 不安装任何新的 Python 或 npm 第三方依赖，严格复用已安装的 `radix-ui@1.4.3` 与 `lucide-react`，维持 3 个静态构建产物（`index.html`、`assets/workbench.css`、`assets/workbench.js`）。
- 不改动 `handoff_20261220_v1` 历史物理口径（164 工况与既定 Word 报告体例 100% 回归）。
- 不编造缺失实测数据（双气隙实机对照与 $u, A_1\sim A_4$ 复杂梁标定公式待用户补充外部资料后再接入对应策略）。
