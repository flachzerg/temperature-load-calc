import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {runInNewContext} from "node:vm";
import {build} from "vite";
import {projectToVnext} from "../../../../packages/thermal-core/src/index.ts";
import {
  canSolveLocally, solveWorkflowLocally, getLocalNodeTrace, compareSchemesLocally, disposeLocalSolver,
} from "./solverRuntime.js";

const native = projectToVnext(JSON.parse(readFileSync(
  new URL("../../../../examples/handoff_cabin_20261220.json", import.meta.url), "utf8")));
const project = {...native, domain_id: "thermal_cabin"};
const focus = "air-ISAplus35-0", group = project.scenario_sets[0];
const short = {...project, scenario_sets: [{...group, scenarios: [group.scenarios[0], group.scenarios.find(s => s.id === focus)]}]};

test("Without Worker the scheduler solves, compares and traces the original snapshot in process", async () => {
  assert.equal(canSolveLocally(project), true);
  const input = structuredClone(project);
  const run = await solveWorkflowLocally(input, group.id, focus, "signed");
  assert.equal(run.signature, "signed");
  assert.equal(run.cases.length, 82);
  assert.equal(run.active_case_detail.total_w, 6998.57855438952);
  assert.equal((await getLocalNodeTrace(run, focus, "balance")).outputs[0].value, run.active_case_detail.total_w);
  input.model.internal_loads[0].equipment_w += 50;
  const trace = await getLocalNodeTrace({...run}, run.cases[0].scenario_id, "balance");
  assert.equal(trace.outputs[0].value, run.cases[0].total_w);
  const options = {scenarioSetId: group.id, scenarioId: focus, nodeId: "wall"};
  assert.deepEqual(await getLocalNodeTrace(project, options), run.active_case_detail.node_traces.wall);
  const base = {id: "A", name: "Base", project, run};
  const target = {...base, id: "B", project: input, run: await solveWorkflowLocally(input, {activeCaseId: focus})};
  const comparison = await compareSchemesLocally(base, target);
  assert.ok(Math.abs(comparison.active_case.delta_w - 50) < 1e-9);
  await assert.rejects(solveWorkflowLocally({...project, domain_id: "equipment_bay"}), /Unsupported/);
  await assert.rejects(getLocalNodeTrace(run, focus, "missing"), /missing/);
  await assert.rejects(solveWorkflowLocally(short, {signal: AbortSignal.abort()}), {name: "AbortError"});
  disposeLocalSolver();
});

/** Temporarily install a worker implementation without changing other test processes. */
function install(t, implementation) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", {configurable: true, value: implementation});
  t.after(() => {
    disposeLocalSolver();
    if (previous) Object.defineProperty(globalThis, "Worker", previous);
    else Reflect.deleteProperty(globalThis, "Worker");
  });
}

test("Correlate out-of-order replies, abort, late messages, worker failures and restart", async (t) => {
  const workers = [];
  class FakeWorker {
    messages = [];
    terminated = false;
    constructor(url, options) {
      assert.equal(url.pathname.endsWith("/solverWorker.ts"), true);
      assert.equal(options.type, "module");
      workers.push(this);
    }
    postMessage(data) { this.messages.push(structuredClone(data)); }
    terminate() { this.terminated = true; }
    reply(index, result) { this.onmessage({data: {id: this.messages[index].id, result}}); }
  }
  install(t, FakeWorker);
  const query = {scenarioId: focus, nodeId: "wall"};
  const first = getLocalNodeTrace(short, query), second = getLocalNodeTrace(short, query);
  const [worker] = workers;
  assert.equal(workers.length, 1);
  worker.reply(1, "second");
  worker.reply(0, "first");
  assert.deepEqual(await Promise.all([first, second]), ["first", "second"]);
  const controller = new AbortController();
  const cancelled = getLocalNodeTrace(short, {...query, signal: controller.signal});
  controller.abort();
  await assert.rejects(cancelled, {name: "AbortError"});
  worker.reply(2, "too late");
  const outstanding = getLocalNodeTrace(short, query);
  disposeLocalSolver();
  await assert.rejects(outstanding, /disposed/);
  assert.equal(worker.terminated, true);
  const restarted = getLocalNodeTrace(short, query);
  worker.onerror({message: "retired"});
  workers[1].onerror({message: "load failure"});
  await assert.rejects(restarted, /load failure/);
  assert.equal(workers[1].terminated, true);
  await assert.rejects(getLocalNodeTrace({...short, invalid: () => 1}, query), {name: "DataCloneError"});
  const unreadable = getLocalNodeTrace(short, query);
  workers[2].onmessageerror();
  await assert.rejects(unreadable, /decode/);
});

test("Vite resolves the public alias and bundles a worker that handles all three requests", async (t) => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const input = fileURLToPath(new URL("./solverRuntime.js", import.meta.url));
  const result = await build({root, logLevel: "error", build: {
    write: false, rollupOptions: {input: {runtime: input, core: "@thermal-core/index.ts"}, preserveEntrySignatures: "strict"},
  }});
  const files = [result].flatMap(r => r.output);
  const core = files.find(f => f.type === "chunk" && f.name === "core");
  assert.ok(core?.exports.includes("buildWorkbenchRun") && core.exports.includes("compareSchemes"));
  const asset = files.find(f => f.type === "asset" && /solverWorker.*\.js$/.test(f.fileName));
  assert.ok(asset, files.map(f => f.fileName).join(", "));
  class CompiledWorker {
    constructor() {
      this.scope = {postMessage: data => this.onmessage({data: structuredClone(data)})};
      runInNewContext(Buffer.from(asset.source).toString(), {self: this.scope, structuredClone});
    }
    postMessage(data) { this.scope.onmessage({data: structuredClone(data)}); }
    terminate() {}
  }
  install(t, CompiledWorker);
  const run = await solveWorkflowLocally(short, {activeCaseId: focus});
  assert.equal(run.active_case_detail.total_w, 6998.57855438952);
  assert.equal((await getLocalNodeTrace(short, group.id, focus, "wall")).outputs[0].value, run.active_case_detail.wall_w);
  const scheme = {id: "test", name: "Test", project: short, run};
  assert.equal((await compareSchemesLocally(scheme, scheme)).active_case.delta_w, 0);
  await assert.rejects(getLocalNodeTrace(short, focus, "badNode"), {name: "RangeError", message: /badNode/});
});
