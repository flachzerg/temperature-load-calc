import React, {useState} from "react";
import {ArrowDown, ArrowUp, ChartPie, ChevronDown, ChevronUp, Columns3, Maximize2, Minimize2, PanelsLeftBottom, Ruler, SeparatorVertical} from "lucide-react";
import {TooltipProvider} from "@/components/ui/tooltip";
import {Button} from "@/components/ui/button";
import {Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger} from "@/components/ui/dialog";
import {catalogGeometry} from "../production/thermalCatalog";
import {sideLayout, ThermalSideView} from "../production/ThermalCatalogSilhouette";
import {AircraftBlueprint} from "../../../workflow/AircraftBlueprint";
import {Action, Hint} from "../controls";
import {fmt, geometry} from "../geometry/model";
import {pickEntity} from "../geometry/selection";

/** Distinguish adjacent zones by a golden-angle hue step. @param {number} index */
function color(index) {
  return "hsl(" + (185 + 137.508 * index) % 360 + " 74% 70%)";
}

/** Display signed powers with a consistent into-cabin convention. @param {number} power */
function watts(power) {
  return (power > 0 ? "+" : "") + fmt(power, 1) + " W";
}

/** Allocate horizontal label lanes without altering physical station positions. @param {object[]} items */
function lanes(items) {
  const ends = [];
  for (const row of items) {
    let lane = ends.findIndex(end => end < row.x - row.half);
    if (lane === -1) lane = ends.length;
    row.lane = lane;
    ends[lane] = row.x + row.half;
  }
  return Math.max(1, ends.length);
}

