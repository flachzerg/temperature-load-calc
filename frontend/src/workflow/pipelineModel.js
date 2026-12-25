/** Shared projection of the executable workflow, parameter catalog and aircraft drawing. */
import {alreadyPlaced, connect, createStep, endpoint, portsFor} from "./graph.js";

export const PARAMETER_CATEGORIES = [
  {id: "envelope_wall", label: "围护结构", groups: ["segments", "wall", "boundary", "frames", "stringer"]},
  {id: "floor_bulkheads", label: "地板与端隔板", groups: ["floor", "bulkheads"]},
  {id: "glazing_solar", label: "透明面与太阳", groups: ["glazing_conduction", "glazing_optical"]},
  {id: "internal_loads", label: "人员与设备", groups: ["personnel", "equipment"]},
  {id: "solver_settings", label: "求解与精度", groups: ["solver"]},
];

const WINDOWS = ["glazing-cockpit", "glazing-cabin"];
const PARTS = {
  segments: ["seg-A", "seg-B", "seg-C", "seg-D"], wall: ["skin"], boundary: ["skin"],
  frames: ["ribs"], stringer: ["ribs"], floor: ["floor", "seg-C"],
  bulkheads: ["partition-b4", "partition-b26"], glazing_conduction: WINDOWS,
  glazing_optical: ["solar", ...WINDOWS], personnel: ["personnel"], equipment: ["equipment"], solver: ["envelope"],
};

// Each tuple describes a physical step, its drawing parts and, where needed, the exact output.
const CORE = [
  {stage: 1, id: "mod_geometry", title: "飞机本体与几何闭合", primary: "surface.net_area", steps: [
    ["geometry.layout", "舱段布局", PARTS.segments],
    ["surface.inventory", "蒙皮与透明面面积", ["skin", ...WINDOWS]],
    ["geometry.frame_stringer", "逐框与长桁几何", PARTS.frames],
    ["surface.net_area", "净蒙皮面积", ["skin", "ribs"]],
  ]},
  {stage: 1, id: "mod_boundary", title: "环境工况与边界推导", primary: "environment.skin_solar", steps: [
    ["scenario.resolve", "工况解析", PARTS.solver],
    ["environment.skin_solar", "蒙皮温度与太阳辐照", ["skin", "solar"]],
  ]},
  {stage: 2, id: "mod_wall", title: "围护壁面与框桁", primary: "structure.skin_band", steps: [
    ["boundary.materials", "物性与边界", PARTS.wall],
    ["structure.band_map", "结构分带", PARTS.wall],
    ["structure.skin_band", "净蒙皮分带", PARTS.wall],
    ["structure.fin_region", "框桁肋片", PARTS.frames],
  ]},
  {stage: 2, id: "mod_floor_endwall", title: "气密地板与隔板", primary: "floor.solve", steps: [
    ["branch.floor_gate", "气密地板判定", PARTS.floor],
    ["floor.boundary", "地板边界", PARTS.floor],
    ["floor.fin_geometry", "地板肋片几何", PARTS.floor],
    ["floor.solve", "双空腔地板", PARTS.floor],
    ["partition.endwall", "端隔板", PARTS.bulkheads],
  ]},
  {stage: 2, id: "mod_glazing_solar", title: "透明面与太阳辐射", primary: "glazing.solve", steps: [
    ["glazing.inventory", "透明面输入", WINDOWS],
    ["glazing.solve", "透明面导热", WINDOWS, "glazing_heat"],
    ["glazing.solve", "太阳辐射透射", PARTS.glazing_optical, "solar_heat"],
  ]},
  {stage: 2, id: "mod_internal", title: "舱内人员与设备", primary: "loads.personnel", steps: [
    ["loads.personnel", "人员显热", PARTS.personnel],
    ["loads.equipment", "电子设备", PARTS.equipment],
  ]},
  {stage: 3, id: "mod_balance", title: "分舱热平衡与 UA", primary: "loads.total_balance", steps: [
    ["loads.structure", "结构热载荷汇总", ["skin", "ribs", "floor", ...PARTS.bulkheads, ...WINDOWS]],
    ["loads.total_balance", "总热平衡", PARTS.solver],
    ["loads.ua", "逐工况等效热导", PARTS.solver],
  ]},
];

