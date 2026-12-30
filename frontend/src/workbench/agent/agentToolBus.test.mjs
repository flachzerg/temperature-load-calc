/**
 * Unit, Dry-Run gate, SSR, BYOK memory-only, and static design-system compliance tests
 * for the Bauhaus Workbench placeholder Agent sidebar and Workbench Tool Bus.
 */

import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {createServer} from "vite";

import {blankProject, makeRow, stations} from "../../domains/thermal_cabin/editor/editorModel.js";
import {OFFLINE_PRESETS, planOfflinePrompt} from "./offlinePlanner.js";
import {
  WORKBENCH_TOOL_SCHEMAS,
  createWorkbenchToolBus,
  deriveOperatingPoint,
  dryRunToolCalls,
  executeAgentPlanApply,
  insertFramesShiftRenumber,
  recomputeSegmentStringers,
} from "./toolBus.js";

const agentDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(agentDir, "../../..");

/** Build a valid, fully dimensioned 20-frame test aircraft project (no catalog dependency). */
function createAircraftFixture({frameCount = 20} = {}) {
  const project = blankProject();
  const m = project.model;
  m.name = "测试支线机";
  m.revision = 3;
  m.reference_datum_m = 0;

  const mat = {
    id: "mat-al-7075",
    name: "铝合金",
    conductivity_w_m_k: 130,
  };
  m.materials = [mat];

  m.frame_stations = stations([], frameCount, 0.5).map((f, i) => ({
    ...f,
    label: String(i + 1),
    material_id: mat.id,
    height_m: 0.02,
    thickness_m: 0.002,
    perimeter_m: 4,
    root_width_m: 0.01,
    perimeter_factor: 1,
  }));

  const seg = makeRow("segments", 0);
  seg.name = "前客舱";
  seg.zone_id = m.zones[0].id;
  seg.bounds = {
    start_frame_id: m.frame_stations[0].id,
    end_frame_id: m.frame_stations[frameCount - 1].id,
    coverage: "full",
  };
  seg.skin_area = {basis: "geometry"};
  seg.windows = [
    {
      ...makeRow("windows", 0),
      name: "侧窗",
      count: 4,
      area_m2: 0.25,
      u_w_m2_k: 2.0,
      transmittance: 0.6,
      normal: [0, 1, 0],
    },
  ];
  seg.stringers = [
    {
      ...makeRow("stringers", 0),
      name: "典型长桁 A",
      count: 6,
      height_m: 0.018,
      thickness_m: 0.002,
      root_width_m: 0.01,
      conductivity_w_m_k: 130,
      crossings: 6 * frameCount,
      total_length_m: 6 * (frameCount - 1) * 0.5,
    },
  ];
  Object.assign(m.thermal_defaults, {
    skin_thickness_m: 0.002,
    skin_conductivity_w_m_k: 130,
    insulation_thickness_m: 0.03,
    insulation_conductivity_w_m_k: 0.04,
    liner_thickness_m: 0.002,
    liner_conductivity_w_m_k: 0.2,
    emissivity_hot: 0.9,
    emissivity_cold: 0.9,
    cabin_convection_mode: "direct",
    cabin_h_w_m2_k: 8,
  });
  for (const part of ["rib", "net_skin"]) {
    seg.wall[part] = {
      clearance_m: 0.06,
      inner_gap: {enabled: true, thickness_mode: "residual"},
    };
  }
  m.segments = [seg];
  project.scenario_sets = [
    {
      id: "pack-main",
      name: "主工况包",
      scenarios: [
        {
          id: "case-ground",
          label: "地面 15 °C",
          mode: "ground",
          altitude_m: 0,
          ambient_c: 15,
          cabin_c: 24,
          cold: false,
        },
      ],
    },
  ];
  return project;
}

test("tool bus registers all 7 atomic MCP-ready schemas", () => {
  const bus = createWorkbenchToolBus();
  const names = bus.listTools().map((t) => t.name);
  assert.deepEqual(names, [
    "workbench.get_context",
    "aircraft.insert_frames",
    "aircraft.patch_fields",
    "aircraft.recompute_stringers",
    "scenarios.upsert_or_generate",
    "workbench.save_and_calculate",
    "workbench.focus_entity",
  ]);
  for (const schema of WORKBENCH_TOOL_SCHEMAS) {
    assert.equal(schema.inputSchema.type, "object");
    assert.equal(schema.outputSchema.type, "object");
    assert.ok(schema.description.length > 0);
    assert.ok(bus.getTool(schema.name));
  }
});

test("preset 1: insert 2 frames after frame 15 passes gate, preserves UUIDs, shifts 16→18, zero 1a/1b", async () => {
  const project = createAircraftFixture({frameCount: 20});
  const frozenOriginal = structuredClone(project);
  const oldIds = project.model.frame_stations.map((f) => f.id);
  const frame16Id = project.model.frame_stations[15].id;

  const planned = planOfflinePrompt(OFFLINE_PRESETS[0].prompt, {project});
  assert.equal(planned.ok, true);
  assert.equal(planned.toolCalls[0].name, "aircraft.insert_frames");

  const plan = await dryRunToolCalls(planned.toolCalls, {project});
  assert.deepEqual(project, frozenOriginal, "input project must never be mutated");
  assert.equal(plan.gateStatus, "pass");
  assert.equal(plan.state, "pending");
  assert.equal(plan.stagedProject.model.frame_stations.length, 22);

  // Existing UUIDs are 100% preserved.
  const nextIds = new Set(plan.stagedProject.model.frame_stations.map((f) => f.id));
  for (const id of oldIds) {
    assert.ok(nextIds.has(id), `existing frame UUID ${id} must be preserved`);
  }

  // Zero legacy 1a/1b suffix labels and frame 16 shifted to 18.
  const labels = plan.stagedProject.model.frame_stations.map((f) => f.label);
  assert.ok(labels.every((lbl) => !/[a-z]/i.test(lbl)), `found non-numeric suffix label: ${labels.join(",")}`);
  const shiftedFrame16 = plan.stagedProject.model.frame_stations.find((f) => f.id === frame16Id);
  assert.equal(shiftedFrame16.label, "18");
  const shiftPatches = plan.patches.filter((p) => String(p.label ?? "").includes("顺延"));
  assert.equal(shiftPatches.length, 1, "consecutive renumbered frames must collapse into one summary row");
  assert.equal(String(shiftPatches[0].oldValue), "16–20");
  assert.equal(String(shiftPatches[0].newValue), "18–22");

  // Interval split equally into 3 sub-bays of 0.5 / 3 m.
  const f15 = plan.stagedProject.model.frame_stations[14];
  assert.ok(Math.abs(f15.spacing_to_next_m - 0.5 / 3) < 1e-9);
  // Cross-span stringer crossings incremented by count * 2.
  assert.equal(plan.stagedProject.model.segments[0].stringers[0].crossings, 6 * 22);

  // Model with < 15 frames falls back to middle frame cleanly.
  const shortProject = createAircraftFixture({frameCount: 6});
  const shortPlan = planOfflinePrompt(OFFLINE_PRESETS[0].prompt, {project: shortProject});
  const shortResult = await dryRunToolCalls(shortPlan.toolCalls, {project: shortProject});
  assert.equal(shortResult.gateStatus, "pass");
  assert.equal(shortResult.stagedProject.model.frame_stations.length, 8);
});

