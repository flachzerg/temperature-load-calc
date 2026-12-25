# Scheme 1 Track B

Follow the approved [workbench design](../../../../openspec/changes/scheme1-unified-fleet-workbench/design.md).
Keep the rail, its presentation helpers and tests in this directory. The host owns draft history, file access and session results.

1. Normalize preset and file keys, derive filters and topology, and project current metrics without running a solver.
2. Present one card per project, delegate live drawing and domain breakdowns to the supplied hooks, and keep both tab panes mounted.
3. Match the light rail and inset drawing surfaces in both approved prototypes. Use a generic isometric enclosure for unregistered drawings.
4. Run `node frontend/src/workbench/production/production.test.mjs` from the repository root. Set `PLAYWRIGHT_CORE_PATH` and `CHROME_PATH` to exercise the mounted rail in an installed browser as well. Check the scoped diff.
