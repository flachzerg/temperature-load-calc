# Spec: Scheme 1 Unified Light-Engineering L2 Fleet Rail & 4-Stage v3 Workflow

## Requirements

### Requirement 1: Pure L2 Fleet / Engineering Project Left Rail
The left sidebar MUST present strictly L2 aircraft/engineering projects (1 card = 1 complete project, zero L3 sub-component rows mixed into the rail) under the `机型方案` tab (`[data-rail-tab="lines"]`), with the `工况` tab (`[data-rail-tab="cases"]`) preserving full case search, filtering, extreme jumps, and 3-column sorting.

#### Scenario 1.1: Visual switching & cloning preserves per-project drafts
- **GIVEN** the workbench displays all discovered presets in `[data-testid="fleet-rail"]`
- **WHEN** the user clicks another L2 card (`[data-fleet-item="..."]`) or clones the active project via `[data-testid="fleet-add-card"]`
- **THEN** the workspace switches to that project while retaining the previous project's unsaved edits, calculated badge, and undo/redo history.

### Requirement 2: Scheme 1 Light-Engineering Visual Convergence
All three workbench columns MUST share cohesive light-engineering surfaces (`#ffffff` / `#f6f8fa` / `#dce5e5` / `#155b60`), reserving dark slate-blue (`#0d2230`) exclusively for inset CAD drafting viewports and dark slate (`#142329`) for HOI4-style hover breakdown cards, with zero neon borders, zero native `<select>`/`<input type="checkbox">`, zero `U+00B7`, and zero AI kickers.

### Requirement 3: Authentic ISO 128-2 / GB/T 4457.5 Aerospace CAD Drafting
- L2 aircraft cards MUST render programmatic OpenVSP / Boeing ACAP side-view linework following ISO 128-2 `2:1` stroke weight hierarchy (`CL` dash-dot centerline, pressure bulkheads, decimated `FR` ticks, `L` dimension bar).
- The active L2 aircraft card MUST host the interactive clickable `[data-testid="aircraft-blueprint"]` (with clickable `[data-cad-part]` and `[data-cad-frame]` elements) in a compact horizontal layout that keeps sibling L2 cards visible.
- `StackSection` MUST render `45 deg` `ANSI31` metal hatch, continuous wave `BATTING` insulation fill, and pure blank air cavities.

### Requirement 4: Restored 4-Stage Modular Workflow for v3 Parametric Aircraft
- v3 `parametric-cabin` presets (`preset:airliner-78`, `example-3-1`, `regional-4-zone`, migrated handoff) MUST project a 4-stage, 6-module left-to-right ReactFlow DAG (`边界与工况` -> `机身几何与站位` -> `外壁层栈与框桁` / `气密地板与端隔板` / `透明面与太阳辐射` -> `多温区热平衡`) with real calculated branch wattages and traces.
- Legacy single-node `thermal.parametric` v3 JSON files MUST remain 100% loadable and calculable.
- Clicking any Stage-2/3 v3 canvas module MUST open its corresponding right-side editor (`geometry` / `layer_stack` / `floor`) or formula trace.
