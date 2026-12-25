import React,{useEffect,useMemo,useRef,useState} from "react";
import {ArrowLeft,ChevronLeft,ChevronRight,CheckCircle2,Circle,GripVertical,Play,Save} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Badge} from "@/components/ui/badge";
import {Tabs,TabsList,TabsTrigger} from "@/components/ui/tabs";
import {Popover,PopoverTrigger,PopoverContent} from "@/components/ui/popover";
import {SlidingTabContainer} from "../../../workflow/TabsBar";
import {exportProject,makeRow,prepareProject,put,resolveEditor} from "./editorModel";
import {Action,Field,Step1Skeleton,display} from "./Step1Skeleton";
import {Step2Geometry} from "./Step2Geometry";
import {Step3Wall} from "./Step3Wall";
import {Step4Floor} from "./Step4Floor";
import {Step5Glazing} from "./Step5Glazing";
import {EditorPreviewPane} from "./EditorPreviewPane";
import "./editor.css";

const steps=[["机身骨架",Step1Skeleton],["结构几何",Step2Geometry],["壁面与物性",Step3Wall],
  ["气密地板",Step4Floor],["透明面",Step5Glazing]];

/** Resolve only the latest immutable draft, even when an older request finishes last. @param {object} draft @param {Function} onResolve @returns {object} */
function useResolution(draft,onResolve){
  const [result,receive]=useState(null),callback=useRef(onResolve);
  callback.current=onResolve;
  const enabled=!!onResolve;
  useEffect(()=>{
    if(!enabled) return;
    let current=true;
    const timeout=setTimeout(()=>{
      Promise.resolve().then(()=>callback.current(exportProject(draft))).then(data=>{
        if(current) receive({draft,data});
      },error=>{
        if(current) receive({draft,error});
      });
    },320);
    return ()=>{current=false;clearTimeout(timeout);};
  },[draft,enabled]);
  const latest=enabled&&result?.draft===draft?result:null;
  return {pending:enabled&&!latest,error:latest?.error,data:latest?.data};
}

/** Normalize server paths and route cross-step fields to the grid that owns them. @param {object} issue @returns {object} */
function normalizeIssue(issue){
  const path=String(issue.path??"").replace(/\[(\d+)\]/g,".$1");
  const step=/^model\.(partitions|zones)\./.test(path)?1:Number(issue.step)||1;
  const names={frame_stations:"框",stringer_stations:"桁",zones:"温区",segments:"舱段",partitions:"隔板",windows:"窗组",
    stringers:"典型桁",bands:"分带",materials:"材料"};
  const location=Array.from(path.matchAll(/([a-z_]+)\.(\d+)/g),([,key,index])=>names[key]?names[key]+" "+(Number(index)+1):"").filter(Boolean).join(" ");
  return {...issue,path,step,location,message:display(issue.message)};
}

/** Exclude diagnostics owned by the scenario and internal-load editors. @param {object} issue @returns {boolean} */
function isBodyIssue(issue){
  return issue.step>=1&&issue.step<=steps.length&&!/^(?:scenario_sets|model\.internal_loads)(?:\.|$)/.test(issue.path);
}

/** Clickable field diagnostics grouped by severity. @param {object} props */
function Diagnostics({ctx}){
  const [open,show]=useState(false);
  const errors=ctx.issues.filter(d=>d.severity==="error").length,pending=ctx.issues.length-errors;
  const state=errors?"error":pending?"pending":"pass";
  return <Popover open={open} onOpenChange={show}>
    <PopoverTrigger asChild><Action className="ae-checks" data-state={state} disabled={!ctx.issues.length} aria-label="字段诊断">
      {!ctx.issues.length&&<span className="ae-pass"><CheckCircle2 aria-hidden="true"/>校验通过</span>}
      {!!errors&&<span className="ae-error-text"><Circle aria-hidden="true" fill="currentColor"/>{errors} 错误</span>}
      {!!pending&&<span className="ae-pending"><Circle aria-hidden="true" fill="currentColor"/>{pending} 待补</span>}
    </Action></PopoverTrigger>
    <PopoverContent align="start" className="ae-diagnostics">
      {ctx.issues.map((issue,i)=><Action key={i} variant="ghost" onClick={()=>{show(false);ctx.jump(issue.step,issue.path);}}>
        <b>{steps[issue.step-1]?.[0]}</b>{issue.location&&<span className="ae-diag-loc">{issue.location}</span>}<span>{issue.message}</span>
      </Action>)}
    </PopoverContent>
  </Popover>;
}

