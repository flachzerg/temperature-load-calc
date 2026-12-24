/** Test stationing, wall closure, floor gates and the plugin's Vite dependency graph. */
import assert from "node:assert/strict";
import test from "node:test";
import {readFile, readdir} from "node:fs/promises";
import {join, resolve} from "node:path";
import {build, createServer} from "vite";
import tailwindcss from "@tailwindcss/vite";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {geometry, floorActive, referencedBy} from "./geometry/model.js";
import {previewStack} from "./layers/preview.js";
import {beamUsed, editFloor, floorDesign} from "./layers/floors.js";
import {gapControls, saveWall, wallRows} from "./layers/walls.js";
import {pathToFileURL} from "node:url";

const root = import.meta.dirname;
const frames = [{id:"z", label:"后", order:3}, {id:"a", label:"4A", order:1, spacing_to_next_m:0.25, perimeter_m:3},
  {id:"b", label:"中", order:2, spacing_to_next_m:1.25}];
const segment = {id:"s", name:"机舱", zone_id:"q", start_frame_id:"a", end_frame_id:"z"};
const model = {frames, segments:[segment], zones:[{id:"q", name:"热区"}], windows:[{id:"w", segment_id:"s", count:2, area_m2:0.5}],
  bulkheads:[{id:"p", name:"后隔板", frame_id:"z", left_zone_id:"q"}], floors:[{id:"f", name:"地板", segment_id:"s", area_m2:2}]};

test("stationing and references follow IDs independent of array order and stale resolution", () => {
  const drawing = geometry(model, {frames:[{id:"z", x_m:15}]});
  assert.deepEqual(drawing.frames.map(row => row.x_m), [0, 0.25, 1.5]);
  assert.equal(drawing.segments[0].net, 1.25);
  assert.equal(geometry({...model, segments:[{...segment, area_mode:"opaque_given", area_m2:6}]}).segments[0].net, 6);
  assert.ok(referencedBy(model,"frames","z"));
  assert.ok(referencedBy(model,"zones","q"));
  assert.equal(frames[0].x_m, undefined);
  assert.equal(floorActive(model, model.floors[0]), true);
  for (const key of ["project_floor_enabled","segment_floor_enabled","branch_enabled"]) {
    assert.equal(floorActive(model, {...model.floors[0], [key]:false}), false);
  }
  assert.equal(floorActive({...model,project_floor_enabled:false},model.floors[0]),false);
});

test("wall preview preserves positions, detects excess, and closes a residual gap", () => {
  const layers = [{id:"metal", thickness_m:0.002}, {id:"gap", kind:"air_gap", thickness_mode:"residual"},
    {id:"wool", kind:"solid", thickness_mode:"compressible", thickness_m:0.04}];
  const preview = previewStack({layers, net_clearance_m:0.05});
  assert.ok(Math.abs(preview.layers[1].effective - 0.008) < 1e-10);
  assert.equal(preview.residual, 0);
  const compressed = previewStack({layers, net_clearance_m:0.022});
  assert.ok(Math.abs(compressed.ratio - 0.5) < 1e-10);
  assert.ok(previewStack({layers, net_clearance_m:0.001}).conflict);
  assert.equal(layers[2].thickness_m, 0.04);
});

const wallLayers = [
  {id:"outer",kind:"solid",thickness_m:0.002},
  {id:"film",kind:"equivalent_resistance",thickness_m:0.008,resistance_m2_k_w:0.12},
  {id:"air",kind:"air_gap",thickness_mode:"residual"},
  {id:"fill",kind:"solid",thickness_mode:"compressible",thickness_m:0.05},
  {id:"inner",kind:"solid",thickness_m:0.002},
];

test("reserve both skins before compression and keep series resistance outside clearance", () => {
  for (const [mm, gap, fill] of [[72,18,50],[50,0,46],[3,0,0]]) {
    const preview = previewStack({layers:wallLayers,H:mm/1000});
    assert.deepEqual(preview.layers.map(l => l.id),wallLayers.map(l => l.id));
    assert.equal(preview.layers[1].consumes_clearance,false);
    assert.equal(preview.layers[2].start,0.002);
    assert.ok(Math.abs(preview.layers[2].effective*1000-gap)<1e-9);
    assert.ok(Math.abs(preview.effective*1000-fill)<1e-9);
    assert.ok(Math.abs(preview.used*1000-Math.max(mm,4))<1e-9);
    if (mm >= 4) assert.equal(preview.residual,0);
    else assert.equal(preview.residual,-0.001);
  }
});

