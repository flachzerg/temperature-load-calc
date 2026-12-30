# Inline Structural Workbench and Placeholder Agent Sidebar Specification

## ADDED Requirements

### Requirement: Four-Zone Flat Workbench with Inline Save-Before-Calculate Gate
工作台 MUST 取消独立全屏机型编辑器跳转，采用 4 区包豪斯平铺布局（左栏 `[AI 助手 | 机型库]` / 中上蓝图视口 / 中下流程画布或 3D 包线 / 右栏 `[机体设计 | 工况输入 | 公式结果]`），分离 `designDirty` 与 `calcStale` 双脏态；当 `designDirty` 为真时，点击计算 MUST 默认原地递增当前机型修订号（`vN → vN+1`）经完整校验保存后再触发计算，校验失败自动聚焦首个错误控件并阻断计算。

#### Scenario: Editing geometry requires valid save before calculation
- **WHEN** 用户在右栏修改机体参数触发 `designDirty` 并点击「保存并计算」
- **THEN** 若存在校验错误则阻断 `/api/workflow/calculate` 并自动聚焦对应 `[data-path]`；修正后再次点击则自动保存为 `vN+1` 并立即完成计算。

### Requirement: Structural Grouping with Merged Frames and Stringers Editing
右栏「机体设计」MUST 按机体物理结构组织为 4 个子面板（机身骨架与分舱 / 框与桁结构 / 围护壁面与物性 / 地板透明面与内热源），在「框与桁结构」中合并编辑隔框间距与全套截面尺寸、提供顺延插框微弹层与长桁一键重算，并在非座舱领域（如 `equipment_bay`）保持零座舱术语泄漏。

#### Scenario: Frames and stringers edited in one structural panel
- **WHEN** 用户打开右栏「机体设计 → 框与桁结构」
- **THEN** 同屏展示隔框完整 10 列参数表（冻结首尾列）与长桁一体表，支持 `+ 插框` 顺延 Diff 预览与长桁有效总长/交叉数一键重算。

### Requirement: Placeholder Agent Sidebar with Workbench Tool Bus
最左栏 MUST 挂载占位 `AgentDock`（消息流 + `ChangePlanCard` + 底部唯一卡片式输入框及纯内存 BYOK 配置）并对接统一 `Workbench Tool Bus`，所有 Agent 提案 MUST 经 Dry-Run 门禁校验后以 Diff 卡片呈审，确认后作为单条原子事务入统一 Undo/Redo 栈。

#### Scenario: Offline demo command runs full Dry-Run and undo loop
- **WHEN** 用户在无 API Key 离线态触发内置「顺延插框」或「负面积硬阻断」指令
- **THEN** 系统产出带门禁色条与字段级 Diff 的 `ChangePlanCard`；`hard_fail` 锁定确认按钮并支持 `[定位冲突]`，`pass` 确认应用后支持一键 `[撤销]` 精确恢复。