test("preset 2: default insulation 65 mm triggers wall compression soft_warn", async () => {
  const project = createAircraftFixture();
  const snapshot = structuredClone(project);
  const planned = planOfflinePrompt(OFFLINE_PRESETS[1].prompt, {project});
  assert.equal(planned.ok, true);
  assert.equal(planned.toolCalls[0].name, "aircraft.patch_fields");

  const plan = await dryRunToolCalls(planned.toolCalls, {project});
  assert.deepEqual(project, snapshot, "input project must never be mutated");
  assert.equal(plan.gateStatus, "soft_warn");
  assert.ok(plan.warnings.some((w) => w.severity === "warning" && w.message.includes("压缩")));
  assert.equal(plan.stagedProject.model.thermal_defaults.insulation_thickness_m, 0.065);
});

test("preset 3: 11000 m / Ma 0.82 / f=0.18 cruise scenario passes and leaves model untouched", async () => {
  const project = createAircraftFixture();
  const snapshot = structuredClone(project);
  const planned = planOfflinePrompt(OFFLINE_PRESETS[2].prompt, {project});
  assert.equal(planned.ok, true);
  assert.equal(planned.toolCalls[0].name, "scenarios.upsert_or_generate");

  const plan = await dryRunToolCalls(planned.toolCalls, {project});
  assert.deepEqual(project, snapshot, "input project must never be mutated");
  assert.equal(plan.gateStatus, "pass");
  assert.equal(plan.mutatedModel, false);
  assert.equal(plan.mutatedScenarios, true);
  assert.deepEqual(plan.stagedProject.model, snapshot.model);

  const created = plan.stagedProject.scenario_sets[0].scenarios.at(-1);
  assert.equal(created.altitude_m, 11000);
  assert.equal(created.ambient_mode, "isa_offset");
  assert.equal(created.isa_delta_c, 0);
  assert.equal(created.recovery_factor, 0.18);
  // P0-03: NEVER persist derived ambient_c / skin_c / solar_irradiance_w_m2 on saved scenario inputs!
  assert.equal("ambient_c" in created, false, "derived ambient_c must not be persisted for isa_offset");
  assert.equal("skin_c" in created, false, "derived skin_c must not be persisted");
  assert.equal("solar_irradiance_w_m2" in created, false, "derived solar_irradiance_w_m2 must not be persisted");
  // Derived values MUST come from resolveOperatingPoint and appear only in preview/diff!
  assert.equal(plan.derivedPoints.length, 1);
  const preview = plan.derivedPoints[0];
  assert.equal(preview.ambient_c, -56.5);
  // Lumped f enters directly without multiplying by 0.2: (-56.5 + 273.15)*(1 + 0.18*0.82^2) - 273.15
  const expectedSkin = (-56.5 + 273.15) * (1 + 0.18 * 0.82 * 0.82) - 273.15;
  assert.ok(Math.abs(preview.skin_c - expectedSkin) < 0.05, `preview.skin_c=${preview.skin_c}, expected=${expectedSkin}`);
  assert.ok(plan.patches[0].reason.includes("仅保存原始输入"));
  // Ensure toolBus.js delegates physics to scenarioPhysics.js and has zero duplicated tables.
  const toolBusSrc = readFileSync(join(agentDir, "toolBus.js"), "utf8");
  assert.equal(toolBusSrc.includes("HANDOFF_F_TABLE"), false, "toolBus must not duplicate HANDOFF_F_TABLE");
  assert.equal(toolBusSrc.includes("resolveOperatingPoint"), true, "toolBus must import resolveOperatingPoint");
});

test("preset 4: gross skin area 0.5 m² triggers hard_fail and blocks commit", async () => {
  const project = createAircraftFixture();
  const snapshot = structuredClone(project);
  const planned = planOfflinePrompt(OFFLINE_PRESETS[3].prompt, {project});
  assert.equal(planned.ok, true);

  const plan = await dryRunToolCalls(planned.toolCalls, {project});
  assert.deepEqual(project, snapshot, "input project must never be mutated");
  assert.equal(plan.gateStatus, "hard_fail");
  assert.ok(plan.warnings.some((w) => w.severity === "error" && w.message.includes("负")));

  // Confirm hard_fail cannot be committed by dry-run guard contract.
  let committed = false;
  const tryCommit = (candidate) => {
    if (candidate.gateStatus === "hard_fail") return false;
    committed = true;
    return true;
  };
  assert.equal(tryCommit(plan), false);
  assert.equal(committed, false);
});

test("preset 5: save and calculate passes with postCommitAction", async () => {
  const project = createAircraftFixture();
  const snapshot = structuredClone(project);
  const planned = planOfflinePrompt(OFFLINE_PRESETS[4].prompt, {project, designDirty: true});
  assert.equal(planned.ok, true);
  assert.equal(planned.toolCalls[0].name, "workbench.save_and_calculate");

  const plan = await dryRunToolCalls(planned.toolCalls, {project, designDirty: true});
  assert.deepEqual(project, snapshot);
  assert.equal(plan.gateStatus, "pass");
  assert.equal(plan.postCommitAction, "save_and_calculate");
});

