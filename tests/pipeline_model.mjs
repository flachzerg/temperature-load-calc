/** Verify the linear projection and single-revision edits against the actual Python registry. */
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {calculationInput, catalogFor, removeSteps} from "../frontend/src/workflow/graph.js";
import {
  PARAMETER_CATEGORIES, blueprintPartsForGroup, blueprintPartsForNode, branchOptions, categoryForGroup, categoryForModule,
  insertBranch, moduleContributions, moduleForNode, nodeForBlueprintPart, projectModules, strategyFields,
  strategySlotsForModule, withStrategy,
} from "../frontend/src/workflow/pipelineModel.js";

const data = JSON.parse(execFileSync("uv", ["run", "--no-sync", "python", "-m", "temperature_load", "workflow", "list"],
  {cwd: new URL("../", import.meta.url), encoding: "utf8", maxBuffer: 8 * 1024 * 1024}));
const catalog = catalogFor(data.node_catalog);
const draft = data.presets[0].workflow;
const initial = structuredClone(draft);
const stages = projectModules(draft, catalog);
assert.deepEqual(stages.map(s => s.modules.length), [1, 1, 4, 1]);
const modules = stages.flatMap(s => s.modules);
assert.deepEqual(modules.flatMap(m => m.nodeIds).sort(), draft.nodes.map(n => n.id).sort());
assert.equal(PARAMETER_CATEGORIES.length, 5);
assert.deepEqual(PARAMETER_CATEGORIES.flatMap(c => c.groups).sort(), data.parameter_catalog.groups.map(g => g.id).sort());
for (const group of data.parameter_catalog.groups) {
  assert.ok(categoryForGroup(group.id));
  assert.ok(blueprintPartsForGroup(group.id).length);
}
for (const module of modules) {
  assert.ok(categoryForModule(module.id));
  for (const step of module.steps) assert.equal(moduleForNode(step.type, step.port), module.id);
}
assert.deepEqual(blueprintPartsForGroup("bulkheads"), ["partition-b4", "partition-b26"]);
for (const [part, nodeId, port = ""] of [["partition-b4", "n18"], ["partition-b26", "n18"], ["floor", "n12"],
  ["solar", "n15", "solar_heat"], ["glazing-cabin", "n15", "glazing_heat"], ["glazing-cockpit", "n15", "glazing_heat"]]) {
  assert.deepEqual(nodeForBlueprintPart(part, draft), {nodeId, port});
  const node = draft.nodes.find(n => n.id === nodeId);
  assert.ok(blueprintPartsForNode(node.type, port).includes(part));
}
assert.ok(!blueprintPartsForNode("glazing.solve", "glazing_heat").includes("solar"));
const slots = modules.flatMap(m => strategySlotsForModule(m, draft, catalog));
assert.deepEqual(slots.map(s => s.interface_id).sort(), ["floor.transfer", "gap.transfer", "insulation.effective",
  "partition.transfer", "personnel.sensible", "skin.boundary", "solar.effective_area", "solar.transmittance", "ua.definition"]);
assert.deepEqual(slots.find(s => s.interface_id === "gap.transfer").nodeIds.sort(), ["n06", "n07"]);
for (const [key, strategy, fields] of [
  ["gap.transfer", "fixed_h", {fixed_gap_h_w_m2_k: 7}],
  ["solar.effective_area", "direct_projection", {azimuth_deg: 0, elevation_deg: 39.25}],
  ["skin.boundary", "prescribed", {skin_c: -35.5}],
]) {
  const slot = slots.find(s => s.interface_id === key);
  const patched = withStrategy(draft, slot, strategy, fields);
  assert.equal(patched.strategies[key], strategy);
  const values = key === "gap.transfer" ? patched.solver : patched.nodes.find(n => n.id === slot.nodeId).config;
  for (const field of strategyFields(draft, slot, strategy)) {
    assert.equal(values[field.name], fields[field.name]);
    for (const bad of ["", NaN, Infinity, field.min - 1]) {
      assert.throws(() => withStrategy(draft, slot, strategy, {...fields, [field.name]: bad}), RangeError);
    }
  }
}
const plugin = {type: "external.thermal", title: "外部诊断", inputs: [{...draft.nodes.find(n => n.id === "n17").outputs[0],
  name: "measurement"}], outputs: [], strategy_slots: [{interface_id: "external.test", strategies: [{id: "v1"}]}]};
