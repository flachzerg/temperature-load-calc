/** Exercise real editor insertion and typed connection checks with the server's catalog. */
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import * as editor from "../frontend/src/workflow/graph.js";
import {branchOptions, insertBranch} from "../frontend/src/workflow/pipelineModel.js";
const {arrange, calculationInput, catalogFor, connect, createStep, endpoint, portsFor} = editor;

const input = process.stdin.isTTY ? "" : readFileSync(0, "utf8").trim();
const catalog = JSON.parse(input || execFileSync("uv", ["run", "--no-sync", "python", "-m", "temperature_load", "workflow", "list"],
  {cwd: new URL("../", import.meta.url), encoding: "utf8", maxBuffer: 8 * 1024 * 1024}));
const specs = new Map(catalogFor(catalog.node_catalog).map(node => [node.type, node]));
const draft = catalog.presets[0].workflow;
const graph = arrange({...draft, nodes: draft.nodes.map(node => ({...node, ...specs.get(node.type)}))});

/** Insert a configured node via the production editor action. */
function put(current, type, intent, config) {
  const spec = specs.get("custom." + type);
  return createStep(current, {...spec, config: {...spec.default_config, ...config}}, intent, {x: 0, y: 0}).next;
}

/** Split one real edge with an identity formula. */
function insert(current, edge) {
  return put(current, "formula", {...edge, edgeId: edge.id}, {});
}

/** Assert occupied boxes, including strategy children, remain separate. @param {object} layout */
function checkLayout(layout) {
  const {nodes, edges} = layout;
  const height = node => node.strategy_slots?.length ? 172 : 80;
  const wired = new Set(edges.flatMap(edge => [endpoint(edge.from).id, endpoint(edge.to).id]));
  const bottom = Math.max(...nodes.filter(n => wired.has(n.id)).map(n => n.position.y + height(n)));
  for (const [index, node] of nodes.entries()) {
    const {x, y} = node.position;
    assert.ok(Number.isFinite(x) && Number.isFinite(y), node.id);
    assert.equal(x % 16, 0);
    assert.equal((y + 40) % 16, 0, node.id + " handle");
    if (!wired.has(node.id)) assert.ok(y >= bottom + 72, node.id + " dock");
    for (const other of nodes.slice(index + 1)) {
      assert.ok(Math.abs(x - other.position.x) >= 224 || y + height(node) <= other.position.y
        || other.position.y + height(other) <= y, node.id + " overlaps " + other.id);
    }
  }
  assert.deepEqual(arrange(layout).nodes.map(n => n.position), nodes.map(n => n.position), "repeat layout");
  const layer = id => nodes.find(n => n.id === id).position;
  assert.equal(layer("n02").x, layer("n16").x);
  assert.ok(layer("n02").y >= Math.max(...nodes.filter(n => wired.has(n.id) && !["n02", "n04"].includes(n.id))
    .map(n => n.position.y + height(n))) + 64);
}