test("natural language matching, fallback guidance, stringer recompute, and deriveOperatingPoint", async () => {
  const project = createAircraftFixture({frameCount: 10});

  const nlInsert = planOfflinePrompt("帮我插入 3 框", {project});
  assert.equal(nlInsert.ok, true);
  assert.equal(nlInsert.toolCalls[0].args.count, 3);

  const nlInsul = planOfflinePrompt("隔热层 40mm", {project});
  assert.equal(nlInsul.ok, true);
  assert.equal(nlInsul.toolCalls[0].args.patches[0].value, 0.04);

  const nlCase = planOfflinePrompt("10000m 马赫 0.78", {project});
  assert.equal(nlCase.ok, true);
  assert.equal(nlCase.toolCalls[0].args.scenario.altitude_m, 10000);
  assert.equal(nlCase.toolCalls[0].args.scenario.mach, 0.78);

  const unknown = planOfflinePrompt("明天天气怎么样", {project});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.suggestions.length, 5);

  // Recompute stringers restores stale length/crossings.
  project.model.segments[0].stringers[0].crossings = 1;
  project.model.segments[0].stringers[0].total_length_m = 1;
  const recomputed = recomputeSegmentStringers(project.model);
  assert.equal(recomputed.updatedCount, 2);
  assert.equal(recomputed.model.segments[0].stringers[0].crossings, 60);
  assert.equal(recomputed.model.segments[0].stringers[0].total_length_m, 27);

  // Direct TAS speed mode derivation.
  const tasDerived = deriveOperatingPoint({
    mode: "flight",
    altitude_m: 11000,
    ambient_mode: "isa_offset",
    isa_delta_c: 0,
    speed_mode: "tas_ms",
    speed_value: 242,
    recovery_factor_mode: "fixed",
    recovery_factor: 0.18,
  });
  assert.ok(tasDerived.mach > 0.75 && tasDerived.mach < 0.88);
  assert.ok(Math.abs(tasDerived.r_equiv - 0.9) < 1e-12);

  // Direct insertFramesShiftRenumber extension mode requires explicit positive spacing_m.
  const ext = insertFramesShiftRenumber(project.model, {
    after_index: 4,
    count: 2,
    mode: "insert_spacing",
    spacing_m: 0.5,
  });
  assert.equal(ext.summary.delta_length_m, 1.0);
  assert.equal(ext.model.frame_stations.length, 12);
});

test("P1-04: insert_frames strict count validation, split preserves length, extend rejects non-positive spacing", async () => {
  const project = createAircraftFixture({frameCount: 10});
  const totalLen = (m) => m.frame_stations.slice(0, -1).reduce((s, f) => s + (f.spacing_to_next_m ?? f.interpolated_spacing_m ?? 0), 0);
  const beforeLen = totalLen(project.model);

  // Reject float, string, zero, and >50 counts.
  for (const badCount of [1.5, "2", 0, -1, 51, NaN]) {
    assert.throws(() => insertFramesShiftRenumber(project.model, {after_index: 2, count: badCount}));
    const failed = await dryRunToolCalls(
      [{name: "aircraft.insert_frames", args: {after_index: 2, count: badCount}}],
      {project},
    );
    assert.equal(failed.gateStatus, "hard_fail");
  }

  // Split mode ALWAYS subdivides existing spacing so total length is unchanged even if spacing_m is provided.
  const split = insertFramesShiftRenumber(project.model, {
    after_index: 2,
    count: 3,
    mode: "split",
    spacing_m: 9.9,
  });
  assert.equal(split.summary.delta_length_m, 0);
  assert.ok(Math.abs(totalLen(split.model) - beforeLen) < 1e-12);
  assert.ok(Math.abs(split.model.frame_stations[2].spacing_to_next_m - 0.5 / 4) < 1e-12);

  // Extend mode rejects missing / zero / negative / string spacing_m.
  for (const badSpacing of [undefined, 0, -0.5, NaN, "0.5"]) {
    assert.throws(() => insertFramesShiftRenumber(project.model, {
      after_index: 2,
      count: 1,
      mode: "insert_spacing",
      spacing_m: badSpacing,
    }));
    const failed = await dryRunToolCalls(
      [{name: "aircraft.insert_frames", args: {after_index: 2, count: 1, mode: "insert_spacing", spacing_m: badSpacing}}],
      {project},
    );
    assert.equal(failed.gateStatus, "hard_fail");
  }
});

test("P1-10: scenario validation hard_fails on f=3, targets activeScenarioSetId, and isolates equipment_bay", async () => {
  const project = createAircraftFixture();
  project.scenario_sets.push({id: "pack-secondary", name: "备选工况包", scenarios: []});

  // Invalid recovery_factor f = 3 must hard_fail even when mutatedModel === false.
  const badPlan = await dryRunToolCalls(
    [
      {
        name: "scenarios.upsert_or_generate",
        args: {
          scenario: {
            label: "非法恢复因子",
            mode: "flight",
            altitude_m: 8000,
            ambient_mode: "isa_offset",
            isa_delta_c: 0,
            speed_mode: "mach",
            speed_value: 0.78,
            recovery_factor_mode: "fixed",
            recovery_factor: 3,
          },
        },
      },
    ],
    {project, activeScenarioSetId: "pack-secondary", baseTxId: "tx-base-1", sessionKey: "sess-a"},
  );
  assert.equal(badPlan.mutatedModel, false);
  assert.equal(badPlan.mutatedScenarios, true);
  assert.equal(badPlan.gateStatus, "hard_fail");
  assert.ok(badPlan.warnings.some((w) => w.severity === "error" && w.path.includes("recovery_factor")));
  assert.equal(badPlan.baseTxId, "tx-base-1");
  assert.equal(badPlan.sessionKey, "sess-a");
  assert.equal(badPlan.targetScenarioSetId, "pack-secondary");

  // Valid upsert targets activeScenarioSetId (pack-secondary), NOT blindly scenario_sets[0].
  const goodPlan = await dryRunToolCalls(
    [
      {
        name: "scenarios.upsert_or_generate",
        args: {
          scenario: {
            label: "备选包巡航",
            mode: "flight",
            altitude_m: 9000,
            ambient_mode: "isa_offset",
            isa_delta_c: 0,
            speed_mode: "mach",
            speed_value: 0.75,
            recovery_factor_mode: "fixed",
            recovery_factor: 0.18,
          },
        },
      },
    ],
    {project, activeScenarioSetId: "pack-secondary"},
  );
  assert.equal(goodPlan.gateStatus, "pass");
  assert.equal(goodPlan.stagedProject.scenario_sets[0].scenarios.length, 1, "pack-main must remain untouched");
  assert.equal(goodPlan.stagedProject.scenario_sets[1].scenarios.length, 1, "pack-secondary must receive new scenario");

  // Domain isolation: equipment_bay blocks cabin tools and planner emits zero cabin suggestions.
  const equipPlanned = planOfflinePrompt("在 15 框后顺延插入 2 框并等分间距", {project, domainId: "equipment_bay"});
  assert.equal(equipPlanned.ok, false);
  assert.equal(equipPlanned.toolCalls.length, 0);
  assert.deepEqual(equipPlanned.suggestions, []);
  assert.ok(equipPlanned.message.includes("当前领域暂无专用 AI 变更工具"));

  const equipBlocked = await dryRunToolCalls(
    [{name: "aircraft.insert_frames", args: {after_index: 2, count: 1}}],
    {project, domainId: "equipment_bay"},
  );
  assert.equal(equipBlocked.gateStatus, "hard_fail");
  assert.ok(equipBlocked.warnings.some((w) => w.message.includes("当前领域暂无专用 AI 变更工具")));
});

