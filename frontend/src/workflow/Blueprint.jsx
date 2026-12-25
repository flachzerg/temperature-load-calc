import "./blueprint.css";
import React, {useId} from "react";
import {cleanDisplayLabel} from "./MathSymbol";
import {AppTooltip} from "../workbench/ui/AppTooltip";

/** Map signed, into-cabin-positive heat to the drawing palette. @param {number|null} heat */
function flowTone(heat) {
  return heat > 0 ? "in" : heat < 0 ? "out" : "neutral";
}

/** Draw along the local positive axis, reversing only the heat path for a loss. @param {object} props */
function HeatPath({heat, x, y, length, angle = 0, muted = false}) {
  const tone = flowTone(heat);
  const tip = length < 40 ? 3 : 5;
  return <g className={muted ? "bp-flow bp-omitted" : "bp-flow"} data-flow={tone}
    transform={`translate(${x} ${y}) rotate(${angle}) translate(${heat < 0 ? length : 0} 0) scale(${heat < 0 ? -1 : 1} 1)`}>
    <path d={`M0 0H${length}`}/>
    {!muted && tone !== "neutral" && <path d={`M${length - tip} ${-tip}l${tip} ${tip} -${tip} ${tip}`}/>}
  </g>;
}

/** Draw one structural section or schematic, leaving room for a single heat path. @param {object} props */
function MiniDrawing({type, heat}) {
  switch (type) {
    case "structure.skin_band":
    case "parametric.wall":
    case "bay.wall":
      return <>
        <path className="bp-metal" d="M7 4h3v24H7zM32 4h3v24h-3z"/>
        <path d="M10 5h13v22H10M10 12l7-7m-7 14L23 6M10 26l13-13m-7 14 7-7"/>
        <HeatPath heat={heat} x={4} y={16} length={36}/>
      </>;
    case "geometry.frame_stringer":
    case "structure.fin_region":
      return <>
        <path className="bp-metal" d="M5 5h34v4H24v15h-4V9H5z"/>
        <path d="M6 27h32M9 12h8v12H9m26-12h-8v12h8M11 12l-2 2m8-2-8 8m8-2-6 6"/>
        <HeatPath heat={heat} x={32} y={4} length={24} angle={90}/>
      </>;
    case "floor.solve":
    case "parametric.floor_bulkhead":
    case "floor.boundary":
    case "floor.fin_geometry":
    case "branch.floor_gate":
      return <>
        <path className="bp-metal" d="M4 5h36v3H4zM4 16h36v2H4zM4 26h36v2H4z"/>
        <path d="M6 8v18M38 8v18M12 8v6h5V8m-7 6h9M9 23q4-6 8 0t8 0"/>
        <HeatPath heat={heat} x={31} y={28} length={24} angle={-90}/>
      </>;
    case "glazing.solve":
    case "parametric.glazing_solar":
    case "glazing.inventory":
      return <>
        <path className="bp-glass" d="M18 4h3l-4 24h-3zM27 4h3l-4 24h-3z"/>
        <path d="M4 5l31 16m-4 0h4l-2-4M4 11l9 5m-4 0h4l-2-4M29 10l9-4"/>
        <HeatPath heat={heat} x={7} y={24} length={32}/>
      </>;
    case "partition.endwall":
      return <>
        <path className="bp-metal" d="M10 5h4v22h-4zM29 5h4v22h-4z"/>
        <path d="M6 5h31M6 27h31M14 6l7 5 8-5M14 26l7-5 8 5M18 3v26" strokeDasharray="3 2"/>
        <HeatPath heat={heat} x={4} y={16} length={36}/>
      </>;
    case "environment.skin_solar":
    case "parametric.boundary":
    case "bay.scenario":
      return <>
        <circle cx="30" cy="9" r="4"/>
        <path d="M30 2v1m-7 6h1m12 0h2m-8 6v2m-5-13 1 1m8 8 1 1m0-10-1 1m-8 8-1 1M4 9h14l-3-3m3 3-3 3M4 15h9M4 21q13-4 36 0M4 24q13-4 36 0"/>
        <HeatPath heat={heat} x={21} y={12} length={16} angle={90}/>
      </>;
    case "geometry.layout":
    case "parametric.geometry":
    case "surface.inventory":
    case "surface.net_area":
    case "structure.band_map":
      return <>
        <path className="bp-glass" d="M3 16Q9 8 15 8H30L41 13V17L30 21H13Q3 20 3 16Z"/>
        <path d="M13 8v13M21 8v13M30 8v13M5 14h34M7 12h5"/>
        <HeatPath heat={heat} x={9} y={26} length={26}/>
      </>;
    default:
      return <>
        <MiniSymbol type={type}/>
        <HeatPath heat={heat} x={29} y={16} length={11}/>
      </>;
  }
}

