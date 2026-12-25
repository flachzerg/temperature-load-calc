# Design: 多领域可插拔工作台与动态参数化热载荷架构

## 1. 总体三层边界与反过拟合约束

- **L0 通用工作台基础设施（`temperature_load/workbench/` + `frontend/src/workbench/`）**：不认识座舱、框桁、热流、太阳、UA 或具体机型；一切实体表、策略表单、视图投影、指标与导出均由清单驱动。
- **L1 领域包（`temperature_load/domains/<id>/` + 可选 `frontend/src/domains/<id>/`）**：封装领域实体、物理求解、策略实现、参数目录、视图投影与专属可视化插槽。
- **双物理版本隔离**：`thermal_cabin` 内显式区分 `physics_profile = handoff_20261220_v1`（保留既有 `handoff.py` 求解内核与交付 Word 报告）与 `physics_profile = parametric_cabin_v1`（《流程图.pptx》①–⑰ 动态实体与多气隙层栈）。两者共用 DomainPack 外壳，互不污染。

## 2. 后端核心契约

1. **`WorkflowRegistry` & `DomainPack`**：以 `(domain_id, workflow_id, version)` 索引；兼容旧 `register(node_registry, strategy_registry)` 并新增 `register_domain(workflow_registry)`。
2. **`CompiledRun`**：统一 `plan / execute_case / compare_case / summarize / build_snapshot`；区分 `validation_mode = static | observed`。
3. **隐私安全的 `StrategySpec.params_schema`**：使用 `binding: { scope, owner_type?, field }`，不出现裸 `path` 键，直接通过 `workflow_privacy.redact()` 审查。
4. **动态实体与 `LayerStack`**：
   - 实体 ID 稳定，框站位由间距累加派生，共享边界框默认首段闭区间/后续段左开右闭；
   - `LayerStack` 分离几何解析 `resolve_stack()`（实时返回有效厚度、压缩量、压缩率与闭合诊断）与热路求解 `solve_stack()`（耦合多气隙同步迭代 $\max_j |\Delta R_{\text{gap},j}| < \epsilon_R$，无气隙直算解析解）；
   - 地板门控 `floor_active = project_enabled AND segment_enabled AND branch_enabled`，支持 `double_cavity_fin_v1 / layered_floor_v1 / specified_u_v1`，结果按 `floors_by_id` 存储；
   - 隔板支持外端与舱间隔板（舱间隔板单次求解、两舱记 $\pm Q$、整机净和为 0）。
5. **v3 工程格式与路由**：新增 `project.v3.schema.json`；保留 `/api/workflows`（v4 兼容），支持 `?api_version=5`、`/api/schema/v3`、`/api/workflow/catalog`、`/api/workflow/resolve`，CLI 与 HTTP 共用注册分发层。

## 3. 前端现代组件化与可视化设计

1. **组件注册表（零原生手写控件）**：在 `frontend/src/components/ui/` 复用既有 11 个 shadcn 组件并补齐注册基于 `radix-ui` 的 `switch.tsx`、`popover.tsx`、`tooltip.tsx`、`toggle-group.tsx`、`separator.tsx`、`scroll-area.tsx`。工作台所有下拉、复选、开关、弹层、提示、分段切换均经注册组件渲染。
2. **图形化优先与去 AI Kicker**：
   - 使用图标 + Tooltip 替代冗长状态文字，移除一切装饰性标签与说教性副标题；
   - 壁面/地板层叠编辑器内置按真实毫米比例绘制的交互式 SVG 剖面（外蒙皮、气隙对流波纹、名义隔热棉虚线框 vs 压缩实心填充、内衬、地板梁与毛毡），修改厚度或勾选层时即时联动重绘；
   - 计算区域编辑器顶部内置交互式机身站位/舱段标尺条，直观看清各框站位、舱段区间、隔板位置与地板分布。
3. **跨领域零修改证明**：`equipment_bay` 仅写后端 3 个文件，前端不注册任何领域 UI 文件即可通过通用 Shell 完成画布展示、策略切换、参数编辑、计算、追踪、包线与导出全流程。
