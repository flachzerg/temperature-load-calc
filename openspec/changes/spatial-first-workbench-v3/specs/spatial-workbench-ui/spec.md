# Specification: Spatial-First 4-Page Engineering Workbench UI

## ADDED Requirements

### Requirement: Far-Right Vertical Utility Rail
The workbench SHALL provide a dedicated 38px far-right vertical icon utility rail (`data-testid="vertical-utility-rail"`) hosting all global low-frequency workbench controls (`计算选项`, `撤销`, `重做`, `保存方案`, `导出报告`, `蓝图图层`, `专注全高`, `高级编排`, `外形包络设置`, `主题切换`), leaving the bottom primary tab bar strictly free of global utility clutter.

#### Scenario: Exterior contour settings live in utility rail popover
- **GIVEN** the user opens the workbench on a `thermal_cabin` aircraft
- **WHEN** inspecting the default modeling screen (`分舱总装`)
- **THEN** non-pressurized exterior contour settings (radome, tail cone, vertical tail) MUST NOT occupy the primary modeling first screen
- **AND** clicking the aircraft-outline icon (`data-testid="rail-exterior-trigger"`) in the right vertical utility rail MUST open a popover hosting those exterior contour controls.

### Requirement: Dedicated Solver Action Strip Below Top Observation Band
The workbench SHALL render a 36px dedicated Solver Action Strip (`data-testid="solver-action-strip"`) positioned directly beneath the top Blueprint + Flowchart observation band and above the bottom workspace tab bar.

#### Scenario: High-salience calculate action and live context
- **GIVEN** the workbench is active
- **WHEN** the user selects a segment, frame, scenario, or A/B comparison
- **THEN** the left side of `solver-action-strip` MUST display the active spatial/comparison focus, governing hot/cold extreme loads (and ΔW when comparing), and convergence indicator
- **AND** the right side MUST display the single primary CTA button (`data-testid="primary-calc-cta"`, `运行计算`).

### Requirement: Spatial Segment-First Modeling (`分舱总装`)
The `机体建模` workspace SHALL provide a 3-mode switcher (`分舱总装` | `框桁批量表` | `材料与默认`) defaulting to `分舱总装`.

#### Scenario: Single-screen 3-column thermal inspector per cabin segment
- **GIVEN** a `vnext-1` aircraft in `分舱总装` mode
- **WHEN** a cabin segment is selected either from the top spatial blueprint or from the segment selector strip
- **THEN** the workspace MUST display all thermal definitions of that segment in one 3-column screen without tab-switching:
  1. `边界与面积` (frame bounds, zone & cabin temp, length, live area-closure bar)
  2. `壁板铺层` (orthographic multilayer wall micro-section, live `U` value, inherited vs overridden thermal properties)
  3. `窗、地板与内热源` (glazing list, floor/wingbox/underfloor config, and zone internal heat loads).
- **AND** `框桁批量表` MUST retain the Swiss monochrome column-header icons (`ThermalIcons.jsx`) and bidirectional sync with the blueprint's `剖面` (`FR.x`) view.

### Requirement: Blueprint Heat-Load Overlay & Sankey Hover Linkage
The spatial 2D CAD Blueprint SHALL support a `热流叠加` overlay toggle displaying per-segment/per-zone heat loads above the fuselage, and SHALL highlight matching physical elements when hovering Sankey elements.

#### Scenario: Sankey without redundant zone scope buttons and with live blueprint hover sync
- **GIVEN** the user opens `结果与对比` → `热流与包线`
- **WHEN** inspecting the Sankey diagram (`[data-testid="workflow-sankey"]`)
- **THEN** the redundant `整机 | 驾驶舱 | 客舱` zone-filter button bar (`[data-heat-scope]`) MUST NOT be rendered because the Sankey natively displays all zones on the right side
- **AND** hovering any Sankey heat-path ribbon/row OR any right-side zone card MUST emit a structured hover target that highlights the corresponding physical layer or zone segments in the top-left BlueprintViewport.

### Requirement: Frictionless Working Branch & 2-Scheme A/B Comparison
Editing a read-only locked built-in baseline SHALL seamlessly spawn an in-memory working branch in the left `机型方案` rail without blocking calculation via a mandatory 3-choice save modal, and checking 2 schemes in `机型方案` SHALL activate A/B comparison across the Solver Action Strip, Sankey path deltas, and `A/B 差值表`.
