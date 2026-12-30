/** Exercise the envelope geometry, solver joins and atomic scenario interchange without a DOM. */
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {compileFunction} from "node:vm";
import {test} from "node:test";
import {
  envelopeExtremes, envelopeModel, joinScenarios, layoutLabels, normalizeCamera, projectPoints, projection, uaNumerator,
} from "../frontend/src/workflow/envelopeModel.js";
import {editScenario, parseScenarioCsv, scenarioNumber, serializeScenarioCsv} from "../frontend/src/workflow/scenarioCsv.js";

const sample = JSON.parse(readFileSync(new URL("../examples/handoff_cabin_20261220.json", import.meta.url), "utf8"));
const inputs = sample.scenario_sets[0].scenarios;
const ground = inputs[0], flight = inputs.find(row => row.mode === "flight");

/** Make a solved test point. @param {string} id @param {object} fields */
function point(id, fields = {}) {
  return {scenario_id: id, mode: "flight", altitude_m: 0, weather: "ISA", ambient_c: 15, t_skin_c: 17,
    total_w: 20, cabin_w: 2, cockpit_w: 18, ua_total_w_k: 93, ...fields};
}

test("constant axes, singleton, zero load and one-sided bounds", () => {
  for (const total_w of [0, 0.1, -0.1, 100, -100]) {
    const model = envelopeModel([point("only", {total_w})]);
    assert.deepEqual(model.points[0].xyz, [.5, .5, .5]);
    assert.equal(model.zero, total_w === 0 ? .5 : null);
    for (const [lo, hi] of model.bounds) assert.ok(hi > lo);
  }
  const rows = [point("a", {total_w: 0}), point("b", {total_w: 0})];
  assert.equal(envelopeModel(rows).zero, .5);
  assert.equal(envelopeModel([point("a"), point("b", {total_w: -20})]).zero, .5);
  assert.equal(envelopeModel([point("a"), point("b", {total_w: 2000})]).zero, null);
  for (const z of ["total_w", "cockpit_w", "cabin_w"]) {
    const model = envelopeModel(rows, {x: "t_skin_c", z});
    assert.equal(model.unit, "W");
    assert.equal(model.points[0].value, rows[0][z]);
  }
});

test("undefined UA is omitted, robust clipping preserves signed measurements", () => {
  const missing = [point("missing", {ua_total_w_k: null}), point("zero", {zero_delta_t: true})];
  const z = "ua_total_w_k";
  assert.deepEqual(envelopeModel(missing, {z}).points, []);
  assert.equal(envelopeModel(missing).points.length, 2);
  const rows = [...missing, point("regular"), point("second", {[z]: 101}),
    point("huge", {[z]: 1e9, small_delta_t: true}), point("negative", {[z]: -1e9, small_delta_t: true})];
  const robust = envelopeModel(rows, {z});
  assert.equal(robust.unit, "W/K");
  assert.equal(robust.zero, .5);
  assert.ok(robust.bounds[2][1] < 1000);
  assert.deepEqual(robust.points.filter(p => p.clipped).map(p => [p.value, p.xyz[2]]), [[1e9, 1], [-1e9, 0]]);
  assert.equal(envelopeModel(rows, {z, robust: false}).points.some(p => p.clipped), false);
  assert.equal(envelopeModel([point("a"), point("b", {[z]: 1e8})], {z}).points[1].clipped, true);
});

test("unordered complete cells only, with no bridging across modes, holes, crossings or duplicates", () => {
  const a = point("a"), b = point("b", {weather: "hot", ambient_c: 30});
  const c = {...b, scenario_id: "c", altitude_m: 1000}, d = {...a, scenario_id: "d", altitude_m: 1000};
  const rows = [d, b, a, c];
  const model = envelopeModel(rows);
  assert.equal(model.triangles.length, 2);
  assert.equal(model.tracks.length, 2);
  for (const line of model.tracks) assert.ok(line[0].row.altitude_m < line[1].row.altitude_m);
  for (const patch of [{mode: "ground"}, {ambient_c: 10}, {pending: true}, {altitude_m: 500}]) {
    assert.equal(envelopeModel([a, b, {...c, ...patch}, d]).triangles.length, 0);
  }
  assert.equal(envelopeModel([a, b, c]).triangles.length, 0);
  assert.equal(envelopeModel([...rows, {...a, scenario_id: "dup"}]).triangles.length, 0);
  const middle = point("middle", {weather: "middle", ambient_c: 22});
  const repeated = [middle, {...middle, scenario_id: "middle-2"}, {...middle, scenario_id: "middle-3", altitude_m: 1000},
    {...middle, scenario_id: "middle-4", altitude_m: 1000}];
  const ambiguous = envelopeModel([...rows, ...repeated]);
  assert.equal(ambiguous.points.length, 8);
  assert.equal(ambiguous.triangles.length, 0);
  assert.equal(envelopeModel([a, b, {...c, zero_delta_t: true}, d], {z: "ua_total_w_k"}).triangles.length, 0);
  assert.equal(envelopeModel([...rows, point("extra", {weather: "other", altitude_m: 9000})]).triangles.length, 2);
  const reference = envelopeModel(inputs.map(row => point(row.id, row)));
  assert.ok(reference.triangles.length > 80);
  for (const face of reference.triangles) assert.equal(new Set(face.map(p => p.row.mode)).size, 1);
});

