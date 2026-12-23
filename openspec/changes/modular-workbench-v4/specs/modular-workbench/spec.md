# Specification: 模块化热载荷工作台 v4

## ADDED Requirements

### Requirement: 独占端口绑定与 API 版本握手

系统 SHALL 在 Windows 上阻止两个本地工作台后端静默共享同一回环端口，并在前后端版本不匹配时阻断误导性空参数界面。

#### Scenario: 显式非零端口被占用时快速失败

- **WHEN** 已有进程占用本地端口 `P`（`P > 0`），用户再次启动 `temperature_load serve --port P`
- **THEN** 服务端 MUST 通过 `allow_reuse_address = False` 与 Windows `SO_EXCLUSIVEADDRUSE` 阻止端口共享，并抛出包含端口号的清晰错误
- **AND** `--port 0` SHALL 继续允许操作系统分配多个互不冲突的临时端口

#### Scenario: 前端检测到旧后端或缺失参数目录

- **WHEN** 前端请求 `GET /api/workflows`，响应缺少 `api_version === 4` 或 `parameter_catalog.groups` 为空
- **THEN** 前端 MUST 展示明确的中文版本不匹配诊断横幅并提示清理旧服务进程重启
- **AND** 不得误报“当前工程暂无可编辑参数”

---

### Requirement: 确定性自定义海拔气压插值与历史恢复口径冻结

系统 SHALL 在不改变 14 个标准高度及 164 交接工况计算结果的前提下，支持包线内 `[-500, 15000]` m 任意有效浮点海拔的完整求解、追踪与导出。

#### Scenario: 标准高度保持零漂移

- **WHEN** 工况高度精确命中 `PRESSURE_TABLE` 中的 14 个标准高度之一
- **THEN** `pressure_at_altitude(altitude_m)` MUST 返回与 `PRESSURE_TABLE` 逐值完全相等的压力
- **AND** 双太阳策略 164 工况求解结果 SHALL 与改造前基准保持零漂移并满足交接容差

#### Scenario: 自定义中间与边界海拔完成全链路计算

- **WHEN** 用户在包线中新增或编辑海拔为 `1500 m` 或 `5500.5 m` 的有效工况并触发求解、公式追踪与报告导出
- **THEN** `workflow_parameters.py`、`handoff.py` 与 `workflow_traces.py` MUST 统一通过 `pressure_at_altitude()` 解析压力，全链路成功返回有限值，不发生 `KeyError`
- **AND** 越界（`< -500` 或 `> 15000`）或 `NaN / Infinity` 海拔 MUST 返回结构化参数校验错误

---

### Requirement: 参考交付材料 1:1 对齐的 Word 报告

系统 SHALL 严格按交付参考文档 `热载荷计算隔热层加厚版-太阳最大投影.docx` 的表格边距、样式、章节标题与封面结构生成 Word 报告，同时保持动态参数与准确计算值。

#### Scenario: 数据表包含参考边距与合规 OOXML 属性顺序

- **WHEN** 调用 `generate_workflow_docx` 生成默认 82 工况或改参后的报告
- **THEN** 全部 28 张数据表 MUST 带有 `w:tblCellMar`（`top/bottom=28, left/right=48` dxa）与已定义的 `TableGrid` 表格样式，且 `<w:tblStyle>` 位于 `<w:tblW>` 之前
- **AND** 封面三行（含动态隔热层与公开太阳角副标题）、页眉与章节标题（`1　概述`、`4　计算过程（...）`、`5　包线工况结果`、`6　结论与假设`、`附录 A　小温差工况 UA 异常值`）MUST 对齐参考体例

#### Scenario: 清洗内部标识且不回退准确数值

- **WHEN** 生成包含修改高度的代表工况或私有自定义节点的 Word 报告
- **THEN** 报告正文与表格中 MUST NOT 出现 `air-ISA-6000` 等裸 `scenario_id`，第 4 章标题 MUST 反映实际代表工况参数，私有节点配置 MUST 保持脱敏
- **AND** 既有已修正物理结果（如 `7000 m ISA+25` 的 `UA = 1089.4 W/K`）MUST 保持不变

---

### Requirement: 四阶段线性模块化流程与领域图标（隐藏旧网状 DAG）

系统 SHALL 以 4 阶段线性模块化流程作为主工作台唯一流程视图，彻底隐藏旧网状 ReactFlow DAG 画布，同时保留底层 22 节点图执行与老工程兼容性。

#### Scenario: 四阶段卡片与领域图标呈现

- **WHEN** 打开主工作台默认流程视图
- **THEN** 画布 MUST 按左到右渲染 4 阶段（`01 边界与工况`、`02 舱段与净面积`、`03 并行热载荷模块组 [3A/3B/3C/3D + 自定义分支槽位]`、`04 分舱热平衡与 UA`），无交叉连线、无旧 DAG 入口
- **AND** 全部 7 张核心模块卡片及每张动态分支卡片 MUST 渲染对应的清晰领域图标

#### Scenario: 功率汇总不重复计入与原位子步骤展开

- **WHEN** 查看任意工况下的模块化流程卡片数值
- **THEN** 3A/3B/3C/3D 卡片功率 MUST 严格读取 `case.sankey.sources` 分舱签名贡献，不得将跨模块 `loads.structure`（`n13`）重复加总
- **AND** 展开任一模块卡片 MUST 原位展示中文子步骤及输出值（不显示 `n04/n16` 等裸 ID），点击子步骤定位右侧 `公式过程`

#### Scenario: 全 9 类策略热插拔与伴随参数单事务提交

