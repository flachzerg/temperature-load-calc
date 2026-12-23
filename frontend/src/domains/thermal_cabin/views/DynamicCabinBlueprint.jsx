import React, {useState} from "react";
import {ArrowDown, ArrowUp, ChartPie, ChevronDown, ChevronUp, Columns3, Maximize2, Minimize2, PanelsLeftBottom, Ruler, SeparatorVertical} from "lucide-react";
import {TooltipProvider} from "@/components/ui/tooltip";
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
    while (columns[col]?.some(other => other.y1 < row.y2 && other.y2 > row.y1)) col++;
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

/** Generate a nose-up proportional vertical CAD schematic for any N-frame parametric aircraft. @param {object} props */
function VerticalParametricCad({model, resolved, current, active, onPick, onHover}) {
  const {frames, byId, segments, length} = geometry(model ?? {}, resolved);
  if (!(length > 0) || !segments.some(s => s.length > 0)) return <EmptyGeometry/>;
  const zones = model?.zones ?? [];
  const CX = 112;
  const HULL_HALF = 40;
  const hullL = CX - HULL_HALF;
  const hullR = CX + HULL_HALF;
  const yStart = 50;
  const yEnd = 368;
  const ySpan = yEnd - yStart;
  const yOf = frame => yStart + ((frame.x_m - frames[0].x_m) / length) * ySpan;

  const sections = segments.filter(s => s.length > 0).map(s => {
    const y1 = yOf(s.left);
    const y2 = yOf(s.right);
    const power = current?.final_totals?.by_segment?.[s.id] ?? current?.physical_outputs?.segments?.[s.id]?.heat_w;
    return {...s, y1, y2, size: y2 - y1, midY: (y1 + y2) / 2, power};
  }).sort((a, b) => a.y1 - b.y1 || a.y2 - b.y2);

  // Connected spans share a column width, including partially overlapping segments.
  for (let start = 0; start < sections.length;) {
    let end = start + 1, stop = sections[start].y2;
    while (end < sections.length && sections[end].y1 < stop) {
      stop = Math.max(stop, sections[end++].y2);
    }
    assignColumns(sections.slice(start,end),model.metadata?.segment_sides);
    start = end;
  }

  const pressurizedY1 = sections.length ? Math.min(...sections.map(s => s.y1)) : yStart;
  const pressurizedY2 = sections.length ? Math.max(...sections.map(s => s.y2)) : yEnd;
  const noseTipY = Math.max(12, yStart - 30);
  const tailTipY = Math.min(424, yEnd + 46);
  const wingY1 = pressurizedY1 + (pressurizedY2 - pressurizedY1) * 0.34;
  const wingY2 = pressurizedY1 + (pressurizedY2 - pressurizedY1) * 0.62;

  const partitions = (model.bulkheads ?? []).filter(p => byId.has(p.frame_id)).map(p => {
    const frame = byId.get(p.frame_id), y = yOf(frame);
    return {...p, y, y1:y-6, y2:y+6, frameLabel:frame.label};
  });
  for (const group of Map.groupBy(partitions, row => row.frame_id).values()) {
    assignColumns(group,model.metadata?.bulkhead_sides);
  }

  // Select non-overlapping station labels: first, last, segment bounds, bulkheads, and active frame.
  const keyFrameIds = new Set();
  if (frames.length) {
    keyFrameIds.add(frames[0].id);
    keyFrameIds.add(frames[frames.length - 1].id);
  }
  for (const seg of sections) {
    keyFrameIds.add(seg.start_frame_id);
    keyFrameIds.add(seg.end_frame_id);
  }
  for (const bh of partitions) keyFrameIds.add(bh.frame_id);
  const labeledFrameIds = new Set();
  let lastLabelY = -999;
  for (const frame of frames) {
    const fy = yOf(frame);
    if (frame.id === active || (keyFrameIds.has(frame.id) && Math.abs(fy - lastLabelY) >= 13)) {
      labeledFrameIds.add(frame.id);
      lastLabelY = fy;
    }
  }

  /** Bind mouse, click, and keyboard focus to any dynamic entity. @param {string} group @param {object} row @param {string} label */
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

  return <div className="cad-bp-viewport tc-rail-cad">
    <svg className="cad-bp-svg tc-sheet" viewBox="0 0 224 434" role="group" aria-label="机头朝上动态参数化机身 CAD">
      <g className="cad-ref">
        <path d="M 8 8 H 16 M 8 8 V 16 M 216 8 H 208 M 216 8 V 16 M 8 426 H 16 M 8 426 V 418 M 216 426 H 208 M 216 426 V 418"
          className="cad-corner-mark"/>
        <line x1={CX} y1="6" x2={CX} y2="428" className="cad-centerline"/>
        {length > 0 && <>
          <path d={`M ${hullL} ${wingY1} L 12 ${wingY1 + 40} L 12 ${wingY1 + 58} L ${hullL} ${wingY2}`}
            fill="#38bdf80b" strokeDasharray="4 2.5" strokeWidth="1"/>
          <path d={`M ${hullR} ${wingY1} L 212 ${wingY1 + 40} L 212 ${wingY1 + 58} L ${hullR} ${wingY2}`}
            fill="#38bdf80b" strokeDasharray="4 2.5" strokeWidth="1"/>
          <path d={`M ${hullL} ${pressurizedY1 + 16} C ${hullL} ${noseTipY + 14} ${CX - 18} ${noseTipY + 2} ${CX} ${noseTipY} C ${CX + 18} ${noseTipY + 2} ${hullR} ${noseTipY + 14} ${hullR} ${pressurizedY1 + 16} L ${hullR} ${pressurizedY2} C ${hullR - 2} ${tailTipY - 22} ${CX + 10} ${tailTipY - 10} ${CX} ${tailTipY} C ${CX - 10} ${tailTipY - 10} ${hullL + 2} ${tailTipY - 22} ${hullL} ${pressurizedY2} Z`}
            fill="#143a5428" stroke="#6cc2de" strokeWidth="1.3"/>
          <path d={`M ${CX - 10} ${tailTipY - 24} L 56 ${tailTipY - 5} L 56 ${tailTipY + 2} L ${CX - 4} ${tailTipY - 8}`}
            fill="#38bdf810" strokeWidth="1"/>
          <path d={`M ${CX + 10} ${tailTipY - 24} L 168 ${tailTipY - 5} L 168 ${tailTipY + 2} L ${CX + 4} ${tailTipY - 8}`}
            fill="#38bdf810" strokeWidth="1"/>
        </>}
      </g>

      {/* Proportional dynamic cabin segments (supports parallel split lanes) */}
      {sections.map((s, idx) => {
        const zIdx = zones.findIndex(z => z.id === s.zone_id);
        const tone = color(zIdx >= 0 ? zIdx : idx);
        const innerW = HULL_HALF * 2 - 8;
        const laneW = innerW / s.colCount;
        const rx = hullL + 4 + s.col * laneW;
        const panes = s.windows.reduce((sum, w) => sum + w.count, 0);
        const title = [s.name || s.id, zones[zIdx]?.name, s.left.label + " → " + s.right.label,
          fmt(s.length) + " m", panes && panes + " 窗", fmt(s.net, 2) + " m²",
          Number.isFinite(s.power) && watts(s.power)].filter(Boolean).join(" / ");
        const shortName = (s.name || s.id).replace(/（.*?）/g, "");
        return <Hint key={s.id} text={title}><g {...events("segments", s, title)} style={{color: tone}}>
          <rect x={rx + Math.min(1,laneW/4)} y={s.y1 + Math.min(1,s.size/4)}
            width={laneW - Math.min(2,laneW/2)} height={s.size - Math.min(2,s.size/2)}
            rx="2" fill={tone} fillOpacity=".20" stroke={tone} strokeWidth="1.15" className="tc-zone"/>
          {!!s.floors.length && <line x1={rx + 4} y1={s.y1 + 3} x2={rx + 4} y2={s.y2 - 3} stroke="#ffcd79" strokeWidth="2"/>}
          {panes > 0 && idx === 0 && <path d={`M ${rx + 5} ${s.y1 + 6} Q ${rx + laneW / 2} ${s.y1 + 2} ${rx + laneW - 5} ${s.y1 + 6} L ${rx + laneW - 7} ${s.y1 + 14} L ${rx + 7} ${s.y1 + 14} Z`}
            fill="#bae6fd66" stroke="#dff6ff" strokeWidth="0.9"/>}
          {panes > 0 && idx > 0 && (() => {
            const slots = Math.min(panes, Math.max(2, Math.floor(s.size / 14)));
            return Array.from({length: slots}, (_, i) => {
              const py = s.y1 + ((i + 0.5) / slots) * s.size;
              return <g key={i} fill="#bcecff" opacity=".85">
                <rect x={hullL + 1.5} y={py - 2.5} width="3.5" height="5" rx="1.5"/>
                <rect x={hullR - 5} y={py - 2.5} width="3.5" height="5" rx="1.5"/>
              </g>;
            });
          })()}
          {s.size >= 18 && <text x={rx + laneW / 2} y={s.midY + 3} fill={tone} style={{fontSize: s.colCount > 1 ? 8.5 : 9.5}}>
            {shortName.length > (s.colCount > 1 ? 3 : 6) ? shortName.slice(0, s.colCount > 1 ? 3 : 5) + "…" : shortName}
          </text>}
          {s.col === s.colCount - 1 && s.size >= 14 && Number.isFinite(s.power) && <text x={hullR + 6} y={s.midY + 3}
            textAnchor="start" fill={s.power > 0 ? "#ffc37c" : "#91ddff"} style={{fontSize: 8.5}}>
            {watts(s.power)}
          </text>}
        </g></Hint>;
      })}

      {/* Station ruler & frame ribs */}
      <line x1={hullL - 9} y1={yStart} x2={hullL - 9} y2={yEnd} className="cad-ruler-line"/>
      {frames.map(frame => {
        const fy = yOf(frame);
        const major = keyFrameIds.has(frame.id) || active === frame.id;
        const showLabel = labeledFrameIds.has(frame.id);
        const label = (frame.label || frame.id) + " / " + frame.x_m.toFixed(3) + " m";
        return <React.Fragment key={frame.id}>
          <line x1={hullL + 1} y1={fy} x2={hullR - 1} y2={fy} stroke="#cbeefa"
            strokeWidth={active === frame.id ? 2 : major ? 1 : 0.45}
            opacity={active === frame.id ? 1 : major ? 0.65 : 0.25} pointerEvents="none"/>
          <Hint text={label}><g {...events("frames", frame, label)} data-cad-frame={frame.label}>
            <line x1={major ? hullL - 14 : hullL - 11} y1={fy} x2={hullL - 7} y2={fy}
              stroke={active === frame.id ? "#fbbf24" : "#8cd8f7"} strokeWidth={major ? 1.2 : 0.65}/>
            {showLabel && <>
              <rect x="4" y={fy - 6} width={hullL - 16} height="12" fill="transparent"/>
              <text x={hullL - 17} y={fy + 3} textAnchor="end" fill={active === frame.id ? "#fbbf24" : "#9cd4e8"}
                style={{fontSize: 8.8}}>{frame.label || frame.id}</text>
            </>}
          </g></Hint>
        </React.Fragment>;
      })}

      {/* Bulkheads across exact station lines */}
      {partitions.map(row => {
        const tone = row.kind === "interzone" ? "#ebb4ff" : row.kind === "specified" ? "#7dd3fc" : "#ffbe70";
        const label = [row.name || row.id, row.frameLabel,
          ({interzone: "舱间隔板", specified: "指定边温", exterior: "外端隔板"})[row.kind ?? "exterior"]].join(" / ");
        const width = (HULL_HALF * 2 + 8) / row.colCount;
        const x = hullL - 4 + row.col * width;
        const marker = row.colCount > 1 && row.col === 0 ? x + 4 : x + width - 4;
        return <Hint key={row.id} text={label}><g {...events("bulkheads", row, label)}>
          <line x1={x + 1} y1={row.y} x2={x + width - 1} y2={row.y} stroke={tone} strokeWidth="3.2" pointerEvents="none"/>
          <path d={`M ${marker} ${row.y - 4} l 4 4 -4 4 -4 -4 Z`} fill={tone} pointerEvents="none"/>
          <rect x={x} y={row.y1} width={width} height={row.y2-row.y1} fill="transparent"/>
        </g></Hint>;
      })}
    </svg>
    {!!zones.length && <div className="tc-row tc-legend tc-rail-legend">{zones.map((zone, i) => {
      const power = current?.final_totals?.by_zone?.[zone.id];
      const Icon = power > 0 ? ArrowDown : ArrowUp;
      return <span key={zone.id} style={{color: color(i)}}>{zone.name || zone.label || zone.id}
        {Number.isFinite(power) && <>{power !== 0 && <Icon/>}{watts(power)}</>}</span>;
    })}</div>}
  </div>;
}