const STEPS = CORE.flatMap(module => module.steps.map(([type, title, parts, port = ""]) =>
  ({type, title, parts, port, moduleId: module.id})));

/** Match exact split outputs before falling back to the physical node. @param {string} nodeType @param {string} [port] */
function stepFor(nodeType, port) {
  return STEPS.find(step => step.type === nodeType && step.port === port) || STEPS.find(step => step.type === nodeType);
}

/** Return the core module ID or null for a runtime extension. @param {string} nodeType @param {string} [port] */
export function moduleForNode(nodeType, port) {
  return stepFor(nodeType, port)?.moduleId ?? null;
}

/** Look up the display filter without changing an item's storage group. @param {string} groupId */
export function categoryForGroup(groupId) {
  return PARAMETER_CATEGORIES.find(category => category.groups.includes(groupId))?.id ?? null;
}

/** Select the parameter filter associated with a module. @param {string} moduleId */
export function categoryForModule(moduleId) {
  return ({mod_boundary: "envelope_wall", mod_geometry: "envelope_wall", mod_wall: "envelope_wall",
    mod_floor_endwall: "floor_bulkheads", mod_glazing_solar: "glazing_solar", mod_internal: "internal_loads",
    mod_balance: "solver_settings"})[moduleId] ?? null;
}

/** Map a calculation outlet to the real SVG part names. @param {string} nodeType @param {string} [port] */
export function blueprintPartsForNode(nodeType, port) {
  if (nodeType === "glazing.solve" && !port) return PARTS.glazing_optical;
  if (nodeType === "transform.temperature_bias") return PARTS.wall;
  return stepFor(nodeType, port)?.parts ?? PARTS.solver;
}

/** Resolve the default drawing highlight before a row narrows it. @param {string} groupId */
export function blueprintPartsForGroup(groupId) {
  return PARTS[groupId] ?? PARTS.solver;
}

/** Resolve a drawing click to an existing instance and optional split outlet. @param {string} partId @param {object} workflow */
export function nodeForBlueprintPart(partId, workflow) {
  const type = ({"seg-A": "geometry.layout", "seg-B": "geometry.layout", "seg-D": "geometry.layout",
    "seg-C": "floor.solve", skin: "structure.skin_band", ribs: "structure.fin_region", floor: "floor.solve",
    "partition-b4": "partition.endwall", "partition-b26": "partition.endwall", "glazing-cockpit": "glazing.solve",
    "glazing-cabin": "glazing.solve", solar: "glazing.solve", personnel: "loads.personnel",
    equipment: "loads.equipment", envelope: "loads.total_balance"})[partId];
  const node = workflow?.nodes?.find(item => item.type === type);
  const port = type === "glazing.solve" ? (partId === "solar" ? "solar_heat" : "glazing_heat") : "";
  return node ? {nodeId: node.id, port} : null;
}

/** Normalize node catalog arrays and indexed registries. @param {object[]|Map|object} catalog */
function registry(catalog) {
  return catalog instanceof Map ? catalog : new Map((catalog?.node_catalog ?? catalog ?? []).map(spec => [spec.type, spec]));
}

/** Keep user labels out of the UI when the corresponding instance is private. @param {object} node */
export function branchTitle(node) {
  const hidden = [node.visibility, node.config?.visibility].some(value => ["local", "internal", "redacted"].includes(value));
  return (!hidden && node.config?.label) || node.title || "扩展分支";
}