test("SSR render verifies ChangePlanCard gate button semantics and AgentDock micro-bar", async () => {
  const server = await createServer({
    root: frontendRoot,
    configFile: false,
    logLevel: "error",
    resolve: {alias: {"@": resolve(frontendRoot, "src")}},
    optimizeDeps: {noDiscovery: true, include: []},
    server: {middlewareMode: true, watch: null, hmr: false, ws: false},
  });
  try {
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const {ChangePlanCard} = await server.ssrLoadModule("/src/workbench/agent/ChangePlanCard.jsx");
    const {AgentDock} = await server.ssrLoadModule("/src/workbench/agent/AgentDock.jsx");

    const project = createAircraftFixture();
    const passPlan = await dryRunToolCalls(
      planOfflinePrompt(OFFLINE_PRESETS[0].prompt, {project}).toolCalls,
      {project},
    );
    const warnPlan = await dryRunToolCalls(
      planOfflinePrompt(OFFLINE_PRESETS[1].prompt, {project}).toolCalls,
      {project},
    );
    const failPlan = await dryRunToolCalls(
      planOfflinePrompt(OFFLINE_PRESETS[3].prompt, {project}).toolCalls,
      {project},
    );

    const passHtml = renderToStaticMarkup(React.createElement(ChangePlanCard, {plan: passPlan}));
    assert.ok(passHtml.includes("确认应用"));
    assert.ok(passHtml.includes("校验通过"));
    assert.ok(!passHtml.includes("门禁通过"));
    assert.ok(!passHtml.includes("UUID"));
    assert.ok(!passHtml.includes("Dry-Run"));
    assert.ok(!passHtml.includes("model.frame_stations."), "technical paths must be collapsed by default");
    assert.ok(passHtml.includes('data-gate="pass"'));

    const warnHtml = renderToStaticMarkup(React.createElement(ChangePlanCard, {plan: warnPlan}));
    assert.ok(warnHtml.includes("仍要应用"));
    assert.ok(warnHtml.includes('data-gate="soft_warn"'));

    const failHtml = renderToStaticMarkup(React.createElement(ChangePlanCard, {plan: failPlan}));
    assert.ok(failHtml.includes("定位冲突"));
    assert.ok(failHtml.includes('data-gate="hard_fail"'));
    assert.match(failHtml, /data-testid="change-plan-confirm"[^>]*disabled=""/);

    const dockHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AgentDock, {
          project,
          activeCaseId: "case-ground",
          designDirty: true,
          calcStale: true,
        }),
      ),
    );
    assert.ok(dockHtml.includes("测试支线机"));
    assert.ok(!dockHtml.includes("测试支线机 v3"), "AgentDock micro-bar should not expose internal vN revision tags");
    assert.ok(dockHtml.includes("地面 15 °C"));
    assert.ok(dockHtml.includes('data-testid="agent-dirty-dot"'));
    assert.ok(dockHtml.includes('data-testid="agent-stale-dot"'));
    assert.ok(dockHtml.includes("离线"));

    // P0-04: stale refresh notice renders visibly on pending ChangePlanCard.
    const staleHtml = renderToStaticMarkup(
      React.createElement(ChangePlanCard, {
        plan: {...passPlan, staleNotice: "工程在提案生成后已发生变更，已基于当前最新状态重新生成预览，请再次确认"},
      }),
    );
    assert.ok(staleHtml.includes('data-testid="change-plan-stale-notice"'));
    assert.ok(staleHtml.includes("重新生成预览"));

    // P1-11: save_and_calculate (non-undoable) and non-top-of-stack applied card disable Undo honestly.
    const saveCalcPlan = {
      ...passPlan,
      state: "applied",
      appliedTxId: null,
      postCommitAction: "save_and_calculate",
    };
    const saveCalcHtml = renderToStaticMarkup(
      React.createElement(ChangePlanCard, {plan: saveCalcPlan, canUndo: false, onUndo: () => {}}),
    );
    assert.ok(saveCalcHtml.includes("已执行保存计算"));
    assert.match(saveCalcHtml, /data-testid="change-plan-undo"[^>]*disabled=""/);

    const buriedHtml = renderToStaticMarkup(
      React.createElement(ChangePlanCard, {
        plan: {...passPlan, state: "applied", appliedTxId: "tx-old-123"},
        canUndo: false,
        undoHint: "后续已有新编辑，请用顶栏撤回",
        onUndo: () => {},
      }),
    );
    assert.ok(buriedHtml.includes("后续已有新编辑，请用顶栏撤回"));
    assert.match(buriedHtml, /data-testid="change-plan-undo"[^>]*disabled=""/);

    // P1-10: equipment_bay AgentDock renders zero cabin preset chips or terminology.
    const equipDockHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AgentDock, {
          project,
          domainId: "equipment_bay",
          activeCaseId: "case-ground",
        }),
      ),
    );
    assert.ok(equipDockHtml.includes("当前领域暂无专用 AI 变更工具"));
    assert.equal(equipDockHtml.includes("插框"), false);
    assert.equal(equipDockHtml.includes("隔热层"), false);
    assert.equal(equipDockHtml.includes("11000 m"), false);
  } finally {
    await server.close();
  }
});

test("static security and design-system scan: zero innerHTML, zero raw controls, zero hex, zero browser storage", () => {
  const files = readdirSync(agentDir).filter((name) => !name.endsWith(".test.mjs"));
  const hexPattern = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
  const rawControlPattern = /<(?:button|input|select|textarea|table)(?=[\s>/])/g;
  const storagePattern = /\b(?:localStorage|sessionStorage)\b/g;
  const htmlSinkPattern = /\b(?:innerHTML|outerHTML|dangerouslySetInnerHTML)\b/g;

  for (const name of files) {
    const content = readFileSync(join(agentDir, name), "utf8");
    const stripped = content
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

    assert.equal(stripped.match(htmlSinkPattern), null, `forbidden HTML sink in ${name}`);
    assert.equal(stripped.match(storagePattern), null, `forbidden browser storage usage in ${name}`);
    assert.equal(stripped.match(hexPattern), null, `hardcoded hex color found in ${name}`);
    if (name.endsWith(".jsx")) {
      assert.equal(stripped.match(rawControlPattern), null, `raw HTML control found in ${name}`);
    }
    if (name.endsWith(".css")) {
      assert.equal(
        stripped.match(/--(?:wb|ds)-[a-z0-9-]+\s*:/g),
        null,
        `CSS must not declare --wb-* or --ds-* custom properties in ${name}`,
      );
    }
  }
});

