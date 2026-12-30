# Workbench Modern v5 Tasks

## Track 1 — Modeling Single-Row Compact Forms, Modern Disclosure & Plain-Chinese Copy
- [x] Create modern `AdvancedDisclosure` component (`SlidersHorizontal`, summary chips, animated `ChevronDown`, zero native `<details>`/`▶`).
- [x] Add `inline` single-row horizontal mode to `DockField` in `BodySkeletonPanel.jsx`; remove `v${model.revision}` badge and AI kickers.
- [x] Refactor `SegmentAssemblyPanel.jsx` into single-row compact fields + `更多壁板参数` / `更多地板参数` modern disclosure cards; fix reversed `覆写` -> `恢复默认`, remove `面积闭合` badge, purge `FR.` & `透明窗`.
- [x] Add `更多列` progressive disclosure toggle to `FramesStringersPanel.jsx`; fold specialist sections cleanly in `WallPropertiesPanel.jsx` & `FloorGlazingLoadsPanel.jsx`.
- [x] Clean copy in `AircraftDesignDock.jsx`, `StackSection.jsx` (`壁板剖面图`), `FloorSectionSVG.jsx`, `designIndex.js`.
- [x] Update `design.test.mjs` and `editor.test.mjs`; verify zero `U+00B7`, zero hex, zero raw controls.

## Track 2 — Blueprint True Heatmap, Pill Slider Fix & Flowchart/Results/Options Copy
- [x] Implement true translucent thermal heatmap fill inside fuselage `clipPath` in `BlueprintViewport.jsx` + `blueprint-viewport.css`, rename `热流叠加` -> `热图`, add bottom color legend, fix `sankey.targets` extraction and signed hover coloring, keep fills visible under selection.
- [x] Purge `FR.`, `联动选中：`, `热流联动：`, typo `风挡与弦窗` -> `风挡与舷窗` in `BlueprintViewport.jsx` & `cadEngine.js`.
- [x] Fix `.dock-tabs-slider .wf-sliding-indicator` pill corner radius in `tabs-bar.css` / `workbench.css`.
- [x] Clean `StaticFlowchartDock.jsx` (`舷窗日照`, `已计算`, `结构小计`, `总热负荷`, remove duplicate `编排` button).
- [x] Clean `HeatBreakdown.jsx`, `Envelope3D.jsx`, `Envelope.jsx`, `envelopeModel.js`, and `PhysicsOptionsBar.jsx` (remove formula numbers and `交接包`/`第三章` from primary labels).

## Track 3 — Decluttered `ScenarioWorkbench`, Global `v1/v2` Purge & Dialogs/Rail Copy
- [x] Remove `恢复系数 f` column from `ScenarioWorkbench.jsx` main table; replace raw expanded row with modern segmented pill drawer (`分舱舱温 | 高级计算参数 | 计算明细`), `Switch` for `冷天不计日照`, and plain-Chinese labels/telemetry.
- [x] Clean `HandoffBatchGeneratorDialog.jsx`, `SaveBeforeCalculateDialog.jsx`, `VerticalUtilityRail.jsx`, `TnoHoverBreakdown.jsx`.
- [x] Purge ALL visible `v1/v2/vN` version tags from `FleetRail.jsx`, `workflow.jsx`, `main.jsx` (keep `data-revision` attribute on fleet card).

## Verification & Review
- [x] Update `scripts/check_web.mjs` and run full verification: `npm run build`, `check-design-system.mjs`, all `*.test.mjs`, `envelope_model.mjs --render`, `packages/thermal-core`, Python 392 `unittest` + `verify-reference`, Headless Chrome E2E + live 1440×940 screenshot audit.
- [x] Run Astra (`gpt-6.3-astra`) review, fix all P1-1 / P1-2 / P2-1 findings with targeted solver & UI regression tests, re-verify full suite, and commit locally on `main`.
