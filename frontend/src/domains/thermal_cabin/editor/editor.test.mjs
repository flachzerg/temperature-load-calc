/**
 * OpenSpec Track D implementation plan and executable acceptance.
 * 1. Preserve scenario libraries and validate only the five aircraft steps.
 * 2. Exercise the shared tooltip root, engineering tables and live CAD picks.
 * 3. Check draft, aircraft and calculation exports against the workbench contract.
 * Track 4 (reviewed OpenSpec T9): exercise optional model fields in steps
 * 1, 3 and 5, hardware row operations, diagnostic navigation and both exports.
 * Keep state and closure math in editorModel, views in Step*.jsx, shared table
 * controls in Step1 and the preview alongside the workspace. Retain these
 * sources with the plugin. Build in memory, leaving no generated fixtures.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {readFile,readdir} from "node:fs/promises";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import tailwindcss from "@tailwindcss/vite";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {build,createServer} from "vite";
import {blankProject,prepareProject,stations,insertFrame,referenced,parseGrid,resolveEditor,
  wallPreview,beamFields,makeRow,applyGrid,exportProject,put,rowReferenced} from "./editorModel.js";

const dir=import.meta.dirname;
const config={root:resolve(dir,"../../../.."),configFile:false,logLevel:"error",
  resolve:{alias:{"@":resolve(dir,"../../..")}},optimizeDeps:{noDiscovery:true,include:[]}};
/** Build a short, dimensioned example independent of catalog presets. @returns {object} */
function fixture(){
  const project=blankProject();
  const m=project.model;
  m.name="试验机";
  m.reference_datum_m=1;
  m.frame_stations=stations([],3,1).map(f=>({...f,height_m:.02,thickness_m:.002,perimeter_m:4,root_width_m:.01}));
  const segment=makeRow("segments",0);
  segment.bounds={start_frame_id:m.frame_stations[0].id,end_frame_id:m.frame_stations[2].id,coverage:"full"};
  segment.zone_id=m.zones[0].id;
  segment.skin_area={basis:"gross_given",value_m2:8};
  segment.windows=[{...makeRow("windows",0),count:2,area_m2:.5,transmittance:.6,u_w_m2_k:2}];
  Object.assign(m.thermal_defaults,{skin_thickness_m:.002,liner_thickness_m:.002,insulation_thickness_m:.04});
  for(const part of ["rib","net_skin"]) segment.wall[part]={clearance_m:.05,inner_gap:{enabled:true,thickness_mode:"residual"}};
  m.floor_enabled=true;
  segment.floor.enabled=true;
  m.segments=[segment];
  return project;
}

test("blank and derived projects keep dimensions unknown and source immutable",()=>{
  const blank=blankProject();
  assert.equal(blank.model.model_version,"vnext-1");
  assert.deepEqual(blank.model.frame_stations,[]);
  assert.deepEqual(blank.model.stringer_stations,[]);
  assert.deepEqual(blank.model.segments,[]);
  assert.equal(stations([],3,null)[0].spacing_to_next_m,null);
  const source=fixture(),copy=prepareProject(source);
  copy.model.segments[0].name="改型";
  assert.notEqual(source.model.segments[0].name,"改型");
  assert.equal(copy.model.id,source.model.id);
  const frames=insertFrame(stations([],6,.6),4);
  assert.equal(frames[5].label,"5a");
  assert.equal(frames[4].spacing_to_next_m+frames[5].spacing_to_next_m,.6);
  assert.ok(referenced(source.model,source.model.frame_stations[0].id));
});

test("Excel paste, quoted CSV and invalid cell handling",()=>{
  assert.deepEqual(parseGrid("\ufeff5a\t0.3\r\n6\t\r\n"),[["5a","0.3"],["6",""]]);
  assert.deepEqual(parseGrid('"A,B","C""D"\n"two\nlines",4'),[["A,B",'C"D'],["two\nlines","4"]]);
  assert.throws(()=>parseGrid('"unclosed'),/引号/);
  const cols=[{key:"label",text:true},{key:"spacing_to_next_m"}];
  const rows=applyGrid([],"5a\t0.2\n6\t",cols,i=>makeRow("frame_stations",i));
  assert.equal(rows[0].spacing_to_next_m,.2);
  assert.equal(rows[1].spacing_to_next_m,null);
  assert.throws(()=>applyGrid(rows,"6\tbad",cols),/第 1 行/);
});