test("R2-05/R2-12/R2-19: partial legacy update preserves ambient_c, generic scenario_sets patch is gated, and failed save_and_calculate stays pending", async () => {
  const project = createAircraftFixture();
  project.scenario_sets[0].scenarios.push({
    id: "legacy-cold",
    label: "历史低温",
    mode: "flight",
    weather: "Cold",
    altitude_m: 6000,
    ambient_c: -20,
    cabin_c: 24,
    mach: 0.6,
    cold: true,
  });

  // R2-05: partial cabin_c update must NOT drop legacy ambient_c
  const partialPlan = await dryRunToolCalls(
    [{name: "scenarios.upsert_or_generate", args: {mode: "upsert", scenario: {id: "legacy-cold", cabin_c: 22}}}],
    {project, baseTxId: "tx-1", sessionKey: "sess-1"},
  );
  assert.equal(partialPlan.gateStatus, "pass");
  const updatedLegacy = partialPlan.stagedProject.scenario_sets[0].scenarios.find((s) => s.id === "legacy-cold");
  assert.equal(updatedLegacy.cabin_c, 22);
  assert.equal(updatedLegacy.ambient_c, -20);
  assert.notEqual(updatedLegacy.ambient_mode, "isa_offset");

  // R2-12: whole scenario_sets replacement via project.patch must trigger scenario validation and catch invalid/non-array scenarios
  const badPatchPlan = await dryRunToolCalls(
    [{
      name: "aircraft.patch_fields",
      args: {
        patches: [
          {path: "model.thermal_defaults.insulation_thickness_m", value: 0.06},
          {path: "scenario_sets", value: [{id: "broken", name: "Broken", scenarios: "not-an-array"}]},
        ],
      },
    }],
    {project, baseTxId: "tx-1", sessionKey: "sess-1"},
  );
  assert.equal(badPatchPlan.mutatedScenarios, true);
  assert.equal(badPatchPlan.gateStatus, "hard_fail");

  const badRfPatchPlan = await dryRunToolCalls(
    [{
      name: "aircraft.patch_fields",
      args: {
        patches: [
          {
            path: "scenario_sets",
            value: [{
              id: "pack-x",
              name: "Bad RF",
              scenarios: [{id: "bad-f", mode: "flight", altitude_m: 8000, mach: 0.78, ambient_c: -37, cabin_c: 24, cold: false, recovery_factor_mode: "fixed", recovery_factor: 3.5}],
            }],
          },
        ],
      },
    }],
    {project, baseTxId: "tx-1", sessionKey: "sess-1"},
  );
  assert.equal(badRfPatchPlan.gateStatus, "hard_fail");

  // R2-19: executeAgentPlanApply awaits onSaveAndCalculate and refuses marking applied on failure
  const savePlan = await dryRunToolCalls(
    [{name: "workbench.save_and_calculate", args: {}}],
    {project, baseTxId: "tx-1", sessionKey: "sess-1"},
  );
  const patches = [];
  await executeAgentPlanApply(savePlan, {
    baseTxId: "tx-1",
    sessionKey: "sess-1",
    busy: false,
    planning: false,
    nextTxId: () => "tx-new",
    onRefreshStale: async () => {},
    onCommitProject: () => ({ok: true}),
    onSaveAndCalculate: async () => ({ok: false, reason: "校验阻断：存在未闭环错误"}),
    onUpdatePlanState: (_id, patch) => patches.push(patch),
    onSetPlanning: () => {},
  });
  assert.equal(patches.some((p) => p.state === "applied"), false, "failed save_and_calculate must not mark plan applied");
  assert.equal(patches.some((p) => String(p.errorMessage || p.undoHint || p.applyError || "").includes("校验阻断")), true);
});

