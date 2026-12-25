/** Check immutable field writes against the production catalogs and reject unsafe identifiers. */
import {readBinding, writeBinding} from "../frontend/src/workbench/forms/bindings.js";
import {applyStrategyTransaction, createSlotDraft, requiredFieldSpecsForDraft, validateStrategyDraft} from "../frontend/src/workflow/strategy/strategyTransaction.js";
import {strategyFieldSpecs} from "../frontend/src/workflow/strategy/strategyModel.js";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";

const {presets} = JSON.parse(execFileSync("uv", ["run", "--no-sync", "python", "-m", "temperature_load", "workflow", "list", "--api-version", "5"],
  {encoding: "utf8", env: {...process.env, PYTHONUTF8: "1"}, maxBuffer: 16 * 1024 * 1024}));
const bay = presets.find(p => p.domain_id === "equipment_bay");
const project = bay.default_project;
const draft = project.workflow;
const slot = bay.node_catalog.flatMap(n => n.strategy_slots)[0];
const seed = createSlotDraft(draft, slot, null, project);
const [inside] = strategyFieldSpecs(slot,seed.strategyId);
const [wall] = strategyFieldSpecs(slot,"specified_u");
assert.equal(seed.fieldValues[inside.fieldKey], 8);
assert.equal(seed.fieldValues[wall.fieldKey], 1.5);
const update = {...seed, project, draft, slot, fieldValues: {...seed.fieldValues, [inside.fieldKey]: 16, [wall.fieldKey]: 2},
  compare: {interface_id: slot.interface_id, strategy_a: seed.strategyId, strategy_b: "specified_u"}};
assert.equal(validateStrategyDraft(update).valid, true);
assert.equal(validateStrategyDraft({...update, fieldValues: {[inside.fieldKey]: 0}}).valid, false);
const next = applyStrategyTransaction(update);
assert.equal(next.project.model.inside_h_w_m2_k, 16);
assert.equal(next.workflow.nodes.find(n => n.id === "wall").config.u_w_m2_k, 2);
assert.equal(project.model.inside_h_w_m2_k, 8);
assert.equal(draft.nodes.find(n => n.id === "wall").config.u_w_m2_k, 1.5);
const historical = presets.find(p => p.schema_version === 2);
for (const [id, scope] of [["prescribed", "node_config"], ["fixed_h", "workflow_solver"], ["direct_projection", "node_config"]]) {
  const owner = historical.node_catalog.flatMap(n => n.strategy_slots).find(s => s.strategies.some(o => o.id === id));
  const fields = strategyFieldSpecs(owner, id);
  assert.ok(fields.length && fields.every(f => f.binding.scope === scope));
  const result = applyStrategyTransaction({draft: historical.workflow, slot: owner, strategyId: id,
    fieldValues: Object.fromEntries(fields.map(f => [f.fieldKey, 12]))});
  for (const field of fields) assert.equal(readBinding({workflow: result.workflow}, field.binding), 12);
}
for (const [scope, owner_type, ctx] of [
  ["model", "nested.part"], ["workflow_solver"], ["strategy_parameters", "method.choice"],
  ["entity", "devices", {rowId: "supply"}], ["scenario", "scenarios", {scenarioSetId: "design", rowId: "hot"}],
]) {
  const binding = {scope, owner_type, field: "sample"};
  assert.equal(readBinding(writeBinding(project, binding, 42, ctx), binding, ctx), 42);
  assert.equal(readBinding(project, binding, ctx), undefined);
}
for (const binding of [{field: "__proto__"}, {owner_type: "a.constructor"}, {field: "a.b"}, {path: "a"}, {scope: "other"}]) {
  assert.throws(() => writeBinding(project, {scope: "model", field: "x", ...binding}, 3));
}
const gain = {name:"gain",min:0,binding:{scope:"model",field:"gain"}};
const tuning = {...gain,binding:{scope:"workflow_solver",field:"gain"}};
const nested = {...gain,binding:{scope:"model",owner_type:"probe",field:"gain"}};
const methods = {interface_id:"control",strategies:[
  {id:"manual",params_schema:{fields:[gain]}},
  {id:"auto",params_schema:{fields:[{...gain,name:"alias"},tuning,nested]}},
]};
const sample = {model:{gain:1,probe:{gain:3}},workflow:{nodes:[],solver:{gain:2}}};
const compare = {interface_id:"control",strategy_a:"manual",strategy_b:"auto"};
const local = createSlotDraft(sample.workflow,methods,compare,sample);
assert.equal(requiredFieldSpecsForDraft(methods,"manual",compare).length,3);
assert.deepEqual(local.fieldValues,{"model::gain":1,"workflow_solver::gain":2,"model:probe:gain":3});
const args = {...local,project:sample,draft:sample.workflow,slot:methods,
  fieldValues:{"model::gain":5,"workflow_solver::gain":6,"model:probe:gain":7}};
const edited = applyStrategyTransaction(args).project;
assert.deepEqual([edited.model.gain,edited.workflow.solver.gain,edited.model.probe.gain],[5,6,7]);
const invalid = validateStrategyDraft({...args,fieldValues:{...args.fieldValues,"workflow_solver::gain":-1}});
assert.deepEqual(Object.keys(invalid.errors),["workflow_solver::gain"]);
console.log("Schema strategy and binding tests passed");