test("stationing, opaque basis, root subtraction and negative areas",()=>{
  const project=fixture(),segment=project.model.segments[0];
  const local=resolveEditor(project);
  assert.equal(local.frames[2].x_m,3);
  assert.equal(local.totals.area_glass_m2,1);
  assert.equal(local.totals.area_opaque_m2,7);
  assert.equal(local.totals.area_net_m2,7-local.totals.area_root_m2);
  segment.skin_area={basis:"opaque_given",value_m2:5};
  assert.equal(resolveEditor(project).totals.area_gross_m2,6);
  segment.skin_area={basis:"geometry"};
  assert.equal(resolveEditor(project).totals.area_gross_m2,8);
  segment.skin_area={basis:"gross_given",value_m2:.4};
  const bad=resolveEditor(project);
  assert.ok(bad.totals.area_net_m2<0);
  assert.ok(bad.diagnostics.some(d=>d.step===2&&d.severity==="error"));
});

test("rib and net skin reserve rigid layers, residual air and equivalent resistance",()=>{
  const p=fixture(),m=p.model,s=m.segments[0];
  const rib=wallPreview(m.thermal_defaults,s.wall.rib,.02);
  assert.ok(Math.abs(rib.compression-.01)<1e-9);
  const net=s.wall.net_skin;
  net.outer_gap={enabled:true,thickness_mode:"equivalent_r",equivalent_r_m2_k_w:.2};
  assert.ok(Math.abs(wallPreview(m.thermal_defaults,net).gaps[0].effective-.01)<1e-9);
  net.outer_gap.thickness_mode="residual";
  assert.match(wallPreview(m.thermal_defaults,net).conflict,/多个/);
  assert.ok(wallPreview(m.thermal_defaults,{clearance_m:.001},.02).conflict);
});

test("beam perimeter and prescribed heat transfer are independent and gated",()=>{
  const p=fixture(),s=p.model.segments[0];
  assert.deepEqual(beamFields.map(c=>c.symbol),["u","L","λ","A_1","A_2","A_3","A_4"]);
  s.floor.specified_u_w_m2_k=2;
  const beamErrors=()=>resolveEditor(p).diagnostics.filter(d=>d.path.includes(".beam."));
  for(const c of beamFields) assert.ok(beamErrors().some(d=>d.path.endsWith(c.key)));
  s.floor.method="specified_u";
  assert.deepEqual(beamErrors(),[]);
  p.model.floor_enabled=false;
  assert.equal(resolveEditor(p).diagnostics.some(d=>d.step===4),false);
});

test("model defaults resolve without rewriting legacy fields, nulls or pack order",()=>{
  const source=fixture();
  source.scenario_sets=[
    {id:"first",name:"原始工况",scenarios:[{id:"case",ambient_temperature_c:22,solar_irradiance_w_m2:null,extra:{key:2}}]},
    {id:"second",scenarios:[{id:"legacy",skin_mode:"recovery",skin_c:33,altitude_m:null}]},
  ];
  const original=structuredClone(source.scenario_sets),p=prepareProject(source);
  assert.deepEqual(p.scenario_sets,original);
  p.model.segments[0].wall.rib.insulation={thickness_m:.045};
  p.model.thermal_defaults.insulation_thickness_m=.065;
  const out=exportProject(p,{calculate:true,defaultScenarioSet:{scenarios:[{id:"alternative"}]}}),wall=out.model.segments[0].wall;
  assert.equal(wall.rib.insulation.thickness_m,.045);
  assert.equal(wall.net_skin.insulation.thickness_m,.065);
  assert.equal(p.model.segments[0].wall.net_skin.insulation,undefined);
  assert.deepEqual(out.scenario_sets,original);
  out.scenario_sets[0].scenarios[0].extra.key=3;
  assert.deepEqual(p.scenario_sets,original);
  assert.deepEqual(source.scenario_sets,original);
});

test("only calculate mounts a default pack, and external data cannot veto an aircraft",()=>{
  const defaultScenarioSet={id:"library",name:"地面",scenarios:[{id:"point",mode:"ground",ambient_c:22,cabin_c:24}]};
  for(const packs of [[],[{id:"draft",scenarios:[]}],[{id:"placeholder"}]]){
    const p=prepareProject({...fixture(),scenario_sets:packs});
    p.model.internal_loads=[{}];
    const diagnostics=resolveEditor(p).diagnostics;
    assert.ok(diagnostics.every(d=>d.step>=1&&d.step<=5&&d.path.startsWith("model.")&&!d.path.includes("internal_loads")));
    assert.deepEqual(exportProject(p,{defaultScenarioSet}).scenario_sets,packs);
    const out=exportProject(p,{calculate:true,defaultScenarioSet});
    assert.deepEqual(out.scenario_sets,[defaultScenarioSet]);
    assert.notEqual(out.scenario_sets[0].scenarios,defaultScenarioSet.scenarios);
    assert.equal(exportProject(p,{calculate:true}).scenario_sets[0].scenarios[0].mode,"ground");
    assert.deepEqual(p.scenario_sets,packs);
  }
});

