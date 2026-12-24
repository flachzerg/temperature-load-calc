/** Exercise rail rendering and schema edits independently of a running API or browser. */
import assert from "node:assert/strict";
import {test} from "node:test";
import {readdirSync, readFileSync} from "node:fs";
import {fileURLToPath, pathToFileURL} from "node:url";
import tailwindcss from "@tailwindcss/vite";
import {createElement as element} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {build, createServer} from "vite";
import {writeBinding} from "../forms/bindings.js";
import {activeSet, appendEntity, primaryField, stepProps} from "./productionModel.js";
import {filterFleet, fleetBreakdown, fleetDomains, fleetItems, fleetTopology, metricCoverage} from "./fleetModel.js";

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
const sample = {...catalog, key: "first", title: "样本 A", schema_version: 3, domain_id: "test_group",
  domain_title: "标定", domain_label: "别名", default_project: {...project, workflow: {nodes: [{}, {}]}}};
const presets = [sample, {key: "second", title: "样本 B", domain_id: "other_group", schema_version: 2}];
const files = {variant: {key: "draft", preset: sample, label: "对比 C",
  project: {...project, workflow: {nodes: [{}]}, domain_id: sample.domain_id}}};

test("opened variants keep the selection key and use their own graph, counts and searchable metadata", () => {
  const items = fleetItems(presets, files);
  assert.deepEqual(items.map(item => item.key), ["first", "second", "variant"]);
  assert.equal(items[2].sessionKey, "draft");
  const domains = fleetDomains(items);
  assert.deepEqual([...domains], [["test_group", "标定"], ["other_group", "other group"]]);
  assert.deepEqual(filterFleet(items, domains, "test_group", " c "), [items[2]]);
  assert.deepEqual(filterFleet(items, domains, "", "标定"), [items[0], items[2]]);
  assert.deepEqual(filterFleet(items, domains, "other_group", "标定"), []);
  assert.deepEqual(fleetTopology(items[2]), [
    {label: "节点", value: 1}, {label: "实体表", value: 2}, {label: "工况", value: 2},
  ]);
  assert.deepEqual(fleetTopology({workflow: {nodes: []}, model: {a: [], b: 1}, scenarios: []})
    .map(row => row.value), [0, 1, 0]);
});

test("fallback shows topology before a run, then every projected reading, sign, unit and freshness", () => {
  assert.deepEqual(fleetBreakdown(sample).rows, fleetTopology(sample));
  const metrics = [...catalog.view_projection.metrics, {key: "net", label: "净值", unit: "W"},
    {key: "offset", label: "偏差", unit: "W"}, {key: "zero", unit: "A"}];
  const item = {...sample, view_projection: {metrics}};
  const summary = {current: {...current, net: 412.5, offset: -8, zero: 0}, badgeText: "+413 W"};
  const breakdown = fleetBreakdown(item, summary);
  assert.equal(breakdown.headline, "+413 W");
  assert.deepEqual(breakdown.rows.map(row => row.value), ["12.5 V", "+412.5 W", "-8 W", "0 A"]);
  assert.equal(breakdown.rows[2].tone, "cyan");
  assert.equal(breakdown.footer.value, "已计算");
  assert.equal(fleetBreakdown(item, {...summary, stale: true}).footer.value, "待重算");
  assert.equal(metricCoverage(metrics, summary), 1);
  assert.equal(metricCoverage(metrics, {current}), .25);
  assert.equal(metricCoverage(metrics, {...summary, stale: true}), 0);
});

