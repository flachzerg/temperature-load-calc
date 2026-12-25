# Proposal: Scheme 1 Unified Light-Engineering L2 Fleet Rail, ISO 128-2 CAD Drawings & 4-Stage v3 Workflow

## Motivation
Following the first iteration of the TNO left rail, user review surfaced four structural and visual issues:
1. **Mixed entity taxonomy in the left rail**: Placing L3 sub-component lines (wall, floor, glazing) inside the left sidebar while hiding L2 aircraft/project switching in a header dropdown and popover conflated two different entity levels and duplicated the right-hand editors.
2. **Visual dissonance**: A pitch-dark neon-cyan left rail clashed abruptly with the bright modern light-mode center canvas and white right inspector.
3. **Regressed v3 canvas flow**: Parametric v3 aircraft presets (`78 座大型客机`, `教材例 3-1`, `四温区支线客机`) only projected a single coarse node (`多温区热平衡`) on the canvas, losing the crisp 4-stage modular calculation flow familiar from v2.
4. **Cartoonish aircraft silhouettes & wall hatches**: Silhouettes and wall cross-sections should follow real aerospace drafting standards (Boeing ACAP / NASA OpenVSP fuselage geometry, ISO 128-2 2:1 stroke weights, and GB/T 4457.5 / ANSI31 / BATTING material hatches).

## Scope
1. **Pure L2 Fleet / Engineering Project Left Rail (HOI4 Production-Line Mental Model)**:
   - Left sidebar displays strictly **L2 projects/aircraft** (1 card = 1 complete model or cloned variant), with `机型方案` (default) and `工况` tabs, search & domain filter pills, and a bottom dashed `+` card to clone/create a variant or open a local JSON project.
   - Removes the redundant `图谱` catalog popover (and simplifies top header clutter while keeping programmatic switching compatible).
   - Hovering any L2 card opens a restrained dark-slate (`#142329`) HOI4-style additive thermal-load breakdown (`HoverCard`) showing real calculated branch and zone totals (from live session run results) or model topology summary.
   - Selecting any L2 card switches the center workflow canvas & right inspector cleanly while preserving per-project drafts and undo/redo history.
2. **Scheme 1 Unified Light-Engineering Visual Convergence**:
   - All three columns share cohesive light engineering surfaces (`#f6f8fa` canvas, `#ffffff` panels, `#dce5e5` borders, `#155b60` deep pine-teal primary accent, restrained amber `#b45309` for heat).
   - Inset dark slate-blue (`#0d2230`) is reserved strictly for authentic CAD drawing viewports inside each L2 card and technical cross-sections, with zero neon borders.
3. **Authentic ISO 128-2 / GB/T 4457.5 Aerospace CAD Drafting**:
   - Upgrade aircraft blueprints & L2 card drawings to parametric OpenVSP / Boeing ACAP side profiles (`2:1` stroke hierarchy, `CL` dash-dot axis, nose radome + constant cabin cylinder + spherical aft pressure bulkhead + upswept tailcone + dashed wing/tail projection, decimated `FR` station ticks & `L` dimension bar).
   - Active L2 aircraft card mounts the interactive clickable CAD blueprint (`[data-testid="aircraft-blueprint"]`) inside its horizontal `#0d2230` CAD viewport (with corner expand toggle) so clicking bulkheads/segments/frames still navigates the workflow and parameter inspector without pushing other L2 cards off-screen.
   - Upgrade `StackSection.jsx` to ISO 128-2 / GB/T 4457.5 hatching: `45 deg` `ANSI31` aluminum skin/frame hatch, continuous wave `BATTING (INSUL)` insulation loops, pure blank air gaps, and clean millimeter `SECTION A-A` callouts.
4. **Restored 4-Stage Modular Workflow for v3 Parametric Aircraft**:
   - Upgrade `parametric-cabin` (`temperature_load/domains/thermal_cabin/pack.py`) to a 4-stage, 6-module left-to-right ReactFlow DAG:
     `边界与工况` -> `机身几何与站位` -> (`外壁层栈与框桁` / `气密地板与端隔板` / `透明面与太阳辐射`) -> `多温区热平衡`.
   - Preserve 100% backward compatibility for saved v3 JSON files containing the legacy single-node `thermal.parametric` graph.
   - Publish real branch wattages (`wall_w`, `floor_bulkhead_w`, `glazing_solar_w`, `by_zone`) and per-module traces so canvas cards and L2 hover breakdowns show authentic solver outputs, and clicking any v3 module card navigates to its corresponding right-side editor (`geometry` / `layer_stack` / `floor` / `trace`).
