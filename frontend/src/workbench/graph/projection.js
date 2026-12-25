/** Collapse a workflow into manifest modules while preserving real graph dependencies. */

/** Bind each declared type to one instance and retain additional instances as branches. @param {object} draft @param {object} view */
export function projectStages(draft, view) {
  const remaining = new Map(draft.nodes.map(n => [n.id, n]));
  const stages = view.stages.map(stage => ({...stage, stage: stage.id, modules: []}));
  const byStage = new Map(stages.map(s => [s.id, s]));
  for (const spec of view.modules) {
    const members = [];
    for (const type of spec.node_types) {
      const match = [...remaining.values()].find(n => n.type === type);
      if (match) {
        remaining.delete(match.id);
        members.push(match);
      }
    }
    if (!members.length && !spec.fallback_metric) continue;
    const primary = members.find(n => n.type === spec.primary) ?? members[0];
    byStage.get(spec.stage).modules.push({...spec, nodeId: primary?.id ?? null, nodeIds: members.map(n => n.id)});
  }
  for (const n of remaining.values()) {
    const stage = stages.at(-2) ?? stages[0];
    const hidden = [n.visibility, n.config?.visibility].some(v => ["local", "internal", "redacted"].includes(v));
    stage.modules.push({stage: stage.id, id: "branch:" + n.id, nodeId: n.id, nodeIds: [n.id],
      title: (!hidden && n.config?.label) || n.title || n.type, dynamic: true});
  }
  return stages;
}

/** Merge distributed strategy owners without losing separately registered methods. @param {object[]} nodes */
function collectSlots(nodes) {
  const slots = new Map();
  for (const node of nodes) {
    for (const slot of node.strategy_slots || []) {
      const prior = slots.get(slot.interface_id);
      if (!prior) slots.set(slot.interface_id, {...slot, nodeId: node.id, nodeIds: [node.id], strategies: [...slot.strategies]});
      else {
        prior.nodeIds.push(node.id);
        for (const option of slot.strategies) if (!prior.strategies.some(s => s.id === option.id)) prior.strategies.push(option);
      }
    }
  }
  return [...slots.values()];
}

