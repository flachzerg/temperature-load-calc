# 规格：交付级 Word（`.docx`）与多格式计算书升级（`delivery-docx-report`）

## ADDED Requirements

### Requirement: 复用纯标准库 OOXML 原语与独立交接版模板
系统 SHALL 抽取纯标准库 OOXML 构建能力供 v1 与 v2 共享，同时保持 v1 [layout.xml](file:///D:/Desktop2/temperature-load-calc/temperature_load/templates/layout.xml) 与 [styles.xml](file:///D:/Desktop2/temperature-load-calc/temperature_load/templates/styles.xml) 零回归破坏。

#### Scenario: v1 报告回归零破坏且 v2 支持纵向合并表头
- **WHEN** 运行现有 v1 报告测试 `tests/test_report.py`
- **THEN** v1 的 4 分节、装订线与 `14003 twip` 表宽全部保持 100% 通过
- **AND** 共享表行生成器支持 `w:vMerge`（`restart` / `continue`）、`w:gridSpan`、两行 `w:tblHeader` 重复表头与 `tblW = sum(gridCol) = sum(tcW)` 校验

### Requirement: 完整还原 `02_最终报告` 的 6 章 + 附录 A + 28 表 + 编号 OMML 公式
v2 Word（`.docx`）导出 SHALL 动态生成对标 `docs/热载荷计算交接包_20261220/02_最终报告` 的工程交付报告，全部数值直读未舍入 `ReportSnapshot`。

#### Scenario: 标准 82 工况交付报告结构与公式完整性
- **WHEN** 对默认 82 工况工程执行 `scope="envelope"`、`representative_scenario_id="air-ISA-6000"` 的 `.docx` 导出
- **THEN** 生成的 DOCX 包含 3 个页面分节（纵向封面及第 1–4 章 / 横向第 5 章 / 纵向第 6 章及附录 A），封面隐藏页眉页脚，正文含右对齐报告名页眉与 `PAGE / NUMPAGES` 页脚
- **AND** 包含完整 6 章与附录 A、至少 28 张带 6 边框的规范数据表（含 7 张输入表、2 张太阳方法表、18 张横向 14 列双层合并表头热流表与 6 列 UA 表、附录小温差表）
- **AND** 包含原生可编辑 `m:oMath` 公式（`7484 / 1474 twip` 无边框编号布局表，含 `(3-1)`…、`(4-1)`…、`(A-1)` 等右侧对齐编号及 `式中` 符号说明）
- **AND** 第 4 章 6000 m ISA 演算与第 5 章包线表全部来自同一份未舍入计算结果（无旧报告 `264.8 W` 偏差，无 `7000 m ISA+25` UA 二次舍入错误，实得 `1089.4 W/K`）

### Requirement: 导出范围与第 4 章典型演算工况解耦
导出接口 `/api/workflow/export` SHALL 将 `scope` 与 `representative_scenario_id` 作为独立参数处理，并保持严格脱敏边界。

#### Scenario: 全量包线导出指定第 4 章典型工况不裁切第 5 章
- **WHEN** 请求 `{"run_id": "...", "format": "docx", "scope": "envelope", "representative_scenario_id": "air-ISA-6000"}`
- **THEN** 第 4 章对 `air-ISA-6000` 展开完整分项推导，第 5 章仍保留全部 82 个包线工况
- **AND** 私有节点配置与本地来源路径绝不泄露至 Word 正文、表格、页眉页脚或属性中
- **AND** HTML 汇总表展示太阳热流（W）而非仅辐照度，CSV 包含分舱结构/太阳/人员/设备/总计/UA 明细列