/** Forward legacy props and render vertical nose-up CAD blueprints in the left rail. @param {object} props */
export function DynamicCabinBlueprint(props) {
  if (props.project.physics_profile !== "parametric_cabin_v1") return <AircraftBlueprint {...props}/>;
  return <ParametricOverview {...props}/>;
}

/** Dispatch entity picks to the actual workflow node with its stable part ID. @param {object} props */
function ParametricOverview({project, resolved, current, stale, target, onSelectNode, onHoverPart}) {
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState(null);
  const nodes = project.workflow?.nodes ?? [];
  const nodeId = (nodes.find(node => node.type === "thermal.parametric") ?? nodes[0])?.id;
  const framesCount = project.model?.frames?.length ?? 0;
  return <TooltipProvider><section className={`tc tc-overview cad-blueprint cad-blueprint-rail ${collapsed ? "is-collapsed" : ""}`}
    data-testid="aircraft-blueprint"
    data-cad-expanded={expanded && !collapsed ? "true" : undefined}
    aria-label="座舱结构蓝图">
    <header className="cad-bp-bar">
      <div className="cad-bp-readout">
        <span>机身蓝图 ({framesCount} 框)</span>
        {Number.isFinite(current?.total_w) && <strong>{stale && "上次 "}{watts(current.total_w)}</strong>}
      </div>
      <div className="cad-bp-controls">
        {!collapsed && <Action label={expanded ? "还原蓝图高度" : "全高查看蓝图"} icon={expanded ? Minimize2 : Maximize2}
          onClick={() => setExpanded(v => !v)}/>}
        <Action label={collapsed ? "展开" : "收起"} icon={collapsed ? ChevronDown : ChevronUp}
          data-testid="toggle-aircraft-blueprint" onClick={() => setCollapsed(v => !v)}/>
      </div>
    </header>
    {!collapsed && <VerticalParametricCad model={project.model} {...{resolved, current}}
      active={target?.part ?? target?.id ?? selected}
      onHover={(group, row) => onHoverPart?.(row ? {source: "blueprint", nodeId, group, part: row.id, id: row.id, label: row.name || row.label} : null)}
      onPick={(group, row) => {
        setSelected(row.id);
        pickEntity(project.model, group, row.id);
        if (nodeId) onSelectNode?.(nodeId, undefined, row.id);
      }}/>}
  </section></TooltipProvider>;
}
