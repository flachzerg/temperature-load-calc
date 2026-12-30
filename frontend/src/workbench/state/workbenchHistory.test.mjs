/**
 * Unit tests for unified 100-step workbench history stack and dual dirty-state pure functions.
 */

import assert from "node:assert/strict";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {createElement as h} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {createServer} from "vite";
import {
  HISTORY_DOMAINS,
  HISTORY_LIMIT,
  canUndoTx,
  canonicalModelSignature,
  computeDirtyFlags,
  createHistoryState,
  historyReducer,
  isCurrentTx,
  isTxCommitted,
  replaceProjectModel,
  runGuardedDerivation,
} from "./workbenchHistory.js";
import {AGENT, AGENT_AUTO_OPEN_MIN_W, CENTER_MIN_W, CENTER_SPLIT, LEFT, RAIL, RIGHT} from "../layout/usePaneResize.js";

/** Build a minimal deterministic project snapshot for history and dirty-flag tests. */
function makeProject(overrides = {}) {
  const base = {
    schema_version: 3,
    domain_id: "thermal_cabin",
    model: {
      model_version: "vnext-1",
      id: "ac-demo",
      name: "Demo 3500",
      revision: 1,
      floor_enabled: true,
      frame_stations: [
        {id: "f-1", label: "4", spacing_to_next_m: 0.5, height_m: 0.05},
        {id: "f-2", label: "5", spacing_to_next_m: null, height_m: 0.05},
      ],
    },
    scenario_sets: [
      {id: "set-1", name: "基准包线", scenarios: [{id: "c-1", label: "巡航", altitude_m: 11000, mach: 0.8}]},
    ],
    workflow: {
      id: "wf-1",
      options: {switches: {wall: true, floor: true}},
      nodes: [{id: "n1", type: "geometry", position: {x: 10, y: 20}}],
      edges: [],
    },
  };
  return {
    ...base,
    ...overrides,
    model: overrides.model ? {...base.model, ...overrides.model} : base.model,
    workflow: overrides.workflow ? {...base.workflow, ...overrides.workflow} : base.workflow,
  };
}

test("canonicalModelSignature is invariant to key order, undefined, and revision, but sensitive to design fields", () => {
  const m1 = {
    name: "C3500",
    revision: 1,
    floor_enabled: false,
    extra: undefined,
    frames: [{b: 2, a: -0}],
  };
  const m2 = {
    frames: [{a: 0, b: 2}],
    floor_enabled: false,
    revision: 7,
    name: "C3500",
  };
  assert.equal(canonicalModelSignature(m1), canonicalModelSignature(m2));

  // Explicit boolean toggles must always be detected (never dropped).
  assert.notEqual(
    canonicalModelSignature({floor_enabled: false}),
    canonicalModelSignature({floor_enabled: true}),
  );
  assert.notEqual(
    canonicalModelSignature({}),
    canonicalModelSignature({enabled: true}),
  );
  assert.notEqual(
    canonicalModelSignature({name: "C3500"}),
    canonicalModelSignature({name: "C3500 改型"}),
  );
});