/** Partition instances exactly once, keeping separate selectable outlets for glazing. @param {object} workflow @param {object[]|Map} catalog */
export function projectModules(workflow, catalog) {
  const specs = registry(catalog);
  const assigned = new Map(), extra = [];
  for (const node of workflow?.nodes ?? []) {
    if (moduleForNode(node.type) && !assigned.has(node.type)) assigned.set(node.type, node);
    else extra.push(node);
  }
  const modules = CORE.map(({stage, id, title, primary}) => {
    const steps = STEPS.filter(s => s.moduleId === id).map(({type, title, port, parts}) => {
      const node = assigned.get(type);
      return {type, title, port, parts, nodeId: node?.id ?? null, available: !!node};
    });
    const nodeIds = [...new Set(steps.filter(s => s.available).map(s => s.nodeId))];
    return {id, title, stage, steps, nodeIds, nodeId: assigned.get(primary)?.id ?? nodeIds[0] ?? null};
  });
  for (const node of extra) {
    const title = branchTitle({...specs.get(node.type), ...node});
    const step = {title, type: node.type, nodeId: node.id, port: "", available: true, parts: blueprintPartsForNode(node.type)};
    modules.push({id: "branch:" + node.id, title, stage: 2, dynamic: true, nodeId: node.id, nodeIds: [node.id], steps: [step]});
  }
  return ["飞机本体与环境工况", "并行热载荷模块组", "分舱热平衡与 UA"].map((title, i) =>
    ({stage: i + 1, title, modules: modules.filter(m => m.stage === i + 1)}));
}

/** Merge all owners of a shared interface and keep registered plugin options. @param {object} module @param {object} workflow @param {object[]|Map} catalog */
export function strategySlotsForModule(module, workflow, catalog) {
  const specs = registry(catalog), slots = new Map();
  for (const id of module.nodeIds) {
    const node = workflow.nodes.find(n => n.id === id);
    if (!node) continue;
    for (const slot of [...(specs.get(node.type)?.strategy_slots ?? []), ...(node.strategy_slots ?? [])]) {
      const key = slot.interface_id;
      if (!slots.has(key)) slots.set(key, {...slot, nodeId: id, nodeIds: [], strategies: []});
      const result = slots.get(key);
      if (!result.nodeIds.includes(id)) result.nodeIds.push(id);
      for (const option of slot.strategies ?? []) {
        const strategyId = option.id ?? option.strategy_id;
        if (!result.strategies.some(item => item.id === strategyId)) result.strategies.push({...option, id: strategyId});
      }
    }
  }
  return [...slots.values()];
}

const SOURCE_MODULE = {skin_band: "mod_wall", frame_stringer: "mod_wall", floor: "mod_floor_endwall",
  endwall: "mod_floor_endwall", glazing: "mod_glazing_solar", solar: "mod_glazing_solar",
  personnel: "mod_internal", equipment: "mod_internal"};

/** Sum only signed applied streams. Extra devices have individual cards and never enter the core device subtotal twice.
 * @param {object} caseResult @param {object} workflow */
export function moduleContributions(caseResult, workflow) {
  const rows = caseResult?.sankey?.sources;
  const result = {}, dynamic = new Map();
  for (const module of projectModules(workflow)[1].modules) {
    if (module.dynamic) dynamic.set(module.nodeId, module.id);
    const type = module.steps[0].type;
    if (type === "transform.temperature_bias" || type === "transform.heat_scale") {
      const node = workflow.nodes.find(n => n.id === module.nodeId);
      const temperature = type === "transform.temperature_bias";
      const identity = temperature ? 0 : 1;
      const bypassed = node.enabled === false || caseResult?.graph_overlay?.nodes?.[node.id]?.status === "bypassed";
      const value = bypassed ? identity : node.config?.[temperature ? "offset_k" : "factor"] ?? identity;
      result[module.id] = temperature ? {offset_k: value} : {factor: value};
    } else {
      const zero = Array.isArray(rows) ? 0 : null;
      result[module.id] = {total_w: zero, cockpit_w: zero, cabin_w: zero};
    }
  }
  for (const row of rows ?? []) {
    const owner = dynamic.get(row.node_id ?? row.id);
    const key = owner ?? (row.category === "equipment" || row.source_type === "loads.equipment"
      ? "mod_internal" : row.category === "custom" ? null : SOURCE_MODULE[row.id]);
    const target = result[key];
    if (!target || !("total_w" in target)) continue;
    for (const zone of ["total_w", "cockpit_w", "cabin_w"]) {
      const value = row[zone] ?? (zone === "total_w" ? row.value : null);
      target[zone] = Number.isFinite(value) && target[zone] !== null ? target[zone] + value : null;
    }
  }
  const {total_w, cockpit_w, cabin_w, ua_total_w_k} = caseResult ?? {};
  result.mod_balance = {total_w, cockpit_w, cabin_w, ua_total_w_k};
  return result;
}