test("derived height uses valid reference frames including zero, otherwise the segment start", () => {
  const axis = frames.map((f,i) => ({...f,height_m:i*0.01}));
  for (const [reference_frame_id,height] of [["b",0.02],["z",0],["unknown",0.01],[undefined,0.01]]) {
    const stack = {id:"rib",metadata:{segment_id:segment.id,reference_frame_id},H:0.04,
      layers:[{id:"fin",kind:"fin",thickness_mode:"derived"}]};
    const row = wallRows({...model,frames:axis,layer_stacks:[stack]}).find(item => item.rib);
    assert.equal(previewStack(row.stack,row.height).layers[0].effective,height);
  }
});

test("stationing retains the sorted origin and ignores stale downstream coordinates", () => {
  const axis = frames.map(f => ({...f,x_m:f.id === "a" ? 0.85 : 42,spacing_to_next_m:f.id === "a" ? 10 : 18.825}));
  const drawing = geometry({...model,frames:axis});
  assert.deepEqual(drawing.frames.map(f => f.x_m.toFixed(3)),["0.850","10.850","29.675"]);
  assert.equal(drawing.length.toFixed(3),"28.825");
  assert.equal(geometry({}).length,0);
});

test("a shared rib path resolves its own reference frame without replacing the skin", () => {
  const rib = {id:"shared",metadata:{reference_frame_id:"b"},layers:[{kind:"fin",thickness_mode:"derived"}]};
  const data = {...model,frames:frames.map(f => ({...f,height_m:f.id === "b" ? 0.067 : 0.01})),
    segments:[{...segment,layer_stack_id:"skin"}],metadata:{rib_stacks:{[segment.id]:rib.id}},
    layer_stacks:[{id:"skin",layers:[]},rib]};
  const row = wallRows(data).find(item => item.rib);
  assert.equal(row.stack,rib);
  assert.equal(row.height,0.067);
  assert.equal(row.draft,false);
  const saved = saveWall(data,row,{...rib,net_clearance_m:0.1},true);
  assert.equal(saved.segments[0].layer_stack_id,"skin");
  assert.equal(saved.metadata.rib_stacks[segment.id],rib.id);
});

test("wall drafts and alternate bindings preserve the user's layer stacks", () => {
  const [skin,rib] = wallRows(model);
  const edited = saveWall(model,skin,skin.stack,false);
  assert.equal(edited.segments[0].layer_stack_id,skin.stack.id);
  assert.equal(gapControls(skin.stack.layers,false).length,2);
  assert.equal(gapControls(rib.stack.layers,true).length,1);
  const other = wallRows(edited).find(row => row.rib);
  const saved = saveWall(edited,other,other.stack,false);
  assert.equal(saved.segments[0].layer_stack_id,skin.stack.id);
  assert.equal(saved.layer_stacks.length,2);
  assert.equal(model.layer_stacks,undefined);
});

test("floor switches restore alias-based inputs and follow solver field selection", () => {
  const f = {...model.floors[0],L:0.08,lambda_:120,A1:0.5,insulation_m:0.04,u:0.7};
  const initial = {...model,floors:[f]};
  assert.ok(beamUsed(floorDesign(initial,f),"a1_m2",true));
  const off = editFloor(initial,f,{beam:false,insulation:false});
  assert.equal(off.floors[0].L,null);
  assert.equal(off.floors[0].insulation_m,0);
  const restored = editFloor(off,off.floors[0],{beam:true,insulation:true});
  assert.equal(restored.floors[0].beam_length_m,0.08);
  assert.equal(restored.floors[0].insulation_m,0.04);
  const specified = editFloor(restored,restored.floors[0],{mode:"specified_u_v1"});
  const design = floorDesign(specified,specified.floors[0]);
  assert.ok(beamUsed(design,"beam_u",true));
  assert.ok(!beamUsed(design,"a1_m2",true));
  assert.ok(!beamUsed(design,"beam_u",false));
});

test("domain sources use registered controls and no forbidden punctuation", async () => {
  for (const name of await readdir(root,{recursive:true})) {
    if (!/\.(jsx?|css)$/.test(name)) continue;
    assert.doesNotMatch(await readFile(join(root,name),"utf8"), /<(?:input|select|button|table|label|details)\b|\u00b7/,name);
  }
});

