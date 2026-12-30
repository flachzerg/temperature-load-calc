# Tasks: Bauhaus Workbench vNext

## Wave 0 — 组件注册/主题底座 与 后端模型/工况物理内核（并行）
- [x] **W0-A1** 建立 `frontend/src/design-system/` 五层注册表、`themes/schema.json` 及 3 套主题（默认首屏 `bauhaus-light`、`teal-precision`、`bauhaus-dark`）
- [x] **W0-A2** 实现 `ThemeEngine`、`ThemeProvider`、`index.html` 零 FOUC 脚本、`ThemeSwitcher`、`:root` 令牌注入与 `--ds-*`/`--workflow-*` 别名桥接
- [x] **W0-A3** 净化 18 个 `components/ui/*.tsx` 原语、补齐 `Textarea`、将 `styles.css:227-436` 收回 `@layer components`、建立 `frontend/scripts/check-design-system.mjs` 棘轮门禁
- [x] **W0-B1** 向后兼容扩展 `vnext/schema.py` & `resolver.py`（`airframe_envelope`、`segments[].role`/`underfloor_feature`/`cross_section_override`、`frame_stations[]` 截面字段与校验）
- [x] **W0-B2** 新增 `vnext/frame_ops.py` 顺延插框/删框事务及 `/api/aircraft/frames/{insert,delete}` 接口与单测
- [x] **W0-B3** 新增 `atmosphere.py`（`H/V(Ma|m/s|km/h|kt)/f` 解析链、口径防误乘 0.2、82 工况批量生成器）、接入 `parametric_run.py`/`handoff.py`/`server.py` 并验证 164 交接基准零漂移

## Wave 1 — 4 区平铺外壳 与 第一性原理 3D/Blender 蓝图管线（并行）
- [x] **W1-A1** 扩展 `usePaneResize.js`（水平+垂直分割+宽表展开）、重构 `workflow.jsx`/`main.jsx` 为 4 区平铺壳，移除独立全屏编辑器跳转
- [x] **W1-A2** 实现双脏态（`designDirty` + `calcStale`）、「默认原地递增 `保存 vN+1 并计算`」事务流、校验失败自动聚焦阻断及统一 100 步 `useWorkbenchHistory`
- [x] **W1-B1** 实现 Python (`temperature_load/blueprint/ir.py`) 与 JS (`frontend/src/domains/thermal_cabin/blueprint/ir.js`) 同构 `AirframeGeometryIR` (`airframe-ir-1`) 及 `model_digest`
- [x] **W1-B2** 实现中栏上区 `BlueprintViewport`（2D 侧视/横剖面 + 轻量等轴 3D + 10 项 `Layers` + 双向拾取），从 `Canvas.jsx` 剥离旧悬浮蓝图
- [x] **W1-B3** 实现 `blender_generator.py` + `_blender_worker.py`（Blender 4.5 缓存出图 + `svg_fallback.py` 降级 + REST API）与 `docx_builder.py`/`workflow_report.py` 报告嵌图

## Wave 2 — 右栏合体按结构编辑器、独立工况台 与 占位 Agent 侧栏（并行）
- [x] **W2-A1** 实现右栏「机体设计」4 结构子面板（骨架分舱 / 框桁 10 列冻结合表 + `InsertFramesPopover` 顺延 Diff + 长桁重算 + 虚拟滚动 / 壁面双栏剖面 / 地板模板 + 透明面 + 内热源）
- [x] **W2-B1** 实现右栏独立「工况输入」台（`H / 速度 Ma↔V / f=0.18|查表|拟合` 实时推导 $T_{\text{env}}, T_{\text{skin}}, q_s$ + 详编手风琴 + 批量生成器）及与中栏 3D 包线双向联动
- [x] **W2-C1** 实现最左栏 `AgentDock` + `ChangePlanCard` + `AgentComposer`（纯内存 BYOK）+ `Workbench Tool Bus`（7 工具 + Dry-Run 门禁 + 5 条离线闭环演示）

## Wave 3 — 全站 CSS 收口、旧件下线、全量回归与独立审核
- [x] **W3-A1** 收口剩余分散 CSS 硬编码与 34 处原生 HTML 控件绕过，接通 `@xyflow/react`/`Envelope3D`/SVG 的 `useThemeTokens()`，下线旧全屏编辑器文件，确保 `equipment_bay` 零术语泄漏
- [x] **W3-B1** 运行全量构建（3 文件检查）、Python 单测、164 交接基准、JS 单测、`check-design-system.mjs` 与 `scripts/check_web.mjs` 无头 Chrome 实拍逐帧核验
- [x] **W3-C1** 派发 ChatGPT Astra (`codex/gpt-6.3-astra`) 执行独立代码与规范审核，闭环修复全部有效评审意见
