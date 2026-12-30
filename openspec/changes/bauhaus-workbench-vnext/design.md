# Design: Bauhaus Workbench vNext

## 1. Unified Component Registry & VS Code-Style Theme Engine
- 入口：`frontend/src/design-system/index.ts`（L1 基础原语 / L2 工程控件 / L3 布局容器 / L4 数据表格与诊断 / L5 A2UI 原语）。
- 主题清单：`bauhaus-light.theme.json`（**首屏默认**）、`teal-precision.theme.json`、`bauhaus-dark.theme.json`，均遵循 `themes/schema.json`。
- Token 分层：`Primitive → Semantic Workbench (--wb-*) + Geometry (--wb-radius-*, --wb-shadow-*, --wb-border-pane, --wb-control-*, --wb-table-*) → Component Overrides`；迁移期保留 `--ds-*` 与 `--workflow-*` 别名指向 `var(--wb-*)`。
- 运行时：`frontend/index.html` 内联 `<0.5 KB` 零 FOUC 初始化脚本；`ThemeEngine.applyTheme()` 写入 `:root` 级 `<style id="wb-active-theme">` 覆盖全部 Radix Portal，并经 `useThemeTokens()` 驱动 `@xyflow/react`、`Envelope3D` 与蓝图 SVG。
- 门禁：`frontend/scripts/check-design-system.mjs` 棘轮校验原始 HTML 控件、未登记 hex/圆角/阴影、重复 CSS 变量声明与 WCAG AA `>= 4.5:1` 对比度。

## 2. Backward-Compatible vNext Model, Frame Ops & Scenario Physics
- `model.airframe_envelope`（可选，纯几何语义）：描述 4 框前非气密雷达罩、26 框后非气密尾锥、中央翼盒参考与垂尾，缺省时由 `resolve_vnext_model()` 按既有细长比/周长规则推导。
- `segments[]` 增加可选 `role`、`underfloor_feature`、`cross_section_override`；`frame_stations[]` 增加可选 `section_width_m`、`section_height_m`、`z_center_m`、`station_role`。
- `temperature_load/domains/thermal_cabin/vnext/frame_ops.py`：`insert_frames_and_renumber` / `delete_frames_and_renumber` 保持既有框 UUID `id` 永不变更，默认纯数字框号顺延 `+N`（`5a → 7a`），联动更新跨槽舱段长桁 `crossings` 与 `total_length_m`，删框遇外键引用返回 `422`。
- `temperature_load/domains/thermal_cabin/atmosphere.py`：`resolve_operating_point(scenario)` 统一解析 `ambient_mode`（`specified | isa_offset`）、`speed_mode`（`mach | tas_ms | tas_kmh | tas_kt`）、`recovery_factor_mode`（`handoff_table | handoff_poly | fixed`）与集总因子 `recovery_factor`（默认 `0.18`，绝不二次乘 `0.2`；式 9 多项式限定 `[1000, 7620) m`）。

## 3. First-Principles `AirframeGeometryIR` & Dual-Track Blueprint Pipeline
- Python (`temperature_load/blueprint/ir.py`) 与 JS (`frontend/src/domains/thermal_cabin/blueprint/ir.js`) 同构产出 `airframe-ir-1`（固定环点数 `M=48`，含 16 位纯几何 `model_digest`）。
- 交互态：浏览器纯 SVG 正交侧视 + 联动横剖面 + 轻量 4×4 等轴 3D 投影（零新依赖，`<11 ms`），支持 10 项 `Layers` 开关与 `data-pick-group`/`data-pick-id` 双向拾取。
- 出图态：`temperature_load/blueprint/blender_generator.py` 隔离调用本机 **Blender 4.5**（`BLENDER_PATH` → `which blender` → `D:\3D-Tools\Blender 4.5\blender.exe`），`bmesh` 放样 + Freestyle/LineArt 导出 SVG/PNG/GLB/BLEND，缓存于 `tmp/blueprint_cache/{model_digest}/`，无 Blender 优雅降级为 `svg_fallback.py`；`docx_builder.py` 扩展最小 OOXML 嵌图供 `workflow_report.py` 插入图 2-1。

## 4. 4-Zone Flat Workbench, Inline Structural Design & Agent Tool Bus
- 布局：左栏可折 36px（`[AI 助手 | 机型库]` + 主题切换）| 中栏（38px 紧凑顶栏 + 上区 `BlueprintViewport` / 水平分隔条 / 下区 `[计算流程画布 | 3D 包线图]`）| 右栏默认 480px 支持宽表展开 820px+（`[机体设计 | 工况输入 | 公式结果]`）。
- 状态机：`savedAircraft` vs `draftAircraft` + `designDirty` + `calcStale`；`designDirty === true` 时主 CTA 为 **`保存 v{N+1} 并计算`**（校验失败阻断计算并自动聚焦首个错误控件）；统一 100 步 `useWorkbenchHistory` 覆盖机体/工况/画布/Agent。
- 右栏「机体设计」4 子面板：① 机身骨架与分舱（含面积闭合）② 框与桁结构（10 列冻结合表 + `InsertFramesPopover` 顺延 Diff 预览 + 长桁一键重算 + 60+ 行虚拟滚动）③ 围护壁面与物性 ④ 地板、透明面与内热源。
- 占位 Agent：`AgentDock` + `ChangePlanCard` + `AgentComposer`（纯内存 BYOK）+ `Workbench Tool Bus`（7 个原子工具 + Dry-Run 门禁 + 5 条离线闭环演示指令）。