/** Draw the horizontal physical station ruler inside the geometry editor. @param {object} props */
export function StationDrawing({model, resolved, compact, current, active, onPick, onHover, stale}) {
  const {frames, byId, segments, length} = geometry(model, resolved);
  if (!(length > 0) || !segments.some(s => s.length > 0)) return <EmptyGeometry/>;
  const zones = model.zones ?? [];
  const span = Math.max(compact ? 350 : 660, frames.length * 25, segments.length * (compact ? 60 : 92));
  const pad = Math.max(compact ? 26 : 90, ...frames.map(frame => 8 + String(frame.label || frame.id).length * 6));
  const width = span + pad * 2;
  const x0 = frames.length ? frames[0].x_m : 0;
  const x = frame => pad + (frame.x_m - x0) * span / (length || 1);
  const end = length ? pad + span : pad;
  const marks = frames.map(frame => ({...frame, x: x(frame), half: 5 + 5 * String(frame.label || frame.id).length}));
  const top = 18 + lanes(marks) * 15;
  const sections = segments.filter(s => s.length > 0).map(s => {
    const left = x(s.left), right = x(s.right);
    const power = current?.final_totals?.by_segment?.[s.id] ?? current?.physical_outputs?.segments?.[s.id]?.heat_w;
    return {...s, x: (left + right) / 2, leftX: left, size: right - left, power};
  }).sort((a, b) => a.leftX - b.leftX);
  const tracks = [];
  for (const row of sections) {
    let index = tracks.findIndex(stop => stop <= row.leftX);
    if (index === -1) index = tracks.length;
    row.track = index;
    tracks[index] = row.leftX + row.size;
  }
  const pitch = compact ? 36 : 70;
  const bottom = top + Math.max(1, tracks.length) * pitch;
  const partitions = (model.bulkheads ?? []).filter(p => byId.has(p.frame_id)).map(p =>
    ({...p, x: x(byId.get(p.frame_id)), half: 10})).sort((a, b) => a.x - b.x);
  const height = bottom + 19 + lanes(partitions) * 16;
  const gross = sections.reduce((sum, s) => sum + s.gross, 0);
  const net = sections.reduce((sum, s) => sum + s.net, 0);

  /** Bind a physical entity to mouse and keyboard navigation. @param {string} group @param {object} row @param {string} label */
  function events(group, row, label) {
    const pick = () => onPick?.(group, row);
    const hover = () => onHover?.(group, row);
    const clear = () => onHover?.(null, null);
    return {
      role: "button", tabIndex: 0, "aria-label": label, "data-cad-part": row.id, className: "tc-pick",
      "aria-pressed": active === row.id, onClick: pick, onMouseEnter: hover, onMouseLeave: clear, onFocus: hover, onBlur: clear,
      onKeyDown: event => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); pick(); } },
    };
  }

  return <>
    <div className="tc-row tc-metrics">
      <Hint text="隔框总数"><span><Columns3/>{frames.length}</span></Hint>
      <Hint text="首末框间距"><span><Ruler/>{fmt(length)} m</span></Hint>
      <Hint text="净面积 / 总面积"><span><ChartPie/>{fmt(net, 2)} m² {gross > 0 && "(" + fmt(net / gross * 100, 1) + "%)"}</span></Hint>
      <Hint text="隔板数"><span><SeparatorVertical/>{partitions.length}</span></Hint>
      <Hint text="启用的地板"><span><PanelsLeftBottom/>{sections.reduce((sum, s) => sum + s.floors.length, 0)}</span></Hint>
      {stale && <strong>上次计算</strong>}
    </div>
    <div className="tc-scroll">
      <svg className="tc-sheet" viewBox={"0 0 " + width + " " + height} style={{minWidth: width * 0.84}}
        role="group" aria-label="机身框站位与舱段剖面">
        {!compact && length > 0 && <g fill="none" stroke="#7db5ca" strokeWidth="1.25">
          <path d={`M${pad} ${top} q-42 0 -76 33 q-8 12 20 23 Q${pad - 32} ${bottom} ${pad} ${bottom} H${end}
            l77 -31 v-6 l-19 -6 12 -46 h-14 l-26 37 L${end} ${top} Z`}/>
          <path d={`M${pad - 40} ${top + 12} h26 v11 h-43 z M${end + 17} ${top + 13} l47 8`} fill="#578ba34a"/>
          <path d={`M5 ${(top + bottom) / 2} H${width - 5}`} strokeDasharray="7 4 1 4" opacity=".45"/>
        </g>}
        {sections.map(s => {
          const index = zones.findIndex(z => z.id === s.zone_id);
          const tone = color(index);
          const y = top + s.track * pitch;
          const name = s.name || s.id;
          const panes = s.windows.reduce((sum, w) => sum + w.count, 0);
          const title = [name, zones[index]?.name, s.left.label + " → " + s.right.label, fmt(s.length) + " m", panes && panes + " 片透明面",
            fmt(s.net, 2) + " m²", Number.isFinite(s.power) && watts(s.power)].filter(Boolean).join(" / ");
          const fit = Math.max(0, Math.floor((s.size - 10) / 10));
          return <Hint key={s.id} text={title}><g {...events("segments", s, title)} style={{color: tone}}>
            <rect x={s.leftX} y={y} width={s.size} height={pitch} fill={tone} fillOpacity=".16" stroke={tone} className="tc-zone"/>
            <rect x={s.leftX} y={y + 1} width={s.size * (s.gross ? s.net / s.gross : 0)} height="3" fill={tone}/>
            {fit > 0 && <text x={s.x} y={y + (compact ? 21 : 26)} fill={tone}>{name.length > fit ? name.slice(0, fit - 1) + "…" : name}</text>}
            {!compact && panes > 0 && <g fill="#bcecff" opacity=".8">
              {Array.from({length: Math.min(panes, Math.floor(s.size / 12))}, (_, i) => {
                const slots = Math.min(panes, Math.floor(s.size / 12));
                return <rect key={i} x={s.leftX + (i + 0.5) * s.size / slots - 2.5} y={y + 6} width="5" height="7" rx="2"/>;
              })}
            </g>}
            {!compact && Number.isFinite(s.power) && <g color={s.power > 0 ? "#ffc37c" : "#91ddff"}>
              {s.power !== 0 && <path transform={`translate(${s.x - (s.size > 88 ? 36 : 0)} ${y + 44}) scale(1 ${Math.sign(s.power)})`}
                d="M0 -8V8M-4 4L0 8L4 4" stroke="currentColor" strokeWidth="2" fill="none"/>}
              {s.size > 88 && <text x={s.x + 6} y={y + 48}>{watts(s.power)}</text>}
            </g>}
            {!!s.floors.length && <path d={`M${s.leftX} ${y + pitch - 8}h${s.size}m0 4h${-s.size}`} stroke="#ffcd79" strokeWidth="2"/>}
          </g></Hint>;
        })}
        {marks.map(frame => {
          const label = (frame.label || frame.id) + " / " + fmt(frame.x_m) + " m";
          const y = top - 14 - frame.lane * 15;
          return <React.Fragment key={frame.id}>
            <path d={`M${frame.x} ${y + 4} V${bottom}`} stroke="#cbeefa" opacity={active === frame.id ? 1 : .35} pointerEvents="none"/>
            <Hint text={label}><g {...events("frames", frame, label)} data-cad-frame={frame.label}>
              <rect x={frame.x - frame.half} y={y - 11} width={frame.half * 2} height="15" fill="transparent"/>
              <text x={frame.x} y={y} fill="#cbeefa">{frame.label || frame.id}</text>
            </g></Hint></React.Fragment>;
        })}
        {partitions.map(row => {
          const y = bottom + 9 + row.lane * 16;
          const label = [row.name || row.id, byId.get(row.frame_id).label,
            ({interzone: "舱间隔板", specified: "指定边温", exterior: "外端隔板"})[row.kind ?? "exterior"]].join(" / ");
          return <Hint key={row.id} text={label}><g {...events("bulkheads", row, label)} transform={`translate(${row.x} 0)`}>
            <path d={`M0 ${top - 4} V${bottom}`} stroke={row.kind === "interzone" ? "#ebb4ff" : "#ffbe70"} strokeWidth="4"/>
            <path d={`M0 ${bottom}V${y}`} stroke="#ffdc9a"/>
            <path d={`M0 ${y - 5}l6 6 -6 6 -6 -6Z`} fill={row.kind === "interzone" ? "#ebb4ff" : "#ffbe70"}/>
          </g></Hint>;
        })}
      </svg>
    </div>
    {!compact && <div className="tc-row tc-legend">{sections.filter(s => s.size <= 88 && Number.isFinite(s.power)).map(s =>
      <span key={"segment:" + s.id} style={{color: color(zones.findIndex(z => z.id === s.zone_id))}}>{s.name || s.id} {watts(s.power)}</span>
    )}{zones.map((zone, i) => {
      const power = current?.final_totals?.by_zone?.[zone.id];
      const Icon = power > 0 ? ArrowDown : ArrowUp;
      return <span key={zone.id} style={{color: color(i)}}>{zone.name || zone.label || zone.id}
        {Number.isFinite(power) && <>{power !== 0 && <Icon/>}{watts(power)}</>}</span>;
    })}</div>}
  </>;
}

