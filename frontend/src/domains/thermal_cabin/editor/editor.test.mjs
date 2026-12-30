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
import {blankProject,prepareProject,stations,frameSpacing,insertFrame,insertFramesShift,deleteFrameShift,syncFrameGroups,referenced,parseGrid,resolveEditor,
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

  // Insert-then-delete round-trip preserves UUIDs, labels, and total length while clamping crossings >= 0.
  const rt=fixture();
  rt.model.segments[0].stringers=[{...makeRow("stringers",0),count:4,crossings:2}];
  const ins=insertFramesShift(rt.model.frame_stations,0,{count:1,spacingMode:"split_interval",inheritGeometry:true});
  const midModel={...structuredClone(rt.model),frame_stations:ins.nextRows};
  const del=deleteFrameShift(midModel,ins.insertedIds[0]);
  assert.equal(del.ok,true);
  assert.equal(del.nextModel.frame_stations.length,3);
  assert.deepEqual(del.nextModel.frame_stations.map(f=>f.id),rt.model.frame_stations.map(f=>f.id));
  assert.deepEqual(del.nextModel.frame_stations.map(f=>f.label),rt.model.frame_stations.map(f=>f.label));
  assert.equal(del.nextModel.segments[0].stringers[0].crossings,0);

  // Invalid insert count reports updated copy.
  assert.throws(()=>insertFramesShift(rt.model.frame_stations,0,{count:0}),/插入数量须为正整数/);
});

test("frame deletion synchronizes custom model.frame_groups without blocking",()=>{
  const base=fixture();
  const ins=insertFramesShift(base.model.frame_stations,0,{count:3,spacingMode:"split_interval",inheritGeometry:true});
  const [fA,fB,fC]=ins.insertedIds;
  const f0=base.model.frame_stations[0].id;
  const model={
    ...structuredClone(base.model),
    frame_stations:ins.nextRows,
    frame_groups:[
      {id:"g-shrink",label:"自定义组",start_frame_id:fA,end_frame_id:fC},
      {id:"g-empty",label:"单框组",start_frame_id:fA,end_frame_id:fA},
      {id:"g-anchor",label:"锚点组",start_frame_id:f0,end_frame_id:fC},
    ],
  };
  assert.equal(referenced(model,fA),false);

  const step1=deleteFrameShift(model,fA);
  assert.equal(step1.ok,true);
  assert.deepEqual(step1.nextModel.frame_groups,[
    {id:"g-shrink",label:"自定义组",start_frame_id:fB,end_frame_id:fC},
    {id:"g-anchor",label:"锚点组",start_frame_id:f0,end_frame_id:fC},
  ]);

  const step2=deleteFrameShift(step1.nextModel,[fB,fC]);
  assert.equal(step2.ok,true);
  assert.deepEqual(step2.nextModel.frame_groups,[
    {id:"g-anchor",label:"锚点组",start_frame_id:f0,end_frame_id:f0},
  ]);
});

