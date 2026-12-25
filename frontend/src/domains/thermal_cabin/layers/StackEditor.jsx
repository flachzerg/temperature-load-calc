import React, {useRef, useState} from "react";
import {ArrowDownToLine, Calculator, CheckCircle2, CircleDashed, CircleDot, FoldVertical, Link2, Maximize2,
  Minimize2, Ruler, TriangleAlert, Waves, Wind} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Badge} from "@/components/ui/badge";
import {Checkbox} from "@/components/ui/checkbox";
import {Label} from "@/components/ui/label";
import {Switch} from "@/components/ui/switch";
import {TooltipProvider} from "@/components/ui/tooltip";
import {Choice, Hint, Numeric} from "../controls";
import {fmt} from "../geometry/model";
import {previewStack, automatic} from "./preview";
import {bindWall, gapControls, saveWall, wallRows} from "./walls";
import {StackSection} from "./StackSection";

/** Mark closure, compression, and the number of available air channels. @param {object} props */
function Status({preview, draft}) {
  const Icon = draft ? CircleDashed : preview.conflict ? TriangleAlert : preview.compression > 0 ? FoldVertical : CheckCircle2;
  const title = draft ? "设计预览，尚未写入模型" : preview.conflict || (preview.compression > 0 ? "隔热棉已压缩" : "几何闭合");
  return <><Hint text={title}><span className={draft ? "tc-muted" : preview.conflict ? "tc-error" : "tc-derived"}><Icon size={15}/></span></Hint>
    <Hint text="有效空气夹层数"><Badge variant="secondary"><Waves size={13}/>{preview.gaps.length}</Badge></Hint></>;
}