/** Describe the minimum data for a physical drawing. @returns {React.JSX.Element} */
function EmptyGeometry() {
  return <p className="m-auto p-4 text-sm" role="status">请先添加有间距的隔框和舱段</p>;
}

/** Reserve explicit sides before placing unassigned parts in stable order. @param {object[]} rows @param {object} sides */
function assignColumns(rows, sides = {}) {
  const columns = [];
  for (const row of rows) {
    const side = sides[row.id];
    row.side = side === "left" || side === "right" ? side : null;
  }
  for (const row of [...rows].sort((a,b) => Number(!!b.side) - Number(!!a.side))) {
    let col = row.side === "right" ? 1 : 0;
    while (columns[col]?.some(other => other.x1 < row.x2 && other.x2 > row.x1)) col++;
    (columns[col] ??= []).push(row);
    row.col = col;
  }
  const count = Math.max(columns.length, rows.some(row => row.side) ? 2 : 1);
  for (const row of rows) {
    row.colCount = count;
    if (count > 2 && columns[1]?.some(item => item.side === "right")) {
      if (row.col === 1) row.col = count - 1;
      else if (row.col > 1) row.col--;
    }
  }
}

/** Position the selectable lanes on the same physical axis as the static drawing. @param {object} props @returns {React.JSX.Element} */
function InteractiveElevation({layout,current,active,onPick,onHover,expanded}) {
  const {frames,model,stationX,spans,bulkheads,top,bottom,zones,bounds} = layout;
  const sections = [...spans].sort((a,b) => a.x1-b.x1 || a.x2-b.x2);
  for (let start = 0; start < sections.length;) {
    let end = start+1, stop = sections[start].x2;
    while (end < sections.length && sections[end].x1 < stop) stop = Math.max(stop,sections[end++].x2);
    assignColumns(sections.slice(start,end),model.metadata?.segment_sides);
    start = end;
  }
  const partitions = bulkheads.map(b => ({...b,x1:stationX.get(b.frame_id)-3,x2:stationX.get(b.frame_id)+3}));
  for (const group of Map.groupBy(partitions,row => row.frame_id).values()) {
    assignColumns(group,model.metadata?.bulkhead_sides);
  }

  /** Bind a stable entity ID to both keyboard and pointer interaction. @param {string} group @param {object} row @param {string} label @returns {object} */
  function events(group,row,label) {
    const pick = () => onPick(group,row);
    const hover = () => onHover(group,row,label);
    const clear = () => onHover(null,null,"");
    return {role:"button",tabIndex:0,"aria-label":label,"aria-pressed":active===row.id,"data-cad-part":row.id,
      className:"tc-cad-pick",onClick:pick,onMouseEnter:hover,onMouseLeave:clear,onFocus:hover,onBlur:clear,
      onKeyDown:event => {
        if (["Enter"," "].includes(event.key)) { event.preventDefault(); event.stopPropagation(); pick(); }
      }};
  }

  return <>
    <ThermalSideView layout={layout}>
      {sections.map(row => {
        const zone = zones.find(z => z.id === row.zone_id);
        const power = current?.final_totals?.by_segment?.[row.id] ?? current?.physical_outputs?.segments?.[row.id]?.heat_w;
        const panes = row.windows.reduce((n,w) => n+(w.count ?? 0),0);
        const label = [row.name || row.id,Number.isFinite(power) && watts(power),zone?.name,
          (row.left.label ?? row.left.id)+" → "+(row.right.label ?? row.right.id),fmt(row.length)+" m",
          panes && panes+" 窗",fmt(row.net,2)+" m²"].filter(Boolean).join(" / ");
        const height = (bottom-top-2)/row.colCount;
        return <g key={row.id} {...events("segments",row,label)}>
          <rect className="tc-zone" x={row.x1} y={top+1+height*row.col} width={row.x2-row.x1} height={height}
            fill="transparent" stroke={row.colCount > 1 ? "#94a3b8" : "none"} strokeWidth=".95"/>
        </g>;
      })}
      {partitions.map(row => {
        const frame = layout.drawing.byId.get(row.frame_id);
        const label = [row.name || row.id,"FR."+(frame.label ?? frame.id),
          ({interzone:"舱间隔板",specified:"指定边温",exterior:"外端隔板"})[row.kind ?? "exterior"]].join(" / ");
        const height = (bottom-top)/row.colCount;
        const y = top + row.col*height;
        return <g key={row.id} {...events("bulkheads",row,label)}>
          <rect x={row.x1} y={y} width="6" height={height} fill="transparent"/>
          <path d={`M${row.x1+3} ${y} v${height}`} stroke="transparent" strokeWidth="1.9"/>
          <path d={`M${row.x1+1} ${y} h4 l-2 2 Z`} fill="#94a3b8"/>
        </g>;
      })}
      {frames.map((frame,i) => {
        const x = stationX.get(frame.id);
        const left = i ? (stationX.get(frames[i-1].id)+x)/2 : x-5;
        const right = i+1 < frames.length ? (stationX.get(frames[i+1].id)+x)/2 : x+5;
        const label = "FR."+(frame.label ?? frame.id)+" / "+fmt(frame.x_m)+" m";
        return <g key={frame.id} {...events("frames",frame,label)} data-cad-frame={frame.label ?? frame.id}>
          <rect x={Math.max(left,x-6)} y={bottom} width={Math.max(.1,Math.min(x+6,right)-Math.max(left,x-6))} height="16" fill="transparent"/>
          <path d={`M${x} ${bottom+1} V${bounds.has(frame.id) ? 59 : 55}`} stroke="#7e98a8" strokeWidth=".65"/>
        </g>;
      })}
      {stationX.has(active) && <path d={`M${stationX.get(active)} ${top} V${bottom}`}
        stroke="#38bdf8" strokeWidth="1" pointerEvents="none"/>}
    </ThermalSideView>
    <div className={expanded ? "tc-cad-zones" : "sr-only"}>{zones.map(zone => {
      const power = current?.final_totals?.by_zone?.[zone.id] ?? current?.by_zone?.[zone.id];
      return <span key={zone.id}>{zone.name || zone.label || zone.id}{Number.isFinite(power) && " "+watts(power)}</span>;
    })}</div>
  </>;
}