const blocked = {...plugin, type: "external.invalid", inputs: [{...plugin.inputs[0], unit: "kg"}]};
const runtime = [...catalog, plugin, blocked];
const choices = branchOptions(draft, runtime);
const raw = calculationInput(draft);
const rawChoice = branchOptions(raw, catalog).find(c => c.scope === "global");
const changed = insertBranch(raw, rawChoice);
assert.deepEqual(removeSteps(changed.next, [changed.id], catalog), raw);
assert.ok(choices.find(c => c.type === blocked.type).reason.includes("kg"));
const meter = insertBranch(draft, choices.find(c => c.type === plugin.type), {bindings: {measurement: "n17.skin_temperature"}});
assert.equal(meter.next.edges.at(-1).to, meter.id + ".measurement");
const menu = projectModules(meter.next, runtime)[2].modules.at(-1);
assert.equal(strategySlotsForModule(menu, meter.next, runtime)[0].strategies[0].id, "v1");
for (const option of choices.filter(o => !o.plugin)) {
  assert.ok(!option.reason, option.label);
  const {next, id} = insertBranch(draft, option, {edgeId: "e19_20"});
  assert.equal(next.nodes.at(-1).type, option.type);
  assert.equal(next.edges.filter(e => e.to === "n21.structural_heat").length, 1);
  if (["custom.heat_source", "custom.formula"].includes(option.type))
    assert.deepEqual(next.edges.filter(e => e.from.startsWith(id + ".")).map(e => e.to), ["n20.heat_terms"]);
  if (option.type === "custom.scale_factor") assert.deepEqual(next.edges, draft.edges);
  if (option.type === "transform.heat_scale") assert.equal(next.edges.find(e => e.id === "e19_20").from, id + ".output");
  assert.deepEqual(removeSteps(next, [id], catalog), draft);
}

const extra = [
  {id: "device.2", type: "loads.equipment", config: {cockpit_w: 7}},
  {id: "relay", type: "custom.formula", config: {visibility: "local", label: "private label"}},
  {id: "factor", type: "transform.heat_scale", config: {factor: 1.3}},
  {id: "bias", type: "transform.temperature_bias", config: {offset_k: -2}},
  {id: "plugin", type: "external.thermal"},
];
const legacy = {nodes: [...draft.nodes.filter(n => n.type !== "loads.ua").map(n => ({id: "legacy." + n.id, type: n.type})), ...extra]};
const before = structuredClone(legacy);
const projected = projectModules(legacy, runtime);
assert.deepEqual(projected.flatMap(s => s.modules.flatMap(m => m.nodeIds)).sort(), legacy.nodes.map(n => n.id).sort());
assert.equal(projected[3].modules[0].steps.find(s => s.type === "loads.ua").available, false);
assert.equal(nodeForBlueprintPart("partition-b4", legacy).nodeId, "legacy.n18");
assert.equal(nodeForBlueprintPart("floor", {nodes: []}), null);
const dynamic = projected[2].modules.filter(m => m.dynamic);
assert.deepEqual(dynamic.map(m => m.nodeId), extra.map(n => n.id));
assert.ok(!JSON.stringify(dynamic).includes("private label"));
const sources = ["skin_band", "frame_stringer", "floor", "endwall", "glazing", "solar", "personnel", "equipment"]
  .map((id, i) => ({id, total_w: i - 5, cockpit_w: i, cabin_w: -5}));
sources.push({id: "structural", node_id: "legacy.n13", total_w: 1000000},
  {id: "device.2", category: "equipment", node_id: "device.2", total_w: 7, cockpit_w: 7, cabin_w: 0},
  {id: "relay", category: "custom", node_id: "relay", total_w: -6, cockpit_w: -4, cabin_w: -2});
const balance = {total_w: -11, cockpit_w: 31, cabin_w: -42, ua_total_w_k: null};
const watts = moduleContributions({...balance, sankey: {sources}}, legacy);
for (const [index, module] of projected[2].modules.slice(0, 4).entries()) {
  assert.deepEqual(watts[module.id], {total_w: 4 * index - 9, cockpit_w: 4 * index + 1, cabin_w: -10});
}
assert.deepEqual(watts.mod_balance, balance);
assert.equal(watts[dynamic[0].id].total_w, 7);
assert.equal(watts[dynamic[1].id].total_w, -6);
assert.equal(watts[dynamic[2].id].factor, 1.3);
assert.equal(watts[dynamic[3].id].offset_k, -2);
const skipped = moduleContributions({graph_overlay: {nodes: {bias: {status: "bypassed"}}}}, legacy);
assert.equal(skipped[dynamic[3].id].offset_k, 0);
assert.equal(moduleContributions(null, draft).mod_wall.total_w, null);
assert.deepEqual(draft, initial);
assert.deepEqual(legacy, before);
console.log("Pipeline model checks passed (4 stages, 12 groups, 9 interfaces, plugins, signed loads and reversible branches).");
