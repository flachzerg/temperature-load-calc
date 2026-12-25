import dagre from "@dagrejs/dagre";

/** @typedef {{x:number,y:number}} Point */
/** @typedef {{id:string,type:string,position:Point,inputs:object[],outputs:object[],strategy_slots:object[],config?:object}} Step */
/** @typedef {{id:string,from:string,to:string}} Link */
/** @typedef {{nodes:Step[],edges:Link[],strategies:Record<string,string>}} Workflow */

export const GRID = [16, 16];
export const CARD_WIDTH = 224;
export const CARD_HEIGHT = 80;
export const COLUMN = 336;
export const CUSTOM = "自定义计算";
export const CATEGORIES = [CUSTOM, "结构传热", "边界与热源", "汇总输出"];
export const DISPLAY_ONLY_TYPES = new Set([
  "geometry.layout", "geometry.frame_stringer", "structure.band_map", "boundary.materials", "glazing.inventory",
]);
export const REFERENCE_NODE_TYPES = new Set([
  ...DISPLAY_ONLY_TYPES, "branch.floor_gate", "floor.boundary", "floor.fin_geometry",
]);

/** Preserve every wired, selected or diagnosed step in the canvas projection. @param {Workflow} draft @param {object} options */
export function visibleGraph(draft, {showAllSteps = false, issues = {}, selected, tracked} = {}) {
  if (showAllSteps) return draft;
  const exposed = new Set([selected, ...(typeof tracked === "string" ? [tracked] : tracked || [])]);
  for (const edge of draft.edges) {
    exposed.add(endpoint(edge.from).id);
    exposed.add(endpoint(edge.to).id);
  }
  const nodes = draft.nodes.filter(node => !REFERENCE_NODE_TYPES.has(node.type) || exposed.has(node.id) || issues[node.id]);
  return {...draft, nodes};
}

/** A disabled singleton still occupies its slot. @param {Workflow} draft @param {Step} spec */
export function alreadyPlaced(draft, spec) {
  return spec.singleton === true && draft.nodes.some(node => node.type === spec.type);
}

const CONTEXT_NAMES = new Set([
  "t_skin_c", "t_cabin_c", "delta_t_k", "q_solar_w_m2", "altitude_m",
  "structural_w", "solar_w", "personnel_w", "floor_w", "glazing_w",
  "skin_band_w", "frame_stringer_w", "end_partition_w", "cockpit_w",
  "cabin_w", "total_w",
]);

const RESERVED_IDENTIFIERS = new Set([
  ...CONTEXT_NAMES,
  "abs", "min", "max", "round", "sqrt", "exp", "log", "log10", "sin", "cos", "tan", "tanh", "radians", "degrees", "pow",
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del",
  "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda",
  "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
]);