test("editor validation parity: zone thermal_mass, stringer overlap, band clearance and internal_loads",()=>{
  const p=fixture(),m=p.model,s=m.segments[0];
  m.zones[0].thermal_mass_j_k=0;
  m.zones[0].equipment_thermal_mass_j_k=0;
  assert.ok(!resolveEditor(p).diagnostics.some(d=>d.path.includes("thermal_mass_j_k")));
  m.zones[0].thermal_mass_j_k=-5;
  m.zones[0].equipment_thermal_mass_j_k=-1;
  const zErrs=resolveEditor(p).diagnostics.map(d=>d.path);
  assert.ok(zErrs.includes("model.zones.0.thermal_mass_j_k"));
  assert.ok(zErrs.includes("model.zones.0.equipment_thermal_mass_j_k"));
  m.zones[0].thermal_mass_j_k=100;
  m.zones[0].equipment_thermal_mass_j_k=200;

  // Stringer crossing overlap > total_length_m * root_width_m
  s.stringers=[{
    ...makeRow("stringers",0),
    count:2,height_m:.01,thickness_m:.002,root_width_m:.01,conductivity_w_m_k:120,
    total_length_m:.02,crossings:4,
  }];
  assert.ok(resolveEditor(p).diagnostics.some(d=>d.path==="model.segments.0.stringers.0.crossings"&&d.message.includes("重叠面积")));
  s.stringers[0].total_length_m=4;
  assert.ok(!resolveEditor(p).diagnostics.some(d=>d.path==="model.segments.0.stringers.0.crossings"));

  // Wall bands clearance check with clearance_offset_m and fixed air-gap thicknesses
  s.wall.rib={clearance_m:.05,inner_gap:{enabled:true,thickness_mode:"fixed",thickness_m:.015}};
  s.wall.net_skin={clearance_m:.05,outer_gap:{enabled:true,thickness_mode:"fixed",thickness_m:.02},inner_gap:{enabled:true,thickness_mode:"residual"}};
  s.wall.bands=[{id:"b1",fraction:1,clearance_offset_m:-.02}];
  // rib depth = 0.03, fin 0.02 + fixed inner gap 0.015 = 0.035 > 0.03 -> conflict
  assert.ok(resolveEditor(p).diagnostics.some(d=>d.path==="model.segments.0.wall.bands.0.clearance_m"));
  s.wall.bands=[{id:"b1",fraction:1,clearance_offset_m:-.01}];
  // rib depth = 0.04 >= 0.035 and net depth = 0.04 >= 0.02 -> ok
  assert.ok(!resolveEditor(p).diagnostics.some(d=>d.path==="model.segments.0.wall.bands.0.clearance_m"));
  s.wall.bands=[{id:"b1",fraction:1,clearance_m:.015}];
  // net depth = 0.015 < net outer fixed gap 0.02 -> conflict
  assert.ok(resolveEditor(p).diagnostics.some(d=>d.path==="model.segments.0.wall.bands.0.clearance_m"));
  s.wall.bands=[];

  // model.internal_loads non-negative validation
  m.internal_loads=[{zone_id:m.zones[0].id,people_count:0,per_person_w:0,equipment_w:0,cold_factor:0}];
  assert.ok(!resolveEditor(p).diagnostics.some(d=>d.path.includes("internal_loads")));
  m.internal_loads=[{zone_id:m.zones[0].id,people_count:-1,per_person_w:-10,equipment_w:-5,cold_factor:-.2}];
  const loadPaths=resolveEditor(p).diagnostics.map(d=>d.path);
  for(const k of ["people_count","per_person_w","equipment_w","cold_factor"]){
    assert.ok(loadPaths.includes("model.internal_loads.0."+k),k);
  }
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
  assert.match(wallPreview(m.thermal_defaults,net).conflict,/只能启用一个/);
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
    const diagnostics=resolveEditor(p).diagnostics;
    assert.ok(diagnostics.every(d=>d.step>=1&&d.step<=5&&d.path.startsWith("model.")));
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

test("thermal domain registers inline design dock, blueprint viewport, and scenario workbench",async()=>{
  const server=await createServer({...config,server:{middlewareMode:true,watch:null,hmr:false,ws:false}});
  try{
    const {registerThermalCabinUI}=await server.ssrLoadModule("/src/domains/thermal_cabin/index.js");
    const {AircraftDesignDock}=await server.ssrLoadModule("/src/domains/thermal_cabin/design/index.js");
    const {BlueprintViewport}=await server.ssrLoadModule("/src/domains/thermal_cabin/views/BlueprintViewport.jsx");
    const {ScenarioWorkbench}=await server.ssrLoadModule("/src/workbench/views/ScenarioWorkbench.jsx");
    let plugin;
    registerThermalCabinUI((_,ui)=>{plugin=ui;});
    assert.equal(plugin.supportsBlueprint,true);
    assert.equal(plugin.designTabLabel,"机体设计");
    assert.equal(plugin.designWorkspace,AircraftDesignDock);
    assert.equal(plugin.blueprintViewport,BlueprintViewport);
    assert.equal(plugin.scenarioWorkspace,ScenarioWorkbench);
  }finally{await server.close();}
});

test("inline AircraftDesignDock in-memory Vite build, four SSR panels and presentation rules",async()=>{
  for(const file of await readdir(dir)){
    if(!/\.(jsx?|css)$/.test(file)) continue;
    assert.doesNotMatch(await readFile(resolve(dir,file),"utf8"),/<(?:input|select|button|table|label|details)\b|\u00b7|请在此输入|点击下方|设计预览|参与求解|尚未写入模型/,file);
  }
  await build({...config,build:{write:false,rolldownOptions:{input:resolve(dir,"../design/index.js")}}});
  const server=await createServer({...config,server:{middlewareMode:true,watch:null,hmr:false,ws:false}});
  try{
    const {AircraftDesignDock,DESIGN_TABS}=await server.ssrLoadModule("/src/domains/thermal_cabin/design/index.js");
    const {BlueprintViewport}=await server.ssrLoadModule("/src/domains/thermal_cabin/views/BlueprintViewport.jsx");
    const {TooltipProvider}=await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const {ThemeProvider}=await server.ssrLoadModule("/src/design-system/themes/ThemeProvider.jsx");
    const dimensioned=fixture();
    dimensioned.model.segments[0].floor.beam.fin_length_m=.065;
    dimensioned.model.partitions=[{...makeRow("partitions",0),frame_id:dimensioned.model.frame_stations[1].id}];
    for(const project of [blankProject(),dimensioned]){
      for(const tab of DESIGN_TABS){
        const html=renderToStaticMarkup(React.createElement(ThemeProvider,{defaultTheme:"bauhaus-light"},
          React.createElement(TooltipProvider,null,
            React.createElement(AircraftDesignDock,{project,initialTab:tab.id}))));
        for(const tid of ["design-tab-materials","design-tab-frames","design-tab-skeleton","design-rail-add-seg"]) assert.ok(html.includes('data-testid="'+tid+'"'),tid);
        assert.ok(!html.includes('data-testid="design-icon-legend"'));
        assert.ok(html.includes('data-active-tab="'+tab.id+'"'));
        assert.doesNotMatch(html,/NaN|Infinity|\u00b7/);
        for(const [tag] of html.matchAll(/<(?:select\b|input\b(?=[^>]*type="checkbox"))[^>]*>/g)) assert.match(tag,/aria-hidden="true"/);
        if(project.model.segments.length){
          if(tab.id==="assembly") assert.match(html,/本段总面积/);
          if(tab.id==="frames") assert.match(html,/隔框参数/);
          if(tab.id==="materials") assert.match(html,/壁板剖面图/);
        }
      }
      const bpHtml=renderToStaticMarkup(React.createElement(ThemeProvider,{defaultTheme:"bauhaus-light"},
        React.createElement(TooltipProvider,null,
          React.createElement(BlueprintViewport,{project}))));
      assert.match(bpHtml,/data-testid="blueprint-viewport"/);
      assert.doesNotMatch(bpHtml,/NaN|Infinity|\u00b7/);
    }
  }finally{await server.close();}
});

test("diagnostics open only the owning chapter 3 card and render its optional fields",async()=>{
  const server=await createServer({...config,server:{middlewareMode:true,watch:null,hmr:false,ws:false}});
  try{
    const {AircraftDesignDock}=await server.ssrLoadModule("/src/domains/thermal_cabin/design/index.js");
    const {TooltipProvider}=await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
    const project=extendedFixture(),base="model.segments.0";
    const cases=[
      ["assembly","model.zones.0.pressure_pa",["容积","压力","设备热容","78000"]],
      ["assembly","model.partitions.0.perimeter_m",["边缘肋片形式","条带","邻舱换热系数","金属导热","隔热导热"]],
      ["materials","model.internal_radiations.0.area_m2",["新增辐射面组","防冰系统","空气密封泄漏通道","喷口宽度","允许漏气率"]],
      ["materials","model.materials.0.density_kg_m3",["铝合金 1","密度","比热容","红外发射率","太阳吸收率"]],
      ["materials",base+".wall.rib.inner_gap.tilt_deg",["腔高","倾斜","纯蒙皮外侧空气夹层","特征长度","投影面积比","通道宽","流程长","肋高","排气"]],
      ["materials",base+".windows.0.secondary_inward_fraction",["二次向舱放热比例","2 层"]],
    ];
    for(const [expectedTab,target,labels] of cases){
      const html=renderToStaticMarkup(React.createElement(TooltipProvider,null,
        React.createElement(AircraftDesignDock,{project,focusPath:target})));
      assert.ok(html.includes('data-active-tab="'+expectedTab+'"'),target);
      assert.ok(html.includes('data-path="'+target+'"'),target);
      for(const label of labels) assert.ok(html.includes(label),label);
      assert.doesNotMatch(html,/NaN|Infinity|\u00b7/);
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

test("Astra P1/P2 regressions: applyGrid scaling, split_interval guard, internal_loads validation, syncFrameGroups truncation",()=>{
  // P1-1: applyGrid scales pasted mm -> m directly without touching unpasted rows or columns.
  const baseRows=[
    {id:"f1",label:"1",spacing_to_next_m:0.5,height_m:0.04,thickness_m:0.002},
    {id:"f2",label:"2",spacing_to_next_m:0.5,height_m:0.04,thickness_m:0.002},
  ];
  const cols=[
    {key:"label",text:true},
    {key:"spacing_to_next_m"},
    {key:"height_m",scale:1000},
    {key:"thickness_m",scale:1000},
  ];
  const pasted=applyGrid(baseRows,"50\t0.5",cols,i=>({id:`new-${i}`,label:String(i+1)}),0,2);
  assert.equal(pasted.length,2);
  assert.ok(Math.abs(pasted[0].height_m-0.05)<1e-12);
  assert.ok(Math.abs(pasted[0].thickness_m-0.0005)<1e-12);
  assert.equal(pasted[0].spacing_to_next_m,0.5);
  assert.equal(pasted[1].height_m,0.04);
  assert.equal(pasted[1].thickness_m,0.002);

  // P2-4: shared frameSpacing resolves both direct and segment_length interpolated pitches, while split_interval rejects missing/<=0 spacing.
  assert.equal(frameSpacing({spacing_to_next_m:0.6}),0.6);
  assert.equal(frameSpacing({spacing_to_next_m:null,spacing_source:"segment_length",interpolated_spacing_m:0.533}),0.533);
  assert.equal(frameSpacing({spacing_to_next_m:null,spacing_source:"explicit",interpolated_spacing_m:0.533}),null);
  assert.equal(frameSpacing({spacing_to_next_m:0}),null);
  const missingPitch=[
    {id:"a",label:"1",spacing_to_next_m:null,height_m:0.04,thickness_m:0.002,perimeter_m:4},
    {id:"b",label:"2",spacing_to_next_m:null,height_m:0.04,thickness_m:0.002,perimeter_m:4},
  ];
  assert.throws(
    ()=>insertFramesShift(missingPitch,0,{count:1,spacingMode:"split_interval"}),
    /缺少有效框间距/,
  );
  const zeroPitch=[{...missingPitch[0],spacing_to_next_m:0},missingPitch[1]];
  assert.throws(
    ()=>insertFramesShift(zeroPitch,0,{count:1,spacingMode:"split_interval"}),
    /缺少有效框间距/,
  );

  // P2-3: resolveEditor matches Python & TS resolver semantics on required fields, explicit null optional fields, and alt specs.
  const proj=fixture();
  const validZoneId=proj.model.zones[0].id;
  proj.model.internal_loads=[
    {id:"load-opt-null",zone_id:validZoneId,people_count:1,per_person_w:100,equipment_w:0,cold_factor:null,temperature_slope_w_k:null},
    {id:"load-alt-null",zone_id:validZoneId,rated_power_w:500,people_count:null,per_person_w:null,equipment_w:null},
  ];
  assert.deepEqual(resolveEditor(proj).diagnostics.filter(d=>d.path.includes("internal_loads")),[]);
  proj.model.internal_loads=[{
    id:"load-bad",
    zone_id:"nonexistent-zone",
    people_count:2.5,
    per_person_w:null,
    equipment_w:-10,
    cold_factor:-0.5,
    temperature_slope_w_k:Number.POSITIVE_INFINITY,
  }];
  const errPaths=new Set(resolveEditor(proj).diagnostics.filter(d=>d.severity==="error").map(d=>d.path));
  for (const p of [
    "model.internal_loads.0.zone_id",
    "model.internal_loads.0.people_count",
    "model.internal_loads.0.per_person_w",
    "model.internal_loads.0.equipment_w",
    "model.internal_loads.0.cold_factor",
    "model.internal_loads.0.temperature_slope_w_k",
  ]) {
    assert.ok(errPaths.has(p),`expected validation error at ${p}, got ${[...errPaths]}`);
  }

  // P2-1: syncFrameGroups trims/drops custom groups when truncating trailing frames.
  const fourFrames=stations([],4,0.5);
  const groups=[
    {id:"g-trim",name:"前中段",start_frame_id:fourFrames[0].id,end_frame_id:fourFrames[3].id},
    {id:"g-drop",name:"尾部段",start_frame_id:fourFrames[2].id,end_frame_id:fourFrames[3].id},
  ];
  const surviving=new Set([fourFrames[0].id,fourFrames[1].id]);
  const synced=syncFrameGroups(fourFrames,groups,surviving);
  assert.equal(synced.length,1);
  assert.equal(synced[0].id,"g-trim");
  assert.equal(synced[0].start_frame_id,fourFrames[0].id);
  assert.equal(synced[0].end_frame_id,fourFrames[1].id);

  // Switch-gated validation: disabled solar/floor/partitions/internal and zero-transmittance windows must not error.
  const swProj=fixture();
  swProj.model.segments[0].windows=[{
    ...makeRow("windows",0),
    count:2,
    area_m2:0.25,
    u_w_m2_k:2.8,
    transmittance:0,
    normal:[null,null,null],
  }];
  assert.equal(resolveEditor(swProj).diagnostics.filter(d=>d.severity==="error"&&d.path.includes(".windows.")).length,0);
  swProj.model.segments[0].windows[0].transmittance=0.7;
  assert.ok(resolveEditor(swProj).diagnostics.some(d=>d.path==="model.segments.0.windows.0.normal"));
  swProj.workflow={options:{profile:"custom",switches:{solar_radiation:false,floor:false,partitions:false,personnel:false,equipment:false}}};
  swProj.model.segments[0].floor.enabled=true;
  swProj.model.segments[0].floor.area_m2=null;
  swProj.model.segments[0].wall.net_skin.outer_gap={enabled:false,thickness_mode:"fixed",cavity_height_m:-1,tilt_deg:999};
  const swErrors=resolveEditor(swProj).diagnostics.filter(d=>d.severity==="error");
  assert.deepEqual(
    swErrors.filter(d=>/\.(windows|floor|outer_gap|partitions|internal_loads)\b/.test(d.path)),
    [],
  );
  // Disabling wall as well clears wall/frame thermal errors on a geometry-only fixture.
  swProj.workflow.options.switches.wall=false;
  assert.deepEqual(resolveEditor(swProj).diagnostics.filter(d=>d.severity==="error"),[]);
});

test("mounted inline AircraftDesignDock controls and chapter 3 panels",{skip:!process.env.PLAYWRIGHT_CORE_PATH},async()=>{
  const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_CORE_PATH).href);
  const entry="aircraft-design-dock-test";
  const code=[
    'import React,{useState} from "react";import {createRoot} from "react-dom/client";import "@/styles.css";',
    'import {AircraftDesignDock} from "@/domains/thermal_cabin/design/index.js";',
    'import {TooltipProvider} from "@/components/ui/tooltip";',
    'import {ThemeProvider} from "@/design-system/themes/ThemeProvider";',
    'const root=createRoot(document.body.appendChild(document.createElement("main")));',
    'function Host({initial}){const [p,setP]=useState(initial);window.latest=p;return React.createElement(AircraftDesignDock,{project:p,onChangeProject:next=>{window.latest=next;setP(next);}});}',
    'window.mount=project=>root.render(React.createElement(ThemeProvider,{defaultTheme:"bauhaus-light"},React.createElement(TooltipProvider,null,React.createElement(Host,{initial:project}))));',
  ].join("\n");
  const bundle=await build({...config,plugins:[tailwindcss(),{name:entry,resolveId:id=>id===entry?entry:undefined,
    load:id=>id===entry?code:undefined}],build:{write:false,rolldownOptions:{input:entry,output:{format:"iife"}}}});
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900}});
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
    await page.getByTestId("aircraft-design-dock").waitFor();
    assert.equal(await page.getByRole("tab").count(),4);
    assert.equal(await page.locator('select,input[type="checkbox"]').count(),0);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
