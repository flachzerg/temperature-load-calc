/** Exercise actual versioned manifests and custom branch layouts. */
import {projectGraph, metricForModule} from "../frontend/src/workbench/graph/projection.js";
import {getDomainUI, registerDomainUI} from "../frontend/src/workbench/domainUI.js";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createRequire} from "node:module";
import {fileURLToPath, pathToFileURL} from "node:url";
import {shortStrategyTitle, cleanStrategyText} from "../frontend/src/workflow/strategy/strategyModel.js";

const {presets} = JSON.parse(execFileSync("uv", ["run", "--no-sync", "python", "-m", "temperature_load", "workflow", "list", "--api-version", "5"],
  {encoding: "utf8", env: {...process.env, PYTHONUTF8: "1"}, maxBuffer: 16 * 1024 * 1024}));
const bay = presets.find(p => p.domain_id === "equipment_bay");
for (const preset of presets.filter(p => p.schema_version !== 1)) {
  const graph = projectGraph(preset.workflow, preset.view_projection, preset.node_catalog);
  assert.equal(graph.stages.length, preset.view_projection.stages.length);
  assert.deepEqual(graph.nodes.filter(n => !n.data.module.dynamic).map(n => n.id), preset.view_projection.modules.map(m => m.id));
  const ids = graph.nodes.flatMap(n => n.data.module.nodeIds);
  assert.deepEqual(ids.sort(), preset.workflow.nodes.map(n => n.id).sort());
}
assert.deepEqual(getDomainUI(bay.domain_id), {});
registerDomainUI("test", {overview: "example"});
assert.equal(getDomainUI("test").overview, "example");
const graph = projectGraph(bay.workflow, bay.view_projection, bay.node_catalog, {wall: {x: 0, y: -20}});
assert.equal(graph.nodes.length, 4);
assert.deepEqual(graph.edges.map(e => e.source + ">" + e.target).sort(), ["conditions>wall","power>balance","wall>balance"]);
const wall = graph.nodes.find(n => n.id === "wall");
assert.deepEqual(wall.position, {x: 0, y: -20});
assert.equal(wall.data.slots[0].interface_id, "wall.transfer");
assert.equal(metricForModule(wall.data, {wall_w: 12, total_w: 210}).value, 12);
assert.equal(metricForModule(wall.data, {graph_overlay: {nodes: {wall: {badge_value: "42 W"}}}}).text, "42 W");
const extra = {id: "extra", type: "plugin.extra", title: "Additional"};
const expanded = projectGraph({...bay.workflow, nodes: [...bay.workflow.nodes, extra]}, bay.view_projection, bay.node_catalog);
assert.equal(expanded.nodes.find(n => n.data.module.dynamic).data.primary.id, "extra");
const frontend = createRequire(new URL("../frontend/package.json", import.meta.url));
const {createServer} = await import(pathToFileURL(frontend.resolve("vite")));
const {createElement} = frontend("react");
const {renderToStaticMarkup} = frontend("react-dom/server");
const root = fileURLToPath(new URL("../frontend/", import.meta.url));
const server = await createServer({root,configFile:false,resolve:{alias:{"@":root+"src"}},
  optimizeDeps:{noDiscovery:true,include:[]}, server:{middlewareMode:true,watch:null,hmr:false}});
const label = "B4 / B26 / n12";
try {
  const {GenericCases,GenericEnvelope} = await server.ssrLoadModule("/src/workbench/views/GenericDomainPanels.jsx");
  const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  const props = {project:bay.default_project,cases:[{scenario_id:"item",label,code:label}],
    view:{metrics:[],extremes:[],case_columns:[{key:"code",label:"Code"}]}};
  for (const panel of [GenericCases, GenericEnvelope]) {
    const html = renderToStaticMarkup(createElement(TooltipProvider,null,createElement(panel,props)));
    assert.ok(html.includes(label),panel.name);
    assert.doesNotMatch(html,/隔板/);
  }
  const {StrategySection} = await server.ssrLoadModule("/src/workflow/strategy/StrategySection.jsx");
  const shared = {name:"size",label:"Size",binding:{scope:"model",field:"size"}};
  const alternate = {...shared,binding:{scope:"workflow_solver",field:"size"}};
  const section = createElement(StrategySection,{slot:{interface_id:"config",label,strategies:[
    {id:"prescribed",title:label,params_schema:{fields:[shared]}},
    {id:"other",title:"Other",params_schema:{fields:[shared,alternate]}},
  ]},draft:{nodes:[]},selectedId:"prescribed",compare:{interface_id:"config",strategy_b:"other"},
    fieldValues:{"model::size":12,"workflow_solver::size":34}});
  const html = renderToStaticMarkup(createElement(TooltipProvider,null,section));
  assert.doesNotMatch(html,/指定蒙皮温度|隔板/);
  const numeric = html.match(/<input[^>]*data-strategy-field="size"[^>]*>/g);
  assert.equal(numeric.length,2);
  assert.match(numeric[0],/name="model::size".*value="12"/);
  assert.match(numeric[1],/name="workflow_solver::size".*value="34"/);
} finally { await server.close(); }
const option = {id:"prescribed",title:label};
assert.equal(cleanStrategyText(label),label);
assert.equal(shortStrategyTitle("prescribed",{strategies:[option]}),label);
assert.equal(shortStrategyTitle({...option,short_title:"设定值"}),"设定值");
assert.equal(shortStrategyTitle("prescribed"),"prescribed");
for (const legacy of [{workflow_id:"handoff-cabin-20261220"},{workflow_id:"legacy-v1-compat"},{legacyThermal:true}]) {
  assert.equal(shortStrategyTitle("prescribed",legacy),"指定蒙皮温度");
  assert.equal(shortStrategyTitle({...option,short_title:"指定值"},legacy),"指定值");
}
console.log("Domain projection and text rendering passed", presets.length, "presets");