/** Use circuit symbols for sources, transformations, collectors and unknown plugins. @param {object} props */
function MiniSymbol({type}) {
  switch (type) {
    case "loads.personnel":
      return <><circle cx="15" cy="9" r="4"/><path d="M6 26v-4a9 7 0 0 1 18 0v4zM23 7q5 3 0 6m2-9q7 6 0 12"/></>;
    case "loads.equipment":
    case "bay.power":
      return <path d="M7 6h19v20H7zM12 3v3m5-3v3m5-3v3M12 26v3m5-3v3m5-3v3M18 9l-6 8h5l-2 6 7-9h-6z"/>;
    case "loads.structure":
    case "loads.total_balance":
    case "parametric.balance":
    case "thermal.parametric":
    case "bay.balance":
      return <><path d="M4 6h6l7 10-7 10H4M4 16h13m10 0h2"/><circle cx="22" cy="16" r="5"/><path d="M19 16h6m-3-3v6"/></>;
    case "loads.ua":
      return <path d="M5 23a11 11 0 1 1 22 0H5zM16 19l6-8m-6-3v3m-8 1 2 2m-4 4h3m14 0h3"/>;
    case "scenario.resolve":
      return <path d="M5 8h5m5 0h11M5 16h13m5 0h3M5 24h8m5 0h8M10 5h5v6h-5zM18 13h5v6h-5zM13 21h5v6h-5z"/>;
    case "boundary.materials":
      return <path d="M4 11l12-6 12 6-12 6zM4 16l12 6 12-6M4 21l12 6 12-6"/>;
    case "custom.heat_source":
      return <><circle cx="16" cy="16" r="11"/><path d="M11 21c5-5-4-5 1-10m4 10c5-5-4-5 1-10m4 10c5-5-4-5 1-10"/></>;
    case "transform.temperature_bias":
      return <path d="M4 16h5l9-11 10 11-10 11-9-11m5 0h8m-4-4v8"/>;
    case "transform.heat_scale":
    case "custom.scale_factor":
      return <path d="M4 16h5l9-11 10 11-10 11-9-11m6-3 6 6m0-6-6 6"/>;
    default:
      return <path d="M4 16h5M9 6h18v20H9zM12 20q3-12 6-4t6-4M27 16h2"/>;
  }
}

/** Render a fixed-size, non-interactive card drawing. @param {{node:object, heatW?:number|null}} props */
export function BlueprintMini({node, heatW}) {
  return <svg className="blueprint-mini" viewBox="0 0 44 32" width="44" height="32" aria-hidden="true">
    <MiniDrawing type={node?.type} heat={heatW}/>
  </svg>;
}

/** Keep the displayed unit and precision independent of the solver. @param {number} value @param {number} digits */
function number(value, digits = 2) {
  if (!Number.isFinite(value)) return "—";
  if (value && Math.abs(value) < 10 ** -digits) return value.toExponential(1);
  return String(Number(value.toFixed(digits)));
}

/** Convert a reported length for the drawing dimensions. @param {number} metres */
function mm(metres) {
  return Number.isFinite(metres) ? number(metres * 1000) + " mm" : "—";
}

/** Share the heat sign convention between path and label. @param {object} props */
function Watts({heat, x, y, label}) {
  return <text x={x} y={y} textAnchor="end" className="bp-watts" data-flow={flowTone(heat)}>
    {label} {heat > 0 ? "+" : ""}{number(heat)} W
  </text>;
}

