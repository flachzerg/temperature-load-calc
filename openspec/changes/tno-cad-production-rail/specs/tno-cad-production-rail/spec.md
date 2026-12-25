# Spec: TNO CAD Production-Line Left Rail & Fleet Blueprint Catalog

## Requirements

### Requirement 1: Domain-Agnostic TNO CAD Production-Line Rail
The left sidebar MUST render a dark tactical CAD blueprint production-line rail (`[data-testid="tno-production-rail"]`) supporting both `生产线` (default) and `工况` views while preserving collapse/expand (`[data-testid="toggle-case-rail"]`) and responsive auto-collapse.

#### Scenario 1.1: Default thermal cabin startup keeps interactive CAD blueprint live
- **GIVEN** the workbench opens on the default `2026-12-20` handoff project or any v3 parametric aircraft preset (such as `preset:airliner-78`)
- **WHEN** the left rail renders in its default `生产线` mode
- **THEN** Line 01 mounts `[data-testid="aircraft-blueprint"]` with all interactive `[data-cad-part]` and `[data-cad-frame]` elements clickable
- **AND** subsequent production-line cards render wall/insulation, floor/bulkheads, and glazing/solar controls with live CAD wireframes, segmented LED meters, slot grids, and `x1 / x5` steppers.

#### Scenario 1.2: Switching to Cases tab preserves full case operations
- **GIVEN** the user clicks the `工况` rail tab (`[data-rail-tab="cases"]`)
- **THEN** the complete operating-condition list renders with search filtering, mode scope switching, extreme bookmarks, and 3-column ascending/descending/reset sorting intact.

### Requirement 2: HOI4-Style Rich Hover Breakdown (`HoverCard`)
Every production-line card MUST expose a pitch-dark HOI4-style hover breakdown (`[data-testid="tno-hover-breakdown"]`) built on registered Radix `HoverCard`, portaled above the canvas edge without clipping behind sidebars.

#### Scenario 2.1: Additive physical breakdown on hover
- **GIVEN** the user hovers over a production-line card (e.g., Wall Stack on `thermal_cabin` or Devices on `equipment_bay`)
- **THEN** a dark bordered breakdown panel appears with a headline metric, dashed horizontal divider, and color-coded signed rows reflecting actual model parameters and calculated outputs (never fabricated static numbers).

### Requirement 3: Live `x1 / x5` Step Controls & Undoable Mutations
Production-line step controls (`[data-tno-step="dec"|"inc"]` and `[data-tno-mult="1"|"5"]`) and quick toggles MUST mutate the active project immutably through `commitProject`.

#### Scenario 3.1: Incrementing insulation thickness marks dirty and undoes cleanly
- **GIVEN** the user selects `x5` and clicks `+` on the Wall Insulation line card
- **THEN** the insulation thickness increases by `5 mm`, the workspace status transitions to `dirty`, pending changes include the updated parameter, and pressing `Ctrl+Z` restores the exact baseline value and `ok` status.

### Requirement 4: TNO CAD Fleet & Domain Blueprint Catalog (`机型图谱`)
The left rail header MUST provide a visual blueprint catalog trigger (`[data-testid="tno-fleet-catalog-trigger"]`) opening a dark TNO CAD catalog popover (`[data-testid="tno-fleet-catalog"]`) listing all discovered presets and opened files.

#### Scenario 4.1: Visual preset switching preserves session drafts
- **GIVEN** the user opens `机型图谱`, filters or browses blueprint cards across `thermal_cabin` and `equipment_bay`, and selects a preset card
- **THEN** the active project switches to that preset while preserving the previous project's unsaved edits and undo/redo history in `workflowSessions`.

### Requirement 5: Zero Overfitting & Generic Multi-Domain Parity
Unregistered domains (including `equipment_bay`) MUST render a complete TNO production-line rail via `GenericProductionLines` driven strictly by manifest `model_fields`, `entity_schemas`, `view_projection`, and run results.

#### Scenario 5.1: Equipment bay isolation
- **GIVEN** the user switches to `equipment_bay`
- **THEN** `TnoProductionRail` renders generic manifest-driven lines (wall area/conductance, devices, wall layers) plus a bottom dashed `+` add-entity card, with HOI4 hover breakdowns, zero `[data-testid="aircraft-blueprint"]`, zero native `<select>` or `<input type="checkbox">`, zero `U+00B7`, and zero aircraft/cabin terminology.