const hardware=["internal_radiations","deicing_systems","leakage_paths"];

/** Populate the optional aircraft data without introducing scenario controls. @returns {object} */
function extendedFixture(){
  const p=fixture(),m=p.model,s=m.segments[0];
  Object.assign(m.zones[0],{volume_m3:20,pressure_pa:78000,equipment_thermal_mass_j_k:0});
  m.partitions=[{...makeRow("partitions",0),perimeter_m:3,edge_fin_geometry:"strip",adjacent_h_w_m2_k:6,
    metal_conductivity_w_m_k:121,insulation_conductivity_w_m_k:.04}];
  m.materials=[{id:"alloy",name:"铝合金_1",density_kg_m3:2700,specific_heat_j_kg_k:900,emissivity_ir:.7,solar_absorptivity:0}];
  Object.assign(s.wall.rib.inner_gap,{orientation:"inclined",tilt_deg:30,cavity_height_m:.45});
  s.wall.net_skin.outer_gap={enabled:false,cavity_height_m:.6,orientation:"vertical",tilt_deg:90};
  s.wall.outer_surface={emissivity_ir:.88,solar_absorptivity:.35,characteristic_length_x_m:3,projected_area_ratio:.64};
  s.wall.ventilation={channel_width_m:.4,flow_length_m:2,rib_fin_height_m:.03,flow_direction:"exhaust"};
  Object.assign(s.windows[0],{secondary_inward_fraction:0,optical_layers:[{transmittance:.8},{transmittance:.7}]});
  for(const type of hardware) m[type]=[{...makeRow(type,0),zone_id:m.zones[0].id,metadata:{test:0}}];
  p.workflow={options:{profile:"custom",switches:{anti_icing:true}}};
  return p;
}

test("untouched optional data stays absent, hardware edits preserve IDs and source data",()=>{
  const original=fixture();
  let draft=prepareProject(original);
  for(const type of hardware){
    assert.ok(!Object.hasOwn(exportProject(draft).model,type));
    const first=makeRow(type,0),second=makeRow(type,1);
    assert.notEqual(first.id,second.id);
    draft=put(draft,"model."+type,[first,second]);
    draft=put(draft,"model."+type+".1.zone_id",draft.model.zones[0].id);
    assert.ok(referenced(draft,draft.model.zones[0].id));
    draft=put(draft,"model."+type,draft.model[type].filter(row=>row.id!==first.id));
    assert.deepEqual(exportProject(draft).model[type],[{...second,zone_id:draft.model.zones[0].id}]);
    assert.equal(original.model[type],undefined);
  }
  assert.deepEqual(resolveEditor(draft).diagnostics,resolveEditor(original).diagnostics);
});

test("chapter 3 data survives save and calculation, empty overrides restore absence",()=>{
  const source=extendedFixture(),original=structuredClone(source),draft=prepareProject(source);
  for(const calculate of [false,true]){
    const out=exportProject(draft,{calculate}),m=out.model,s=m.segments[0],before=source.model.segments[0];
    for(const key of [...hardware,"materials","zones","partitions"]) assert.deepEqual(m[key],source.model[key]);
    assert.deepEqual(out.workflow,source.workflow);
    for(const key of ["outer_surface","ventilation"]) assert.deepEqual(s.wall[key],before.wall[key]);
    for(const [part,gap] of [["rib","inner_gap"],["net_skin","outer_gap"]]){
      const expected=before.wall[part][gap];
      for(const key of Object.keys(expected)) assert.equal(s.wall[part][gap][key],expected[key]);
    }
    assert.deepEqual(s.windows,before.windows);
    m.internal_radiations[0].metadata.test=4;
    assert.equal(draft.model.internal_radiations[0].metadata.test,0);
  }
  const path="model.segments.0.windows.0.secondary_inward_fraction";
  const bad=resolveEditor(put(draft,path,1.01)).diagnostics;
  assert.ok(bad.some(issue=>issue.step===5&&issue.path===path));
  for(const value of [undefined,0,1]) assert.ok(!resolveEditor(put(draft,path,value)).diagnostics.some(issue=>issue.path===path));
  assert.ok(!Object.hasOwn(exportProject(put(draft,path,undefined)).model.segments[0].windows[0],"secondary_inward_fraction"));
  const edited=put(fixture(),"model.segments.0.wall.net_skin.outer_gap.cavity_height_m",.5);
  assert.equal(exportProject(edited).model.segments[0].wall.net_skin.outer_gap.enabled,false);
  const blank=blankProject();
  blank.model.segments=[makeRow("segments",0)];
  for(const field of ["net_skin.outer_gap.cavity_height_m","ventilation.channel_width_m","outer_surface.projected_area_ratio"]){
    const key="model.segments.0.wall."+field;
    const cleared=put(put(blank,key,.5),key,undefined);
    assert.deepEqual(cleared,blank);
    assert.deepEqual(exportProject(cleared),exportProject(blank));
  }
  assert.deepEqual(source,original);
});