test("R3 P1-04 & P1-05: reject empty scenario_sets/scenarios and prevent duplicate commit on compound save retry", async () => {
  const project = createAircraftFixture({frameCount: 10});

  // P1-04: empty scenario_sets [] must hard_fail
  const emptySetsPlan = await dryRunToolCalls(
    [{name: "aircraft.patch_fields", args: {patches: [{path: "scenario_sets", value: []}]}}],
    {project, baseTxId: "tx-base", sessionKey: "sess-r3"},
  );
  assert.equal(emptySetsPlan.gateStatus, "hard_fail");
  assert.ok(emptySetsPlan.warnings.some((w) => w.severity === "error" && w.path === "scenario_sets"));

  // P1-04: scenario pack with empty scenarios [] must hard_fail (both wholesale and targeted)
  const emptyPackWhole = await dryRunToolCalls(
    [{name: "aircraft.patch_fields", args: {patches: [{path: "scenario_sets", value: [{id: "p1", name: "空包", scenarios: []}]}]}}],
    {project, baseTxId: "tx-base", sessionKey: "sess-r3"},
  );
  assert.equal(emptyPackWhole.gateStatus, "hard_fail");
  assert.ok(emptyPackWhole.warnings.some((w) => w.severity === "error" && w.path === "scenario_sets.0.scenarios"));

  const emptyPackTargeted = await dryRunToolCalls(
    [{name: "aircraft.patch_fields", args: {patches: [{path: "scenario_sets.0.scenarios", value: []}]}}],
    {project, baseTxId: "tx-base", sessionKey: "sess-r3"},
  );
  assert.equal(emptyPackTargeted.gateStatus, "hard_fail");
  assert.ok(emptyPackTargeted.warnings.some((w) => w.severity === "error" && w.path === "scenario_sets.0.scenarios"));

  // P1-05: compound plan (insert_frames + save_and_calculate) commits ONCE even when save_and_calculate fails and user retries.
  let compoundPlan = await dryRunToolCalls(
    [
      {name: "aircraft.insert_frames", args: {after_index: 2, count: 1, mode: "split"}},
      {name: "workbench.save_and_calculate", args: {}},
    ],
    {project, baseTxId: "tx-base", sessionKey: "sess-r3"},
  );
  assert.equal(compoundPlan.gateStatus, "pass");

  let commitCalls = 0;
  let staleRefreshCalls = 0;
  let saveCalls = 0;
  let liveTxId = "tx-base";
  const saveArgsSeen = [];

  const updatePlan = (_id, patch) => {
    compoundPlan = {...compoundPlan, ...patch};
  };

  // First click: commit succeeds (liveTxId -> tx-committed-1), save fails.
  const firstRes = await executeAgentPlanApply(compoundPlan, {
    baseTxId: liveTxId,
    sessionKey: "sess-r3",
    nextTxId: () => "tx-committed-1",
    onRefreshStale: async () => {
      staleRefreshCalls += 1;
    },
    onCommitProject: () => {
      commitCalls += 1;
      liveTxId = "tx-committed-1";
      return {ok: true};
    },
    onSaveAndCalculate: async (projArg, meta) => {
      saveCalls += 1;
      saveArgsSeen.push({projArg, meta});
      return {ok: false, reason: "远端保存临时失败"};
    },
    onUpdatePlanState: updatePlan,
    onSetPlanning: () => {},
  });

  assert.equal(firstRes.ok, false);
  assert.equal(firstRes.status, "save_failed");
  assert.equal(commitCalls, 1);
  assert.equal(saveCalls, 1);
  assert.equal(compoundPlan.state, "pending");
  assert.equal(compoundPlan.changesCommitted, true);
  assert.equal(compoundPlan.appliedTxId, "tx-committed-1");

  // Second click (retry): liveTxId is now tx-committed-1 (!== baseTxId).
  // Must NOT call onRefreshStale or onCommitProject again; must ONLY retry onSaveAndCalculate with null project.
  const retryRes = await executeAgentPlanApply(compoundPlan, {
    baseTxId: liveTxId,
    sessionKey: "sess-r3",
    nextTxId: () => "tx-should-not-be-used",
    onRefreshStale: async () => {
      staleRefreshCalls += 1;
    },
    onCommitProject: () => {
      commitCalls += 1;
      return {ok: true};
    },
    onSaveAndCalculate: async (projArg, meta) => {
      saveCalls += 1;
      saveArgsSeen.push({projArg, meta});
      return {ok: true};
    },
    onUpdatePlanState: updatePlan,
    onSetPlanning: () => {},
  });

  assert.equal(retryRes.ok, true);
  assert.equal(retryRes.status, "applied");
  assert.equal(retryRes.txId, "tx-committed-1");
  assert.equal(commitCalls, 1, "onCommitProject MUST NOT be called a second time on retry");
  assert.equal(staleRefreshCalls, 0, "onRefreshStale MUST NOT replay committed non-idempotent edits");
  assert.equal(saveCalls, 2);
  assert.equal(saveArgsSeen[1].projArg, null);
  assert.equal(saveArgsSeen[1].meta.changesCommitted, true);
  assert.equal(compoundPlan.state, "applied");

  // R4 P1: if the user globally undoes (Ctrl+Z / top bar) a committed compound plan while pending retry,
  // clicking retry MUST NOT call onSaveAndCalculate or mark applied; it must refresh stale preview instead.
  let undonePlan = await dryRunToolCalls(
    [
      {name: "aircraft.insert_frames", args: {after_index: 2, count: 1, mode: "split"}},
      {name: "workbench.save_and_calculate", args: {}},
    ],
    {project, baseTxId: "tx-base", sessionKey: "sess-r4"},
  );
  let undoneSaveCalls = 0;
  let undoneRefreshCalls = 0;
  let activeTxs = new Set(["tx-base"]);
  const updateUndone = (_id, patch) => {
    undonePlan = {...undonePlan, ...patch};
  };
  await executeAgentPlanApply(undonePlan, {
    baseTxId: "tx-base",
    sessionKey: "sess-r4",
    nextTxId: () => "tx-r4-1",
    isTxCommitted: (id) => activeTxs.has(id),
    onRefreshStale: async () => {
      undoneRefreshCalls += 1;
    },
    onCommitProject: () => {
      activeTxs.add("tx-r4-1");
      return {ok: true};
    },
    onSaveAndCalculate: async () => {
      undoneSaveCalls += 1;
      return {ok: false, reason: "保存失败"};
    },
    onUpdatePlanState: updateUndone,
    onSetPlanning: () => {},
  });
  assert.equal(undonePlan.changesCommitted, true);
  assert.equal(undonePlan.appliedTxId, "tx-r4-1");

  // Simulate global Undo (Ctrl+Z) removing tx-r4-1 from committed chain.
  activeTxs.delete("tx-r4-1");
  const afterUndoRes = await executeAgentPlanApply(undonePlan, {
    baseTxId: "tx-base",
    sessionKey: "sess-r4",
    isTxCommitted: (id) => activeTxs.has(id),
    onRefreshStale: async () => {
      undoneRefreshCalls += 1;
    },
    onCommitProject: () => ({ok: true}),
    onSaveAndCalculate: async () => {
      undoneSaveCalls += 1;
      return {ok: true};
    },
    onUpdatePlanState: updateUndone,
    onSetPlanning: () => {},
  });
  assert.equal(afterUndoRes.ok, false);
  assert.equal(afterUndoRes.status, "stale");
  assert.equal(undoneSaveCalls, 1, "must NOT run save_and_calculate on an undone draft");
  assert.equal(undoneRefreshCalls, 1, "must refresh stale preview after global Undo");
  assert.equal(undonePlan.state, "pending");
  assert.equal(undonePlan.changesCommitted, false);
  assert.equal(undonePlan.appliedTxId, null);
});