/** Exercise the same projection and transactions as the live canvas. */
function checkEditor() {
  assert.equal(graph.nodes.length, 22);
  checkLayout(graph);
  const main = editor.visibleGraph(graph);
  assert.equal(main.nodes.length, 14);
  checkLayout(arrange(main));
  assert.deepEqual(arrange(main), main);
  assert.deepEqual(editor.arrangeVisible(graph, main), graph);
  const docks = graph.nodes.filter(n => editor.REFERENCE_NODE_TYPES.has(n.type));
  assert.deepEqual([...new Set(docks.map(n => n.position.x))].sort((a, b) => a - b), [16, 272, 528, 784]);
  assert.equal(new Set(docks.map(n => n.position.y)).size, 2);
  const withExtra = put(graph, "heat_source", {}, {});
  const arranged = editor.arrangeVisible(withExtra, editor.visibleGraph(withExtra));
  assert.equal(arranged.nodes.length, 23);
  assert.ok(arranged.nodes.filter(n => editor.REFERENCE_NODE_TYPES.has(n.type))
    .every(n => n.position.y >= arranged.nodes.at(-1).position.y + 80 + 72));
  assert.deepEqual(editor.arrangeVisible(arranged, editor.visibleGraph(arranged)), arranged);
  const reversed = arrange({...draft, nodes: draft.nodes.toReversed(), edges: draft.edges.toReversed()});
  assert.deepEqual(reversed.nodes.map(n => n.position).reverse(), graph.nodes.map(n => n.position));
  const unplaced = {...graph, nodes: graph.nodes.map(({position, ...node}) => node)};
  const start = arrange(unplaced);
  checkLayout(start);
  assert.deepEqual(editor.arrangeVisible(start, editor.visibleGraph(start)), start);
  assert.ok(unplaced.nodes.every(n => !("position" in n)));
  assert.equal(editor.visibleGraph(graph, {showAllSteps: true}).nodes.length, 22);
  assert.equal(editor.visibleGraph(graph, {issues: {n01: "error"}, selected: "n03", tracked: "n05"}).nodes.length, 17);
  const connected = connect(graph, "n16.cabin_temperature", "n10.cabin_temperature");
  assert.equal(editor.visibleGraph(connected).nodes.length, 15);
  assert.deepEqual(arrange({nodes: [], edges: []}), {nodes: [], edges: []});
  const cycle = arrange({...main, edges: [...main.edges, {from: "n04.out", to: "n02.in"},
    {from: "n01.out", to: "n19.in"}, {from: "n16.out", to: "n16.in"}]});
  checkLayout(cycle);

  const intent = id => ({...graph.edges.find(edge => edge.id === id), edgeId: id});
  const heat = intent("e19_20"), skin = intent("e17_07");
  const choices = edge => [...specs.values()].filter(spec => portsFor(graph, spec, edge)).map(spec => spec.type).sort();
  assert.deepEqual(choices(heat), ["custom.formula", "transform.heat_scale"]);
  assert.deepEqual(choices(skin), ["transform.temperature_bias"]);
  assert.deepEqual(choices({...skin, from: "n16.ambient_temperature"}), []);
  assert.deepEqual(choices(intent("e17_15")), []);
  assert.deepEqual(choices(intent("e07_13")), []);
  assert.equal(portsFor(graph, {...specs.get("transform.heat_scale"), inline_ports: ["TemperatureC"]}, heat), null);
  for (const type of ["custom.scale_factor", "custom.heat_source"]) {
    assert.equal(createStep(graph, specs.get(type), heat, {x: 0, y: 0}), null);
  }
  for (const [edge, type, defaults] of [[heat, "transform.heat_scale", {label: "支路热流倍率", factor: 1}],
    [skin, "transform.temperature_bias", {label: "温度偏置", offset_k: 0}]]) {
    const {id, next} = createStep(graph, specs.get(type), edge, {x: 0, y: 0});
    checkLayout(arrange(next));
    assert.deepEqual(next.nodes.at(-1).config, defaults);
    assert.ok(next.edges.some(e => e.from === edge.from && e.to === id + ".input"));
    assert.ok(next.edges.some(e => e.from === id + ".output" && e.to === edge.to));
    assert.equal(editor.visibleGraph(next).nodes.length, 15);
    assert.ok(!("role" in calculationInput(next).nodes.at(-1)));
    assert.ok(!("inline_ports" in calculationInput(next).nodes.at(-1)));
    if (edge === skin) assert.equal(connect(next, "n16.ambient_temperature", id + ".input"), null);
    const restored = editor.removeSteps(next, [id]);
    assert.deepEqual(restored.edges, graph.edges);
    assert.deepEqual(editor.removeSteps(next, [id], [edge.edgeId]).edges, graph.edges);
    const disconnected = editor.removeSteps(next, [], [edge.edgeId]);
    assert.equal(disconnected.nodes.length, 23);
    assert.ok(!disconnected.edges.some(e => e.id === edge.edgeId));
    assert.equal(restored.nodes.length, 22);
    assert.equal(next.nodes.length, 23);
    const last = next.edges.find(e => e.from === id + ".output");
    const chain = createStep(next, specs.get(type), {...last, edgeId: last.id}, {x: 0, y: 0});
    assert.deepEqual(editor.removeSteps(chain.next, [id, chain.id]).edges, graph.edges);
    const oneLeft = editor.removeSteps(chain.next, [id]);
    assert.ok(oneLeft.edges.some(e => e.from === edge.from && e.to === chain.id + ".input"));
    assert.deepEqual(editor.removeSteps(oneLeft, [chain.id]).edges, graph.edges);
  }
  checkSharedBias();
  // Verify legacy React Flow edges normalize cleanly without dropping extra metadata or colliding IDs.
  const normalized = editor.normalizeEdges([
    {source: "n01", sourceHandle: "out", target: "n02", targetHandle: "in", customTag: "keep"},
    {source: "n01", sourceHandle: "out", target: "n02", targetHandle: "in"},
  ]);
  assert.equal(normalized[0].from, "n01.out");
  assert.equal(normalized[0].to, "n02.in");
  assert.equal(normalized[0].customTag, "keep");
  assert.notEqual(normalized[0].id, normalized[1].id);
}