test("nullable extreme categories, independent hits and non-overlapping callouts for coincident vertices", () => {
  const rows = [point("b", {cold: true}), point("a")];
  assert.equal(envelopeExtremes(rows).ground_hot, null);
  assert.equal(envelopeExtremes([{...rows[0], mode: "ground"}]).air_hot, null);
  assert.equal(envelopeExtremes([rows[1]]).cold_extreme, null);
  assert.equal(envelopeExtremes(rows).cold_extreme.scenario_id, "b");
  assert.deepEqual(normalizeCamera({yaw: -100, pitch: 110, zoom: 0}), {view: "3d", yaw: -85, pitch: 85, zoom: .55});
  for (const view of ["3d", "xy", "yz", "xz"]) {
    const targets = projectPoints(envelopeModel(rows).points, projection({view}));
    assert.deepEqual(targets.map(p => p.id), ["a", "b"]);
    assert.notEqual(targets[0].x, targets[1].x);
    assert.ok(targets.every(p => [p.x, p.y, p.depth].every(Number.isFinite)));
    const labels = layoutLabels([0, 1, 2].map(() => ({point: targets[0]})));
    assert.equal(new Set(labels.map(label => label.y)).size, 3);
  }
});

test("input/result joins never reuse removed, new or edited cases, and Appendix A ignores applied power", () => {
  const solved = {...ground, scenario_id: ground.id, total_w: 999};
  const rows = joinScenarios([flight, ground], [solved, point("deleted")]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].pending, true);
  assert.equal(rows[0].total_w, undefined);
  assert.equal(rows[1].total_w, 999);
  assert.equal(joinScenarios([{...ground, altitude_m: 5500.5}], [solved])[0].total_w, undefined);
  assert.equal(joinScenarios(null, [solved])[0], solved);
  assert.equal(uaNumerator({structural_w: 99, structural_applied_w: 888,
    ua_numerator_breakdown: {wall_w: 5, floor_w: -8, partition_w: 2}}), -1);
  assert.equal(uaNumerator({structural_w: 99}), null);
});

test("reference inputs and quoted RFC 4180 fields round-trip exactly, preserving manual labels", () => {
  const manual = {...flight, id: 'a,"b"', label: '测试 "甲",\r\n乙', weather: 'a,"b"', altitude_m: 5500.512345678901};
  const rows = [...inputs, manual];
  const csv = serializeScenarioCsv(rows);
  assert.ok(csv.startsWith("\uFEFFid,label,mode,weather,altitude_m,ambient_c,cabin_c,mach,cold\r\n"));
  assert.deepEqual(parseScenarioCsv(csv), rows);
  assert.equal(parseScenarioCsv(csv.slice(1).trimEnd())[0].mach, null);
  assert.equal(editScenario(manual, {weather: "ISA"}).label, manual.label);
  assert.equal(editScenario(ground, {altitude_m: 1500}).label, "地面 " + ground.weather + " | 1500 m");
  assert.equal(editScenario(flight, {mode: "ground"}).mach, null);
  assert.equal(editScenario(ground, {mode: "flight"}).mach, 0);
  assert.equal(editScenario(ground, {id: "renamed"}).id, ground.id);
});