test("R5 P1-01/02/03: real historyReducer synchronous commit, mark_saved alias identity, and UI undo stale-refresh", async () => {
  const {createHistoryState, historyReducer, isTxCommitted} = await import("../state/workbenchHistory.js");
  const project = createAircraftFixture({frameCount: 10});
  let historyRef = createHistoryState({project, scenarioSetId: "pack-main", txId: "tx-init-r5"});

  // Synchronous dispatchHistory matching workflow.jsx (updates historyRef immediately during batched React tick)
  const dispatchHistory = (action) => {
    historyRef = historyReducer(historyRef, action);
    return historyRef;
  };

  // 1) P1-01 + P1-03: compound plan commits synchronously -> save succeeds (mark_saved mints tx-save-*) -> calc fails -> retry succeeds with 0 duplicate commits!
  let planA = await dryRunToolCalls(
    [
      {name: "aircraft.insert_frames", args: {after_index: 2, count: 1, mode: "split"}},
      {name: "workbench.save_and_calculate", args: {}},
    ],
    {project: historyRef.present.project, baseTxId: historyRef.present.txId, sessionKey: "sess-r5"},
  );
  let commitCountA = 0;
  let saveCountA = 0;
  let calcAttempt = 0;
  const updateA = (_id, patch) => {
    planA = {...planA, ...patch};
  };

  const firstRun = await executeAgentPlanApply(planA, {
    baseTxId: historyRef.present.txId,
    sessionKey: "sess-r5",
    nextTxId: () => "tx-r5-edit-1",
    isTxCommitted: (id) => isTxCommitted(historyRef, id),
    onRefreshStale: async () => {
      throw new Error("should not refresh stale on first run");
    },
    onCommitProject: (nextProj, meta) => {
      commitCountA += 1;
      dispatchHistory({type: "push", domain: "agent_batch", project: nextProj, txId: meta.txId});
      return {ok: true, txId: meta.txId};
    },
    onSaveAndCalculate: async (nextProj, meta) => {
      // Exact checkPlanFreshness check from workflow.jsx in the SAME tick before React re-renders:
      assert.equal(isTxCommitted(historyRef, meta.txId), true, "same-tick historyRef must already contain committed txId (P1-01)");
      saveCountA += 1;
      calcAttempt += 1;
      if (calcAttempt === 1) {
        // Save succeeds (advances present.txId to tx-save-*), then calculation fails.
        const savedProj = {...(nextProj || historyRef.present.project), model: {...(nextProj || historyRef.present.project).model, revision: 2}};
        dispatchHistory({type: "mark_saved", project: savedProj, savedRevision: 2});
        return {ok: false, reason: "计算服务暂时超时"};
      }
      return {ok: true};
    },
    onUpdatePlanState: updateA,
    onSetPlanning: () => {},
  });

  assert.equal(firstRun.ok, false);
  assert.equal(firstRun.status, "save_failed");
  assert.equal(commitCountA, 1);
  assert.equal(saveCountA, 1);
  assert.notEqual(historyRef.present.txId, "tx-r5-edit-1", "mark_saved must still advance present.txId");
  assert.equal(isTxCommitted(historyRef, "tx-r5-edit-1"), true, "original edit txId must survive mark_saved via aliasTxIds (P1-03)");

  // Retry after save succeeded & calc failed: must NOT re-commit or refresh stale, must only retry save/calculate!
  const retryRun = await executeAgentPlanApply(planA, {
    baseTxId: historyRef.present.txId,
    sessionKey: "sess-r5",
    isTxCommitted: (id) => isTxCommitted(historyRef, id),
    onRefreshStale: async () => {
      throw new Error("must not misclassify saved edit as undone");
    },
    onCommitProject: () => {
      commitCountA += 1;
      return {ok: true};
    },
    onSaveAndCalculate: async (nextProj, meta) => {
      assert.equal(nextProj, null);
      assert.equal(isTxCommitted(historyRef, meta.txId), true);
      saveCountA += 1;
      return {ok: true};
    },
    onUpdatePlanState: updateA,
    onSetPlanning: () => {},
  });
  assert.equal(retryRun.ok, true);
  assert.equal(retryRun.status, "applied");
  assert.equal(commitCountA, 1, "must never replay non-idempotent frame insert");
  assert.equal(saveCountA, 2);

  // 2) P1-02: global Undo back to exact original baseTxId must NOT strip plan.changesCommitted/appliedTxId;
  // ChangePlanCard renders txUndone notice & clicking confirm invokes stale refresh with 0 recommits!
  const baseTxB = historyRef.present.txId;
  let planB = await dryRunToolCalls(
    [
      {name: "aircraft.insert_frames", args: {after_index: 2, count: 1, mode: "split"}},
      {name: "workbench.save_and_calculate", args: {}},
    ],
    {project: historyRef.present.project, baseTxId: baseTxB, sessionKey: "sess-r5"},
  );
  let commitCountB = 0;
  let refreshCountB = 0;
  const updateB = (_id, patch) => {
    planB = {...planB, ...patch};
  };
  await executeAgentPlanApply(planB, {
    baseTxId: baseTxB,
    sessionKey: "sess-r5",
    nextTxId: () => "tx-r5-edit-2",
    isTxCommitted: (id) => isTxCommitted(historyRef, id),
    onRefreshStale: async () => {
      refreshCountB += 1;
    },
    onCommitProject: (nextProj, meta) => {
      commitCountB += 1;
      dispatchHistory({type: "push", domain: "agent_batch", project: nextProj, txId: meta.txId});
      return {ok: true, txId: meta.txId};
    },
    onSaveAndCalculate: async () => ({ok: false, reason: "保存失败"}),
    onUpdatePlanState: updateB,
    onSetPlanning: () => {},
  });
  assert.equal(commitCountB, 1);

  // Global Ctrl+Z restores historyRef.present.txId === baseTxB!
  dispatchHistory({type: "undo"});
  assert.equal(historyRef.present.txId, baseTxB);
  assert.equal(isTxCommitted(historyRef, "tx-r5-edit-2"), false);

  // Render ChangePlanCard with raw planB + txUndone=true (matching AgentDock render) and verify UI wording
  const server = await createServer({
    root: frontendRoot,
    configFile: false,
    logLevel: "error",
    resolve: {alias: {"@": resolve(frontendRoot, "src")}},
    optimizeDeps: {noDiscovery: true, include: []},
    server: {middlewareMode: true, watch: null, hmr: false, ws: false},
  });
  try {
    const {ChangePlanCard} = await server.ssrLoadModule("/src/workbench/agent/ChangePlanCard.jsx");
    const undoneHtml = renderToStaticMarkup(
      React.createElement(ChangePlanCard, {plan: planB, txUndone: true, canUndo: false, onUndo: () => {}}),
    );
    assert.ok(undoneHtml.includes("重新预览"));
    assert.ok(undoneHtml.includes("原草稿变更已被撤销"));
    assert.equal(undoneHtml.includes("撤销草稿"), false);
  } finally {
    await server.close();
  }

  // Clicking the card passes raw planB (NOT a stripped copy!) to executeAgentPlanApply -> 0 recommits, 1 refresh!
  const clickAfterUndo = await executeAgentPlanApply(planB, {
    baseTxId: historyRef.present.txId,
    sessionKey: "sess-r5",
    isTxCommitted: (id) => isTxCommitted(historyRef, id),
    onRefreshStale: async () => {
      refreshCountB += 1;
    },
    onCommitProject: () => {
      commitCountB += 1;
      return {ok: true};
    },
    onSaveAndCalculate: async () => ({ok: true}),
    onUpdatePlanState: updateB,
    onSetPlanning: () => {},
  });
  assert.equal(clickAfterUndo.ok, false);
  assert.equal(clickAfterUndo.status, "stale");
  assert.equal(commitCountB, 1, "clicking card after global Undo must NOT silently re-commit");
  assert.equal(refreshCountB, 1, "clicking card after global Undo must refresh preview");
});