test("Vite links the plugin and renders both profiles, sparse models, and all editors", async () => {
  const config = {root:resolve(root,"../../.."), configFile:false, logLevel:"error",
    resolve:{alias:{"@":resolve(root,"../..")}}, optimizeDeps:{noDiscovery:true,include:[]}};
  await build({...config, build:{write:false,minify:false,rolldownOptions:{input:join(root,"index.js")}}});
  const server = await createServer({...config,server:{middlewareMode:true,watch:null,hmr:false}});
  try {
    const {registerThermalCabinUI} = await server.ssrLoadModule("/src/domains/thermal_cabin/index.js");
    let plugin;
    registerThermalCabinUI((id, ui) => { assert.equal(id,"thermal_cabin"); plugin=ui; });
    assert.deepEqual(Object.keys(plugin.entityEditors).sort(),["floor","geometry","layer_stack"]);
    const project = {physics_profile:"parametric_cabin_v1",model,workflow:{nodes:[{id:"thermal",type:"thermal.parametric"}]}};
    const current = {final_totals:{by_segment:{s:-123},by_zone:{q:-127}}};
    const item = {title:"试验机",default_project:{...project,scenario_sets:[{scenarios:[{},{}]}]}};
    assert.equal(typeof plugin.catalogBreakdown,"function");
    const summary = plugin.catalogBreakdown(item);
    assert.deepEqual(summary.rows.map(row => row.value),["3 框","1.5 m","1 舱段","1 温区","0 层栈","2 工况"]);
    assert.doesNotMatch(JSON.stringify(summary),/ W/);
    assert.deepEqual(plugin.catalogBreakdown(item,{current:{pending:true}}),summary);
    const sources = ["skin_band","frame_stringer","floor","endwall","glazing","solar","personnel"]
      .map((id,i) => ({id,total_w:i+1}));
    const handoff = plugin.catalogBreakdown({default_project:{aircraft:{}}},{stale:true,current:{
      total_w:36,sankey:{sources},equipment_applied_w:8,cockpit_w:10,cabin_w:26,ua_total_w_k:0.25}});
    assert.deepEqual(handoff.rows.map(row => row.value),["+3 W","+7 W","+11 W","+15 W","+10 W","+26 W"]);
    assert.equal(handoff.headline,"+36 W");
    assert.match(handoff.subtitle,/上次/);
    assert.equal(handoff.footer.value,"0.25 W/K");
    const parametric = plugin.catalogBreakdown(item,{current:{...current,total_w:-127,wall_w:-123,
      floor_bulkhead_w:0,glazing_solar_w:-4}});
    assert.deepEqual(parametric.rows.map(row => row.value),["−123 W","+0 W","−4 W","−127 W"]);
    assert.equal(parametric.rows.at(-1).label,"热区");
    const older = plugin.catalogBreakdown(item,{current:{...current,applied_contributions:[
      {kind:"floor",heat_w:1},{kind:"bulkhead",heat_w:-2},{kind:"window",heat_w:-3}]}});
    assert.deepEqual(older.rows.map(row => row.value),["−123 W","−1 W","−3 W","−127 W"]);
    assert.equal(older.headline,"−127 W");
    const zones = ["驾驶舱","客舱","前货舱","后货舱"].map((name,id) => ({id:"z"+id,name}));
    const multiZone = plugin.catalogBreakdown({default_project:{model:{...model,zones}}},{current:{
      final_totals:{by_zone:{z0:20,z1:2,z2:-3,z3:4},by_segment:{s:20}},
      physical_outputs:{floors_by_id:{f:{status:"solved",heat_w:2}},partitions_by_id:{p:{heat_w:5,contributions:{z0:-5,z1:5}}},
        windows_by_id:{w:{heat_w:1,solar_w:2}}}}});
    assert.equal(multiZone.headline,"+23 W");
    assert.deepEqual(multiZone.rows.slice(0,3).map(row => row.value),["+20 W","+2 W","+1 W"]);
    assert.deepEqual(multiZone.rows.slice(3).map(row => row.label),zones.map(z => z.name));
    const legacy = {default_project:{aircraft:{frame_range:{first:4,last:26},
      segments:[{id:"s",frame_range:[4,26],aggregate:"cabin"}]}},
      parameter_catalog:{table_schemas:{segments:{rows:[{id:"s",items:[{column:"length_m",default:9.9}]}]},
        glazing_conduction:{rows:[{id:"cabin",items:[{column:"count",default:10}]}]}}}};
    const catalog = data => renderToStaticMarkup(plugin.catalogSilhouette(data));
    assert.match(catalog(legacy),/L 9.9 m/);
    assert.match(catalog(legacy),/FR.26/);
    assert.equal(catalog(legacy).match(/<ellipse/g).length,5);
    for (const [count,spacing,kind] of [[10,.6,"canopy"],[12,.6,"jet"],[12,2,"airliner"],[30,.4,"airliner"],[65,.45,"airliner"]]) {
      const axis = Array.from({length:count},(_,i) => ({id:"f"+i,label:i===6?"5a":String(i),order:i,spacing_to_next_m:spacing}));
      const plane = {...project,model:{...model,frames:axis,segments:[{...segment,start_frame_id:"f0",end_frame_id:axis.at(-1).id}]}};
      const drawing = catalog({default_project:plane});
      assert.match(drawing,/viewBox="0 0 240 82"/);
      assert.ok(drawing.includes('data-airframe="'+kind+'"'));
      assert.match(drawing,/stroke-dasharray="12 3 2 3"/);
      assert.match(drawing,/vector-effect="non-scaling-stroke"/);
      assert.doesNotMatch(drawing,/NaN|Infinity/);
      const active = renderToStaticMarkup(React.createElement(plugin.overview,{project:plane}));
      assert.equal(active.match(/data-cad-frame=/g).length,count);
      assert.match(active,/data-cad-frame="5a"/);
      assert.match(active,/data-cad-layout="horizontal"/);
      assert.match(active,/aria-expanded="false"/);
    }
    const markup = renderToStaticMarkup(React.createElement(plugin.overview,{project,current}));
    for (const label of ["4A","后隔板","机舱","123","127"]) assert.ok(markup.includes(label),label);
    const overview = data => renderToStaticMarkup(React.createElement(plugin.overview,{project:data}));
    for (const data of [{workflow:{nodes:[]}}, {aircraft:{segments:[]},workflow:{nodes:[]}},
      ...[{}, {frames}, {segments:[segment]}, {...model,frames:frames.map(f => ({...f,spacing_to_next_m:0}))}]
        .map(model => ({...project,model}))]) {
      const empty = overview(data);
      assert.match(empty,/data-testid="aircraft-blueprint"/);
      assert.match(empty,/暂无|请先/);
      assert.doesNotMatch(empty,/cad-segment|tc-zone|data-cad-frame=/);
    }
    const parallel = {...model,segments:[{...segment,id:"starboard"},segment],
      bulkheads:["port","other"].map(id => ({id,frame_id:"a"}))};
    for (const metadata of [{segment_sides:{s:"left",starboard:"right"},bulkhead_sides:{port:"right",other:"left"}},
      {segment_sides:{s:"left"},bulkhead_sides:{other:"left"}}, {}]) {
      const svg = overview({...project,model:{...parallel,metadata}});
      /** Read a rendered CAD hit rectangle in SVG coordinates. @param {string} id */
      function bounds(id) {
        const group = svg.split('data-cad-part="'+id+'"')[1].split("</g>")[0];
        const rect = group.match(/<rect [^>]+>/)[0];
        const y = Number(rect.match(/ y="([^"]+)"/)[1]);
        const height = Number(rect.match(/ height="([^"]+)"/)[1]);
        assert.ok(height>0);
        return [y,y+height];
      }
      const [left,right] = metadata.segment_sides ? ["s","starboard"] : ["starboard","s"];
      const [first,second] = metadata.bulkhead_sides ? ["other","port"] : ["port","other"];
      assert.ok(bounds(left)[1] <= bounds(right)[0]);
      assert.ok(bounds(first)[1] <= bounds(second)[0]);
    }
    const section = renderToStaticMarkup(React.createElement(plugin.entityEditors.layer_stack,
      {project:{...project,model:{...model,segments:[{...segment,layer_stack_id:"stack"}],
        layer_stacks:[{id:"stack",net_clearance_m:0.072,layers:wallLayers}]}}}));
    assert.match(section,/不占净空/);
    assert.equal(section.match(/class="tc-layer"/g).length,4);
    assert.match(section,/SECTION A-A/);
    assert.match(section,/data-hatch="ANSI31"[^>]*rotate\(45\)/);
    assert.match(section,/rotate\(135\)/);
    assert.match(section,/data-hatch="BATTING"[^>]*C/);
    assert.match(section,/data-material="air_gap"[^>]*fill="none"/);
    const {StackSection} = await server.ssrLoadModule("/src/domains/thermal_cabin/layers/StackSection.jsx");
    const {TooltipProvider} = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const rib = renderToStaticMarkup(React.createElement(TooltipProvider,null,React.createElement(StackSection,
      {preview:previewStack({H:0.06,layers:[{kind:"fin",thickness_mode:"derived"},wallLayers[3]]},0.04)})));
    assert.match(rib,/h 40 mm/);
    assert.match(rib,/data-nominal/);
    assert.match(rib,/data-material="fin"/);
    for (const [count,zones] of [[10,1],[13,4],[38,7]]) {
      const axis = Array.from({length:count},(_,i) => ({id:"fr"+i,label:"站"+i,order:i,spacing_to_next_m:(1+i%3)*0.3}));
      const cells = Array.from({length:zones},(_,i) => ({id:"zone"+i,name:"温区"+i}));
      const sections = cells.map((z,i) => ({id:"sec"+i,name:"舱段"+i,zone_id:z.id,
        start_frame_id:axis[i].id,end_frame_id:axis[i+1].id}));
      const multi = {frames:axis,segments:sections,zones:cells};
      const svg = renderToStaticMarkup(React.createElement(plugin.overview,{project:{...project,model:multi}}));
      assert.equal(svg.match(/data-cad-frame=/g).length,count);
      assert.equal(svg.match(/class="tc-zone"/g).length,zones);
      assert.doesNotMatch(svg,/NaN|Infinity/);
    }
    for (const panel of [plugin.overview, ...Object.values(plugin.entityEditors)]) {
      for (const data of [model, {}, {...model, layer_stacks:[{id:"custom", layers:[]}]}]) {
        const html = renderToStaticMarkup(React.createElement(panel,{project:{...project,model:data}}));
        assert.doesNotMatch(html, /NaN|Infinity|\u00b7/);
        // Before mounting, Radix assumes its controls may belong to an HTML form.
        for (const [tag] of html.matchAll(/<(?:select\b|input\b(?=[^>]*type="checkbox"))[^>]*>/g)) {
          assert.match(tag,/aria-hidden="true"/);
        }
      }
    }
  } finally { await server.close(); }
});

