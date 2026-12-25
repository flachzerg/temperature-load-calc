import React, {useId, useMemo, useState} from "react";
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

const CY = 68;
const HULL_HALF = 23;
const X_BODY_LEFT = 62;
const X_BODY_RIGHT = 310;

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

/** Compute horizontal Boeing ACAP / ISO 128-2 nose-left stations dynamically from segment & frame data. @param {object} aircraft */
function deriveAircraftLayout(aircraft) {
  const rawSegments = aircraft.segments;
  const first = Number(aircraft?.frame_range?.first ?? rawSegments[0]?.frame_range?.[0] ?? 4);
  const last = Number(aircraft?.frame_range?.last ?? rawSegments.at(-1)?.frame_range?.[1] ?? 26);
  const span = Math.max(1, last - first);
  const frameX = num => X_BODY_LEFT + ((num - first) / span) * (X_BODY_RIGHT - X_BODY_LEFT);
  const frames = Array.from({length: span + 1}, (_, i) => first + i);
  const majorSet = new Set([first, last]);
  const segments = rawSegments.map(seg => {
    const [f1, f2] = seg.frame_range || [first, last];
    majorSet.add(f1);
    majorSet.add(f2);
    const shortName = seg.name ? `${seg.id}` : seg.id;
    return {
      ...seg,
      f1,
      f2,
      x1: frameX(f1),
      x2: frameX(f2),
      shortLabel: shortName,
    };
  });
  const cockpitSeg = segments.find(s => s.aggregate === "cockpit") || segments[0];
  const floorSeg = segments.find(s => s.has_airtight_floor) || segments[Math.min(2, segments.length - 1)];
  const aftSeg = segments.at(-1);
  const cabinSegs = segments.filter(s => s !== cockpitSeg);
  const cabinX1 = cabinSegs.length ? Math.min(...cabinSegs.map(s => s.x1)) : cockpitSeg.x2;
  const cabinX2 = cabinSegs.length ? Math.max(...cabinSegs.map(s => s.x2)) : X_BODY_RIGHT;
  const portholeCount = Math.min(8, Math.max(4, Math.round((cabinX2 - cabinX1) / 26)));
  const portholes = Array.from({length: portholeCount}, (_, i) =>
    cabinX1 + ((i + 0.5) / portholeCount) * (cabinX2 - cabinX1));
  return {first, last, frames, majorSet, segments, cockpitSeg, floorSeg, aftSeg, portholes, frameX};
}

