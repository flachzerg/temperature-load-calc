# Design: Scheme 1 Unified Light-Engineering L2 Fleet Rail & 4-Stage v3 Workflow

## Approved Visual Prototypes (GFlow Nano3)
- `tmp/scheme1-designs/01-scheme1-unified-workbench.jpg`
- `tmp/scheme1-designs/02-scheme1-cad-cards-and-multidomain.jpg`

## Architecture & Module Ownership

### Track A: Backend 4-Stage v3 Parametric Workflow & Catalog Metadata
Files: `temperature_load/domains/thermal_cabin/pack.py`, `temperature_load/domains/thermal_cabin/parametric_run.py`, `temperature_load/domains/equipment_bay/pack.py`, `temperature_load/workbench/application.py` (or `registry.py` if domain titles are attached there).
1. **4-Stage 6-Module Graph for `parametric-cabin`**:
   - Node types:
     - `parametric.boundary` ("边界与工况", stage 1, `boundary`)
     - `parametric.geometry` ("机身几何与站位", stage 2, `geometry`)
     - `parametric.wall` ("外壁层栈与框桁", stage 3, `structure`)
     - `parametric.floor_bulkhead` ("气密地板与端隔板", stage 3, `structure`)
     - `parametric.glazing_solar` ("透明面与太阳辐射", stage 3, `glazing`)
     - `parametric.balance` ("多温区热平衡", stage 4, `loads`)
   - Edges (left-to-right horizontal DAG matching v2):
     - `boundary -> geometry`
     - `geometry -> wall`, `geometry -> floor_bulkhead`, `geometry -> glazing_solar`
     - `wall -> balance`, `floor_bulkhead -> balance`, `glazing_solar -> balance`
   - Backward compatibility: `ParametricAdapter.__init__` accepts BOTH the canonical 6-node DAG AND the legacy 1-node `thermal.parametric` graph so any previously saved v3 JSON file continues loading, validating, planning, and calculating without breaking existing unit tests!
2. **Real Per-Branch Outputs & Traces**:
   - `ParametricAdapter.execute_case` computes real branch totals directly from `case["physical_outputs"]`:
     - `wall_w`: sum of segment wall/band/fin heat transfers (`segments[*].heat_w`)
     - `floor_bulkhead_w`: sum of active `floors[*].heat_w` + `bulkheads[*].heat_w`
     - `glazing_solar_w`: sum of `windows[*].heat_w` + solar terms (`windows[*].solar_w` if split or combined)
     - `by_zone`: `case["final_totals"]["by_zone"]`
   - Populates `node_traces` for every active node (`boundary`, `geometry`, `wall`, `floor_bulkhead`, `glazing_solar`, `balance`) AND exposes `wall_w`, `floor_bulkhead_w`, `glazing_solar_w` in each case row and `view_projection.metrics` so `Canvas` renders real wattages on every Stage-3 module card and `FleetRail` displays real branch breakdowns on hover!
   - Also attaches human-readable `domain_title` (`"座舱热载荷"` / `"设备舱稳态换热"`) on every catalog preset so frontend filter pills never display raw snake_case IDs.

### Track B: Pure L2 Fleet Rail & Unified Scheme-1 Light Styling (`frontend/src/workbench/production/*`)
Zero domain hardcoding (`equipment_bay` and any future domain work identically!).
1. **`TnoProductionRail.jsx`** (light `#ffffff` rail with `#dce5e5` right border):
   - Top header: `机型方案` (`data-rail-tab="lines"`) | `工况` (`data-rail-tab="cases"` + count badge) + collapse toggle (`[data-testid="toggle-case-rail"]`).
   - Keeps both `lines` and `cases` panes mounted with `hidden` to preserve search/sort/fold state across tab switches and collapses.
   - Compact active-case strip appears inside `lines` mode ONLY when needed or cleanly summarizes current operating point + extreme shortcuts (`热`/`冷`) in light-engineering style.
2. **`FleetRail.jsx`** (replaces L3 sub-component lines in the left rail):
   - Search `Input` + dynamic domain filter pills (`全部` + unique `domain_title` from presets).
   - Maps all L2 items (`presets` + opened `files` + cloned variants) into uniform clean white `TnoLineCard` entries (`data-fleet-item={item.key}`):
     - Header: `01`, `02`, ... + `item.title` + right readout pill (live calculated total load from `sessionRuns.get(item.key)` if calculated, otherwise compact `v2`/`v3` or case-count badge).
     - Inset `#0d2230` CAD viewport:
       - If `item.key === selectedId` AND `activeOverview` is provided: mounts `activeOverview` cleanly inside the `#0d2230` horizontal frame!
       - Otherwise: renders `getSilhouette?.(item) ?? <DefaultDomainSilhouette preset={item}/>`.
     - Footer: 3 compact monospace telemetry chips + restrained 10-tick `#155b60` progress bar.
     - **HOI4 Dark-Slate Hover Breakdown (`TnoHoverBreakdown`, `#142329`)**:
       - Built via `getBreakdown?.(item, runState)` (plugin hook) or generic manifest fallback (`view_projection.metrics` + `entity_schemas` counts) — shows real calculated branch + zone breakdown when `runState` exists, or real model structure summary before first run!
   - Bottom subtle dashed `+` card (`data-testid="fleet-add-card"`): opens a crisp light Radix `Popover` offering **"克隆当前方案对比"** (clones active project into a new independent editable session in `App`) and **"打开本地工程 JSON"**!