- **WHEN** 用户在模块卡片上点击任意策略芯片
- **THEN** 选项 MUST 从真实节点 `strategy_slots` 与运行时注册表动态读取（覆盖全部 9 个真实接口与外部插件）
- **AND** 切换到 `solar.effective_area/direct_projection`、`skin.boundary/prescribed` 或 `gap.transfer/fixed_h` 时 MUST 在原位确认必需参数并以单次 Undo/Redo 事务提交；取消不得留下半成品配置

#### Scenario: 线性自定义分支与共享温度偏置无损删除

- **WHEN** 用户点击 `+ 添加自定义分支` 添加 `custom.heat_source`、`transform.heat_scale`、`custom.scale_factor`、`transform.temperature_bias`（局部/全局）或合法外部插件，或删除已有 1 对 N 共享温度偏置节点
- **THEN** 非结构自定义分支 MUST 仅汇入 `loads.total_balance` 而不污染纯结构 `loads.ua`，删除 1 对 N 共享温度偏置 MUST 无损恢复所有下游终端边
- **AND** 含多设备、公式节点、私有节点或非标准 ID 的老工程 JSON 加载与保存 MUST 完整保留所有实例与配置

---

### Requirement: 去 AI 冗余 UI、5 组 4 列现代参数表与蓝图纠偏

系统 SHALL 移除无意义 AI 标签、开发术语、冗余列与 12 项超长纵栏，提供现代高可读性的参数编辑与蓝图联动体验。

#### Scenario: 5 类下拉与 4 列宽表完整映射 12 组底层参数

- **WHEN** 用户打开右侧 `参数` 标签页
- **THEN** 页面 MUST NOT 渲染 12 项纵向侧栏与 `"定位"` 十字列，MUST 通过 5 类工程下拉（`全部参数 / 围护结构 / 地板与端隔板 / 透明面与太阳 / 人员与设备 / 求解与精度`）呈现全部 12 组参数，且标量表仅保留 `参数 | 符号 | 数值 | 与默认差值` 四列（单位内嵌输入框内）
- **AND** 可见文案 MUST NOT 包含 `CAD-26F`、`关联高亮`、`交接默认值`、`n04/n16/n22`、裸 `B4/B26` 前缀或 `U+00B7` 中点，全部底层的 `item.group / path / scale / n22 / CSV & JSON 导入导出` 契约保持不变

#### Scenario: 机身蓝图精准双向联动

- **WHEN** 用户悬停参数行、流程模块或热流分解条，或点击蓝图上的 4 框/26 框端隔板、地板、透明面与太阳区域
- **THEN** 蓝图对应结构部位 MUST 向上浮起并琥珀色高亮；点击 4 框/26 框 MUST 选中 `partition.endwall`（默认 `n18`）与 `地板与端隔板` 类别，不再错选 `n14`

---

### Requirement: 可交互 3D 包络坐标轴与同步可编辑工况表

系统 SHALL 在包线页提供单行紧凑极值带、零依赖可交互 3D 坐标轴与同步可编辑工况输入表。

#### Scenario: 3D 坐标交互、三视图切换与退化边界保护

- **WHEN** 用户在包线页拖动旋转、缩放、切换 `X/Z` 轴或点击 `3D 透视 / 温度-热量 / 海拔-热量 / 温度-海拔 / 重置视角`
- **THEN** 3D 舞台 MUST 流畅渲染分模式分天气族有序半透明包络曲面、零基准切面（单位随 Z 轴在 `W` / `W/K` 间切换）、三大极值浮标与悬停三向虚线垂足
- **AND** 在单工况、零跨度、全零热流、`UA = null` 与极端小温差 UA 场景下 MUST 不产生 `NaN / Infinity` 或跨模式假曲面，并支持稳健/全范围 Z 轴切换

#### Scenario: 在线编辑、增删、CSV 导入工况与附录 A 口径修正

- **WHEN** 用户在右侧同步表格编辑工况参数、新增行、删除当前焦点行、导入 RFC-4180 工况 CSV 或展开小温差附录 A
- **THEN** 所有修改 MUST 进入父级统一 Undo/Redo 栈，删除当前行后自动迁移合法 `scenario_id`（禁止删空），重新计算后 3D 曲面与结果表实时同步
- **AND** 附录 A 分子拆解 MUST 严格汇总 `ua_numerator_breakdown.wall_w + floor_w + partition_w`，明确区分已计入结构热流与 UA 物理分子

---

### Requirement: 完整侧栏折叠、弹窗关闭与快捷键 UX 闭环

系统 SHALL 保障侧栏、弹窗、快捷键与跨视图状态切换在桌面宽屏与窄屏下均一致可靠。

#### Scenario: 侧栏折叠、限宽保护与会话态保留

- **WHEN** 用户点击收起按钮或按 `[` / `]`（非输入态）、拖动右栏分割线、双击分割线或使用 `Ctrl+1/2`、`Alt+1..4` 切换视图与标签
- **THEN** 左/右栏平滑展开折叠，右栏限宽 `360–860px`（双击还原 `440px`、`>= 680px` 自动收起左栏、中栏严格保底 `>= 512px`，极窄屏自适应降级）
- **AND** 视图与标签切换 MUST 保持参数筛选、模块展开、滚动条、3D 相机视角与全局 `Ctrl+Z/Y` 撤销栈

#### Scenario: 模态弹窗统一关闭与未保存保护

- **WHEN** 用户单击半透明背景遮罩、按 `Esc`、点击取消或关联跳转关闭节点弹窗
- **THEN** 若 `pointerdown` 源自弹窗内部（如拖选文本拖出边界）MUST 忽略关闭；无未保存改动时直接关闭；存在真实未保存改动时 MUST 弹出顶部轻提示条（`放弃修改 / 继续编辑`）
