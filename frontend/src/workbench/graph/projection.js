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
    if (!members.length) continue;
    const primary = members.find(n => n.type === spec.primary) ?? members[0];
    byStage.get(spec.stage).modules.push({...spec, nodeId: primary.id, nodeIds: members.map(n => n.id)});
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
    const primary = byId.get(mod.nodeId);
    const slots = collectSlots(members);
    const position = {x: 24 + column * 396, y: 16 + (row + (rows - stage.modules.length) / 2) * 204};
    const data = {module: mod, primary, slots, nodes: members, metrics: view.metrics || [],
      last: column === stages.length - 1, incoming: false, outgoing: false};
    for (const id of mod.nodeIds) owners.set(id, data);
    nodes.push({id: mod.id, type: "module", position, width: slots.length ? 312 : 264,
      height: slots.length > 1 ? 154 : slots.length ? 132 : 114, draggable: true, connectable: false,
      deletable: false, style: {"--wf-order": nodes.length}, data});
  }));
  const seen = new Set();
  for (const edge of draft.edges || []) {
    const from = owners.get(edge.from.replace(/\.[^.]+$/, "")), to = owners.get(edge.to.replace(/\.[^.]+$/, ""));
    if (!from || !to || from === to) continue;
    const source = from.module.id, target = to.module.id;
    const id = "me:" + source + "->" + target;
    if (seen.has(id)) continue;
    seen.add(id);
    from.outgoing = true;
    to.incoming = true;
    edges.push({id, source, target, type: "moduleEdge", markerEnd: {type: "arrowclosed", width: 13, height: 13, color: "#659692"},
      data: {sourceMod: source, targetMod: target, loadMod: source}});
  }
  // Align a single consumer with its source when sibling branches bypass its column.
  const cards = new Map(nodes.map(card => [card.id, card]));
  for (const stage of stages) {
    if (stage.modules.length !== 1) continue;
    const card = cards.get(stage.modules[0].id);
    const inputs = edges.filter(edge => edge.target === card.id);
    if (inputs.length !== 1) continue;
    const source = cards.get(inputs[0].source);
    const siblings = stages.find(group => group.id === source.data.module.stage)?.modules;
    if (siblings?.length > 1) card.position.y = source.position.y + (source.height - card.height) / 2;
  }
  for (const card of nodes) {
    const saved = positions?.[card.id];
    if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) card.position = {...saved};
  }
  return {nodes, edges, stages};
}

/** Prefer explicit overlay labels, then matching output metrics and numeric trace values. @param {object} data @param {object} current */
export function metricForModule({module, primary, metrics, last}, current) {
  const overlay = current?.graph_overlay?.nodes?.[primary.id];
  const text = overlay?.badge_value ?? overlay?.hover_card?.value_text;
  if (text != null) return {text};
  const output = primary.outputs?.find(port => Number.isFinite(current?.[port.name]));
  const metric = metrics.find(m => m.key === module.metric_key) ?? metrics.find(m => m.key === output?.name)
    ?? (output ? {key: output.name, unit: output.unit} : last ? metrics[0] : null);
  if (metric && current?.[metric.key] != null) return {...metric, value: current[metric.key]};
  return current?.node_traces?.[primary.id]?.outputs?.[0] ?? {};
}