test("computeDirtyFlags covers full 2x2 dual dirty-state matrix accurately", () => {
  const savedProject = makeProject();
  const savedModel = structuredClone(savedProject.model);

  // 1. Clean model, no calculation run yet -> designDirty=false, calcStale=true, start_calculate
  const noRun = computeDirtyFlags({
    project: savedProject,
    savedModel,
    runSignature: null,
    currentSignature: "sig-1",
  });
  assert.deepEqual(noRun, {
    designDirty: false,
    calcStale: true,
    anyDirty: true,
    requiresSaveBeforeCalculate: false,
    ctaKind: "start_calculate",
  });

  // 2. Clean model, matching run -> designDirty=false, calcStale=false, up_to_date
  const clean = computeDirtyFlags({
    project: savedProject,
    savedModel,
    runSignature: "sig-1",
    currentSignature: "sig-1",
  });
  assert.deepEqual(clean, {
    designDirty: false,
    calcStale: false,
    anyDirty: false,
    requiresSaveBeforeCalculate: false,
    ctaKind: "up_to_date",
  });

  // 3. Scenario / physics option / canvas coordinate edit only -> designDirty=false, calcStale=true, recalculate
  const scenarioEdited = makeProject({
    scenario_sets: [
      {id: "set-1", name: "基准包线", scenarios: [{id: "c-1", label: "巡航", altitude_m: 12500, mach: 0.82}]},
    ],
    workflow: {
      id: "wf-1",
      options: {switches: {wall: true, floor: false}},
      nodes: [{id: "n1", type: "geometry", position: {x: 420, y: 180}}],
      edges: [],
    },
  });
  const onlyStale = computeDirtyFlags({
    project: scenarioEdited,
    savedModel,
    runSignature: "sig-1",
    currentSignature: "sig-2",
  });
  assert.equal(onlyStale.designDirty, false);
  assert.equal(onlyStale.calcStale, true);
  assert.equal(onlyStale.requiresSaveBeforeCalculate, false);
  assert.equal(onlyStale.ctaKind, "recalculate");

  // 4. Aircraft geometry edited -> designDirty=true, calcStale=true, save_and_calculate
  const geomEdited = makeProject({
    model: {
      frame_stations: [
        {id: "f-1", label: "4", spacing_to_next_m: 0.65, height_m: 0.05},
        {id: "f-2", label: "5", spacing_to_next_m: null, height_m: 0.05},
      ],
    },
  });
  const bothDirty = computeDirtyFlags({
    project: geomEdited,
    savedModel,
    runSignature: "sig-1",
    currentSignature: "sig-3",
  });
  assert.equal(bothDirty.designDirty, true);
  assert.equal(bothDirty.calcStale, true);
  assert.equal(bothDirty.requiresSaveBeforeCalculate, true);
  assert.equal(bothDirty.ctaKind, "save_and_calculate");

  // 5. Design dirty even when runSignature matches currentSignature (e.g. Ctrl+Z back to previous run after save)
  const designOnlyDirty = computeDirtyFlags({
    project: geomEdited,
    savedModel,
    runSignature: "sig-3",
    currentSignature: "sig-3",
  });
  assert.equal(designOnlyDirty.designDirty, true);
  assert.equal(designOnlyDirty.calcStale, false);
  assert.equal(designOnlyDirty.requiresSaveBeforeCalculate, true);
  assert.equal(designOnlyDirty.ctaKind, "save_and_calculate");
});

test("history stack retains structured HistoryEntry metadata and enforces 100-step truncation cap", () => {
  const initialProject = makeProject();
  let state = createHistoryState({
    project: initialProject,
    scenarioSetId: "set-1",
    compare: null,
    label: "载入工程",
  });

  assert.equal(HISTORY_LIMIT, 100);
  assert.deepEqual([...HISTORY_DOMAINS], ["aircraft", "scenarios", "workflow", "agent_batch"]);
  assert.equal(state.past.length, 0);
  assert.equal(state.future.length, 0);
  assert.equal(state.savedRevision, 1);

  // Push 115 edits across all 4 domains.
  for (let i = 1; i <= 115; i += 1) {
    const domain = HISTORY_DOMAINS[i % HISTORY_DOMAINS.length];
    const nextProject = makeProject({
      model: {name: `Demo 3500 step ${i}`},
    });
    state = historyReducer(state, {
      type: "push",
      txId: `tx-${i}`,
      domain,
      label: `步骤 ${i}`,
      timestamp: 1700000000000 + i,
      project: nextProject,
      scenarioSetId: "set-1",
      compare: null,
      uiAnchor: {rightTab: "design", step: i},
    });
  }

  assert.equal(state.past.length, 100, "past stack must cap strictly at 100 steps");
  assert.equal(state.present.txId, "tx-115");
  assert.equal(state.present.domain, HISTORY_DOMAINS[115 % HISTORY_DOMAINS.length]);
  assert.equal(state.present.label, "步骤 115");
  assert.deepEqual(state.present.uiAnchor, {rightTab: "design", step: 115});
  // Oldest retained entry in past must be step 15 (steps 0..14 dropped).
  assert.equal(state.past[0].txId, "tx-15");

  // Undo 100 times reaches the oldest retained entry, 101st undo is a safe no-op.
  for (let i = 0; i < 100; i += 1) {
    state = historyReducer(state, {type: "undo"});
  }
  assert.equal(state.past.length, 0);
  assert.equal(state.present.txId, "tx-15");
  assert.equal(state.future.length, 100);

  const afterNoopUndo = historyReducer(state, {type: "undo"});
  assert.equal(afterNoopUndo, state);

  // Redo restores step 16, and a new edit clears future.
  state = historyReducer(state, {type: "redo"});
  assert.equal(state.present.txId, "tx-16");
  assert.equal(state.future.length, 99);

  state = historyReducer(state, {
    type: "push",
    domain: "agent_batch",
    label: "AI 批量插框",
    project: makeProject({model: {name: "Agent Updated"}}),
  });
  assert.equal(state.future.length, 0);
  assert.equal(state.present.domain, "agent_batch");
});