/** Maintain the split using the actual workspace width, with a keyboard alternative. @param {object} props */
function Splitter({container,width,resize}){
  const limit=n=>Math.max(25,Math.min(80,n));
  return <div className="ae-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="调整预览宽度"
    aria-valuenow={Math.round(width)} aria-valuemin={25} aria-valuemax={80}
    onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
    onPointerMove={e=>{
      if(!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const rect=container.current.getBoundingClientRect();
      resize(limit((e.clientX-rect.left)*100/rect.width));
    }} onDoubleClick={()=>resize(65)} onKeyDown={e=>{
      if(["ArrowLeft","ArrowRight"].includes(e.key)){e.preventDefault();resize(limit(width+(e.key==="ArrowLeft"?-2:2)));}
    }}><GripVertical size={14}/></div>;
}

/** Own one editing session. Structural sharing keeps untouched tables and source projects immutable. @param {object} props */
function Session({project,materials,sourceLabel,busy,onResolve,onSaveDraft,onSave,onSaveAndCalculate,defaultScenarioSet,onClose,initialStep=1}){
  const [draft,edit]=useState(()=>prepareProject(project,materials)),[step,go]=useState(steps[initialStep-1]?Number(initialStep):1);
  const [width,resize]=useState(65),[selection,highlight]=useState(""),[segmentId,choose]=useState(null);
  const [section,setSection]=useState("rib"),[fin,setFin]=useState(0);
  const [request,locate]=useState(null),[saving,lock]=useState(false),[failure,fail]=useState("");
  const container=useRef(null),body=useRef(null);
  const local=useMemo(()=>resolveEditor(draft),[draft]),remote=useResolution(draft,onResolve);
  const model=draft.model,index=Math.max(0,model.segments.findIndex(s=>s.id===segmentId));
  const segment=model.segments[index],base="model.segments."+index;
  const report=remote.data,diagnostics=report?.diagnostics?.map(normalizeIssue);
  const issues=(diagnostics??local.diagnostics.map(normalizeIssue)).filter(isBodyIssue);
  // An older resolver reports valid=false even if the only errors belong to an external pack.
  if(report?.valid===false&&!diagnostics?.some(d=>d.severity==="error")){
    issues.push({step,path:"",severity:"error",message:"机型复核未通过"});
  }
  if(remote.error) issues.push({step,path:"",severity:"error",message:"复核失败 "+display(remote.error.message)});
  const errors=new Map(issues.filter(d=>d.severity==="error").map(d=>[d.path,d]));
  const exact=report?.resolved;
  const resolved=exact&&!errors.size?{...local,...exact,segments:local.segments.map(s=>({...s,...exact.segments?.find(row=>row.id===s.id)}))}:local;
  const blocked=busy||saving,canSave=!blocked&&!errors.size&&!remote.pending;
  const Step=steps[step-1][1];
  /** Commit one control while retaining unedited references. @param {string} path @param {unknown} value */
  function set(path,value){
    fail("");
    edit(previous=>put(previous,path,value));
  }
  /** Mirror row focus into the preview and active segment. @param {string} path */
  function select(path){
    highlight(path);
    const match=path.match(/^model\.segments\.(\d+)/);
    if(match){
      const id=model.segments[Number(match[1])]?.id;
      if(segment?.id!==id) setFin(0);
      choose(id);
    }
  }
  /** Scroll after the requested step and segment have mounted. @param {number} next @param {string} path */
  function jump(next,path=""){
    if(path){
      select(path);
      if(path.includes(".net_skin.")) setSection("net_skin");
      if(path.includes(".rib.")) setSection("rib");
    }
    go(next);locate({path});
  }
  useEffect(()=>{
    if(!request) return;
    const root=body.current;
    if(!request.path){root.scrollTop=0;return;}
    const items=[...root.querySelectorAll("[data-path]")];
    let path=request.path,target;
    while(path&&!target){
      target=items.find(el=>el.dataset.path===path)??items.find(el=>el.dataset.path.startsWith(path+"."));
      path=path.split(".").slice(0,-1).join(".");
    }
    if(target){
      target.scrollIntoView({block:"center",inline:"nearest"});
      target.focus({preventScroll:true});
    }
  },[request]);
  /** Export an isolated snapshot for the selected workbench action. @param {"draft"|"save"|"calculate"} mode */
  async function commit(mode){
    const callback={draft:onSaveDraft,save:onSave,calculate:onSaveAndCalculate}[mode];
    if(!callback||blocked||(mode!=="draft"&&!canSave)) return;
    const out=exportProject(draft,{calculate:mode==="calculate",defaultScenarioSet});
    // The workbench opens a saved aircraft by reading its first library ID.
    if(mode==="save"&&!out.scenario_sets.length) out.scenario_sets.push(makeRow("scenario_sets",0));
    lock(true);fail("");
    try{await callback(out);}
    catch(error){fail(display(error.message));}
    finally{lock(false);}
  }
  const ctx={project:draft,model,set,local,resolved,issues,errors,step,jump,selection,select,base,index,segment,section,setSection,
    fin:Math.min(fin,Math.max(0,(local.segments[index]?.fins.length??1)-1)),setFin,target:request?.path,
    status:remote.error?"复核失败":remote.pending?"复核中":remote.data?"已复核":"本地预览"};
  return <div className="ae-workspace" data-testid="aircraft-editor" data-editor-step={step}>
    <header className="ae-top">
      <Action variant="ghost" onClick={onClose} disabled={blocked}><ArrowLeft aria-hidden="true"/>返回机型</Action>
      <span className="ae-top-sep" aria-hidden="true"/>
      <Field ctx={ctx} path="model.name" label="机型名称" text cell/>
      {sourceLabel&&<Badge variant="secondary" className="ae-source-badge">{display(sourceLabel)}</Badge>}
      <span className="ae-grow"/>
      <Action variant="ghost" onClick={()=>commit("draft")} disabled={blocked}>保存草稿</Action>
      <Action onClick={()=>commit("save")} disabled={!canSave}><Save aria-hidden="true"/>保存机型</Action>
      <Button type="button" size="sm" disabled={!canSave} onClick={()=>commit("calculate")}><Play aria-hidden="true"/>保存并计算</Button>
    </header>
    <Tabs className="ae-nav" value={String(step)} onValueChange={v=>jump(Number(v))}>
      <SlidingTabContainer as={TabsList} activeKey={String(step)} variant="underline" aria-label="机型编辑步骤">
        {steps.map(([name],i)=>{
          const faults=issues.filter(d=>d.step===i+1);
          return <TabsTrigger key={name} value={String(i+1)}><span className="ae-step-num">{"0"+(i+1)}</span>{name}
            {!!faults.length&&<Badge variant="secondary" data-error={faults.some(d=>d.severity==="error")}>{faults.length}</Badge>}
          </TabsTrigger>;
        })}
      </SlidingTabContainer>
    </Tabs>
    <div className="ae-main" ref={container} style={{"--split":width+"%"}}>
      <div className="ae-body" ref={body}><Step ctx={ctx}/></div>
      <Splitter {...{container,width,resize}}/><EditorPreviewPane ctx={ctx}/>
    </div>
    <footer className="ae-bottom"><Diagnostics ctx={ctx}/>
      {failure&&<strong role="alert" className="ae-error-text">{failure}</strong>}
      {remote.error&&<Action onClick={()=>edit({...draft})}>重新复核</Action>}
      <span className="ae-grow"/>
      <span className="ae-step-counter" aria-hidden="true">第 {step} 步 共 {steps.length} 步</span>
      <Action disabled={step===1} onClick={()=>jump(step-1)}><ChevronLeft aria-hidden="true"/>上一步</Action>
      <Button type="button" size="sm" disabled={step===steps.length} onClick={()=>jump(step+1)}>下一步<ChevronRight aria-hidden="true"/></Button>
    </footer>
  </div>;
}

/** Full-viewport vNext editor mounted by the thermal domain plugin. @param {object} props @returns {React.JSX.Element} */
export function AircraftEditorWorkspace(props){
  return <Session key={props.project?.model?.id} {...props}/>;
}