test("a windshield link protects the referenced window and its owning segment",()=>{
  const p=extendedFixture(),s=p.model.segments[0],window=s.windows[0];
  assert.equal(rowReferenced(p,s),false);
  p.model.deicing_systems[0].surface_ref_id=window.id;
  assert.equal(rowReferenced(p,window),true);
  assert.equal(rowReferenced(p,s),true);
  p.model.deicing_systems=[];
  assert.equal(rowReferenced(p,window),false);
  assert.equal(rowReferenced(p,s),false);
});

test("thermal domain registers the same standalone aircraft editor",async()=>{
  const server=await createServer({...config,server:{middlewareMode:true,watch:null,hmr:false,ws:false}});
  try{
    const {registerThermalCabinUI}=await server.ssrLoadModule("/src/domains/thermal_cabin/index.js");
    const {AircraftEditorWorkspace}=await server.ssrLoadModule("/src/domains/thermal_cabin/editor/AircraftEditorWorkspace.jsx");
    let plugin;
    registerThermalCabinUI((_,ui)=>{plugin=ui;});
    assert.equal(plugin.aircraftEditor,AircraftEditorWorkspace);
  }finally{await server.close();}
});

test("standalone in-memory Vite build, five SSR steps and presentation rules",async()=>{
  for(const file of await readdir(dir)){
    if(!/\.(jsx?|css)$/.test(file)) continue;
    assert.doesNotMatch(await readFile(resolve(dir,file),"utf8"),/<(?:input|select|button|table|label|details)\b|\u00b7|请在此输入|点击下方|设计预览|参与求解|尚未写入模型/,file);
  }
  await build({...config,build:{write:false,rolldownOptions:{input:resolve(dir,"AircraftEditorWorkspace.jsx")}}});
  const server=await createServer({...config,server:{middlewareMode:true,watch:null,hmr:false,ws:false}});
  try{
    const {AircraftEditorWorkspace:Editor}=await server.ssrLoadModule("/src/domains/thermal_cabin/editor/AircraftEditorWorkspace.jsx");
    const {TooltipProvider}=await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const dimensioned=fixture();
    dimensioned.model.segments[0].floor.beam.fin_length_m=.065;
    dimensioned.model.partitions=[{...makeRow("partitions",0),frame_id:dimensioned.model.frame_stations[1].id}];
    for(const project of [blankProject(),dimensioned]){
      for(let step=1;step<=5;step++){
        const html=renderToStaticMarkup(React.createElement(TooltipProvider,null,
          React.createElement(Editor,{project,initialStep:step,sourceLabel:"派生自 test_plane"})));
        assert.equal((html.match(/role="tab"/g)??[]).length,5);
        for(const label of ["机身骨架","结构几何","壁面与物性","气密地板","透明面"]) assert.ok(html.includes(label));
        assert.doesNotMatch(html,/工况包|工况名|蒙皮边界|<title[ >]/);
        assert.ok(html.includes('data-editor-step="'+step+'"'));
        const titles={1:["温区第三章扩展物性","隔板第三章扩展物性","附加热源与边界硬件（第三章）"],
          3:["材料热容与辐射物性（瞬态与外平衡）",...(project.model.segments.length?["空气夹层腔高、倾角与强迫通风"]:[])],
          5:project.model.segments.length?["透明面第三章扩展物性"]:[]};
        for(const title of titles[step]??[]) assert.ok(html.includes(title),title);
        const cards=html.match(/<div\b[^>]*class="ae-extension ae-block"[^>]*>/g)??[];
        assert.equal(cards.length,(titles[step]??[]).length);
        for(const card of cards) assert.match(card,/data-state="closed"/);
        assert.doesNotMatch(html,/aria-label="(?:设备热容|腔高|比热容|二次向舱放热比例)"/);
        assert.match(html,/保存并计算/);
        assert.doesNotMatch(html,/NaN|Infinity|\u00b7/);
        for(const [tag] of html.matchAll(/<(?:select\b|input\b(?=[^>]*type="checkbox"))[^>]*>/g)) assert.match(tag,/aria-hidden="true"/);
        const visible=html.replace(/<[^>]+>/g," ")+Array.from(html.matchAll(/(?:title|aria-label)="([^"]+)"/g),m=>m[1]).join(" ");
        assert.doesNotMatch(visible,/[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9]+| [|/] /);
        if(project.model.segments.length){
          assert.match(html,[null,/框间距/,/典型桁/,/肋片区域/,/地板梁/,/窗组名/][step]);
          assert.match(html,/data-cad-group="windows"/);
          assert.match(html,/data-cad-group="bulkheads"/);
          assert.match(html,/data-cad-group="segments"/);
          assert.ok(html.includes('data-cad-part="'+project.model.segments[0].windows[0].id+'"'));
          assert.match(html,/data-cad-group="floors"/);
          assert.match(html,/data-cad-group="frames"/);
          if(step===3||step===4) assert.match(html,/SECTION A-A/);
          else {assert.match(html,/已闭合/);assert.match(html,/<msub>/);}
        }
      }
    }
  }finally{await server.close();}
});

