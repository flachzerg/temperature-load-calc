/** Exercise rail rendering and schema edits independently of a running API or browser. */
import assert from "node:assert/strict";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {createElement as element} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {build, createServer} from "vite";
import {writeBinding} from "../forms/bindings.js";
import {activeSet, appendEntity, primaryField, stepProps} from "./productionModel.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const field = {name: "gain", label: "增益", type: "number", default: 0.025, binding: {scope: "model", field: "gain"}};
const samples = {id: "samples", key: "code", label: "样本", fields: [
  {...field, binding: {scope: "entity", owner_type: "samples", field: "gain"}},
  {label: "状态", type: "boolean", default: true, binding: {scope: "entity", owner_type: "samples", field: "enabled"}},
]};
const cases = {id: "cases", scope: "scenario", label: "测试点",
  fields: [{...field, binding: {scope: "scenario", owner_type: "cases", field: "gain"}}]};
const project = {model: {gain: 0.025, samples: [{code: "samples-1", gain: 0.02}]},
  scenario_sets: [{id: "first", scenarios: [{id: "a", gain: 8}]}, {id: "second", scenarios: [{id: "b", gain: 9}]}]};
const current = {scenario_id: "b", label: "测试点 B", result: 12.5};
const catalog = {model_fields: [field], entity_schemas: [samples, cases],
  view_projection: {metrics: [{key: "result", label: "读数", unit: "V"}]}};

test("schema defaults, custom keys, fractional steps and scenario ownership", () => {
  const next = appendEntity(project, samples);
  assert.deepEqual(next.model.samples.at(-1), {code: "samples-2", enabled: true, gain: 0.025});
  assert.equal(project.model.samples.length, 1);
  const set = activeSet(project, current);
  const inserted = appendEntity(project, cases, set);
  assert.equal(inserted.scenario_sets[0], project.scenario_sets[0]);
  assert.deepEqual(inserted.scenario_sets[1].scenarios.at(-1), {id: "cases-1", gain: 0.025});
  const context = {rowId: "samples-1", rowKey: "code"};
  const primary = primaryField(samples.fields, samples.key);
  const props = stepProps(project, primary, context);
  assert.equal(props.value, 0.02);
  assert.equal(stepProps(project, field).precision, 3);
  assert.equal(writeBinding(project, primary.binding, 0.03, context).model.samples[0].gain, 0.03);
  assert.equal(project.model.samples[0].gain, 0.02);
});

test("the standalone rail bundles to ESM and scoped CSS without writing dist", async () => {
  const bundle = await build({root, configFile: false, logLevel: "warn", build: {write: false, rollupOptions: {
    input: root + "src/workbench/production/index.js", preserveEntrySignatures: "strict",
    external: [/^@\/components\/ui\//, /^react(\/|$)/, "lucide-react"],
  }}});
  const outputs = [bundle].flat().flatMap(result => result.output);
  assert.ok(outputs.some(item => item.type === "chunk" && item.exports.includes("TnoProductionRail")));
  assert.ok(outputs.some(item => item.fileName.endsWith(".css") && item.source.includes(".tno-hover-card")));
});

test("ESM barrel, registered UI components and both rail modes render together", async () => {
  const server = await createServer({root, configFile: false, resolve: {alias: {"@": root + "src"}},
    optimizeDeps: {noDiscovery: true, include: []}, server: {middlewareMode: true, watch: null, hmr: false}});
  try {
    const ui = await server.ssrLoadModule("/src/workbench/production/index.js");
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const props = {cases: [current], current, view: catalog.view_projection, generic: true, fleetCatalog: {presets: []},
      casesContent: "Case list", productionContent: element(ui.GenericProductionLines, {project, current, catalog})};
    for (const [collapsed, railTab] of [[false, "lines"], [false, "cases"], [true, "lines"]]) {
      const html = renderToStaticMarkup(element(TooltipProvider, {}, element(ui.TnoProductionRail, {...props, collapsed, railTab})));
      assert.ok(html.includes('data-testid="tno-fleet-catalog-trigger"'));
      assert.equal(html.includes("Case list"), true);
      assert.equal(html.includes('class="tno-lines-scroll" hidden=""'), collapsed || railTab !== "lines");
      assert.equal(html.includes('class="tno-cases-pane" hidden=""'), collapsed || railTab !== "cases");
      assert.equal(html.includes("12.5 V"), !collapsed && railTab === "lines");
      assert.equal(html.match(/data-tno-line=/g)?.length ?? 0, 3);
      assert.equal(html.match(/data-tno-step="inc"/g)?.length ?? 0, 3);
      assert.equal(html.includes("tno-add-entity-card"), true);
    }
    for (const [ratio, activeCount, expected] of [[0.49, undefined, 5], [2, undefined, 10], [1, 0, 0]]) {
      const meter = renderToStaticMarkup(element(ui.TnoSegmentedMeter, {ratio, activeCount, label: "test"}));
      assert.equal(meter.match(/data-lit=/g)?.length ?? 0, expected);
    }
  } finally {
    await server.close();
  }
});
