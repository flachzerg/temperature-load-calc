# Thermal core implementation specification

The source package lives in `packages/thermal-core/src`. It consumes plain structured-cloneable project data and returns numerical results. Callers own persistence, catalogue selection, UI, plots, report formatting and Worker lifecycle. Only the test harness reads files or invokes Python. Keep reusable checks in `tests`, with one English-named test file per module. No build output or generated reference snapshots are retained.

## Dependency order

Each tier may import only lower tiers using explicit .ts extensions.

1. types, constants
2. materials, atmosphere, ch3Physics, ch3Transient, ribFin, physicsOptions
3. gapSolver, glazingSolar, example31
4. layers, floor
5. vnextResolver, legacy
6. frameOps, legacyPhysics
7. parametricSolver
8. worker and client
9. index (public re-exports only)

## Contract

- `projectToVnext(project)` maps v2 handoff and v3 parametric inputs to a native model and preserves case order. `resolveVnextModel(model)` reports diagnostics with field paths and derived geometry. Validate before evaluating. Frame edits return independent values.
- `solveCase(project, scenario)` and `solveBatch(project, scenarios?)` compute signed heat entering each zone. Batch resolution and invariant geometry preparation occur once. Use `compileProject(project, options)` to reuse this preparation across calls. Results expose component, segment, zone and path ledgers, formula steps and governing ground hot, air hot and cold cases. Interzone terms cancel in the aircraft sum.
- `verifyExample31()` returns both textbook and SI recalculations. Kelvin offsets are 273 and 273.15 respectively. Use metres, seconds, kilograms, Pa, W, W/m², W/(m² K), m² K/W and °C at the API. Convert explicit speed units before recovery. Preserve the reference operation order, gap iteration stopping rule and compensated sums. Require absolute heat error below 1e-9 W, including iterative paths.
- A host passes a request with `id`, `type` (case or batch), `project` and `scenario` or optional `scenarios` to `handleWorkerRequest` and posts the reply. Responses echo the id with either a result or a serialized error. The Promise client matches concurrent calls by id and rejects pending requests on disposal. The host owns registration and termination. A minimal dedicated worker entry is shown below.

```ts
import { handleWorkerRequest } from "./packages/thermal-core/src/index.ts"
import type { WorkerRequest } from "./packages/thermal-core/src/index.ts"

self.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  self.postMessage(handleWorkerRequest(event.data))
}
```

The caller passes that Worker to `createSolverClient(worker)`, awaits `client.solveBatch(project)` and calls `client.dispose()` before terminating the Worker.

## Acceptance matrix

Run `node --test packages/thermal-core/tests/*.test.ts` on Node 24.19. Cover atmosphere branches, materials, gaps, stack closure, fins, floors, glazing, Ch.3 balance and transient methods, geometry, frame edits, example arithmetic, allocation and worker routing. A Python test helper computes fresh references from the repository for both Example 3-1 variants, all native handoff rows, all five showcase baselines and changed physics. Compare keyed components and totals, report worst absolute errors and warmed median solve times excluding process launch and serialization. Target a TypeScript median below 50 ms for 82 cases. Verify the barrel with Vite 8 in memory using write=false.


## Compatibility and timing

- Raw v3 parametric projects follow the workbench projected-root convention. Explicit `projectToVnext` migration selects the editable developed-fin convention instead. V2 and v3-wrapped handoff data enter via that migration. The standalone core does not execute historical workflow graphs, custom plugins or report renderers.
- `radiation_model: "nonlinear"` enables the internal longwave channel. Add radiation surfaces to generate a nonzero term. `h_interior_mode: "auto"` selects density-corrected 3-71. `transient_enabled: true` enables the current transient method. Explicit switches and methods take precedence.
- Median timings cover the prepared solver's ordered batch call in each language. Python uses five measured runs after one warm-up, TypeScript uses eleven after five warm-ups. Both exclude catalogue I/O, geometry preparation, projection scanning and serialization. Python retains the full solver audit, while TypeScript returns formula steps and signed allocations. The additional seven-run TypeScript median includes fresh project preparation. The 50 ms target is reported separately from numerical acceptance to avoid timing-sensitive failures.
- `tests/reference.py` calls the actual workbench adapter and emits JSON on stdout. Native and migrated cases use derived baseline references. Raw workbench cases use their original catalogue models under all three profiles. Every numerical comparison uses an absolute threshold of 1e-9, including transient heat samples. No snapshots or Python calls ship in the library.
