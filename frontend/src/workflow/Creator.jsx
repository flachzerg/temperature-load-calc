import React, {useState} from "react";
import {GripVertical, Plus, Search, X} from "lucide-react";
import {alreadyPlaced, CATEGORIES, category, portsFor} from "./graph";
import {StepIcon} from "./Elements";

export const NODE_MIME = "application/x-thermal-workflow-node";

/** Search and drag registered node types, filtering by both endpoints for inline creation. @param {object} props */
export function NodeCreatorPanel({draft, catalog, intent, onChoose, onClose}) {
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState("");
  const query = search.trim().toLowerCase();
  const choices = catalog.filter(spec => (!intent.edgeId || !alreadyPlaced(draft, spec)) && portsFor(draft, spec, intent)
    && [spec.type, spec.title, spec.description, category(spec)].some(text => text?.toLowerCase().includes(query)));
  const groups = intent.edgeId ? CATEGORIES.filter(key => choices.some(spec => category(spec) === key)) : CATEGORIES;
  const title = intent.edgeId ? "在线上插入节点" : intent.from || intent.to ? "添加并连接节点" : "添加节点";
  return <aside className="wf-creator" aria-label={title} data-testid="node-creator">
    <header><h3>{title}</h3><button type="button" aria-label="关闭节点库" onClick={onClose}><X size={17}/></button></header>
    <label><Search size={16}/><input autoFocus aria-label="搜索节点" placeholder="搜索名称、类型或用途" value={search}
      onChange={event => { setSearch(event.target.value); setGroup(""); }}/></label>
    {groups.length > 1 && <nav>{["", ...groups].map(key => <button key={key} type="button" aria-pressed={key === group}
      onClick={() => setGroup(key)}>{key || "全部"}</button>)}</nav>}
    <div className="wf-creator-scroll">
      {CATEGORIES.filter(key => !group || key === group).map(key => {
        const list = choices.filter(spec => category(spec) === key);
        return list.length > 0 && <section key={key}><h4>{key}<span>{list.length}</span></h4>
          {list.map(spec => {
            const present = alreadyPlaced(draft, spec);
            return <button type="button" key={spec.type} draggable={!present} disabled={present} data-add-type={spec.type}
            onDragStart={event => { event.dataTransfer.setData(NODE_MIME, spec.type); event.dataTransfer.effectAllowed = "copy"; }}
            onClick={() => onChoose(spec)}>
            <GripVertical size={13}/><StepIcon node={spec} size={18}/>
            <span><b>{spec.title}</b><small>{present ? "画布中已有" : spec.type === "loads.equipment" && !intent.to
              ? "添加后自动接入总热平衡" : spec.description || spec.type}</small></span>{!present && <Plus size={15}/>}
          </button>;
          })}
        </section>;
      })}
      {!choices.some(spec => !group || category(spec) === group) && <p className="empty-state">
        {intent.edgeId && !query ? "此连线没有符合来源和量纲要求的变换" :
          intent.from || intent.to ? "未找到端口类型和单位匹配的节点" : "未找到匹配的节点"}</p>}
    </div>
    <footer>单击添加，或拖到画布指定位置</footer>
  </aside>;
}