test("saving advances savedModel without clearing past; Ctrl+Z after save re-activates designDirty and Ctrl+Y clears it", () => {
  const v1Project = makeProject();
  let state = createHistoryState({
    project: v1Project,
    scenarioSetId: "set-1",
    compare: null,
  });

  // 1. User edits aircraft spacing -> designDirty=true
  const editedProject = makeProject({
    model: {
      frame_stations: [
        {id: "f-1", label: "4", spacing_to_next_m: 0.72, height_m: 0.05},
        {id: "f-2", label: "5", spacing_to_next_m: null, height_m: 0.05},
      ],
    },
  });
  state = historyReducer(state, {
    type: "push",
    domain: "aircraft",
    label: "调整 4 框间距为 0.72 m",
    project: editedProject,
  });
  assert.equal(state.past.length, 1);
  const pushedTxId = state.present.txId;
  assert.equal(isTxCommitted(state, pushedTxId), true);
  assert.equal(
    computeDirtyFlags({project: state.present.project, savedModel: state.savedModel, runSignature: "r1", currentSignature: "r2"}).designDirty,
    true,
  );

  // 2. Save advances savedModel to v2 WITHOUT clearing past, AND mints a fresh txId (R2-06)!
  const preSaveTxId = state.present.txId;
  const savedV2Project = {
    ...editedProject,
    model: {...editedProject.model, revision: 2},
  };
  state = historyReducer(state, {
    type: "mark_saved",
    project: savedV2Project,
    savedModel: savedV2Project.model,
    savedRevision: 2,
  });
  assert.equal(state.past.length, 1, "mark_saved must preserve past undo stack");
  assert.equal(state.savedRevision, 2);
  assert.notEqual(state.present.txId, preSaveTxId, "mark_saved must advance present.txId so pre-save Agent proposals become stale (R2-06)");
  assert.equal(
    isTxCommitted(state, pushedTxId),
    true,
    "mark_saved must preserve prior edit txId via aliasTxIds so saved-but-uncalculated compound plans stay committed (R5 P1-03)",
  );
  assert.equal(
    computeDirtyFlags({project: state.present.project, savedModel: state.savedModel, runSignature: "r2", currentSignature: "r2"}).designDirty,
    false,
  );

  // 3. Pressing Ctrl+Z after saving reverts present to v1 spacing (0.5 m) while savedModel stays at v2 (0.72 m) -> designDirty lights up again!
  const savedTxId = state.present.txId;
  assert.equal(isTxCommitted(state, savedTxId), true);
  state = historyReducer(state, {type: "undo"});
  assert.equal(isTxCommitted(state, savedTxId), false, "global undo must mark reverted save txId as no longer committed");
  assert.equal(isTxCommitted(state, pushedTxId), false, "global undo must also clear aliased edit txId from committed chain");
  assert.equal(state.present.project.model.frame_stations[0].spacing_to_next_m, 0.5);
  const afterUndoFlags = computeDirtyFlags({
    project: state.present.project,
    savedModel: state.savedModel,
    runSignature: "r2",
    currentSignature: "r1",
  });
  assert.equal(afterUndoFlags.designDirty, true, "undo after save must re-activate designDirty");
  assert.equal(afterUndoFlags.ctaKind, "save_and_calculate");

  // 4. Pressing Ctrl+Y (redo) returns to v2 spacing (0.72 m) -> designDirty clears again!
  state = historyReducer(state, {type: "redo"});
  assert.equal(state.present.project.model.frame_stations[0].spacing_to_next_m, 0.72);
  const afterRedoFlags = computeDirtyFlags({
    project: state.present.project,
    savedModel: state.savedModel,
    runSignature: "r2",
    currentSignature: "r2",
  });
  assert.equal(afterRedoFlags.designDirty, false, "redo back to saved state must clear designDirty");
});

