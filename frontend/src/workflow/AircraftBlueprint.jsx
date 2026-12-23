import React, {useMemo, useState} from "react";
import {ChevronDown, ChevronUp, Maximize2, Minimize2} from "lucide-react";
import {Button} from "@/components/ui/button";
import {formatValue} from "./values";
import {blueprintPartsForGroup, blueprintPartsForNode, moduleContributions, nodeForBlueprintPart} from "./pipelineModel";
import "./aircraft-blueprint.css";

const PART_META = {
  "seg-A": {title: "A 段 驾驶舱"},
  "seg-B": {title: "B 段 客舱前中段"},
  "seg-C": {title: "C 段 气密地板段"},
  "seg-D": {title: "D 段 客舱后段"},
  skin: {title: "净蒙皮与隔热层", sourceId: "skin_band"},
  ribs: {title: "框桁肋片结构", sourceId: "frame_stringer"},
  floor: {title: "双空腔气密地板", sourceId: "floor"},
  "partition-b4": {title: "4 框前隔板", sourceId: "endwall"},
  "partition-b26": {title: "26 框后隔板", sourceId: "endwall"},
  "glazing-cockpit": {title: "驾驶舱透明面", sourceId: "glazing"},
  "glazing-cabin": {title: "客舱舷窗组", sourceId: "glazing"},
  solar: {title: "太阳辐射与外边界", sourceId: "solar"},
  personnel: {title: "人员显热", sourceId: "personnel"},
  equipment: {title: "电子设备舱", sourceId: "equipment"},
  envelope: {title: "整机座舱热平衡"},
};

const CX = 112;
const HULL_HALF = 38;
const Y_BODY_TOP = 58;
const Y_BODY_BOTTOM = 356;

/** Narrow the shared physical group to a keyed matrix row or an individual endwall. @param {object} target */
function parameterParts({id, group}) {
  const parts = blueprintPartsForGroup(group);
  const key = id.split(".")[1];
  if (group === "segments") return parts.filter(part => part === "seg-" + key);
  if (group === "bulkheads" && key) return parts.filter(part => part === "partition-" + key.toLowerCase());
  if (group.startsWith("glazing_") && key) {
    const pane = key === "cabin" ? "glazing-cabin" : "glazing-cockpit";
    return parts.filter(part => part === pane || part === "solar");
  }
  return parts;
}

/** Resolve a transient or selected target using actual instances and signed applied powers. @param {object} target @param {object} current @param {object} workflow */
function resolveTarget(target, current, workflow) {
  const node = workflow.nodes.find(item => item.id === target.nodeId);
  const parts = target.part ? [target.part] : target.group ? parameterParts(target) :
    target.parts || blueprintPartsForNode(node?.type, target.port);
  const primary = PART_META[parts[0]] || PART_META.envelope;
  const title = target.label || (node?.type === "partition.endwall" && !target.part ? "前 / 后端隔板" : primary.title);
  const frame = target.group === "frames" ? Number(target.id.split(".")[1]) : null;
  const source = current?.sankey?.sources?.find(row => row.id === primary.sourceId ||
    (primary.sourceId === "equipment" && row.node_id === node?.id));
  const segment = current?.segments?.find(row => parts[0] === "seg-" + row.segment_id);
  let watts = source?.total_w ?? segment?.structural_w;
  if (target.source === "heat") watts = target.power;
  else if (target.moduleId) watts = moduleContributions(current, workflow)[target.moduleId]?.total_w;
  else if (parts[0] === "envelope") watts = current?.total_w;
  else if (node?.type === "loads.structure") watts = current?.structural_applied_w;
  else if (primary.sourceId === "equipment") watts ??= current?.equipment_applied_w;
  return {parts: new Set(parts), title, frame, watts};
}