/** Verify fan-out, chains, metadata, formula bindings and atomic failure with the production catalog. */
function checkSharedBias() {
  const original = {...graph, edges: graph.edges.map((edge, i) => ({...edge, style: {order: i}, label: "原始边 " + i}))};
  const global = draft => branchOptions(draft, specs).find(o => o.scope === "global");
  const local = draft => branchOptions(draft, specs).find(o => o.scope === "local");
  const first = insertBranch(original, global(original), {config: {offset_k: 7}});
  const outlets = first.next.edges.filter(e => e.from === first.id + ".output");
  assert.equal(outlets.length, 5);
  assert.ok(local(first.next).reason);
  assert.ok(global(insertBranch(original, local(original)).next).reason);
  assert.deepEqual(editor.removeSteps(first.next, [first.id], specs), original);
  const raw = calculationInput(first.next);
  assert.deepEqual(editor.removeSteps(raw, [first.id], [...specs.values()]), calculationInput(original));
  const chain = insertBranch(first.next, global(first.next));
  assert.deepEqual(editor.removeSteps(chain.next, [chain.id]), first.next);
  assert.deepEqual(editor.removeSteps(chain.next, [first.id, chain.id]), original);
  const surviving = editor.removeSteps(chain.next, [first.id]);
  assert.deepEqual(editor.removeSteps(surviving, [chain.id]), original);
  const broken = {...first.next, edges: first.next.edges.slice(0, -1)};
  const missing = {...first.next, edges: first.next.edges.filter(e => e !== outlets[0])};
  const invalid = {...first.next, edges: first.next.edges.map(e => e === outlets[4] ? {...e, to: "n21.structural_heat"} : e)};
  const duplicate = {...first.next, edges: [...first.next.edges, {...outlets[1], id: "duplicate"}]};
  for (const draft of [broken, missing, invalid, duplicate]) {
    const before = structuredClone(draft);
    assert.throws(() => editor.removeSteps(draft, [first.id]), /恢复/);
    assert.deepEqual(draft, before);
  }
  const source = put(original, "heat_source", {}, {});
  const id = source.nodes.at(-1).id;
  for (const expression of [id, id + "_w", editor.portVariable(id + ".value")]) {
    const formula = put(source, "formula", {from: id + ".value"}, {expression});
    const before = structuredClone(formula);
    assert.throws(() => editor.removeSteps(formula, [id]), /公式/);
    assert.deepEqual(formula, before);
  }
}

if (!input) {
  checkEditor();
  console.log("Workflow graph checks passed (22/14 nodes, layout, projection, typed insertion and restoration).");
} else if (catalog.links) {
  const extra = catalog.extra.map(node => ({...specs.get(node.type), ...node}));
  const nodes = [...graph.nodes, ...extra];
  const accepted = catalog.links.map(([from, to]) => Boolean(connect({nodes, edges: []}, from, to)));
  console.log(JSON.stringify({accepted}));
} else {
  const source = put(graph, "heat_source", {}, {cockpit_w: 250, cabin_w: 150, apply_to_total: true});
  const before = put(source, "scale_factor", {from: source.nodes.at(-1).id + ".value"}, {factor: 1.1});
  const after = put(graph, "scale_factor", {from: "n20.total_heat"}, {factor: 1.1});
  const relay = insert(graph, graph.edges.find(edge => edge.id === "e19_20"));
  const short = structuredClone(relay);
  short.nodes.at(-1).config.expression = "n19";
  const nested = insert(short, short.edges.find(edge => edge.from === "n19.personnel_heat"));
  const graphs = [graph, before, insert(before, before.edges.at(-1)), after, insert(after, after.edges.at(-1)), relay, nested];
  console.log(JSON.stringify({graphs: graphs.map(calculationInput)}));
}