test("discard_model_draft restores savedModel while remaining undoable and preserving scenario edits", () => {
  const v1 = makeProject();
  let state = createHistoryState({project: v1, scenarioSetId: "set-1", compare: null});

  // Edit both aircraft model and scenario set
  const mutated = makeProject({
    model: {name: "Modified Draft"},
    scenario_sets: [{id: "set-1", name: "新工况", scenarios: [{id: "c-2", label: "高空", altitude_m: 13000, mach: 0.85}]}],
  });
  state = historyReducer(state, {type: "push", domain: "aircraft", project: mutated});
  assert.equal(
    computeDirtyFlags({project: state.present.project, savedModel: state.savedModel}).designDirty,
    true,
  );

  // Discard aircraft draft -> model restored to v1, scenario edits retained, and operation itself is undoable
  state = historyReducer(state, {type: "discard_model_draft"});
  assert.equal(state.present.project.model.name, "Demo 3500");
  assert.equal(state.present.project.scenario_sets[0].name, "新工况");
  assert.equal(
    computeDirtyFlags({project: state.present.project, savedModel: state.savedModel}).designDirty,
    false,
  );

  // Undo the discard brings back the draft cleanly
  state = historyReducer(state, {type: "undo"});
  assert.equal(state.present.project.model.name, "Modified Draft");
  assert.equal(
    computeDirtyFlags({project: state.present.project, savedModel: state.savedModel}).designDirty,
    true,
  );
});

test("canUndoTx and undo_tx only revert the top transaction and never silently roll back later manual edits", () => {
  let state = createHistoryState({project: makeProject(), scenarioSetId: "set-1", compare: null});
  // Initial state has empty past -> cannot undo even its own txId
  assert.equal(canUndoTx(state, state.present.txId), false);
  assert.equal(historyReducer(state, {type: "undo_tx", txId: state.present.txId}), state);

  state = historyReducer(state, {
    type: "push",
    txId: "tx-agent-1",
    domain: "agent_batch",
    label: "AI 顺延插框",
    project: makeProject({model: {name: "Inserted 2 Frames"}}),
  });
  assert.equal(state.present.txId, "tx-agent-1");
  assert.equal(canUndoTx(state, "tx-agent-1"), true);
  assert.equal(canUndoTx(state, "tx-other"), false);
  assert.equal(canUndoTx(state, null), false);

  // If a subsequent manual edit lands on top, tx-agent-1 is no longer undoable and undo_tx is a strict no-op.
  const withManualEdit = historyReducer(state, {
    type: "push",
    txId: "tx-manual-2",
    domain: "aircraft",
    label: "手动改名",
    project: makeProject({model: {name: "Manual Followup"}}),
  });
  assert.equal(canUndoTx(withManualEdit, "tx-agent-1"), false);
  assert.equal(canUndoTx(withManualEdit, "tx-manual-2"), true);
  const blockedUndo = historyReducer(withManualEdit, {type: "undo_tx", txId: "tx-agent-1"});
  assert.equal(blockedUndo, withManualEdit, "undo_tx must never silently roll back later manual edits");
  assert.equal(blockedUndo.present.project.model.name, "Manual Followup");

  // Missing txId on undo_tx is also a safe no-op.
  assert.equal(historyReducer(withManualEdit, {type: "undo_tx"}), withManualEdit);

  // Top-of-stack tx reverts cleanly by popping a single entry.
  const undone = historyReducer(state, {type: "undo_tx", txId: "tx-agent-1"});
  assert.equal(undone.present.project.model.name, "Demo 3500");
  assert.equal(undone.past.length, 0);
  assert.equal(undone.future.length, 1);
});