/** Compute vertical nose-up stations dynamically from the aircraft segment & frame definitions. @param {object} aircraft */
function deriveAircraftLayout(aircraft) {
  const rawSegments = aircraft.segments;
  const first = Number(aircraft?.frame_range?.first ?? rawSegments[0]?.frame_range?.[0] ?? 4);
  const last = Number(aircraft?.frame_range?.last ?? rawSegments.at(-1)?.frame_range?.[1] ?? 26);
  const span = Math.max(1, last - first);
  const frameY = num => Y_BODY_TOP + ((num - first) / span) * (Y_BODY_BOTTOM - Y_BODY_TOP);
  const frames = Array.from({length: span + 1}, (_, i) => first + i);
  const majorSet = new Set([first, last]);
  const segments = rawSegments.map(seg => {
    const [f1, f2] = seg.frame_range || [first, last];
    majorSet.add(f1);
    majorSet.add(f2);
    const shortName = seg.name ? `${seg.id} ${seg.name.replace(/^客舱/, "")}` : seg.id;
    return {
      ...seg,
      f1,
      f2,
      y1: frameY(f1),
      y2: frameY(f2),
      shortLabel: shortName.length > 7 ? `${seg.id} ${seg.name.slice(0, 4)}` : shortName,
    };
  });
  const cockpitSeg = segments.find(s => s.aggregate === "cockpit") || segments[0];
  const floorSeg = segments.find(s => s.has_airtight_floor) || segments[Math.min(2, segments.length - 1)];
  const aftSeg = segments.at(-1);
  const cabinSegs = segments.filter(s => s !== cockpitSeg);
  const cabinY1 = cabinSegs.length ? Math.min(...cabinSegs.map(s => s.y1)) : cockpitSeg.y2;
  const cabinY2 = cabinSegs.length ? Math.max(...cabinSegs.map(s => s.y2)) : Y_BODY_BOTTOM;
  const portholeCount = Math.min(7, Math.max(3, Math.round((cabinY2 - cabinY1) / 30)));
  const portholes = Array.from({length: portholeCount}, (_, i) =>
    cabinY1 + ((i + 0.5) / portholeCount) * (cabinY2 - cabinY1));
  return {first, last, frames, majorSet, segments, cockpitSeg, floorSeg, aftSeg, portholes, frameY};
}