3. **`tno-rail.css`**:
   - Complete Scheme-1 convergence: `#ffffff` rail, `#f8fafb` hover/pill surfaces, `#dce5e5` hairlines, `#155b60` deep pine-teal selected border/accent, `#0d2230` ONLY inside `.tno-cad-inset` drawing windows, `#142329` refined dark-slate `.tno-hover-card` with `#2d4a54` hairline border (zero neon glow, zero `U+00B7`).

### Track C: Authentic ISO 128-2 / GB/T 4457.5 Aerospace CAD Drawings (`frontend/src/domains/thermal_cabin/*`)
1. **`ThermalCatalogSilhouette.jsx`** (and `renderThermalCatalogSilhouette`):
   - Real OpenVSP / Boeing ACAP parametric side-view silhouettes (`#0d2230` viewport):
     - `2:1` ISO 128-2 stroke hierarchy (`1.8px` outer fuselage contour `#e6edf3`, `1.0px` pressure bulkheads/wing root/frames `#94a3b8`, `0.75px` `CL` dash-dot centerline, `0.65px` decimated `FR` station ticks & dimension bar).
     - Distinguishes airliner (super-ellipse nose + stepped windshield + long constant cabin with proportional porthole array + spherical aft pressure dome + upswept tailcone + dashed wing & T-tail), business jet (sleek swept profile + Fr.4-26 ticks), and compact supersonic single-cabin (bubble canopy + fore/aft bulkheads) purely from geometry (`frameCount`, `lengthM`, `zones`, `panes`, ZERO hardcoded preset IDs!).
2. **`DynamicCabinBlueprint.jsx` & `AircraftBlueprint.jsx` (Horizontal Compact Active CAD Blueprint)**:
   - Compact horizontal side-view mode inside the selected L2 card's `#0d2230` inset viewport (`height ~118px`, expandable cleanly via corner expand toggle), preserving EVERY `[data-testid="aircraft-blueprint"]`, `[data-cad-part]` (`partition-b26`, `skin`, `floor`, `glazing-cockpit`, `solar`, `equipment`, etc.), and `[data-cad-frame]` (`14`, `5a`, all 65 frames) interactive contract!
3. **`StackSection.jsx` (ISO 128-2 / GB/T 4457.5 Wall Cross-Section)**:
   - Deep slate-blue `#0d2230` drafting canvas (`SECTION A-A`).
   - `ANSI31` crisp `45 deg` fine diagonal aluminum hatch for skin/metal layers (`135 deg` for adjacent ribs/lining).
   - Continuous sine/loop `BATTING (INSUL)` wave pattern for compressible insulation blankets!
   - Pure blank cavity for air gaps (with crisp dimension arrows, no busy texture).
   - Double-line + three short `45 deg` glint ticks for glazing symbols when shown.
4. **Domain Hover Breakdown Provider (`renderThermalBreakdown`)**:
   - Registered via `registerThermalCabinUI(..., {catalogBreakdown: buildThermalBreakdown})` so hovering any thermal aircraft L2 card displays real branch breakdown (`外壁层栈与框桁`, `气密地板与端隔板`, `透明面与太阳辐射`, `人员与设备`) + zone breakdown (`驾驶舱` / `客舱` / `前货舱` / `后货舱`) from live run results!

### Shell Integration (`frontend/src/main.jsx`, `frontend/src/workflow.jsx`)
- `App` maintains a lightweight `sessionSummaries` map (`Map<sessionKey, {current, stale, total_w, ...}>`) updated whenever any `WorkflowWorkbench` finishes calculating, so EVERY L2 card in `FleetRail` immediately displays its real calculated load pill and HOI4 hover breakdown even after switching between aircraft!
- `App` also exposes `cloneActiveProject()` so clicking `+ 克隆当前方案对比` duplicates the active project (with its current edits!) into a fresh independent L2 card for instant A/B engineering comparison!
- Clicking a v3 modular card on the ReactFlow canvas (`parametric.geometry`, `parametric.wall`, `parametric.floor_bulkhead`, `parametric.glazing_solar`, `parametric.balance`) maps directly to the matching right-side editor (`geometry` / `layer_stack` / `floor` / `trace`)!
