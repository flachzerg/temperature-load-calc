# vNext Airframe Model and Operating Scenarios Specification

## ADDED Requirements

### Requirement: Backward-Compatible Airframe Envelope and Structural Semantics
`vnext-1` 机型模型 MUST 支持可选的 `model.airframe_envelope`、`segments[].role`、`segments[].underfloor_feature`、`segments[].cross_section_override` 及 `frame_stations[]` 截面字段（`section_width_m`、`section_height_m`、`z_center_m`、`station_role`），同时保持所有既有 5 套基线与 164 交接基准计算结果零漂移。

#### Scenario: Existing baseline models resolve without changes
- **WHEN** 加载未包含 `airframe_envelope` 或新可选字段的既有项目并运行 `resolve_vnext_model` 与 `verify-reference`
- **THEN** 校验全部通过、不污染原项目 JSON，且 164 交接基准全部保持 `passed: true`。

### Requirement: UUID-Preserving Frame Insertion and Renumbering Transaction
系统 MUST 提供 `insert_frames_and_renumber` 与 `delete_frames_and_renumber` 事务及对应 REST API，在不改变任何既有隔框 UUID `id` 的前提下，支持在指定框后插入 $N$ 个框并自动顺延重排后续数字框号，同步维护跨槽舱段长桁的 `crossings` 与 `total_length_m`。

#### Scenario: Inserting 2 frames after frame 15 shifts labels cleanly
- **WHEN** 用户在 15 框后插入 2 框（默认 `shift_renumber` 模式）
- **THEN** 生成 2 个新 UUID 框号为 `16`、`17`，原 `16..26` 自动顺延为 `18..28`，零 `15a/15b` 残留，所有舱段/隔板/地板外键引用保持有效。

### Requirement: Unified Operating Point Physics Chain (H, V/Ma, f -> T_skin)
系统 MUST 通过单一事实源 `resolve_operating_point(scenario)` 支持 `ambient_mode`（`specified | isa_offset`）、`speed_mode`（`mach | tas_ms | tas_kmh | tas_kt`）与 `recovery_factor_mode`（`handoff_table | handoff_poly | fixed`）及集总恢复因子 `recovery_factor`（默认 `0.18`），准确计算环境温度、静压、马赫数、蒙皮温度与太阳辐照度。

#### Scenario: Fixed recovery factor f=0.18 computes skin temperature without double-multiplying 0.2
- **WHEN** 工况指定 `mode="flight"`, `altitude_m=8000`, `speed_mode="mach"`, `speed_value=0.79`, `recovery_factor_mode="fixed"`, `recovery_factor=0.18`
- **THEN** 系统按 $T_s = T_{\text{env,K}}(1 + 0.18 \cdot 0.79^2) - 273.15$ 计算蒙皮温度，绝不再乘 `0.2`；且默认 `handoff_table` 模式在全部 82 交接工况上与原基准误差 `< 1e-12`。