/** Exercise actual project switches against a running local workbench build. @param {string} url */
async function checkProjectHistory(url) {
  const {chromium} = await import(pathToFileURL(process.env.PLAYWRIGHT_CORE_PATH));
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  try {
    const page = await browser.newPage({viewport:{width:1700,height:1000}});
    const errors = [];
    page.on("pageerror",error => errors.push(error.stack));
    page.setDefaultTimeout(15000);
    await page.goto(url,{waitUntil:"networkidle"});
    const cabin = presets.find(p => Object.keys(p.default_project?.model?.metadata?.segment_sides ?? {}).length);
    const selector = page.getByTestId("project-switcher");
    const toolbar = page.locator(".history-actions");
    const undo = toolbar.getByRole("button",{name:"撤销",exact:true});
    /** Switch using the preset identity independently of file labels. @param {object|null} preset */
    async function choose(preset) {
      await selector.click();
      const id = preset ? [preset.domain_id,preset.workflow_id,preset.version,preset.id].join("/") : "v1";
      await page.locator(`[data-option-value="${id}"]`).click();
      if (preset) await page.locator('.workflow-workbench[data-active="true"] #status:is([data-state="ok"],[data-state="dirty"])').waitFor();
    }
    await choose(cabin);
    await page.getByTestId("header-active-case").click();
    const rail = page.getByTestId("aircraft-blueprint");
    const model = cabin.default_project.model;
    const axis = [...model.frames].sort((a,b) => a.order-b.order);
    for (const [frame,station] of [[axis[0],"0.850"],[axis.at(-1),"29.675"]]) {
      assert.ok((await rail.locator(`[data-cad-part="${frame.id}"]`).getAttribute("aria-label")).endsWith(station+" m"));
    }
    for (const sides of [model.metadata.segment_sides,model.metadata.bulkhead_sides]) {
      const bounds = {};
      for (const [id,side] of Object.entries(sides)) {
        const rect = rail.locator(`[data-cad-part="${id}"] rect`).first();
        bounds[side] = await rect.boundingBox();
        await rect.click();
        await page.locator(`[data-entity="${id}"][data-state="selected"]`).waitFor();
      }
      assert.ok(bounds.left.x + bounds.left.width <= bounds.right.x + 0.01);
    }
    await page.locator('[data-entity-editor="layer_stack"]').click();
    const stack = page.getByTestId("stack-editor");
    const skin = model.layer_stacks.find(item => item.id === model.segments[0].layer_stack_id);
    const gap = skin.layers.find(layer => layer.thickness_mode === "residual");
    assert.equal(await stack.getByLabel(gap.name+" 厚度 mm").inputValue(),"18");
    await stack.locator(".tc-paths").getByRole("button",{name:/肋片区/}).first().click();
    const rib = model.layer_stacks.find(item => item.id === model.metadata.rib_stacks[model.segments[0].id]);
    const fin = rib.layers.find(layer => layer.kind === "fin");
    const frame = axis.find(f => f.id === rib.metadata.reference_frame_id);
    assert.equal(Number(await stack.getByLabel(fin.name+" 厚度 mm").inputValue()),frame.height_m * 1000);
    await page.locator('[data-entity-editor="geometry"]').click();
    const geometry = page.getByTestId("geometry-editor");
    assert.ok((await geometry.locator(".tc-metrics").innerText()).includes("28.825 m"));
    const first = model.segments[0].id;
    await rail.locator(`[data-cad-part="${first}"] .tc-zone`).click();
    const name = geometry.locator(`[data-entity="${first}"] input[aria-label$=" / 名称"]`);
    const original = await name.inputValue();
    const edited = original + " edited";
    await name.fill(edited);
    await choose(bay);
    assert.equal(await undo.isDisabled(),true);
    await choose(cabin);
    await page.locator('[data-entity-editor="geometry"]').click();
    assert.equal(await name.inputValue(),edited);
    assert.equal(await page.locator(".workflow-workbench #status").getAttribute("data-state"),"dirty");
    await undo.click();
    assert.equal(await name.inputValue(),original);
    await choose(bay);
    await choose(cabin);
    await page.locator('[data-entity-editor="geometry"]').click();
    await toolbar.getByRole("button",{name:"重做",exact:true}).click();
    assert.equal(await name.inputValue(),edited);
    await choose(null);
    await page.locator('[data-testid="project-switcher"][data-value="v1"]').waitFor();
    await choose(cabin);
    await page.locator('[data-entity-editor="geometry"]').click();
    assert.equal(await name.inputValue(),edited);
    await page.locator("#project-file").setInputFiles({name:"sample.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify(cabin.default_project))});
    await page.waitForFunction(value => document.querySelector('[data-testid="project-switcher"]').dataset.value !== value,
      [cabin.domain_id,cabin.workflow_id,cabin.version,cabin.id].join("/"));
    await page.locator('[data-entity-editor="geometry"]').click();
    assert.equal(await name.inputValue(),original);
    await choose(cabin);
    await page.locator('[data-entity-editor="geometry"]').click();
    assert.equal(await name.inputValue(),edited);
    assert.deepEqual(errors,[]);
    console.log("CAD positions and clicks, wall preview, project draft, undo, redo, classic switch and open-file isolation passed");
  } finally { await browser.close(); }
}

if (process.env.WORKBENCH_TEST_URL) await checkProjectHistory(process.env.WORKBENCH_TEST_URL);
