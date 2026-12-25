# Tasks: 多领域可插拔工作台与动态参数化机身热载荷建模

## Track A — 后端多领域插件底座与第二领域（`temperature_load/workbench/`, `domains/equipment_bay/`, `domains/thermal_cabin/pack.py`, `server.py`, `cli.py`）
- [x] A1: 建立 `temperature_load/workbench/` 契约、注册表 `WorkflowRegistry`、字段绑定、视图投影、运行缓存与应用服务分发。
- [x] A2: 在 `workflow.py` 启用 `StrategySpec.params_schema`（结构化 `binding`，隐私安全）并新增 `register_domain` 入口。
- [x] A3: 新增 `project.v3.schema.json` 并在 `project_io.py`、`workflow_io.py`、`server.py`、`cli.py` 支持 v3、`?api_version=5`、`/api/workflow/catalog` 与 `/api/workflow/resolve`（100% 兼容 v1/v2/v4）。
- [x] A4: 建立 `domains/thermal_cabin/` 外壳（`pack.py`, `catalog.py`, `compatibility.py`, `projection.py`, `reports.py`）封装 `handoff_20261220_v1` 并预留 `parametric_cabin_v1` 接入点。
- [x] A5: 实现独立第二领域 `domains/equipment_bay/`（4 节点、2 策略含 `params_schema`、设备实体表、工况表、追踪与 CSV/JSON 导出，含端到端隐私脱敏）。
- [x] A6: 编写单元测试：`test_domain_registry.py`、`test_project_v3.py`、`test_schema_privacy.py`、`test_equipment_bay_pack.py`、`test_handoff_compatibility.py`。

## Track B — 《流程图.pptx》①–⑰ 动态参数化实体与物理引擎（`temperature_load/domains/thermal_cabin/`）
- [x] B1: 实现 `entities.py` 与 `geometry.py`（稳定 ID 实体、框站位累加含首框基准、共享边界框唯一归属、典型桁/逐根覆盖、`computed/measured/override` 来源、净面积 `exact/handoff_rounded_6`、分带面积与统一框高解析）。
- [x] B2: 实现 `layers.py`（`LayerStack` 与两遍 `resolve_stack()`：肋片区有无气隙、净蒙皮区单/双/无气隙、等效热阻不占净空 `H`、自动压缩与尺寸闭合校核）。
- [x] B3: 实现 `gap_solver.py`（耦合多气隙同步迭代求解器、无气隙解析路径、肋片 `surface_h` 效率衔接、非法几何与材料拦截及独立逐层能量守恒残差校验）。
- [x] B4: 实现 `floor.py` 与 `partitions.py`（地板条件门控 ⑨ 含 `SegmentEntity.floor_enabled`、`double_cavity_fin_v1` 教材第三章式 3-47～3-58 有界求根 / `layered_floor_v1` / `specified_u_v1`、多实例 `floors_by_id`、保留 $u,L,\lambda,A_1\sim A_4$ 字段与活跃标注、任意外端及舱间隔板 $\pm Q$ 守恒与统一温区温度）。
- [x] B5: 实现 `parametric_run.py` 与 `presets.py`（`ParametricCabinRun` 完整双账本/恢复温度/透明面/框桁并联/追踪/报告 + 交接包 v2→v3 诚实迁移 + 教材例 3-1 预设 + 4 温区支线客机预设 + 65 框 78 座大型客机预设），并接入 `thermal_cabin/pack.py`。
- [x] B6: 编写单元测试：`test_entity_geometry.py`、`test_layer_stack.py`、`test_multi_gap_solver.py`、`test_dynamic_floor.py`、`test_dynamic_ledger.py`、`test_parametric_cases.py`。

## Track C — 现代组件注册与通用工作台 Shell（`frontend/src/components/ui/`, `frontend/src/workbench/`, `frontend/src/workflow/`）
- [x] C1: 基于已安装 `radix-ui` 在 `frontend/src/components/ui/` 注册 `switch.tsx`、`popover.tsx`、`tooltip.tsx`、`toggle-group.tsx`、`separator.tsx`、`scroll-area.tsx`。
- [x] C2: 实现 `frontend/src/workbench/` 核心模块（`domainUI.js`、`forms/bindings.js`、`forms/SchemaForm.jsx`、`forms/EntityTable.jsx`、`forms/EntityReference.jsx`、`forms/LayerChecklist.jsx`、`graph/projection.js`、`state/usePreview.js`），全部复用已注册现代组件，零原生手写控件、零 AI kicker、零跨领域座舱词污染。
- [x] C3: 升级 `strategy/*`（消费后端 `params_schema`、按绑定复合键去重并全量切换为 Radix/shadcn 组件）与 `Select.jsx`（底层统一由 shadcn/Radix `Select` 驱动）。
- [x] C4: 升级 `main.jsx`、`workflow.jsx`、`Canvas.jsx`、`Elements.jsx`、`Inspector.jsx`、`ParameterPanel.jsx`、`parameterDiff.js` 支持 `?api_version=5` 多领域切换、独立草稿与撤销栈保留、清单驱动模块投影、`/api/workflow/resolve` 即时几何反馈与无前端插件领域的通用默认视图。

## Track D — 热载荷可视化领域插件（`frontend/src/domains/thermal_cabin/`）
- [x] D1: 实现 `domains/thermal_cabin/index.js` 通过 `registerDomainUI("thermal_cabin", ...)` 挂载蓝图、剖面、桑基图、包线与动态实体编辑器。
- [x] D2: 实现 `GeometryEditor.jsx`（交互式机身站位/舱段/隔板可视化标尺含首框基准 + 动态框/桁/隔板/舱段/温区/窗编辑表）。
- [x] D3: 实现 `StackEditor.jsx` + `StackSection.jsx`（按比例绘制的多层壁面 SVG 剖面 + 两遍压缩与等效热阻可视化 + 逐舱段勾选器）与 `FloorEditor.jsx`（地板门控 + 分层/梁/毛毡可视化剖面）。
- [x] D4: 升级 `AircraftBlueprint.jsx` 与 `DynamicCabinBlueprint.jsx` 为左侧栏机头朝上动态 CAD 蓝图，支持 4 段交接包、10 框例 3-1、65 框 78 座大型客机（含 `5a`、左右分舱与同框双隔板）及空状态。

## 验收与审查
- [x] V1: 全量后端单测（287/287 通过）+ `verify-reference`（`passed: true`）+ 全量前端 7 项单测 + `pnpm --dir frontend run build`（严格 3 产物）。
- [x] V2: 无头 Chrome 端到端验收（覆盖交接包 82 工况零回归、65 框 78 座大型客机、独立第二领域 `equipment_bay` 零 Shell 修改闭环、零原生 `<select>`/`<input type=checkbox>`、零 AI kicker、0 报错）。
- [x] V3: 完成独立冷启动代码审查（Limix Astra）并全部闭环修复 4 项 P0 与 8 项 P1 意见。
