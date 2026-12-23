# Specification: Parametric Cabin Thermal Modeling (Flowchart ①–⑰)

## Requirement: Dynamic Structural Entity Model
The `thermal_cabin` `parametric_cabin_v1` profile MUST support arbitrary user-defined `zones`, `frames` (arbitrary count, labels, non-uniform spacing), `stringer_profiles`, `stringer_runs`, `bulkheads` (exterior and interzone), `segments` (arbitrary count, names, frame bindings), `bands`, `windows`, and `floors` linked by stable IDs.

### Scenario: Non-uniform frame stationing and shared boundary frame deduplication
- GIVEN a cabin model with arbitrary frame labels (including alphanumeric labels) and non-uniform spacings
- WHEN segments bind adjacent frame ranges
- THEN cumulative frame stations and segment lengths SHALL derive automatically
- AND shared boundary frames SHALL NOT be double-counted in net area or fin heat calculations.

## Requirement: Composable Wall and Floor LayerStack with Automatic Compression
The solver MUST resolve wall and floor `LayerStack` configurations per segment, supporting optional air gaps (rib with/without air gap, skin single/double/no air gap) and optional floor layers (ceiling, insulation, beam, floor, carpet), computing effective thickness, compression thickness, compression ratio, and geometric closure from net clearance `H`.

### Scenario: Coupled multi-gap iteration and analytic degeneration
- GIVEN a net-skin wall configured with two air gaps
- WHEN the solver iterates until `max_j |delta R_gap_j| < tolerance`
- THEN each air gap SHALL maintain independent boundary temperatures and coefficients with interface heat-flux conservation
- AND setting air-gap layers to zero/disabled SHALL match the closed-form series conduction solution without fabricating iteration rows.

## Requirement: Conditional Floor Gate and Multi-Zone Conservation
Floor heat transfer MUST be gated by `project_floor_enabled AND segment_floor_enabled AND branch_enabled`; disabling the gate SHALL bypass floor physics while preserving inputs and recording `skipped`. Interzone bulkheads SHALL be solved once and credited as `+Q` and `-Q` to adjacent zones so whole-aircraft sums cancel identically.

### Scenario: Heterogeneous aircraft verification
- GIVEN the Textbook Example 3-1 supersonic single-zone configuration (10 frames, un-gapped wall, carpet floor, rear bulkhead) and a 4-zone regional configuration
- WHEN solved under `parametric_cabin_v1`
- THEN results SHALL match reference physical benchmarks without special-case engine branches.
