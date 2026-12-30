# Specification: TypeScript Solver Runtime Bridge & A/B Comparison Engine

## ADDED Requirements

### Requirement: Off-Main-Thread TypeScript Workbench Bridge
The system SHALL provide a decoupled bridge module (`packages/thermal-core/src/workbenchBridge.ts`) and browser runtime scheduler (`frontend/src/workbench/engine/solverRuntime.js`) that executes `vnext-1` `thermal_cabin` calculations via `packages/thermal-core` with numerical parity `< 1e-9 W` against the Python reference solver.

#### Scenario: Native vnext-1 82-case workbench solve via TypeScript runtime
- **GIVEN** a native `vnext-1` `thermal_cabin` project with 82 handoff scenarios
- **WHEN** the workbench invokes `solveWorkflowLocally(project, scenarioSetId, activeCaseId)`
- **THEN** the bridge MUST return a complete `WorkbenchRunPayload` containing `run_id`, `scenario_set_id`, `active_case_id`, `cases` (length 82), `active_case_detail` (with `sankey.sources`, `sankey.zones`, `sankey.targets`, `sankey.balance`, `segment_loads`, `zone_loads`), and `envelope_summary`
- **AND** `air-ISAplus35-0` MUST equal `6998.57855438952 W` within `1e-9 W`
- **AND** `getLocalNodeTrace(run, caseId, nodeId)` MUST return structured formula substitution steps matching workbench `TraceDetail` expectations.

#### Scenario: Graceful fallback for non-cabin domains and server exports
- **GIVEN** an `equipment_bay` project, a custom-topology workflow, or a formal DOCX/CSV/JSON report export action
- **WHEN** the workbench evaluates or exports the project
- **THEN** `canSolveLocally(project)` MUST return `false` for non-`thermal_cabin` domains and custom-plugin workflows so execution routes cleanly to the Python HTTP backend without errors.

### Requirement: Pure A/B Scheme Comparison Engine
The system SHALL expose a pure TypeScript comparison module (`packages/thermal-core/src/compare.ts`) computing exact thermal and structural deltas between any two solved aircraft schemes `(A, B)`.

#### Scenario: Compare baseline aircraft against thinned-insulation variant
- **GIVEN** Scheme A (`座舱结构基准机`, 50.8 mm insulation) and Scheme B (`减薄绝热版`, 35.0 mm insulation) with solved runs
- **WHEN** `compareSchemes(schemeA, schemeB)` is called
- **THEN** the output MUST include:
  - Governing extreme deltas (`cooling_extreme`: `base_w`, `target_w`, `delta_w`, `delta_pct`; `heating_extreme`: `base_w`, `target_w`, `delta_w`, `delta_pct`)
  - Per-heat-path deltas (`wall`, `ribs`, `floor`, `bulkhead`, `glazing`, `solar`, `internal`) for the active or governing case
  - Per-zone and per-segment load deltas (`zone_deltas`, `segment_deltas`)
  - Structural parameter diffs (`insulation_delta_mm`, `frame_count_delta`, `net_skin_area_delta_m2`, and human-readable changed parameter entries).

### Requirement: Zero-Dependency Build & Isolation
All new TypeScript modules under `packages/thermal-core/src/` SHALL have zero external runtime dependencies, zero React/DOM imports, complete TSDoc comments, and pass both Node 24 native `node --test` and Vite 8 bundling via `@thermal-core`.
