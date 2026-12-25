# Tasks: Scheme 1 Unified Light-Engineering L2 Fleet Rail & 4-Stage v3 Workflow

- [x] Generate and approve GFlow Nano3 Scheme 1 prototypes (`tmp/scheme1-designs/01-scheme1-unified-workbench.jpg`, `02-scheme1-cad-cards-and-multidomain.jpg`).
- [x] Author OpenSpec (`proposal.md`, `design.md`, `spec.md`, `tasks.md`).
- [x] Track A (Backend): Upgrade v3 `parametric-cabin` to 4-stage 6-module workflow DAG with real branch totals/traces, legacy 1-node compatibility, and clean `domain_title` metadata (`pack.py`, `parametric_run.py`, `registry.py`, unit tests).
- [x] Track B (Limix Astra — `frontend/src/workbench/production/*`): Refactor left rail into Pure L2 `FleetRail`, Scheme 1 light-engineering CSS (`#ffffff`/`#dce5e5`/`#155b60` + `#0d2230` inset CAD frame + `#142329` HOI4 HoverCard), clone/open `+` card, and updated `production.test.mjs`.
- [x] Track C (Limix Astra — `frontend/src/domains/thermal_cabin/*`): Upgrade aircraft silhouettes & compact horizontal active CAD blueprint to ISO 128-2 / Boeing ACAP standards, upgrade `StackSection.jsx` to ISO/GB `ANSI31` + `BATTING` wave + blank air gap hatching, and register `catalogBreakdown` + `catalogSilhouette`.
- [x] Shell Integration & Full Verification: Wire `FleetRail`, `sessionSummaries`, `cloneActiveProject`, and v3 canvas-to-editor navigation in `main.jsx`, `workflow.jsx`, `AircraftBlueprint.jsx`, `workbench.css`; build Vite (strictly 3 files); run all backend + JS + Chrome E2E tests; visually inspect every screenshot.
- [x] Cold-start independent review by Limix Astra, remediate all 4 P1 findings + P2 cleanups, and commit cleanly on `feat/multidomain-parametric-workbench`.