/** Scale all measured lengths on one axis, including nominal overhang beyond the lining. @param {object} props */
function SkinSection({section: s}) {
  const hatch = useId();
  const {nominal_thickness_m: nominal, effective_thickness_m: effective, clearance_m: clearance, gap_m: gap} = s;
  const scale = 174 / (Math.max(nominal, effective + gap, clearance) || 1);
  const lining = 113 + (effective + gap) * scale;
  const extent = 113 + clearance * scale;
  return <>
    <defs><pattern id={hatch} width="7" height="7" patternUnits="userSpaceOnUse">
      <rect width="7" height="7" fill="#cfe5e1" stroke="none"/>
      <path d="M0 7L7 0" stroke="#76a8a4" strokeWidth=".8"/>
    </pattern></defs>
    <text x="10" y="16">名义 {mm(nominal)}</text>
    <text x="200" y="16" textAnchor="middle">隔热棉有效 {mm(effective)}</text>
    <text x="390" y="16" textAnchor="end">气隙 {mm(gap)}</text>
    <rect x="105" y="30" width="8" height="50" className="bp-metal"/>
    <rect x="113" y="30" width={effective * scale} height="50" fill={`url(#${hatch})`}/>
    <rect x={113 + effective * scale} y="30" width={gap * scale} height="50" className="bp-glass"/>
    <rect x={lining} y="30" width="7" height="50" className="bp-metal"/>
    <rect x="113" y="24" width={nominal * scale} height="62" className="bp-nominal"/>
    <path className="bp-dim" d={`M113 89v8m0-4H${extent}m0-4v8M81 20l11 4h21`}/>
    <text x="10" y="46">外蒙皮 T skin</text>
    <text x="10" y="65" className="bp-value">{number(s.skin_temperature_c)} °C</text>
    <text x="390" y="46" textAnchor="end">内衬 T cabin</text>
    <text x="390" y="65" textAnchor="end" className="bp-value">{number(s.cabin_temperature_c)} °C</text>
    <HeatPath heat={s.heat_w} x={97} y={55} length={206}/>
    <text x="10" y="110">净空 {mm(clearance)}</text>
    <Watts x={390} y={110} label="分带热流" heat={s.heat_w}/>
  </>;
}

/** Keep both cavities and the beam even when the solver drops the fin contribution. @param {object} props */
function FloorSection({section: s}) {
  const excluded = s.fin_included === false;
  const fin = Array.isArray(s.paths) && s.paths.find(path => path.id === "fin");
  return <>
    <text x="10" y="15">T cabin {number(s.cabin_c)} °C</text>
    <Watts x={390} y={15} label="地板热流" heat={s.floor_heat_w}/>
    <path className="bp-metal" d="M11 24H389v6H11zM11 55H389v4H11zM11 84H389v5H11z"/>
    <path className="bp-metal" d="M77 30h8v16h12v5H65v-5h12z"/>
    <path className="bp-dim" d="M16 30v54m368-54v54M45 41h23"/>
    <text x="20" y="45">梁</text>
    <HeatPath heat={excluded ? null : fin?.heat_w ?? s.floor_heat_w} x={81} y={50} length={29} angle={-90} muted={excluded}/>
    {[43, 72].map((y, i) => <g key={y} transform={`translate(0 ${y})`}>
      <text x="202" y="4" textAnchor="middle">{i === 0 ? "上" : "下"}空腔  对流与辐射</text>
      <path className="bp-dim" d="M276 4a7 7 0 1 1 10 1m-4-1 4 1 1-4M301 8q-5-4 0-8t0-8m7 16q-5-4 0-8t0-8"/>
    </g>)}
    <HeatPath heat={s.floor_heat_w} x={355} y={93} length={74} angle={-90}/>
    <text x="10" y="109">T amb {number(s.ambient_c)} °C</text>
    {excluded ? <text x="390" y="109" textAnchor="end" className="bp-note">肋片热流未计入</text>
      : fin ? <Watts x={390} y={109} label="肋片热流" heat={fin.heat_w}/>
        : <text x="390" y="109" textAnchor="end">计入肋片热流</text>}
  </>;
}