/** List only actual typed outputs for every required plugin input. @param {object} draft @param {object} spec */
function pluginInputs(draft, spec) {
  return (spec.inputs ?? []).filter(p => !p.nullable && p.cardinality !== "many").map(input => {
    const sources = [];
    for (const node of draft.nodes) {
      if (node.enabled === false) continue;
      for (const port of node.outputs ?? []) {
        const from = node.id + "." + port.name;
        if (portsFor(draft, {...spec, inputs: [input]}, {from})) {
          sources.push({from, label: branchTitle(node) + " " + port.name.replaceAll("_", " ") + " (" + port.unit + ")"});
        }
      }
    }
    return {input, sources};
  });
}

/** Attach missing runtime contracts to the validation view only. @param {object} workflow @param {Map} specs */
function typedWorkflow(workflow, specs) {
  return {...workflow, nodes: workflow.nodes.map(n => ({...n, ...specs.get(n.type)}))};
}

/** Enumerate executable inserts and explain missing contracts before editing the document. @param {object} workflow @param {object[]|Map} catalog */
export function branchOptions(workflow, catalog) {
  const specs = registry(catalog), options = [];
  const draft = typedWorkflow(workflow, specs);
  const nodes = new Map(draft.nodes.map(n => [n.id, n]));
  const collector = draft.nodes.find(n => n.type === "loads.total_balance");
  const to = collector && collector.id + ".heat_terms";
  const temperature = "transform.temperature_bias";
  const consumers = draft.nodes.filter(n => n.inputs?.some(p => p.required_link && p.name === "skin_temperature"));
  const terminals = draft.edges.filter(e => consumers.some(n => e.to === n.id + ".skin_temperature"));
  const local = terminals.find(e => nodes.get(endpoint(e.to).id)?.type === "structure.skin_band");
  const shared = terminals.length > 1 && terminals.every(e => e.from === terminals[0].from);
  const commonBias = shared && nodes.get(endpoint(terminals[0].from).id)?.type === temperature;
  /** Add a menu entry without fabricating a missing registry type. @param {string} type @param {string} label @param {object} settings */
  function add(type, label, settings = {}) {
    const spec = specs.get(type);
    if (!spec) return;
    const reason = alreadyPlaced(draft, spec) ? "工程中已有此单例" : settings.reason;
    options.push({type, spec, specs, label, ...settings, reason});
  }
  for (const [type, label] of [["custom.heat_source", "自定义热源"], ["custom.formula", "自定义公式"]]) {
    const spec = specs.get(type);
    add(type, label, {intent: {to}, reason: !spec || !to || !portsFor(draft, spec, {to}) ? "缺少兼容的总热平衡入口" : ""});
  }
  const scale = specs.get("transform.heat_scale");
  const edges = draft.edges.filter(edge => scale && to && edge.to === to && portsFor(draft, scale, edge));
  add("transform.heat_scale", "支路热流倍率", {edges, reason: edges.length ? "" : "没有可拆分的总平衡热流边"});
  add("custom.scale_factor", "整机裕度系数");
  const bias = specs.get(temperature);
  if (bias) {
    add(temperature, "净蒙皮局部偏置", {scope: "local", intent: {...local, edgeId: local?.id},
      reason: commonBias ? "已有全局共享偏置，请先移除" :
        !local || !portsFor(draft, bias, local) ? "缺少净蒙皮温度输入" : ""});
    const valid = shared && terminals.length === consumers.length && portsFor(draft, bias, {from: terminals[0].from})
      && terminals.every(edge => portsFor(draft, bias, {to: edge.to}));
    add(temperature, "全局共享蒙皮偏置", {scope: "global", terminals, intent: {from: terminals[0]?.from},
      reason: valid ? "" : "所有蒙皮消费者必须共用同一输入，请先移除局部偏置或修复连线"});
  }
  for (const spec of specs.values()) {
    if (moduleForNode(spec.type) || options.some(o => o.type === spec.type)
        || ["compat.legacy_v1", "partition.interzone"].includes(spec.type)) continue;
    const inputs = pluginInputs(draft, spec);
    const missing = inputs.find(binding => !binding.sources.length);
    const collect = to && portsFor(draft, spec, {to});
    add(spec.type, spec.title, {inputs, plugin: true, intent: collect ? {to} : {},
      reason: missing ? "缺少兼容输入 " + missing.input.name + " (" + missing.input.unit + ")" : ""});
  }
  return options;
}

