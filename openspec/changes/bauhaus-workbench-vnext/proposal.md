# Proposal: Bauhaus Workbench vNext (统一组件注册、主题引擎、内联按结构机体设计、工况推导、第一性原理蓝图与占位 Agent)

## Why
客户在实际机体热载荷设计中频繁调整机身结构（尤其是中间插框、改框桁、调气密地板与货舱段），现有流程存在五大痛点：
1. **独立全屏机型编辑器与右侧参数栏割裂**：反复切换编辑与计算界面效率低，且易混淆未保存改动与已保存版本。
2. **按计算步骤拆表反直觉**：隔框间距与截面、长桁布置与截面被拆到两步不能同屏修改；现有插框生成 `1a/1b` 不符合机体顺延编号习惯。
3. **工况物理输入不够直观**：交接包核心链路为「高度 $H$ + 速度 $V/Ma$ + 恢复系数 $f$（默认 0.18 或查表/拟合）→ 蒙皮温度 $T_s$ → 热载荷」，但现行表格仅接收 `Ma` 且未显式暴露 $f$ 与 $V$。
4. **蓝图与真实机体脱节**：现行蓝图靠启发式估直径，无法从第一性原理动态反映雷达罩（4 框前）、驾驶舱（4–11）、客舱与横穿机翼气密地板（16–23）、后机身货舱（24–26）及非气密尾锥垂尾。
5. **前端样式碎片化且缺乏主题机制与 Agent 接入位**：21 个 CSS 文件含 1,048 处硬编码 hex 与 34 处原始控件绕过，需先统一注册组件库并引入 VS Code 式 JSON 主题引擎（首屏默认包豪斯平面亮色 `bauhaus-light`，保留 `teal-precision` 与 `bauhaus-dark` 一键切换），同时预留占位 Agent 侧栏与 Workbench Tool Bus。

## What Changes
- **组件库与主题引擎（Wave 0）**：建立 `frontend/src/design-system/` 五层统一组件注册表与 VS Code 式 JSON `ThemeEngine`（默认首屏 `bauhaus-light`，零 FOUC，含几何/圆角/细线/阴影令牌与静态棘轮门禁 `check-design-system.mjs`）。
- **后端数据模型与物理内核（Wave 0）**：向后兼容扩展 `vnext-1`（`airframe_envelope`、`segments[].role` / `underfloor_feature`、`frame_stations[]` 截面字段）；新增 UUID 零断裂顺延插框/删框事务 `frame_ops.py`；新增统一大气与蒙皮温度模块 `atmosphere.py`（支持 `H / V(Ma|m/s|km/h|kt) / f(0.18|查表|式9拟合)` 与 82 工况批量生成器，严格锁定集总因子 $f$ 杜绝与 $0.2r$ 混乘，保持 164 基准零漂移）。
- **4 区平铺壳与第一性原理双轨蓝图（Wave 1）**：取消独立全屏机型编辑器，升级为 4 区包豪斯平铺外壳与双脏态状态机（`designDirty` + `calcStale`，点击计算时默认原地递增修订号 `保存 vN+1 并计算`）；实现 Python/JS 同构 `AirframeGeometryIR`（`airframe-ir-1`）、中栏上区 60fps 2D/3D 交互蓝图视口、本机 **Blender 4.5** Headless 缓存出图管线与 Word 报告嵌图。
- **右栏按结构机体设计、独立工况台与占位 Agent（Wave 2）**：右栏按机体结构重组 4 子面板（骨架分舱 / **框桁合表 + 顺延插框 + 一键重算** / 围护壁面 / 地板透明面与内热源）；独立「工况输入」一级台与 3D 包线联动；最左栏接入占位 `AgentDock` + `ChangePlanCard` + `Workbench Tool Bus`（7 个原子工具 + 5 条离线闭环指令）。
- **全站收口、多领域兼容与独立审核（Wave 3）**：清零剩余 CSS 硬编码与原生控件绕过、下线旧全屏编辑器、验证 `equipment_bay` 零术语泄漏与全量 E2E，最终交由 ChatGPT Astra (`codex/gpt-6.3-astra`) 独立审核。

## Non-goals
- 不引入重型前端运行时框架（Ant Design / MUI / Ark UI / Three.js 等），维持 `vite build` 3 文件离线产物与 `pyproject.toml` 零第三方运行时依赖。
- 不破坏现有 5 套预置机型、旧 v2/v3 工程兼容性及 164 项交接计算基准。
- 本阶段 Agent 侧栏采用确定性离线规划器 + 可选纯内存 BYOK 接缝，不强绑定特定云端大模型后端。
