import React, {useMemo, useState} from "react";
import {ChevronDown, ChevronUp} from "lucide-react";
import {formatValue} from "./values";
import {blueprintPartsForGroup, blueprintPartsForNode, moduleContributions, nodeForBlueprintPart} from "./pipelineModel";
import "./aircraft-blueprint.css";

const FRAME_START = 4;
const FRAME_END = 26;
const FRAME_X0 = 152;
const FRAME_STEP = 19.4;
/** Convert a physical frame number to a drawing station. @param {number} number */
const frameX = number => FRAME_X0 + (number - FRAME_START) * FRAME_STEP;

const SEGMENTS = [
  {id: "A", label: "A 驾驶舱", x1: frameX(4), x2: frameX(11)},
  {id: "B", label: "B 客舱前中", x1: frameX(11), x2: frameX(16)},
  {id: "C", label: "C 地板段", x1: frameX(16), x2: frameX(23)},
  {id: "D", label: "D 客舱后段", x1: frameX(23), x2: frameX(26)},
];

const CABIN_PORTHOLES = [12, 14, 16, 18, 20, 22].map(frame => frameX(frame) + FRAME_STEP * 0.5);
const FRAMES = Array.from({length: FRAME_END - FRAME_START + 1}, (_, i) => FRAME_START + i);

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
  const title = target.label || (node?.type === "partition.endwall" && !target.part ? "4 框前隔板与 26 框后隔板" : primary.title);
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