/** Manage alternative wall paths without treating an unbound draft as calculated. @param {object} props */
export function StackEditor({project,busy,onChangeModel}) {
  const model = project.model;
  const rows = wallRows(model);
  const [key,setKey] = useState(null);
  const fields = useRef(new Map());
  const row = rows.find(item => item.key === key) ?? rows.find(item => item.stack.id === item.binding) ?? rows[0];
  if (!row) return <div className="tc tc-empty"><CircleDashed size={18}/>请先添加舱段</div>;
  const {stack,segment,rib,height,draft} = row;
  const layers = stack.layers ?? [];
  const bound = !draft && row.binding === stack.id;
  const preview = previewStack(stack,height);
  const choices = model.layer_stacks ?? [];

  /** Persist one patch and keep the newly materialized draft selected. @param {object} patch @param {boolean} bind */
  function save(patch,bind = false) {
    const next = {...stack,...patch};
    onChangeModel(saveWall(model,row,next,bind));
    setKey(JSON.stringify([segment.id,rib,stack.id]));
  }
  /** Change a single physical layer while preserving order and unknown metadata. @param {number} index @param {object} patch */
  function changeLayer(index,patch) {
    save({layers:layers.with(index,{...layers[index],...patch})});
  }
  return <TooltipProvider><div className="tc tc-editor" data-testid="stack-editor">
    <div className="tc-paths">{rows.map(item => {
      const applied = !item.draft && item.stack.id === item.binding;
      return <Button type="button" key={item.key} variant="outline" size="sm" aria-pressed={row.key === item.key}
        onClick={() => setKey(item.key)}>
        {applied && <CircleDot size={14}/>} {item.segment.name || item.segment.id} / {item.rib ? "肋片区" : "净蒙皮区"}
        <Status preview={previewStack(item.stack,item.height)} draft={item.draft}/>
      </Button>;
    })}</div>
    <div className="tc-fields" key={JSON.stringify([segment.id,rib])}>
      <div className="tc-row tc-heading">
        <Label><Ruler size={15}/>净空 H (mm)
          <Numeric label="净空 H (mm)" scale={1000} value={preview.clearance} disabled={busy} onChange={net_clearance_m => save({net_clearance_m})}/>
        </Label>
        {choices.length > 0 && <Choice label={rib ? "肋片区求解层栈" : "舱段求解层栈"} value={row.binding} options={choices} disabled={busy}
          onChange={id => {
            const next = bindWall(model,row,id);
            setKey(wallRows(next).find(r => r.rib === rib && r.stack.id === id && r.segment.id === segment.id)?.key);
            onChangeModel(next);
          }}/>}
        <Hint text={bound ? "此层栈已绑定舱段求解" : "净蒙皮区和肋片区分别绑定求解层栈"}>
          {bound ? <Badge variant="secondary"><Link2/>参与求解</Badge> :
            <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => save({},true)}><Link2/>应用层栈</Button>}
        </Hint>
      </div>
      <div className="tc-row">
        {gapControls(layers,rib).map(({layer,index,side,missing}) => <Label key={layer.id}>
          <Switch aria-label={side} disabled={busy} checked={layer.enabled !== false} onCheckedChange={enabled => {
            if (missing) save({layers:layers.toSpliced(index,0,{...layer,enabled})});
            else changeLayer(index,{enabled});
          }}/>{side}
        </Label>)}
      </div>
      <StackSection preview={preview} onLayer={layer => fields.current.get(layer.id)?.focus()}/>
      <div className="tc-row tc-stats" role="status">
        <Status preview={preview}/>
        {[[Maximize2,"有效隔热厚度",preview.effective],[Minimize2,"压缩量",preview.compression],
          [Wind,"气隙总厚度",preview.gaps.reduce((sum,item) => sum + item.effective,0)],
          [ArrowDownToLine,"闭合余量",preview.residual]].map(([Icon,title,value]) =>
          <Hint key={title} text={title}><span><Icon size={15}/>{fmt(value*1000)} mm</span></Hint>)}
        {preview.conflict && <strong className="tc-error">{preview.conflict}</strong>}
      </div>
      <div className="tc-layer-list">
        {layers.map((layer,i) => {
          const derived = layer.kind === "fin" && layer.thickness_mode === "derived";
          const auto = automatic(layer);
          const equivalent = layer.kind === "equivalent_resistance";
          const title = layer.name || layer.id || layer.kind;
          const effective = preview.layers.find(item => item.id === layer.id)?.effective;
          return <div className="tc-row tc-layer-field" key={layer.id || i}>
            <Label><Checkbox disabled={busy} aria-label={"启用" + title} checked={layer.enabled !== false}
              onCheckedChange={enabled => changeLayer(i,{enabled})}/>{title}</Label>
            {(layer.kind === "fin" || layer.kind === "air_gap") && <Hint text={layer.kind === "fin" ? "使用参考框高，未指定或找不到时使用舱段起始框高" : "用剩余净空闭合气隙"}>
              <Label><Calculator size={14}/><Switch size="sm" checked={derived || auto} disabled={busy} aria-label={title+" 自动厚度"}
                onCheckedChange={checked => changeLayer(i,{thickness_mode:checked ? (layer.kind === "fin" ? "derived" : "residual") : "fixed",
                  thickness_m:effective ?? layer.thickness_m ?? 0})}/></Label></Hint>}
            <Label>{equivalent ? "R" : "mm"}
              <Numeric ref={node => { if (node) fields.current.set(layer.id,node); else fields.current.delete(layer.id); }}
                value={equivalent ? layer.resistance_m2_k_w : derived ? height : auto ? effective ?? 0 : layer.thickness_m}
                label={title + (equivalent ? " 热阻" : " 厚度 mm")} scale={equivalent ? 1 : 1000}
                disabled={busy || derived || auto || layer.enabled === false}
                onChange={v => changeLayer(i,{[equivalent ? "resistance_m2_k_w" : "thickness_m"]:v})}/>
            </Label>
            {!equivalent && layer.kind !== "air_gap" && <Label>λ
              <Numeric value={layer.conductivity_w_m_k} label={title + " 导热系数"} disabled={busy || layer.enabled === false}
                onChange={conductivity_w_m_k => changeLayer(i,{conductivity_w_m_k})}/>
            </Label>}
          </div>;
        })}
      </div>
    </div>
  </div></TooltipProvider>;
}
