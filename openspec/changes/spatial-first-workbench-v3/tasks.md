# Tasks: spatial-first-workbench-v3

## Track A — Backend Logic, TS Solver Runtime Bridge & A/B Compare (Codex Astra)
- [x] A1. Implement `packages/thermal-core/src/compare.ts` (A/B governing extremes ΔW/%, per-path ΔW, per-zone/segment ΔW, structural param diff) + `packages/thermal-core/tests/compare.test.ts`.
- [x] A2. Implement `packages/thermal-core/src/workbenchBridge.ts` (adapt `packages/thermal-core` solve outputs to workbench `run` contract including `sankey`, `segment_loads`, `zone_loads`, `envelope_summary`, and `getLocalNodeTrace`) + `packages/thermal-core/tests/workbenchBridge.test.ts` with live Python parity `< 1e-9 W`.
- [x] A3. Export `compare.ts` and `workbenchBridge.ts` from `packages/thermal-core/src/index.ts` and wire `@thermal-core` alias in `frontend/vite.config.mjs`.
- [x] A4. Implement `frontend/src/workbench/engine/solverWorker.ts` and `frontend/src/workbench/engine/solverRuntime.js` (Web Worker execution for `vnext-1` `thermal_cabin` + sync fallback + `canSolveLocally` guard) + unit test.
- [x] A5. Verify all `packages/thermal-core/tests/*.test.ts`, Vite in-memory build, and Python 392 tests pass with 0 failures.

## Track B — Spatial-First 4-Page Workbench Frontend & Sankey Linkage (Antigravity)
- [x] B1. Build `VerticalUtilityRail.jsx` (38px far-right icon rail with `计算选项`, `撤销`, `重做`, `保存`, `导出`, `图层`, `专注`, `编排`, `外形包络设置`, `主题`).
- [x] B2. Build `SolverActionStrip.jsx` (36px strip directly below Blueprint+Flowchart with focus breadcrumb, hot/cold extreme & A/B summary, converged status, and primary `运行计算` CTA).
- [x] B3. Build `SegmentAssemblyPanel.jsx` (3-column single-screen segment inspector: `边界与面积` + closure bar, `壁板铺层` + micro-section + live `U`, `窗、地板与内热源`) and refactor `AircraftDesignDock.jsx` to 3 modes (`分舱总装 | 框桁批量表 | 材料与默认`) while moving non-pressurized contour config into the utility rail `外形` popover.
- [x] B4. Update `HeatBreakdown.jsx` (remove redundant zone scope buttons, emit structured path & zone hover targets to Blueprint, display A/B path `ΔW`) and `BlueprintViewport.jsx` (add `热流叠加` toggle + segment heat callouts + Sankey path/zone hover highlight).
- [x] B5. Build `SchemeCompareTable.jsx` (`A/B 差值表`) and update `FleetRail.jsx` / `main.jsx` / `workflow.jsx` for seamless working-branch derivation, 2-scheme checkbox comparison, and wiring `solverRuntime.js` TS Web Worker calculation.
- [x] B6. Update `scripts/check_web.mjs` & frontend unit tests, run full verification suite (TS tests, Python 392 tests, Vite build, design-system gate, all `*.test.mjs`, Chrome E2E), capture live 4-page screenshots, and commit locally.