/** Build ReactFlow data from arbitrary stages with stable drag overrides. @param {object} draft @param {object} view @param {object[]} catalog @param {object} [positions] */
export function projectGraph(draft, view, catalog = [], positions = {}) {
  const stages = projectStages(draft, view);
  const specs = new Map(catalog.map(spec => [spec.type, spec]));
  const byId = new Map(draft.nodes.map(n => [n.id, {...specs.get(n.type), ...n}]));
  const owners = new Map();
  const nodes = [], edges = [];
  const rows = Math.max(...stages.map(s => s.modules.length));
  stages.forEach((stage, column) => stage.modules.forEach((mod, row) => {
    const members = mod.nodeIds.map(id => byId.get(id));
    const primary = byId.get(mod.nodeId) ?? {type: mod.node_types[0], title: mod.title};
    const slots = collectSlots(members);
    const position = {x: 24 + column * 396, y: 16 + (row + (rows - stage.modules.length) / 2) * 204};
    const data = {module: mod, primary, slots, nodes: members,
      ordinal: view.module_edges && !mod.dynamic ? String(nodes.length + 1).padStart(2, "0") : null, metrics: view.metrics || [],
      last: column === stages.length - 1, incoming: false, outgoing: false};
    for (const id of mod.nodeIds) owners.set(id, data);
    nodes.push({id: mod.id, type: "module", position, width: slots.length ? 312 : 264,
      height: slots.length > 1 ? 154 : slots.length ? 132 : 114, draggable: true, connectable: false,
      deletable: false, style: {"--wf-order": nodes.length}, data});
  }));
  const seen = new Set();
  const moduleById = new Map(nodes.map(card => [card.id, card]));
  const markerEnd = {type: "arrowclosed", width: 13, height: 13, color: "#659692"};
  /** Add one module edge while keeping endpoint flags and pair deduplication stable. @param {string} source @param {string} target @param {object} data */
  function addModuleEdge(source, target, data) {
    if (!moduleById.has(source) || !moduleById.has(target) || source === target) return;
    const id = "me:" + source + "->" + target;
    if (seen.has(id)) return;
    seen.add(id);
    const from = moduleById.get(source), to = moduleById.get(target);
    from.data.outgoing = true;
    to.data.incoming = true;
    edges.push({id, source, target, type: "moduleEdge", markerEnd,
      ariaLabel: `${from.data.module.title || "上游模块"} 至 ${to.data.module.title || "下游模块"}`,
      data: {sourceMod: source, targetMod: target, loadMod: source, sourceTitle: from.data.module.title,
        metricKey: from.data.module.metric_key ?? from.data.primary.outputs?.[0]?.name, ...data}});
  }
  /** Resolve a draft endpoint to its owning manifest module. @param {unknown} endpoint @returns {string|null} */
  function ownerId(endpoint) {
    const nodeId = String(endpoint ?? "").replace(/\.[^.]+$/, "");
    return owners.get(nodeId)?.module.id ?? null;
  }
  /** Normalize a declared module reference from string or record form. @param {unknown} value @returns {string} */
  function moduleRef(value) {
    if (value && typeof value === "object") return String(value.id ?? value.module_id ?? value.module ?? "");
    return String(value ?? "");
  }
  const draftLinks = (draft.edges ?? []).map(edge => ({
    source: ownerId(edge.from), target: ownerId(edge.to), edge,
  })).filter(({source, target}) => source && target && source !== target);
  const physical = Array.isArray(view?.module_edges) ? view.module_edges : null;
  for (const edge of physical ?? []) {
    const source = edge.source ?? edge.from ?? edge.sourceMod ?? edge.source_module ?? edge.source_mod;
    const target = edge.target ?? edge.to ?? edge.targetMod ?? edge.target_module ?? edge.target_mod;
    addModuleEdge(moduleRef(source), moduleRef(target), {synthetic: true, physical: edge.physical !== false});
  }
  for (const {source, target, edge} of draftLinks) {
    if (physical && !edge.dynamic && !moduleById.get(source).data.module.dynamic && !moduleById.get(target).data.module.dynamic) continue;
    addModuleEdge(source, target, {...edge, synthetic: false, physical: edge.physical !== false});
  }
  // Align a single consumer with its source when sibling branches bypass its column.
  for (const stage of stages) {
    if (stage.modules.length !== 1) continue;
    const card = moduleById.get(stage.modules[0].id);
    const inputs = edges.filter(edge => edge.target === card.id);
    if (inputs.length !== 1) continue;
    const source = moduleById.get(inputs[0].source);
    const siblings = stages.find(group => group.id === source.data.module.stage)?.modules;
    if (siblings?.length > 1) card.position.y = source.position.y + (source.height - card.height) / 2;
  }
  for (const card of nodes) {
    const saved = positions?.[card.id];
    if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) card.position = {...saved};
  }
  return {nodes, edges, stages};
}

/** Keep the legacy projection API independent of the canvas renderer.
 * @param {object[]} _nodes @param {object[]} edges @returns {object[]} */
export function routeModuleEdges(_nodes, edges) {
  return edges;
}

/** Prefer explicit overlay labels, then matching output metrics and numeric trace values. @param {object} data @param {object} current */
export function metricForModule({module, primary, metrics, last}, current) {
  if (!primary.id && module.fallback_metric) {
    return {...module.fallback_metric, value: current?.[module.fallback_metric.key]};
  }
  const overlay = current?.graph_overlay?.nodes?.[primary.id];
  const text = overlay?.badge_value ?? overlay?.hover_card?.value_text;
  if (text != null) return {text};
  const output = primary.outputs?.find(port => Number.isFinite(current?.[port.name]));
  const metric = metrics.find(m => m.key === module.metric_key) ?? metrics.find(m => m.key === output?.name)
    ?? (output ? {key: output.name, unit: output.unit} : last ? metrics[0] : null);
  if (metric && current?.[metric.key] != null) return {...metric, value: current[metric.key]};
  return current?.node_traces?.[primary.id]?.outputs?.[0] ?? {};
}