/** Build a single undoable change, retaining every original terminal edge for shared transforms.
 * @param {object} draft @param {object} option @param {object} [selection] */
export function insertBranch(draft, option, selection = {}) {
  if (option.reason) throw new RangeError(option.reason);
  const {spec, scope, terminals, inputs = []} = option;
  const edge = option.edges?.find(e => e.id === selection.edgeId);
  if (option.edges && !edge) throw new RangeError("请选择已接入总热平衡的热流边。");
  const intent = edge ? {...edge, edgeId: edge.id} : option.intent ?? {};
  const config = {...spec.default_config, ...(scope && {label: option.label}), ...selection.config};
  const created = createStep(typedWorkflow(draft, option.specs), {...spec, config}, {...intent, exact: true},
    {x: 960, y: 160 + draft.nodes.length * 112});
  if (!created) throw new RangeError("当前端口或连线已变更，请重新选择。");
  const {id} = created;
  let {next} = created;
  if (scope === "global") {
    const targets = new Set(terminals.map(e => e.id));
    const edges = next.edges.map(e => targets.has(e.id) ? {...e, from: id + ".output"} : e);
    next = {...next, edges};
  }
  for (const {input, sources} of inputs) {
    const from = selection.bindings?.[input.name] ?? sources[0]?.from;
    if (!sources.some(source => source.from === from)) throw new RangeError("插件输入来源无效。");
    next = connect(next, from, id + "." + input.name);
    if (!next) throw new RangeError("插件输入端口不兼容或形成循环。");
  }
  return {id, next: {...next, nodes: [...draft.nodes, next.nodes.at(-1)]}};
}

const STRATEGY_FIELDS = {
  "solar.effective_area/direct_projection": [
    {name: "azimuth_deg", label: "太阳方位角", unit: "°", min: 0, max: 360, initial: 0},
    {name: "elevation_deg", label: "太阳高度角", unit: "°", min: 0, max: 90, initial: 0},
  ],
  "skin.boundary/prescribed": [{name: "skin_c", label: "蒙皮温度", unit: "°C", min: -273.15, max: 2000, initial: ""}],
  "gap.transfer/fixed_h": [{name: "fixed_gap_h_w_m2_k", label: "气隙换热系数", unit: "W/(m² K)", min: 1e-12, max: 1e6, initial: 5}],
};

/** Read existing parameters without mutating the draft during selection. @param {object} draft @param {object} slot @param {string} strategy */
export function strategyFields(draft, slot, strategy) {
  const fields = STRATEGY_FIELDS[slot.interface_id + "/" + strategy] ?? [];
  const owner = slot.interface_id === "gap.transfer" ? draft.solver : draft.nodes.find(n => n.id === slot.nodeId)?.config;
  return fields.map(item => ({...item, initial: owner?.[item.name] ?? item.initial}));
}

/** Commit companion parameters and strategy as one workflow revision. @param {object} draft @param {object} slot @param {string} strategy @param {object} values */
export function withStrategy(draft, slot, strategy, values) {
  const patch = {};
  for (const field of strategyFields(draft, slot, strategy)) {
    const value = values[field.name];
    if (!Number.isFinite(value) || value < field.min || value > field.max)
      throw new RangeError(field.label + "超出有效范围。");
    patch[field.name] = value;
  }
  const next = {...draft, strategies: {...draft.strategies, [slot.interface_id]: strategy}};
  if (!Object.keys(patch).length) return next;
  if (slot.interface_id === "gap.transfer") return {...next, solver: {...draft.solver, ...patch}};
  return {...next, nodes: draft.nodes.map(node => node.id === slot.nodeId ? {...node, config: {...node.config, ...patch}} : node)};
}