test("diagnostics open only the owning chapter 3 card and render its optional fields",async()=>{
  const server=await createServer({...config,server:{middlewareMode:true,watch:null,hmr:false,ws:false}});
  try{
    const {TooltipProvider}=await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const project=extendedFixture(),model=project.model,base="model.segments.0";
    const ctx={project,model,base,segment:model.segments[0],index:0,fin:0,selection:"",local:resolveEditor(project),errors:new Map()};
    const cases=[
      ["Step1Skeleton","model.zones.0.pressure_pa",["容积","舱压","设备热容","78000"]],
      ["Step1Skeleton","model.partitions.0.perimeter_m",["边缘肋片形式","条带","邻舱换热系数","金属导热系数","隔热层导热系数"]],
      ["Step1Skeleton","model.internal_radiations.0.area_m2",["新增内表面长波辐射偶对","新增防冰系统","新增空气密封泄漏通道","喷口宽度","允许漏气率"]],
      ["Step3Wall","model.materials.0.density_kg_m3",["铝合金 1","密度","比热容","红外发射率","太阳吸收率"]],
      ["Step3Wall",base+".wall.rib.inner_gap.tilt_deg",["腔高","倾斜","净蒙皮外气隙","特征长度","投影面积比","通道宽","流程长","肋高","排气"]],
      ["Step5Glazing",base+".windows.0.secondary_inward_fraction",["二次向舱放热比例","2 层"]],
    ];
    for(const [name,target,labels] of cases){
      const module=await server.ssrLoadModule("/src/domains/thermal_cabin/editor/"+name+".jsx");
      const html=renderToStaticMarkup(React.createElement(TooltipProvider,null,React.createElement(module[name],{ctx:{...ctx,target}})));
      const triggers=html.match(/<button\b[^>]*class="[^"]*ae-extension-trigger[^"]*"[^>]*>/g)??[];
      assert.equal(triggers.filter(tag=>tag.includes('aria-expanded="true"')).length,1,target);
      assert.ok(html.includes('data-path="'+target+'"'),target);
      for(const label of labels) assert.ok(html.includes(label),label);
      const visible=html.replace(/<[^>]+>/g," ")+Array.from(html.matchAll(/(?:title|aria-label)="([^"]+)"/g),m=>m[1]).join(" ");
      assert.doesNotMatch(visible,/[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9]+| [|/] |\u00b7/);
    }
  }finally{await server.close();}
});