test("production remains domain independent and free of native selectors, middle dots and legacy glow", () => {
  const directory = new URL("./", import.meta.url);
  const source = readdirSync(directory).filter(name => /\.(jsx?|css)$/.test(name))
    .map(name => readFileSync(new URL(name, directory), "utf8")).join("\n");
  assert.doesNotMatch(source, /<\s*select\b|<\s*input\b[^>]*type\s*=\s*["']checkbox["']|\u00b7|#(?:28d7b8|07141a|061218)/i);
  assert.doesNotMatch(source, /\u5ea7\u8231|\u98de\u673a|\u9a7e\u9a76\u8231|\u5ba2\u8231|\u673a\u8eab|\u9694\u6846/u);
  assert.doesNotMatch(source, /(?:from|import)\s+["'][^"']*domains\/|preset:|\b(?:air\x63raft|ca\x62in|cock\x70it|fuse\x6cage)\b/i);
  for (const color of ["#ffffff", "#dce5e5", "#155b60", "#0d2230", "#142329", "#2d4a54"]) {
    assert.ok(source.includes(color), color);
  }
  assert.match(source, /prefers-reduced-motion: reduce/);
});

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
  for (const name of ["FleetRail", "TnoProductionRail", "TnoHoverBreakdown"]) {
    assert.ok(outputs.some(item => item.type === "chunk" && item.exports.includes(name)), name);
  }
  assert.ok(outputs.some(item => item.fileName.endsWith(".css") && item.source.includes(".tno-hover-card")));
});

test("ESM barrel, registered UI components and both rail modes render together", async () => {
  const server = await createServer({root, configFile: false, resolve: {alias: {"@": root + "src"}},
    optimizeDeps: {noDiscovery: true, include: []}, server: {middlewareMode: true, watch: null, hmr: false}});
  try {
    const ui = await server.ssrLoadModule("/src/workbench/production/index.js");
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const summary = {current, badgeText: "+413 W", chips: ["实测值"]};
    const fleetContent = element(ui.FleetRail, {presets, files, selectedId: "first",
      sessionSummaries: new Map([["draft", summary]]), activeOverview: element("span", {}, "Live view"),
      getSilhouette: item => item.key === "second" ? "Custom view" : null,
      getBreakdown: (item, state) => {
        if (item.key === "variant") assert.equal(state, summary);
        return null;
      }});
    const props = {cases: [current], current, view: catalog.view_projection, generic: true, fleetContent,
      casesContent: "Case list", productionContent: "Legacy list"};
    for (const [collapsed, railTab] of [[false, "lines"], [false, "cases"], [true, "lines"], [true, "cases"]]) {
      const html = renderToStaticMarkup(element(TooltipProvider, {}, element(ui.TnoProductionRail, {...props, collapsed, railTab})));
      assert.ok(!html.includes("tno-fleet-catalog-trigger"));
      assert.ok(html.includes("机型方案"));
      assert.equal(html.includes("Case list"), true);
      assert.equal(html.includes('class="tno-lines-scroll" hidden=""'), collapsed || railTab !== "lines");
      assert.equal(html.includes('class="tno-cases-pane" hidden=""'), collapsed || railTab !== "cases");
      assert.equal(html.includes("12.5 V"), !collapsed && railTab === "lines");
      assert.equal(html.match(/data-fleet-item=/g)?.length, 3);
      assert.equal(html.match(/data-slot="hover-card-trigger"/g)?.length, 3);
      assert.equal(html.match(/data-lit=/g)?.length, 10);
      assert.match(html, /data-fleet-item="first"[^>]*data-active="true"/);
      assert.match(html, /tno-cad-inset is-live"><span>Live view/);
      assert.match(html, /Custom view/);
      assert.match(html, /tno-chassis/);
      assert.match(html, /non-scaling-stroke/);
      assert.match(html, /实测值/);
      assert.match(html, /\+413 W/);
      assert.match(html, />v2</);
      assert.match(html, /data-testid="fleet-add-card"/);
      assert.doesNotMatch(html, /Legacy list|data-tno-step|tno-add-entity-card/);
    }
    const legacy = renderToStaticMarkup(element(TooltipProvider, {}, element(ui.TnoProductionRail,
      {...props, fleetContent: null, productionContent: element(ui.GenericProductionLines, {project, current, catalog})})));
    assert.equal(legacy.match(/data-tno-step="inc"/g)?.length, 3);
    assert.match(legacy, /tno-add-entity-card/);
    for (const [ratio, activeCount, expected] of [[0.49, undefined, 5], [2, undefined, 10], [1, 0, 0]]) {
      const meter = renderToStaticMarkup(element(ui.TnoSegmentedMeter, {ratio, activeCount, label: "test"}));
      assert.equal(meter.match(/data-lit=/g)?.length ?? 0, expected);
    }
  } finally {
    await server.close();
  }
});

/** Run with an installed Playwright module so normal unit checks need no extra dependency. */
if (process.env.PLAYWRIGHT_CORE_PATH) test("mounted 300px fleet, live drawing, hover, actions and retained tabs", async () => {
  const {chromium} = await import(pathToFileURL(process.env.PLAYWRIGHT_CORE_PATH).href);
  const entry = "fleet-test-entry";
  const bundle = await build({root, configFile: false, logLevel: "error", resolve: {alias: {"@": root + "src"}},
    plugins: [tailwindcss(), {name: entry, resolveId: id => id === entry ? id : undefined,
      load: id => id === entry ? `
        import {createElement as h, useState} from "react";
        import {createRoot} from "react-dom/client";
        import {TooltipProvider} from "@/components/ui/tooltip";
        import {FleetRail, TnoProductionRail} from "@/workbench/production";
        import "@/workflow/workbench.css";
        import "@/styles.css";
        import "@/workbench/workbench.css";
        const fixture = ${JSON.stringify({presets, files, current})};
        const root = createRoot(document.body.appendChild(document.createElement("main")));
        window.actions = [];
        /** Mount a controlled host without persisting drafts. @param {object} props */
        function Host({disabled, actions}) {
          const [railTab, onRailTabChange] = useState("lines");
          const [collapsed, setCollapsed] = useState(false);
          const record = value => window.actions.push(value);
          const fleetContent = h(FleetRail, {...fixture, selectedId: "first", disabled, onSelect: record,
            onClone: actions ? () => record("clone") : undefined, onOpenFile: actions ? () => record("open") : undefined,
            sessionSummaries: {first: {current: fixture.current, badgeText: "+413 W"}},
            activeOverview: h("div", {style: {height: 116}, onClick: () => record("live")}, "CAD"),
            getBreakdown: item => item.key === "second" ? {title: "自定义分解", rows: [{label: "信号", value: "3 V"}]} : null});
          return h("div", {className: "workflow-workbench", style: {display: "flex", height: "100vh"}},
            h(TnoProductionRail, {fleetContent, railTab, onRailTabChange, collapsed, onToggle: () => setCollapsed(!collapsed),
              current: fixture.current, cases: [fixture.current], casesContent: h("input", {"aria-label": "测试工况"}),
              extremes: {hot: {scenario_id: "max"}, cold: {scenario_id: "min"}}, onChooseCase: record}));
        }
        window.mount = (disabled, actions) => root.render(h(TooltipProvider, {}, h(Host, {disabled, actions})));
        window.mount(false, true);
      ` : undefined}],
    build: {write: false, rolldownOptions: {input: entry, output: {format: "iife"}}}});
  const browser = await chromium.launch({headless: true, executablePath: process.env.CHROME_PATH});
  try {
    const page = await browser.newPage({viewport: {width: 720, height: 800}, reducedMotion: "reduce"});
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    for (const asset of bundle.output.filter(item => item.fileName.endsWith(".css"))) {
      await page.addStyleTag({content: asset.source});
    }
    await page.addScriptTag({content: bundle.output.find(item => item.type === "chunk").code});
    const rail = page.getByTestId("tno-production-rail");
    /** Measure the rail and its nested boxes without relying on clipped content. @returns {Promise<string[]>} */
    function overflowingBoxes() {
      return rail.evaluate(el => [el, ...el.querySelectorAll(".tno-lines-scroll, .fleet-rail, .tno-line-card, .fleet-telemetry")]
        .filter(node => node.scrollWidth > node.clientWidth).map(node => node.className));
    }
    const cards = page.locator("[data-fleet-item]");
    const hover = page.getByTestId("tno-hover-breakdown");
    const search = page.getByRole("searchbox");
    const toggle = page.getByTestId("toggle-case-rail");
    await rail.waitFor();
    assert.equal((await rail.boundingBox()).width, 300);
    assert.equal(await rail.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
    assert.deepEqual(await overflowingBoxes(), []);
    assert.equal(await page.locator(".tno-cad-inset").first().evaluate(el => getComputedStyle(el).backgroundColor), "rgb(13, 34, 48)");
    await cards.first().hover();
    await hover.waitFor();
    assert.match(await hover.innerText(), /12.5 V/);
    assert.equal(await hover.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(20, 35, 41)");
    await page.locator(".is-live").click();
    await cards.nth(1).hover();
    await hover.filter({hasText: "自定义分解"}).waitFor();
    await cards.nth(1).locator(".tno-cad-inset").click();
    await cards.last().locator("button").press("Enter");
    await page.locator("[data-tno-extreme=cold]").click();
    await page.locator("[data-tno-extreme=hot]").click();
    await page.locator("[data-fleet-domain=test_group]").click();
    assert.equal(await cards.count(), 2);
    await search.fill("对比");
    assert.equal(await cards.count(), 1);
    await page.locator("[data-rail-tab=cases]").click();
    await page.getByLabel("测试工况").fill("kept");
    await toggle.click();
    assert.equal((await rail.boundingBox()).width, 36);
    assert.equal(await page.getByTestId("fleet-rail").count(), 1);
    await page.locator("[data-rail-tab=lines]").click();
    assert.equal(await search.inputValue(), "对比");
    assert.equal(await page.getByLabel("测试工况").inputValue(), "kept");
    assert.equal(await page.locator("[data-fleet-domain=test_group]").getAttribute("aria-pressed"), "true");
    for (const action of ["clone", "open"]) {
      await page.getByTestId("fleet-add-card").click();
      await page.locator("[data-fleet-action=" + action + "]").click();
      await page.locator(".tno-add-popover").waitFor({state: "hidden"});
    }
    await page.evaluate(() => window.mount(false, false));
    await page.getByTestId("fleet-add-card").click();
    assert.equal(await page.locator(".tno-add-popover").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
    assert.equal(await page.locator("[data-fleet-action=clone]").isDisabled(), true);
    assert.equal(await page.locator("[data-fleet-action=open]").isDisabled(), true);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.mount(true, false));
    await page.locator("[data-fleet-item][data-disabled]").waitFor();
    await cards.first().locator(".tno-cad-inset").click();
    assert.deepEqual(await page.evaluate(() => window.actions), ["live", "second", "variant", "min", "max", "clone", "open"]);
    await page.locator("[data-fleet-domain='']").click();
    await search.fill("");
    await page.evaluate(() => {
      for (const node of document.querySelectorAll(".tno-line-title, .tno-filters button, .fleet-chips span, .tno-line-head [data-slot=badge]")) {
        node.textContent = "LONG".repeat(32);
      }
    });
    assert.deepEqual(await overflowingBoxes(), []);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