/** Horizontal ISO 128-2 nose-left interactive CAD fuselage blueprint mounted inside the active L2 card. @param {object} props */
export function AircraftBlueprint({target, current, project, onSelectNode, onHoverPart, stale}) {
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const svgIds = useId().replace(/:/g, "");
  const insHatchId = `cad-ins-${svgIds}`;
  const floorHatchId = `cad-floor-${svgIds}`;
  const glassGradId = `cad-glass-${svgIds}`;
  const workflow = project.workflow;
  const container = project.aircraft || project.model;
  const layout = useMemo(() => container?.segments?.length > 0 ? deriveAircraftLayout(container) : null, [container]);
  const active = useMemo(() => layout && target ? resolveTarget(target, current, workflow) : null, [layout, target, current, workflow]);
  if (!layout) return <section className="cad-blueprint cad-blueprint-rail" data-testid="aircraft-blueprint">
    <p className="m-auto p-3 text-xs" role="status">暂无舱段数据</p>
  </section>;
  const isOn = part => !!active?.parts.has(part);
  const watts = active ? active.watts : current?.total_w;
  const equipmentEnabled = workflow.nodes.some(node => node.type === "loads.equipment" && node.enabled !== false);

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

  const hullT = CY - HULL_HALF;
  const hullB = CY + HULL_HALF;
  const noseTipX = 16;
  const tailTipX = 368;
  const cockpitEndX = layout.cockpitSeg?.x2 ?? X_BODY_LEFT + 70;
  const floorX1 = layout.floorSeg?.x1 ?? X_BODY_LEFT + 130;
  const floorX2 = layout.floorSeg?.x2 ?? X_BODY_RIGHT - 42;
  const aftX1 = layout.aftSeg?.x1 ?? X_BODY_RIGHT - 42;
  const aftX2 = layout.aftSeg?.x2 ?? X_BODY_RIGHT;

  return <section className={`cad-blueprint cad-blueprint-rail cad-blueprint-horizontal ${collapsed ? "is-collapsed" : ""}`}
    data-testid="aircraft-blueprint"
    data-cad-expanded={expanded && !collapsed ? "true" : undefined}
    data-active-parts={active ? [...active.parts].join(",") : ""}
    data-active-frame={active?.frame ?? ""}
    aria-label="座舱结构蓝图">
    <header className="cad-bp-bar">
      <div className="cad-bp-readout" data-testid="cad-blueprint-readout">
        <span title={active?.title || "机身纵剖 CAD 蓝图"}>{active?.title || `Fr.${layout.first}-${layout.last}`}</span>
        {Number.isFinite(watts) && <strong>{stale && "上次 "}{watts > 0 ? "+" : ""}{formatValue(watts, 1)} W</strong>}
      </div>
      <div className="cad-bp-controls">
        {!collapsed && <Button variant="ghost" size="icon-xs" type="button" className="cad-bp-icon-btn"
          aria-label={expanded ? "还原蓝图高度" : "展开查看蓝图"} title={expanded ? "还原蓝图高度" : "展开查看蓝图"}
          onClick={() => setExpanded(v => !v)}>
          {expanded ? <Minimize2 size={12}/> : <Maximize2 size={12}/>}
        </Button>}
        <Button variant="ghost" size="icon-xs" type="button" className="cad-bp-icon-btn"
          data-testid="toggle-aircraft-blueprint"
          aria-label={collapsed ? "展开蓝图" : "收起蓝图"} title={collapsed ? "展开蓝图" : "收起蓝图"}
          aria-expanded={!collapsed} onClick={() => { onHoverPart(null); setCollapsed(v => !v); }}>
          {collapsed ? <ChevronDown size={12}/> : <ChevronUp size={12}/>}
        </Button>
      </div>
    </header>
    {!collapsed && <div className="cad-bp-viewport">
      <svg className={active ? "cad-bp-svg has-active" : "cad-bp-svg"} viewBox="0 0 384 134" role="group"
        aria-label={`${layout.first} 至 ${layout.last} 框水平纵剖 CAD 蓝图`}>
        <defs>
          <pattern id={insHatchId} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" strokeWidth="0.75" strokeOpacity="0.34"/>
          </pattern>
          <pattern id={floorHatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="currentColor" strokeWidth="0.7" strokeOpacity="0.3"/>
          </pattern>
          <linearGradient id={glassGradId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#e2f2fb" stopOpacity="0.45"/>
            <stop offset="100%" stopColor="#7dd3fc" stopOpacity="0.16"/>
          </linearGradient>
        </defs>

        {/* ISO 128-2 reference centerline, super-ellipse nose, upswept tailcone & swept vertical fin */}
        <g className="cad-ref">
          <line x1="8" y1={CY} x2="376" y2={CY} className="cad-centerline" vectorEffect="non-scaling-stroke"/>
          {/* Subtle dashed wing root projection */}
          <path d={`M ${X_BODY_LEFT + 76} ${hullB} L ${X_BODY_LEFT + 112} ${hullB + 16} H ${X_BODY_LEFT + 168} L ${X_BODY_LEFT + 152} ${hullB}`}
            fill="none" stroke="#64748b" strokeWidth="0.85" strokeDasharray="4 3" vectorEffect="non-scaling-stroke"/>
          {/* Nose radome */}
          <path d={`M ${X_BODY_LEFT + 14} ${hullT} C ${X_BODY_LEFT - 18} ${hullT} ${noseTipX + 6} ${CY - 12} ${noseTipX} ${CY} C ${noseTipX + 6} ${CY + 14} ${X_BODY_LEFT - 14} ${hullB} ${X_BODY_LEFT + 14} ${hullB}`}
            fill="#e6edf308" stroke="#e6edf3" strokeWidth="1.65" vectorEffect="non-scaling-stroke"/>
          {/* Aft tailcone & swept fin */}
          <path d={`M ${X_BODY_RIGHT} ${hullT} L ${X_BODY_RIGHT + 14} ${hullT} L ${tailTipX - 10} 14 L ${tailTipX} 14 L ${tailTipX - 18} ${hullT + 6} L ${tailTipX} ${CY - 2} L ${X_BODY_RIGHT + 26} ${hullB - 2} L ${X_BODY_RIGHT} ${hullB}`}
            fill="#e6edf308" stroke="#e6edf3" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>
          {/* Subtle hull constant section */}
          <rect x={X_BODY_LEFT} y={hullT} width={X_BODY_RIGHT - X_BODY_LEFT} height={HULL_HALF * 2}
            fill="#94a3b80a" stroke="none"/>
        </g>

        {/* Pressurized cabin envelope */}
        <g className={`cad-part cad-envelope ${isOn("envelope") ? "is-active" : ""}`} data-cad-part="envelope" {...partEvents("envelope")}>
          <rect x={X_BODY_LEFT} y={hullT} width={X_BODY_RIGHT - X_BODY_LEFT} height={HULL_HALF * 2} rx="2"/>
        </g>

        {/* Segments A..D along horizontal station axis with top dimension labels */}
        {layout.segments.map(seg => {
          const midX = (seg.x1 + seg.x2) / 2;
          return <g key={seg.id} className={`cad-part cad-segment ${isOn("seg-" + seg.id) ? "is-active" : ""}`}
            data-cad-part={"seg-" + seg.id} {...partEvents("seg-" + seg.id)}>
            <rect x={seg.x1 + 1} y={hullT + 4} width={Math.max(4, seg.x2 - seg.x1 - 2)} height={HULL_HALF * 2 - 8} className="cad-seg-fill"/>
            <line x1={seg.x1 + 2} y1={hullT - 10} x2={seg.x2 - 2} y2={hullT - 10} className="cad-dim-line"/>
            <line x1={seg.x1} y1={hullT - 13} x2={seg.x1} y2={hullT - 7} className="cad-dim-tick"/>
            <line x1={seg.x2} y1={hullT - 13} x2={seg.x2} y2={hullT - 7} className="cad-dim-tick"/>
            <text x={midX} y={hullT - 15} textAnchor="middle" className="cad-seg-label">{seg.shortLabel}</text>
          </g>;
        })}

        {/* Upper & lower insulated net skin wall bands */}
        <g className={`cad-part cad-skin ${isOn("skin") ? "is-active" : ""}`} data-cad-part="skin" {...partEvents("skin")}>
          <rect x={X_BODY_LEFT} y={hullT} width={X_BODY_RIGHT - X_BODY_LEFT} height="4.5" className="cad-skin-band" fill={`url(#${insHatchId})`}/>
          <rect x={X_BODY_LEFT} y={hullB - 4.5} width={X_BODY_RIGHT - X_BODY_LEFT} height="4.5" className="cad-skin-band" fill={`url(#${insHatchId})`}/>
          <line x1={X_BODY_LEFT} y1={hullT} x2={X_BODY_RIGHT} y2={hullT} className="cad-skin-outer"/>
          <line x1={X_BODY_LEFT} y1={hullB} x2={X_BODY_RIGHT} y2={hullB} className="cad-skin-outer"/>
        </g>

        {/* Frame ribs & bottom FS station ruler */}
        <g className={`cad-part cad-ribs ${isOn("ribs") && !active?.frame ? "is-active" : ""}`} data-cad-part="ribs" {...partEvents("ribs")}>
          <line x1={X_BODY_LEFT} y1={hullB + 10} x2={X_BODY_RIGHT} y2={hullB + 10} className="cad-ruler-line"/>
          {layout.frames.map(number => {
            const x = layout.frameX(number);
            const major = layout.majorSet.has(number);
            const singleHit = active?.frame === number;
            return <g key={number} className={`cad-rib-item ${singleHit ? "is-frame-active" : ""}`} data-cad-frame={number}>
              <line x1={x} y1={hullT + 1} x2={x} y2={hullB - 1} className={major ? "cad-rib-major" : "cad-rib-minor"}/>
              <line x1={x} y1={hullB + 7} x2={x} y2={major ? hullB + 14 : hullB + 11} className={major ? "cad-rib-major" : "cad-rib-minor"}/>
              {major && !singleHit && <text x={x} y={hullB + 24} textAnchor="middle" className="cad-station-text">F{number}</text>}
              {singleHit && <>
                <circle cx={x} cy={hullB} r="2.8" className="cad-frame-dot"/>
                <rect x={x - 18} y={hullB + 13} width="36" height="14" rx="3" className="cad-frame-tag"/>
                <text x={x} y={hullB + 23} textAnchor="middle" className="cad-frame-tag-text">Fr.{number}</text>
              </>}
            </g>;
          })}
        </g>

        {/* Double-cavity pressurized floor cutaway */}
        <g className={`cad-part cad-floor ${isOn("floor") ? "is-active" : ""}`} data-cad-part="floor" {...partEvents("floor")}>
          <rect x={floorX1 + 2} y={CY + 7} width={Math.max(12, floorX2 - floorX1 - 4)} height={HULL_HALF - 11} rx="1.5" className="cad-floor-box" fill={`url(#${floorHatchId})`}/>
          <line x1={floorX1 + 2} y1={CY + 7} x2={floorX2 - 2} y2={CY + 7} className="cad-floor-deck"/>
        </g>

        {/* Forward & aft pressure bulkheads (spherical aft dome per Boeing ACAP) */}
        <g className={`cad-part cad-partition ${isOn("partition-b4") ? "is-active" : ""}`}
          data-cad-part="partition-b4" {...partEvents("partition-b4")}>
          <rect x={X_BODY_LEFT - 2.5} y={hullT} width="5" height={HULL_HALF * 2} rx="1" className="cad-bulkhead-solid"/>
          <rect x={X_BODY_LEFT - 8} y={hullT - 4} width="16" height={HULL_HALF * 2 + 8} fill="transparent"/>
        </g>
        <g className={`cad-part cad-partition ${isOn("partition-b26") ? "is-active" : ""}`}
          data-cad-part="partition-b26" {...partEvents("partition-b26")}>
          <path d={`M ${X_BODY_RIGHT - 2} ${hullT} L ${X_BODY_RIGHT + 3} ${hullT} Q ${X_BODY_RIGHT + 14} ${CY} ${X_BODY_RIGHT + 3} ${hullB} L ${X_BODY_RIGHT - 2} ${hullB} Z`}
            className="cad-bulkhead-cavity" fill={`url(#${insHatchId})`}/>
          <rect x={X_BODY_RIGHT - 6} y={hullT - 4} width="22" height={HULL_HALF * 2 + 8} fill="transparent"/>
        </g>

        {/* Stepped cockpit windshield */}
        <g className={`cad-part cad-glazing ${isOn("glazing-cockpit") ? "is-active" : ""}`}
          data-cad-part="glazing-cockpit" {...partEvents("glazing-cockpit")}>
          <path d={`M ${X_BODY_LEFT - 12} ${CY - 2} L ${X_BODY_LEFT + 6} ${hullT + 5} H ${X_BODY_LEFT + 20} L ${X_BODY_LEFT + 14} ${CY - 2} Z`}
            className="cad-glass-pane" fill={`url(#${glassGradId})`}/>
        </g>

        {/* Proportional cabin porthole windows */}
        <g className={`cad-part cad-glazing ${isOn("glazing-cabin") ? "is-active" : ""}`}
          data-cad-part="glazing-cabin" {...partEvents("glazing-cabin")}>
          {layout.portholes.map((px, idx) => <rect key={idx} x={px - 3.5} y={CY - 8} width="7" height="10" rx="3" className="cad-glass-pane" fill={`url(#${glassGradId})`}/>)}
        </g>

        {/* Occupants */}
        <g className={`cad-part cad-personnel ${isOn("personnel") ? "is-active" : ""}`}
          data-cad-part="personnel" {...partEvents("personnel")}>
          {[X_BODY_LEFT + 28, cockpitEndX + 24, floorX1 + 22].map((px, idx) => <g key={idx}>
            <circle cx={px} cy={CY - 4} r="2.6" className="cad-person-head"/>
            <path d={`M ${px - 4} ${CY + 4} C ${px - 4} ${CY - 0.5} ${px + 4} ${CY - 0.5} ${px + 4} ${CY + 4}`} className="cad-person-body"/>
          </g>)}
        </g>

        {/* Aft avionics bay */}
        <g className={`cad-part cad-equipment ${isOn("equipment") ? "is-active" : ""} ${equipmentEnabled ? "" : "is-muted-device"}`}
          data-cad-part="equipment" {...partEvents("equipment")}>
          <rect x={aftX1 + 6} y={CY - 11} width={Math.max(16, aftX2 - aftX1 - 12)} height="22" rx="2" className="cad-equip-box"/>
          <circle cx={aftX2 - 11} cy={CY} r="1.6" className="cad-equip-led"/>
        </g>

        {/* Solar irradiance rays */}
        <g className={`cad-part cad-solar ${isOn("solar") ? "is-active" : ""}`} data-cad-part="solar" {...partEvents("solar")}>
          {[X_BODY_LEFT + 12, cockpitEndX + 20, floorX1 + 24].map((sx, idx) => <g key={idx}>
            <line x1={sx - 12} y1="8" x2={sx} y2={hullT - 3} className="cad-solar-ray"/>
            <line x1={sx - 12} y1="8" x2={sx} y2={hullT - 3} stroke="transparent" strokeWidth="9"/>
            <path d={`M ${sx - 5} ${hullT - 6} L ${sx} ${hullT - 2} L ${sx + 2} ${hullT - 8}`} className="cad-solar-head"/>
          </g>)}
        </g>
      </svg>
    </div>}
  </section>;
}