test("discard_model_draft and replaceProjectModel refuse writing a vnext-1 model into a legacy aircraft branch", () => {
  const legacyV2 = {
    schema_version: 2,
    domain_id: "thermal_cabin",
    aircraft: {name: "Legacy Handoff", frame_range: {first: 4, last: 26}},
    scenario_sets: [],
    workflow: {id: "wf-v2", nodes: [], edges: []},
  };
  const vnextModel = makeProject().model;
  assert.equal(replaceProjectModel(legacyV2, vnextModel), legacyV2);
  assert.equal(legacyV2.aircraft.model_version, undefined);

  // Even if savedModel were somehow mismatched, discard_model_draft refuses to corrupt legacy aircraft.
  const mismatchedState = createHistoryState({
    project: legacyV2,
    scenarioSetId: "set-1",
    savedModel: vnextModel,
    savedRevision: 1,
  });
  const afterDiscard = historyReducer(mismatchedState, {type: "discard_model_draft"});
  assert.equal(afterDiscard, mismatchedState);
  assert.equal(afterDiscard.present.project.aircraft.name, "Legacy Handoff");
  assert.equal(afterDiscard.present.project.aircraft.model_version, undefined);

  // Resetting to a derived vnext-1 baseline yields empty past/future so Undo cannot return to v2.
  const derivedVnext = makeProject({model: {name: "Derived vNext", revision: 1}});
  const resetState = historyReducer(mismatchedState, {
    type: "reset",
    domain: "aircraft",
    label: "派生为可编辑机体设计",
    project: derivedVnext,
    scenarioSetId: "set-1",
    compare: null,
    savedModel: structuredClone(derivedVnext.model),
    savedRevision: 1,
    past: [],
    future: [],
  });
  assert.equal(resetState.past.length, 0);
  assert.equal(resetState.future.length, 0);
  assert.equal(resetState.present.project.model.model_version, "vnext-1");
  assert.equal(historyReducer(resetState, {type: "undo"}), resetState);
});

test("usePaneResize exports Bauhaus 4-zone dimension constants and center split bounds", () => {
  assert.deepEqual(
    {min: AGENT.min, max: AGENT.max, initial: AGENT.initial},
    {min: 240, max: 440, initial: 280},
  );
  assert.equal(AGENT_AUTO_OPEN_MIN_W, 1680);
  assert.deepEqual(
    {min: LEFT.min, max: LEFT.max, initial: LEFT.initial},
    {min: 240, max: 440, initial: 288},
  );
  assert.deepEqual(
    {min: RIGHT.min, max: RIGHT.max, initial: RIGHT.initial, widePreset: RIGHT.widePreset},
    {min: 380, max: 1040, initial: 480, widePreset: 820},
  );
  assert.equal(RAIL, 36);
  assert.equal(CENTER_MIN_W, 460);
  assert.equal(CENTER_SPLIT.minRatio, 0.18);
  assert.equal(CENTER_SPLIT.maxRatio, 0.68);
  assert.equal(CENTER_SPLIT.defaultRatio, 0.34);
  assert.equal(CENTER_SPLIT.key, "temperature-load:center-top-ratio");
});