test("mounted controls, selections, live compression and floor bypass", {skip:!process.env.PLAYWRIGHT_CORE_PATH}, async () => {
  const {chromium} = await import(pathToFileURL(process.env.PLAYWRIGHT_CORE_PATH).href);
  const entry = "thermal-test-entry";
  const fixture = {model,physics_profile:"parametric_cabin_v1",workflow:{nodes:[{id:"balance",type:"thermal.parametric"}]}};
  const bundle = await build({root:resolve(root,"../../.."),configFile:false,logLevel:"error",
    resolve:{alias:{"@":resolve(root,"../..")}},plugins:[tailwindcss(),{name:entry,
      resolveId:id => id === entry ? entry : undefined,
      load:id => id === entry ? `
        import React from "react";
        import "@/styles.css";
        import {createRoot} from "react-dom/client";
        import {registerThermalCabinUI} from "@/domains/thermal_cabin/index.js";
        const root = createRoot(document.body.appendChild(document.createElement("main")));
        let plugin;
        registerThermalCabinUI((id,ui) => plugin = ui);
        let project = ${JSON.stringify(fixture)};
        window.showAircraft = plane => root.render(React.createElement("div",{style:{width:280}},
          React.createElement(plugin.overview,{project:plane,onSelectNode:(...args) => window.pick=args})));
        window.showEditor = name => root.render(React.createElement(React.Fragment,null,
          name === "geometry" && React.createElement(plugin.overview,{project,onSelectNode:(...args) => window.pick=args}),
          React.createElement(plugin.entityEditors[name], {
          project, onChangeModel:model => {
            project = {...project, model};
            window.edited = model;
            window.showEditor(name);
          }
        })));
        window.showEditor("geometry");
      ` : undefined}],
    build:{write:false,rolldownOptions:{input:entry,output:{format:"iife"}}}});
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  try {
    const page = await browser.newPage({viewport:{width:420,height:880}});
    const errors = [];
    page.on("pageerror",error => errors.push(error.message));
    page.setDefaultTimeout(4000);
    for (const asset of bundle.output.filter(item => item.fileName.endsWith(".css"))) {
      await page.addStyleTag({content:asset.source});
    }
    await page.addScriptTag({content:bundle.output.find(item => item.type === "chunk").code});
    /** Ensure the narrow dock contains its own overflow. @param {string} name */
    async function checkDock(name) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),name);
    }
    const forbidden = page.locator('select, input[type="checkbox"]');
    await page.getByRole("combobox").first().waitFor();
    assert.equal(await page.locator(".tc-editor").evaluate(el => getComputedStyle(el).display),"grid");
    await page.waitForFunction(() => !document.querySelector('select, input[type="checkbox"]'));
    await checkDock("geometry");
    const viewport = page.getByTestId("aircraft-blueprint");
    assert.equal((await viewport.boundingBox()).height,116);
    await page.getByRole("button",{name:"全高查看蓝图"}).click();
    await page.getByRole("dialog").getByRole("button",{name:"还原蓝图高度"}).click();
    await page.getByRole("dialog").waitFor({state:"detached"});
    await page.locator('.tc-overview [data-cad-frame="4A"]').hover();
    await page.locator(".tc-cad-readout").filter({hasText:"4A"}).waitFor();
    await page.locator('.tc-overview [data-cad-part="p"]').click();
    await page.locator('[data-entity="p"][data-state="selected"]').waitFor();
    assert.deepEqual(await page.evaluate(() => [window.pick[0],window.pick[2]]),["balance","p"]);
    await page.locator('.tc-editor [data-cad-frame="4A"]').click();
    await page.getByLabel("4A / 至下一框 m").fill("0.75");
    await page.locator('.tc-editor [data-cad-frame="后"][aria-label*="2 m"]').waitFor();
    assert.ok(await page.locator('[data-entity="a"]').getByLabel("删除").isDisabled());
    await page.getByRole("tab",{name:"透明面"}).click();
    await page.getByRole("switch").click();
    await page.waitForFunction(() => window.edited.windows[0].optical_count === 2);
    for (const name of ["温区","隔板","长桁","舱段"]) await page.getByRole("tab",{name}).click();
    await page.evaluate(() => window.showEditor("layer_stack"));
    assert.equal(await page.locator(".tc-wall-section").evaluate(el => getComputedStyle(el).backgroundImage),"none");
    await page.locator('[data-testid="stack-section"] [role="button"]').filter({has:page.locator('[data-hatch="BATTING"]')}).click();
    assert.equal(await page.evaluate(() => document.activeElement.tagName),"INPUT");
    await page.getByLabel("净空 H (mm)",{exact:true}).fill("30");
    await page.waitForFunction(() => Number(document.querySelector("[data-compression]").dataset.compression) > 0);
    await page.getByRole("switch",{name:"内侧气隙",exact:true}).click();
    await page.getByRole("switch",{name:"外侧第二气隙",exact:true}).click();
    await page.waitForFunction(() => window.edited.layer_stacks[0].layers.filter(layer => layer.kind === "air_gap").length === 2);
    await checkDock("stack");
    assert.equal(await forbidden.count(),0);
    await page.evaluate(() => window.showEditor("floor"));
    await page.getByRole("checkbox",{name:"毛毡"}).click();
    await page.locator('[data-layer="carpet"]').waitFor();
    await checkDock("floor");
    await page.getByRole("switch",{name:"全局地板"}).click();
    await page.waitForFunction(() => window.edited.project_floor_enabled === false && window.edited.floors[0].carpet_enabled);
    const axis = Array.from({length:65},(_,i) => ({id:"f"+i,label:i===6?"5a":String(i),order:i,spacing_to_next_m:i%2 ? .265 : .53}));
    const plane = {...fixture,model:{...model,frames:axis,segments:[{...segment,start_frame_id:"f0",end_frame_id:"f64"}]},
      workflow:{nodes:[{id:"start",type:"parametric.boundary"},{id:"station",type:"parametric.geometry"}]}};
    await page.evaluate(plane => window.showAircraft(plane),plane);
    await page.locator('[data-cad-frame="5a"]').click();
    assert.equal(await page.locator(".left-rail-blueprint [data-cad-frame]").count(),65);
    assert.deepEqual(await page.evaluate(() => [window.pick[0],window.pick[2]]),["station","f6"]);
    assert.equal(await forbidden.count(),0);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});