test("server round-trip preserves every catalog baseline and matches local geometry",{skip:!process.env.AIRCRAFT_TEST_URL},async()=>{
  const origin=process.env.AIRCRAFT_TEST_URL;
  /** Call an isolated local test instance. @param {string} path @param {object} [body] @returns {Promise<object>} */
  async function api(path,body){
    const response=await fetch(origin+path,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{});
    const data=await response.json();
    assert.ok(response.ok,data.error);
    return data;
  }
  const catalog=await api("/api/workflows?api_version=5");
  const blank=await api("/api/aircraft/blank",{});
  const fresh=prepareProject(blank.project,blank.materials);
  fresh.model.frame_stations=stations([],2,.5).map(row=>({...row,material_id:fresh.model.materials[0].id,
    height_m:.01,thickness_m:.002,perimeter_m:2,root_width_m:.008}));
  const cabin=makeRow("segments",0);
  cabin.bounds.start_frame_id=fresh.model.frame_stations[0].id;
  cabin.bounds.end_frame_id=fresh.model.frame_stations[1].id;
  cabin.skin_area.basis="geometry";
  cabin.zone_id=fresh.model.zones[0].id;
  for(const key of ["rib","net_skin"]) Object.assign(cabin.wall[key],{clearance_m:.07,inner_gap:{enabled:true,thickness_mode:"residual"}});
  fresh.model.segments.push(cabin);
  assert.ok(!fresh.scenario_sets.some(pack=>pack.scenarios.length));
  /** Confirm the edited envelope crosses the actual calculation boundary. @param {object} project */
  async function calculate(project){
    const result=await api("/api/workflow/calculate",{project,single_case_only:true,scenario_id:project.scenario_sets[0].scenarios[0].id});
    assert.ok(result.active_case_detail.sankey.balance.passed);
  }
  assert.deepEqual(resolveEditor(fresh).diagnostics.filter(d=>d.severity==="error"),[]);
  await calculate(exportProject(fresh,{calculate:true}));
  const extended=structuredClone(fresh);
  const sample=extendedFixture().model;
  Object.assign(extended.model.zones[0],{volume_m3:14,pressure_pa:80000,equipment_thermal_mass_j_k:0});
  Object.assign(extended.model.materials[0],{density_kg_m3:2700,specific_heat_j_kg_k:900,emissivity_ir:.79,solar_absorptivity:.4});
  const wall=extended.model.segments[0].wall;
  wall.outer_surface=sample.segments[0].wall.outer_surface;
  wall.ventilation=sample.segments[0].wall.ventilation;
  wall.net_skin.outer_gap={orientation:"inclined",cavity_height_m:.6,tilt_deg:45};
  const review=await api("/api/aircraft/resolve",{project:exportProject(extended,{calculate:true})});
  assert.ok(review.valid,JSON.stringify(review.diagnostics));
  const planes=catalog.presets.filter(p=>p.catalog_role==="aircraft_baseline");
  assert.ok(planes.length>=2);
  for(const item of planes){
    const {project,materials}=await api("/api/aircraft/derive",{source_project:item.default_project});
    const draft=prepareProject(project,materials),local=resolveEditor(draft),out=exportProject(draft);
    const remote=await api("/api/aircraft/resolve",{project:out});
    await calculate(out);
    assert.equal(remote.valid,true,JSON.stringify(remote.diagnostics.filter(d=>d.severity==="error")));
    assert.deepEqual(local.diagnostics.filter(d=>d.severity==="error"),[]);
    for(const [key,value] of Object.entries(remote.resolved.totals)) assert.ok(Math.abs(local.totals[key]-value)<1e-8,key);
    for(const [i,s] of remote.resolved.segments.entries()){
      const views=local.segments[i].sections;
      const ribs=[...s.wall_rib_frames,...s.wall_rib_stringers];
      assert.equal(views.rib.length,ribs.length);
      for(const [j,section] of [...ribs,s.wall_net_skin].entries()){
        const view=j===ribs.length?views.net_skin[0]:views.rib[j];
        assert.ok(Math.abs(view.compression-section.compression_m)<1e-10);
      }
    }
  }
});

