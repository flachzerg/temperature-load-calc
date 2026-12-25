# Proposal: 模块化热载荷工作台 v4（线性管线、3D 包络、去冗余 UI 与参考版式对齐 Word）

## 背景与核心问题

基于实机测试与冷启动源码审计，v3 存在五类影响工程可用性的核心问题：

1. **Windows 端口共享导致旧后端静默劫持**：`ThreadingHTTPServer` 默认 `allow_reuse_address = True`，允许旧进程与新进程同时绑定同一回环端口，导致新前端请求打到无 `parameter_catalog` 的旧后端，表现为“暂无可编辑参数”、包线空白与旧版导出。
2. **网状 14/22 节点 DAG 理解成本过高**：物理计算本质是“边界 -> 净面积 -> 4 组并行传热支路（含可选自定义分支） -> 热平衡与 UA”，平铺网状连线造成交叉线与裸内部 ID（`n04`、`n16`、`n22`）干扰。
3. **AI 装饰性文案与冗余控件**：界面残留 `CAD-26F`、`关联高亮`、`交接默认值`、`B4/B26` 等工程不友好文案，每行重复的“定位”十字列、挤压表格的 12 项超长纵栏、堆叠卡片式左栏与过大 KPI 卡片均降低了信息密度与专业度。
4. **包线页缺少三维空间视角与直接编辑能力**：工程师既需要直观审视 `环境温度 × 海拔高度 × 热载荷` 三维包络面及零热流切面，也需要直接在线编辑/新增工况并同步重算。
5. **Word 报告尚未严格对齐参考交接文档**：v3 导出 `.docx` 缺失 `w:tblCellMar`（`0` vs 参考 `28`）、缺失 `TableGrid` 样式、章节与表题体例不一致、正文残留原始 `scenario_id`（如 `air-ISA-6000`）。

## 变更范围（已吸收 Astra 冷启动审查的全部 P0/P1/P2 意见）

1. **后端独占绑定、版本握手、自定义海拔压力与参考 1:1 Word 对齐（Track A）**：
   - `server.py` 实现 `ExclusiveThreadingHTTPServer`（`allow_reuse_address = False` + Windows `SO_EXCLUSIVEADDRUSE`），显式非零端口冲突时立即报错，`--port 0` 保留动态端口；`/api/workflows` 新增 `"api_version": 4`。
   - `workflow_parameters.py` 定义唯一公共函数 `pressure_at_altitude(altitude_m: float) -> float`（14 个标准高度严格返回 `PRESSURE_TABLE` 原值；`[-500, 15000]` 区间内其余高度采用确定性对数线性气压插值与标准大气公式外推），并由 `handoff.py` 与 `workflow_traces.py` 统一调用，允许浮点海拔。
   - 保持当前 `handoff.py` 恢复系数历史口径（与交接复算程序一致），补充边界回归测试，不在本次 UI 升级中隐式改变物理模型。
   - Word 报告严格按 `docs/热载荷计算交接包_20261220/02_最终报告/热载荷计算隔热层加厚版-太阳最大投影.docx` 对齐 `w:tblCellMar`（`top/bottom=28, left/right=48` dxa）、`TableGrid`（且 `_fixed_table` 保证 `tblStyle` 位于 `tblW` 之前）、真实章节标题（`1　概述`、`4　计算过程（...）`、`5　包线工况结果`、`6　结论与假设`、`附录 A　小温差工况 UA 异常值`）、封面三行与太阳角动态副标题、页眉、字号及清洗所有裸 `scenario_id`，同时保留 v3 已修正的准确数值（如 `1089.4 W/K`）、可编辑公式、双层重复表头与脱敏安全。
2. **四阶段线性模块化流程 + 领域图标（Track B，彻底隐藏旧 DAG）**：
   - 将底层 22 节点投影为 4 阶段 7 张核心模块卡片 + 动态阶段 3+ 自定义/变换分支卡片，彻底隐藏旧 ReactFlow 网状 DAG 入口，保持底层执行图 100% 兼容。
   - 每张模块卡片均保留清晰领域图标（`lucide-react`），模块功率严格从 `case.sankey.sources` 读取，杜绝 `n13 loads.structure` 重复加总。
   - 策略接口严格从节点 `strategy_slots` 与运行时注册表读取（覆盖全部 9 个真实接口：`insulation.effective`、`gap.transfer`、`floor.transfer`、`solar.effective_area`、`solar.transmittance`、`personnel.sensible`、`skin.boundary`、`partition.transfer`、`ua.definition`）；带参数策略（指定太阳角、指定蒙皮温度、固定气隙换热）采用原位参数确认表单，以单次事务提交。
   - 自定义分支严格使用真实注册类型（`custom.heat_source`、`transform.heat_scale`、`custom.scale_factor`、`transform.temperature_bias`、`custom.formula` 及合法外部插件），修复 `removeSteps()` 对 1 对 N 共享温度偏置的完整恢复能力。
3. **去 AI 冗余 UI、现代字体、5 组 4 列参数表、蓝图纠偏与完整 UX 闭环（Track C）**：
   - 清理所有 AI kicker、裸节点 ID、`交接默认值`、`B4/B26` 前缀、`"定位"`列与 `U+00B7`；升级现代中文字体与 `tabular-nums` 等宽数字。
   - 参数表保留底层 12 分组 `item.group/path` 逻辑，新增 5 类工程下拉展示投影（`围护结构 / 地板与端隔板 / 透明面与太阳 / 人员与设备 / 求解与精度`）+ 4 列宽表（单位内嵌输入框）。
   - 修正 `AircraftBlueprint.jsx` 既有节点错位（点击 4/26 框准确选中 `partition.endwall`），统一消费 `pipelineModel.js` 的单一映射源。
   - 左侧无边框细线工况树、顶部 `api_version === 4` 强校验横幅、工作台级 `Ctrl+Z/Y` / `[` / `]` / `Ctrl+1..2` / `Alt+1..4` 快捷键、侧栏折叠与拖宽限宽（`360–860px`、双击重置 `440px`、中栏 `>= 512px`、窄屏降级）、统一 `Inspector` 的 `requestClose()` 背景点击+指针源+未保存保护。
4. **可交互 3D 包络坐标轴（温度-海拔-热载荷）+ 同步可编辑包线表（Track D）**：
   - 零外部依赖原生 3D 坐标立方体（拖拽旋转、滚轮缩放、半透明 `Z = 0` 平面、分模式分天气族有序三角网格曲面、三大极值浮标、三向虚线垂足投影、一键正交三视图切换），完整覆盖单工况、零跨度、全零热流、`UA = null` 与小温差极端 UA（稳健/全范围切换）等退化边界。
   - 右侧同步可编辑工况表支持单元格直改、`+ 新增工况`、删行（禁止删空且删除焦点后自动迁移合法 `scenario_id`）、RFC-4180 工况 CSV 导入导出（含回滚校验）、统一走父组件 Undo/Redo 历史，并修正附录 A 分子拆解严格汇总 `wall_w + floor_w + partition_w`。

## 非目标（Out of Scope）

- 不改动已有 164 工况物理求解口径（含历史恢复系数口径）；
- 暂不将 Word 报告改版为自定义出版新主题，严格以交付参考 `.docx` 为准；
- 不安装任何新的 Python 或 npm 第三方依赖，保持 3 个静态 dist 入口不变（禁止动态 `import()` 拆出额外 chunk）。