/** Keep the historical renderer available for the handoff profile. @param {object} props @returns {React.JSX.Element} */
export function DynamicCabinBlueprint(props) {
  if (props.project.physics_profile !== "parametric_cabin_v1") return <AircraftBlueprint {...props}/>;
  return <ParametricOverview {...props}/>;
}

/** Use a portal for the enlarged sheet so rail clipping never constrains the drawing. @param {object} props @returns {React.JSX.Element} */
function ParametricOverview({project,resolved,current,stale,target,onSelectNode,onHoverPart}) {
  const [collapsed,setCollapsed] = useState(false);
  const [expanded,setExpanded] = useState(false);
  const [selected,setSelected] = useState(null);
  const [hover,setHover] = useState(null);
  const nodes = project.workflow?.nodes ?? [];
  const nodeId = (nodes.find(node => node.type === "parametric.geometry") ??
    nodes.find(node => node.type === "thermal.parametric") ?? nodes[0])?.id;
  const layout = sideLayout(catalogGeometry(project,resolved));
  const ready = layout.drawing?.length > 0 && layout.spans.length > 0;
  const power = current?.total_w ?? current?.final_totals?.total_w;
  const reading = hover?.label ?? (Number.isFinite(power) ? watts(power) : layout.frames.length+" 框");
  const drawing = ready ? <InteractiveElevation {...{layout,current,expanded}} active={hover?.part ?? target?.part ?? target?.id ?? selected}
    onHover={(group,row,label) => {
      const next = row ? {source:"blueprint",nodeId,group,part:row.id,id:row.id,label} : null;
      setHover(next);
      onHoverPart?.(next);
    }}
    onPick={(group,row) => {
      setSelected(row.id);
      pickEntity(project.model,group,row.id);
      if (nodeId) onSelectNode?.(nodeId,undefined,row.id);
    }}/> : <EmptyGeometry/>;
  const readout = <span className="tc-cad-readout" title={reading}>{stale && current && "上次 "}{reading}</span>;
  return <TooltipProvider><section className="tc tc-overview left-rail-blueprint" aria-label="座舱结构蓝图"
    data-testid="aircraft-blueprint" data-cad-layout="horizontal" data-cad-expanded={expanded} data-collapsed={collapsed}>
    <Dialog open={expanded} onOpenChange={open => {
      setExpanded(open);
      setHover(null);
      onHoverPart?.(null);
    }}>
      <header className="tc-cad-tools">
        {readout}
        {!collapsed && ready && <DialogTrigger asChild>
          <Button type="button" size="icon-xs" variant="ghost" aria-label="全高查看蓝图"><Maximize2/></Button>
        </DialogTrigger>}
        <Action label={collapsed ? "展开" : "收起"} icon={collapsed ? ChevronDown : ChevronUp}
          data-testid="toggle-aircraft-blueprint" aria-expanded={!collapsed} onClick={() => setCollapsed(v => !v)}/>
      </header>
      {!collapsed && !expanded && drawing}
      <DialogContent className="tc tc-cad-dialog" showCloseButton={false} aria-describedby={undefined}>
        <header className="tc-cad-tools">
          <DialogTitle>机身纵剖</DialogTitle>{readout}
          <DialogClose asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="还原蓝图高度"><Minimize2/></Button></DialogClose>
        </header>
        {expanded && drawing}
      </DialogContent>
    </Dialog>
  </section></TooltipProvider>;
}