test("whole-batch rollback on malformed, duplicate, incomplete or invalid input", () => {
  const good = serializeScenarioCsv([ground]);
  let committed = [ground];
  for (const line of ['"unfinished', '"a"x', 'bad"quote', "missing,fields", ",x,ground,a,1,1,1,,false",
    "x,,ground,a,0,0,0,,yes", "x,,ground,a,0,0,0,0,true", "x,,flight,a,1,1,1,,true",
    "x,,flight,a,1,1,1,2.1,true", "x,,ground,a,1,NaN,1,,true", "x,,air,a,1,1,1,,true",
    "x,,flight,a,1,1,1,1,false\r", good.split("\r\n")[1]]) {
    assert.throws(() => { committed = parseScenarioCsv(good + line); }, /第 3 条记录/);
    assert.deepEqual(committed, [ground]);
  }
  assert.throws(() => parseScenarioCsv("wrong"), /表头/);
  assert.throws(() => parseScenarioCsv(good.split("\r\n")[0]), /至少/);
  for (const [key, lo, hi] of [["altitude_m", -500, 15000], ["ambient_c", -100, 100], ["cabin_c", -40, 60], ["mach", 0, 2]]) {
    for (const value of [lo, hi]) assert.equal(scenarioNumber(key, String(value)), value);
    for (const value of [lo - .01, hi + .01, "", "0xff", "Infinity", "1e500"]) assert.throws(() => scenarioNumber(key, value), RangeError);
  }
});

// Opt-in smoke check with the existing frontend toolchain. All generated code stays in memory.
if (process.argv.includes("--render")) test("JSX and CSS parse, legacy and editable envelopes render", async () => {
  const frontend = createRequire(new URL("../frontend/package.json", import.meta.url));
  const viaVite = createRequire(frontend.resolve("vite"));
  const {rolldown} = viaVite("rolldown");
  const css = viaVite("lightningcss");
  const entry = fileURLToPath(new URL("../frontend/src/workflow/Envelope.jsx", import.meta.url));
  const bundle = await rolldown({
    input: entry,
    resolve: {alias: {"@": fileURLToPath(new URL("../frontend/src", import.meta.url))}},
    external: ["react", "react-dom", "react/jsx-runtime", "lucide-react", "radix-ui", "clsx", "tailwind-merge", "class-variance-authority"],
    plugins: [{
      name: "validate-styles",
      /** Parse every imported stylesheet before rendering its component. @param {string} id */
      load(id) {
        if (!id.endsWith(".css")) return null;
        const {warnings} = css.transform({filename: id, code: readFileSync(id), errorRecovery: false});
        assert.deepEqual(warnings, []);
        return {code: "export {};", moduleType: "js"};
      },
    }],
  });
  const {output} = await bundle.generate({format: "cjs"});
  await bundle.close();
  assert.equal(output.length, 1);
  const module = {exports: {}};
  compileFunction(output[0].code, ["require", "module", "exports"])(frontend, module, module.exports);
  const {EnvelopeView, HeatFlowSankey} = module.exports;
  assert.equal(typeof HeatFlowSankey, "function");
  const {renderToStaticMarkup} = frontend("react-dom/server");
  const {createElement} = frontend("react");
  const result = {scenario_set_id: "current", cases: inputs.map((row, index) => point(row.id, {...row, status: "passed", total_w: index - 40}))};
  const replaced = renderToStaticMarkup(createElement(EnvelopeView, {
    scenarioSet: {id: "replacement", scenarios: [ground]}, result, stale: true,
  }));
  assert.doesNotMatch(replaced, /class="ev-point"/);
  assert.match(replaced, /待计算/);
  for (const scenarioSet of [undefined, {scenarios: [...inputs, {...ground, id: "new"}]}]) {
    const html = renderToStaticMarkup(createElement(EnvelopeView, {scenarioSet, result, currentCaseId: ground.id,
      stale: !!scenarioSet, onCommitScenarios() {}, onPivot() {}}));
    assert.doesNotMatch(html, /NaN|Infinity|\u00b7/);
    assert.equal(html.match(/class="ev-point"/g).length, 82);
    assert.equal(html.match(/class="[^"]*\benvelope-kpi\b[^"]*"/g).length, 3);
    assert.match(html, /零热流基准面 Z = 0 W/);
    if (scenarioSet) {
      assert.match(html, /待计算/);
      assert.match(html, /重新计算全部工况/);
      assert.equal(html.match(/data-field="altitude_m"/g).length, 83);
    } else assert.match(html, /data-sort="total_w"/);
  }
});
