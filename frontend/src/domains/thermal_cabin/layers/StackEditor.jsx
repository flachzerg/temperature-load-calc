import React, {useRef, useState} from "react";
import {ArrowDownToLine, Calculator, CheckCircle2, CircleDashed, FoldVertical, Layers, Maximize2,
  Minimize2, Ruler, TriangleAlert, Wind} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Checkbox} from "@/components/ui/checkbox";
import {Label} from "@/components/ui/label";
import {Switch} from "@/components/ui/switch";
import {MathSymbol} from "../../../workflow/MathSymbol";
import {WorkflowSelect} from "../../../workflow/Select";
import {Choice, Hint, Numeric} from "../controls";
import {fmt} from "../geometry/model";
import {previewStack, automatic} from "./preview";
import {bindWall, gapControls, saveWall, wallRows} from "./walls";
import {displayLabel} from "../../../workbench/production/fleetModel";
import {layerTitle, StackSection} from "./StackSection";

/** Clean user-facing label without raw snake_case identifiers. @param {string} raw @param {string} fallback */
function safeName(raw, fallback) {
  const text = String(raw ?? "").trim();
  if (text && !/^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/.test(text)) return displayLabel(text);
  return fallback;
}

/** Mark closure, compression, and the number of available air channels in plain Chinese. @param {object} props */
function Status({preview, draft}) {
  const Icon = preview.conflict ? TriangleAlert : preview.compression > 0 ? FoldVertical : CheckCircle2;
  const title = preview.conflict ? "层厚冲突" : preview.compression > 0 ? "隔热棉已压缩" : "几何闭合";
  const tone = preview.conflict ? "tc-error" : preview.compression > 0 ? "tc-warn" : "tc-derived";
  return <>
    <span className={`tc-status-chip ${draft && !preview.conflict ? "tc-muted" : tone}`}>
      {draft && !preview.conflict ? <CircleDashed size={13}/> : <Icon size={13}/>}
      {draft && !preview.conflict ? "草稿" : title}
    </span>
    <span className="tc-status-chip tc-gap-chip">{preview.gaps.length ? `${preview.gaps.length} 气隙` : "无气隙"}</span>
  </>;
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
  const segments = [];
  const seenSeg = new Set();
  for (const item of rows) {
    if (!seenSeg.has(item.segment.id)) {
      seenSeg.add(item.segment.id);
      segments.push(item.segment);
    }
  }
  const segRows = rows.filter(item => item.segment.id === segment.id);
  const skinRow = segRows.find(item => !item.rib && item.stack.id === item.binding) ?? segRows.find(item => !item.rib);
  const ribRow = segRows.find(item => item.rib && item.stack.id === item.binding) ?? segRows.find(item => item.rib);

  /** Switch segment while preserving current region (net skin vs rib) when available. @param {string} nextSegId */
  function pickSegment(nextSegId) {
    const candidates = rows.filter(item => item.segment.id === nextSegId);
    const preferred = candidates.find(item => item.rib === rib && item.stack.id === item.binding)
      ?? candidates.find(item => item.rib === rib)
      ?? candidates[0];
    if (preferred) setKey(preferred.key);
  }

  return <div className="tc tc-editor" data-testid="stack-editor">
    <div className="tc-path-card" data-testid="stack-path-selector">
      <div className="tc-path-seg">
        <span className="tc-path-label"><Layers size={13}/>舱段</span>
        {segments.length > 1 ? <WorkflowSelect compact aria-label="选择舱段" className="tc-path-select"
          value={segment.id}
          options={segments.map(seg => ({value: seg.id, label: safeName(seg.name, "舱段")}))}
          onChange={pickSegment}/> : <strong className="tc-path-seg-name">{safeName(segment.name, "舱段")}</strong>}
        <span className="tc-path-state" data-bound={bound ? "true" : "false"}>{bound ? "已启用" : "未启用"}</span>
      </div>
      <div className="tc-path-regions" role="group" aria-label="壁面路径区域">
        {[skinRow, ribRow].filter(Boolean).map(item => {
          const applied = !item.draft && item.stack.id === item.binding;
          const info = previewStack(item.stack, item.height);
          const dotState = info.conflict ? "error" : applied ? "active" : "draft";
          const gapText = info.gaps.length ? `${info.gaps.length} 气隙` : "无气隙";
          return <Button type="button" key={item.key} variant="ghost" size="sm"
            className="tc-path-tab" aria-pressed={row.key === item.key}
            onClick={() => setKey(item.key)}>
            <span className="tc-path-dot" data-state={dotState} aria-hidden="true"/>
            <span className="tc-path-title">{item.rib ? "肋片区" : "净蒙皮区"}</span>
            <small className="tc-path-meta">{gapText}</small>
          </Button>;
        })}
      </div>
    </div>
    <div className="tc-fields" key={JSON.stringify([segment.id,rib])}>
      <section className="tc-panel-card">
        <header className="tc-card-head">
          <div><Ruler size={14}/><strong>净空与壁面层栈</strong></div>
          {!bound && <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => save({},true)}>
            {rib ? "启用肋片区" : "启用净蒙皮区"}
          </Button>}
        </header>
        <div className="tc-card-body">
          <div className="tc-wall-config-grid">
            <div className="tc-field">
              <span className="tc-field-label">净空 <MathSymbol text="H"/> (mm)</span>
              <Numeric label="净空 H (mm)" scale={1000} value={preview.clearance} disabled={busy} onChange={net_clearance_m => save({net_clearance_m})}/>
            </div>
            {choices.length > 0 && <div className="tc-field">
              <span className="tc-field-label">{rib ? "肋片区层栈" : "净蒙皮区层栈"}</span>
              <Choice label={rib ? "肋片区层栈" : "净蒙皮区层栈"} value={row.binding}
                options={choices.map((item,i) => ({...item,name:safeName(item.name, `层栈 ${i+1}`)}))} disabled={busy}
                onChange={id => {
                  const next = bindWall(model,row,id);
                  setKey(wallRows(next).find(r => r.rib === rib && r.stack.id === id && r.segment.id === segment.id)?.key);
                  onChangeModel(next);
                }}/>
            </div>}
          </div>
        </div>
      </section>

      <section className="tc-panel-card">
        <header className="tc-card-head">
          <div><Wind size={14}/><strong>空气夹层开关</strong></div>
          <span className="tc-card-meta">{rib ? "肋片夹层" : "外侧到舱内"}</span>
        </header>
        <div className="tc-card-body">
          <div className={rib ? "tc-gap-grid is-single" : "tc-gap-grid"}>
            {gapControls(layers,rib).map(({layer,index,side,missing}) => {
              const checked = layer.enabled !== false;
              return <Label key={layer.id} className="tc-gap-item" data-active={checked ? "true" : "false"}>
                <span className="tc-gap-copy">
                  <span className="tc-gap-name">{side}</span>
                  <small className="tc-gap-state">{checked ? "已开启" : "已关闭"}</small>
                </span>
                <Switch size="sm" aria-label={side} disabled={busy} checked={checked} onCheckedChange={enabled => {
                  if (missing) save({layers:layers.toSpliced(index,0,{...layer,enabled})});
                  else changeLayer(index,{enabled});
                }}/>
              </Label>;
            })}
          </div>
        </div>
      </section>

      <StackSection preview={preview} onLayer={layer => fields.current.get(layer.id)?.focus()}/>

      <section className="tc-panel-card tc-stats-card" role="status">
        <div className="tc-stats-head">
          <Status preview={preview} draft={draft}/>
        </div>
        <div className="tc-stats-grid">
          {[[Maximize2,"有效隔热厚度",preview.effective],[Minimize2,"压缩量",preview.compression],
            [Wind,"气隙总厚度",preview.gaps.reduce((sum,item) => sum + item.effective,0)],
            [ArrowDownToLine,"闭合余量",preview.residual]].map(([Icon,title,value]) =>
            <Hint key={title} text={title}>
              <div className="tc-stat-item">
                <span className="tc-stat-label"><Icon size={12}/>{title}</span>
                <strong className="tc-stat-val">{fmt(value*1000)} mm</strong>
              </div>
            </Hint>)}
        </div>
        {preview.conflict && <div className="tc-conflict-note"><TriangleAlert size={13}/><strong>{preview.conflict}</strong></div>}
      </section>

      <section className="tc-panel-card">
        <header className="tc-card-head">
          <div><Layers size={14}/><strong>材料层参数</strong></div>
          <span className="tc-count-pill">{layers.length} 层</span>
        </header>
        <div className="tc-layer-list">
          {layers.map((layer,i) => {
            const derived = layer.kind === "fin" && layer.thickness_mode === "derived";
            const auto = automatic(layer);
            const equivalent = layer.kind === "equivalent_resistance";
            const title = layerTitle(layer);
            const effective = preview.layers.find(item => item.id === layer.id)?.effective;
            const enabled = layer.enabled !== false;
            const showCond = !equivalent && layer.kind !== "air_gap";
            return <div className="tc-layer-item" data-enabled={enabled ? "true" : "false"} key={layer.id || i}>
              <div className="tc-layer-item-head">
                <Label className="tc-layer-toggle">
                  <Checkbox disabled={busy} aria-label={"启用" + title} checked={enabled}
                    onCheckedChange={next => changeLayer(i,{enabled:next})}/>
                  <span className="tc-layer-title">{title}</span>
                </Label>
                {(layer.kind === "fin" || layer.kind === "air_gap") && <Hint text={layer.kind === "fin" ? "使用参考框高，未指定或找不到时使用舱段起始框高" : "用剩余净空闭合气隙"}>
                  <Label className="tc-auto-toggle">
                    <Calculator size={13}/>
                    <span>{layer.kind === "fin" ? "随框高" : "自动闭合"}</span>
                    <Switch size="sm" checked={derived || auto} disabled={busy} aria-label={title+" 自动厚度"}
                      onCheckedChange={checked => changeLayer(i,{thickness_mode:checked ? (layer.kind === "fin" ? "derived" : "residual") : "fixed",
                        thickness_m:effective ?? layer.thickness_m ?? 0})}/>
                  </Label>
                </Hint>}
              </div>
              <div className={showCond ? "tc-layer-item-fields" : "tc-layer-item-fields is-single"}>
                <div className="tc-field">
                  <span className="tc-field-label">{equivalent ? <>热阻 <MathSymbol text="R"/> (m² K/W)</> : "厚度 (mm)"}</span>
                  <Numeric ref={node => { if (node) fields.current.set(layer.id,node); else fields.current.delete(layer.id); }}
                    value={equivalent ? layer.resistance_m2_k_w : derived ? height : auto ? effective ?? 0 : layer.thickness_m}
                    label={title + (equivalent ? " 热阻" : " 厚度 mm")} scale={equivalent ? 1 : 1000}
                    disabled={busy || derived || auto || !enabled}
                    onChange={v => changeLayer(i,{[equivalent ? "resistance_m2_k_w" : "thickness_m"]:v})}/>
                </div>
                {showCond && <div className="tc-field">
                  <span className="tc-field-label">导热系数 <MathSymbol text="\lambda"/></span>
                  <Numeric value={layer.conductivity_w_m_k} label={title + " 导热系数"} disabled={busy || !enabled}
                    onChange={conductivity_w_m_k => changeLayer(i,{conductivity_w_m_k})}/>
                </div>}
              </div>
            </div>;
          })}
        </div>
      </section>
    </div>
  </div>;
}