test("Astra P0-02, P1-09 & P1-10: non-vnext safe hard_fail, patch allowlist/bounds, and superseded manual-edit retry guard", async () => {
  const {canUndoTx, createHistoryState, historyReducer, isCurrentTx, isTxCommitted} = await import(
    "../state/workbenchHistory.js"
  );

  // P0-02: Legacy v2 handoff & native v3 presets never throw unhandled errors in planner or dryRunToolCalls.
  const legacyV2 = {
    schema_version: 2,
    domain_id: "thermal_cabin",
    aircraft: {name: "Legacy V2", frame_range: {first: 4, last: 26}},
    scenario_sets: [{id: "s1", name: "基准", scenarios: [{id: "c1", label: "地面", mode: "ground", altitude_m: 0, ambient_c: 15, cabin_c: 24}]}],
    workflow: {id: "wf-v2", nodes: [], edges: []},
  };
  const nativeV3 = {
    schema_version: 3,
    domain_id: "thermal_cabin",
    model: {id: "supersonic-demo", name: "超声速验证机", frames: [], segments: [], zones: []},
    scenario_sets: [{id: "s1", name: "基准", scenarios: [{id: "c1", label: "高空", mode: "flight", altitude_m: 11000, mach: 0.82, cabin_c: 24}]}],
    workflow: {id: "wf-v3", nodes: [], edges: []},
  };

  for (const nonVNext of [legacyV2, nativeV3]) {
    const blockedPlan = planOfflinePrompt("将全机默认隔热层加厚至 65 mm", {project: nonVNext, domainId: "thermal_cabin"});
    assert.equal(blockedPlan.ok, false);
    assert.equal(blockedPlan.requiresDerive, true);
    assert.equal(blockedPlan.toolCalls.length, 0);

    // Scenario-only preset remains allowed on non-vNext baselines.
    const scenarioPlan = planOfflinePrompt(OFFLINE_PRESETS[2].prompt, {project: nonVNext, domainId: "thermal_cabin", activeScenarioSetId: "s1"});
    assert.equal(scenarioPlan.ok, true);
    assert.equal(scenarioPlan.toolCalls[0].name, "scenarios.upsert_or_generate");

    // Direct Tool Bus call targeting vNext model MUST return clean hard_fail instead of throwing.
    const directRes = await dryRunToolCalls(
      [{name: "aircraft.patch_fields", args: {patches: [{path: "model.thermal_defaults.insulation_thickness_m", value: 0.065}]}}],
      {project: nonVNext, domainId: "thermal_cabin", baseTxId: "tx-1", sessionKey: "sess-v2"},
    );
    assert.equal(directRes.gateStatus, "hard_fail");
    assert.ok(directRes.warnings.some((w) => w.severity === "error" && w.message.includes("解锁分舱自由编辑")));
  }

  // P1-09: aircraft.patch_fields rejects unauthorized roots (workflow.*), prototype keys, and out-of-bounds array paths.
  const vnext = createAircraftFixture({frameCount: 10});
  const frozenWorkflow = structuredClone(vnext.workflow);
  const sneakyBatch = await dryRunToolCalls(
    [{
      name: "aircraft.patch_fields",
      args: {
        patches: [
          {path: "model.thermal_defaults.insulation_thickness_m", value: 0.04},
          {path: "workflow.options.switches.wall", value: false},
        ],
      },
    }],
    {project: vnext, baseTxId: "tx-1", sessionKey: "sess-p109"},
  );
  assert.equal(sneakyBatch.gateStatus, "hard_fail");
  assert.deepEqual(sneakyBatch.stagedProject.workflow, frozenWorkflow, "unauthorized workflow field must not be mutated");

  const protoAttack = await dryRunToolCalls(
    [{name: "aircraft.patch_fields", args: {patches: [{path: "model.__proto__.polluted", value: true}]}}],
    {project: vnext, baseTxId: "tx-1", sessionKey: "sess-p109"},
  );
  assert.equal(protoAttack.gateStatus, "hard_fail");

  const oobArray = await dryRunToolCalls(
    [{name: "aircraft.patch_fields", args: {patches: [{path: "model.segments.99.skin_area.value_m2", value: 12}]}}],
    {project: vnext, baseTxId: "tx-1", sessionKey: "sess-p109"},
  );
  assert.equal(oobArray.gateStatus, "hard_fail");

  // P1-10: Compound plan commits A -> save fails -> manual edit B lands on top -> retry MUST NOT save B!
  let hist = createHistoryState({project: vnext, scenarioSetId: "pack-main", txId: "tx-init"});
  const dispatch = (action) => { hist = historyReducer(hist, action); };
  let plan = await dryRunToolCalls(
    [
      {name: "aircraft.insert_frames", args: {after_index: 2, count: 1, mode: "split"}},
      {name: "workbench.save_and_calculate", args: {}},
    ],
    {project: hist.present.project, baseTxId: hist.present.txId, sessionKey: "sess-p110"},
  );
  let saveCalls = 0;
  let refreshCalls = 0;
  const updatePlan = (_id, patch) => { plan = {...plan, ...patch}; };

  await executeAgentPlanApply(plan, {
    baseTxId: hist.present.txId,
    sessionKey: "sess-p110",
    nextTxId: () => "tx-A",
    isTxCommitted: (id) => isTxCommitted(hist, id),
    isCurrentTx: (id) => isCurrentTx(hist, id),
    onRefreshStale: async () => { refreshCalls += 1; },
    onCommitProject: (nextProj, meta) => {
      dispatch({type: "push", domain: "agent_batch", project: nextProj, txId: meta.txId});
      return {ok: true, txId: meta.txId};
    },
    onSaveAndCalculate: async () => {
      saveCalls += 1;
      return {ok: false, reason: "暂存失败"};
    },
    onUpdatePlanState: updatePlan,
    onSetPlanning: () => {},
  });
  assert.equal(plan.changesCommitted, true);
  assert.equal(plan.appliedTxId, "tx-A");
  assert.equal(isCurrentTx(hist, "tx-A"), true);

  // Manual edit B lands on top of tx-A (tx-A is still in past, so isTxCommitted=true, but isCurrentTx=false!).
  dispatch({
    type: "push",
    domain: "aircraft",
    txId: "tx-B",
    project: {...hist.present.project, model: {...hist.present.project.model, name: "Manual Edit B"}},
  });
  assert.equal(isTxCommitted(hist, "tx-A"), true);
  assert.equal(isCurrentTx(hist, "tx-A"), false);

  const retryAfterManual = await executeAgentPlanApply(plan, {
    baseTxId: hist.present.txId,
    sessionKey: "sess-p110",
    isTxCommitted: (id) => isTxCommitted(hist, id),
    isCurrentTx: (id) => isCurrentTx(hist, id),
    onRefreshStale: async () => { refreshCalls += 1; },
    onCommitProject: () => ({ok: true}),
    onSaveAndCalculate: async () => {
      saveCalls += 1;
      return {ok: true};
    },
    onUpdatePlanState: updatePlan,
    onSetPlanning: () => {},
  });
  assert.equal(retryAfterManual.ok, false);
  assert.equal(retryAfterManual.status, "stale");
  assert.equal(saveCalls, 1, "must NOT silently save subsequent manual edit B");
  assert.equal(refreshCalls, 1, "must trigger stale preview refresh");

  // P1-10: canUndoTx also recognizes mark_saved alias when tx-B is saved at top of history stack.
  dispatch({type: "mark_saved", project: hist.present.project, savedRevision: 4});
  assert.equal(isCurrentTx(hist, "tx-B"), true);
  assert.equal(canUndoTx(hist, "tx-B"), true);
});