/** Link drawing picks back to the live workflow without assuming default node IDs. @param {object} props */
export function AircraftBlueprint({target, current, project, onSelectNode, onHoverPart, stale}) {
  const [collapsed, setCollapsed] = useState(false);
  const workflow = project.workflow;
  const active = useMemo(() => target ? resolveTarget(target, current, workflow) : null, [target, current, workflow]);
  const isOn = part => !!active?.parts.has(part);
  const watts = active ? active.watts : current?.total_w;
  const equipmentEnabled = workflow.nodes.find(node => node.type === "loads.equipment")?.enabled ?? false;

  /** Use the same target for pointer picks and keyboard activation. @param {string} part */
  function partEvents(part) {
    const match = nodeForBlueprintPart(part, workflow);
    const hover = () => onHoverPart({source: "blueprint", part, ...match});
    const choose = () => { if (match) onSelectNode(match.nodeId, match.port, part); };
    return {
      role: "button", tabIndex: match ? 0 : -1, "aria-label": PART_META[part].title, "aria-disabled": !match,
      onMouseEnter: hover, onMouseLeave: () => onHoverPart(null),
      onFocus: hover, onBlur: () => onHoverPart(null), onClick: choose,
      onKeyDown: event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(); }
      },
    };
  }

  const x4 = frameX(4);
  const x16 = frameX(16);
  const x23 = frameX(23);
  const x26 = frameX(26);

  return <section className={collapsed ? "cad-blueprint is-collapsed" : "cad-blueprint"} data-testid="aircraft-blueprint"
    data-active-parts={active ? [...active.parts].join(",") : ""} data-active-frame={active?.frame ?? ""}
    aria-label="座舱结构蓝图">
    <header className="cad-bp-bar">
      <strong className="cad-bp-title">座舱结构蓝图</strong>
      <div className="cad-bp-readout" data-testid="cad-blueprint-readout">
        <span>{active?.title || "整机热载荷"}</span>
        {Number.isFinite(watts) && <strong>{stale && "上次 "}{watts > 0 ? "+" : ""}{formatValue(watts, 1)} W</strong>}
      </div>
      <button type="button" className="cad-bp-toggle" data-testid="toggle-aircraft-blueprint"
        aria-expanded={!collapsed} onClick={() => { onHoverPart(null); setCollapsed(value => !value); }}>
        {collapsed ? <><ChevronDown size={13}/>展开</> : <><ChevronUp size={13}/>收起</>}
      </button>
    </header>
    {!collapsed && <div className="cad-bp-viewport">
      <svg className={active ? "cad-bp-svg has-active" : "cad-bp-svg"} viewBox="18 -8 790 162" role="group"
        aria-label="4 至 26 框增压座舱侧视剖面">
        <defs>
          <pattern id="cad-ins-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" strokeWidth="0.85" strokeOpacity="0.48"/>
          </pattern>
          <pattern id="cad-floor-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)">
            <line x1="0" y1="0" x2="0" y2="7" stroke="currentColor" strokeWidth="0.8" strokeOpacity="0.42"/>
          </pattern>
          <linearGradient id="cad-fuselage-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.11"/>
            <stop offset="50%" stopColor="#0f344d" stopOpacity="0.06"/>
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.09"/>
          </linearGradient>
          <linearGradient id="cad-glass-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#bae6fd" stopOpacity="0.48"/>
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.16"/>
          </linearGradient>
          <marker id="cad-dim-arrow-start" viewBox="0 0 8 8" refX="1" refY="4" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M 7 1 L 1 4 L 7 7 Z" fill="#67b8d6"/>
          </marker>
          <marker id="cad-dim-arrow-end" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M 1 1 L 7 4 L 1 7 Z" fill="#67b8d6"/>
          </marker>
        </defs>

        {/* Technical drawing frame registration ticks & datum axis */}
        <g className="cad-ref">
          <path d="M 24 2 L 32 2 M 24 2 L 24 10 M 802 2 L 794 2 M 802 2 L 802 10 M 24 146 L 32 146 M 24 146 L 24 138 M 802 146 L 794 146 M 802 146 L 802 138"
            className="cad-corner-mark"/>
          <line x1="26" y1="74" x2="800" y2="74" className="cad-centerline"/>
          {/* Subtle pressurized body fill */}
          <path d={`M ${x4} 38 L ${x26} 38 Q ${x26 + 15} 74 ${x26} 109 L ${x4} 109 Z`} fill="url(#cad-fuselage-fill)" stroke="none"/>
          {/* Nose radome, pitot tip, weather radar bulkhead & forward landing gear bay */}
          <path d={`M ${x4} 38 C 122 38 96 47 72 60 C 56 68 44 74 44 78 C 44 83 56 91 78 99 C 102 106 126 109 ${x4} 109`}
            fill="none" strokeWidth="1.35"/>
          <line x1="34" y1="77" x2="44" y2="77" strokeWidth="1.15"/>
          <path d="M 88 53 Q 95 74 88 102" fill="none" strokeDasharray="3 2.5" strokeWidth="0.85"/>
          <path d="M 102 99 L 146 99 L 146 108" fill="none" strokeDasharray="2.5 2" strokeWidth="0.8"/>
          <circle cx="116" cy="109" r="3.2" fill="none" strokeDasharray="2 1.5" strokeWidth="0.75"/>
          {/* Dorsal spine & aft fuselage cone + swept T-tail empennage */}
          <path d={`M ${x26} 38 C 626 38 672 44 714 54 L 748 11 L 780 11 L 763 59 L 789 67 L 789 74 L 750 81 C 696 95 638 107 ${x26} 109`}
            fill="none" strokeWidth="1.3"/>
          {/* T-tail horizontal stabilizer & rudder hinge line */}
          <path d="M 730 11 L 792 11 L 790 15 L 734 15 Z" fill="#38bdf818" strokeWidth="1.2"/>
          <line x1="762" y1="15" x2="749" y2="56" strokeDasharray="3 2.5" strokeWidth="0.8"/>
          <line x1="714" y1="54" x2="660" y2="45" strokeWidth="0.85" strokeOpacity="0.75"/>
          {/* Aft engine nacelle ghost with intake & exhaust */}
          <path d="M 602 44 L 672 44 C 682 44 686 49 686 55 C 686 61 682 66 672 66 L 602 66 C 594 66 592 61 592 55 C 592 49 594 44 602 44 Z"
            fill="#0e314844" strokeDasharray="4 2.5" strokeWidth="0.95"/>
          <line x1="604" y1="45" x2="604" y2="65" strokeWidth="0.9"/>
          <path d="M 685 48 L 697 50 L 697 60 L 685 62" fill="none" strokeWidth="0.9"/>
          {/* Wing-box aerodynamic belly fairing & wing chord trace */}
          <path d="M 318 109 C 344 122 396 126 482 125 C 516 123 536 116 546 109" fill="#38bdf80c" strokeDasharray="4 2.5" strokeWidth="1"/>
          <path d="M 368 111 L 474 114 L 468 121 L 362 118 Z" fill="none" strokeWidth="0.75" strokeOpacity="0.65"/>
          {/* Upper overhead cabin luggage/duct line */}
          <line x1={frameX(11) + 4} y1="49" x2={x26 - 6} y2="49" strokeDasharray="6 3" strokeWidth="0.7" strokeOpacity="0.55"/>
        </g>

        {/* Pressurized fuselage envelope highlight */}
        <g className={`cad-part cad-envelope ${isOn("envelope") ? "is-active" : ""}`} data-cad-part="envelope" {...partEvents("envelope")}>
          <rect x={x4} y="38" width={x26 - x4} height="71" rx="7"/>
        </g>

        {/* Segments A / B / C / D with CAD dimension lines */}
        {SEGMENTS.map(seg => <g key={seg.id} className={`cad-part cad-segment ${isOn("seg-" + seg.id) ? "is-active" : ""}`}
          data-cad-part={"seg-" + seg.id} {...partEvents("seg-" + seg.id)}>
          <rect x={seg.x1} y="41" width={seg.x2 - seg.x1} height="65" className="cad-seg-fill"/>
          <line x1={seg.x1 + 2} y1="129" x2={seg.x2 - 2} y2="129" className="cad-dim-line"
            markerStart="url(#cad-dim-arrow-start)" markerEnd="url(#cad-dim-arrow-end)"/>
          <line x1={seg.x1} y1="115" x2={seg.x1} y2="134" className="cad-dim-tick"/>
          <line x1={seg.x2} y1="115" x2={seg.x2} y2="134" className="cad-dim-tick"/>
          <text x={(seg.x1 + seg.x2) / 2} y="143" textAnchor="middle" className="cad-seg-label">{seg.label}</text>
        </g>)}

        {/* Double-wall insulated net skin band (crown + belly cutaway) */}
        <g className={`cad-part cad-skin ${isOn("skin") ? "is-active" : ""}`} data-cad-part="skin" {...partEvents("skin")}>
          <path d={`M ${x4} 38 L ${x26} 38 L ${x26} 45.5 L ${x4} 45.5 Z`} className="cad-skin-band"/>
          <path d={`M ${x4} 101.5 L ${x26} 101.5 L ${x26} 109 L ${x4} 109 Z`} className="cad-skin-band"/>
          <line x1={x4} y1="38" x2={x26} y2="38" className="cad-skin-outer"/>
          <line x1={x4} y1="45.5" x2={x26} y2="45.5" className="cad-skin-inner"/>
          <line x1={x4} y1="101.5" x2={x26} y2="101.5" className="cad-skin-inner"/>
          <line x1={x4} y1="109" x2={x26} y2="109" className="cad-skin-outer"/>
        </g>

        {/* Frame ribs (Fr.4 to Fr.26), upper station ruler & 3 longitudinal stringers */}
        <g className={`cad-part cad-ribs ${isOn("ribs") && !active?.frame ? "is-active" : ""}`} data-cad-part="ribs" {...partEvents("ribs")}>
          <line x1={x4} y1="53" x2={x26} y2="53" className="cad-stringer"/>
          <line x1={x4} y1="74" x2={x26} y2="74" className="cad-stringer"/>
          <line x1={x4} y1="90" x2={x26} y2="90" className="cad-stringer"/>
          <line x1={x4} y1="33" x2={x26} y2="33" className="cad-ruler-line"/>
          {FRAMES.map(number => {
            const x = frameX(number);
            const major = [4, 11, 16, 23, 26].includes(number);
            const singleHit = active?.frame === number;
            return <g key={number} className={`cad-rib-item ${singleHit ? "is-frame-active" : ""}`} data-cad-frame={number}>
              <line x1={x} y1="39" x2={x} y2="108" className={major ? "cad-rib-major" : "cad-rib-minor"}/>
              <line x1={x} y1={major ? "29" : "31"} x2={x} y2="35" className={major ? "cad-rib-major" : "cad-rib-minor"}/>
              {major && <text x={x} y="25" textAnchor="middle" className="cad-station-text">Fr.{number}</text>}
              {singleHit && <>
                <circle cx={x} cy="39" r="3.2" className="cad-frame-dot"/>
                <rect x={x - 20} y="8" width="40" height="15" rx="3.5" className="cad-frame-tag"/>
                <text x={x} y="19" textAnchor="middle" className="cad-frame-tag-text">Fr.{number}</text>
              </>}
            </g>;
          })}
        </g>

        {/* Double-cavity pressurized floor (Segment C, Fr.16-23) with I-beam web truss */}
        <g className={`cad-part cad-floor ${isOn("floor") ? "is-active" : ""}`} data-cad-part="floor" {...partEvents("floor")}>
          <rect x={x16} y="92" width={x23 - x16} height="17" className="cad-floor-box"/>
          <line x1={x16} y1="92" x2={x23} y2="92" className="cad-floor-deck"/>
          <line x1={x16} y1="100.5" x2={x23} y2="100.5" className="cad-floor-mid"/>
          {Array.from({length: 11}, (_, i) => {
            const bx = x16 + 6 + i * ((x23 - x16 - 12) / 10);
            return <g key={i}>
              <line x1={bx} y1="92" x2={bx} y2="109" className="cad-floor-beam"/>
              <line x1={bx - 2.2} y1="94" x2={bx + 2.2} y2="94" className="cad-floor-flange"/>
              <line x1={bx - 2.2} y1="107" x2={bx + 2.2} y2="107" className="cad-floor-flange"/>
            </g>;
          })}
        </g>

        {/* Endwalls: 4-frame machined bulkhead + 26-frame domed rear pressure cavity bulkhead */}
        <g className={`cad-part cad-partition ${isOn("partition-b4") ? "is-active" : ""}`}
          data-cad-part="partition-b4" {...partEvents("partition-b4")}>
          <rect x={x4 - 3.5} y="39" width="7" height="70" rx="1.5" className="cad-bulkhead-solid"/>
          <line x1={x4} y1="43" x2={x4} y2="105" strokeDasharray="3 2" className="cad-bulkhead-mid"/>
          <rect x={x4 - 8} y="38" width="16" height="78" fill="transparent"/>
        </g>
        <g className={`cad-part cad-partition ${isOn("partition-b26") ? "is-active" : ""}`}
          data-cad-part="partition-b26" {...partEvents("partition-b26")}>
          <path d={`M ${x26 - 2} 39 L ${x26 + 7} 39 Q ${x26 + 19} 74 ${x26 + 7} 109 L ${x26 - 2} 109 Z`}
            className="cad-bulkhead-cavity"/>
          <path d={`M ${x26 + 2.5} 41 Q ${x26 + 12} 74 ${x26 + 2.5} 107`} fill="none" strokeDasharray="3 2" className="cad-bulkhead-mid"/>
          <rect x={x26 - 5} y="38" width="24" height="74" fill="transparent"/>
        </g>

        {/* Cockpit glazing: stepped 3-pane windshield + side DV window + glare shield */}
        <g className={`cad-part cad-glazing ${isOn("glazing-cockpit") ? "is-active" : ""}`}
          data-cad-part="glazing-cockpit" {...partEvents("glazing-cockpit")}>
          <path d="M 112 56 L 148 41.5 L 166 41.5 L 158 63 L 109 63 Z" className="cad-glass-pane"/>
          <line x1="128" y1="50" x2="122" y2="62" className="cad-glass-glint"/>
          <path d="M 169 44 L 194 44 L 194 63 L 162 63 Z" className="cad-glass-pane"/>
          <rect x="199" y="47.5" width="23" height="15" rx="3" className="cad-glass-pane"/>
          <path d="M 110 65 L 166 65 L 172 72" fill="none" className="cad-cockpit-console"/>
        </g>

        {/* Cabin glazing: 6 recessed double-pane oval porthole windows */}
        <g className={`cad-part cad-glazing ${isOn("glazing-cabin") ? "is-active" : ""}`}
          data-cad-part="glazing-cabin" {...partEvents("glazing-cabin")}>
          {CABIN_PORTHOLES.map((cx, idx) => <g key={idx}>
            <rect x={cx - 6.5} y="53.5" width="13" height="17" rx="6.5" className="cad-glass-pane"/>
            <rect x={cx - 4.2} y="56" width="8.4" height="12" rx="4.2" className="cad-glass-inner"/>
          </g>)}
        </g>

        {/* Personnel silhouettes (cockpit crew seats + cabin seats + rising thermal wisps) */}
        <g className={`cad-part cad-personnel ${isOn("personnel") ? "is-active" : ""}`}
          data-cad-part="personnel" {...partEvents("personnel")}>
          {[182, 212, 304, 344, 412, 456].map((cx, idx) => <g key={idx}>
            <path d={`M ${cx - 6.5} 72 L ${cx - 6.5} 87 L ${cx + 5.5} 87`} fill="none" className="cad-seat-frame"/>
            <circle cx={cx} cy="69" r="3.2" className="cad-person-head"/>
            <path d={`M ${cx - 4.5} 86 C ${cx - 4.5} 76.5 ${cx + 4.5} 76.5 ${cx + 4.5} 86`} className="cad-person-body"/>
            <path d={`M ${cx} 61.5 C ${cx - 1.5} 58 ${cx + 1.5} 56.5 ${cx} 53.5 M ${cx - 2.2} 56 L ${cx} 53.2 L ${cx + 2.2} 56`}
              className="cad-thermal-arrow"/>
          </g>)}
        </g>

        {/* Aft avionics equipment bay */}
        <g className={`cad-part cad-equipment ${isOn("equipment") ? "is-active" : ""} ${equipmentEnabled ? "" : "is-muted-device"}`}
          data-cad-part="equipment" {...partEvents("equipment")}>
          <rect x={x23 + 6} y="71" width={x26 - x23 - 14} height="26" rx="2.5" className="cad-equip-box"/>
          {[77, 83, 89].map((y, idx) => <g key={idx}>
            <line x1={x23 + 11} y1={y} x2={x26 - 16} y2={y} className="cad-equip-slot"/>
            <circle cx={x26 - 12} cy={y} r="1.2" className="cad-equip-led"/>
          </g>)}
        </g>

        {/* Solar irradiance rays */}
        <g className={`cad-part cad-solar ${isOn("solar") ? "is-active" : ""}`} data-cad-part="solar" {...partEvents("solar")}>
          {[102, 128, 174, 344, 424, 480].map((x, idx) => <g key={idx}>
            <line x1={x - 19} y1="6" x2={x + 8} y2="33" className="cad-solar-ray"/>
            <line x1={x - 19} y1="6" x2={x + 8} y2="33" stroke="transparent" strokeWidth="12"/>
            <path d={`M ${x + 3} 32 L ${x + 9} 34 L ${x + 7} 28`} className="cad-solar-head"/>
          </g>)}
        </g>
      </svg>
    </div>}
  </section>;
}
