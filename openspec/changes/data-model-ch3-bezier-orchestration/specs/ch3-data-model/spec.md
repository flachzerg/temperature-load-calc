# Spec: Data-Model-First Ch.3 Physics, Visual Switches & Bezier Orchestration

## ADDED Requirements

### Requirement: Three-Layer Orthogonal Project Data Model
The project document MUST separate AircraftModel (`model`), Operating Scenarios (`scenario_sets`), and Calculation Plan / Orchestration (`workflow`, including `options` and DAG topology).

#### Scenario: Existing projects default to exact backward-compatible physics options
- **WHEN** a v2 handoff project or v3 airliner-78 project without `workflow.options` is loaded and calculated
- **THEN** the solver resolves default `handoff_compat` options and reproduces all 164 handoff reference cases within `5e-9 W` and all 13 airliner-78 cases with exact zone conservation.

#### Scenario: Same aircraft runs multiple physics profiles without mutating geometry
- **WHEN** `workflow.options.profile` switches between `handoff_compat`, `ch3_steady_full`, and `ch3_transient`
- **THEN** `project.model` remains byte-identical while the solver executes the selected Chapter 3 equations and updates `node_traces`, `sankey`, and totals accordingly.

### Requirement: Full Chapter 3 Steady-State and Transient Physics Coverage
The solver MUST implement all remaining Chapter 3 steady-state (§3.1) and transient (§3.2) formulas behind declarative `workflow.options` switches and method selectors.

#### Scenario: Steady-state Chapter 3 extensions conserve energy per zone
- **WHEN** `ch3_steady_full` options are active with cavity height, ventilated gap, multilayer glazing, partition edge fin, internal radiation $\Phi_R$, equipment efficiency $\Phi_E$, anti-icing jet $\Phi_D$, leakage $\Phi_L$, and coupled outer balance `(3-67)`
- **THEN** every active channel appears in `physical_outputs`, `sankey.sources`, and `node_traces` with MathML formulas, and `sankey.balance.passed` is `true` within `1e-4 W`.

#### Scenario: Transient Chapter 3 solvers produce stable time histories
- **WHEN** `options.switches.transient` is enabled under `lumped_bi_lt_01`, `insulated_series_bi_gt_01`, or `implicit_fdm_profile`
- **THEN** the solver returns a finite `transient_series` time history with non-oscillating temperatures and peak heat load metrics.

### Requirement: Visual Physics Option Switches Driven by Data Model Schema
The workbench MUST render calculation options as schema-driven visual switches (`Switch`) and formula selectors (`WorkflowSelect`) backed directly by `workflow.options`.

#### Scenario: Toggling a physics switch updates workflow state and canvas feedback
- **WHEN** the user toggles a physical term switch (e.g., `internal_radiation`, `leakage`, `anti_icing`, or `floor`) in the calculation options UI
- **THEN** `project.workflow.options.switches` updates immutably (supporting Undo/Redo), disabled modules/branches display clear visual off-state on the canvas, and recalculation reflects the exact enabled terms.

### Requirement: Smooth Cubic Bezier Canvas Edges
All engineering module edges, orchestration port edges, and read-only model dependency edges MUST render as smooth cubic Bezier curves (`C` SVG path commands), while strategy-slot drop links remain straight vertical dashed lines.

#### Scenario: Canvas renders Bezier curves in both modes
- **WHEN** the workbench renders the 3-stage 7-module engineering canvas or the 14/22-node orchestration canvas
- **THEN** every non-subedge `.react-flow__edge-path` SVG `d` attribute uses cubic Bezier (`C`) curves with crisp arrowheads and zero console errors.