/** Deterministic 8-hex FNV-1a digest matching backend custom_nodes._short_hash. @param {string} text */
function shortHash(text) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(text)) {
    h = Math.imul(h ^ b, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Build the qualified backend alias for an actual source handle. @param {string} address */
export function portVariable(address) {
  const {id, port} = endpoint(address);
  // Mirror backend custom_nodes.output_name for Unicode, reserved, and long canvas IDs.
  const alias = id.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  let safe;
  if (!alias) {
    safe = "node_" + shortHash(id);
  } else {
    safe = (!/^[a-zA-Z]/.test(alias) || RESERVED_IDENTIFIERS.has(alias)) ? "node_" + alias : alias;
    if (safe.length > 40) {
      safe = safe.slice(0, 31).replace(/_+$/, "") + "_" + shortHash(id);
    }
  }
  return safe + "__" + port;
}

const templates = [
  ["formula", "自定义公式", "按物理变量和自定义参数计算", {expression: "0.05 * structural_w", unit: "W", target_zone: "cabin", variables: []}],
  ["heat_source", "自定义热源", "分舱设置功率与冷天修正", {cockpit_w: 0, cabin_w: 100, cold_factor: 1}],
  ["scale_factor", "工程裕度修正", "按系数和偏移量修正热载荷", {factor: 1.05, offset_w: 0}],
];

/** Merge optional catalog metadata without inventing executable ports. @param {object[]} catalog */
export function catalogFor(catalog) {
  const entries = new Map(catalog.map(item => [item.type, item]));
  for (const [kind, title, description, defaults] of templates) {
    const type = `custom.${kind}`;
    const spec = entries.get(type);
    entries.set(type, {
      type, title, description, custom: true, category: CUSTOM, inputs: [], outputs: [], strategy_slots: [],
      ...spec, default_config: {label: spec?.title || title, apply_to_total: true, ...defaults, ...spec?.default_config},
    });
  }
  for (const [type, title, defaults] of [
    ["transform.temperature_bias", "温度偏置", {offset_k: 0}],
    ["transform.heat_scale", "支路热流倍率", {factor: 1}],
  ]) {
    const spec = entries.get(type);
    if (spec) entries.set(type, {...spec, default_config: {label: title, ...defaults, ...spec.default_config}});
  }
  return [...entries.values()].filter(item => !["compat.legacy_v1", "partition.interzone"].includes(item.type));
}

/** Resolve one of the four workbench categories. @param {Step} node */
export function category(node) {
  if (node.custom || node.type.startsWith("custom.") || node.role === "transform") return CUSTOM;
  if (CATEGORIES.includes(node.category)) return node.category;
  if (["loads.structure", "loads.ua", "loads.total_balance"].includes(node.type)) return CATEGORIES[3];
  return ["environment", "scenario", "boundary", "loads"].includes(node.group) ? CATEGORIES[2] : CATEGORIES[1];
}

/** Normalize legacy React Flow edges (source/target/sourceHandle/targetHandle) into canonical {id, from, to}. @param {object[]} edges */
export function normalizeEdges(edges = []) {
  const seen = new Set();
  return edges.map((edge, index) => {
    const from = edge.from ?? (edge.source ? (edge.sourceHandle ? `${edge.source}.${edge.sourceHandle}` : edge.source) : "");
    const to = edge.to ?? (edge.target ? (edge.targetHandle ? `${edge.target}.${edge.targetHandle}` : edge.target) : "");
    let id = edge.id || `e_${from.replace(/[^a-zA-Z0-9_]/g, "_")}_${to.replace(/[^a-zA-Z0-9_]/g, "_")}`;
    if (seen.has(id)) id = `${id}_${index + 1}`;
    seen.add(id);
    const {source: _s, target: _t, sourceHandle: _sh, targetHandle: _th, ...rest} = edge;
    return {...rest, id, from, to};
  });
}

/** Split a typed endpoint into its instance and port names. @param {string} value */
export function endpoint(value) {
  const text = String(value || "");
  const dot = text.lastIndexOf(".");
  return dot < 0 ? {id: text, port: ""} : {id: text.slice(0, dot), port: text.slice(dot + 1)};
}

/** Maintain stable snap positions for both keyboard and pointer edits. @param {number} n */
export const snap = n => Math.round(n / GRID[0]) * GRID[0];

/** Include the strategy row below the main card. @param {Step} node */
const boxHeight = node => node.strategy_slots?.length ? 172 : CARD_HEIGHT;

/** Align the main handle without encroaching on a preceding row. @param {number} top */
const nextRow = top => Math.ceil((top + CARD_HEIGHT / 2) / GRID[1]) * GRID[1] - CARD_HEIGHT / 2;

/** Order equal-rank cards independently of the incoming array order. @param {Step} a @param {Step} b */
function byCategory(a, b) {
  return CATEGORIES.indexOf(category(a)) - CATEGORIES.indexOf(category(b)) || a.id.localeCompare(b.id, "en");
}

/** Split the undirected graph while retaining unique directed links for Dagre. @param {Workflow} draft */
function components(draft) {
  const records = new Map(draft.nodes.map(node => [node.id, {node, neighbors: new Set(), targets: new Set()}]));
  for (const edge of draft.edges) {
    const from = records.get(endpoint(edge.from).id), to = records.get(endpoint(edge.to).id);
    if (!from || !to || from === to) continue;
    from.neighbors.add(to);
    to.neighbors.add(from);
    from.targets.add(to.node.id);
  }
  const groups = [], isolated = [], seen = new Set();
  for (const start of records.values()) {
    if (!start.neighbors.size) { isolated.push(start.node); continue; }
    if (seen.has(start)) continue;
    const queue = [start];
    seen.add(start);
    let links = 0;
    for (const item of queue) {
      links += item.targets.size;
      for (const neighbor of item.neighbors) {
        if (seen.has(neighbor)) continue;
        seen.add(neighbor);
        queue.push(neighbor);
      }
    }
    queue.sort((a, b) => byCategory(a.node, b.node));
    groups.push({items: queue, links});
  }
  groups.sort((a, b) => b.links - a.links || b.items.length - a.items.length || byCategory(a.items[0].node, b.items[0].node));
  return {groups, isolated: isolated.sort(byCategory)};
}

/** Place four cards per row below the connected components. @param {Step[]} nodes @param {number} top @param {Map<string,Point>} positions */
function dock(nodes, top, positions) {
  let bottom = top;
  for (let i = 0; i < nodes.length; i += 4) {
    const y = nextRow(i ? bottom + 28 : top);
    for (const [col, node] of nodes.slice(i, i + 4).entries()) {
      positions.set(node.id, {x: 16 + col * (CARD_WIDTH + 32), y});
      bottom = Math.max(bottom, y + boxHeight(node));
    }
  }
}

/** Lay out each component separately and snap its main handles, independent of child height. @param {Workflow} draft */
export function arrange(draft) {
  if (!draft.nodes.length) return draft;
  const {groups, isolated} = components(draft);
  const positions = new Map();
  let bottom = 0;
  for (const {items} of groups) {
    const g = new dagre.graphlib.Graph({multigraph: false, compound: false});
    g.setGraph({rankdir: "LR", ranker: "network-simplex", nodesep: 56, ranksep: 112, align: "UL", marginx: 16, marginy: 16});
    // Feeding Dagre its previous Y order can flip branches after a transform insertion.
    for (const {node} of items) g.setNode(node.id, {width: CARD_WIDTH, height: boxHeight(node)});
    for (const {node, targets} of items) for (const target of [...targets].sort()) g.setEdge(node.id, target, {});
    dagre.layout(g);
    const top = nextRow(bottom ? bottom + 64 : 16);
    for (const {node} of items) {
      const center = g.node(node.id);
      const x = snap(center.x - CARD_WIDTH / 2);
      const y = snap(top + center.y - 16 - boxHeight(node) / 2 + CARD_HEIGHT / 2) - CARD_HEIGHT / 2;
      positions.set(node.id, {x, y});
      bottom = Math.max(bottom, y + boxHeight(node));
    }
  }
  dock(isolated, bottom ? bottom + 72 : 16, positions);
  return {...draft, nodes: draft.nodes.map(node => ({...node, position: positions.get(node.id)}))};
}

/** Keep collapsed references below all visible steps without changing document order. @param {Workflow} draft @param {Workflow} visible */
export function arrangeVisible(draft, visible) {
  if (draft.nodes.length === visible.nodes.length) return {...draft, nodes: arrange(visible).nodes};
  const {nodes} = arrange(visible);
  const positions = new Map(nodes.map(n => [n.id, n.position]));
  const bottom = Math.max(0, ...nodes.map(n => n.position.y + boxHeight(n)));
  dock(draft.nodes.filter(n => !positions.has(n.id)).sort(byCategory), bottom ? bottom + 72 : 16, positions);
  return {...draft, nodes: draft.nodes.map(node => ({...node, position: positions.get(node.id)}))};
}

/** Traverse the two directions separately so sibling branches stay dim. @param {Link[]} edges @param {string} start */
export function lineage(edges, start) {
  const nodes = new Set([start]);
  const links = new Set();
  for (const [from, to] of [["from", "to"], ["to", "from"]]) {
    const queue = [start];
    const visited = new Set(queue);
    for (const current of queue) {
      for (const edge of edges) {
        if (endpoint(edge[from]).id !== current) continue;
        links.add(edge.id);
        const next = endpoint(edge[to]).id;
        if (!visited.has(next)) queue.push(next);
        visited.add(next);
        nodes.add(next);
      }
    }
  }
  return {nodes, links};
}

/** Mirror the server's physical port compatibility test. @param {object} output @param {object} input */
function matches(output, input) {
  return output && input && ["value_type", "semantic_type", "unit"].every(key => output[key] === input[key])
    && (output.sign_convention || "unsigned") === (input.sign_convention || "unsigned")
    && !(output.cardinality === "many" && input.cardinality === "one");
}

/** Resolve the physical unit of formula outputs and enforce the collector contracts. @param {Step} src @param {object} output @param {Step} dst @param {object} input */
function canFeed(src, output, dst, input) {
  if (!output || !input) return false;
  const unit = src.config?.unit;
  if (src.type === "custom.formula" && ["value", "total_w", "cockpit_w", "cabin_w"].includes(output.name) && unit && unit !== "W") {
    const semanticType = {"m²": "AreaM2", "°C": "TemperatureC", "K": "TemperatureK"}[unit] || "Scalar";
    output = {...output, unit, semantic_type: semanticType, sign_convention: "unsigned"};
  }
  if (!matches(output, input)) return false;
  const allowed = input.allowed_sources;
  // A physical transform must terminate at an explicitly contracted consumer.
  if (src.role === "transform" && !allowed?.length) return false;
  if (allowed?.length) return allowed.includes(`${src.type}.${output.name}`);
  return true;
}

/** Find an actual compatible port pair for append, reverse append or insertion. @param {Workflow} draft @param {Step} spec @param {object} intent */
export function portsFor(draft, spec, intent) {
  const {from, to} = intent;
  const source = from && endpoint(from);
  const target = to && endpoint(to);
  const src = source && draft.nodes.find(n => n.id === source.id);
  const dst = target && draft.nodes.find(n => n.id === target.id);
  const output = src?.outputs?.find(p => p.name === source.port);
  const input = dst?.inputs?.find(p => p.name === target.port);
  if (from && to) {
    if (!output || !input) return null;
    // Formulas are global in the registry, but can explicitly relay a signed W term.
    if (spec.type !== "custom.formula" &&
        (spec.role !== "transform" || !spec.inline_ports?.includes(output.semantic_type))) return null;
    // Other skin consumers require one shared global chain, never a local edge split.
    if (spec.type === "transform.temperature_bias" &&
        !["structure.skin_band", "transform.temperature_bias"].includes(dst.type)) return null;
  }
  const left = from && spec.inputs?.find(p => canFeed(src, output, spec, p));
  const right = to && spec.outputs?.find(p => canFeed(spec, p, dst, input));
  if ((from && !left) || (to && !right)) return null;
  return {left, right};
}

/** Validate the connection and identify the existing edges it preserves. @param {Workflow} draft @param {string} from @param {string} to */
function compatibleEdges(draft, from, to) {
  const source = endpoint(from);
  const target = endpoint(to);
  const origin = draft.nodes.find(n => n.id === source.id);
  const destination = draft.nodes.find(n => n.id === target.id);
  if (!origin || !destination || source.id === target.id) return null;
  const output = origin.outputs?.find(p => p.name === source.port);
  const input = destination.inputs?.find(p => p.name === target.port);
  if (!canFeed(origin, output, destination, input)) return null;
  if (draft.edges.some(e => e.from === from && e.to === to)) return null;
  let edges = input.cardinality === "many" ? draft.edges : draft.edges.filter(e => e.to !== to);
  if (destination.type === "loads.total_balance" && target.port === "heat_terms") {
    const totalPorts = new Set(["equipment_heat", "value", "total_w"]);
    const zonePorts = new Set(["cockpit_w", "cabin_w"]);
    if (totalPorts.has(source.port)) {
      edges = edges.filter(e => !(e.to === to && endpoint(e.from).id === source.id
        && (zonePorts.has(endpoint(e.from).port) || totalPorts.has(endpoint(e.from).port))));
    } else if (zonePorts.has(source.port)) {
      edges = edges.filter(e => !(e.to === to && endpoint(e.from).id === source.id && totalPorts.has(endpoint(e.from).port)));
    }
  }
  const descendants = new Set([target.id]);
  for (const id of descendants) {
    for (const edge of edges) if (endpoint(edge.from).id === id) descendants.add(endpoint(edge.to).id);
  }
  return descendants.has(source.id) ? null : edges;
}

/** Replace a single-writer input atomically. @param {Workflow} draft @param {string} from @param {string} to */
export function connect(draft, from, to) {
  const edges = compatibleEdges(draft, from, to);
  return edges && {...draft, edges: [...edges, {id: "edge_" + crypto.randomUUID(), from, to}]};
}

/** Find nearby free grid space when adding by click. @param {Step[]} nodes @param {Point} center @param {Step} spec */
function vacant(nodes, center, spec) {
  const x = snap(center.x - CARD_WIDTH / 2);
  const y = snap(center.y - CARD_HEIGHT / 2);
  for (let radius = 0; ; radius++) {
    for (let i = -radius; i <= radius; i++) {
      for (let j = -radius; j <= radius; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== radius) continue;
        const pos = {x: x + i * 128, y: y + j * 96};
        if (!nodes.some(node => Math.abs(node.position.x - pos.x) < CARD_WIDTH + 16
          && pos.y < node.position.y + boxHeight(node) + 20 && node.position.y < pos.y + boxHeight(spec) + 20)) return pos;
      }
    }
  }
}

/** Create a node and all requested edges as a single undoable change. @param {Workflow} draft @param {Step} spec @param {object} intent @param {Point} center */
export function createStep(draft, spec, intent, center) {
  if (alreadyPlaced(draft, spec)) return null;
  const original = intent.edgeId && draft.edges.find(edge => edge.id === intent.edgeId);
  if (intent.edgeId && (!original || original.from !== intent.from || original.to !== intent.to)) return null;
  const ports = portsFor(draft, spec, intent);
  if (!ports) return null;
  const id = "step_" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const config = structuredClone(spec.config ?? spec.default_config ?? {});
  let nodes = draft.nodes;
  if (intent.edgeId && spec.type === "custom.formula") {
    const srcId = endpoint(intent.from).id;
    const dstId = endpoint(intent.to).id;
    const dstNode = nodes.find(n => n.id === dstId);
    config.expression = portVariable(intent.from);
    config.target_zone = "inherit";
    const toTotalBalance = dstNode?.type === "loads.total_balance";
    if (!toTotalBalance) config.apply_to_total = false;
    const oldQualified = portVariable(intent.from);
    const oldAlias = oldQualified.split("__")[0];
    const singleSourceEdge = draft.edges.filter(e => endpoint(e.from).id === srcId && endpoint(e.to).id === dstId).length === 1;
    const oldNames = (singleSourceEdge ? [oldQualified, oldAlias, `${oldAlias}_w`, `${oldAlias}_value`] : [oldQualified])
      .filter(name => !CONTEXT_NAMES.has(name));
    const newVar = portVariable(`${id}.${ports.right.name}`);
    const refPattern = new RegExp(`\\b(?:${oldNames.map(v => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "g");
    nodes = nodes.map(n => {
      if (toTotalBalance && n.id === srcId && n.type?.startsWith("custom.")) {
        return {...n, config: {...n.config, apply_to_total: false}};
      }
      if (n.id === dstId && n.type === "custom.formula" && typeof n.config?.expression === "string" && refPattern.test(n.config.expression)) {
        return {...n, config: {...n.config, expression: n.config.expression.replace(refPattern, newVar)}};
      }
      return n;
    });
  }
  if (intent.copy) config.label = (config.label || spec.title) + " 副本";
  let position = {x: snap(center.x - CARD_WIDTH / 2), y: snap(center.y - CARD_HEIGHT / 2)};
  if (intent.edgeId && !intent.exact) {
    const src = nodes.find(n => n.id === endpoint(intent.from).id);
    const dst = nodes.find(n => n.id === endpoint(intent.to).id);
    const shift = Math.max(0, COLUMN * 2 - (dst.position.x - src.position.x));
    nodes = nodes.map(n => n.position.x >= dst.position.x && n !== src
      ? {...n, position: {...n.position, x: n.position.x + shift}} : n);
    center = {x: (src.position.x + dst.position.x + shift + CARD_WIDTH) / 2, y: center.y};
  }
  if (!intent.exact) position = vacant(nodes, center, spec);
  const node = {...spec, id, config, position, enabled: true};
  if (original && spec.role === "transform") {
    // Splitting a validated edge preserves its terminal identity, order and annotations.
    const edges = draft.edges.map(edge => edge === original ? {...edge, from: `${id}.${ports.right.name}`} : edge);
    edges.push({id: "edge_" + crypto.randomUUID(), from: original.from, to: `${id}.${ports.left.name}`});
    return {next: {...draft, nodes: [...nodes, node], edges}, id};
  }
  let next = {...draft, nodes: [...nodes, node], edges: draft.edges.filter(edge => edge.id !== intent.edgeId)};
  if (intent.from) next = connect(next, intent.from, `${id}.${ports.left.name}`);
  if (intent.to && next) next = connect(next, `${id}.${ports.right.name}`, intent.to);
  if (!intent.to && !intent.from && spec.type === "loads.equipment") {
    const collector = nodes.find(n => n.type === "loads.total_balance");
    if (collector) next = connect(next, id + ".equipment_heat", collector.id + ".heat_terms");
  }
  return next && {next, id};
}

/** Detect qualified and unambiguous short names bound by a formula input. @param {Link} edge @param {Step} target @param {Link[]} edges */
function formulaUses(edge, target, edges) {
  if (target.type !== "custom.formula") return false;
  const qualified = portVariable(edge.from);
  const alias = qualified.split("__")[0];
  const bindings = edges.filter(e => endpoint(e.to).id === target.id && endpoint(e.from).id === endpoint(edge.from).id);
  const names = bindings.length === 1 ? [qualified, alias, alias + "_w", alias + "_value"] : [qualified];
  const used = new Set(target.config?.expression?.match(/[a-zA-Z_][a-zA-Z_0-9]*/g));
  return names.some(name => !CONTEXT_NAMES.has(name) && used.has(name));
}

/** Restore surviving terminal links in document order. Legacy canvas calls supply edge IDs instead of the registry.
 * @param {Workflow} draft @param {string[]} ids @param {Step[]|string[]|Map<string,Step>} catalog */
export function removeSteps(draft, ids, catalog = []) {
  const deleting = new Set(ids);
  const legacy = Array.isArray(catalog) && typeof catalog[0] === "string";
  const removedEdges = new Set(legacy ? catalog : []);
  const entries = catalog.node_catalog ?? catalog;
  const specs = entries instanceof Map ? entries : new Map(legacy ? [] : entries.map(spec => [spec.type, spec]));
  const typed = draft.nodes.map(node => ({...node, ...specs.get(node.type)}));
  const index = new Map(typed.map(node => [node.id, node]));
  const bypass = new Map();
  for (const node of typed) {
    if (!deleting.has(node.id) || node.role !== "transform") continue;
    const incoming = draft.edges.filter(edge => endpoint(edge.to).id === node.id);
    const outgoing = draft.edges.filter(edge => endpoint(edge.from).id === node.id);
    if (incoming.length !== 1 || !outgoing.length || new Set(outgoing.map(edge => edge.from)).size !== 1)
      throw new RangeError("变换链断开或存在多个输入、输出端口，无法无损恢复。");
    const origin = endpoint(incoming[0].from);
    const source = index.get(origin.id);
    const input = node.inputs?.find(p => p.name === endpoint(incoming[0].to).port);
    const output = source?.outputs?.find(p => p.name === origin.port);
    if (!canFeed(source, output, node, input) || !node.outputs?.some(p => p.name === endpoint(outgoing[0].from).port))
      throw new RangeError("变换链的上游端口缺失或类型不匹配，无法恢复。");
    bypass.set(outgoing[0].from, incoming[0].from);
  }
  /** Follow deleted transforms only, preserving any surviving intermediate step. @param {string} from */
  function upstream(from) {
    const seen = new Set();
    while (bypass.has(from)) {
      if (seen.has(from)) throw new RangeError("变换链存在环路，无法恢复。");
      seen.add(from);
      from = bypass.get(from);
    }
    if (deleting.has(endpoint(from).id)) throw new RangeError("变换链的上游也将被删除，无法恢复。");
    return from;
  }
  for (const address of bypass.keys()) upstream(address);
  const nodes = draft.nodes.filter(node => !deleting.has(node.id));
  const edges = [];
  const restored = [];
  for (const edge of draft.edges) {
    const src = endpoint(edge.from), dst = endpoint(edge.to);
    if (deleting.has(dst.id)) continue;
    const target = index.get(dst.id);
    if (deleting.has(src.id) && target && formulaUses(edge, target, draft.edges))
      throw new RangeError("下游公式仍引用此分支，请先修改公式。");
    if (bypass.has(edge.from)) {
      const link = {...edge, from: upstream(edge.from)};
      restored.push(link);
      edges.push(link);
    } else if (deleting.has(src.id)) {
      const inlet = target?.inputs?.find(p => p.name === dst.port);
      if (!target || target.role === "transform" || inlet?.required_link || (inlet?.cardinality === "one" && !inlet.nullable))
        throw new RangeError("下游节点仍依赖此输入，删除将造成断链。");
    } else if (!removedEdges.has(edge.id)) {
      edges.push(edge);
    }
  }
  for (const link of restored) {
    const others = edges.filter(edge => edge !== link);
    const kept = compatibleEdges({nodes: typed, edges: others}, link.from, link.to);
    if (!kept || kept.length !== others.length)
      throw new RangeError("下游端口不兼容或存在重复连接，无法无损恢复。");
  }
  const removingBias = typed.some(n => deleting.has(n.id) && n.type === "transform.temperature_bias");
  for (const node of typed) {
    if (deleting.has(node.id)) continue;
    if (removingBias && node.enabled !== false && node.inputs?.some(p => p.required_link && p.name === "skin_temperature")
        && !edges.some(e => e.to === node.id + ".skin_temperature"))
      throw new RangeError("必要的蒙皮温度输入已断开，无法恢复全部下游边。");
    if (node.role === "transform" && draft.edges.some(e =>
      endpoint(e.from).id === node.id && deleting.has(endpoint(e.to).id))
      && !edges.some(e => endpoint(e.from).id === node.id))
      throw new RangeError("删除会使上游变换失去目标，请先移除该变换。");
  }
  return {...draft, nodes, edges};
}

/** Retain instance positions in the submitted workflow while omitting registry metadata. @param {Workflow} draft */
export function calculationInput(draft) {
  return {...draft, nodes: draft.nodes.map(({singleton, inputs, outputs, strategy_slots, category, group, icon, title,
    description, config_schema, available_variables, default_config, custom, role, inline_ports, ...node}) => node)};
}

/** Identify the display label including user overrides. @param {Step} node */
export const nameOf = node => node.config?.label || node.title || node.type;

/** Read strategy labels from the same catalog as the editor. @param {object} slot @param {object} strategies */
export function slotLabel(slot, strategies) {
  const id = strategies?.[slot.interface_id] || slot.default_strategy_id;
  const short = {max_projection_scan_1deg: "最大投影 1° 扫描", natural_radiation_v1: "自然对流+辐射",
    layer_reflection_absorption: "层间透射率", handoff_cold_factor_0_2: "冷天 0.2 修正"};
  return short[id] || slot.strategies?.find(item => item.id === id)?.title || slot.label;
}
