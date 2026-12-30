/** Compile only the pipeline with Vite's JSX/CSS processors and render real cards without writing bundle files. */
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {createRequire, registerHooks} from "node:module";
import {fileURLToPath} from "node:url";
import {projectModules} from "../frontend/src/workflow/pipelineModel.js";

const require = createRequire(new URL("../frontend/package.json", import.meta.url));
const {build} = require("vite");
const {transform} = createRequire(require.resolve("vite"))("lightningcss");
const {createElement} = require("react");
const {renderToStaticMarkup} = require("react-dom/server");
const frontendRoot = new URL("../frontend/", import.meta.url);
const root = new URL("../frontend/src/workflow/", import.meta.url);
const jsx = new URL("ModularPipeline.jsx", root);
const css = new URL("modular-pipeline.css", root);
const code = readFileSync(jsx, "utf8");
const style = readFileSync(css);
for (const source of [code, style.toString(), readFileSync(new URL("pipelineModel.js", root), "utf8")]) {
  assert.doesNotMatch(source, /\u00b7/);
}
const sheet = transform({filename: fileURLToPath(css), code: style});
assert.deepEqual(sheet.warnings, []);
const bundle = await build({
  root: fileURLToPath(frontendRoot),
  logLevel: "silent",
  build: {
    ssr: fileURLToPath(jsx),
    write: false,
    rolldownOptions: {output: {format: "es"}},
  },
});
const compiled = bundle.output[0].code;
const virtualUrl = new URL("__modular_pipeline_ssr__.mjs", root);
const hooks = registerHooks({
  /** Resolve the in-memory SSR module within frontend so external Node packages resolve identically. @param {string} url @param {object} context @param {Function} next */
  resolve(url, context, next) {
    if (url === virtualUrl.href) return {url, shortCircuit: true};
    return next(url, context);
  },
  /** Serve the compiled SSR source directly from memory without writing files. @param {string} url @param {object} context @param {Function} next */
  load(url, context, next) {
    if (url === virtualUrl.href) return {format: "module", shortCircuit: true, source: compiled};
    return next(url, context);
  },
});
const {ModularPipeline} = await import(virtualUrl.href);
hooks.deregister();
const data = JSON.parse(execFileSync("uv", ["run", "--no-sync", "python", "-m", "temperature_load", "workflow", "list"],
  {cwd: new URL("../", import.meta.url), encoding: "utf8", maxBuffer: 8 * 1024 * 1024}));
const catalog = data.node_catalog;
const draft = data.presets[0].workflow;
draft.nodes.push({id: "external", type: "thermal.meter", title: "测量模块"},
  {id: "factor", type: "transform.heat_scale", config: {factor: 1.5}}, {id: "device", type: "loads.equipment"});
const expandedModules = new Set(projectModules(draft, catalog).flatMap(stage => stage.modules.map(m => m.id)));
const current = {label: "测试工况", total_w: 83, cockpit_w: 2, cabin_w: 81, ua_total_w_k: null, sankey: {sources: []}};
const traces = {n15: {outputs: [{name: "Φ_glazing", value: -35, unit: "W"}, {name: "Φ_sol", value: 118, unit: "W"}]}};
const html = renderToStaticMarkup(createElement(ModularPipeline, {draft, catalog, current, traces, expandedModules}));
assert.equal(html.match(/data-stage="/g).length, 3);
assert.equal(html.match(/data-module-icon="/g).length, 10);
assert.equal(html.match(/data-strategy-slot="/g).length, 9);
assert.deepEqual([...html.matchAll(/data-toggle-node="([^"]+)"/g)].map(match => match[1]),
  ["n22", "external", "factor", "device"]);
assert.equal(html.match(/data-step-node="/g).length, 26);
assert.match(html, /118 W/);
assert.match(html, /-35 W/);
assert.match(html, /未计入总热平衡/);
const stale = renderToStaticMarkup(createElement(ModularPipeline, {draft, catalog, current, traces, expandedModules, stale: true}));
assert.doesNotMatch(stale, /118 W|-35 W|83 W/);
assert.match(stale, /待重算/);
assert.match(html, /开始计算/);
assert.doesNotMatch(html.replace(/<[^>]+>/g, ""), /\u00b7|\bn\d\d\b|NaN|Infinity/);
console.log("Vite JSX, Lightning CSS and React render checks passed (3 stages, 10 icons, 9 chips, 26 steps).");
