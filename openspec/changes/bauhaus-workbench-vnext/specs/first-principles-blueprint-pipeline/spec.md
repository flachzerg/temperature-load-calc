# First-Principles 3D Geometry IR and Blender Blueprint Pipeline Specification

## ADDED Requirements

### Requirement: Isomorphic Airframe Geometry IR
后端 `temperature_load/blueprint/ir.py` 与前端 `frontend/src/domains/thermal_cabin/blueprint/ir.js` MUST 从真实站位与 `airframe_envelope` 参数同构产出 `airframe-ir-1`，完整表达非气密雷达罩、驾驶舱、客舱、横穿机翼气密地板、下舱货舱、非气密尾锥与垂尾，并计算纯几何 `model_digest`。

#### Scenario: Thermal-only edits preserve geometry digest cache
- **WHEN** 仅修改隔热层导热系数或发射率而未改变任何几何站位/轮廓参数
- **THEN** `AirframeGeometryIR.model_digest` 保持不变，直接命中已有渲染缓存。

### Requirement: Dual-Track Interactive SVG and Blender 4.5 Headless Rendering
前端中栏上区 MUST 提供 60fps 零新增依赖的 2D 侧视/横剖面 + 轻量等轴 3D 蓝图视口（支持图层切换与双向拾取）；后端 MUST 提供基于本机 Blender 4.5 的 headless 缓存出图接口 `POST /api/aircraft/blueprint-render`，在无 Blender 环境时优雅降级为纯 Python SVG，并支持在 DOCX 报告中嵌入高清蓝图。

#### Scenario: Blender headless render caches assets and degrades gracefully
- **WHEN** 调用 `/api/aircraft/blueprint-render`
- **THEN** 本机存在 Blender 4.5 时导出矢量/高清图并写入 `tmp/blueprint_cache/{model_digest}/`，二次请求命中缓存；模拟无 Blender 环境时返回 HTTP `200` 与 `mode: "fallback_ir"` 及有效降级 SVG。