test("SSR verifies HorizontalSplitter and 4-zone flat shell across thermal_cabin and equipment_bay", async () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const prevWindow = globalThis.window;
  globalThis.window = {
    innerWidth: 1600,
    innerHeight: 960,
    localStorage: {getItem: () => null, setItem: () => {}},
    matchMedia: () => ({matches: false, addEventListener: () => {}, removeEventListener: () => {}}),
  };
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "error",
    resolve: {alias: {"@": root + "src"}},
    optimizeDeps: {noDiscovery: true, include: []},
    server: {middlewareMode: true, watch: null, hmr: false},
  });
  try {
    const {HorizontalSplitter} = await server.ssrLoadModule("/src/workbench/layout/HorizontalSplitter.jsx");
    const splitterHtml = renderToStaticMarkup(h(HorizontalSplitter, {
      handle: {
        topRatio: 0.34,
        minRatio: 0.18,
        maxRatio: 0.68,
        defaultRatio: 0.34,
        containerHeight: 800,
        splitPreset: "balanced",
        resizing: false,
        setTopRatio: () => 0.34,
        reset: () => {},
        nudge: () => {},
        setDragging: () => {},
      },
    }));
    assert.match(splitterHtml, /role="separator"/);
    assert.match(splitterHtml, /aria-orientation="horizontal"/);
    assert.match(splitterHtml, /aria-valuemin="18"/);
    assert.match(splitterHtml, /aria-valuemax="68"/);
    assert.match(splitterHtml, /aria-valuenow="34"/);

    const {WorkflowWorkbench} = await server.ssrLoadModule("/src/workflow.jsx");
    const {getDomainUI: getSsrDomainUI, registerDomainUI: registerSsrDomainUI} = await server.ssrLoadModule("/src/workbench/domainUI.js");
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const {ThemeProvider} = await server.ssrLoadModule("/src/design-system/themes/ThemeProvider.jsx");

    // 1. Blueprint-enabled domain (thermal_cabin) with custom agentDock slot
    registerSsrDomainUI("test_cabin_ssr", {
      supportsBlueprint: true,
      designTabLabel: "机体设计",
    });
    const cabinPreset = {
      id: "cabin-ssr",
      title: "Demo Cabin",
      domain_id: "test_cabin_ssr",
      schema_version: 3,
      default_scenario_set_id: "set-1",
      node_catalog: [{type: "geometry", title: "几何"}],
      view_projection: {
        stages: [{id: "s1", label: "计算"}],
        modules: [{id: "m1", stage: "s1", label: "几何", node_types: ["geometry"]}],
        metrics: [{key: "total_w", label: "总载荷", unit: "W"}],
        extremes: [],
        case_columns: [],
      },
      default_project: makeProject({domain_id: "test_cabin_ssr"}),
    };
    const initialCabinHistory = createHistoryState({
      project: cabinPreset.default_project,
      scenarioSetId: "set-1",
      compare: null,
      savedModel: structuredClone(cabinPreset.default_project.model),
      savedRevision: 1,
      label: "载入工程",
    });
    const seededSessions = new Map([
      [
        "cabin-ssr-key",
        {
          baseline: cabinPreset.default_project,
          history: initialCabinHistory,
          run: {run_id: "ssr-run-1", scenario_set_id: "set-1", cases: [], signature: ""},
          lastRunSnapshot: null,
          caseId: "c-1",
        },
      ],
    ]);
    let capturedAgentProps = null;
    const CustomAgent = (props) => {
      capturedAgentProps = props;
      return h("div", {"data-testid": "custom-agent-dock"}, `Agent Ready ${props.designDirty}`);
    };
    const cabinHtml = renderToStaticMarkup(
      h(ThemeProvider, {defaultTheme: "bauhaus-light"},
        h(TooltipProvider, {},
          h(WorkflowWorkbench, {
            active: true,
            preset: cabinPreset,
            sessionKey: "cabin-ssr-key",
            sessions: seededSessions,
            agentDock: CustomAgent,
          }),
        ),
      ),
    );
    assert.ok(capturedAgentProps, "AgentDock slot receives live workbench wiring props");
    assert.equal(capturedAgentProps.domainId, "test_cabin_ssr");
    assert.equal(capturedAgentProps.schemaVersion, 3);
    assert.equal(capturedAgentProps.sessionKey, "cabin-ssr-key");
    assert.equal(capturedAgentProps.activeScenarioSetId, "set-1");
    assert.equal(typeof capturedAgentProps.baseTxId, "string");
    assert.equal(typeof capturedAgentProps.canUndoTx, "function");
    assert.equal(typeof capturedAgentProps.isTxCommitted, "function");
    assert.equal(typeof capturedAgentProps.isCurrentTx, "function");
    assert.equal(capturedAgentProps.canUndoTx(capturedAgentProps.baseTxId), false);
    assert.equal(capturedAgentProps.isTxCommitted(capturedAgentProps.baseTxId), true);
    assert.equal(capturedAgentProps.isCurrentTx(capturedAgentProps.baseTxId), true);

    // P1-08: host onCommitProject blocks hard_fail plans cleanly.
    const hardFailCommit = capturedAgentProps.onCommitProject(
      {...cabinPreset.default_project, title: "禁止提交"},
      {
        txId: "tx-blocked",
        plan: {baseTxId: capturedAgentProps.baseTxId, sessionKey: "cabin-ssr-key", gateStatus: "hard_fail"},
      },
    );
    assert.equal(hardFailCommit.ok, false);

    // R5 P1-01: onCommitProject updates historyRef synchronously before React commits useLayoutEffect.
    const syncCommitRes = capturedAgentProps.onCommitProject(
      {...cabinPreset.default_project, title: "同步提交验证"},
      {
        txId: "tx-sync-r5",
        plan: {baseTxId: capturedAgentProps.baseTxId, sessionKey: "cabin-ssr-key"},
      },
    );
    assert.equal(syncCommitRes.ok, true);
    assert.equal(
      capturedAgentProps.isTxCommitted("tx-sync-r5"),
      true,
      "historyRef must observe committed txId synchronously in the same tick before React flushes useLayoutEffect",
    );
    assert.equal(capturedAgentProps.isCurrentTx("tx-sync-r5"), true);
    assert.equal(typeof capturedAgentProps.onApplyAgentPlan, "function");
    assert.equal(typeof capturedAgentProps.onUndoTx, "function");
    // P1-08: Stale plan rejection (baseTxId mismatch & sessionKey mismatch) through unified async executor.
    const staleTxRes = await capturedAgentProps.onApplyAgentPlan({
      baseTxId: "tx-stale",
      sessionKey: "cabin-ssr-key",
      mutatedModel: true,
    });
    assert.equal(staleTxRes.ok, false);
    assert.equal(staleTxRes.stale, true);
    assert.equal(staleTxRes.reason, "工程在提案生成后已更新");
    const staleSessRes = await capturedAgentProps.onApplyAgentPlan({
      baseTxId: capturedAgentProps.baseTxId,
      sessionKey: "other-session",
      mutatedModel: true,
    });
    assert.equal(staleSessRes.ok, false);
    assert.equal(staleSessRes.stale, true);
    assert.equal(staleSessRes.reason, "工程在提案生成后已更新");
    assert.deepEqual(capturedAgentProps.onUndoTx("tx-nonexistent"), {ok: false});

    // P1-08: when session has no run yet (busy=true), host onCommitProject refuses mutations.
    let busyAgentProps = null;
    renderToStaticMarkup(
      h(ThemeProvider, {defaultTheme: "bauhaus-light"},
        h(TooltipProvider, {},
          h(WorkflowWorkbench, {
            active: true,
            preset: cabinPreset,
            sessionKey: "cabin-ssr-busy",
            sessions: new Map(),
            agentDock: (props) => {
              busyAgentProps = props;
              return h("div", null, "busy");
            },
          }),
        ),
      ),
    );
    assert.equal(busyAgentProps.busy, true);
    assert.equal(
      busyAgentProps.onCommitProject(cabinPreset.default_project, {
        plan: {baseTxId: busyAgentProps.baseTxId, sessionKey: "cabin-ssr-busy"},
      }).ok,
      false,
    );
    assert.match(cabinHtml, /data-layout="4-zone-flat"/);
    assert.match(cabinHtml, /data-shell="2-row-dual-top"/);
    assert.doesNotMatch(cabinHtml, /data-testid="workbench-topbar"/);
    assert.doesNotMatch(cabinHtml, /data-testid="solver-action-strip"/);
    assert.match(cabinHtml, /data-testid="vertical-utility-rail"/);
    assert.match(cabinHtml, /data-testid="workflow-calculate"/);
    assert.match(cabinHtml, /data-testid="secondary-actions-trigger"/);
    assert.match(cabinHtml, /data-testid="theme-switcher-trigger"/);
    assert.match(cabinHtml, /data-testid="center-top-viewport"/);
    assert.match(cabinHtml, /data-testid="top-dual-splitter"/);
    assert.match(cabinHtml, /data-testid="top-flowchart-pane"/);
    assert.match(cabinHtml, /data-testid="center-horizontal-splitter"/);
    assert.match(cabinHtml, /data-testid="center-bottom-stage"/);
    assert.match(cabinHtml, /data-testid="static-flowchart-dock"/);
    assert.match(cabinHtml, /data-testid="toggle-right-wide"/);
    assert.match(cabinHtml, /data-testid="custom-agent-dock"/);
    assert.match(cabinHtml, /data-testid="sidebar-slot-agent"/);
    assert.match(cabinHtml, /data-testid="sidebar-slot-fleet"/);
    assert.match(cabinHtml, /data-testid="toggle-agent-rail"/);
    assert.match(cabinHtml, /data-testid="toggle-case-rail"/);
    assert.match(cabinHtml, /data-testid="workflow-left-resize"/);
    assert.match(cabinHtml, /机体建模/);
    assert.match(cabinHtml, /工况包线/);
    assert.match(cabinHtml, /结果分析/);

    // 2. Non-cabin domain (equipment_bay): auto-collapses blueprint viewport (absent), uses 模型设计, zero 机体设计 leak, shows Agent placeholder
    assert.deepEqual(getSsrDomainUI("equipment_bay"), {});
    const bayPreset = {
      id: "bay-ssr",
      title: "电子设备舱",
      domain_id: "equipment_bay",
      schema_version: 3,
      default_scenario_set_id: "set-bay",
      node_catalog: [{type: "bay.wall", title: "壁面"}],
      view_projection: {
        stages: [{id: "s1", label: "计算"}],
        modules: [{id: "m1", stage: "s1", label: "壁面", node_types: ["bay.wall"]}],
        metrics: [{key: "total_w", label: "总散热量", unit: "W"}],
        extremes: [],
        case_columns: [],
      },
      default_project: {
        schema_version: 3,
        domain_id: "equipment_bay",
        model: {area_m2: 2.0, devices: [{id: "d1", name: "电源", power_w: 50, duty_factor: 1}]},
        scenario_sets: [{id: "set-bay", name: "设备工况", scenarios: [{id: "c1", label: "常温", ambient_c: 25}]}],
        workflow: {id: "bay-wf", nodes: [{id: "n1", type: "bay.wall", position: {x: 0, y: 0}}], edges: []},
      },
    };
    const bayHtml = renderToStaticMarkup(
      h(ThemeProvider, {defaultTheme: "bauhaus-light"},
        h(TooltipProvider, {},
          h(WorkflowWorkbench, {
            active: true,
            preset: bayPreset,
            sessionKey: "bay-ssr-key",
            sessions: new Map(),
          }),
        ),
      ),
    );
    assert.match(bayHtml, /data-layout="4-zone-flat"/);
    assert.match(bayHtml, /data-has-blueprint="false"/);
    assert.doesNotMatch(bayHtml, /data-testid="center-top-viewport"/);
    assert.doesNotMatch(bayHtml, /data-testid="center-horizontal-splitter"/);
    assert.match(bayHtml, /data-testid="agent-dock-placeholder"/);
    assert.match(bayHtml, /模型建模/);
    assert.doesNotMatch(bayHtml, /机体建模|机体设计/);
  } finally {
    globalThis.window = prevWindow;
    await server.close();
  }
});