/** Separate the incident solar ray and transmitted gain from bidirectional conduction. @param {object} props */
function GlazingSection({section: s}) {
  const angles = s.direction;
  const direction = s.strategy_id === "side_independent" ? "两舱独立入射"
    : Array.isArray(angles) ? `方位 ${number(angles[0])}°  高度 ${number(angles[1])}°` : "入射方向待定";
  return <>
    <text x="10" y="15">q solar {number(s.q_solar_w_m2)} W/m²</text>
    <text x="390" y="15" textAnchor="end">有效面积 {number(s.solar_effective_area_m2, 4)} m²</text>
    <path className="bp-glass" d="M173 23h10v70h-10zM198 23h10v70h-10zM223 23h10v70h-10z"/>
    <path className="bp-dim" d="M173 23h60m-60 70h60M174 35l8-8m17 8 8-8m17 8 8-8M174 89l8-8m17 8 8-8m17 8 8-8"/>
    <path className="bp-ray" d="M19 25l154 17-8-5m8 5-9 3M19 36l154 17-8-5m8 5-9 3"/>
    <HeatPath heat={s.solar_heat_w} x={174} y={42} length={81} angle={6}/>
    <Watts x={390} y={48} label="Φ sol" heat={s.solar_heat_w}/>
    <text x="10" y="79">T skin {number(s.skin_temperature_c)} °C</text>
    <HeatPath heat={s.glazing_heat_w} x={144} y={75} length={111}/>
    <text x="390" y="79" textAnchor="end">T cabin {number(s.cabin_temperature_c)} °C</text>
    <text x="10" y="110">{direction}</text>
    <Watts x={390} y={110} label="Φ glaze" heat={s.glazing_heat_w}/>
  </>;
}

const sections = new Map([
  ["structure.skin_band", ["代表分带", "insulation.effective", SkinSection]],
  ["floor.solve", ["双空腔气密地板", "floor.transfer", FloorSection]],
  ["glazing.solve", ["玻璃与太阳投影", "solar.effective_area", GlazingSection]],
]);

/** Avoid drawing fictitious layers or heat paths from empty or incomplete records. @param {string} type @param {object} s */
function hasSection(type, s) {
  if (!s) return false;
  if (type === "structure.skin_band") {
    return s.segment_id != null && (s.band_label || s.band_id) &&
      [s.nominal_thickness_m, s.effective_thickness_m, s.clearance_m, s.gap_m].every(v => Number.isFinite(v) && v >= 0);
  }
  if (type === "floor.solve") return typeof s.fin_included === "boolean" && s.cavity_count === 2;
  return Number.isFinite(s.glazing_heat_w) && Number.isFinite(s.solar_heat_w);
}

/** Show only the strategy and measurements belonging to one resolved trace. @param {object} props */
export function BlueprintSection({node, trace, strategies, pending}) {
  const definition = sections.get(node?.type);
  if (!definition) return null;
  const [title, slotId, Drawing] = definition;
  const s = hasSection(node.type, trace?.section) ? trace.section : null;
  const slot = node.strategy_slots?.find(item => item.interface_id === slotId);
  const strategyId = s?.strategy_id ?? strategies?.[slotId] ?? slot?.default_strategy_id;
  const strategy = cleanDisplayLabel(slot?.strategies?.find(item => item.id === strategyId)?.title || strategyId);
  const caption = s && Drawing === SkinSection
    ? `段 ${s.segment_id}  ${cleanDisplayLabel(s.band_label || s.band_id)}` : title;
  return <details className="blueprint-section" data-section={node.type} open>
    <summary><strong>{Drawing === SkinSection && s ? "代表分带 " : ""}{caption}</strong>
      {s && <AppTooltip label={strategy} side="top"><span>{strategy}</span></AppTooltip>}</summary>
    <div className="bp-sheet" aria-busy={!!pending}>
      {s ? <svg viewBox="0 0 400 116" role="img" aria-label={`${caption} 工程剖面`}>
        <Drawing section={s}/>
      </svg> : <p role="status">{pending ? "正在按新参数更新剖面…" : "暂无当前工况的剖面数据"}</p>}
    </div>
  </details>;
}
