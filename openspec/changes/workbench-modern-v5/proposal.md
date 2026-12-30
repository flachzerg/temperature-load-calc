# Workbench Modern v5 Proposal — Compact Forms, Modern Progressive Disclosure, True Heatmap & Plain-Chinese UX

## Why
User review of v4 (`c0a0705`) and a full codebase copy audit identified six structural UX flaws:
1. **Vertical form bloat**: Label-above-input rows waste ~45% vertical space in `SegmentAssemblyPanel`, forcing scrolling on 1440×940 displays.
2. **Broken pill slider geometry**: `.dock-tabs-slider` has a `999px` pill outer track while `.wf-sliding-indicator` renders a `3px` square thumb inside it.
3. **No actual heatmap on Blueprint**: `热流叠加` only renders floating text tags (which vanish when selecting a part and fail when `sankey.targets` uses `value`/`value_w`), with zero fuselage color fill.
4. **Specialist clutter on first screen**: Rarely edited parameters (skin/trim/gap overrides, recovery-factor mode column `0.18 / 查表 / 式9拟合`, underfloor details, raw provenance variables) compete with everyday fields instead of using modern progressive disclosure (zero ugly native `▶ 高级设置` triangles).
5. **Ugly version badges**: `v1` / `v2` / `vN` pills and labels clutter cards, hover breakdowns, buttons, and notices.
6. **AI kickers, broken abbreviations & formula jargon**: `面积闭合`, `联动选中`, `透明太阳`, `FR.4`, `风挡与弦窗` (typo), `交接包`, `第三章稳态`, `式9拟合`, `物理推导 (recovery)`, `地板闸门关闭`, `SECTION A-A`, and reversed `覆写` button label.

## What Changes
- **Single-Row Horizontal Compact Forms** across `SegmentAssemblyPanel` and compact inspector views (`28px` rows, label left, input + inline unit suffix right).
- **Modern Progressive Disclosure (`AdvancedDisclosure`)**: Linear/Figma-style rounded summary cards with `SlidersHorizontal` icon, live muted value chips, and animated Lucide chevron; segmented pill row drawer (`分舱舱温 | 高级计算参数 | 计算明细`) in `ScenarioWorkbench`.
- **True Blueprint Thermal Heatmap (`热图`)**: Translucent signed thermal fill clipped directly inside fuselage compartments (`clipPath`) scaled by load intensity, bottom micro color scale (`散热 ← 0 → 得热`), persistent under selection, with fixed `sankey.targets` extraction and signed hover coloring.
- **Matching Full-Pill Slider Indicator**: Unified `var(--wb-radius-pill)` on both track and active sliding indicator.
- **Zero Visible `v1/v2/vN` Version Badges**: Remove all version pills/labels from UI while preserving `data-revision` and backend revision semantics.
- **Full Plain-Chinese Copy & Terminology Overhaul**: Replace every AI kicker, `FR.`, `透明太阳`, typo, formula citation, and developer term across modeling, blueprint, flowchart, scenarios, results, physics options, and dialogs.

## Approved Visual Targets
- Modeling prototype: `tmp/gflow_v5_prototypes/p1/images/2026-12-30/f40ebe70-e8ad-4008-9c8a-f6ba6a254426_2k.jpg`
- Scenarios prototype: `tmp/gflow_v5_prototypes/p2/cd6030de-5427-41d2-adb2-dc717c4a924a_1.jpg`

## Invariants
- Zero raw HTML controls (`<button>`, `<input>`, `<select>`, `<textarea>`, `input[type=checkbox]`).
- Zero hardcoded hex in CSS/JS (`--wb-*` tokens only).
- Zero `U+00B7` (`·`) in `domains/thermal_cabin/` and `workbench/production/`.
- Zero domain leakage in `workbench/production/`.
- Zero new npm/Python dependencies; zero solver math regression (82-case `6998.57855438952 W` exact parity).