/** Vertical nose-up CAD fuselage blueprint mounted in the left rail. @param {object} props */
export function AircraftBlueprint({target, current, project, onSelectNode, onHoverPart, stale}) {
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const workflow = project.workflow;
  const layout = useMemo(() => project.aircraft?.segments?.length > 0 ? deriveAircraftLayout(project.aircraft) : null, [project.aircraft]);
  const active = useMemo(() => layout && target ? resolveTarget(target, current, workflow) : null, [layout, target, current, workflow]);
  if (!layout) return <section className="cad-blueprint cad-blueprint-rail" data-testid="aircraft-blueprint">
    <p className="m-auto p-4 text-sm" role="status">暂无舱段数据</p>
  </section>;
  const isOn = part => !!active?.parts.has(part);
  const watts = active ? active.watts : current?.total_w;
  const equipmentEnabled = workflow.nodes.find(node => node.type === "loads.equipment")?.enabled ?? false;

  /** Bind mouse, click, and keyboard interactions for one CAD subsystem. @param {string} part */
  function partEvents(part) {
    const match = nodeForBlueprintPart(part, workflow);
    const meta = PART_META[part] || {title: part};
    const hover = () => onHoverPart({source: "blueprint", part, ...match});
    const choose = () => { if (match) onSelectNode(match.nodeId, match.port, part); };
    return {
      role: "button", tabIndex: match ? 0 : -1, "aria-label": meta.title, "aria-disabled": !match,
      onMouseEnter: hover, onMouseLeave: () => onHoverPart(null),
      onFocus: hover, onBlur: () => onHoverPart(null), onClick: choose,
      onKeyDown: event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(); }
      },
    };
  }

  const hullL = CX - HULL_HALF;
  const hullR = CX + HULL_HALF;
  const noseTipY = 16;
  const tailTipY = 418;
  const wingLeadY = Y_BODY_TOP + (Y_BODY_BOTTOM - Y_BODY_TOP) * 0.36;
  const wingTrailY = Y_BODY_TOP + (Y_BODY_BOTTOM - Y_BODY_TOP) * 0.62;
  const cockpitBottomY = layout.cockpitSeg?.y2 ?? Y_BODY_TOP + 90;
  const floorY1 = layout.floorSeg?.y1 ?? Y_BODY_TOP + 150;
  const floorY2 = layout.floorSeg?.y2 ?? Y_BODY_BOTTOM - 50;
  const aftY1 = layout.aftSeg?.y1 ?? Y_BODY_BOTTOM - 50;
  const aftY2 = layout.aftSeg?.y2 ?? Y_BODY_BOTTOM;

  return <section className={`cad-blueprint cad-blueprint-rail ${collapsed ? "is-collapsed" : ""}`}
    data-testid="aircraft-blueprint"
    data-cad-expanded={expanded && !collapsed ? "true" : undefined}
    data-active-parts={active ? [...active.parts].join(",") : ""}
    data-active-frame={active?.frame ?? ""}
    aria-label="座舱结构蓝图">
    <header className="cad-bp-bar">
      <div className="cad-bp-readout" data-testid="cad-blueprint-readout">
        <span title={active?.title || "机头朝上 CAD 蓝图"}>{active?.title || "机身蓝图"}</span>
        {Number.isFinite(watts) && <strong>{stale && "上次 "}{watts > 0 ? "+" : ""}{formatValue(watts, 1)} W</strong>}
      </div>
      <div className="cad-bp-controls">
        {!collapsed && <Button variant="ghost" size="icon-xs" type="button" className="cad-bp-icon-btn"
          aria-label={expanded ? "还原蓝图高度" : "全高查看蓝图"} title={expanded ? "还原蓝图高度" : "全高查看蓝图"}
          onClick={() => setExpanded(v => !v)}>
          {expanded ? <Minimize2 size={13}/> : <Maximize2 size={13}/>}
        </Button>}
        <Button variant="ghost" size="icon-xs" type="button" className="cad-bp-icon-btn"
          data-testid="toggle-aircraft-blueprint"
          aria-label={collapsed ? "展开蓝图" : "收起蓝图"} title={collapsed ? "展开蓝图" : "收起蓝图"}
          aria-expanded={!collapsed} onClick={() => { onHoverPart(null); setCollapsed(v => !v); }}>
          {collapsed ? <ChevronDown size={13}/> : <ChevronUp size={13}/>}
        </Button>
      </div>
    </header>
    {!collapsed && <div className="cad-bp-viewport">
      <svg className={active ? "cad-bp-svg has-active" : "cad-bp-svg"} viewBox="0 0 224 434" role="group"
        aria-label={`${layout.first} 至 ${layout.last} 框机头朝上座舱俯视剖面 CAD`}>
        <defs>
          <pattern id="cad-ins-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" strokeWidth="0.85" strokeOpacity="0.48"/>
          </pattern>
          <pattern id="cad-floor-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="currentColor" strokeWidth="0.8" strokeOpacity="0.42"/>
          </pattern>
          <linearGradient id="cad-fuselage-fill" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.14"/>
            <stop offset="50%" stopColor="#0f344d" stopOpacity="0.06"/>
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.14"/>
          </linearGradient>
          <linearGradient id="cad-glass-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#bae6fd" stopOpacity="0.58"/>
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.18"/>
          </linearGradient>
        </defs>

        {/* Registration marks, nose-to-tail centerline & proportional aerodynamic planform */}
        <g className="cad-ref">
          <path d="M 8 8 H 16 M 8 8 V 16 M 216 8 H 208 M 216 8 V 16 M 8 426 H 16 M 8 426 V 418 M 216 426 H 208 M 216 426 V 418"
            className="cad-corner-mark"/>
          <line x1={CX} y1="6" x2={CX} y2="428" className="cad-centerline"/>
          {/* Swept CAD planform wings (proportional to pressurized fuselage body) */}
          <path d={`M ${hullL} ${wingLeadY} L 14 ${wingLeadY + 42} L 14 ${wingLeadY + 62} L ${hullL} ${wingTrailY}`}
            fill="#38bdf80b" strokeDasharray="4 2.5" strokeWidth="1"/>
          <path d={`M ${hullR} ${wingLeadY} L 210 ${wingLeadY + 42} L 210 ${wingLeadY + 62} L ${hullR} ${wingTrailY}`}
            fill="#38bdf80b" strokeDasharray="4 2.5" strokeWidth="1"/>
          {/* Compact nose radome directly capping the cockpit top */}
          <path d={`M ${hullL} ${Y_BODY_TOP + 34} C ${hullL} ${Y_BODY_TOP - 8} ${CX - 18} ${noseTipY + 4} ${CX} ${noseTipY} C ${CX + 18} ${noseTipY + 4} ${hullR} ${Y_BODY_TOP - 8} ${hullR} ${Y_BODY_TOP + 34}`}
            fill="url(#cad-fuselage-fill)" strokeWidth="1.35"/>
          <line x1={CX} y1={noseTipY - 7} x2={CX} y2={noseTipY} strokeWidth="1.15"/>
          {/* Aft fuselage cone & swept horizontal stabilizer */}
          <path d={`M ${hullL} ${Y_BODY_BOTTOM} C ${hullL + 2} ${Y_BODY_BOTTOM + 24} ${CX - 10} ${tailTipY - 12} ${CX} ${tailTipY} C ${CX + 10} ${tailTipY - 12} ${hullR - 2} ${Y_BODY_BOTTOM + 24} ${hullR} ${Y_BODY_BOTTOM}`}
            fill="#38bdf809" strokeWidth="1.25"/>
          <path d={`M ${CX - 11} ${tailTipY - 26} L 54 ${tailTipY - 6} L 54 ${tailTipY + 2} L ${CX - 5} ${tailTipY - 9}`}
            fill="#38bdf810" strokeWidth="1.05"/>
          <path d={`M ${CX + 11} ${tailTipY - 26} L 170 ${tailTipY - 6} L 170 ${tailTipY + 2} L ${CX + 5} ${tailTipY - 9}`}
            fill="#38bdf810" strokeWidth="1.05"/>
          {/* Subtle hull interior fill */}
          <rect x={hullL} y={Y_BODY_TOP} width={HULL_HALF * 2} height={Y_BODY_BOTTOM - Y_BODY_TOP}
            fill="url(#cad-fuselage-fill)" stroke="none"/>
        </g>

        {/* Pressurized cabin envelope highlight */}
        <g className={`cad-part cad-envelope ${isOn("envelope") ? "is-active" : ""}`} data-cad-part="envelope" {...partEvents("envelope")}>
          <rect x={hullL} y={Y_BODY_TOP} width={HULL_HALF * 2} height={Y_BODY_BOTTOM - Y_BODY_TOP} rx="6"/>
        </g>

        {/* Segments A..D along proportional vertical stations with right-side dimension labels */}
        {layout.segments.map(seg => {
          const midY = (seg.y1 + seg.y2) / 2;
          return <g key={seg.id} className={`cad-part cad-segment ${isOn("seg-" + seg.id) ? "is-active" : ""}`}
            data-cad-part={"seg-" + seg.id} {...partEvents("seg-" + seg.id)}>
            <rect x={hullL + 5} y={seg.y1 + 1} width={HULL_HALF * 2 - 10} height={Math.max(4, seg.y2 - seg.y1 - 2)} className="cad-seg-fill"/>
            <line x1={hullR + 10} y1={seg.y1 + 2} x2={hullR + 10} y2={seg.y2 - 2} className="cad-dim-line"/>
            <line x1={hullR + 6} y1={seg.y1} x2={hullR + 14} y2={seg.y1} className="cad-dim-tick"/>
            <line x1={hullR + 6} y1={seg.y2} x2={hullR + 14} y2={seg.y2} className="cad-dim-tick"/>
            <text x={hullR + 16} y={midY + 3.5} textAnchor="start" className="cad-seg-label">{seg.shortLabel}</text>
          </g>;
        })}

        {/* Port & starboard insulated net skin wall bands */}
        <g className={`cad-part cad-skin ${isOn("skin") ? "is-active" : ""}`} data-cad-part="skin" {...partEvents("skin")}>
          <rect x={hullL} y={Y_BODY_TOP} width="6.5" height={Y_BODY_BOTTOM - Y_BODY_TOP} className="cad-skin-band"/>
          <rect x={hullR - 6.5} y={Y_BODY_TOP} width="6.5" height={Y_BODY_BOTTOM - Y_BODY_TOP} className="cad-skin-band"/>
          <line x1={hullL} y1={Y_BODY_TOP} x2={hullL} y2={Y_BODY_BOTTOM} className="cad-skin-outer"/>
          <line x1={hullR} y1={Y_BODY_TOP} x2={hullR} y2={Y_BODY_BOTTOM} className="cad-skin-outer"/>
        </g>

        {/* Frame ribs across fuselage + left station ruler + longitudinal stringers */}
        <g className={`cad-part cad-ribs ${isOn("ribs") && !active?.frame ? "is-active" : ""}`} data-cad-part="ribs" {...partEvents("ribs")}>
          <line x1={CX - 18} y1={Y_BODY_TOP} x2={CX - 18} y2={Y_BODY_BOTTOM} className="cad-stringer"/>
          <line x1={CX + 18} y1={Y_BODY_TOP} x2={CX + 18} y2={Y_BODY_BOTTOM} className="cad-stringer"/>
          <line x1={hullL - 9} y1={Y_BODY_TOP} x2={hullL - 9} y2={Y_BODY_BOTTOM} className="cad-ruler-line"/>
          {layout.frames.map(number => {
            const y = layout.frameY(number);
            const major = layout.majorSet.has(number);
            const singleHit = active?.frame === number;
            return <g key={number} className={`cad-rib-item ${singleHit ? "is-frame-active" : ""}`} data-cad-frame={number}>
              <line x1={hullL + 1} y1={y} x2={hullR - 1} y2={y} className={major ? "cad-rib-major" : "cad-rib-minor"}/>
              <line x1={major ? hullL - 14 : hullL - 11} y1={y} x2={hullL - 7} y2={y} className={major ? "cad-rib-major" : "cad-rib-minor"}/>
              {major && !singleHit && <text x={hullL - 17} y={y + 3} textAnchor="end" className="cad-station-text">F{number}</text>}
              {singleHit && <>
                <circle cx={hullL} cy={y} r="3" className="cad-frame-dot"/>
                <rect x="6" y={y - 7.5} width="38" height="15" rx="3.5" className="cad-frame-tag"/>
                <text x="25" y={y + 3.2} textAnchor="middle" className="cad-frame-tag-text">Fr.{number}</text>
              </>}
            </g>;
          })}
        </g>

        {/* Double-cavity pressurized floor cutaway */}
        <g className={`cad-part cad-floor ${isOn("floor") ? "is-active" : ""}`} data-cad-part="floor" {...partEvents("floor")}>
          <rect x={hullL + 9} y={floorY1 + 2} width={HULL_HALF * 2 - 18} height={Math.max(10, floorY2 - floorY1 - 4)} rx="2" className="cad-floor-box"/>
          {Array.from({length: 6}, (_, i) => {
            const by = floorY1 + 8 + i * ((floorY2 - floorY1 - 16) / 5);
            return <line key={i} x1={hullL + 11} y1={by} x2={hullR - 11} y2={by} className="cad-floor-beam"/>;
          })}
        </g>

        {/* Forward & aft pressure bulkheads */}
        <g className={`cad-part cad-partition ${isOn("partition-b4") ? "is-active" : ""}`}
          data-cad-part="partition-b4" {...partEvents("partition-b4")}>
          <rect x={hullL} y={Y_BODY_TOP - 3.5} width={HULL_HALF * 2} height="7" rx="1.5" className="cad-bulkhead-solid"/>
          <rect x={hullL - 4} y={Y_BODY_TOP - 9} width={HULL_HALF * 2 + 8} height="18" fill="transparent"/>
        </g>
        <g className={`cad-part cad-partition ${isOn("partition-b26") ? "is-active" : ""}`}
          data-cad-part="partition-b26" {...partEvents("partition-b26")}>
          <path d={`M ${hullL} ${Y_BODY_BOTTOM - 2} L ${hullL} ${Y_BODY_BOTTOM + 5} Q ${CX} ${Y_BODY_BOTTOM + 18} ${hullR} ${Y_BODY_BOTTOM + 5} L ${hullR} ${Y_BODY_BOTTOM - 2} Z`}
            className="cad-bulkhead-cavity"/>
          <rect x={hullL - 4} y={Y_BODY_BOTTOM - 6} width={HULL_HALF * 2 + 8} height="24" fill="transparent"/>
        </g>

        {/* Cockpit glazing right at the forward nose of Segment A */}
        <g className={`cad-part cad-glazing ${isOn("glazing-cockpit") ? "is-active" : ""}`}
          data-cad-part="glazing-cockpit" {...partEvents("glazing-cockpit")}>
          <path d={`M ${CX - 22} ${Y_BODY_TOP + 12} Q ${CX - 12} ${Y_BODY_TOP + 3} ${CX - 2} ${Y_BODY_TOP + 3} L ${CX - 2} ${Y_BODY_TOP + 18} L ${CX - 25} ${Y_BODY_TOP + 24} Z`} className="cad-glass-pane"/>
          <path d={`M ${CX + 22} ${Y_BODY_TOP + 12} Q ${CX + 12} ${Y_BODY_TOP + 3} ${CX + 2} ${Y_BODY_TOP + 3} L ${CX + 2} ${Y_BODY_TOP + 18} L ${CX + 25} ${Y_BODY_TOP + 24} Z`} className="cad-glass-pane"/>
          <rect x={hullL + 4} y={Y_BODY_TOP + 27} width="6" height="16" rx="2.5" className="cad-glass-pane"/>
          <rect x={hullR - 10} y={Y_BODY_TOP + 27} width="6" height="16" rx="2.5" className="cad-glass-pane"/>
        </g>

        {/* Cabin side porthole windows */}
        <g className={`cad-part cad-glazing ${isOn("glazing-cabin") ? "is-active" : ""}`}
          data-cad-part="glazing-cabin" {...partEvents("glazing-cabin")}>
          {layout.portholes.map((py, idx) => <g key={idx}>
            <rect x={hullL + 2} y={py - 5} width="5.5" height="10" rx="2.5" className="cad-glass-pane"/>
            <rect x={hullR - 7.5} y={py - 5} width="5.5" height="10" rx="2.5" className="cad-glass-pane"/>
          </g>)}
        </g>

        {/* Personnel silhouettes inside cockpit & cabin */}
        <g className={`cad-part cad-personnel ${isOn("personnel") ? "is-active" : ""}`}
          data-cad-part="personnel" {...partEvents("personnel")}>
          {[
            [CX - 12, Y_BODY_TOP + 54], [CX + 12, Y_BODY_TOP + 54],
            [CX - 14, cockpitBottomY + 28], [CX + 14, cockpitBottomY + 28],
            [CX - 14, floorY1 + 26], [CX + 14, floorY1 + 26],
          ].map(([px, py], idx) => <g key={idx}>
            <circle cx={px} cy={py - 3} r="3" className="cad-person-head"/>
            <path d={`M ${px - 4.5} ${py + 5} C ${px - 4.5} ${py - 0.5} ${px + 4.5} ${py - 0.5} ${px + 4.5} ${py + 5}`} className="cad-person-body"/>
          </g>)}
        </g>

        {/* Aft avionics equipment bay */}
        <g className={`cad-part cad-equipment ${isOn("equipment") ? "is-active" : ""} ${equipmentEnabled ? "" : "is-muted-device"}`}
          data-cad-part="equipment" {...partEvents("equipment")}>
          <rect x={CX - 17} y={aftY1 + 6} width="34" height={Math.max(18, aftY2 - aftY1 - 12)} rx="2.5" className="cad-equip-box"/>
          {[0.3, 0.55, 0.8].map((frac, idx) => {
            const ry = aftY1 + 6 + Math.max(18, aftY2 - aftY1 - 12) * frac;
            return <g key={idx}>
              <line x1={CX - 12} y1={ry} x2={CX + 6} y2={ry} className="cad-equip-slot"/>
              <circle cx={CX + 11} cy={ry} r="1.3" className="cad-equip-led"/>
            </g>;
          })}
        </g>

        {/* Solar irradiance rays striking cockpit & cabin crown */}
        <g className={`cad-part cad-solar ${isOn("solar") ? "is-active" : ""}`} data-cad-part="solar" {...partEvents("solar")}>
          {[Y_BODY_TOP + 16, cockpitBottomY + 18, floorY1 + 24].map((sy, idx) => <g key={idx}>
            <line x1="16" y1={sy - 14} x2={hullL - 4} y2={sy} className="cad-solar-ray"/>
            <line x1="16" y1={sy - 14} x2={hullL - 4} y2={sy} stroke="transparent" strokeWidth="10"/>
            <path d={`M ${hullL - 10} ${sy - 1} L ${hullL - 3} ${sy + 1} L ${hullL - 6} ${sy - 6}`} className="cad-solar-head"/>
          </g>)}
        </g>
      </svg>
    </div>}
  </section>;
}