test("mounted controls, linked CAD, draft, calculation and stale resolution",{skip:!process.env.PLAYWRIGHT_CORE_PATH},async()=>{
  const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_CORE_PATH).href);
  const entry="aircraft-editor-test";
  const code=[
    'import React from "react";import {createRoot} from "react-dom/client";import "@/styles.css";',
    'import {AircraftEditorWorkspace} from "@/domains/thermal_cabin/editor/AircraftEditorWorkspace";',
    'import {TooltipProvider} from "@/components/ui/tooltip";',
    'const root=createRoot(document.body.appendChild(document.createElement("main")));',
    'window.mount=project=>root.render(React.createElement(TooltipProvider,null,React.createElement(AircraftEditorWorkspace,{project,',
    'defaultScenarioSet:{id:"library",name:"地面",scenarios:[{id:"point",mode:"ground",ambient_c:22,cabin_c:24}]},',
    'onSaveDraft:p=>window.saved=p,onSave:p=>window.aircraft=p,onSaveAndCalculate:p=>window.calculated=p,',
    'onResolve:async p=>{',
    '  window.resolved=p;',
    '  const diagnostics=[{path:"scenario_sets[0].scenarios",step:6,severity:"error",message:"请补充计算工况"}];',
    '  if(p.model.name==="旧值") await new Promise(resolve=>window.finishOld=resolve);',
    '  if(["旧值","待修改"].includes(p.model.name)) diagnostics.push({path:"model.name",step:1,severity:"error",message:"机型名无效"});',
    '  return {valid:false,diagnostics};',
    '}})));',
  ].join("\n");
  const bundle=await build({...config,plugins:[tailwindcss(),{name:entry,resolveId:id=>id===entry?entry:undefined,
    load:id=>id===entry?code:undefined}],build:{write:false,rolldownOptions:{input:entry,output:{format:"iife"}}}});
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(5500);
    await page.route("http://localhost/**",route=>route.fulfill({body:"<!doctype html><html><body></body></html>",contentType:"text/html"}));
    await page.goto("http://localhost/");
    for(const asset of bundle.output.filter(o=>o.fileName.endsWith(".css"))) await page.addStyleTag({content:asset.source});
    await page.addScriptTag({content:bundle.output.find(o=>o.type==="chunk").code});
    const mounted=fixture();
    mounted.model.materials=[{id:"metal",name:"金属",conductivity_w_m_k:121}];
    mounted.model.partitions=[makeRow("partitions",0)];
    await page.evaluate(project=>window.mount(project),mounted);
    const tab=name=>page.getByRole("tab",{name}).click();
    const field=name=>page.getByLabel(name,{exact:true}).first();
    await field("机型名").waitFor();
    for(const [selector,height] of [[".ae-top",44],[".ae-nav",40],[".ae-bottom",44]]){
      assert.equal((await page.locator(selector).boundingBox()).height,height);
    }
    assert.equal((await page.locator(".ae-divider").boundingBox()).width,1);
    assert.equal(await page.getByRole("tab").count(),5);
    assert.ok((await page.locator(".ae-preview").boundingBox()).width>=340);
    assert.deepEqual(await page.locator(".ae-top button").evaluateAll(items=>items.map(item=>item.dataset.variant)),
      ["ghost","ghost","outline","default"]);
    const splitter=page.getByRole("separator",{name:"调整预览宽度"});
    await splitter.press("ArrowLeft");
    assert.equal(await splitter.getAttribute("aria-valuenow"),"63");
    await splitter.dblclick();
    assert.equal(await splitter.getAttribute("aria-valuenow"),"65");
    await field("机型名").fill("待修改");
    await page.waitForFunction(()=>window.resolved?.model.name==="待修改");
    await page.getByText("1 错误",{exact:true}).waitFor();
    assert.ok(await page.locator(".ae-top").getByText("保存机型").isDisabled());
    assert.ok(await page.locator(".ae-top").getByText("保存草稿").isEnabled());
    await field("机型名").fill("旧值");
    await page.waitForFunction(()=>!!window.finishOld);
    await field("机型名").fill("编辑测试");
    await page.waitForFunction(()=>window.resolved?.model.name==="编辑测试");
    await page.evaluate(()=>window.finishOld());
    await page.getByText("校验通过",{exact:true}).waitFor();
    assert.ok(await page.locator(".ae-top").getByText("保存机型").isEnabled());
    await page.locator(".ae-top").getByText("保存机型").click();
    assert.equal(await page.evaluate(()=>window.aircraft.scenario_sets[0].scenarios.length),0);
    for(const name of ["保存并计算","下一步"]){
      const button=page.getByRole("button",{name,exact:true});
      await button.hover();
      await button.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
      assert.deepEqual(await button.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).color]),
        ["rgb(15, 75, 80)","rgb(255, 255, 255)"]);
    }
    await page.locator(".ae-top").getByText("保存草稿").click();
    assert.equal(await page.evaluate(()=>window.saved.model.name),"编辑测试");
    await page.getByRole("button",{name:/温区第三章扩展物性/}).click();
    await field("容积").fill("14.2");
    await field("设备热容").fill("0");
    await field("舱压").fill("78000");
    await field("舱压").clear();
    await page.getByRole("button",{name:/隔板第三章扩展物性/}).click();
    await field("金属导热系数").fill("124");
    await field("边缘肋片形式").click();
    await page.getByRole("option",{name:"圆形",exact:true}).click();
    await page.getByRole("button",{name:/附加热源与边界硬件/}).click();
    for(const [type,title,label] of [["internal_radiations","内表面长波辐射偶对","辐射面积"],
      ["deicing_systems","防冰系统","加热面积"],["leakage_paths","空气密封泄漏通道","参考压差"]]){
      const add=page.getByRole("button",{name:"新增"+title,exact:true});
      await add.click();
      await field(label).fill("0.6");
      await add.click();
      const table=page.getByRole("table",{name:title,exact:true});
      await table.getByRole("button",{name:"删除"}).last().click();
      await page.locator(".ae-top").getByText("保存草稿").click();
      assert.equal(await page.evaluate(key=>window.saved.model[key].length,type),1);
      assert.equal(await field(label).inputValue(),"0.6");
      if(type==="deicing_systems"){
        await field("防冰形式").click();
        await page.getByRole("option",{name:"电热风挡",exact:true}).click();
        await field("向舱放热比例").fill("0.45");
        assert.equal(await field("喷口宽度").count(),0);
      }
      await table.getByRole("button",{name:"删除"}).click();
      assert.equal(await field(label).count(),0);
    }
    assert.equal(await page.getByRole("tab").count(),5);
    await field("框总数").fill("2");
    await field("框总数").press("Enter");
    assert.equal(await field("框总数").inputValue(),"3");
    await page.getByText("插入1a",{exact:true}).click();
    assert.equal(await field("框总数").inputValue(),"4");
    await tab(/结构几何/);
    await field("框高").fill("0.023");
    await tab(/壁面与物性/);
    await page.getByTestId("stack-section").waitFor();
    await page.getByRole("button",{name:/材料热容与辐射物性/}).click();
    await field("密度").fill("2700");
    await field("比热容").fill("900");
    await page.getByRole("button",{name:/空气夹层腔高/}).click();
    await field("腔高").fill("0.52");
    await field("通道宽").fill("0.15");
    await tab(/地板/);
    await field("周缘").fill("0.25");
    await field("考虑地板换热").click();
    assert.equal(await field("周缘").count(),0);
    await field("考虑地板换热").click();
    assert.equal(await field("周缘").inputValue(),"0.25");
    await page.locator('[data-cad-group="windows"]').first().click();
    await page.locator('[data-editor-step="5"]').waitFor();
    await page.getByRole("button",{name:/透明面第三章扩展物性/}).click();
    await field("二次向舱放热比例").fill("0.32");
    await page.getByText("光学几何",{exact:true}).click();
    await field("法向量 x").fill("1");
    assert.ok(await page.getByRole("button",{name:"下一步"}).isDisabled());
    const table=page.getByRole("table",{name:"窗组"});
    for(const selector of ["th:first-child","th.ae-actions","td:first-child","td.ae-actions"]){
      assert.equal(await table.locator(selector).first().evaluate(el=>getComputedStyle(el).position),"sticky");
    }
    await page.locator(".ae-top").getByText("保存并计算").click();
    const result=await page.evaluate(()=>window.calculated.model);
    assert.equal(result.zones[0].volume_m3,14.2);
    assert.equal(result.zones[0].equipment_thermal_mass_j_k,0);
    assert.equal(result.partitions[0].edge_fin_geometry,"circular");
    assert.equal(result.partitions[0].metal_conductivity_w_m_k,124);
    assert.equal(result.materials[0].density_kg_m3,2700);
    assert.equal(result.materials[0].specific_heat_j_kg_k,900);
    assert.ok(!Object.hasOwn(result.zones[0],"pressure_pa"));
    for(const key of hardware) assert.deepEqual(result[key],[]);
    assert.equal(result.segments[0].wall.rib.inner_gap.cavity_height_m,.52);
    assert.equal(result.segments[0].wall.ventilation.channel_width_m,.15);
    assert.equal(result.segments[0].windows[0].secondary_inward_fraction,.32);
    assert.equal(await page.evaluate(()=>window.calculated.scenario_sets[0].scenarios[0].ambient_c),22);
    assert.equal(await page.locator('select,input[type="checkbox"]').count(),0);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