test("Astra P0-01: runGuardedDerivation discards stale derivation when concurrent source edit invalidates isStillValid", async () => {
  const deriveSeqRef = {current: 0};
  let selectedId = "user-legacy-1";
  let sourceTxId = "tx-source-1";
  let committed = 0;

  const discarded = await runGuardedDerivation({
    deriveSeqRef,
    getSelectedId: () => selectedId,
    isStillValid: () => sourceTxId === "tx-source-1",
    derive: async (_id, isCurrent) => {
      assert.equal(isCurrent(), true);
      // Simulate a concurrent user edit advancing sourceTxId while derive request is in flight.
      sourceTxId = "tx-source-2";
      assert.equal(isCurrent(), false);
      return {project: makeProject({model: {name: "Stale Derived"}})};
    },
    commit: () => {
      committed += 1;
    },
  });
  assert.equal(discarded, null);
  assert.equal(committed, 0, "stale derivation must NEVER commit over concurrent edits");

  // When source remains unchanged, derivation commits normally.
  const okRes = await runGuardedDerivation({
    deriveSeqRef,
    getSelectedId: () => selectedId,
    isStillValid: () => sourceTxId === "tx-source-2",
    derive: async () => ({project: makeProject({model: {name: "Fresh Derived"}})}),
    commit: () => {
      committed += 1;
    },
  });
  assert.ok(okRes);
  assert.equal(okRes.project.model.name, "Fresh Derived");
  assert.equal(committed, 1);
});
