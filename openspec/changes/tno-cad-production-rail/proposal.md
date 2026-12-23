# Proposal: TNO CAD Production-Line Left Rail & Fleet Blueprint Catalog

## Motivation
The left sidebar of the engineering workbench currently stacks a vertical blueprint widget above a flat text-based operating-condition table. Users comparing multiple aircraft topologies and editing structural, wall-stack, floor, glazing, or non-aircraft domain parameters must repeatedly hunt through right-side tables without getting immediate visual feedback on subsystem capacity, active slots, or additive physical contribution breakdowns.

Inspired by Hearts of Iron IV military production lines (rich dark modifier hover breakdowns and `x1 / x5` incremental steppers) and the TNO mod phosphor-cyan CAD blueprint visual language (wireframe engineering cards, segmented LED efficiency bars, micro-slot matrices, dashed `+` add cards, and a visual CAD blueprint equipment catalog), we redesign the left rail into a domain-agnostic **TNO CAD Production-Line Parameter Rail** with a companion **Fleet & Domain Blueprint Catalog** (`机型图谱`).

## Scope
1. **Generic TNO Production-Line Rail Platform (`frontend/src/workbench/production/`)**:
   - Reusable, domain-agnostic production-line rail primitives built strictly on registered `frontend/src/components/ui/*` components (including newly registered Radix `HoverCard` in `hover-card.tsx`), `lucide-react` icons, and semantic CSS variables:
     - `TnoProductionRail`: Dark tactical blueprint left rail (`#07141a`, 16px CAD grid, `#28d7b8` phosphor borders) with icon-driven mode switch (`生产线` | `工况`), `机型图谱` catalog trigger, compact active-case summary bar with extreme jump shortcuts, responsive auto-collapse (`300px` expanded / `36px` rail), and zero disruption to existing case sorting/filtering when switched to `工况`.
     - `TnoLineCard`: Indexed CAD production-line card (`01`, `02`, ...) with left wireframe visual pane, right telemetry/controls pane, active/modified/dirty states, and click-to-focus linkage into the canvas and right dock.
     - `TnoHoverBreakdown`: HOI4-inspired pitch-dark (`#060d12`) Radix `HoverCard` portaled above the canvas edge showing a headline ratio/metric, horizontal dashed divider, and color-coded signed additive breakdown rows (thermal resistance, zone/entity heat contribution, gate status, or generic schema metrics).
     - `TnoSegmentedMeter`: 10-to-12-tick phosphor LED bar communicating utilization, clearance closure, or active ratio at a glance.
     - `TnoStepControl`: Compact HOI4-style `[-][value unit][+]` stepper paired with `x1 / x5` multiplier pills (committing immutable undoable edits through `onCommitProject`).
     - `TnoSlotGrid`: TNO-style `5x3` illuminated micro-slot matrix visualizing active components (e.g., glazing panes, frames, devices, material layers).
     - `TnoFleetCatalog`: TNO CAD blueprint catalog popover/drawer displaying all discovered v5/v4 presets and imported projects with programmatic dynamic CAD silhouettes, search, domain category filters, and telemetry badges, enabling one-click visual switching while preserving per-project drafts and undo/redo history.
     - `GenericProductionLines`: Purely manifest- and schema-driven fallback production lines (`model_fields` + `entity_schemas` + `view_projection`) so non-aircraft domains such as `equipment_bay` and any future domain get a complete TNO production-line rail (including live steppers, HOI4 hover breakdown, and bottom dashed `+` add-entity card) with zero hardcoded domain IDs and zero aircraft terminology.
2. **Thermal Cabin Production-Line Plugin (`frontend/src/domains/thermal_cabin/production/`)**:
   - Registers `productionLines` slot via `registerThermalCabinUI` in `frontend/src/domains/thermal_cabin/index.js` without modifying workbench internals.
   - Supports BOTH v2 historical handoff models (`handoff_20261220_v1`) and v3 parametric cabin models (`parametric_cabin_v1`, including 65-frame 78-seat airliner, Example 3-1, 4-zone regional jet, and migrated v2 projects):
     - **Line 01 (机身站位与舱段)**: Mounts the live interactive CAD blueprint (`[data-testid="aircraft-blueprint"]` with clickable `[data-cad-part]` / `[data-cad-frame]` elements) plus 12-tick net-area/closure meter and frame/length/zone badges.
     - **Line 02 (壁面层栈与净空)**: CAD wall cross-section wireframe SVG, `5x3` layer/gap slot matrix, clearance closure meter, live `x1 / x5` insulation thickness stepper (mm) directly editing v2 `insulation.nominal_thickness_m` or v3 bound stack compressible insulation / net clearance, and HOI4 hover breakdown of layer resistances and wall heat contributions.
     - **Line 03 (气密地板与端隔板)**: CAD I-beam floor & bulkhead wireframe SVG, 4-LED gate status indicators, quick floor toggle `Switch` (v3 `project_floor_enabled` / v2 floor branch toggle), and HOI4 hover breakdown of floor/bulkhead branches.
     - **Line 04 (透明面与长桁)**: CAD windshield/porthole ray wireframe SVG, live pane count stepper (`x1 / x5`), slot matrix, and HOI4 hover breakdown of glazing conduction + solar transmission.
     - **Line 05 (v2 only: 人员与设备)** / **Bottom Dashed `+` Card (v3)**: Quick toggle for v2 equipment load or quick-add entity menu (segment / bulkhead / window / floor) for v3 parametric models.
3. **Zero Regressions & Anti-Overfitting Guarantees**:
   - No new Python or npm dependencies; Vite build continues emitting strictly 3 files (`index.html`, `assets/workbench.css`, `assets/workbench.js`).
   - Zero native `<select>` or `<input type="checkbox">`, zero `U+00B7` middle dots, zero AI kicker copy.
   - Every existing backend test, JS test suite, and Chrome E2E scenario continues passing alongside new unit + Chrome E2E tests for the TNO Production-Line Rail, HOI4 Hover Breakdown, `x1/x5` Steppers, Fleet Blueprint Catalog, and `equipment_bay` generic lines.
